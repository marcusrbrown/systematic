import fs from 'node:fs'
import path from 'node:path'
import type { Config, Hooks, PluginInput } from '@opencode-ai/plugin'
import {
  applyBootstrapContent,
  composeBootstrapContent,
  INTERNAL_AGENT_SIGNATURES,
} from './bootstrap.js'
import {
  createChildControl,
  createChildControlV1Tools,
  createResumeGuard,
  createV1ChildPort,
  type V1ChildClient,
} from './child-control.js'
import { type LoadConfigOptions, loadConfigWithSources } from './config.js'
import { createConfigHandler } from './config-handler.js'
import {
  createV1Diagnostics,
  type V1DiagnosticClient,
  type V1Diagnostics,
  type V1DiagnosticsOptions,
} from './opencode-v1-diagnostics.js'
import { createSearchTool, isSearchEnabled } from './search-tool.js'
import {
  createSkillOutputStore,
  createSkillTool,
  restoreCompactedSkillResults,
  restoreSkillOutput,
} from './skill-tool.js'
import { createSlimPreflight } from './slim-preflight.js'
import { isRecord } from './validation.js'

// The content-integrity gate reads this typed inventory instead of inferring
// hooks from the returned object shape. It lives with the hooks it describes:
// the OpenCode v1 adapter.
const REGISTERED_PLUGIN_HOOKS = [
  'config',
  'tool',
  'tool.execute.before',
  'tool.execute.after',
  'experimental.chat.messages.transform',
  'experimental.chat.system.transform',
] as const satisfies readonly (keyof Hooks)[]

// `tool.execute.before` is registered only while the orchestrator is emitted, so
// with it disabled the plugin returns the same five hooks it always has.
type RegisteredPluginHooks = Required<
  Pick<
    Hooks,
    Exclude<(typeof REGISTERED_PLUGIN_HOOKS)[number], 'tool.execute.before'>
  >
> &
  Pick<Hooks, 'tool.execute.before'>

export interface OpenCodeV1Deps {
  /**
   * Directory holding `skills/`, `agents/`, `commands/` and `package.json`.
   *
   * The caller supplies it because only the entry point knows where it sits
   * relative to the package root: `src/index.ts` and the bundled `dist/*.js`
   * chunks are both one level down, while this module is two levels down in
   * source. Computing it here would break the built artifact.
   */
  packageRoot: string
  /**
   * Deadline for one session lookup, in milliseconds. Internal seam so tests
   * need not wait for the default; not a config field.
   */
  lookupDeadlineMs?: number
  /**
   * Internal seam so tests can set the screen mode and move the toast clock;
   * not a config field.
   */
  diagnostics?: Pick<V1DiagnosticsOptions, 'interactive' | 'scheduler'>
}

/**
 * Sessions whose parent is remembered. A session's parent is written once,
 * when the session is created, so the answer never changes. A session pushed
 * out is looked up again on its next request.
 */
const REMEMBERED_SESSIONS = 512

/** How long a request waits for the host to answer a session lookup. */
const DEFAULT_LOOKUP_DEADLINE_MS = 2000

const getPackageVersion = (packageJsonPath: string): string => {
  try {
    if (!fs.existsSync(packageJsonPath)) return 'unknown'
    const content = fs.readFileSync(packageJsonPath, 'utf8')
    const parsed = JSON.parse(content) as { version?: string }
    return parsed.version ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/** Builds the hooks. Nothing here waits, so a failure is thrown from the call. */
const buildV1Hooks = (
  { client, directory }: PluginInput,
  {
    packageRoot,
    lookupDeadlineMs = DEFAULT_LOOKUP_DEADLINE_MS,
  }: OpenCodeV1Deps,
  diagnostics: V1Diagnostics,
  onSkippedProjectNotice: LoadConfigOptions['onSkippedProjectNotice'],
): Hooks => {
  const bundledSkillsDir = path.join(packageRoot, 'skills')
  const bundledAgentsDir = path.join(packageRoot, 'agents')
  const bundledCommandsDir = path.join(packageRoot, 'commands')
  const packageJsonPath = path.join(packageRoot, 'package.json')

  let hasLoggedInit = false
  let userOutputLimitSet = false
  const skillOutputStore = createSkillOutputStore()
  const { config } = loadConfigWithSources(directory, {
    warningSink: diagnostics.warn,
    onSkippedProjectNotice,
  })
  // Snapshot bootstrap once per plugin init so the cached system prefix stays
  // stable across requests. Custom bootstrap file edits take effect on restart.
  const bootstrapContent = composeBootstrapContent(config, {
    bundledSkillsDir,
    profile: 'opencode',
    report: diagnostics.error,
  })

  // Session id -> whether the session has a parent.
  const hasParentBySession = new Map<string, boolean>()

  /**
   * True only when the host says the session has a parent. A missing client
   * domain, a rejection, an error result and a payload that is not the
   * requested session (an empty object, another session's record) all read as
   * `false` and are not remembered, so the next request asks again and a
   * session whose parent cannot be read keeps the bootstrap. A lookup still
   * pending at the deadline is aborted and counts as a failed lookup, and a
   * late answer is not remembered.
   */
  const readHasParent = async (
    sessionID: string,
    signal: AbortSignal,
  ): Promise<boolean> => {
    try {
      const result: unknown = await client.session.get({
        path: { id: sessionID },
        signal,
      })
      if (
        !isRecord(result) ||
        result.error ||
        !isRecord(result.data) ||
        result.data.id !== sessionID
      ) {
        return false
      }
      const hasParent = typeof result.data.parentID === 'string'
      if (signal.aborted) return false
      hasParentBySession.set(sessionID, hasParent)
      if (hasParentBySession.size > REMEMBERED_SESSIONS) {
        const oldest = hasParentBySession.keys().next()
        if (!oldest.done) hasParentBySession.delete(oldest.value)
      }
      return hasParent
    } catch {
      return false
    }
  }

  const sessionHasParent = async (sessionID: string): Promise<boolean> => {
    const known = hasParentBySession.get(sessionID)
    if (known !== undefined) return known
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<false>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        resolve(false)
      }, lookupDeadlineMs)
    })
    try {
      return await Promise.race([
        readHasParent(sessionID, controller.signal),
        deadline,
      ])
    } finally {
      clearTimeout(timer)
    }
  }

  const configHandler = createConfigHandler({
    directory,
    bundledSkillsDir,
    bundledAgentsDir,
    bundledCommandsDir,
    report: diagnostics.warn,
  })

  // Child control is built once and attached to the returned hooks object only
  // while the latest config callback emitted the bundled orchestrator. The host
  // runs every plugin's config callback before it reads a plugin's `tool` map
  // or looks up a `tool.execute.before` hook (plugin/index.ts, tool/registry.ts
  // and session/tools.ts at v1.19.6), and it reads both from this same object,
  // so what the plan emitted and what is registered cannot disagree.
  const childControl = createChildControl({
    port: createV1ChildPort(client as unknown as V1ChildClient),
    deadlineMs: lookupDeadlineMs,
  })
  const childTools = createChildControlV1Tools(childControl)
  const resumeGuard = createResumeGuard(childControl)

  // Warns once per init when Slim is declared next to the orchestrator.
  const slimPreflight = createSlimPreflight({ directory }, diagnostics.warn)

  const tools: NonNullable<Hooks['tool']> = {
    systematic_skill: createSkillTool({
      bundledSkillsDir,
      disabledSkills: config.disabled_skills,
      outputStore: skillOutputStore,
    }),
    // Absent when `search.enabled` is false.
    ...(isSearchEnabled(config.search) && {
      systematic_search: createSearchTool({
        settings: config.search,
        unreadable: config.searchUnreadable,
      }),
    }),
  }

  const setChildControl = (emitted: boolean): void => {
    for (const [name, definition] of Object.entries(childTools)) {
      if (emitted) tools[name] = definition
      else delete tools[name]
    }
    if (emitted) hooks['tool.execute.before'] = resumeGuard
    else delete hooks['tool.execute.before']
  }

  const hooks: RegisteredPluginHooks = {
    config: async (incomingConfig: Config): Promise<void> => {
      // Host doesn't type tool_output in Config yet; recompute on every call.
      const configUnknown: unknown = incomingConfig
      userOutputLimitSet =
        isRecord(configUnknown) &&
        isRecord(configUnknown.tool_output) &&
        (configUnknown.tool_output.max_lines !== undefined ||
          configUnknown.tool_output.max_bytes !== undefined)
      // A plan that cannot be built throws here and attaches nothing.
      const { orchestratorEmitted } = await configHandler(incomingConfig)
      slimPreflight(incomingConfig, orchestratorEmitted)
      setChildControl(orchestratorEmitted)
    },

    tool: tools,

    'tool.execute.after': async (input: unknown, output: unknown) => {
      try {
        restoreSkillOutput(skillOutputStore, input, output, {
          userOutputLimitSet,
        })
      } catch {
        // Output restoration is best-effort and never blocks the host.
      }
    },

    // Request-only: clears the prune placeholder flag on skill results so the
    // model sees the stored body. Best effort; a throw would fail the turn.
    'experimental.chat.messages.transform': async (
      _input: unknown,
      output: unknown,
    ) => {
      try {
        restoreCompactedSkillResults(output)
      } catch {
        // Never blocks the host.
      }
    },

    'experimental.chat.system.transform': async (
      input: { sessionID?: string },
      output: { system: string[] },
    ) => {
      if (!hasLoggedInit) {
        hasLoggedInit = true
        const packageVersion = getPackageVersion(packageJsonPath)
        try {
          await client.app.log({
            body: {
              service: 'systematic',
              level: 'info',
              message: 'Systematic plugin initialized',
              extra: {
                version: packageVersion,
                bootstrapEnabled: config.bootstrap.enabled,
                disabledSkillsCount: config.disabled_skills.length,
                disabledAgentsCount: config.disabled_agents.length,
                disabledCommandsCount: config.disabled_commands.length,
              },
            },
          })
        } catch {
          // ignore logging failures to avoid blocking the hook
        }
      }

      // Skip for title generation requests
      const existingSystem = output.system.join('\n').toLowerCase()
      if (
        INTERNAL_AGENT_SIGNATURES.some((sig) =>
          existingSystem.includes(sig.toLowerCase()),
        )
      ) {
        try {
          await client.app.log({
            body: {
              service: 'systematic',
              level: 'info',
              message: 'Skipping bootstrap prompt injection for internal agent',
            },
          })
        } catch {
          // ignore logging failures to avoid blocking the hook
        }
        return
      }

      if (!bootstrapContent) return

      // A subagent has a narrow brief from its parent; it gets no bootstrap.
      if (
        input.sessionID !== undefined &&
        (await sessionHasParent(input.sessionID))
      ) {
        return
      }

      applyBootstrapContent(output, bootstrapContent)
    },
  }

  return hooks
}

/**
 * OpenCode v1 adapter: wires the shared core into the five v1 hooks. Its output is
 * pinned byte for byte by the v1 golden tests.
 */
export const createOpenCodeV1Hooks = async (
  input: PluginInput,
  deps: OpenCodeV1Deps,
): Promise<Hooks> => {
  const diagnostics = createV1Diagnostics({
    ...deps.diagnostics,
    client: input.client as unknown as V1DiagnosticClient,
    directory: input.directory,
  })
  const forgetSkippedNotices: (() => void)[] = []
  try {
    return buildV1Hooks(input, deps, diagnostics, (forget) => {
      forgetSkippedNotices.push(forget)
    })
  } catch (error) {
    // A plugin that did not start toasts nothing from the attempt, and the next
    // start reports the project file it skipped as if for the first time.
    diagnostics.discard()
    for (const forget of forgetSkippedNotices) forget()
    throw error
  }
}
