import type { SketcherTools } from './config-schema.js'
import type { V2Installer } from './opencode-v2.js'
import { BOOTSTRAP_ENTRY_KEY } from './opencode-v2-bootstrap.js'
import { SKETCHER_AGENT } from './sketcher.js'
import {
  buildMeterLines,
  type MeterStep,
  placeMeterLines,
  readMeterSteps,
} from './sketcher-meter.js'
import { isRecord } from './validation.js'

/**
 * The request limits for the `sketcher` agent on OpenCode v2.
 *
 * One `context` hook acts on a request only when its agent is `sketcher` and
 * its system text holds the bundled agent's composed prompt. A request whose
 * agent has another name, or a `sketcher` with a prompt of the user's own, is
 * left completely alone. For a bundled `sketcher` request the hook keeps only
 * the tool keys the configured setting selects, cuts Systematic's bootstrap
 * entry and the host's skills entry from the system text, and, for `shell`,
 * cuts the Code Mode catalog entry too. Entries are cut by their exact text, so nothing another plugin or
 * the host put in the same part is touched.
 *
 * A setting the host cannot offer is reported once per session and nothing
 * stands in for it. The one exception is `both` where the shell lives inside
 * `execute`: that is `execute` alone, with no report.
 *
 * The same hook inserts one meter line per finished `sketcher` step into the
 * request's messages, built from the stored steps and never written to the
 * session. A failure there leaves the messages as they were and is reported
 * once per session.
 *
 * Registration fails closed. A failed `hook` call rejects, and `setupOpenCodeV2`
 * then leaves `sketcher` out of the plan: without this hook the agent would
 * carry the host's full tool list and the bootstrap.
 */

/** The host prefixes a plugin's instruction keys with `api/`. */
export const SKETCHER_BOOTSTRAP_INSTRUCTION_KEY = `api/${BOOTSTRAP_ENTRY_KEY}`

/** The host's own Code Mode catalog entry. */
export const CODEMODE_INSTRUCTION_KEY = 'core/codemode'

/** The host's own skills list and skill-tool instruction entry. */
export const SKILL_GUIDANCE_INSTRUCTION_KEY = 'core/skill-guidance'

const SHELL_TOOL = 'shell'
const EXECUTE_TOOL = 'execute'

/** Sessions remembered as already reported, so a long-lived host stays bounded. */
const REMEMBERED_SESSIONS = 512

/** What the hook does to one bundled `sketcher` request. */
export interface SketcherDecision {
  /** The tool keys left in the request. */
  keep: readonly string[]
  /** The instruction entry keys cut from the system text. */
  cutKeys: readonly string[]
  /** Why the setting cannot be offered as written, when it cannot. */
  diagnostic?: string
}

export interface SketcherRequestFacts {
  agent: string
  /** The text of each system part, in order. */
  systemTexts: readonly string[]
  /** The tool keys the host built for the request. */
  toolKeys: readonly string[]
  tools: SketcherTools
  /** The bundled agent's composed system text. */
  composed: string
}

/** The agent's own prompt is present as a system part. Surrounding whitespace is ignored. */
function carriesComposedText(
  systemTexts: readonly string[],
  composed: string,
): boolean {
  const wanted = composed.trim()
  return wanted !== '' && systemTexts.some((text) => text.trim() === wanted)
}

function unrealizable(setting: string, missing: string): string {
  return `sketcher.tools is "${setting}" but this host offers no ${missing} to the agent; it is not substituted`
}

function selectTools(
  tools: SketcherTools,
  toolKeys: readonly string[],
): Pick<SketcherDecision, 'keep' | 'diagnostic'> {
  const hasShell = toolKeys.includes(SHELL_TOOL)
  const hasExecute = toolKeys.includes(EXECUTE_TOOL)
  switch (tools) {
    case 'shell':
      return hasShell
        ? { keep: [SHELL_TOOL] }
        : { keep: [], diagnostic: unrealizable(tools, 'direct shell tool') }
    case 'execute':
      return hasExecute
        ? { keep: [EXECUTE_TOOL] }
        : { keep: [], diagnostic: unrealizable(tools, 'execute tool') }
    case 'both':
      if (hasShell && hasExecute) return { keep: [SHELL_TOOL, EXECUTE_TOOL] }
      // The host has moved the shell inside `execute`: that is `execute` alone.
      if (hasExecute) return { keep: [EXECUTE_TOOL] }
      return {
        keep: hasShell ? [SHELL_TOOL] : [],
        diagnostic: unrealizable(
          tools,
          hasShell ? 'execute tool' : 'shell or execute tool',
        ),
      }
  }
}

/**
 * What to do to one request, or `undefined` when the request is not a bundled
 * `sketcher` request and must be left alone. Pure.
 */
export function decideSketcherRequest(
  facts: SketcherRequestFacts,
): SketcherDecision | undefined {
  if (facts.agent !== SKETCHER_AGENT) return undefined
  if (!carriesComposedText(facts.systemTexts, facts.composed)) return undefined
  const selected = selectTools(facts.tools, facts.toolKeys)
  const always = [
    SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
    SKILL_GUIDANCE_INSTRUCTION_KEY,
  ]
  return {
    ...selected,
    cutKeys:
      facts.tools === 'shell' ? [...always, CODEMODE_INSTRUCTION_KEY] : always,
  }
}

/** The part's `{key, text}` instruction listing, or an empty list. */
function instructionEntries(part: Record<string, unknown>): unknown[] {
  const { metadata } = part
  if (!isRecord(metadata) || !isRecord(metadata.experimental)) return []
  const { instructions } = metadata.experimental
  return Array.isArray(instructions) ? instructions : []
}

/**
 * Remove the exact text of each named instruction entry from the system part
 * that lists it. An entry whose text is no longer in the part is left alone.
 * The host's listing is not edited.
 */
export function cutInstructionEntries(
  system: unknown,
  keys: readonly string[],
): void {
  if (!Array.isArray(system)) return
  for (const part of system) {
    if (!isRecord(part) || typeof part.text !== 'string') continue
    let text: string = part.text
    for (const entry of instructionEntries(part)) {
      if (
        !isRecord(entry) ||
        typeof entry.key !== 'string' ||
        typeof entry.text !== 'string' ||
        entry.text === '' ||
        !keys.includes(entry.key)
      ) {
        continue
      }
      const at = text.indexOf(entry.text)
      if (at === -1) continue
      text = text.slice(0, at) + text.slice(at + entry.text.length)
    }
    part.text = text
  }
}

function systemTextsOf(system: unknown): string[] {
  if (!Array.isArray(system)) return []
  return system.flatMap((part) =>
    isRecord(part) && typeof part.text === 'string' ? [part.text] : [],
  )
}

function keepOnly(tools: Record<string, unknown>, keep: readonly string[]) {
  for (const key of Object.keys(tools)) {
    if (!keep.includes(key)) delete tools[key]
  }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

function hasAssistantMessage(messages: readonly unknown[]): boolean {
  return messages.some(
    (message) => isRecord(message) && message.role === 'assistant',
  )
}

/** The `provider/model` keys one model-list entry is known by, with its context window. */
function windowEntries(info: unknown): [string, number][] {
  if (!isRecord(info) || typeof info.providerID !== 'string') return []
  const limit = isRecord(info.limit) ? info.limit.context : undefined
  if (typeof limit !== 'number' || !(limit > 0)) return []
  const { providerID } = info
  return [info.modelID, info.id].flatMap((id): [string, number][] =>
    typeof id === 'string' ? [[`${providerID}/${id}`, limit]] : [],
  )
}

/** Context windows by `provider/model`, from the host's model list. */
function windowsOf(listed: unknown): Map<string, number> {
  const data = isRecord(listed) && Array.isArray(listed.data) ? listed.data : []
  return new Map(data.flatMap(windowEntries))
}

/** The session and message list of a request that may take meter lines. */
function meterTarget(
  event: Record<string, unknown>,
): { sessionID: string; messages: unknown[] } | undefined {
  const { sessionID, messages } = event
  if (typeof sessionID !== 'string' || sessionID === '') return undefined
  if (!Array.isArray(messages) || !hasAssistantMessage(messages)) {
    return undefined
  }
  return { sessionID, messages }
}

function oncePerSession(report: (message: string) => void) {
  const reported = new Set<string>()
  return (sessionID: string, message: string): void => {
    if (reported.has(sessionID)) return
    reported.add(sessionID)
    if (reported.size > REMEMBERED_SESSIONS) {
      const oldest = reported.values().next().value
      if (oldest !== undefined) reported.delete(oldest)
    }
    report(message)
  }
}

export const installSketcher: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  const planned = snapshot.plan.agents[SKETCHER_AGENT]
  if (planned === undefined) return
  const composed = planned.config.prompt
  if (composed === undefined) {
    throw new Error('the sketcher agent has no composed prompt')
  }
  const { tools } = snapshot.config.sketcher
  const reportOnce = oncePerSession(report)
  const reportMeterOnce = oncePerSession(report)
  // A model's window is read once per process, so a line never changes after it is rendered.
  const windowCache = new Map<string, number | undefined>()

  const windowsFor = async (
    steps: readonly MeterStep[],
    sessionID: string,
  ): Promise<ReadonlyMap<string, number>> => {
    const wanted = new Set(
      steps.flatMap((step) => (step.model === undefined ? [] : [step.model])),
    )
    const missing = [...wanted].filter((key) => !windowCache.has(key))
    if (missing.length > 0) {
      let listed: Map<string, number> | undefined
      try {
        listed = windowsOf(await ctx.model.list())
      } catch (error) {
        reportMeterOnce(
          sessionID,
          `sketcher meter lines have no context window: the model list failed: ${reasonOf(error)}`,
        )
      }
      for (const key of missing) windowCache.set(key, listed?.get(key))
    }
    const known = new Map<string, number>()
    for (const key of wanted) {
      const window = windowCache.get(key)
      if (window !== undefined) known.set(key, window)
    }
    return known
  }

  const addMeterLines = async (
    sessionID: string,
    messages: unknown[],
  ): Promise<void> => {
    try {
      const steps = readMeterSteps(await ctx.session.context({ sessionID }))
      const lines = buildMeterLines(
        steps,
        SKETCHER_AGENT,
        await windowsFor(steps, sessionID),
      )
      if (lines.size === 0) return
      const placed = placeMeterLines(messages, lines)
      messages.length = 0
      for (const message of placed) messages.push(message)
    } catch (error) {
      reportMeterOnce(
        sessionID,
        `sketcher meter lines are not added: ${reasonOf(error)}`,
      )
    }
  }

  // A request with no meter work returns synchronously, so the host waits only when a line may be added.
  const onContext = guard.sync(
    'sketcher context hook',
    (event: unknown): Promise<void> | undefined => {
      if (!isRecord(event) || typeof event.agent !== 'string') return
      const toolMap = isRecord(event.tools) ? event.tools : undefined
      if (toolMap === undefined) return
      const decision = decideSketcherRequest({
        agent: event.agent,
        systemTexts: systemTextsOf(event.system),
        toolKeys: Object.keys(toolMap),
        tools,
        composed,
      })
      if (decision === undefined) return
      keepOnly(toolMap, decision.keep)
      cutInstructionEntries(event.system, decision.cutKeys)
      if (decision.diagnostic !== undefined) {
        const sessionID =
          typeof event.sessionID === 'string' ? event.sessionID : ''
        reportOnce(sessionID, decision.diagnostic)
      }
      const target = meterTarget(event)
      return target && addMeterLines(target.sessionID, target.messages)
    },
  )

  // Not run through the never-throw guard: a rejected registration withholds the agent.
  await ctx.session.hook('context', onContext)
}
