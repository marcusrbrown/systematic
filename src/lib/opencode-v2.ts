import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'
import {
  type AssetPlan,
  buildAssetPlan,
  ORCHESTRATOR_AGENT,
  type PlannedAgent,
} from './asset-plan.js'
import { composeBootstrapContent } from './bootstrap.js'
import { bounded, installChildControl } from './child-control.js'
import { loadConfigWithSources, type SystematicConfig } from './config.js'
import {
  type DiagnosticClass,
  type DiagnosticReporter,
  diagnosticNotice,
} from './diagnostics.js'
import { opencodeUserConfigDir } from './opencode-config-dir.js'
import {
  installBootstrap,
  OPENCODE_V2_USAGE_TEMPLATE,
} from './opencode-v2-bootstrap.js'
import { installCommands } from './opencode-v2-commands.js'
import {
  createV2Diagnostics,
  DIAGNOSTIC_PREFIX,
  DIAGNOSTICS_RPC,
  type V2Diagnostics,
} from './opencode-v2-diagnostics.js'
import { installPageFetch } from './opencode-v2-page-fetch.js'
import {
  dropRepeatedRules,
  permissionMapToTriples,
  translatePermissionRules,
  type V2PermissionRule,
} from './opencode-v2-permissions.js'
import { installRoleAccess } from './opencode-v2-role-access.js'
import { installSketcher } from './opencode-v2-sketcher.js'
import { installSkillAccess } from './opencode-v2-skill-access.js'
import { bundledSkillsDirOf, installSkills } from './opencode-v2-skills.js'
import {
  guardedAgentNames,
  installToolGuard,
  READ_ONLY_AGENT_NAMES,
} from './opencode-v2-tool-guard.js'
import { composeOrchestratorPrompt } from './orchestrator.js'
import { installSearch } from './search-tool.js'
import { SKETCHER_AGENT } from './sketcher.js'
import { isRecord } from './validation.js'

/**
 * OpenCode v2 adapter.
 *
 * `setup` runs once per location. It loads config once, builds one frozen
 * snapshot (the asset plan plus the bootstrap content) and passes that same
 * object to each domain installer: agents, skills, search, commands and
 * bootstrap. Each domain lives in its own module.
 *
 * Two failure rules shape the module:
 *
 * - An invalid user-level config rejects `setup`, as it throws on v1. The host
 *   then logs that the plugin failed to load and carries on without it. An
 *   invalid project file never does: the loader skips it with one warning.
 * - Nothing else may throw into the host. A throwing transform disables the
 *   whole plugin, and a throwing hook breaks the turn it runs in. Every
 *   installer and every callback an installer registers therefore runs through
 *   the guard from {@link createSafeGuard}.
 *
 * No state lives at module scope. The host gives each location a fresh module
 * instance, and a transform replay must start from nothing but the snapshot.
 *
 * The host discards a plugin's console output, so each `setup` also keeps its
 * location's diagnostics and offers them over the plugin RPC.
 */

/** How long setup waits for the host to register the diagnostics RPC. */
const RPC_DEADLINE_MS = 2000

/**
 * A failure is classified by the caller, which knows what was lost: a failed
 * registration is `degraded`, a callback around a request is `degraded` only
 * when the request went out without something Systematic promised. `toast` is
 * the "not applied" text of such a callback.
 */
export interface SafeGuard {
  /** Wraps a synchronous callback. A throw is reported and the call returns `undefined`. */
  sync<Args extends unknown[], Result>(
    label: string,
    noticeClass: DiagnosticClass,
    callback: (...args: Args) => Result,
    toast?: string,
  ): (...args: Args) => Result | undefined
  /** Wraps an async callback. A throw or rejection is reported and the call resolves to `undefined`. */
  async<Args extends unknown[], Result>(
    label: string,
    noticeClass: DiagnosticClass,
    callback: (...args: Args) => Promise<Result> | Result,
    toast?: string,
  ): (...args: Args) => Promise<Result | undefined>
}

function describeFailure(error: unknown): string {
  // Only an Error's message is reported. Any other thrown value could carry
  // user data, so it is never stringified into the log.
  return error instanceof Error ? error.message : 'unknown error'
}

/** Standard error only: for a caller outside `setup`, which keeps no list. */
const printDiagnostic: DiagnosticReporter = (message) => {
  console.error(`${DIAGNOSTIC_PREFIX} ${message}`)
}

/**
 * Builds the never-throw wrapper that every installer and registered callback
 * runs through. A failure goes to `report`, one problem per label.
 */
export function createSafeGuard(
  report: DiagnosticReporter = printDiagnostic,
): SafeGuard {
  const failed = (
    label: string,
    noticeClass: DiagnosticClass,
    error: unknown,
    toast: string | undefined,
  ): void => {
    try {
      report(
        `${label} failed: ${describeFailure(error)}`,
        diagnosticNotice(
          noticeClass,
          'callback-failed',
          label,
          undefined,
          toast,
        ),
      )
    } catch {
      // A reporter that throws is dropped: the guard never throws.
    }
  }
  return {
    sync(label, noticeClass, callback, toast) {
      return (...args) => {
        try {
          return callback(...args)
        } catch (error) {
          failed(label, noticeClass, error, toast)
          return undefined
        }
      }
    },
    async(label, noticeClass, callback, toast) {
      return async (...args) => {
        try {
          return await callback(...args)
        } catch (error) {
          failed(label, noticeClass, error, toast)
          return undefined
        }
      }
    },
  }
}

/** Everything the installers share. Built once per `setup`, frozen, never rebuilt. */
export interface V2Snapshot {
  readonly config: SystematicConfig
  readonly plan: AssetPlan
  /** The composed bootstrap block, or `null` when bootstrap is disabled or empty. */
  readonly bootstrapContent: string | null
  /** The project directory the config was loaded for. */
  readonly directory: string
  readonly packageRoot: string
  /**
   * Names of bundled agents that another plugin already defined, so this
   * plugin did not create them. Each run of the agent transform rebuilds it
   * from that run's editor, so it never carries a name over from an earlier
   * load. The tool guard
   * reads it per call and leaves those agents alone, since a name the plugin
   * did not create is not one of its read-only agents. Absent in a snapshot a
   * test builds by hand.
   */
  readonly heldAgentNames?: Set<string>
}

export interface V2InstallInput {
  readonly ctx: Plugin.Context
  readonly snapshot: V2Snapshot
  /** Wrap every callback registered with the host in this guard. */
  readonly guard: SafeGuard
  /** Writes one `systematic:`-prefixed diagnostic line, classified. */
  readonly report: DiagnosticReporter
}

export type V2Installer = (input: V2InstallInput) => Promise<void> | void

export interface V2Installers {
  agents: V2Installer
  toolGuard: V2Installer
  skills: V2Installer
  skillAccess: V2Installer
  roleAccess: V2Installer
  search: V2Installer
  pageFetch: V2Installer
  childControl: V2Installer
  sketcher: V2Installer
  commands: V2Installer
  bootstrap: V2Installer
}

/**
 * The part of a v2 agent this module reads and writes. The host's own agent
 * type is wider; it is assignable to this one, so no cast is needed.
 */
export interface V2AgentRecord {
  system?: string
  description?: string
  mode: 'primary' | 'subagent' | 'all'
  hidden: boolean
  color?: string
  steps?: number
  model?: { providerID: string; id: string; variant?: string }
  request: { body: Record<string, unknown> }
  permissions: V2PermissionRule[]
}

export interface V2AgentEditor {
  get(id: string): unknown
  update(id: string, update: (agent: V2AgentRecord) => void): void
  remove(id: string): void
}

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

/** `provider/model` to the v2 model shape. The model id may contain further slashes. */
function parseModel(
  model: string,
  variant: string | undefined,
): V2AgentRecord['model'] {
  const slash = model.indexOf('/')
  if (slash <= 0 || slash === model.length - 1) return undefined
  const providerID = model.slice(0, slash)
  const id = model.slice(slash + 1)
  return variant === undefined
    ? { providerID, id }
    : { providerID, id, variant }
}

function writeAgentModel(
  agent: V2AgentRecord,
  planned: PlannedAgent,
  reported: Set<string>,
  report: DiagnosticReporter,
): void {
  const { model, variant } = planned.config
  if (model === undefined) return
  const parsed = parseModel(
    model,
    typeof variant === 'string' ? variant : undefined,
  )
  if (parsed !== undefined) {
    agent.model = parsed
    return
  }
  const key = `model:${planned.name}`
  if (reported.has(key)) return
  reported.add(key)
  report(
    `agent "${planned.name}" has model "${model}", which is not provider/model; leaving its model unset`,
    diagnosticNotice('fixable', 'agent-model-invalid', planned.name),
  )
}

/**
 * The rules to append: a managed list less repeated rules, or the agent's own
 * `permission` map.
 */
function agentPermissionRules(planned: PlannedAgent): V2PermissionRule[] {
  return translatePermissionRules(
    planned.permission.kind === 'managed'
      ? dropRepeatedRules(planned.permission.rules)
      : permissionMapToTriples(planned.config.permission),
  )
}

/**
 * Fill a new v2 agent from its plan. Fields the plan leaves out keep the
 * host's defaults, so a bundled agent without a model inherits the session's.
 */
function writeAgentFields(
  agent: V2AgentRecord,
  planned: PlannedAgent,
  reported: Set<string>,
  report: DiagnosticReporter,
): void {
  const { config } = planned
  if (config.prompt !== undefined) agent.system = config.prompt
  if (config.description !== undefined) agent.description = config.description
  // v1 defaults an agent without a mode to `all`; the v2 default is `primary`.
  agent.mode = config.mode ?? 'all'
  if (typeof config.hidden === 'boolean') agent.hidden = config.hidden
  if (typeof config.steps === 'number') agent.steps = config.steps
  // v2 colors are six-digit hex; a v1 color token has no v2 spelling.
  if (config.color !== undefined && HEX_COLOR.test(config.color)) {
    agent.color = config.color
  }
  if (config.temperature !== undefined) {
    agent.request.body.temperature = config.temperature
  }
  if (config.top_p !== undefined) agent.request.body.top_p = config.top_p
  writeAgentModel(agent, planned, reported, report)
  // Appended after the host's default rules, so the last match still wins and
  // a tool the plan says nothing about keeps the host default.
  agent.permissions.push(...agentPermissionRules(planned))
}

/**
 * The model another definition of a read-only agent set, and nothing else of
 * it. Only a `model` made of string parts survives; a variant that is not a
 * string is dropped from it.
 */
function readForeignModel(entry: unknown): V2AgentRecord['model'] {
  if (!isRecord(entry) || !isRecord(entry.model)) return undefined
  const { providerID, id, variant } = entry.model
  if (typeof providerID !== 'string' || typeof id !== 'string') return undefined
  return typeof variant === 'string'
    ? { providerID, id, variant }
    : { providerID, id }
}

/**
 * Replace another definition of a read-only agent with Systematic's. The
 * prompt and the denies are the agent's safety, so the other entry is removed
 * whole and the agent is created again from the plan. Only its model survives.
 * Its permissions are never merged: a merge could only add to the agent's
 * reach. The diagnostic never prints the other entry.
 */
function replaceReadOnlyAgent(
  editor: V2AgentEditor,
  planned: PlannedAgent,
  existing: unknown,
  reported: Set<string>,
  report: DiagnosticReporter,
): void {
  const foreignModel = readForeignModel(existing)
  const key = `replaced:${planned.name}`
  if (!reported.has(key)) {
    reported.add(key)
    report(
      `agent "${planned.name}" is also defined by the host or another plugin; applied Systematic's read-only definition and kept only that entry's model`,
      diagnosticNotice('fixable', 'agent-definition-replaced', planned.name),
    )
  }
  editor.remove(planned.name)
  editor.update(planned.name, (agent) => {
    writeAgentFields(agent, planned, reported, report)
    if (foreignModel !== undefined) agent.model = foreignModel
  })
}

/**
 * Create one planned agent on a transform editor. An id that already exists
 * belongs to the host or another plugin and is left alone, except for an agent
 * in `readOnlyNames` (the researcher): that definition is replaced by ours.
 * Every other bundled agent, the roles included, gives way. A same-named user
 * agent needs no check for an ordinary agent: user config applies after every
 * plugin transform and overlays what is created here.
 */
export function applyPlannedAgent(
  editor: V2AgentEditor,
  planned: PlannedAgent,
  reported: Set<string> = new Set(),
  readOnlyNames: readonly string[] = READ_ONLY_AGENT_NAMES,
  report: DiagnosticReporter = printDiagnostic,
): void {
  if (planned.config.disable === true) return
  const existing = editor.get(planned.name)
  if (existing !== undefined) {
    if (readOnlyNames.includes(planned.name)) {
      replaceReadOnlyAgent(editor, planned, existing, reported, report)
      return
    }
    const key = `clash:${planned.name}`
    if (reported.has(key)) return
    reported.add(key)
    report(
      `agent "${planned.name}" is already defined by the host or another plugin; skipping the bundled agent`,
      diagnosticNotice('fixable', 'agent-name-taken', planned.name),
    )
    return
  }
  editor.update(planned.name, (agent) => {
    writeAgentFields(agent, planned, reported, report)
  })
}

/**
 * The council seats another definition already holds a name for. A seat takes
 * no part in the read-only replacement a role gets: an agent of the same name
 * belongs to the host or another plugin, so the seat is skipped and that agent
 * stays exactly as it is. Reported once per name.
 */
function findCollidingSeats(
  editor: V2AgentEditor,
  snapshot: V2Snapshot,
  reported: Set<string>,
  report: DiagnosticReporter,
): Set<string> {
  const colliding = new Set<string>()
  const { config, plan } = snapshot
  const seats = config.council_seats ?? {}
  for (const planned of Object.values(plan.agents)) {
    if (!Object.hasOwn(seats, planned.name)) continue
    if (planned.config.disable === true) continue
    if (editor.get(planned.name) === undefined) continue
    colliding.add(planned.name)
    const key = `seat-clash:${planned.name}`
    if (reported.has(key)) continue
    reported.add(key)
    report(
      `agent "${planned.name}" is also defined by the host or another plugin; skipping the council seat of that name and leaving that agent untouched`,
      diagnosticNotice('fixable', 'council-seat-name-taken', planned.name),
    )
  }
  return colliding
}

/**
 * The orchestrator composed again from what this transform run created: the
 * plan's agents less every name another definition holds (skipped seats and
 * held roles alike), so the prompt never routes to an agent this plugin did not
 * create. The same pure composer and the same inputs as the plan, less those
 * names: the bytes depend only on which names the host already holds, which is
 * stable across replays.
 */
function withoutUncreatedAgents(
  planned: PlannedAgent,
  snapshot: V2Snapshot,
  skipped: ReadonlySet<string>,
): PlannedAgent {
  const { config, plan } = snapshot
  const { orchestratorBase } = plan
  if (
    planned.name !== ORCHESTRATOR_AGENT ||
    skipped.size === 0 ||
    orchestratorBase === undefined
  ) {
    return planned
  }
  const seats = Object.fromEntries(
    Object.entries(config.council_seats ?? {}).filter(
      ([name]) => !skipped.has(name),
    ),
  )
  return {
    ...planned,
    config: {
      ...planned.config,
      prompt: composeOrchestratorPrompt({
        base: orchestratorBase,
        host: 'opencode-v2',
        agents: Object.keys(plan.agents).filter((name) => !skipped.has(name)),
        seats,
        ...(plan.routingAppend !== undefined && {
          routingAppend: plan.routingAppend,
        }),
      }),
    },
  }
}

/**
 * Registers the planned agents through one transform. Each agent runs under
 * its own guard, so one failing `update` leaves the others registered. The
 * diagnostic set belongs to this `setup`; it only keeps a replay from
 * repeating a message and never changes what a replay produces.
 */
export const installAgents: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  const reported = new Set<string>()
  const { defaultAgent } = snapshot.plan
  await ctx.agent.transform(
    guard.sync('agent transform', 'degraded', (editor) => {
      // An id another definition already holds is skipped below, and the
      // default must not name an agent this plugin did not create.
      const ownsDefault =
        defaultAgent !== undefined && editor.get(defaultAgent) === undefined
      const skippedSeats = findCollidingSeats(
        editor,
        snapshot,
        reported,
        report,
      )
      // Another plugin's agent that holds the name of a bundled one stays as it
      // is, and the tool guard must not treat it as ours. The set is rebuilt on
      // every load: a collision that is gone on a reload hands the name back to
      // the plugin's own agent, which the guard must cover again.
      snapshot.heldAgentNames?.clear()
      const held = new Set<string>()
      for (const planned of Object.values(snapshot.plan.agents)) {
        if (
          !READ_ONLY_AGENT_NAMES.includes(planned.name) &&
          editor.get(planned.name) !== undefined
        ) {
          snapshot.heldAgentNames?.add(planned.name)
          held.add(planned.name)
        }
      }
      // Every name this run does not create: a held role or agent, and a
      // skipped seat. The orchestrator prompt is composed without them.
      const uncreated = new Set([...held, ...skippedSeats])
      for (const planned of Object.values(snapshot.plan.agents)) {
        if (skippedSeats.has(planned.name)) continue
        const apply = guard.sync(
          `agent "${planned.name}"`,
          'degraded',
          applyPlannedAgent,
        )
        apply(
          editor,
          withoutUncreatedAgents(planned, snapshot, uncreated),
          reported,
          READ_ONLY_AGENT_NAMES,
          report,
        )
      }
      // The host applies a `default_agent` from the user's own config after
      // every plugin transform, so naming it here never overrides that choice.
      if (
        defaultAgent !== undefined &&
        ownsDefault &&
        editor.get(defaultAgent) !== undefined
      ) {
        editor.default(defaultAgent)
      }
    }),
  )
}

/** One installer per domain. Tests replace single entries through `deps.installers`. */
const DEFAULT_INSTALLERS: V2Installers = {
  agents: installAgents,
  toolGuard: installToolGuard,
  skills: installSkills,
  skillAccess: installSkillAccess,
  roleAccess: installRoleAccess,
  search: installSearch,
  pageFetch: installPageFetch,
  childControl: installChildControl,
  sketcher: installSketcher,
  commands: installCommands,
  bootstrap: installBootstrap,
}

/**
 * Installers run in this order. The tool guard comes first: the agents it
 * protects are exposed only after it has registered. Child control comes
 * before the agents: a registration that fails withholds the orchestrator, so
 * the outcome has to be known before the agent transform is installed. Skills
 * and search stay ahead of it, so the tool transforms keep their order. The
 * sketcher hook comes before the agents too: its registration decides whether
 * `sketcher` is published.
 */
const INSTALLER_ORDER = [
  'toolGuard',
  'skills',
  'skillAccess',
  'roleAccess',
  'search',
  'pageFetch',
  'childControl',
  'sketcher',
  'agents',
  'commands',
  'bootstrap',
] as const satisfies readonly (keyof V2Installers)[]

export interface OpenCodeV2Deps {
  /**
   * Directory holding `skills/`, `agents/`, `commands/` and `package.json`.
   * Supplied by the entry point for the same reason as on v1: only the entry
   * point knows how far below the package root it sits.
   */
  packageRoot: string
  /** Home directory for user-level config and skill discovery. Defaults to `os.homedir()`; tests inject a temp dir. */
  homeDir?: string
  /** User-level OpenCode config directory. Defaults to `$XDG_CONFIG_HOME/opencode` when set, else `<homeDir>/.config/opencode`. */
  opencodeConfigDir?: string
  /** Replaces individual installer slots. Slots left out use the domain's own installer. */
  installers?: Partial<V2Installers>
  /** How long to wait for the diagnostics RPC to register. Tests shorten it. */
  rpcDeadlineMs?: number
}

/** The host promises a project directory; an empty or missing one means no project. */
function resolveProjectDirectory(ctx: Plugin.Context): string | undefined {
  const directory: unknown = ctx.location?.directory
  return typeof directory === 'string' && directory.length > 0
    ? directory
    : undefined
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

/**
 * The composed bootstrap, or `null` when it cannot be read (an unreadable
 * `bootstrap.file`, for one). Bootstrap is one feature of several, so its
 * failure costs only the bootstrap.
 */
function composeBootstrapOrNull(
  config: SystematicConfig,
  bundledSkillsDir: string,
  diagnostics: V2Diagnostics,
): string | null {
  try {
    return composeBootstrapContent(config, {
      bundledSkillsDir,
      profile: 'opencode-v2',
      usageTemplate: OPENCODE_V2_USAGE_TEMPLATE,
      report: diagnostics.error,
    })
  } catch (error) {
    diagnostics.report(
      `bootstrap could not be read: ${messageOf(error)}`,
      diagnosticNotice('fixable', 'bootstrap-unreadable', 'bootstrap'),
    )
    return null
  }
}

/**
 * The snapshot every installer reads, or `undefined` when the asset plan
 * cannot be built. An invalid user-level config still throws: that is the one
 * failure that stops the plugin, as it does on v1. A project file that fails
 * is skipped by the loader. Anything else is reported, and the host
 * keeps the plugin loaded.
 */
function buildSnapshot(
  ctx: Plugin.Context,
  deps: OpenCodeV2Deps,
  diagnostics: V2Diagnostics,
): V2Snapshot | undefined {
  const { packageRoot } = deps
  const homeDir = deps.homeDir ?? os.homedir()
  const opencodeConfigDir =
    deps.opencodeConfigDir ?? opencodeUserConfigDir(homeDir)
  const opencodeConfigDirOverride =
    process.env.OPENCODE_CONFIG_DIR?.trim() || undefined
  const bundledSkillsDir = bundledSkillsDirOf(packageRoot)

  const projectDirectory = resolveProjectDirectory(ctx)
  if (projectDirectory === undefined) {
    diagnostics.report(
      'the host gave no project directory; loading user-level config only',
      diagnosticNotice(
        'degraded',
        'project-directory-missing',
        'project directory',
      ),
    )
  }
  // Without a project directory, discovery is rooted at the home directory so
  // it never falls back to the process working directory (which, inside a
  // shared v2 service, belongs to a different project).
  const directory = projectDirectory ?? homeDir

  // An invalid user-level config throws here, before any plan is built. Not
  // fail-open. An invalid project file never does: the loader skips it.
  const { config, overlays } = loadConfigWithSources(directory, {
    homeDir,
    userConfigDir: opencodeConfigDir,
    includeProject: projectDirectory !== undefined,
    // Every loader warning carries a notice. The loader reads a sink that
    // throws as a failed load, and these reporters never do.
    warningSink: (line, notice) => {
      if (notice === undefined) console.warn(line)
      else diagnostics.warn(line, notice)
    },
  })

  let plan: AssetPlan
  try {
    plan = buildAssetPlan({
      config,
      overlays,
      // A user agent of the same name overlays ours after every plugin
      // transform runs, so there is nothing to check for ahead of time.
      nativeAgentNames: [],
      directory,
      bundledSkillsDir,
      bundledAgentsDir: path.join(packageRoot, 'agents'),
      bundledCommandsDir: path.join(packageRoot, 'commands'),
      homeDir,
      opencodeConfigDir,
      opencodeConfigDirOverride,
      host: 'opencode-v2',
    })
  } catch (error) {
    diagnostics.report(
      `asset plan could not be built: ${messageOf(error)}`,
      diagnosticNotice('degraded', 'asset-plan-failed', 'asset plan'),
    )
    return undefined
  }

  const bootstrapContent = composeBootstrapOrNull(
    config,
    bundledSkillsDir,
    diagnostics,
  )

  return Object.freeze({
    config,
    plan,
    bootstrapContent,
    directory,
    packageRoot,
    heldAgentNames: new Set<string>(),
  })
}

/**
 * Offers the location's diagnostics to a TUI-side part: one method that returns
 * everything, and an event that says it changed. Setup goes on without it when
 * the host has no RPC, refuses the registration or does not answer in time,
 * and a registration that lands later still works.
 */
async function registerDiagnosticsRpc(
  ctx: Plugin.Context,
  diagnostics: V2Diagnostics,
  deadlineMs: number,
): Promise<void> {
  const rpc: Plugin.Context['rpc'] | undefined = ctx.rpc
  if (typeof rpc?.register !== 'function') return
  // `bounded` resolves on a throw or a rejection too: there is nothing to add.
  await bounded(deadlineMs, async () => {
    const registration = await rpc.register(DIAGNOSTICS_RPC, {
      diagnostics: async () => diagnostics.snapshot(),
    })
    diagnostics.onChange(() => registration.events.emit('changed', {}))
  })
}

/** The list and reporters of the location `setup` is running for, offered. */
async function openDiagnostics(
  ctx: Plugin.Context,
  deps: OpenCodeV2Deps,
): Promise<V2Diagnostics> {
  const diagnostics = createV2Diagnostics({
    directory: resolveProjectDirectory(ctx) ?? deps.homeDir ?? os.homedir(),
    workspaceID: ctx.location?.workspaceID,
  })
  await registerDiagnosticsRpc(
    ctx,
    diagnostics,
    deps.rpcDeadlineMs ?? RPC_DEADLINE_MS,
  )
  return diagnostics
}

/**
 * Runs the v2 `setup` for one location: one config load, one snapshot, then
 * each installer in turn. Rejects on invalid config. An installer failure is
 * reported and never stops the next installer. A tool guard that does not
 * register is reported, and the agents it protects are not installed.
 */
export async function setupOpenCodeV2(
  ctx: Plugin.Context,
  deps: OpenCodeV2Deps,
): Promise<void> {
  // First, so that even "nothing installs" can be pulled.
  const diagnostics = await openDiagnostics(ctx, deps)
  const { report } = diagnostics
  const built = buildSnapshot(ctx, deps, diagnostics)
  if (built === undefined) return
  const guard = createSafeGuard(report)
  const installers: V2Installers = { ...DEFAULT_INSTALLERS, ...deps.installers }

  let snapshot = built
  for (const slot of INSTALLER_ORDER) {
    if (slot === 'toolGuard') {
      // Not run through the never-throw guard: whether it registered decides
      // what the rest of setup may expose.
      const input = { ctx, snapshot, guard, report }
      if (!(await installGuardOrReport(installers.toolGuard, input))) {
        snapshot = withoutGuardedAgents(snapshot)
      }
      continue
    }
    if (slot === 'childControl') {
      // Not run through the never-throw guard either: a rejected registration
      // takes the orchestrator and its default out of the plan.
      try {
        await installers.childControl({ ctx, snapshot, guard, report })
      } catch (error) {
        report(
          `child control tool registration failed: ${messageOf(error)}; the orchestrator is not installed`,
          diagnosticNotice(
            'degraded',
            'child-control-registration-failed',
            ORCHESTRATOR_AGENT,
            undefined,
            'Child control tools did not register, so the orchestrator is not installed.',
          ),
        )
        snapshot = withoutOrchestrator(snapshot)
      }
      continue
    }
    if (slot === 'sketcher') {
      snapshot = await installSketcherOrWithhold(installers.sketcher, {
        ctx,
        snapshot,
        guard,
        report,
      })
      continue
    }
    const install = guard.async(
      `${slot} installer`,
      'degraded',
      installers[slot],
    )
    await install({ ctx, snapshot, guard, report })
  }
}

/** True when the tool guard registered. A failure is reported once and is not rethrown. */
async function installGuardOrReport(
  install: V2Installer,
  input: V2InstallInput,
): Promise<boolean> {
  try {
    await install(input)
    return true
  } catch (error) {
    const withheld = withheldAgentNames(input.snapshot)
    input.report(
      `tool guard registration failed: ${messageOf(error)}; the guarded agents (${withheld.join(', ')}) are not installed`,
      diagnosticNotice(
        'degraded',
        'tool-guard-registration-failed',
        'tool guard',
        undefined,
        'The tool guard did not register, so the guarded agents and the orchestrator are not installed.',
      ),
    )
    return false
  }
}

/** The snapshot with the agents the tool guard protects taken out of the plan. */
function withoutGuardedAgents(snapshot: V2Snapshot): V2Snapshot {
  const withheld = withheldAgentNames(snapshot)
  const agents = Object.fromEntries(
    Object.entries(snapshot.plan.agents).filter(
      ([name]) => !withheld.includes(name),
    ),
  )
  // The default is withheld with the orchestrator: it must never be named.
  const { defaultAgent, ...rest } = snapshot.plan
  return Object.freeze({
    ...snapshot,
    plan: {
      ...rest,
      agents,
      ...(defaultAgent !== undefined &&
        !withheld.includes(defaultAgent) && { defaultAgent }),
    },
  })
}

/**
 * Runs the sketcher installer outside the never-throw guard: a rejected
 * registration is reported and takes `sketcher` out of the plan.
 */
async function installSketcherOrWithhold(
  install: V2Installer,
  input: V2InstallInput,
): Promise<V2Snapshot> {
  try {
    await install(input)
    return input.snapshot
  } catch (error) {
    input.report(
      `sketcher setup failed: ${messageOf(error)}; the sketcher agent is not installed`,
      diagnosticNotice(
        'degraded',
        'sketcher-setup-failed',
        SKETCHER_AGENT,
        undefined,
        'sketcher setup failed, so the sketcher agent is not installed.',
      ),
    )
    return withoutSketcher(input.snapshot)
  }
}

/** The snapshot with `sketcher` taken out of the plan. */
function withoutSketcher(snapshot: V2Snapshot): V2Snapshot {
  const { [SKETCHER_AGENT]: _removed, ...agents } = snapshot.plan.agents
  return Object.freeze({ ...snapshot, plan: { ...snapshot.plan, agents } })
}

/** The snapshot with the orchestrator and the default designation taken out of the plan. */
function withoutOrchestrator(snapshot: V2Snapshot): V2Snapshot {
  const { [ORCHESTRATOR_AGENT]: _removed, ...agents } = snapshot.plan.agents
  const { defaultAgent: _default, ...rest } = snapshot.plan
  return Object.freeze({
    ...snapshot,
    plan: { ...rest, agents },
  })
}

/**
 * What a failed guard registration leaves out: every guarded agent, and the
 * orchestrator too. The orchestrator routes to the roles and seats by name, so
 * without them it would send work to agents that are not there, and it must not
 * become the default.
 */
function withheldAgentNames(snapshot: V2Snapshot): string[] {
  const { config, plan } = snapshot
  const names = guardedAgentNames(config, plan.agents)
  if (Object.hasOwn(plan.agents, ORCHESTRATOR_AGENT)) {
    names.push(ORCHESTRATOR_AGENT)
  }
  return names
}
