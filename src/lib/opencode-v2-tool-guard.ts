import type { PermissionRuleTriple, PlannedAgent } from './asset-plan.js'
import type { V2Installer, V2Snapshot } from './opencode-v2.js'
import { permissionMapToTriples } from './opencode-v2-permissions.js'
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
 * host-native tools no frontmatter key can name. This guard does not use rules.
 * It registers one `execute.before` hook. The host triggers that hook for every
 * tool call a session makes, before the call is looked up or run: a call the
 * model makes directly, a call to a tool the agent was never offered, and each
 * call made from inside Code Mode, which arrives under the host-native tool
 * name (`opencode_*`) with the session's agent. The hook sees the agent's name
 * and the tool's name, and a throw fails that one call with the message as the
 * tool's error, leaving the session running.
 *
 * The rule is an allowlist keyed on the agent's name. A listed agent may call
 * only the tools its policy in `read-only-policy.ts` names (the base tools,
 * `webfetch` for the roles and seats, and an MCP tool the operator granted the
 * agent in its planned permission rules); anything else, including a tool this
 * code has never heard of, is refused. Every other agent is left alone. The
 * listed agents are the researcher and, with `orchestration.enabled` on, the
 * roles and seats the plan emits.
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
 * connections researcher. The roles and seats the `orchestration` key adds are
 * named by `readOnlyAgentNames` in `read-only-policy.ts`, which is the one
 * source of who is read-only and what they may call.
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

/** What the guard keeps for one read-only agent. */
export interface GuardEntry {
  readonly policy: ReadOnlyPolicy
  /** The agent's planned permission rules, read for the MCP grant check. */
  readonly rules: readonly PermissionRuleTriple[]
}

export type GuardTable = ReadonlyMap<string, GuardEntry>

/** The researcher alone: what the guard enforces when nothing else is known. */
const RESEARCHER_TABLE: GuardTable = new Map(
  READ_ONLY_AGENT_NAMES.map((name) => [
    name,
    { policy: { webfetch: false, mcp: false }, rules: [] },
  ]),
)

/** The rules the operator's overlays and the agent's own frontmatter wrote. */
function plannedRules(planned: PlannedAgent): readonly PermissionRuleTriple[] {
  return planned.permission.kind === 'managed'
    ? planned.permission.rules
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
      policy,
      rules: planned === undefined ? [] : plannedRules(planned),
    })
  }
  return table
}

export interface DecideOptions {
  /** The guarded agents. Defaults to the researcher alone. */
  readonly table?: GuardTable
  /** The host's namespace for the tool, when it has one. */
  readonly namespace?: unknown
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
  return decideReadOnlyCall(agent, entry.policy, {
    tool,
    namespace: options.namespace,
    rules: entry.rules,
  })
}

interface ToolCallEvent {
  readonly agent?: unknown
  readonly tool?: unknown
  readonly info?: unknown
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
): (event: ToolCallEvent) => void {
  return (event) => {
    const verdict = decideToolCall(event.agent, event.tool, {
      table,
      namespace: namespaceOf(event),
    })
    if (!verdict.allowed) throw new Error(verdict.message)
  }
}

export const installToolGuard: V2Installer = async ({ ctx, snapshot }) => {
  await ctx.tool.hook(
    'execute.before',
    refuseOutsideAllowlist(buildGuardTable(snapshot)),
  )
}
