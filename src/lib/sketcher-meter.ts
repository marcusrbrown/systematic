import { isRecord } from './validation.js'

/**
 * The meter line of the `sketcher` agent, in FreeHand's format. One line per
 * finished `sketcher` step, a pure function of the stored step data, so a line
 * has the same bytes on every later request and after a host restart.
 *
 *   [harness] turn N | context C / W tokens | total in I (cached K) out O | $X.XX | M.M min elapsed
 *
 * Context is the step's whole prompt (input plus cache reads and writes). The
 * turn, the totals, the cost and the elapsed time count the steps the host
 * still stores, so after a compaction they start again at the first step after
 * it. The window, the cost and the elapsed time are left out when unknown.
 * Cost counts as unknown while the running total is zero: the host stores 0
 * for a model it has no price for.
 */

/** Prefix of the id on an inserted line message. */
export const METER_MESSAGE_PREFIX = 'sketcher-meter-'

export interface MeterTokens {
  readonly input: number
  readonly output: number
  readonly reasoning: number
  readonly cacheRead: number
  readonly cacheWrite: number
}

/** A stored assistant step, as far as the meter reads it. */
export interface MeterStep {
  readonly id: string
  readonly agent: string
  readonly model: string | undefined
  /** False while the step is running or when it never finished. */
  readonly finished: boolean
  readonly tokens: MeterTokens
  readonly cost: number
  readonly startedAt: number | undefined
  readonly endedAt: number | undefined
}

/** The key a context window is looked up by. */
export function modelKey(model: {
  readonly providerID: string
  readonly id: string
}): string {
  return `${model.providerID}/${model.id}`
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function instant(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function readTokens(value: unknown): MeterTokens {
  const tokens = isRecord(value) ? value : {}
  const cache = isRecord(tokens.cache) ? tokens.cache : {}
  return {
    input: count(tokens.input),
    output: count(tokens.output),
    reasoning: count(tokens.reasoning),
    cacheRead: count(cache.read),
    cacheWrite: count(cache.write),
  }
}

function readModel(value: unknown): string | undefined {
  if (!isRecord(value)) return undefined
  const { providerID, id } = value
  return typeof providerID === 'string' && typeof id === 'string'
    ? modelKey({ providerID, id })
    : undefined
}

/** The assistant messages of a session's stored context, in order. Anything else is skipped. */
export function readMeterSteps(stored: unknown): MeterStep[] {
  if (!Array.isArray(stored)) return []
  return stored.flatMap((message): MeterStep[] => {
    if (!isRecord(message) || message.type !== 'assistant') return []
    const { id, agent } = message
    if (typeof id !== 'string' || typeof agent !== 'string') return []
    const time = isRecord(message.time) ? message.time : {}
    return [
      {
        id,
        agent,
        model: readModel(message.model),
        finished: typeof message.finish === 'string',
        tokens: readTokens(message.tokens),
        cost: count(message.cost),
        startedAt: instant(time.created),
        endedAt: instant(time.completed) ?? instant(time.streamed),
      },
    ]
  })
}

const grouped = (value: number): string =>
  Math.round(value).toLocaleString('en-US')

interface Totals {
  input: number
  cached: number
  output: number
  cost: number
}

function formatLine(
  turn: number,
  step: MeterStep,
  totals: Totals,
  window: number | undefined,
  minutes: number | undefined,
): string {
  const { tokens } = step
  const context = tokens.input + tokens.cacheRead + tokens.cacheWrite
  const size = window === undefined ? '' : ` / ${grouped(window)}`
  const cost = totals.cost > 0 ? ` | $${totals.cost.toFixed(2)}` : ''
  const elapsed =
    minutes === undefined ? '' : ` | ${minutes.toFixed(1)} min elapsed`
  return (
    `[harness] turn ${turn} | context ${grouped(context)}${size} tokens` +
    ` | total in ${grouped(totals.input)} (cached ${grouped(totals.cached)})` +
    ` out ${grouped(totals.output)}${cost}${elapsed}`
  )
}

/**
 * The line of each finished step of `agent`, by assistant message id. Steps of
 * other agents and steps that never finished are skipped and not counted.
 * Totals and the turn number run over `agent`'s steps for the whole list.
 */
export function buildMeterLines(
  steps: readonly MeterStep[],
  agent: string,
  windows: ReadonlyMap<string, number>,
): Map<string, string> {
  const built = new Map<string, string>()
  const totals: Totals = { input: 0, cached: 0, output: 0, cost: 0 }
  let turn = 0
  let began: number | undefined
  for (const step of steps) {
    if (step.agent !== agent || !step.finished) continue
    turn += 1
    began ??= step.startedAt
    const { tokens } = step
    totals.input += tokens.input + tokens.cacheRead + tokens.cacheWrite
    totals.cached += tokens.cacheRead
    totals.output += tokens.output + tokens.reasoning
    totals.cost += step.cost
    const window =
      step.model === undefined ? undefined : windows.get(step.model)
    const minutes =
      began === undefined || step.endedAt === undefined
        ? undefined
        : Math.max(0, step.endedAt - began) / 60_000
    built.set(step.id, formatLine(turn, step, totals, window, minutes))
  }
  return built
}

function roleOf(message: unknown): unknown {
  return isRecord(message) ? message.role : undefined
}

function idOf(message: unknown): string | undefined {
  return isRecord(message) && typeof message.id === 'string'
    ? message.id
    : undefined
}

/**
 * A copy of `messages` with each step's line placed after the `tool` messages
 * that answer the step's assistant message, or right after it when no tool
 * message follows. Every step's line sits in the same place in every request.
 */
export function placeMeterLines(
  messages: readonly unknown[],
  lines: ReadonlyMap<string, string>,
): unknown[] {
  const placed: unknown[] = []
  let owed: string | undefined
  const settle = (): void => {
    if (owed === undefined) return
    const text = lines.get(owed)
    if (text !== undefined) {
      placed.push({
        id: `${METER_MESSAGE_PREFIX}${owed}`,
        role: 'user',
        content: [{ type: 'text', text }],
      })
    }
    owed = undefined
  }
  for (const message of messages) {
    if (roleOf(message) !== 'tool') settle()
    placed.push(message)
    if (roleOf(message) === 'assistant') {
      const id = idOf(message)
      if (id !== undefined && lines.has(id)) owed = id
    }
  }
  settle()
  return placed
}
