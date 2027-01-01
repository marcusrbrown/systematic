import fs from 'node:fs'
import path from 'node:path'
import type { AgentConfig } from '@opencode-ai/sdk'
import {
  type BundledAgentInventory,
  buildBundledAgentInventory,
  type ResolvedAgentOverlaySet,
  resolveAgentOverlaySet,
  validateAgentOverlays,
} from './agent-overlays.js'
import { extractAgentFrontmatter, findAgentsInDir } from './agents.js'
import { extractCommandFrontmatter, findCommandsInDir } from './commands.js'
import type {
  CouncilSeat,
  SourcedOverlayConfigMap,
  SystematicConfig,
} from './config.js'
import { MAX_ORCHESTRATOR_ROUTING_BYTES } from './config-schema.js'
import { type DiscoveredSkill, discoverSkills } from './discovered-skills.js'
import { parseFrontmatter } from './frontmatter.js'
import { permissionMapToTriples } from './opencode-v2-permissions.js'
import {
  CHILD_CONTROL_TOOL_NAMES,
  COUNCILLOR_AGENT,
  composeOrchestratorPrompt,
  ORCHESTRATOR_AGENT,
  type OrchestratorHost,
} from './orchestrator.js'
import {
  finalDeniesFor,
  RESEARCHER_AGENT,
  type ReadOnlyConfigView,
  readOnlyPolicyOf,
} from './read-only-policy.js'
import { type RoutingResolution, resolveRouting } from './routing-resolver.js'
import { readBytesBounded } from './search-bounded-read.js'
import {
  composeSketcherPrompt,
  SKETCHER_AGENT,
  type SketcherSkillCandidate,
  selectSketcherSkills,
} from './sketcher.js'
import {
  type LoadedSkill,
  loadSkill,
  wrapSkillTemplate,
} from './skill-loader.js'
import { findSkillsInDir } from './skills.js'
import { isAgentMode, isRecord, type PermissionSetting } from './validation.js'

/**
 * Host-neutral asset plan: which agents, commands and enabled skills the
 * plugin contributes, computed from the already-loaded Systematic config and
 * the bundled asset directories.
 *
 * The plan never reads or writes a host config object and never loads
 * `systematic.json` itself. Invalid config therefore stays a loader concern:
 * on OpenCode v1 `loadConfigWithSources` throws before a plan is built.
 *
 * Permissions are an ordered list of triples, not an object map. A JS object
 * hoists integer-like keys, so a map cannot carry a skills list such as
 * `['10', 'alpha', '2']` in true insertion order. The list is the rules in
 * written order. The v1 adapter lowers it to an object map that answers the
 * same way; other adapters translate the list directly.
 */

/**
 * One permission rule. Rules apply in list order and the last matching rule
 * wins. The plan keeps every rule as written, so a repeated name and pattern
 * stays in the list at each place it was written.
 */
export interface PermissionRuleTriple {
  permission: string
  pattern: string
  setting: PermissionSetting
  /**
   * Set only when this rule was written by a managed `skills` list, not by a
   * permission the user wrote. An adapter can then tell
   * a generated allow from a hand-written one. Only the OpenCode v1 adapter
   * reads it, because only v1 has two skill tools that ask under two names;
   * the other adapters ignore it.
   */
  fromSkillsList?: true
}

/**
 * Permission state of a planned agent.
 *
 * - `unmanaged`: no overlay controls permissions. The agent's own
 *   `config.permission` (from its frontmatter) applies untouched.
 * - `managed`: overlays control permissions. `rules` replaces
 *   `config.permission` entirely, in the order the layers wrote it: the
 *   agent's frontmatter, then the category overlay, then the agent overlay.
 *   An empty list means "no permission".
 */
export type PlannedAgentPermission =
  | { kind: 'unmanaged' }
  | {
      kind: 'managed'
      rules: readonly PermissionRuleTriple[]
      /**
       * How many rules at the end of `rules` are exact-name denies that must
       * stay the last word. v2 takes the list as written. v1 lowers the rules
       * before them, then writes these over any entry of the same name, so an
       * overlapping wildcard rule cannot push its lowering into the grouped
       * fallback (see `toV1AgentConfig`).
       */
      trailingDenies?: number
    }

export interface PlannedAgent {
  /** Emitted agent key (the bare agent name, category dropped). */
  name: string
  /** Agent config with every overlay applied except a managed permission. */
  config: AgentConfig
  permission: PlannedAgentPermission
  /**
   * Set on an OpenCode v2 plan when the bundled definition denies dispatch,
   * whatever the overlays say. The host API refusal covers these agents.
   */
  deniesDispatch?: true
}

export interface PlannedCommand {
  template: string
  description?: string
  agent?: string
  model?: string
  subtask?: boolean
}

/**
 * Routing fields a discovered skill declared in its frontmatter, as written.
 * Discovered skills are the user's own and are often written for other agent
 * harnesses, so the values are not trusted: each host decides what to do with
 * them.
 */
export interface DeclaredRouting {
  agent?: string
  model?: string
  subtask?: boolean
}

/**
 * The bundled agents the plan treats specially. Hosts and tests name them
 * from here; the names live in `orchestrator.ts` and `sketcher.ts`.
 */
export { COUNCILLOR_AGENT, ORCHESTRATOR_AGENT, SKETCHER_AGENT }

/**
 * Agent names OpenCode defines itself on every host: the four a user can pick
 * and the three it keeps hidden. A seat may not take one, whichever host loads
 * the plan, because the host entry would shadow or be shadowed by it.
 */
const HOST_RESERVED_AGENT_NAMES: readonly string[] = [
  'build',
  'plan',
  'general',
  'explore',
  'compaction',
  'title',
  'summary',
]

export interface AssetPlan {
  /** Bundled skills directory, for hosts that register it for native discovery. */
  skillsDir: string
  /** Bundled skill names that are not disabled. */
  enabledSkills: readonly string[]
  /** Agents keyed by emitted agent name, in discovery order. */
  agents: Record<string, PlannedAgent>
  /**
   * Commands keyed by emitted command name: bundled commands, then skills,
   * then discovered skills. A discovered command never carries `agent`,
   * `model` or `subtask`; see `discoveredRouting`.
   */
  commands: Record<string, PlannedCommand>
  /**
   * What each discovered skill declared, keyed by its command name. Only
   * skills that declare at least one routing field, and whose command is in
   * `commands`, are listed. A host that can route validates these and applies
   * what is valid; a host that cannot reports them.
   */
  discoveredRouting: Record<string, DeclaredRouting>
  /**
   * The agent the host should make the default for a plain prompt. Present
   * only with the bundled orchestrator in `agents` as a visible primary agent:
   * never when it is disabled, replaced by a native agent of the same name,
   * moved off primary by an overlay or hidden by one. Each
   * host applies it by its own rule (v1 sets `default_agent` only when none is
   * set or it names a subagent; on v2 the user's own value always wins).
   */
  defaultAgent?: string
  /**
   * The text of `orchestrator_routing_file`, read once while the plan was
   * built. Present only when the plan emits the orchestrator and the key is
   * set; the orchestrator prompt composer appends it.
   */
  routingAppend?: string
  /**
   * The orchestrator agent file's body as the plan composed from, before the
   * roster, host section and append were added. Present only when the plan
   * emits the orchestrator. A host that drops a seat after planning (v2, when
   * another definition already holds the seat's name) composes the prompt again
   * from this, so the roster never lists a seat that was not created.
   */
  orchestratorBase?: string
}

export interface AssetPlanInput {
  /** Loaded Systematic config. The builder reads only the disabled lists and `skills_as_commands`. */
  config: Pick<
    SystematicConfig,
    | 'disabled_skills'
    | 'disabled_agents'
    | 'disabled_commands'
    | 'skills_as_commands'
    | 'council_seats'
    | 'orchestrator_routing_file'
    | 'sketcher'
  >
  overlays: SourcedOverlayConfigMap
  /** Agent names the user or host already owns. A bundled agent of the same name is not emitted. */
  nativeAgentNames: readonly string[]
  directory: string
  bundledSkillsDir: string
  bundledAgentsDir: string
  bundledCommandsDir: string
  homeDir: string
  opencodeConfigDir: string
  opencodeConfigDirOverride?: string
  /**
   * The OpenCode host the plan is for. The composed orchestrator prompt reads
   * it (its host section names that host's resume id and tools), and `sketcher`
   * is planned only for `opencode-v2`. Defaults to `opencode-v1`; both OpenCode
   * adapters pass theirs.
   */
  host?: OrchestratorHost
}

export function toTitleCase(name: string): string {
  return name
    .split('-')
    .map((segment) =>
      segment.length > 0
        ? segment.charAt(0).toUpperCase() + segment.slice(1)
        : segment,
    )
    .join('-')
}

export function formatAgentDescription(
  name: string,
  description: string | undefined,
): string {
  const baseDescription = description || `${name} agent`
  const suffix = `(${toTitleCase(name)} - Systematic)`
  if (baseDescription.endsWith(suffix)) {
    return baseDescription
  }
  return `${baseDescription} ${suffix}`
}

function loadAgentAsConfig(
  agentInfo: {
    name: string
    file: string
    category?: string
  },
  /** The name the description's marker carries. A seat shows its own. */
  displayName: string = agentInfo.name,
): AgentConfig | null {
  try {
    const content = fs.readFileSync(agentInfo.file, 'utf8')
    const {
      description,
      prompt,
      model,
      variant,
      temperature,
      top_p,
      tools,
      disable,
      mode,
      color,
      steps,
      hidden,
      permission,
    } = extractAgentFrontmatter(content)

    const config: AgentConfig = {
      description: formatAgentDescription(displayName, description),
      prompt,
    }

    if (model !== undefined) config.model = model
    if (variant !== undefined) config.variant = variant
    if (temperature !== undefined) config.temperature = temperature
    if (top_p !== undefined) config.top_p = top_p
    if (tools !== undefined) config.tools = tools
    if (disable !== undefined) config.disable = disable
    if (mode !== undefined) config.mode = mode
    if (color !== undefined) config.color = color
    if (steps !== undefined) config.steps = steps
    if (hidden !== undefined) config.hidden = hidden
    if (permission !== undefined) config.permission = permission

    return config
  } catch {
    return null
  }
}

function loadCommandAsConfig(commandInfo: {
  name: string
  file: string
  category?: string
}): PlannedCommand | null {
  try {
    const content = fs.readFileSync(commandInfo.file, 'utf8')
    const { name, description, agent, model, subtask } =
      extractCommandFrontmatter(content)
    const { body } = parseFrontmatter(content)

    const cleanName = commandInfo.name.replace(/^\//, '')

    const baseDescription = description || `${name || cleanName} command`

    const wrappedTemplate = `<command-instruction>
${body.trim()}
</command-instruction>

<user-request>
$ARGUMENTS
</user-request>`

    const config: PlannedCommand = {
      template: wrappedTemplate,
      description: `(Systematic) ${baseDescription}`,
    }

    if (agent !== undefined) config.agent = agent
    if (model !== undefined) config.model = model
    if (subtask !== undefined) config.subtask = subtask

    return config
  } catch {
    return null
  }
}

function loadSkillAsCommand(loaded: LoadedSkill): PlannedCommand {
  const config: PlannedCommand = {
    template: loaded.wrappedTemplate,
    description: loaded.description,
  }

  if (loaded.agent !== undefined) config.agent = loaded.agent
  if (loaded.model !== undefined) config.model = loaded.model
  if (loaded.subtask !== undefined) config.subtask = loaded.subtask

  return config
}

/** The last rule written for exactly this permission name denies every resource. */
function deniesEverything(
  rules: readonly PermissionRuleTriple[],
  name: string,
): boolean {
  const last = rules.findLast((rule) => rule.permission === name)
  return last?.pattern === '*' && last.setting === 'deny'
}

/**
 * Re-assert a read-only role's or seat's denies after every
 * overlay. The researcher is not one of them: its v1 permissions stay what
 * they were before the profile existed (its own frontmatter denies, then the
 * operator's overlays, with the profile off or on), and the v2 guard is what
 * protects it. The denies come
 * from the shared policy (`read-only-policy.ts`), so no host restates a tool
 * list. An agent whose own frontmatter already ends on every deny and that no
 * overlay manages is returned as it is; any other read-only agent gets the
 * denies appended to its rules as the last word, so an overlay that allows
 * `edit`, `bash`, dispatch or `*` cannot re-enable them. A `'*'` deny is never
 * written: it would hide MCP and every unnamed tool.
 */
function withReadOnlyDenies(
  planned: PlannedAgent,
  config: ReadOnlyConfigView,
): PlannedAgent {
  if (planned.name === RESEARCHER_AGENT) return planned
  const policy = readOnlyPolicyOf(planned.name, config)
  if (policy === undefined) return planned
  const denies = finalDeniesFor(policy)
  const rules =
    planned.permission.kind === 'managed'
      ? planned.permission.rules
      : permissionMapToTriples(planned.config.permission)
  if (
    planned.permission.kind === 'unmanaged' &&
    denies.every((name) => deniesEverything(rules, name))
  ) {
    return planned
  }
  return {
    ...planned,
    permission: {
      kind: 'managed',
      rules: [
        ...rules,
        ...denies.map(
          (permission): PermissionRuleTriple => ({
            permission,
            pattern: '*',
            setting: 'deny',
          }),
        ),
      ],
    },
  }
}

/**
 * Deny the child-control tools to every emitted agent except the orchestrator.
 * Both OpenCode hosts register `systematic_task_message`, `systematic_task_status`
 * and `systematic_task_cancel` for the whole host, so without a deny every agent
 * is offered them. The denies are the last word, as the read-only denies are
 * (`withReadOnlyDenies`): a managed list gets them appended after every overlay,
 * so an overlay that allows a tool or `*` cannot bring them back. An unmanaged
 * agent keeps its own `permission` map and gains the three denies after its own
 * keys, in the bare-setting form its frontmatter uses. A `'*'` deny is never
 * written: it would hide MCP and every unnamed tool.
 *
 * The managed list marks the three as `trailingDenies`, so v1 lowers the
 * written rules first and writes them last, outside that lowering.
 *
 * A setting written in OpenCode's own `agent.<name>.permission` is applied by the
 * host after this plugin and is not seen here.
 */
function withChildControlDenies(planned: PlannedAgent): PlannedAgent {
  if (planned.name === ORCHESTRATOR_AGENT) return planned
  if (planned.permission.kind === 'managed') {
    return {
      ...planned,
      permission: {
        kind: 'managed',
        rules: [
          ...planned.permission.rules,
          ...CHILD_CONTROL_TOOL_NAMES.map(
            (permission): PermissionRuleTriple => ({
              permission,
              pattern: '*',
              setting: 'deny',
            }),
          ),
        ],
        trailingDenies: CHILD_CONTROL_TOOL_NAMES.length,
      },
    }
  }
  const own = planned.config.permission
  // A frontmatter permission that is not a map has no key to add to; the
  // loader never produces one.
  if (own !== undefined && !isRecord(own)) return planned
  return {
    ...planned,
    config: {
      ...planned.config,
      permission: {
        ...own,
        ...Object.fromEntries(
          CHILD_CONTROL_TOOL_NAMES.map((name) => [name, 'deny' as const]),
        ),
      } as AgentConfig['permission'],
    },
  }
}

/**
 * The overlays applied to a bundled definition. On OpenCode v2 a Code Mode
 * script can call the host API, which the host checks as `opencode_api`. An
 * agent whose own definition denies dispatch gets a deny for it, written before
 * the overlays so an operator's overlay can name it and lift it. A session allow
 * lifts the rule, so the v2 adapter also refuses the request in a permission
 * hook (`opencode-v2-role-access.ts`). Other hosts have no such action.
 */
function overlayDefinition(
  definition: AgentConfig,
  agentInfo: { name: string; category?: string },
  overlays: ResolvedAgentOverlaySet,
  rawOverlays: SourcedOverlayConfigMap,
  host: OrchestratorHost,
): PlannedAgent {
  const own = definition.permission
  if (
    host !== 'opencode-v2' ||
    !deniesEverything(permissionMapToTriples(own), 'task')
  ) {
    return applyAgentOverlays(definition, agentInfo, overlays, rawOverlays)
  }
  const barred: AgentConfig = {
    ...definition,
    permission: { ...own, opencode_api: 'deny' } as AgentConfig['permission'],
  }
  return {
    ...applyAgentOverlays(barred, agentInfo, overlays, rawOverlays),
    deniesDispatch: true,
  }
}

function collectAgents(
  dir: string,
  disabledAgents: string[],
  nativeAgentNames: ReadonlySet<string>,
  overlays: ResolvedAgentOverlaySet,
  rawOverlays: SourcedOverlayConfigMap,
  readOnlyConfig: ReadOnlyConfigView,
  emitSketcher: boolean,
  host: OrchestratorHost,
): Record<string, PlannedAgent> {
  const agents: Record<string, PlannedAgent> = {}
  const agentList = findAgentsInDir(dir)
  const disabledSet = new Set(disabledAgents)

  for (const agentInfo of agentList) {
    const id = agentInfo.category
      ? `${agentInfo.category}/${agentInfo.name}`
      : agentInfo.name
    if (disabledSet.has(agentInfo.name) || disabledSet.has(id)) continue
    if (nativeAgentNames.has(agentInfo.name)) continue
    if (agentInfo.name === SKETCHER_AGENT && !emitSketcher) continue

    const exactOverlay = overlays.agentsByTargetId.get(id)
    if (exactOverlay?.value.disable === true) continue

    const config = loadAgentAsConfig(agentInfo)
    if (config) {
      agents[agentInfo.name] = withChildControlDenies(
        withReadOnlyDenies(
          overlayDefinition(config, agentInfo, overlays, rawOverlays, host),
          readOnlyConfig,
        ),
      )
    }
  }

  return agents
}

/**
 * `pi_subagents` overlays are irrelevant to the `opencode` harness — the
 * legacy `thinking` fallback the resolver consults is `pi`-only
 * (`resolveRouting` never reads it for `harness: 'opencode'`). A shared
 * empty constant avoids allocating a throwaway map per agent.
 */
const EMPTY_PI_SUBAGENTS_OVERLAYS: SourcedOverlayConfigMap = {
  agents: {},
  categories: {},
}

function applyAgentOverlays(
  config: AgentConfig,
  agentInfo: { name: string; category?: string },
  overlays: ResolvedAgentOverlaySet,
  rawOverlays: SourcedOverlayConfigMap,
): PlannedAgent {
  const id = agentInfo.category
    ? `${agentInfo.category}/${agentInfo.name}`
    : agentInfo.name
  const categoryOverlay = agentInfo.category
    ? overlays.categoriesByKey.get(agentInfo.category)
    : undefined
  const exactOverlay = overlays.agentsByTargetId.get(id)
  const result: AgentConfig = { ...config }
  const permissionRules: PermissionRuleTriple[] = []
  const hasPermissionOverlay =
    overlayControlsPermission(categoryOverlay?.value) ||
    overlayControlsPermission(exactOverlay?.value)

  if (hasPermissionOverlay && isRecord(config.permission)) {
    addPermissionRules(permissionRules, config.permission)
  }

  // `model`/`variant` are resolved once via the shared opencode routing
  // answer (agent block > agent flat > category block > category flat,
  // per R3a) instead of being read directly off each raw overlay object.
  // `resolution.source.{model,qualifier}.level` says which pass
  // ('category' or 'agent') the winning value came from, so it is applied
  // at that pass's point in the pipeline below — this preserves the exact
  // key-insertion order a config with no harness blocks or profiles
  // produced before this resolver existed (see
  // tests/unit/config-handler.test.ts's byte-identity corpus).
  // `sketcher` takes model/variant only from its own `agents` overlay.
  const routing = resolveRouting({
    overlays:
      agentInfo.name === SKETCHER_AGENT
        ? { agents: rawOverlays.agents, categories: {} }
        : rawOverlays,
    piSubagentsOverlays: EMPTY_PI_SUBAGENTS_OVERLAYS,
    target: { agentKey: agentInfo.name, category: agentInfo.category ?? '' },
    harness: 'opencode',
  })

  applyAgentOverlayPass(
    result,
    categoryOverlay?.value,
    permissionRules,
    routing,
    'category',
  )
  applyAgentOverlayPass(
    result,
    exactOverlay?.value,
    permissionRules,
    routing,
    'agent',
  )
  // `sketcher` is a primary agent whatever an overlay's `mode` says.
  if (agentInfo.name === SKETCHER_AGENT) result.mode = 'primary'

  return {
    name: agentInfo.name,
    config: result,
    permission: hasPermissionOverlay
      ? { kind: 'managed', rules: permissionRules }
      : { kind: 'unmanaged' },
  }
}

/**
 * Apply one overlay pass (category, then agent) to `target`: the routing
 * resolver's `model`/`variant` answer (only when this pass is where it won),
 * followed by the pass's own non-routing overlay fields and
 * permission/skills accumulation. Mirrors the pre-resolver two-pass
 * structure exactly so key insertion order is unaffected when no harness
 * block or profile changes the winning layer.
 */
function applyAgentOverlayPass(
  target: AgentConfig,
  overlay: Record<string, unknown> | undefined,
  permissionRules: PermissionRuleTriple[],
  routing: RoutingResolution,
  level: 'agent' | 'category',
): void {
  if (routing.source.model?.level === level) {
    applyRoutingModel(target, routing.model)
  }
  if (routing.source.qualifier?.level === level) {
    target.variant = routing.qualifier
  }

  if (overlay === undefined) return
  applyOverlayObjectFields(target, overlay)

  if (isRecord(overlay.permission)) {
    addPermissionRules(permissionRules, overlay.permission)
  }
  if (Array.isArray(overlay.skills)) {
    addManagedSkillRules(permissionRules, overlay.skills)
  }
}

/** `model: null` means "restore inheritance" — remove any emitted model. */
function applyRoutingModel(
  target: AgentConfig,
  model: string | null | undefined,
): void {
  if (model === null) {
    delete target.model
  } else if (model !== undefined) {
    target.model = model
  }
}

function overlayControlsPermission(
  overlay: Record<string, unknown> | undefined,
): boolean {
  return (
    overlay !== undefined &&
    (Object.hasOwn(overlay, 'permission') || Object.hasOwn(overlay, 'skills'))
  )
}

// `model`/`variant` are no longer read from here — see `applyAgentOverlayPass`
// and `resolveRouting`. Every other overlay-assignable field is copied by its
// own guarded assignment, in this order, so key insertion order is unchanged.
// The config schema already types each field, so the guards drop nothing a
// validated overlay can hold.
function applyOverlayObjectFields(
  target: AgentConfig,
  overlay: Record<string, unknown>,
): void {
  if (typeof overlay.temperature === 'number') {
    target.temperature = overlay.temperature
  }
  if (typeof overlay.top_p === 'number') target.top_p = overlay.top_p
  if (isAgentMode(overlay.mode)) target.mode = overlay.mode
  if (typeof overlay.color === 'string') target.color = overlay.color
  if (typeof overlay.steps === 'number') target.steps = overlay.steps
  if (typeof overlay.hidden === 'boolean') target.hidden = overlay.hidden
}

function addPermissionRules(
  rules: PermissionRuleTriple[],
  permission: Record<string, unknown>,
): void {
  for (const [tool, rule] of Object.entries(permission)) {
    if (isPermissionSettingValue(rule)) {
      rules.push({ permission: tool, pattern: '*', setting: rule })
      continue
    }
    if (!isRecord(rule)) continue
    for (const [pattern, setting] of Object.entries(rule)) {
      if (isPermissionSettingValue(setting)) {
        rules.push({ permission: tool, pattern, setting })
      }
    }
  }
}

function addManagedSkillRules(
  rules: PermissionRuleTriple[],
  skills: unknown[],
): void {
  rules.push({
    permission: 'skill',
    pattern: '*',
    setting: 'deny',
    fromSkillsList: true,
  })
  for (const skill of skills) {
    if (typeof skill === 'string') {
      rules.push({
        permission: 'skill',
        pattern: skill,
        setting: 'allow',
        fromSkillsList: true,
      })
    }
  }
}

function isPermissionSettingValue(value: unknown): value is PermissionSetting {
  return value === 'ask' || value === 'allow' || value === 'deny'
}

/**
 * Collect commands from a directory. The bundled commands/ directory was removed
 * (all commands converted to skills), but this path is retained for backward
 * compatibility with any future bundled commands or external tooling.
 * walkDir returns an empty array when the directory does not exist.
 */
function collectCommands(
  dir: string,
  disabledCommands: string[],
): Record<string, PlannedCommand> {
  const commands: Record<string, PlannedCommand> = {}
  const commandList = findCommandsInDir(dir)

  for (const commandInfo of commandList) {
    const cleanName = commandInfo.name.replace(/^\//, '')
    if (disabledCommands.includes(cleanName)) continue

    const config = loadCommandAsConfig(commandInfo)
    if (config) {
      // Prefix commands without a colon with 'systematic:'
      const prefixedName = cleanName.includes(':')
        ? cleanName
        : `systematic:${cleanName}`
      commands[prefixedName] = config
    }
  }

  return commands
}

function collectSkillsAsCommands(
  dir: string,
  disabledSkills: string[],
): Record<string, PlannedCommand> {
  const commands: Record<string, PlannedCommand> = {}
  const skillList = findSkillsInDir(dir)

  for (const skillInfo of skillList) {
    if (disabledSkills.includes(skillInfo.name)) continue

    const loaded = loadSkill(skillInfo)
    if (loaded) {
      if (loaded.userInvocable === false) continue

      commands[loaded.prefixedName] = loadSkillAsCommand(loaded)
    }
  }

  return commands
}

/**
 * Convert a discovered (non-bundled) skill into a command entry.
 *
 * Every discovered skill's command inlines its full body via
 * `wrapSkillTemplate`. The resulting template goes through OpenCode's native
 * command processing (argument substitution and `!`-backtick snippet
 * execution) — the same handling OpenCode's own skill command gets when
 * Systematic doesn't shadow it.
 *
 * The command carries no `agent`, `model` or `subtask`. Those values are
 * unvalidated user input, so they travel in `AssetPlan.discoveredRouting` and
 * each host decides what it can honor.
 */
function loadDiscoveredSkillAsCommand(skill: DiscoveredSkill): PlannedCommand {
  const description = skill.description || `${skill.name} skill`

  // Body was read once at discovery time (DiscoveredSkill.body); no re-read.
  return {
    template: wrapSkillTemplate(skill.skillPath, skill.body),
    description,
  }
}

/** The `agent`, `model` and `subtask` a discovered skill declares, omitting absent ones. */
function declaredRoutingOf(skill: DiscoveredSkill): DeclaredRouting {
  const { agent, model, subtask } = skill.frontmatter
  return {
    ...(agent === undefined ? {} : { agent }),
    ...(model === undefined ? {} : { model }),
    ...(subtask === undefined ? {} : { subtask }),
  }
}

/**
 * Collect discovered (non-bundled) user/project skills as command entries.
 * Never throws: `discoverSkills` is defect-swallowing by contract,
 * and any unexpected error reading/parsing an individual skill degrades to
 * skipping that skill rather than aborting emission (hook-defect-swallow
 * learning — config hook code must not throw).
 */
function collectDiscoveredSkillsAsCommands(
  startDir: string,
  homeDir: string,
  configDir: string,
  opencodeConfigDirOverride: string | undefined,
  disabledCommands: string[],
): {
  commands: Record<string, PlannedCommand>
  routing: Record<string, DeclaredRouting>
} {
  const commands: Record<string, PlannedCommand> = {}
  const routing: Record<string, DeclaredRouting> = {}

  let discovered: DiscoveredSkill[]
  try {
    discovered = discoverSkills({
      startDir,
      homeDir,
      configDir,
      opencodeConfigDirOverride,
    })
  } catch {
    // Config hook code must not throw (hook-defect-swallow): degrade to no
    // discovered commands this pass rather than aborting the whole config hook.
    return { commands, routing }
  }

  for (const skill of discovered) {
    if (skill.frontmatter.userInvocable === false) continue
    // A discovered skill registers as a command under its bare name; the
    // strict `disabled_skills` enum only accepts bundled names, so the
    // free-form `disabled_commands` field is the suppression path here.
    if (disabledCommands.includes(skill.name)) continue

    try {
      commands[skill.name] = loadDiscoveredSkillAsCommand(skill)
      const declared = declaredRoutingOf(skill)
      if (Object.keys(declared).length > 0) routing[skill.name] = declared
    } catch {
      // Config hook code must not throw (hook-defect-swallow): skip this
      // skill; never let one bad SKILL.md abort emission for the rest.
    }
  }

  return { commands, routing }
}

/**
 * Why a seat name cannot be an agent name, or `undefined` when it can. A seat
 * collides with every bundled agent name (disabled ones too, because enabling
 * the agent later would clash) and with every agent the host owns or already
 * has. `sketcher` is the exception: it is opt-in, so its name is free until
 * the plan would publish it.
 */
function seatNameProblem(
  name: string,
  inventory: BundledAgentInventory,
  nativeAgentNames: ReadonlySet<string>,
  emitSketcher: boolean,
): string | undefined {
  if (
    Object.hasOwn(inventory.aliases, name) &&
    (name !== SKETCHER_AGENT || emitSketcher)
  ) {
    return `collides with the bundled agent "${name}"`
  }
  if (HOST_RESERVED_AGENT_NAMES.includes(name) || nativeAgentNames.has(name)) {
    return `collides with the host agent "${name}"`
  }
  return undefined
}

/**
 * Emit each `council_seats` entry as a planned agent: a copy of the
 * bundled `councillor` (same prompt, `tools:` and permissions, overlays
 * included) with the seat's model and variant and its own description marker.
 * A seat is a planned agent like any other, so each host's read-only handling
 * reaches it. Seats come out in name order, whatever order they were written.
 *
 * The councillor is read from the bundle even when `disabled_agents` or an
 * overlay switches it off: seats are how an operator replaces it.
 */
function collectSeatAgents(
  seats: Readonly<Record<string, CouncilSeat>>,
  inventory: BundledAgentInventory,
  nativeAgentNames: ReadonlySet<string>,
  overlays: ResolvedAgentOverlaySet,
  rawOverlays: SourcedOverlayConfigMap,
  readOnlyConfig: ReadOnlyConfigView,
  emitSketcher: boolean,
  host: OrchestratorHost,
): Record<string, PlannedAgent> {
  const names = Object.keys(seats).sort()
  const planned: Record<string, PlannedAgent> = {}
  if (names.length === 0) return planned

  const councillor = Object.values(inventory.agentsByQualifiedId).find(
    (agent) => agent.key === COUNCILLOR_AGENT,
  )
  if (councillor === undefined) {
    throw new Error(
      `council_seats needs the bundled "${COUNCILLOR_AGENT}" agent, which this package does not ship`,
    )
  }
  const info = {
    name: councillor.key,
    file: councillor.file,
    category: councillor.category,
  }
  for (const name of names) {
    const problem = seatNameProblem(
      name,
      inventory,
      nativeAgentNames,
      emitSketcher,
    )
    if (problem !== undefined) {
      throw new Error(`council_seats."${name}" ${problem}`)
    }
    const seat = seats[name]
    const config = loadAgentAsConfig(info, name)
    if (seat === undefined || config === null) {
      throw new Error(
        `council_seats."${name}" could not be built from the bundled "${COUNCILLOR_AGENT}" agent`,
      )
    }
    const copy = overlayDefinition(config, info, overlays, rawOverlays, host)
    // The seat's own routing replaces whatever the councillor's overlays said.
    const { variant: _inherited, ...rest } = copy.config
    planned[name] = withChildControlDenies(
      withReadOnlyDenies(
        {
          ...copy,
          name,
          config: {
            ...rest,
            model: seat.model,
            ...(seat.variant !== undefined && { variant: seat.variant }),
          },
        },
        readOnlyConfig,
      ),
    )
  }
  return planned
}

/**
 * Replace the orchestrator's prompt with the composed one: the agent file's
 * body, the council roster, the host section and the operator's append. Done
 * once, when the plan is built, so every turn of the session sees the same
 * bytes. Only the bundled orchestrator is touched, and only when the plan
 * emitted it (a native agent of that name, `disabled_agents` and an overlay's
 * `disable` all leave nothing to compose).
 */
function composeOrchestrator(
  agents: Record<string, PlannedAgent>,
  options: {
    seats: Readonly<Record<string, CouncilSeat>> | undefined
    host: OrchestratorHost
    routingAppend: string | undefined
  },
): string | undefined {
  const planned = agents[ORCHESTRATOR_AGENT]
  const base = planned?.config.prompt
  if (planned === undefined || base === undefined) return undefined
  agents[ORCHESTRATOR_AGENT] = {
    ...planned,
    config: {
      ...planned.config,
      prompt: composeOrchestratorPrompt({
        base,
        host: options.host,
        // The roles and seats the plan really holds, not the ones the base
        // text or the config names.
        agents: Object.keys(agents),
        ...(options.seats !== undefined && {
          seats: Object.fromEntries(
            Object.entries(options.seats).filter(([name]) =>
              Object.hasOwn(agents, name),
            ),
          ),
        }),
        ...(options.routingAppend !== undefined && {
          routingAppend: options.routingAppend,
        }),
      }),
    },
  }
  return base
}

/** The bootstrap's own skill, left out of the list from every source: its text is what `sketcher` is kept free of. */
const SKETCHER_OMITTED_SKILL = 'using-systematic'

/** Bundled skills whose work needs subagent dispatch, which `sketcher`'s one shell cannot do, so its list leaves them out. */
export const SKETCHER_DISPATCH_SKILLS: ReadonlySet<string> = new Set([
  'ce:connect',
  'ce:ideate',
  'ce:plan',
  'ce:review',
  'deepen-plan',
  'document-review',
  'orchestrating-subagents',
  'resolve-pr-feedback',
  'writing-skills',
])

/** Left out of `sketcher`'s list from every source, a same-named user or project skill included. */
function isOmittedFromSketcher(name: string): boolean {
  return name === SKETCHER_OMITTED_SKILL || SKETCHER_DISPATCH_SKILLS.has(name)
}

/** The rules the user's overlays wrote, which follow the agent file's own rules in a managed list. */
function userSkillRules(planned: PlannedAgent): PermissionRuleTriple[] {
  if (planned.permission.kind !== 'managed') return []
  const own = permissionMapToTriples(planned.config.permission).length
  return planned.permission.rules
    .slice(own)
    .filter((rule) => rule.permission === 'skill')
}

function isUnder(dir: string, file: string): boolean {
  const relative = path.relative(dir, file)
  return !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** The OpenCode config directories that are the user's: the home `.opencode` and `OPENCODE_CONFIG_DIR`. */
function userOpencodeDirs(input: AssetPlanInput): string[] {
  return [
    path.join(input.homeDir, '.opencode'),
    ...(input.opencodeConfigDirOverride === undefined
      ? []
      : [input.opencodeConfigDirOverride]),
  ].map((dir) => path.resolve(dir))
}

/**
 * Whether a discovery root scanned at `dir` belongs to the project. A
 * `.opencode` root is the user's only when it is the home `.opencode` directory
 * or `OPENCODE_CONFIG_DIR` itself, and every root is the user's when the plan
 * was built for the home directory.
 */
function isProjectRoot(
  root: DiscoveredSkill['root'],
  dir: string,
  input: AssetPlanInput,
): boolean {
  if (path.resolve(input.directory) === path.resolve(input.homeDir))
    return false
  if (root === 'project-claude' || root === 'project-agents') return true
  if (root !== 'project-opencode') return false
  return !userOpencodeDirs(input).includes(path.resolve(dir))
}

/** A listed skill is the user's when it sits under a `skill` or `skills` folder of a user config directory. */
function isProjectSkill(
  skill: DiscoveredSkill,
  input: AssetPlanInput,
): boolean {
  const scanned = userOpencodeDirs(input).find((dir) =>
    ['skill', 'skills'].some((sub) =>
      isUnder(path.join(dir, sub), skill.skillPath),
    ),
  )
  return isProjectRoot(skill.root, scanned ?? skill.skillPath, input)
}

/**
 * Bundled, user and project skills as list candidates. Project roots are not
 * scanned unless asked for, so a project skill never replaces a same-named
 * user skill. Never throws: discovery that fails lists nothing.
 */
function collectSketcherCandidates(
  input: AssetPlanInput,
  enabledSkills: readonly string[],
  includeProject: boolean,
): {
  bundled: SketcherSkillCandidate[]
  user: SketcherSkillCandidate[]
  project: SketcherSkillCandidate[]
} {
  const enabled = new Set(enabledSkills)
  const bundled = findSkillsInDir(input.bundledSkillsDir)
    .filter(
      (info) => enabled.has(info.name) && !isOmittedFromSketcher(info.name),
    )
    .map((info) => ({
      name: info.name,
      description: info.description,
      path: info.skillFile,
      disableModelInvocation: info.disableModelInvocation === true,
    }))
  const user: SketcherSkillCandidate[] = []
  const project: SketcherSkillCandidate[] = []
  let discovered: DiscoveredSkill[] = []
  try {
    discovered = discoverSkills({
      startDir: input.directory,
      homeDir: input.homeDir,
      configDir: input.opencodeConfigDir,
      opencodeConfigDirOverride: input.opencodeConfigDirOverride,
      skipRoot: (root, dir) =>
        !includeProject && isProjectRoot(root, dir, input),
    })
  } catch {
    // Plan code must not throw: a failed discovery lists no discovered skills.
  }
  for (const skill of discovered) {
    if (isOmittedFromSketcher(skill.name)) continue
    const candidate = {
      name: skill.name,
      description: skill.description,
      path: skill.skillPath,
      disableModelInvocation: skill.frontmatter.disableModelInvocation === true,
    }
    ;(isProjectSkill(skill, input) ? project : user).push(candidate)
  }
  return { bundled, user, project }
}

/**
 * Replace `sketcher`'s prompt with the composed one: the agent file's body with
 * the configured tool line, then the skills list. Done once, when the plan is
 * built, so every request sees the same bytes.
 */
function composeSketcher(
  agents: Record<string, PlannedAgent>,
  input: AssetPlanInput,
  enabledSkills: readonly string[],
): void {
  const planned = agents[SKETCHER_AGENT]
  const base = planned?.config.prompt
  if (planned === undefined || base === undefined) return
  const { tools, project_skills } = input.config.sketcher
  agents[SKETCHER_AGENT] = {
    ...planned,
    config: {
      ...planned.config,
      prompt: composeSketcherPrompt({
        base,
        tools,
        skills: selectSketcherSkills({
          ...collectSketcherCandidates(input, enabledSkills, project_skills),
          includeProject: project_skills,
          rules: userSkillRules(planned),
        }),
      }),
    },
  }
}

/**
 * Read `orchestrator_routing_file` once. A path under the home directory
 * resolves against the plan's `homeDir`. A path that is not absolute on the
 * running platform is refused before it is opened. A file that is missing, is not a
 * regular file, is over the cap or is not UTF-8 stops the plan with an error
 * that names the field and the path as written.
 */
function readRoutingAppend(routingFile: string, homeDir: string): string {
  const resolved = routingFile.startsWith('~/')
    ? path.join(homeDir, routingFile.slice(2))
    : routingFile
  const failure = (reason: string): Error =>
    new Error(`orchestrator_routing_file "${routingFile}" ${reason}`)
  // The config accepts a drive-letter path on every platform. Where it is not
  // absolute (a POSIX host), opening it would resolve against the working
  // directory and could read an unintended local file into the prompt.
  if (!path.isAbsolute(resolved)) {
    throw failure(
      'is not absolute here: expected an absolute path or a path starting with ~/',
    )
  }
  const read = readBytesBounded(resolved, MAX_ORCHESTRATOR_ROUTING_BYTES)
  switch (read.kind) {
    case 'bytes':
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(read.bytes)
      } catch {
        throw failure('is not valid UTF-8')
      }
    case 'absent':
      throw failure('does not exist')
    case 'not-regular':
      throw failure('is not a regular file')
    case 'too-large':
      throw failure(`is larger than ${MAX_ORCHESTRATOR_ROUTING_BYTES} bytes`)
    case 'failed':
      throw failure('could not be read')
  }
}

function collectEnabledSkillNames(
  dir: string,
  disabledSkills: string[],
): string[] {
  const disabledSet = new Set(disabledSkills)
  return findSkillsInDir(dir)
    .filter((skillInfo) => !disabledSet.has(skillInfo.name))
    .map((skillInfo) => skillInfo.name)
}

/**
 * Whether the host may be told to make this emitted agent the default: it is a
 * primary agent and is not hidden. The v1 host rejects a hidden explicit
 * default, so a hidden orchestrator (a `hidden` overlay on it or its category)
 * is never nominated.
 */
function isNominatableDefault(planned: PlannedAgent | undefined): boolean {
  return planned?.config.mode === 'primary' && planned.config.hidden !== true
}

/**
 * Build the asset plan. The collection order below is load-bearing: warnings
 * and diagnostics from the collectors reach the console in this order, and the
 * v1 goldens pin them.
 */
export function buildAssetPlan(input: AssetPlanInput): AssetPlan {
  const { config, overlays, bundledSkillsDir, bundledAgentsDir } = input
  const nativeAgentNames = new Set(input.nativeAgentNames)
  const host = input.host ?? 'opencode-v1'
  const emitSketcher = host === 'opencode-v2' && config.sketcher.enabled

  const skillCommands = collectSkillsAsCommands(
    bundledSkillsDir,
    config.disabled_skills,
  )
  const enabledSkills = collectEnabledSkillNames(
    bundledSkillsDir,
    config.disabled_skills,
  )
  const inventory = buildBundledAgentInventory(
    bundledAgentsDir,
    config.disabled_agents,
  )

  const validatedOverlays = validateAgentOverlays({
    inventory,
    overlays,
    nativeAgents: Object.fromEntries(
      input.nativeAgentNames.map((name) => [name, true]),
    ),
    enabledSkills,
  })
  const resolvedOverlays = resolveAgentOverlaySet(validatedOverlays)
  const agents = collectAgents(
    bundledAgentsDir,
    config.disabled_agents,
    nativeAgentNames,
    resolvedOverlays,
    overlays,
    config,
    emitSketcher,
    host,
  )
  Object.assign(
    agents,
    collectSeatAgents(
      config.council_seats ?? {},
      inventory,
      nativeAgentNames,
      resolvedOverlays,
      overlays,
      config,
      emitSketcher,
      host,
    ),
  )
  // The orchestrator's prompt, and the routing file it appends, exist only
  // when the plan emits the orchestrator: a disabled orchestrator reads
  // nothing and composes nothing.
  let orchestratorBase: string | undefined
  let routingAppend: string | undefined
  if (agents[ORCHESTRATOR_AGENT] !== undefined) {
    routingAppend =
      config.orchestrator_routing_file === undefined
        ? undefined
        : readRoutingAppend(config.orchestrator_routing_file, input.homeDir)
    orchestratorBase = composeOrchestrator(agents, {
      seats: config.council_seats,
      host,
      routingAppend,
    })
  }
  // With the key off, an agent named `sketcher` is a council seat and keeps its own prompt.
  if (emitSketcher) composeSketcher(agents, input, enabledSkills)

  const bundledCommands = collectCommands(
    input.bundledCommandsDir,
    config.disabled_commands,
  )

  const discovered =
    config.skills_as_commands !== false
      ? collectDiscoveredSkillsAsCommands(
          input.directory,
          input.homeDir,
          input.opencodeConfigDir,
          input.opencodeConfigDirOverride,
          config.disabled_commands,
        )
      : { commands: {}, routing: {} }

  return {
    skillsDir: bundledSkillsDir,
    enabledSkills,
    agents,
    commands: {
      ...bundledCommands,
      ...skillCommands,
      ...discovered.commands,
    },
    discoveredRouting: discovered.routing,
    ...(isNominatableDefault(agents[ORCHESTRATOR_AGENT]) && {
      defaultAgent: ORCHESTRATOR_AGENT,
    }),
    ...(routingAppend !== undefined && { routingAppend }),
    ...(orchestratorBase !== undefined && { orchestratorBase }),
  }
}
