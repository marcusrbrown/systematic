/**
 * The orchestrator's system prompt, composed once per host at init.
 *
 * `agents/workflow/orchestrator.md` holds the routing text and the council
 * procedure. This module adds what depends on the operator's config and the
 * host: the council roster (the configured seats), a host section that names
 * only the tools that host has, and the operator's routing append.
 *
 * Every input is stable for the life of the plugin instance: the seat names and
 * providers from config, the host, and a file read once at setup. The result
 * carries no date, id, count or model id, so the orchestrator's system prefix is
 * the same bytes on every turn (R16). Anything that changes during a session
 * belongs in messages, never here.
 *
 * Pure, and imports nothing at runtime.
 */

export type OrchestratorHost = 'opencode-v1' | 'opencode-v2'

/**
 * The bundled agents the plan and the gates treat specially. Defined here, in
 * the module that imports nothing at runtime, so the plan, the hosts and the
 * content-integrity script all key to the same names.
 */
export const ORCHESTRATOR_AGENT = 'orchestrator'
export const COUNCILLOR_AGENT = 'councillor'

/**
 * The child-control tool names, defined once here: this module imports nothing
 * at runtime, so `child-control.ts` imports from it without a cycle.
 */
export const CHILD_MESSAGE_TOOL = 'systematic_task_message'
export const CHILD_STATUS_TOOL = 'systematic_task_status'
export const CHILD_CANCEL_TOOL = 'systematic_task_cancel'

/** The child-control tools both OpenCode hosts register while the orchestrator is emitted. */
export const CHILD_CONTROL_TOOL_NAMES = [
  CHILD_MESSAGE_TOOL,
  CHILD_STATUS_TOOL,
  CHILD_CANCEL_TOOL,
] as const

/** A seat as the roster reads it. Only the model's provider is used. */
export interface RosterSeat {
  readonly model: string
}

/** The provider part of a `provider/model` id. */
export function providerOf(model: string): string {
  const slash = model.indexOf('/')
  return slash > 0 ? model.slice(0, slash) : model
}

/**
 * The council roster: the seats in sorted order, each with its provider, and
 * the groups of seats that share a provider and so run one at a time. With no
 * seats the bundled `councillor` is the single seat.
 */
export function renderRoster(
  seats: Readonly<Record<string, RosterSeat>> | undefined,
): string {
  const names = Object.keys(seats ?? {}).sort()
  const lines = ['## Council roster', '']
  if (seats === undefined || names.length === 0) {
    lines.push(
      'Seats:',
      "- `councillor` (runs on the session's model)",
      '',
      'This is the only seat; run it alone.',
    )
    return lines.join('\n')
  }

  lines.push('Seats:')
  const byProvider = new Map<string, string[]>()
  for (const name of names) {
    const provider = providerOf(seats[name]?.model ?? '')
    lines.push(`- \`${name}\` (provider \`${provider}\`)`)
    byProvider.set(provider, [...(byProvider.get(provider) ?? []), name])
  }
  lines.push('')

  const shared = [...byProvider.entries()]
    .filter(([, members]) => members.length > 1)
    .sort(([a], [b]) => (a < b ? -1 : 1))
  if (shared.length === 0) {
    lines.push(
      'Every seat is on its own provider, so all seats run in parallel.',
    )
  } else {
    for (const [provider, members] of shared) {
      lines.push(
        `One at a time (shared provider \`${provider}\`): ${members.map((name) => `\`${name}\``).join(', ')}.`,
      )
    }
    lines.push('Every other seat runs in parallel with them.')
  }
  return lines.join('\n')
}

/** The tools and ids this host names, and only those. Both OpenCode hosts have the same three child-control tools. */
export function renderHostSection(host: OrchestratorHost): string {
  const dispatch =
    host === 'opencode-v1'
      ? "Dispatch a child with `task`. To continue a finished child, call `task` again with its `task_id`. Background is the default: set `background: true`, the call returns at once and the report reaches you as a completion notice. Use the foreground when the child's report is the direct input to your next step, or when you know the flag is off: the call blocks and returns the report. Background dispatch needs `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true` in the environment this host started from. Without it a `task` call blocks until the child finishes and `background: true` fails; if the host rejects a background dispatch that way, repeat the dispatch in the foreground."
      : "Dispatch a child with `subagent`. To continue a finished child, call `subagent` again with its `sessionID`. A dispatch always returns a handle at once, and the child's report reaches you when it goes idle. There is no blocking call: work that depends on a child's result waits for that report, so do other useful work or end your turn until it arrives."
  const states =
    host === 'opencode-v1'
      ? 'busy, retry, idle or gone'
      : 'running, finished, interrupted, gone or unknown'
  const [message, status, cancel] = CHILD_CONTROL_TOOL_NAMES
  return [
    '## This host',
    '',
    `${dispatch} For children you dispatched, you also have:`,
    '',
    `- \`${message}\`: send a note to a running child. The result says the note is stored and that its consumption is unconfirmed. An uncertain outcome is never resent.`,
    `- \`${status}\`: read a child's state (${states}).`,
    `- \`${cancel}\`: abort a running child. The result says whether the stop is confirmed.`,
    '',
    'Each of the three refuses a child you did not dispatch and names no other session.',
  ].join('\n')
}

/**
 * The agents the orchestrator's base text routes to by name, one bullet each:
 * the plan's key, and the name the bullet carries. Native dispatch takes the
 * bare agent name, so the two are the same string.
 */
const ROUTED_AGENTS = [
  { key: 'explorer', token: 'explorer' },
  { key: 'oracle', token: 'oracle' },
  { key: 'designer', token: 'designer' },
  { key: 'fixer', token: 'fixer' },
  {
    key: 'framework-docs-researcher',
    token: 'framework-docs-researcher',
  },
  {
    key: 'best-practices-researcher',
    token: 'best-practices-researcher',
  },
] as const

/** The council seats' route bullet, and the council section. */
const COUNCIL_ROUTE_LINE = /^- Council seats: .*\n/m
// Runs from the Council heading to the next heading of the same or a higher
// level (`#` or `##`), or to the end of the text. Deeper headings stay inside it.
const COUNCIL_SECTION = /\n## Council\n[\s\S]*?(?=\n#{1,2} |$)/

/**
 * The base text with the routes to agents that were not emitted removed: a
 * role's bullet when that role is absent, and the council route and section
 * when there is no council at all. With every agent present the base keeps its
 * bytes.
 */
function pruneBase(
  base: string,
  emitted: ReadonlySet<string>,
  council: boolean,
): string {
  let text = base
  for (const { key, token } of ROUTED_AGENTS) {
    if (emitted.has(key)) continue
    text = text.replace(new RegExp(`^- \`${token}\`: .*\\n`, 'm'), '')
  }
  if (!council)
    text = text.replace(COUNCIL_ROUTE_LINE, '').replace(COUNCIL_SECTION, '')
  return text
}

export interface OrchestratorPromptInput {
  /** The orchestrator agent file's body. */
  readonly base: string
  readonly host: OrchestratorHost
  /** The seats the plan emitted. */
  readonly seats?: Readonly<Record<string, RosterSeat>>
  /**
   * The names of the agents the plan emitted. A role missing from it has no
   * route in the prompt, and with no seat and no `councillor` there is no
   * council. Omitted, every bundled role and the `councillor` count as emitted.
   */
  readonly agents?: readonly string[]
  /** The text of `orchestrator_routing_file`, appended last. */
  readonly routingAppend?: string
}

/**
 * Base text, roster, host section, then the operator's append. The append only
 * adds to the tail; nothing before it depends on it.
 */
export function composeOrchestratorPrompt(
  input: OrchestratorPromptInput,
): string {
  const emitted = new Set(
    input.agents ?? [...ROUTED_AGENTS.map(({ key }) => key), COUNCILLOR_AGENT],
  )
  const hasSeats = Object.keys(input.seats ?? {}).length > 0
  const council = hasSeats || emitted.has(COUNCILLOR_AGENT)
  const parts = [pruneBase(input.base, emitted, council).trimEnd()]
  if (council) parts.push(renderRoster(input.seats))
  parts.push(renderHostSection(input.host))
  const append = input.routingAppend?.trim()
  if (append !== undefined && append !== '') parts.push(append)
  return parts.join('\n\n')
}
