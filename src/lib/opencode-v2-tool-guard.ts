import type { PermissionRuleTriple, PlannedAgent } from './asset-plan.js'
import type { V2Installer, V2Snapshot } from './opencode-v2.js'
import {
  dropRepeatedRules,
  permissionMapToTriples,
} from './opencode-v2-permissions.js'
import { CHILD_CONTROL_TOOL_NAMES } from './orchestrator.js'
import {
  decideReadOnlyCall,
  READ_ONLY_BASE_TOOLS,
  type ReadOnlyPolicy,
  readOnlyAgentNames,
  readOnlyPolicyOf,
} from './read-only-policy.js'

/**
 * Read-only tool guard for OpenCode v2.
 *
 * A v2 agent's own `permission:` rules are evaluated before a session's rules,
 * so a session-level allow lifts them, and `execute` (Code Mode) reaches
 * host-native tools no frontmatter key can name. This guard does not depend on
 * the host's rules. It registers one `execute.before` hook. The host triggers that hook for every
 * tool call a session makes, before the call is looked up or run: a call the
 * model makes directly, a call to a tool the agent was never offered, and each
 * call made from inside Code Mode, which arrives under the host-native tool
 * name (`opencode_*`) with the session's agent. The hook sees the agent's name
 * and the tool's name, and a throw fails that one call with the message as the
 * tool's error, leaving the session running.
 *
 * The rule is an allowlist keyed on the agent's name. A listed agent may call
 * only what `read-only-policy.ts` admits under its policy, read with the
 * agent's planned Systematic rules and what the event says of the call: the
 * tool's registration info (`event.info`), its namespace and the Code Mode
 * marker (`event.codemode`). Anything else, including a tool nothing there
 * admits, is refused. Every other agent is left alone. The
 * listed agents are the researcher and the roles and seats the plan emits. An
 * agent of a bundled name that another plugin defined first is not one the
 * plan created: the agent transform records it, and the hook leaves it alone.
 *
 * The writer roles (`designer`, `fixer`) and the scouts (`explorer`, `oracle`)
 * are guarded for dispatch only. Their own `task: deny` is an agent rule, and a
 * session-level allow lifts it, so without this one of them could start or
 * control other agents. The guard refuses the dispatch tool, the three
 * child-control tools, `automation_create`, `automation_update`,
 * `automation_resume` and the host's session tools that create, prompt or
 * interrupt for them and nothing else: their shell and file tools stay
 * allowed, and the `oracle`'s `edit` deny stays an agent rule.
 *
 * The throw is deliberate and is not routed through the adapter's never-throw
 * guard, which would swallow it and let the call run.
 *
 * Registration fails closed. A failed `hook` call is not swallowed here: it
 * rejects, and `setupOpenCodeV2` then leaves the agents this guard protects out
 * of the plan, because a read-only agent without its allowlist is not read-only.
 */

/**
 * The agents that are read-only whatever the config says: today the
 * connections researcher. The roles and seats the plan emits are named by
 * `readOnlyAgentNames` in `read-only-policy.ts`, which is the one source of
 * who is read-only and what they may call.
 */
export const READ_ONLY_AGENT_NAMES: readonly string[] = [
  'connections-researcher',
]

/** The tools every read-only agent may call. Matched by exact name. */
export const READ_ONLY_TOOL_ALLOWLIST: readonly string[] = READ_ONLY_BASE_TOOLS

export type ToolCallVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string }

const ALLOWED: ToolCallVerdict = { allowed: true }

/**
 * The bundled roles that may run commands or write files and so are not
 * read-only, but must never dispatch. Guarded only while the profile is on and
 * the plan emits them.
 */
const NO_DISPATCH_ROLE_NAMES: readonly string[] = [
  'designer',
  'fixer',
  'explorer',
  'oracle',
]

/**
 * The tools a no-dispatch role is refused: the v2 dispatch tool, the
 * child-control tools, `automation_create`, `automation_update`,
 * `automation_resume` and the host's `opencode_session_*` tools that create, prompt or interrupt. An
 * automation can start a child session of its creator on each run (a prompt
 * action to `{ subagent }`, or a code action that sends to one), and the host
 * starts it outside any tool call. Three calls can make one run: creating it,
 * resuming a paused one and updating one. A resume runs a due one-shot at once,
 * late, and the host scopes it by project, not by session, so any agent can
 * resume another's. An update can rewrite another session's automation to send
 * a prompt to any session in the project, at a time the caller picks.
 * `automation_list`, `automation_pause` and `automation_delete` stay allowed:
 * they start nothing. `opencode.session.create` starts an independent session with any
 * primary agent, `session.prompt` instructs any session and `session.interrupt`
 * stops one. `session.move` and `session.rename` stay allowed: they start
 * nothing.
 */
const DISPATCH_TOOLS: readonly string[] = [
  'subagent',
  ...CHILD_CONTROL_TOOL_NAMES,
  'automation_create',
  'automation_update',
  'automation_resume',
  'opencode_session_create',
  'opencode_session_prompt',
  'opencode_session_interrupt',
]

/** What the guard keeps for one guarded agent. */
export type GuardEntry =
  | {
      readonly kind: 'read-only'
      readonly policy: ReadOnlyPolicy
      /** The agent's planned rules: grants, and denies of what it may call. */
      readonly rules: readonly PermissionRuleTriple[]
    }
  | {
      /** Refused the dispatch tools only; every other tool is left to the host. */
      readonly kind: 'no-dispatch'
    }

export type GuardTable = ReadonlyMap<string, GuardEntry>

/** The researcher alone: what the guard enforces when nothing else is known. */
const RESEARCHER_TABLE: GuardTable = new Map(
  READ_ONLY_AGENT_NAMES.flatMap((name) => {
    const policy = readOnlyPolicyOf(name, {})
    return policy === undefined
      ? []
      : [[name, { kind: 'read-only', policy, rules: [] } satisfies GuardEntry]]
  }),
)

/** The rules the operator's overlays and the agent's own frontmatter wrote. */
function plannedRules(planned: PlannedAgent): readonly PermissionRuleTriple[] {
  // The adapter drops an earlier managed rule that a later one repeats with the
  // same written name and pattern before it translates the list. The guard
  // reads the same list, so a superseded grant cannot count as a live one.
  return planned.permission.kind === 'managed'
    ? dropRepeatedRules(planned.permission.rules)
    : permissionMapToTriples(planned.config.permission)
}

/**
 * The guard table for one setup: every read-only agent under the loaded
 * config, each with its policy and its planned rules. Roles and seats are
 * listed only when the plan emits them, so a user agent that merely shares a
 * role's name is left alone. Built once from the frozen snapshot.
 */
export function buildGuardTable(snapshot: V2Snapshot): GuardTable {
  const agents = snapshot.plan.agents
  const table = new Map<string, GuardEntry>()
  for (const name of readOnlyAgentNames(snapshot.config, agents)) {
    const policy = readOnlyPolicyOf(name, snapshot.config)
    if (policy === undefined) continue
    const planned = Object.hasOwn(agents, name) ? agents[name] : undefined
    table.set(name, {
      kind: 'read-only',
      policy,
      rules: planned === undefined ? [] : plannedRules(planned),
    })
  }
  for (const name of noDispatchRoleNames(agents)) {
    table.set(name, { kind: 'no-dispatch' })
  }
  return table
}

/** The no-dispatch roles the guard covers: those the plan emits. */
function noDispatchRoleNames(
  emitted: Readonly<Record<string, unknown>>,
): string[] {
  return NO_DISPATCH_ROLE_NAMES.filter((name) => Object.hasOwn(emitted, name))
}

/**
 * Every agent the guard protects under this config and plan: the read-only
 * agents and the no-dispatch roles. Setup leaves exactly these out of the plan when
 * the guard cannot register.
 */
export function guardedAgentNames(
  config: V2Snapshot['config'],
  emitted: Readonly<Record<string, unknown>>,
): string[] {
  return [
    ...readOnlyAgentNames(config, emitted),
    ...noDispatchRoleNames(emitted),
  ]
}

export interface DecideOptions {
  /** The guarded agents. Defaults to the researcher alone. */
  readonly table?: GuardTable
  /** The host's namespace for the tool, when it has one. */
  readonly namespace?: unknown
  /** The event carries the tool's registration info. */
  readonly hasInfo?: boolean
  /** The host's Code Mode marker. */
  readonly codemode?: unknown
  /** The call's arguments, read for a fetch's URL. */
  readonly input?: unknown
}

/** Pure decision: may `agent` call `tool`? Never throws. */
export function decideToolCall(
  agent: unknown,
  tool: unknown,
  options: DecideOptions = {},
): ToolCallVerdict {
  const table = options.table ?? RESEARCHER_TABLE
  const entry = typeof agent === 'string' ? table.get(agent) : undefined
  if (typeof agent !== 'string' || entry === undefined) return ALLOWED
  if (entry.kind === 'no-dispatch') {
    return typeof tool === 'string' && DISPATCH_TOOLS.includes(tool)
      ? {
          allowed: false,
          message: `The tool "${tool}" is not available to the ${agent} agent: it may not start or control other agents.`,
        }
      : ALLOWED
  }
  return decideReadOnlyCall(agent, entry.policy, {
    tool,
    namespace: options.namespace,
    hasInfo: options.hasInfo,
    codemode: options.codemode,
    input: options.input,
    rules: entry.rules,
  })
}

interface ToolCallEvent {
  readonly agent?: unknown
  readonly tool?: unknown
  readonly info?: unknown
  readonly codemode?: unknown
  readonly input?: unknown
}

/** `event.info.options.namespace`, or `undefined` when the host gave none. */
function namespaceOf(event: ToolCallEvent): unknown {
  const { info } = event
  if (typeof info !== 'object' || info === null || !('options' in info)) {
    return undefined
  }
  const { options } = info
  return typeof options === 'object' && options !== null
    ? (options as { namespace?: unknown }).namespace
    : undefined
}

/**
 * The hook body. Throws to refuse the call; returns quietly to allow it. The
 * table is closed over, so a later change to the config cannot widen it.
 */
function refuseOutsideAllowlist(
  table: GuardTable,
  held: ReadonlySet<string> | undefined,
): (event: ToolCallEvent) => void {
  return (event) => {
    if (typeof event.agent === 'string' && held?.has(event.agent)) return
    const verdict = decideToolCall(event.agent, event.tool, {
      table,
      namespace: namespaceOf(event),
      hasInfo: typeof event.info === 'object' && event.info !== null,
      codemode: event.codemode,
      input: event.input,
    })
    if (!verdict.allowed) throw new Error(verdict.message)
  }
}

export const installToolGuard: V2Installer = async ({ ctx, snapshot }) => {
  await ctx.tool.hook(
    'execute.before',
    refuseOutsideAllowlist(buildGuardTable(snapshot), snapshot.heldAgentNames),
  )
}
