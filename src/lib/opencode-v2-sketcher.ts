import { bounded } from './child-control.js'
import type { SketcherTools } from './config-schema.js'
import {
  type DiagnosticNotice,
  type DiagnosticReporter,
  diagnosticNotice,
} from './diagnostics.js'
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
 * One request hook, registered for the host's `context` and `compaction` request
 * kinds, acts on a request only when its agent is `sketcher` and one of its
 * system parts holds the bundled agent's composed prompt whole. The agent name
 * alone cannot tell the bundled agent from a user's own `sketcher`. Text around
 * the prompt in that part does not matter and is left as it is: a plugin listed
 * before this one can add its own there. A request whose agent has another
 * name, or a `sketcher` with a prompt of the user's own, is left completely
 * alone. For a bundled `sketcher` request the hook keeps only the
 * tool keys that `sketcher.tools` selects and the ids `sketcher.extra_tools`
 * lists, cuts Systematic's bootstrap entry
 * and the host's skills entry from the system text, and, for `shell`, cuts the
 * Code Mode catalog, the Code Mode agents guide and the MCP server instructions
 * too, which that agent cannot use; their update messages are not cut. Entries
 * are cut by their exact text, so nothing another plugin or the host put in the
 * same part is touched. The skills and bootstrap paragraphs of the host's own
 * update messages are cut from the message list the same way.
 *
 * The `compaction` kind is the host's summary request, built with the session's
 * agent, system text, tools and messages. It gets those cuts and no meter lines:
 * the host's text fallback for a summary groups the transcript by `user`
 * message and keeps only the newest group whole, so a line standing alone as
 * the newest group could take the place of the user's task, and a provider's
 * native compaction could replay the lines. The request therefore continues
 * the request before it only up to the first line.
 *
 * A `sketcher` request that is not recognised may still be meant for the bundled
 * agent: a plugin listed before this one can edit or replace its prompt. The
 * host's registered `sketcher` agent is then read, once per session, and if its
 * prompt is the bundled one the session is reported as running without these
 * limits. A `sketcher` with a prompt of the user's own is not reported. Nothing
 * waits for the read; one that fails or does not answer in time is made again
 * on a later request.
 *
 * A setting the host cannot offer is reported once per session and nothing
 * stands in for it. The one exception is `both` where the shell lives inside
 * `execute`: that is `execute` alone, with no report.
 *
 * A listed id is kept only when the request already offers it as a direct
 * tool; the hook adds none. Ids match literally. A listed id the request does
 * not offer is reported once per session per id, apart from the report of the
 * setting above. The instruction cuts follow `sketcher.tools` alone.
 *
 * Under `execute` or `both`, an MCP server that stays out of Code Mode
 * (`codemode: false`) has no way left to `sketcher` once its direct tools are
 * removed. After the request is limited, the hook reads the host's registered
 * tools and MCP servers and reports each such server once per session, saying
 * whether all or some of its offered tools were removed. A tool belongs to a
 * server when its registration stays out of Code Mode and its namespace is the
 * server's name as the host writes it. The reads are made for each request that
 * removed a possible MCP tool, so a server that connects late is seen; nothing
 * waits for them, and a read that fails or does not answer in time only skips
 * this report.
 *
 * On a `context` request the hook also inserts one meter line per finished
 * `sketcher` step into the request's messages, built from the stored steps and never written to the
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

/** The host's MCP server instructions entry (`<mcp_instructions>`); the host has it from 2.2.5. */
export const MCP_GUIDANCE_INSTRUCTION_KEY = 'core/mcp-guidance'

/** The host's guide to `agent()` and `llm()` in Code Mode scripts; the host has it from a version after 2.2.5. */
export const CODEMODE_AGENTS_INSTRUCTION_KEY = 'core/codemode-agents'

const SHELL_TOOL = 'shell'
const EXECUTE_TOOL = 'execute'

/** Sessions remembered as already reported, so a long-lived host stays bounded. */
const REMEMBERED_SESSIONS = 512

/** How long one host read may take, as long as the other v2 host-call deadlines. */
const LOOKUP_DEADLINE_MS = 2000

/** What the hook does to one bundled `sketcher` request. */
export interface SketcherDecision {
  /** The tool keys left in the request. */
  keep: readonly string[]
  /** The instruction entry keys cut from the system text. */
  cutKeys: readonly string[]
  /** Why the setting cannot be offered as written, when it cannot. */
  diagnostic?: string
  /** The `extra_tools` ids the request does not offer, each once; absent when there are none. */
  missing?: readonly string[]
}

export interface SketcherRequestFacts {
  agent: string
  /** The text of each system part, in order. */
  systemTexts: readonly string[]
  /** The tool keys the host built for the request. */
  toolKeys: readonly string[]
  tools: SketcherTools
  /** The user's `sketcher.extra_tools` ids. Read only: it can be the default config's own array. */
  extraTools: readonly string[]
  /** The bundled agent's composed system text. */
  composed: string
}

/** One system part holds the agent's composed prompt whole, with or without other text around it. Surrounding whitespace is ignored. */
function carriesComposedText(
  systemTexts: readonly string[],
  composed: string,
): boolean {
  const wanted = composed.trim()
  return wanted !== '' && systemTexts.some((text) => text.includes(wanted))
}

/**
 * Whether the host's registered `sketcher` prompt is the bundled one, by the
 * rule that recognises a request: it holds the composed prompt whole, alone or
 * with other text around it. Pure.
 */
export function isBundledSketcherPrompt(
  system: unknown,
  composed: string,
): boolean {
  return typeof system === 'string' && carriesComposedText([system], composed)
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

/** The selection with each listed id the request offers added, and the listed ids it does not offer. */
function withExtraTools(
  selected: ReturnType<typeof selectTools>,
  extraTools: readonly string[],
  toolKeys: readonly string[],
): Pick<SketcherDecision, 'keep' | 'diagnostic' | 'missing'> {
  const named = [...new Set(extraTools)]
  const offered = named.filter((id) => toolKeys.includes(id))
  const missing = named.filter((id) => !toolKeys.includes(id))
  return {
    ...selected,
    keep: [...new Set([...selected.keep, ...offered])],
    ...(missing.length > 0 ? { missing } : {}),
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
  const selected = withExtraTools(
    selectTools(facts.tools, facts.toolKeys),
    facts.extraTools,
    facts.toolKeys,
  )
  const always = [
    SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
    SKILL_GUIDANCE_INSTRUCTION_KEY,
  ]
  // Only `execute` reaches a Code Mode script or an MCP tool.
  const shellOnly = [
    CODEMODE_INSTRUCTION_KEY,
    CODEMODE_AGENTS_INSTRUCTION_KEY,
    MCP_GUIDANCE_INSTRUCTION_KEY,
  ]
  return {
    ...selected,
    cutKeys: facts.tools === 'shell' ? [...always, ...shellOnly] : always,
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

const SKILL_ENTRIES = String.raw`(?: {2}<skill>\n[\s\S]*?\n {2}</skill>)(?:\n {2}<skill>\n[\s\S]*?\n {2}</skill>)*`
const SKILL_REPLACED = String.raw`(?:The available skills have changed\. This list supersedes the previous available skills list\.\n)?Skills provide specialized instructions and workflows for specific tasks\.\n[^\n]*\n[^\n]*\n(?:No skills are currently available\.|<available_skills>\n[\s\S]*?\n</available_skills>)`
const SKILL_ADDED = String.raw`New skills are available in addition to those previously listed:\n${SKILL_ENTRIES}`
const SKILL_CHANGED = String.raw`The following skills have changed\. Each entry replaces the previously listed skill with the same ID:\n${SKILL_ENTRIES}`
const SKILL_REMOVED = String.raw`The following skill IDs are no longer available and must not be used: [^\n]*\.`
const SKILL_DELTA = `(?:${SKILL_ADDED}(?:\\n${SKILL_CHANGED})?(?:\\n${SKILL_REMOVED})?|${SKILL_CHANGED}(?:\\n${SKILL_REMOVED})?|${SKILL_REMOVED})`
const SKILL_GONE = String.raw`Skill guidance is no longer available\. Do not use any previously listed skill\.`
const BOOTSTRAP_KEY = BOOTSTRAP_ENTRY_KEY.replaceAll('.', String.raw`\.`)
const BOOTSTRAP_CHANGED = String.raw`The context under "${BOOTSTRAP_KEY}" changed and supersedes the previous value:\n<context key="${BOOTSTRAP_KEY}">\n[\s\S]*?\n</context>`
const BOOTSTRAP_GONE = String.raw`The context under "${BOOTSTRAP_KEY}" no longer applies\. Disregard it\.`

/** One whole update paragraph of an entry the hook cuts from the system text, up to a blank line or the end. */
const CUT_UPDATE = new RegExp(
  `(?:${SKILL_REPLACED}|${SKILL_DELTA}|${SKILL_GONE}|${BOOTSTRAP_CHANGED}|${BOOTSTRAP_GONE})(?=\\n\\n|$)`,
  'y',
)

/**
 * The text of a host update message without the paragraphs for the host skills
 * entry and the Systematic bootstrap. The host joins one paragraph per changed
 * entry with a blank line; a paragraph is cut with its joining blank line, and
 * every other paragraph is kept byte for byte. A Code Mode catalog update has
 * no fixed shape and is not recognised.
 */
export function cutHostUpdates(text: string): string {
  const kept: string[] = []
  let cut = false
  let at = 0
  while (at <= text.length) {
    CUT_UPDATE.lastIndex = at
    const match = CUT_UPDATE.exec(text)
    const boundary = text.indexOf('\n\n', at)
    const end = match
      ? at + match[0].length
      : boundary === -1
        ? text.length
        : boundary
    if (match) cut = true
    else kept.push(text.slice(at, end))
    at = end + 2
    if (end >= text.length) break
  }
  return cut ? kept.join('\n\n') : text
}

/** The message with its host update paragraphs cut, or `undefined` when nothing is left of it. */
function withoutHostUpdates(message: unknown): unknown {
  if (!isRecord(message) || message.role !== 'system') return message
  const { content } = message
  if (!Array.isArray(content)) return message
  const parts = content.flatMap((part): unknown[] => {
    if (!isRecord(part) || typeof part.text !== 'string') return [part]
    const text = cutHostUpdates(part.text)
    if (text === part.text) return [part]
    return text === '' ? [] : [{ ...part, text }]
  })
  if (
    parts.length === content.length &&
    parts.every((p, i) => p === content[i])
  ) {
    return message
  }
  return parts.length === 0 ? undefined : { ...message, content: parts }
}

/**
 * Cut the host's update paragraphs for the skills and bootstrap entries from the
 * `system` messages of the list, in place. The host turns each such message into
 * a `<system-update>` block later; a message with nothing left is removed, so no
 * empty block is sent. User and assistant messages are untouched.
 */
export function cutHostUpdateMessages(messages: unknown): void {
  if (!Array.isArray(messages)) return
  const next = messages.flatMap((message): unknown[] => {
    const cutMessage = withoutHostUpdates(message)
    return cutMessage === undefined ? [] : [cutMessage]
  })
  if (
    next.length === messages.length &&
    next.every((m, i) => m === messages[i])
  ) {
    return
  }
  messages.length = 0
  for (const message of next) messages.push(message)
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

function notOffered(ids: readonly string[], executeKept: boolean): string {
  // Quoted, so an id with stray whitespace shows as it was written.
  const named = ids.map((id) => JSON.stringify(id)).join(', ')
  const message = `sketcher.extra_tools names ${named}, not offered as a direct tool on this request; nothing is substituted`
  if (!executeKept) return message
  return `${message}; ${ids.length === 1 ? 'it' : 'they'} may be reachable through execute`
}

/** An MCP server some of whose offered tools a request lost. */
interface RemovedServer {
  name: string
  /** Every tool of the server that the request offered was removed. */
  all: boolean
}

/** A server's name as the host writes it in the namespace and ids of its tools. */
function mcpNamespace(server: string): string {
  return server.replace(/[^A-Za-z0-9_-]/g, '_')
}

/** The ids of the registered tools that stay out of Code Mode, by namespace. */
function directNamespaces(registered: unknown): Map<string, string[]> {
  const byNamespace = new Map<string, string[]>()
  if (!Array.isArray(registered)) return byNamespace
  for (const tool of registered) {
    if (!isRecord(tool) || typeof tool.id !== 'string') continue
    const { options } = tool
    if (!isRecord(options) || options.codemode !== false) continue
    if (typeof options.namespace !== 'string') continue
    const ids = byNamespace.get(options.namespace) ?? []
    ids.push(tool.id)
    byNamespace.set(options.namespace, ids)
  }
  return byNamespace
}

/** The listed MCP servers that stay out of Code Mode and lost an offered tool, from the host's two answers. */
function removedServers(
  registered: unknown,
  listed: unknown,
  offered: readonly string[],
  kept: readonly string[],
): RemovedServer[] {
  const servers =
    isRecord(listed) && Array.isArray(listed.data) ? listed.data : []
  const direct = directNamespaces(registered)
  return servers.flatMap((server): RemovedServer[] => {
    if (!isRecord(server) || typeof server.name !== 'string') return []
    const ids = direct.get(mcpNamespace(server.name)) ?? []
    const present = ids.filter((id) => offered.includes(id))
    const removed = present.filter((id) => !kept.includes(id))
    return removed.length === 0
      ? []
      : [{ name: server.name, all: removed.length === present.length }]
  })
}

function unreachableServers(
  servers: readonly RemovedServer[],
  executeKept: boolean,
): string {
  const named = servers
    .map(
      ({ name, all }) =>
        `${JSON.stringify(name)} (${all ? 'all' : 'some'} of its offered tools)`,
    )
    .join(', ')
  const [subject, remedied] =
    servers.length === 1
      ? ['an MCP server that stays', 'the server']
      : ['MCP servers that stay', 'each server']
  // A server let into Code Mode is reached only through `execute`.
  const codeMode = executeKept
    ? `let ${remedied} into Code Mode in the host config, or `
    : ''
  return `sketcher removed tools of ${subject} out of Code Mode: ${named}; to reach them, ${codeMode}list their tool ids in sketcher.extra_tools`
}

/** The line is too long for a toast, and its remedy comes last. */
function unreachableServersNotice(names: readonly string[]): DiagnosticNotice {
  const quoted = names.map((name) => JSON.stringify(name)).join(', ')
  return diagnosticNotice(
    'fixable',
    'sketcher-mcp-removed',
    `mcp ${JSON.stringify([...names].sort())}`,
    undefined,
    `sketcher removed MCP tools; list their ids in sketcher.extra_tools. Servers: ${quoted}`,
  )
}

/** Like `oncePerSession`, but once per session for each name: one message covers the names not yet reported. */
function oncePerSessionAndName(report: DiagnosticReporter) {
  const reported = new Map<string, Set<string>>()
  return (
    sessionID: string,
    names: readonly string[],
    message: (fresh: readonly string[]) => [string, DiagnosticNotice],
  ): void => {
    const seen = reported.get(sessionID) ?? new Set<string>()
    const fresh = names.filter((name) => !seen.has(name))
    if (fresh.length === 0) return
    for (const name of fresh) seen.add(name)
    reported.set(sessionID, seen)
    if (reported.size > REMEMBERED_SESSIONS) {
      const oldest = reported.keys().next().value
      if (oldest !== undefined) reported.delete(oldest)
    }
    report(...message(fresh))
  }
}

/** Adds a session to a bounded set, the oldest going first; false when it was already there. */
function rememberSession(sessions: Set<string>, sessionID: string): boolean {
  if (sessions.has(sessionID)) return false
  sessions.add(sessionID)
  if (sessions.size > REMEMBERED_SESSIONS) {
    const oldest = sessions.values().next().value
    if (oldest !== undefined) sessions.delete(oldest)
  }
  return true
}

function oncePerSession(report: DiagnosticReporter) {
  const reported = new Set<string>()
  return (
    sessionID: string,
    message: string,
    notice: DiagnosticNotice,
  ): void => {
    if (rememberSession(reported, sessionID)) report(message, notice)
  }
}

/** The line is too long for a toast, and its remedy comes last. */
function limitsNotAppliedNotice(): DiagnosticNotice {
  return diagnosticNotice(
    'fixable',
    'sketcher-limits-not-applied',
    SKETCHER_AGENT,
    undefined,
    "Sketcher's limits were not applied: another plugin changed its prompt. List Systematic before that plugin.",
  )
}

/** Callers that arrive while `read` is pending share its promise. It is forgotten once it settles, so nothing is cached. */
function sharedWhilePending<T>(read: () => Promise<T>): () => Promise<T> {
  let inFlight: Promise<T> | undefined
  return () => {
    if (inFlight === undefined) {
      const forget = (): void => {
        inFlight = undefined
      }
      inFlight = read()
      inFlight.then(forget, forget)
    }
    return inFlight
  }
}

export const installSketcher: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  // With the key off, an agent named `sketcher` is a council seat, not the bundled agent.
  if (!snapshot.config.sketcher.enabled) return
  const planned = snapshot.plan.agents[SKETCHER_AGENT]
  if (planned === undefined) return
  const composed = planned.config.prompt
  if (composed === undefined) {
    throw new Error('the sketcher agent has no composed prompt')
  }
  const { tools, extra_tools: extraTools } = snapshot.config.sketcher
  const reportOnce = oncePerSession(report)
  const reportMissingOnce = oncePerSessionAndName(report)
  const reportServerOnce = oncePerSessionAndName(report)
  const reportMeterOnce = oncePerSession(report)
  // A model's window is kept once a model list has answered; a failed list is not kept, so the next request asks again.
  const windowCache = new Map<string, number | undefined>()

  // One host read per slot (the model list, one session's context, the tool list, the MCP server list or the registered agent) is pending at a time, and the slot frees when the host promise settles. A request that finds a meter read busy goes without what it gives; the reports share a pending registry or agent read.
  const pending = new Set<string>()

  // A lookup past its deadline rejects and is aborted. Every supported host (2.4.2 and later) forwards the signal, so the host cancels the call and the slot frees at the deadline; the slot stays held only while a call neither settles nor honours the abort (`ctx.tool.list` takes no signal). For the meter, that request goes without lines or window, which breaks the cache prefix once.
  const lookup = async <T>(
    slot: string,
    call: (options: { signal: AbortSignal }) => Promise<T>,
  ): Promise<T> => {
    if (pending.has(slot)) {
      throw new Error('an earlier read of the host has not answered yet')
    }
    pending.add(slot)
    let failure: unknown
    const result = await bounded(LOOKUP_DEADLINE_MS, async (signal) => {
      const read = Promise.resolve().then(() => call({ signal }))
      const release = (): void => {
        pending.delete(slot)
      }
      read.then(release, release)
      try {
        return await read
      } catch (error) {
        failure = error
        throw error
      }
    })
    if (result.ok) return result.value
    throw result.timedOut
      ? new Error(`the host did not answer within ${LOOKUP_DEADLINE_MS} ms`)
      : failure
  }

  const windowsFor = async (
    steps: readonly MeterStep[],
    sessionID: string,
  ): Promise<ReadonlyMap<string, number>> => {
    const wanted = new Set(
      steps.flatMap((step) => (step.model === undefined ? [] : [step.model])),
    )
    const missing = [...wanted].filter((key) => !windowCache.has(key))
    if (missing.length > 0) {
      try {
        const listed = windowsOf(
          await lookup('model-list', (options) =>
            ctx.model.list(undefined, options),
          ),
        )
        for (const key of missing) windowCache.set(key, listed.get(key))
      } catch (error) {
        // `none`, as is the line below: a meter line is bookkeeping.
        reportMeterOnce(
          sessionID,
          `sketcher meter lines have no context window: the model list failed: ${reasonOf(error)}`,
          diagnosticNotice('none', 'sketcher-meter-window', 'sketcher meter'),
        )
      }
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
      const steps = readMeterSteps(
        await lookup(`context:${sessionID}`, (options) =>
          ctx.session.context({ sessionID }, options),
        ),
      )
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
        diagnosticNotice('none', 'sketcher-meter-failed', 'sketcher meter'),
      )
    }
  }

  const readRegisteredTools = sharedWhilePending(() =>
    lookup('tool-list', () => ctx.tool.list()),
  )
  const readServers = sharedWhilePending(() =>
    lookup('mcp-list', (options) => ctx.mcp.list(undefined, options)),
  )

  // Never rejects: it runs after the hook has returned.
  const reportRemovedServers = async (
    sessionID: string,
    offered: readonly string[],
    kept: readonly string[],
  ): Promise<void> => {
    // Under `shell` there is no Code Mode to let a server into.
    if (tools === 'shell') return
    // The host ids an MCP tool `<namespace>_<tool>`, so a removed key with no `_` is none.
    if (!offered.some((key) => !kept.includes(key) && key.includes('_'))) return
    try {
      const [registered, listed] = await Promise.all([
        readRegisteredTools(),
        readServers(),
      ])
      const affected = removedServers(registered, listed, offered, kept)
      reportServerOnce(
        sessionID,
        affected.map((server) => server.name),
        (fresh) => [
          unreachableServers(
            affected.filter((server) => fresh.includes(server.name)),
            kept.includes(EXECUTE_TOOL),
          ),
          unreachableServersNotice(fresh),
        ],
      )
    } catch {
      // Only this report is lost: the request is already limited, and the next one reads again.
    }
  }

  const readSketcherAgent = sharedWhilePending(() =>
    lookup('agent-get', (options) =>
      ctx.agent.get({ agentID: SKETCHER_AGENT }, options),
    ),
  )
  // Sessions whose registered agent has been read, whatever it held.
  const checkedSessions = new Set<string>()

  // For a request that was not recognised. Never rejects: it runs after the hook has returned.
  const reportLimitsNotApplied = async (
    agentName: string,
    sessionID: string,
  ): Promise<void> => {
    if (agentName !== SKETCHER_AGENT || checkedSessions.has(sessionID)) return
    try {
      const got: unknown = await readSketcherAgent()
      // Requests of one session that shared the read all get here: only the first goes on.
      if (!rememberSession(checkedSessions, sessionID)) return
      const agent = isRecord(got) && isRecord(got.data) ? got.data : undefined
      // Any other prompt is a user's own `sketcher`, which is meant to be left alone.
      if (!isBundledSketcherPrompt(agent?.system, composed)) return
      report(
        "sketcher: another plugin changed its system prompt, so its tool limit, system-text cuts and usage lines were not applied to this session. List Systematic before that plugin, or stop that plugin from editing sketcher's prompt.",
        limitsNotAppliedNotice(),
      )
    } catch {
      // The session is not marked, so a later request reads again.
    }
  }

  /** Limits a bundled `sketcher` request in place; false when the request is not one. */
  const limit = (event: Record<string, unknown>): boolean => {
    if (typeof event.agent !== 'string') return false
    const toolMap = isRecord(event.tools) ? event.tools : undefined
    if (toolMap === undefined) return false
    const toolKeys = Object.keys(toolMap)
    const decision = decideSketcherRequest({
      agent: event.agent,
      systemTexts: systemTextsOf(event.system),
      toolKeys,
      tools,
      extraTools,
      composed,
    })
    const sessionID = typeof event.sessionID === 'string' ? event.sessionID : ''
    if (decision === undefined) {
      void reportLimitsNotApplied(event.agent, sessionID)
      return false
    }
    keepOnly(toolMap, decision.keep)
    cutInstructionEntries(event.system, decision.cutKeys)
    cutHostUpdateMessages(event.messages)
    if (decision.diagnostic !== undefined) {
      reportOnce(
        sessionID,
        decision.diagnostic,
        diagnosticNotice(
          'fixable',
          'sketcher-tools-unavailable',
          'sketcher.tools',
        ),
      )
    }
    if (decision.missing !== undefined) {
      const executeKept = decision.keep.includes(EXECUTE_TOOL)
      reportMissingOnce(sessionID, decision.missing, (ids) => [
        notOffered(ids, executeKept),
        diagnosticNotice(
          'fixable',
          'sketcher-extra-tools-not-offered',
          `sketcher.extra_tools ${JSON.stringify([...ids].sort())}`,
        ),
      ])
    }
    void reportRemovedServers(sessionID, toolKeys, decision.keep)
    return true
  }

  // A request with no meter work returns synchronously, so the host waits only when a line may be added.
  // `meter` is false for the host's summary request: it gets the limits and no lines (see the module comment).
  const limitRequest =
    (meter: boolean) =>
    (event: unknown): Promise<void> | undefined => {
      if (!isRecord(event) || !limit(event) || !meter) return
      const target = meterTarget(event)
      return target && addMeterLines(target.sessionID, target.messages)
    }

  // Not run through the never-throw guard: a rejected registration withholds the agent.
  const register = async (
    kind: 'context' | 'compaction',
    handler: (event: unknown) => Promise<void> | undefined,
  ): Promise<void> => {
    try {
      await ctx.session.hook(
        kind,
        guard.sync(
          `sketcher ${kind} hook`,
          'degraded',
          handler,
          'The sketcher limits were not applied to a request.',
        ),
      )
    } catch (error) {
      throw new Error(`the ${kind} hook did not register: ${reasonOf(error)}`, {
        cause: error,
      })
    }
  }
  await register('context', limitRequest(true))
  await register('compaction', limitRequest(false))
}
