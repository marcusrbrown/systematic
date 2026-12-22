// Pinned-host probe for the sketcher plan (U1). Each test runs one host
// behaviour that source reading left open, on a real OpenCode v2 host with a
// scripted model and no paid calls, and asserts what the host does. A behavior
// that differs from what the plan hoped is asserted as it is: the assertion is
// the finding, and `HARNESSES.md` records it as an `OC2-SK-*` entry.
//
// S1   a `context` hook that keeps one tool key yields a one-tool request
// S2   a call to a tool the hook pruned
// S3   a user ask rule and a shell call from the pruned agent
// S4   a user ask-everything rule and the pruned request
// S5   removing the bootstrap text for one agent only, and where it sits
// S6   a stored message written from a step-ended handler, session asleep
// S7   that message after the final step, at the next user message
// S8   a step with two parallel tool calls and its step-ended events
// S9   an agent step limit of 3
// S10  the Code Mode catalog text when `execute` is pruned
// S11  an agent that denies the `skill` tool
// S12  what a call inside `execute` can reach
// S13  full Code Mode: a shell call inside `execute` under ask and deny rules
// S14  tying a step-ended event to the request that produced it
//
// What this does not show: a live model's choices. The scripted model makes
// every call, so the file shows what the host does with them. The probe plugin
// is a throwaway written into each test's temp directory; nothing here ships.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import { requireOpencodeAvailable } from '../../scripts/lib/opencode-availability.js'
import {
  chatMessageText,
  chatToolNames,
  cleanupPackedTarball,
  createIsolatedFixture,
  createOpencodeV2Client,
  destroyIsolatedFixture,
  extractPackagedPlugin,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  type OpencodeV2Client,
  opencodeAvailabilityReason,
  type ProbeChatRequest,
  type ProgrammableTurn,
  packTarballOnce,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROVIDER_ID,
  startOpencodeServer,
  startProgrammableModelServer,
  TARGET_OPENCODE_HOST,
  TIMEOUT_MS,
  toolCallTurn,
  withScriptedProvider,
} from './fixtures/opencode-host.js'

const HOST = TARGET_OPENCODE_HOST

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping OpenCode sketcher probe in sketcher-probe.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

const MODEL = { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID }
const BOOTSTRAP_KEY = 'systematic.bootstrap'
const BOOTSTRAP_MARKER = '<SYSTEMATIC_WORKFLOWS>'

/** Recorded evidence, printed so a run's log carries the observed values. */
function note(label: string, value: unknown): void {
  console.log(`SKETCHER_PROBE ${label} ${JSON.stringify(value)}`)
}

type Entry = Record<string, unknown>

function isRecord(value: unknown): value is Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asStrings(value: unknown): string[] {
  return asArray(value).filter(
    (item): item is string => typeof item === 'string',
  )
}

// ── Chat request readers ─────────────────────────────────────────────────────

function chatMessages(body: ProbeChatRequest): Entry[] {
  return asArray(body.messages).filter(isRecord)
}

/** Every `system` message of a request, joined. */
function systemText(body: ProbeChatRequest): string {
  return chatMessages(body)
    .filter((message) => message.role === 'system')
    .map(chatMessageText)
    .join('\n')
}

/** The index of the first message whose text contains `needle`, or -1. */
function indexOfText(body: ProbeChatRequest, needle: string): number {
  return chatMessages(body).findIndex((message) =>
    chatMessageText(message).includes(needle),
  )
}

/** The roles of a request's messages, in order. */
function roles(body: ProbeChatRequest): string[] {
  return chatMessages(body).map((message) => asString(message.role))
}

/** The text of the `tool` messages of a request, in order. */
function toolResults(body: ProbeChatRequest): string[] {
  return chatMessages(body)
    .filter((message) => message.role === 'tool')
    .map(chatMessageText)
}

// ── The scripted model ───────────────────────────────────────────────────────

type Step = ProgrammableTurn | ((body: ProbeChatRequest) => ProgrammableTurn)

const DIRECTIVE = /@@([A-Za-z0-9-]+)/g

/** The directive of the latest user message that carries one. */
function directiveOf(body: ProbeChatRequest): string | undefined {
  let found: string | undefined
  for (const message of chatMessages(body)) {
    if (message.role !== 'user') continue
    for (const match of chatMessageText(message).matchAll(DIRECTIVE)) {
      found = match[1]
    }
  }
  return found
}

interface Script {
  /** The scripted model's responder. */
  respond(body: ProbeChatRequest): ProgrammableTurn
  /** Sets the steps a directive answers with, one per request; a request past them answers `DONE`. */
  on(directive: string, steps: Step[]): void
}

function createScript(): Script {
  const steps = new Map<string, Step[]>()
  const rounds = new Map<string, number>()
  return {
    on(directive, list) {
      const name = directive.replace(/^@@/, '')
      steps.set(name, list)
      rounds.delete(name)
    },
    respond(body) {
      const directive = directiveOf(body)
      if (directive === undefined) return { text: 'OK' }
      const round = rounds.get(directive) ?? 0
      rounds.set(directive, round + 1)
      const step = steps.get(directive)?.[round]
      if (step === undefined) return { text: `DONE ${directive}` }
      return typeof step === 'function' ? step(body) : step
    },
  }
}

function echoCall(id: string, text: string, delayMs = 0): ProgrammableTurn {
  return toolCallTurn(id, 'probe_echo', { text, delayMs })
}

// ── An Anthropic-style scripted model ────────────────────────────────────────

/** The provider package a v2 host loads for an Anthropic Messages wire at a custom base URL. */
const ANTHROPIC_PACKAGE = '@opencode/ai/providers/anthropic-compatible'

/** Per-request usage the Anthropic-style server reports: distinct per request, so a usage readback is tell-tale. */
function anthropicUsage(index: number) {
  return { input: 100 + 10 * index, output: 5 + index }
}

function anthropicEvents(
  turn: ProgrammableTurn,
  index: number,
): Record<string, unknown>[] {
  const usage = anthropicUsage(index)
  const toolCalls = 'toolCalls' in turn ? (turn.toolCalls ?? []) : []
  const text = 'text' in turn ? (turn.text ?? '') : ''
  const events: Record<string, unknown>[] = [
    {
      type: 'message_start',
      message: {
        id: `msg_probe_${index}`,
        type: 'message',
        role: 'assistant',
        model: SCRIPTED_MODEL_ID,
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: usage.input,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
    },
  ]
  let block = 0
  if (text !== '') {
    events.push(
      {
        type: 'content_block_start',
        index: block,
        content_block: { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: block,
        delta: { type: 'text_delta', text },
      },
      { type: 'content_block_stop', index: block },
    )
    block += 1
  }
  for (const call of toolCalls) {
    events.push(
      {
        type: 'content_block_start',
        index: block,
        content_block: {
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: {},
        },
      },
      {
        type: 'content_block_delta',
        index: block,
        delta: {
          type: 'input_json_delta',
          partial_json: JSON.stringify(call.arguments),
        },
      },
      { type: 'content_block_stop', index: block },
    )
    block += 1
  }
  events.push(
    {
      type: 'message_delta',
      delta: {
        stop_reason: toolCalls.length > 0 ? 'tool_use' : 'end_turn',
        stop_sequence: null,
      },
      usage: { output_tokens: usage.output },
    },
    { type: 'message_stop' },
  )
  return events
}

/**
 * A local server for the Anthropic Messages wire (`POST <baseURL>/messages`).
 * A request that offers no tools is the session title and is answered at once.
 * Each answer reports its own distinct usage (see {@link anthropicUsage}).
 */
function startAnthropicModelServer(
  respond: (body: ProbeChatRequest, index: number) => ProgrammableTurn,
): ModelRecorder {
  const requests: ProbeChatRequest[] = []
  const encoder = new TextEncoder()
  function stream(turn: ProgrammableTurn, index: number): Response {
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const event of anthropicEvents(turn, index)) {
            controller.enqueue(
              encoder.encode(
                `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`,
              ),
            )
          }
          controller.close()
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream' } },
    )
  }
  const server = Bun.serve({
    port: 0,
    idleTimeout: 120,
    async fetch(request) {
      if (request.method !== 'POST' || !request.url.includes('/messages')) {
        return new Response('not found', { status: 404 })
      }
      const raw: unknown = await request.json()
      const body: ProbeChatRequest = isRecord(raw) ? raw : {}
      if (!Array.isArray(body.tools) || body.tools.length === 0) {
        return stream({ text: 'Probe title' }, 0)
      }
      const index = requests.push(body) - 1
      return stream(respond(body, index), index)
    },
  })
  return {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
    requests,
  }
}

/** A copy of an Anthropic request body's value with every `cache_control` key removed. */
function withoutCacheMarkers(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutCacheMarkers)
  if (!isRecord(value)) return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => key !== 'cache_control')
      .map(([key, item]) => [key, withoutCacheMarkers(item)]),
  )
}

/** Where an Anthropic request carries `cache_control`: `system[i]`, `tools[i]` or `messages[i].content[j]`. */
function cacheMarkerPositions(body: ProbeChatRequest): string[] {
  const found: string[] = []
  const record = body as Record<string, unknown>
  asArray(record.tools).forEach((tool, index) => {
    if (isRecord(tool) && tool.cache_control !== undefined)
      found.push(`tools[${index}]`)
  })
  asArray(record.system).forEach((part, index) => {
    if (isRecord(part) && part.cache_control !== undefined)
      found.push(`system[${index}]`)
  })
  asArray(body.messages).forEach((message, index) => {
    if (!isRecord(message)) return
    asArray(message.content).forEach((part, partIndex) => {
      if (isRecord(part) && part.cache_control !== undefined)
        found.push(
          `messages[${index}].content[${partIndex}]:${String(part.type)}`,
        )
    })
  })
  return found
}

/** One request's messages, serialized one string each, with cache markers removed. */
function serializedMessages(body: ProbeChatRequest): string[] {
  return asArray(body.messages).map((message) =>
    JSON.stringify(withoutCacheMarkers(message)),
  )
}

interface PrefixStep {
  /** The request pair, `[k, k+1]` in request order. */
  pair: [number, number]
  previousLength: number
  nextLength: number
  /** How many leading messages the two requests share, byte for byte. */
  shared: number
  /** True when the earlier request's whole list is the start of the later one. */
  appendOnly: boolean
  /** The roles the later request holds beyond the shared prefix. */
  addedRoles: string[]
  /** When not append-only: the earlier request's messages that now sit after the divergence, as `[index, role]`. */
  displaced: [number, string][]
}

/** Compares each consecutive pair of requests' message lists. */
function prefixReport(requests: ProbeChatRequest[]): PrefixStep[] {
  const lists = requests.map(serializedMessages)
  return lists.slice(1).map((next, offset) => {
    const previous = lists[offset] ?? []
    let shared = 0
    while (shared < previous.length && previous[shared] === next[shared]) {
      shared += 1
    }
    const roleOf = (serialized: string | undefined) =>
      serialized === undefined
        ? '?'
        : asString((JSON.parse(serialized) as Entry).role)
    return {
      pair: [offset, offset + 1],
      previousLength: previous.length,
      nextLength: next.length,
      shared,
      appendOnly: shared === previous.length,
      addedRoles: next.slice(shared).map(roleOf),
      displaced: previous
        .map((item, index): [number, string] => [index, roleOf(item)])
        .slice(shared),
    }
  })
}

// ── The throwaway probe plugin ───────────────────────────────────────────────

/**
 * What the probe plugin does, read from the control file at each call so one
 * host serves many tests.
 *
 * - `context[agent]`: `keepTools` deletes every other tool key from the
 *   request; `removeInstructionKeys` cuts the text of those instruction
 *   entries out of the system part that holds them.
 * - `meter`: after each step of `agent`, writes one stored message with the
 *   session API's synthetic call, the `delivery` and `resume` given, at most
 *   `max` times per session.
 */
interface Control {
  context?: Record<
    string,
    { keepTools?: string[]; removeInstructionKeys?: string[] }
  >
  meter?: {
    agent: string
    delivery?: 'steer' | 'queue'
    resume?: boolean
    max?: number
    /** `step-ended` (default) writes from each step-ended event; `succeeded` writes once from the turn's success event. */
    on?: 'step-ended' | 'succeeded'
    /** Skip a step whose finish is `stop`, the last step of a turn. */
    skipFinal?: boolean
  }
  /**
   * The overlay: the plugin keeps one line per step, keyed by the step's
   * assistant message id, and the `context` hook inserts every known line into
   * the request after that step's tool results. Lines are never stored in the
   * session.
   */
  overlay?: {
    agent: string
    /** The role of the inserted message. */
    role?: 'user' | 'assistant' | 'system'
    /** Keep each line in `ctx.storage` and reload from it for a session the process has not seen. */
    persist?: boolean
    /** Read the session API's context from inside the hook and log each assistant message's usage at that moment. */
    usageProbe?: boolean
    /**
     * Where a line's usage comes from. `event` (the default) builds it from the
     * step-ended event; `context` builds it in the hook from
     * `ctx.session.context`, which already holds the finished steps.
     */
    source?: 'event' | 'context'
    /** Holds each step-ended handler this long before it records its line. */
    eventDelayMs?: number
  }
  /** Writes `storage` under `key` once, from the first hook call of a session. */
  storageProbe?: { key: string }
}

interface AgentDefinition {
  system: string
  steps?: number
  permissions?: { action: string; resource: string; effect: string }[]
}

function probePluginSource(
  logPath: string,
  controlPath: string,
  agents: Record<string, AgentDefinition>,
): string {
  return `import fs from 'node:fs'

const LOG = ${JSON.stringify(logPath)}
const CONTROL = ${JSON.stringify(controlPath)}
const AGENTS = ${JSON.stringify(agents)}

const control = () => {
  try {
    return JSON.parse(fs.readFileSync(CONTROL, 'utf8'))
  } catch {
    return {}
  }
}
const log = (entry) =>
  fs.appendFileSync(LOG, JSON.stringify({ at: Date.now(), ...entry }) + '\\n')
const plain = (value) => {
  try {
    return JSON.parse(JSON.stringify(value ?? null))
  } catch (error) {
    return { unserializable: String(error) }
  }
}

const lineText = (n, tokens, cost) =>
  'STEP-LINE ' + n + ' in=' + (tokens && tokens.input) + ' out=' + (tokens && tokens.output) + ' cost=' + cost
let contextSeq = 0
const lines = new Map()
const lineCount = new Map()
const ended = new Set()
const loaded = new Set()
const stepAgent = new Map()
const lastAgent = new Map()
const meterCalls = new Map()

export default {
  id: 'sketcher-probe',
  async setup(ctx) {
    await ctx.agent.transform((editor) => {
      for (const [id, definition] of Object.entries(AGENTS)) {
        editor.update(id, (agent) => {
          agent.description = 'Probe agent ' + id
          agent.system = definition.system
          agent.mode = 'primary'
          if (definition.steps !== undefined) agent.steps = definition.steps
          for (const rule of definition.permissions ?? []) agent.permissions.push(rule)
        })
      }
    })

    await ctx.tool.transform((editor) => {
      editor.add({
        name: 'probe_echo',
        description: 'Echo the text back.',
        input: {
          type: 'object',
          properties: {
            text: { type: 'string', description: 'The text to echo.' },
            delayMs: { type: 'number', description: 'Milliseconds to wait first.' },
          },
          required: ['text'],
          additionalProperties: false,
        },
        options: { codemode: false },
        async execute(input, context) {
          if (input.delayMs) await new Promise((resolve) => setTimeout(resolve, input.delayMs))
          log({ type: 'probe_echo', agent: context.agent, sessionID: context.sessionID, text: input.text })
          return { content: 'ECHO:' + input.text, metadata: {} }
        },
      })
    })

    await ctx.session.hook('context', async (input) => {
      const rule = (control().context ?? {})[input.agent] ?? {}
      const overlay = control().overlay
      const toolsBefore = Object.keys(input.tools)
      const systemBefore = plain(input.system)
      if (Array.isArray(rule.keepTools)) {
        for (const key of toolsBefore) if (!rule.keepTools.includes(key)) delete input.tools[key]
      }
      const removed = []
      if (Array.isArray(rule.removeInstructionKeys)) {
        for (const part of input.system) {
          const entries = part?.metadata?.experimental?.instructions
          if (!Array.isArray(entries) || typeof part.text !== 'string') continue
          for (const entry of entries) {
            if (rule.removeInstructionKeys.includes(entry.key) && part.text.includes(entry.text)) {
              part.text = part.text.replace(entry.text, '')
              removed.push(entry.key)
            }
          }
        }
      }
      const seq = ++contextSeq
      const endedAtHook = [...ended]
      const before = plain(input.messages).map((message) => ({ id: message.id, role: message.role }))
      const inserted = []
      let storageRead = null
      let usage = null
      if (control().storageProbe) {
        const key = 'probe/' + control().storageProbe.key
        storageRead = plain(await ctx.storage.get(key))
        if (storageRead === null) await ctx.storage.set(key, { sessionID: input.sessionID, at: Date.now() })
      }
      let storageKeys = null
      if (overlay && overlay.agent === input.agent) {
        if (overlay.persist && !loaded.has(input.sessionID)) {
          loaded.add(input.sessionID)
          const scanned = await ctx.storage.scan({ prefix: 'lines/' + input.sessionID + '/' })
          for (const entry of scanned.entries) {
            lines.set(entry.key.split('/')[2], entry.value)
          }
        }
        if (overlay.usageProbe || overlay.source === 'context') {
          const withTimeout = (promise) =>
            Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000))])
          const listed = await withTimeout(Promise.resolve(ctx.session.context({ sessionID: input.sessionID })).catch((e) => 'error:' + e))
          if (typeof listed === 'string') {
            usage = listed
          } else {
            const assistants = plain(listed).filter((message) => message.type === 'assistant')
            usage = assistants.map((message) => ({ id: message.id, finish: message.finish, tokens: message.tokens, cost: message.cost }))
            if (overlay.source === 'context') {
              for (const [index, message] of assistants.entries()) {
                if (message.finish === undefined || lines.has(message.id)) continue
                const text = lineText(index + 1, message.tokens, message.cost)
                lines.set(message.id, text)
                if (overlay.persist) await ctx.storage.set('lines/' + input.sessionID + '/' + message.id, text)
              }
            }
          }
        }
        const messages = input.messages
        const next = []
        const lineOf = (id) => lines.get(id)
        const push = (id) => {
          const text = lineOf(id)
          const role = overlay.role ?? 'user'
          next.push({ id: 'overlay-' + id, role, content: [{ type: 'text', text }] })
          inserted.push({ after: id, at: next.length - 1, role })
        }
        for (let i = 0; i < messages.length; i++) {
          const message = messages[i]
          next.push(message)
          if (message.role === 'assistant' && lines.has(message.id) && messages[i + 1]?.role !== 'tool') push(message.id)
          if (message.role === 'tool' && messages[i - 1]?.role === 'assistant' && lines.has(messages[i - 1].id)) push(messages[i - 1].id)
        }
        input.messages.splice(0, input.messages.length, ...next)
        if (overlay.persist) storageKeys = (await ctx.storage.scan({ prefix: '' })).entries.map((entry) => entry.key)
      }
      log({
        type: 'context',
        seq,
        agent: input.agent,
        sessionID: input.sessionID,
        toolsBefore,
        toolsAfter: Object.keys(input.tools),
        systemBefore,
        removed,
        endedAtHook,
        before,
        inserted,
        storageRead,
        storageKeys,
        usage,
        messages: plain(input.messages).map((message) => ({
          id: message.id,
          role: message.role,
          text: JSON.stringify(message.content).slice(0, 300),
        })),
      })
    })

    void (async () => {
      try {
        const types = [
          'session.step.started',
          'session.step.ended',
          'session.synthetic',
          'session.inbox.enqueued',
          'session.inbox.delivered',
          'session.execution.started',
          'session.execution.succeeded',
          'permission.asked',
        ]
        for await (const event of ctx.event.subscribe({ types })) {
          const data = plain(event.data)
          delete data.native
          log({ type: 'event', event: event.type, data })
          if (event.type === 'session.step.started') {
            stepAgent.set(data.assistantMessageID, data.agent)
            lastAgent.set(data.sessionID, data.agent)
          }
          if (event.type === 'session.step.ended') {
            ended.add(data.assistantMessageID)
            const overlay = control().overlay
            if (overlay && (overlay.source ?? 'event') === 'event' && stepAgent.get(data.assistantMessageID) === overlay.agent) {
              if (overlay.eventDelayMs) await new Promise((resolve) => setTimeout(resolve, overlay.eventDelayMs))
              const n = (lineCount.get(data.sessionID) ?? 0) + 1
              lineCount.set(data.sessionID, n)
              const text = lineText(n, data.tokens, data.cost)
              lines.set(data.assistantMessageID, text)
              if (overlay.persist) await ctx.storage.set('lines/' + data.sessionID + '/' + data.assistantMessageID, text)
            }
          }
          const meter = control().meter
          if (!meter) continue
          const when = meter.on ?? 'step-ended'
          const due =
            (event.type === 'session.step.ended' &&
              when === 'step-ended' &&
              stepAgent.get(data.assistantMessageID) === meter.agent &&
              !(meter.skipFinal && data.finish === 'stop')) ||
            (event.type === 'session.execution.succeeded' &&
              when === 'succeeded' &&
              lastAgent.get(data.sessionID) === meter.agent)
          if (!due) continue
          const n = (meterCalls.get(data.sessionID) ?? 0) + 1
          if (n > (meter.max ?? 50)) continue
          meterCalls.set(data.sessionID, n)
          const input = {
            sessionID: data.sessionID,
            text: 'METER-' + n,
            ...(meter.delivery === undefined ? {} : { delivery: meter.delivery }),
            ...(meter.resume === undefined ? {} : { resume: meter.resume }),
          }
          log({ type: 'synthetic-call', n, sessionID: data.sessionID, input })
          try {
            log({ type: 'synthetic-result', n, sessionID: data.sessionID, out: plain(await ctx.session.synthetic(input)) })
          } catch (error) {
            log({ type: 'synthetic-error', n, sessionID: data.sessionID, error: String(error) })
          }
        }
      } catch (error) {
        log({ type: 'subscribe-error', error: String(error) })
      }
    })()

    log({ type: 'loaded' })
  },
}
`
}

// ── The probe host ───────────────────────────────────────────────────────────

/** What a probe host needs from its scripted model: the requests it received. */
interface ModelRecorder {
  readonly url: string
  stop(): void
  readonly requests: ProbeChatRequest[]
}

interface ProbeHost {
  client: OpencodeV2Client
  fixture: IsolatedFixture
  model: ModelRecorder
  script: Script
  /** Replaces what the probe plugin does from the next call on. */
  setControl(control: Control): void
  /** Every entry the probe plugin has logged, in order. */
  entries(): Entry[]
  /** Entries for one session. */
  forSession(sessionID: string, type?: string): Entry[]
  /** The requests the model received whose latest directive is `directive`, with or without its `@@`. */
  requestsFor(directive: string): ProbeChatRequest[]
  /** Stops the host process and starts a new one on the same data directories. The session ids and plugin storage carry over. */
  restart(): Promise<void>
  stop(): Promise<void>
}

interface ProbeHostOptions {
  /** The wire the scripted provider speaks. Defaults to the chat completions wire. */
  wire?: 'chat' | 'anthropic'
  agents: Record<string, AgentDefinition>
  /** Also load the packed Systematic plugin, for its tools, skills and bootstrap. */
  systematic?: boolean
  /** Merged over the host config. */
  config?: Record<string, unknown>
  /** Extra environment for the host process. */
  env?: Record<string, string>
}

async function startProbeHost(options: ProbeHostOptions): Promise<ProbeHost> {
  const fixture = createIsolatedFixture()
  const script = createScript()
  const model: ModelRecorder =
    options.wire === 'anthropic'
      ? startAnthropicModelServer((body) => script.respond(body))
      : startProgrammableModelServer((body) => script.respond(body))
  const dir = path.join(fixture.tempRoot, 'sketcher-probe-plugin')
  const logPath = path.join(fixture.tempRoot, 'sketcher-probe.jsonl')
  const controlPath = path.join(fixture.tempRoot, 'sketcher-probe-control.json')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(controlPath, '{}')
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'sketcher-probe-plugin',
      type: 'module',
      exports: { '.': './index.js' },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    probePluginSource(logPath, controlPath, options.agents),
  )
  const plugins = [dir]
  if (options.systematic === true) {
    packTarballOnce()
    plugins.push(extractPackagedPlugin(fixture, 'v2').pluginSpec)
  }
  const configContent = (): string => {
    const base = withScriptedProvider(
      JSON.stringify({ plugins, ...options.config }),
      model.url,
      'v2',
    )
    if (options.wire !== 'anthropic') return base
    const parsed = JSON.parse(base) as {
      providers: Record<string, Record<string, unknown>>
    }
    const provider = parsed.providers[SCRIPTED_PROVIDER_ID]
    if (provider !== undefined) provider.package = ANTHROPIC_PACKAGE
    return JSON.stringify(parsed)
  }
  const launch = async () => {
    const started = await startOpencodeServer(
      fixture,
      configContent(),
      options.env,
      'v2',
    )
    const connected = await createOpencodeV2Client(started)
    // Activation: the agent and tool lists are complete only once this answers.
    await connected.provider.list({
      location: { directory: fixture.projectDir },
    })
    return { started, connected }
  }
  let { started: server, connected: client } = await launch()
  const entries = (): Entry[] =>
    fs.existsSync(logPath)
      ? fs
          .readFileSync(logPath, 'utf8')
          .split('\n')
          .filter((line) => line !== '')
          .map((line) => JSON.parse(line) as Entry)
      : []
  const host: ProbeHost = {
    client,
    fixture,
    model,
    script,
    setControl(control) {
      fs.writeFileSync(controlPath, JSON.stringify(control))
    },
    entries,
    forSession: (sessionID, type) =>
      entries().filter(
        (entry) =>
          (type === undefined || entry.type === type) &&
          (entry.sessionID === sessionID ||
            (isRecord(entry.data) && entry.data.sessionID === sessionID) ||
            (isRecord(entry.input) && entry.input.sessionID === sessionID)),
      ),
    requestsFor: (directive) =>
      model.requests.filter(
        (request) => directiveOf(request) === directive.replace(/^@@/, ''),
      ),
    async restart() {
      await server.stop()
      const next = await launch()
      server = next.started
      client = next.connected
      host.client = client
    },
    async stop() {
      await server.stop()
      model.stop()
      destroyIsolatedFixture(fixture)
    },
  }
  return host
}

async function newSession(
  host: ProbeHost,
  agent: string,
  permissions?: {
    action: string
    resource: string
    effect: 'allow' | 'deny' | 'ask'
  }[],
): Promise<string> {
  const created = await host.client.session.create({
    location: { directory: host.fixture.projectDir },
    agent,
    model: MODEL,
    ...(permissions === undefined ? {} : { permissions }),
  })
  return created.id
}

/** Prompts and waits for the session to settle, then lets late events land. */
async function runTurn(
  host: ProbeHost,
  sessionID: string,
  text: string,
): Promise<void> {
  await host.client.session.prompt({ sessionID, text })
  await host.client.session.wait({ sessionID })
  await Bun.sleep(400)
}

/** The model-facing `context` entries the probe logged for one session. */
function contextsOf(host: ProbeHost, sessionID: string): Entry[] {
  return host.forSession(sessionID, 'context')
}

function eventsOf(host: ProbeHost, sessionID: string, type: string): Entry[] {
  return host
    .forSession(sessionID, 'event')
    .filter((entry) => entry.event === type)
}

/** Where the S12 scenarios plant the learning that the catalog search finds. */
const EXEC_LEARNING = 'docs/solutions/zebra-flake.md'
const EXEC_LEARNING_TITLE = 'Zebra crossing flake'

function plantExecLearning(projectDir: string): void {
  fs.mkdirSync(path.join(projectDir, 'docs/solutions'), { recursive: true })
  fs.writeFileSync(
    path.join(projectDir, EXEC_LEARNING),
    `---\ntitle: ${EXEC_LEARNING_TITLE}\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n`,
  )
}

/**
 * Lists what a call inside `execute` can reach, calls the durable-output search
 * at its catalog path, then tries each name that should not be there.
 */
const EXEC_CODE = `const paths = []
let offset = 0
for (let page = 0; page < 20; page++) {
  const result = await search({ limit: 100, offset })
  paths.push(...result.items.map((item) => item.path))
  if (!result.next) break
  offset = result.next.offset
}
let found
try {
  found = await tools.systematic.code.search({ query: 'zebra flake retry' })
} catch (error) {
  found = 'ERROR ' + String(error && error.message ? error.message : error).slice(0, 200)
}
const attempts = {}
for (const name of ['systematic_skill', 'systematic_search', 'systematic_task_message', 'systematic_task_status', 'systematic_task_cancel', 'shell', 'read', 'probe_echo']) {
  try {
    await tools[name]({})
    attempts[name] = 'returned'
  } catch (error) {
    attempts[name] = String(error && error.message ? error.message : error).slice(0, 200)
  }
}
return { paths, found, attempts }`

/** The text of the `found` value a call inside `execute` returned. */
function foundText(found: unknown): string {
  return typeof found === 'string' ? found : JSON.stringify(found)
}

// ── Scenarios ────────────────────────────────────────────────────────────────

const PRUNE_AGENT = 'probe-prune'
const BARE_AGENT = 'probe-bare'
const METER_AGENT = 'probe-meter'
const STEPS_AGENT = 'probe-steps'
const SKILL_AGENT = 'probe-skill'
const NOSKILL_AGENT = 'probe-noskill'
const EXEC_AGENT = 'probe-exec'
const SKILL_DENY = { action: 'skill', resource: '*', effect: 'deny' }

const mainAgents: Record<string, AgentDefinition> = {
  [PRUNE_AGENT]: { system: 'PROBE-PRUNE-SYSTEM' },
  [BARE_AGENT]: { system: 'PROBE-BARE-SYSTEM' },
  [METER_AGENT]: { system: 'PROBE-METER-SYSTEM' },
  [STEPS_AGENT]: { system: 'PROBE-STEPS-SYSTEM', steps: 3 },
  [SKILL_AGENT]: { system: 'PROBE-SKILL-SYSTEM' },
  [NOSKILL_AGENT]: {
    system: 'PROBE-NOSKILL-SYSTEM',
    permissions: [SKILL_DENY],
  },
  [EXEC_AGENT]: { system: 'PROBE-EXEC-SYSTEM' },
}

/** The text of the instruction entries a `context` entry held, by key. */
function instructionKeys(entry: Entry | undefined): string[] {
  return asArray(entry?.systemBefore).flatMap((part) => {
    if (!isRecord(part) || !isRecord(part.metadata)) return []
    const experimental = part.metadata.experimental
    if (!isRecord(experimental)) return []
    return asArray(experimental.instructions).flatMap((item) =>
      isRecord(item) ? [asString(item.key)] : [],
    )
  })
}

function entryAt(entries: Entry[], index: number): Entry {
  const entry = entries[index]
  if (entry === undefined) throw new Error(`no entry at ${index}`)
  return entry
}

if (HOST === 'v2') {
  describe.skipIf(!isOpencodeAvailable('v2'))(
    'OpenCode v2 sketcher probe',
    () => {
      afterAll(() => {
        cleanupPackedTarball()
      })

      describe('the packed Systematic plugin and the probe plugin on one host', () => {
        let host: ProbeHost

        beforeAll(async () => {
          host = await startProbeHost({ systematic: true, agents: mainAgents })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        const prune = (keepTools: string[], removeInstructionKeys?: string[]) =>
          host.setControl({
            context: {
              [PRUNE_AGENT]: {
                keepTools,
                ...(removeInstructionKeys === undefined
                  ? {}
                  : { removeInstructionKeys }),
              },
            },
          })

        test(
          'S1 a context hook that keeps one tool key yields a request whose tool list is exactly that tool',
          async () => {
            prune(['shell'])
            host.script.on('@@S1', [{ text: 'S1-DONE' }])
            const id = await newSession(host, PRUNE_AGENT)
            await runTurn(host, id, '@@S1 hello')
            const [request] = host.requestsFor('S1')
            const context = entryAt(contextsOf(host, id), 0)
            const shell = asArray(request?.tools).find(
              (tool) =>
                isRecord(tool) &&
                isRecord(tool.function) &&
                tool.function.name === 'shell',
            )
            note('S1', {
              offered: chatToolNames(request ?? {}),
              hookSaw: context.toolsBefore,
              shell,
            })
            expect(chatToolNames(request ?? {})).toEqual(['shell'])
            expect(asArray(context.toolsBefore).length).toBeGreaterThan(1)
          },
          TIMEOUT_MS,
        )

        test(
          'S2 a call to a pruned tool is refused and does not run',
          async () => {
            prune(['shell'])
            host.script.on('@@S2', [
              echoCall('pruned-call', 'S2-PRUNED'),
              { text: 'S2-DONE' },
            ])
            const id = await newSession(host, PRUNE_AGENT)
            await runTurn(host, id, '@@S2 call the pruned tool')
            const requests = host.requestsFor('S2')
            const result = toolResults(requests[1] ?? {})
            const ran = host
              .forSession(id, 'probe_echo')
              .filter((entry) => entry.text === 'S2-PRUNED')
            note('S2', { requests: requests.length, result, ran: ran.length })
            expect(requests).toHaveLength(2)
            expect(ran).toHaveLength(0)
            expect(result).toHaveLength(1)
            expect(result[0]).not.toContain('ECHO:')
          },
          TIMEOUT_MS,
        )

        test(
          'S5 a context hook removes the bootstrap text for one agent, and another agent in the same session still has it',
          async () => {
            prune(['shell'], [`api/${BOOTSTRAP_KEY}`])
            host.script.on('@@S5a', [{ text: 'S5A' }])
            host.script.on('@@S5b', [{ text: 'S5B' }])
            host.script.on('@@S5c', [{ text: 'S5C' }])
            const id = await newSession(host, PRUNE_AGENT)
            await runTurn(host, id, '@@S5a first, pruned agent')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: BARE_AGENT,
            })
            await runTurn(host, id, '@@S5b second, bare agent')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: PRUNE_AGENT,
            })
            await runTurn(host, id, '@@S5c third, pruned agent again')
            const [first] = host.requestsFor('S5a')
            const [second] = host.requestsFor('S5b')
            const [third] = host.requestsFor('S5c')
            const contexts = contextsOf(host, id)
            const holder = asArray(entryAt(contexts, 0).systemBefore).find(
              (part) =>
                isRecord(part) &&
                asString(part.text).includes(BOOTSTRAP_MARKER),
            )
            const holderMeta =
              isRecord(holder) && isRecord(holder.metadata)
                ? holder.metadata
                : {}
            const bootstrapEntry = asArray(
              isRecord(holderMeta.experimental)
                ? holderMeta.experimental.instructions
                : [],
            ).find(
              (item) => isRecord(item) && item.key === `api/${BOOTSTRAP_KEY}`,
            )
            note('S5', {
              hasMarker: [first, second, third].map((request) =>
                systemText(request ?? {}).includes(BOOTSTRAP_MARKER),
              ),
              removed: contexts.map((entry) => entry.removed),
              holderLength: asString(isRecord(holder) ? holder.text : '')
                .length,
              bootstrapEntryLength: asString(
                isRecord(bootstrapEntry) ? bootstrapEntry.text : '',
              ).length,
              holderKeys: instructionKeys(entryAt(contexts, 0)),
              partCount: asArray(entryAt(contexts, 0).systemBefore).length,
              rolesSecond: roles(second ?? {}),
            })
            expect(systemText(first ?? {})).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(second ?? {})).toContain(BOOTSTRAP_MARKER)
            expect(systemText(third ?? {})).not.toContain(BOOTSTRAP_MARKER)
          },
          TIMEOUT_MS,
        )

        // ── Stored messages written from a handler ─────────────────────────

        /** What one metered turn left: the requests the model received. */
        async function meteredTurn(
          directive: string,
          steps: Step[],
          meter: Omit<NonNullable<Control['meter']>, 'agent'>,
        ) {
          host.setControl({
            context: { [METER_AGENT]: { keepTools: ['probe_echo'] } },
            // A write the host consumes as a new turn would loop, so every run is capped.
            meter: { max: 4, agent: METER_AGENT, ...meter },
          })
          host.script.on(directive, steps)
          const sessionID = await newSession(host, METER_AGENT)
          await runTurn(host, sessionID, `${directive} go`)
          // An unwanted extra model turn would have started by now.
          await Bun.sleep(1_500)
          return { sessionID, requests: host.requestsFor(directive) }
        }

        /** The index of the first request that holds `METER-n`, or -1. */
        function firstSeen(requests: ProbeChatRequest[], n: number): number {
          return requests.findIndex(
            (request) => indexOfText(request, `METER-${n}`) >= 0,
          )
        }

        /** The chat message that carries `METER-n`, as `[index, role, text]`. */
        function meterMessage(body: ProbeChatRequest, n: number) {
          const index = indexOfText(body, `METER-${n}`)
          const message = chatMessages(body)[index]
          return message === undefined
            ? undefined
            : ([
                index,
                asString(message.role),
                chatMessageText(message),
              ] as const)
        }

        function toolIndexesOf(body: ProbeChatRequest): number[] {
          return chatMessages(body).flatMap((message, index) =>
            message.role === 'tool' ? [index] : [],
          )
        }

        async function sessionView(sessionID: string) {
          const context = await host.client.session.context({ sessionID })
          const inbox = await host.client.session.inbox.list({ sessionID })
          return {
            types: context.map((message) =>
              String((message as unknown as { type: string }).type),
            ),
            inbox: inbox.map((item) => {
              const record = item as unknown as {
                type?: string
                delivery?: string
                payload?: { text?: string }
              }
              return `${record.type}:${record.delivery}:${record.payload?.text ?? ''}`
            }),
          }
        }

        function meterCalls(sessionID: string) {
          return {
            calls: host.forSession(sessionID, 'synthetic-call').length,
            results: host.forSession(sessionID, 'synthetic-result').length,
            errors: host
              .forSession(sessionID, 'synthetic-error')
              .map((entry) => entry.error),
          }
        }

        const TOOL_STEPS = (tag: string, delayMs: number): Step[] => [
          echoCall(`${tag}1`, 'one', delayMs),
          echoCall(`${tag}2`, 'two', delayMs),
          { text: `${tag}-DONE` },
        ]

        test(
          'S6a a message stored from a step-ended handler, steer and resume false, reaches the model as a user message one request late, and the host starts an extra turn',
          async () => {
            const run = await meteredTurn('@@S6a', TOOL_STEPS('a', 400), {
              resume: false,
            })
            const first = firstSeen(run.requests, 1)
            const request = run.requests[first]
            note('S6a', {
              requests: run.requests.length,
              firstSeen: [1, 2, 3, 4].map((n) => firstSeen(run.requests, n)),
              message:
                request === undefined ? undefined : meterMessage(request, 1),
              toolIndexes: request === undefined ? [] : toolIndexesOf(request),
              ...meterCalls(run.sessionID),
              view: await sessionView(run.sessionID),
            })
            const counts = meterCalls(run.sessionID)
            expect(counts.errors).toEqual([])
            expect(counts.results).toBe(counts.calls)
            // Written when step 1 ends, it is in request 2 at the earliest, and
            // arrives after request 2 is built: request 3 holds it.
            expect(first).toBeGreaterThanOrEqual(1)
            expect(first).toBeLessThanOrEqual(2)
            expect(meterMessage(request ?? {}, 1)?.[1]).toBe('user')
            expect(meterMessage(request ?? {}, 1)?.[0]).toBeGreaterThan(
              toolIndexesOf(request ?? {})[0] ?? Infinity,
            )
            // Three steps were scripted. A message written from the last step is
            // taken as input, so the host runs another.
            expect(run.requests.length).toBeGreaterThan(3)
          },
          TIMEOUT_MS,
        )

        test(
          'S6b the same write after a fast tool, three times, arrives no later than request 3 and each run takes an extra turn',
          async () => {
            const seen: number[] = []
            const counts: number[] = []
            for (const n of [1, 2, 3]) {
              const run = await meteredTurn(
                `@@S6b${n}`,
                TOOL_STEPS(`b${n}`, 0),
                {
                  resume: false,
                },
              )
              seen.push(firstSeen(run.requests, 1))
              counts.push(run.requests.length)
            }
            note('S6b', { firstSeenMeter1: seen, requests: counts })
            for (const index of seen) {
              expect(index).toBeGreaterThanOrEqual(1)
              expect(index).toBeLessThanOrEqual(2)
            }
            for (const count of counts) expect(count).toBeGreaterThan(3)
          },
          TIMEOUT_MS,
        )

        test(
          'S6c the same write without resume behaves as with resume false while the turn runs',
          async () => {
            const run = await meteredTurn('@@S6c', TOOL_STEPS('c', 400), {})
            note('S6c', {
              requests: run.requests.length,
              firstSeen: [1, 2, 3, 4].map((n) => firstSeen(run.requests, n)),
              ...meterCalls(run.sessionID),
            })
            expect(run.requests.length).toBeGreaterThan(3)
          },
          TIMEOUT_MS,
        )

        test(
          'S6d a queued message with resume false is not taken mid-turn, but the host takes it after the last step and starts an extra turn',
          async () => {
            const run = await meteredTurn('@@S6d', TOOL_STEPS('d', 400), {
              delivery: 'queue',
              resume: false,
            })
            note('S6d', {
              requests: run.requests.length,
              firstSeen: [1, 2, 3, 4].map((n) => firstSeen(run.requests, n)),
              ...meterCalls(run.sessionID),
              view: await sessionView(run.sessionID),
            })
            expect(firstSeen(run.requests, 1)).toBeGreaterThanOrEqual(3)
            expect(run.requests.length).toBeGreaterThan(3)
          },
          TIMEOUT_MS,
        )

        test(
          'S6e writing only from steps that end in tool calls still ends in an extra turn when the next step is the last',
          async () => {
            const run = await meteredTurn('@@S6e', TOOL_STEPS('e', 400), {
              resume: false,
              skipFinal: true,
            })
            note('S6e', {
              requests: run.requests.length,
              firstSeen: [1, 2, 3].map((n) => firstSeen(run.requests, n)),
              ...meterCalls(run.sessionID),
            })
            expect(meterCalls(run.sessionID).errors).toEqual([])
          },
          TIMEOUT_MS,
        )

        test(
          'S6f a message stored from the turn-succeeded event with resume false leaves the session asleep, and the next user message is sent with it before it (S7)',
          async () => {
            const run = await meteredTurn('@@S6f', TOOL_STEPS('f', 100), {
              on: 'succeeded',
              resume: false,
              max: 1,
            })
            const asleep = {
              requests: run.requests.length,
              view: await sessionView(run.sessionID),
            }
            host.script.on('@@S7', [{ text: 'S7-DONE' }])
            await runTurn(host, run.sessionID, '@@S7 the next user message')
            const [next] = host.requestsFor('S7')
            note('S6f/S7', {
              asleep,
              ...meterCalls(run.sessionID),
              after: await sessionView(run.sessionID),
              next: {
                roles: roles(next ?? {}),
                message: meterMessage(next ?? {}, 1),
                userIndex: indexOfText(
                  next ?? {},
                  '@@S7 the next user message',
                ),
              },
            })
            expect(asleep.requests).toBe(3)
            expect(next).toBeDefined()
            const stored = meterMessage(next ?? {}, 1)
            expect(stored).toBeDefined()
            expect(stored?.[0]).toBeLessThan(
              indexOfText(next ?? {}, '@@S7 the next user message'),
            )
          },
          TIMEOUT_MS,
        )

        test(
          'S6g the same write from the turn-succeeded event without resume wakes the session',
          async () => {
            const run = await meteredTurn('@@S6g', TOOL_STEPS('g', 100), {
              on: 'succeeded',
              max: 1,
            })
            note('S6g', {
              requests: run.requests.length,
              ...meterCalls(run.sessionID),
              view: await sessionView(run.sessionID),
            })
            expect(run.requests.length).toBeGreaterThan(3)
          },
          TIMEOUT_MS,
        )

        test(
          'S8 a step with two parallel tool calls yields one step-ended event, and a stored message from it follows both tool results',
          async () => {
            const parallel = (tag: string): Step[] => [
              {
                toolCalls: [
                  {
                    id: `${tag}1`,
                    name: 'probe_echo',
                    arguments: { text: 'left', delayMs: 300 },
                  },
                  {
                    id: `${tag}2`,
                    name: 'probe_echo',
                    arguments: { text: 'right', delayMs: 100 },
                  },
                ],
              },
              { text: `${tag}-DONE` },
            ]
            host.setControl({
              context: { [METER_AGENT]: { keepTools: ['probe_echo'] } },
            })
            host.script.on('@@S8a', parallel('s8a'))
            const plainID = await newSession(host, METER_AGENT)
            await runTurn(host, plainID, '@@S8a go')
            const ended = eventsOf(host, plainID, 'session.step.ended')
            const started = eventsOf(host, plainID, 'session.step.started')
            const plainRequests = host.requestsFor('S8a')
            const run = await meteredTurn('@@S8b', parallel('s8b'), {
              resume: false,
              max: 1,
            })
            const withMeter = run.requests[firstSeen(run.requests, 1)]
            note('S8', {
              requests: plainRequests.length,
              toolCalls: toolResults(plainRequests[1] ?? {}).length,
              started: started.length,
              ended: ended.map((entry) => ({
                finish: isRecord(entry.data) ? entry.data.finish : undefined,
              })),
              meter: {
                message:
                  withMeter === undefined
                    ? undefined
                    : meterMessage(withMeter, 1),
                toolIndexes:
                  withMeter === undefined ? [] : toolIndexesOf(withMeter),
                ...meterCalls(run.sessionID),
              },
            })
            expect(toolResults(plainRequests[1] ?? {})).toHaveLength(2)
            expect(started).toHaveLength(2)
            expect(ended).toHaveLength(2)
            expect(withMeter).toBeDefined()
            expect(meterMessage(withMeter ?? {}, 1)?.[0]).toBeGreaterThan(
              Math.max(...toolIndexesOf(withMeter ?? {})),
            )
          },
          TIMEOUT_MS,
        )

        test(
          'S9 an agent with a step limit of 3 makes a text-only third step and stops',
          async () => {
            host.setControl({
              context: { [STEPS_AGENT]: { keepTools: ['probe_echo'] } },
            })
            host.script.on('@@S9', [
              echoCall('t1', 'one'),
              echoCall('t2', 'two'),
              { text: 'S9-FINAL' },
            ])
            const id = await newSession(host, STEPS_AGENT)
            await runTurn(host, id, '@@S9 go')
            await Bun.sleep(800)
            const requests = host.requestsFor('S9')
            const choices = requests.map(
              (request) => (request as Record<string, unknown>).tool_choice,
            )
            const tail = chatMessages(requests[2] ?? {}).at(-1)
            note('S9', {
              requests: requests.length,
              toolChoice: choices,
              tools: requests.map((request) => chatToolNames(request)),
              lastRole: tail?.role,
              lastText: chatMessageText(tail).slice(0, 120),
            })
            expect(requests).toHaveLength(3)
            expect(choices.slice(0, 2)).toEqual([undefined, undefined])
            // `none` on the limit step up to 2.5.1; no field from 2.6.0, which refuses the calls itself (S9b).
            expect(choices[2] ?? 'none').toBe('none')
            // The closing text: `CRITICAL - MAXIMUM STEPS REACHED` up to 2.5.1, `This is your last step` from 2.6.0.
            expect(chatMessageText(tail)).toMatch(
              /MAXIMUM STEPS REACHED|This is your last step/,
            )
          },
          TIMEOUT_MS,
        )

        test(
          'S9b a model that calls a tool on the limit step anyway has the call dropped and gets no further step',
          async () => {
            host.setControl({
              context: { [STEPS_AGENT]: { keepTools: ['probe_echo'] } },
            })
            host.script.on('@@S9b', [
              echoCall('u1', 'one'),
              echoCall('u2', 'two'),
              echoCall('u3', 'three'),
              { text: 'S9B-FINAL' },
            ])
            const id = await newSession(host, STEPS_AGENT)
            await runTurn(host, id, '@@S9b go')
            await Bun.sleep(800)
            const requests = host.requestsFor('S9b')
            const ran = host
              .forSession(id, 'probe_echo')
              .map((entry) => entry.text)
            note('S9b', { requests: requests.length, ran })
            expect(requests).toHaveLength(3)
            expect(ran).toEqual(['one', 'two'])
          },
          TIMEOUT_MS,
        )

        test(
          'S14 a step-ended event is tied to its request through the assistant message id that step-started carries with the agent',
          async () => {
            host.setControl({
              context: { [METER_AGENT]: { keepTools: ['probe_echo'] } },
            })
            host.script.on('@@S14', TOOL_STEPS('s14', 0))
            const id = await newSession(host, METER_AGENT)
            await runTurn(host, id, '@@S14 go')
            const started = eventsOf(host, id, 'session.step.started')
            const ended = eventsOf(host, id, 'session.step.ended')
            const contexts = contextsOf(host, id)
            const idOf = (entry: Entry | undefined) =>
              isRecord(entry?.data)
                ? asString(entry.data.assistantMessageID)
                : ''
            const messageIds = (entry: Entry | undefined) =>
              asArray(entry?.messages).flatMap((message) =>
                isRecord(message) ? [asString(message.id)] : [],
              )
            const order = host
              .forSession(id)
              .filter(
                (entry) => entry.type === 'context' || entry.type === 'event',
              )
              .map((entry) =>
                entry.type === 'context'
                  ? 'context'
                  : String(entry.event).replace('session.', ''),
              )
            note('S14', {
              started: started.map((entry) => ({
                agent: isRecord(entry.data) ? entry.data.agent : undefined,
                sameId: ended.some((end) => idOf(end) === idOf(entry)),
              })),
              contexts: contexts.length,
              inNextContext: ended.map((end, index) => [
                messageIds(contexts[index]).includes(idOf(end)),
                messageIds(contexts[index + 1]).includes(idOf(end)),
              ]),
              order,
            })
            expect(started).toHaveLength(3)
            expect(ended).toHaveLength(3)
            expect(contexts).toHaveLength(3)
            for (const [index, end] of ended.entries()) {
              const begin = started[index]
              expect(idOf(begin)).toBe(idOf(end))
              expect(isRecord(begin?.data) ? begin.data.agent : undefined).toBe(
                METER_AGENT,
              )
              expect(messageIds(contexts[index])).not.toContain(idOf(end))
              if (index + 1 < contexts.length) {
                expect(messageIds(contexts[index + 1])).toContain(idOf(end))
              }
            }
          },
          TIMEOUT_MS,
        )

        // ── Code Mode and skills ───────────────────────────────────────────

        const STRIP_BOOTSTRAP = [`api/${BOOTSTRAP_KEY}`]

        test(
          'S10 with execute pruned from the request, the Code Mode catalog text stays in the system text, and the hook can cut it by key',
          async () => {
            prune(['shell'], STRIP_BOOTSTRAP)
            host.script.on('@@S10a', [{ text: 'S10A' }])
            const first = await newSession(host, PRUNE_AGENT)
            await runTurn(host, first, '@@S10a go')
            const [kept] = host.requestsFor('S10a')
            prune(['shell'], [...STRIP_BOOTSTRAP, 'core/codemode'])
            host.script.on('@@S10b', [{ text: 'S10B' }])
            const second = await newSession(host, PRUNE_AGENT)
            await runTurn(host, second, '@@S10b go')
            const [cut] = host.requestsFor('S10b')
            const keptText = systemText(kept ?? {})
            note('S10', {
              offered: chatToolNames(kept ?? {}),
              catalogInSystem: keptText.includes('# Code Mode'),
              mentionsExecute: keptText.includes('`execute`'),
              listsSystematicTools: keptText.includes('systematic_'),
              keys: instructionKeys(entryAt(contextsOf(host, first), 0)),
              catalogBytes: keptText.length - systemText(cut ?? {}).length,
              catalogAfterCut: systemText(cut ?? {}).includes('# Code Mode'),
            })
            expect(chatToolNames(kept ?? {})).toEqual(['shell'])
            expect(keptText).toContain('# Code Mode')
            expect(keptText).toContain('`execute`')
            expect(keptText).not.toContain('systematic_')
            expect(systemText(cut ?? {})).not.toContain('# Code Mode')
          },
          TIMEOUT_MS,
        )

        function skillFacts(
          request: ProbeChatRequest | undefined,
          context: Entry | undefined,
        ) {
          const system = systemText(request ?? {})
          return {
            guidanceEntry: instructionKeys(context).includes(
              'core/skill-guidance',
            ),
            availableSkills: system.includes('<available_skills>'),
            useSkillTool: system.includes('Use the skill tool'),
            skillToolOffered: chatToolNames(request ?? {}).includes('skill'),
            skillToolSeenByHook: asStrings(context?.toolsBefore).includes(
              'skill',
            ),
            skillTextInMessages: chatMessages(request ?? {}).some(
              (message) =>
                message.role !== 'system' &&
                chatMessageText(message).includes('<available_skills>'),
            ),
          }
        }

        test(
          'S11 an agent that denies the skill tool gets no host skills block, and a session-level allow brings it back',
          async () => {
            host.setControl({
              context: {
                [SKILL_AGENT]: { removeInstructionKeys: STRIP_BOOTSTRAP },
                [NOSKILL_AGENT]: { removeInstructionKeys: STRIP_BOOTSTRAP },
              },
            })
            const allow = [
              { action: 'skill', resource: '*', effect: 'allow' as const },
            ]
            const facts: Record<string, unknown> = {}
            const run = async (
              label: string,
              agent: string,
              permissions?: typeof allow,
            ) => {
              host.script.on(`@@S11${label}`, [{ text: label }])
              const id = await newSession(host, agent, permissions)
              await runTurn(host, id, `@@S11${label} go`)
              const [request] = host.requestsFor(`S11${label}`)
              facts[label] = skillFacts(
                request,
                entryAt(contextsOf(host, id), 0),
              )
              return id
            }
            await run('control', SKILL_AGENT)
            await run('denied', NOSKILL_AGENT)
            await run('allowedAtCreate', NOSKILL_AGENT, allow)
            // A rule added after the first turn.
            host.script.on('@@S11later1', [{ text: 'L1' }])
            host.script.on('@@S11later2', [{ text: 'L2' }])
            const later = await newSession(host, NOSKILL_AGENT)
            await runTurn(host, later, '@@S11later1 go')
            await host.client.session.update({
              sessionID: later,
              permissions: allow,
            })
            await runTurn(host, later, '@@S11later2 go')
            const [l1] = host.requestsFor('S11later1')
            const [l2] = host.requestsFor('S11later2')
            const contexts = contextsOf(host, later)
            facts.laterBefore = skillFacts(l1, entryAt(contexts, 0))
            facts.laterAfter = skillFacts(l2, entryAt(contexts, 1))
            note('S11', facts)
            expect(facts.control).toMatchObject({
              guidanceEntry: true,
              availableSkills: true,
              useSkillTool: true,
            })
            expect(facts.denied).toMatchObject({
              guidanceEntry: false,
              availableSkills: false,
              useSkillTool: false,
              skillToolOffered: false,
            })
            // A rule present at creation counts like the agent's own: the block is back.
            expect(facts.allowedAtCreate).toMatchObject({
              guidanceEntry: true,
              availableSkills: true,
              useSkillTool: true,
              skillToolOffered: true,
            })
            // A rule added after the first turn reveals the tool schema, and the
            // system block, built once for the session, stays without the guidance.
            expect(facts.laterBefore).toMatchObject({ skillToolOffered: false })
            expect(facts.laterAfter).toMatchObject({
              guidanceEntry: false,
              availableSkills: false,
              useSkillTool: false,
              skillToolOffered: true,
            })
          },
          TIMEOUT_MS,
        )

        test(
          'S12 with execute as the only tool, a call inside it reaches the host catalog and the Systematic search, and none of its other tools',
          async () => {
            plantExecLearning(host.fixture.projectDir)
            host.setControl({
              context: {
                [EXEC_AGENT]: {
                  keepTools: ['execute'],
                  removeInstructionKeys: STRIP_BOOTSTRAP,
                },
              },
            })
            host.script.on('@@S12', [
              toolCallTurn('x1', 'execute', { code: EXEC_CODE }),
              { text: 'S12-DONE' },
            ])
            const id = await newSession(host, EXEC_AGENT)
            await runTurn(host, id, '@@S12 go')
            const requests = host.requestsFor('S12')
            const raw = toolResults(requests[1] ?? {})[0] ?? ''
            const result = JSON.parse(raw) as {
              paths: string[]
              found: unknown
              attempts: Record<string, string>
            }
            note('S12', result)
            expect(chatToolNames(requests[0] ?? {})).toEqual(['execute'])
            expect(result.paths.length).toBeGreaterThan(0)
            expect(
              result.paths.filter((entry) => entry.includes('systematic')),
            ).toEqual(['tools.systematic.code.search'])
            expect(foundText(result.found)).toContain(EXEC_LEARNING)
            expect(foundText(result.found)).toContain(EXEC_LEARNING_TITLE)
            for (const name of [
              'systematic_skill',
              'systematic_search',
              'systematic_task_message',
              'systematic_task_status',
              'systematic_task_cancel',
              'shell',
              'read',
              'probe_echo',
            ]) {
              expect(result.attempts[name]).toContain(`Unknown tool '${name}'`)
            }
          },
          TIMEOUT_MS,
        )
      })

      // ── Hosts with a user rule ─────────────────────────────────────────

      /** A pending permission request in the session, as the client lists it. */
      async function pendingAsks(host: ProbeHost, sessionID: string) {
        const listed = await host.client.permission.list({ sessionID })
        return listed.map((item) => {
          const record = item as unknown as Entry
          return {
            id: asString(record.id),
            action: asString(record.action),
            resources: asStrings(record.resources),
          }
        })
      }

      async function withHost<T>(
        options: ProbeHostOptions,
        run: (host: ProbeHost) => Promise<T>,
      ): Promise<T> {
        const host = await startProbeHost(options)
        try {
          return await run(host)
        } finally {
          await host.stop()
        }
      }

      const SHELL_RULE = (effect: 'ask' | 'allow' | 'deny') => ({
        permissions: [{ action: 'shell', resource: '*', effect }],
      })

      describe('a user rule on the shell action', () => {
        const onlyShell = {
          context: { [PRUNE_AGENT]: { keepTools: ['shell'] } },
        } satisfies Control

        /** Prompts a shell call from the pruned agent and reports whether it asked and ran. */
        async function shellCall(effect: 'ask' | 'allow') {
          return withHost(
            {
              agents: { [PRUNE_AGENT]: { system: 'PROBE-PRUNE-SYSTEM' } },
              config: SHELL_RULE(effect),
            },
            async (host) => {
              host.setControl(onlyShell)
              host.script.on('@@S3', [
                toolCallTurn('sh1', 'shell', {
                  command: 'touch s3-ran.txt',
                  description: 'probe',
                }),
                { text: 'S3-DONE' },
              ])
              const id = await newSession(host, PRUNE_AGENT)
              await host.client.session.prompt({
                sessionID: id,
                text: '@@S3 go',
              })
              let asks: Awaited<ReturnType<typeof pendingAsks>> = []
              const settled = Date.now() + 15_000
              while (Date.now() < settled) {
                asks = await pendingAsks(host, id)
                if (asks.length > 0) break
                const [request] = host.requestsFor('S3')
                if (
                  toolResults(host.requestsFor('S3')[1] ?? request ?? {})
                    .length > 0
                )
                  break
                await Bun.sleep(100)
              }
              const pending = asks[0]
              if (pending !== undefined) {
                await host.client.permission.reply({
                  sessionID: id,
                  requestID: pending.id,
                  decision: 'reject',
                })
              }
              await host.client.session.wait({ sessionID: id })
              await Bun.sleep(300)
              const requests = host.requestsFor('S3')
              return {
                offered: chatToolNames(requests[0] ?? {}),
                asked: asks,
                ran: fs.existsSync(
                  path.join(host.fixture.projectDir, 's3-ran.txt'),
                ),
                result: toolResults(requests[1] ?? {}),
              }
            },
          )
        }

        test(
          'S3 with a user rule that asks for shell commands and no plugin rules, a shell call from the pruned agent asks',
          async () => {
            const asked = await shellCall('ask')
            const allowed = await shellCall('allow')
            note('S3', { asked, allowed })
            expect(asked.offered).toEqual(['shell'])
            expect(asked.asked.map((ask) => ask.action)).toEqual(['shell'])
            expect(asked.ran).toBe(false)
            // Control: the same agent under a user allow runs without asking.
            expect(allowed.asked).toEqual([])
            expect(allowed.ran).toBe(true)
          },
          TIMEOUT_MS,
        )
      })

      describe('a user rule that asks for every action', () => {
        test(
          'S4 the pruned request still lists one tool, and the rule reveals the tool a plugin rule denied',
          async () => {
            await withHost(
              {
                agents: {
                  [BARE_AGENT]: { system: 'PROBE-BARE-SYSTEM' },
                  [PRUNE_AGENT]: {
                    system: 'PROBE-PRUNE-SYSTEM',
                    permissions: [SKILL_DENY],
                  },
                },
                config: {
                  permissions: [{ action: '*', resource: '*', effect: 'ask' }],
                },
              },
              async (host) => {
                host.setControl({
                  context: { [PRUNE_AGENT]: { keepTools: ['shell'] } },
                })
                host.script.on('@@S4a', [{ text: 'S4A' }])
                host.script.on('@@S4b', [{ text: 'S4B' }])
                const bare = await newSession(host, BARE_AGENT)
                await runTurn(host, bare, '@@S4a go')
                const pruned = await newSession(host, PRUNE_AGENT)
                await runTurn(host, pruned, '@@S4b go')
                const [bareRequest] = host.requestsFor('S4a')
                const [prunedRequest] = host.requestsFor('S4b')
                const seen = entryAt(contextsOf(host, pruned), 0)
                note('S4', {
                  bareOffered: chatToolNames(bareRequest ?? {}),
                  prunedOffered: chatToolNames(prunedRequest ?? {}),
                  hookSaw: seen.toolsBefore,
                })
                expect(chatToolNames(prunedRequest ?? {})).toEqual(['shell'])
                expect(chatToolNames(bareRequest ?? {}).length).toBeGreaterThan(
                  1,
                )
                // The agent denied `skill`; the user's later rule shows it again.
                expect(asStrings(seen.toolsBefore)).toContain('skill')
              },
            )
          },
          TIMEOUT_MS,
        )
      })

      describe('the host full Code Mode flag', () => {
        const FULL = { experimental: { full_codemode: true } }
        const SHELL_INSIDE = `try {
  const result = await tools.shell({ command: 'touch s13-ran.txt' })
  return { ok: true, exitCode: result.exitCode }
} catch (error) {
  return { ok: false, error: String(error && error.message ? error.message : error).slice(0, 300) }
}`

        /** Runs a shell call inside `execute` under one user rule, and reports whether it asked and ran. */
        async function shellInsideExecute(effect: 'ask' | 'allow' | 'deny') {
          return withHost(
            {
              agents: { [EXEC_AGENT]: { system: 'PROBE-EXEC-SYSTEM' } },
              config: { ...FULL, ...SHELL_RULE(effect) },
            },
            async (host) => {
              host.setControl({
                context: { [EXEC_AGENT]: { keepTools: ['execute'] } },
              })
              host.script.on('@@S13', [
                toolCallTurn('x1', 'execute', { code: SHELL_INSIDE }),
                { text: 'S13-DONE' },
              ])
              const id = await newSession(host, EXEC_AGENT)
              await host.client.session.prompt({
                sessionID: id,
                text: '@@S13 go',
              })
              let asks: Awaited<ReturnType<typeof pendingAsks>> = []
              const limit = Date.now() + 15_000
              while (Date.now() < limit) {
                asks = await pendingAsks(host, id)
                if (asks.length > 0 || host.requestsFor('S13').length > 1) break
                await Bun.sleep(100)
              }
              const [pending] = asks
              if (pending !== undefined) {
                await host.client.permission.reply({
                  sessionID: id,
                  requestID: pending.id,
                  decision: 'reject',
                })
              }
              await host.client.session.wait({ sessionID: id })
              await Bun.sleep(300)
              const requests = host.requestsFor('S13')
              const context = entryAt(contextsOf(host, id), 0)
              return {
                offered: chatToolNames(requests[0] ?? {}),
                hookSaw: context.toolsBefore,
                asked: asks.map((ask) => ask.action),
                ran: fs.existsSync(
                  path.join(host.fixture.projectDir, 's13-ran.txt'),
                ),
                result: toolResults(requests[1] ?? {})[0],
              }
            },
          )
        }

        test(
          'S13 with the host full Code Mode on, a shell call inside execute asks under a user ask rule and is refused under a deny rule',
          async () => {
            const ask = await shellInsideExecute('ask')
            const deny = await shellInsideExecute('deny')
            const allow = await shellInsideExecute('allow')
            note('S13', { ask, deny, allow })
            // With the flag on, the shell is no longer a direct tool.
            expect(asStrings(ask.hookSaw)).not.toContain('shell')
            expect(ask.asked).toEqual(['shell'])
            expect(ask.ran).toBe(false)
            expect(deny.asked).toEqual([])
            expect(deny.ran).toBe(false)
            expect(allow.asked).toEqual([])
            expect(allow.ran).toBe(true)
          },
          TIMEOUT_MS,
        )

        test('S12b with the flag on and execute as the only tool, a call inside it reaches the shell, the host tools and the Systematic search, and none of its other tools', async () => {
          await withHost(
            {
              systematic: true,
              agents: { [EXEC_AGENT]: { system: 'PROBE-EXEC-SYSTEM' } },
              config: FULL,
            },
            async (host) => {
              plantExecLearning(host.fixture.projectDir)
              host.setControl({
                context: { [EXEC_AGENT]: { keepTools: ['execute'] } },
              })
              host.script.on('@@S12b', [
                toolCallTurn('x1', 'execute', { code: EXEC_CODE }),
                { text: 'S12B-DONE' },
              ])
              const id = await newSession(host, EXEC_AGENT)
              await runTurn(host, id, '@@S12b go')
              const requests = host.requestsFor('S12b')
              const result = JSON.parse(
                toolResults(requests[1] ?? {})[0] ?? '{}',
              ) as {
                paths: string[]
                found: unknown
                attempts: Record<string, string>
              }
              note('S12b', result)
              expect(chatToolNames(requests[0] ?? {})).toEqual(['execute'])
              expect(result.paths).toContain('tools.shell')
              expect(
                result.paths.filter((entry) => entry.includes('systematic')),
              ).toEqual(['tools.systematic.code.search'])
              expect(foundText(result.found)).toContain(EXEC_LEARNING)
              expect(foundText(result.found)).toContain(EXEC_LEARNING_TITLE)
              for (const name of [
                'systematic_skill',
                'systematic_search',
                'systematic_task_message',
                'systematic_task_status',
                'systematic_task_cancel',
              ]) {
                expect(result.attempts[name]).toContain(
                  `Unknown tool '${name}'`,
                )
              }
            },
          )
        }, 300_000)
      })

      // ── The context-hook overlay (S15 to S19) ──────────────────────────
      //
      // The plugin keeps one line per step, keyed by the step's assistant
      // message id, and the `context` hook inserts each known line after that
      // step's tool results. Nothing is written to the session.

      const OVERLAY_AGENT = 'probe-overlay'
      const LINE_PATTERN = /STEP-LINE (\d+) in=(\S+) out=(\S+) cost=(\S+)/

      type Overlay = NonNullable<Control['overlay']>

      function overlayControl(overlay: Partial<Overlay> = {}): Control {
        return {
          context: { [OVERLAY_AGENT]: { keepTools: ['probe_echo'] } },
          overlay: { agent: OVERLAY_AGENT, ...overlay },
        }
      }

      /** The `STEP-LINE n` lines of a request in order, as `[index, n, text]`. */
      function linesIn(body: ProbeChatRequest): [number, number, string][] {
        return asArray(body.messages).flatMap((message, index) => {
          const text = chatMessageText(message)
          const match = LINE_PATTERN.exec(text)
          return match === null ? [] : [[index, Number(match[1]), text]]
        })
      }

      /** The roles of a request's messages, each tool-result carrier shown as `tool-result` on the Anthropic wire. */
      function shape(body: ProbeChatRequest): string[] {
        return asArray(body.messages).map((message) => {
          if (!isRecord(message)) return '?'
          const parts = asArray(message.content).filter(isRecord)
          const kinds = parts.map((part) => asString(part.type))
          if (message.role === 'user' && kinds.includes('tool_result')) {
            return kinds.every((kind) => kind === 'tool_result')
              ? 'user[tool_result]'
              : `user[${kinds.join(',')}]`
          }
          return asString(message.role)
        })
      }

      /**
       * Whether every assistant tool call in a request is answered by tool
       * results that start right after it: on the chat wire the `tool`
       * messages that follow, on the Anthropic wire the `tool_result` blocks
       * of the next user message. A message between a call and its result, or
       * a result missing, makes the provider reject the request.
       */
      function pairsIntact(body: ProbeChatRequest, wire: 'chat' | 'anthropic') {
        const messages = asArray(body.messages).filter(isRecord)
        const broken: number[] = []
        messages.forEach((message, index) => {
          if (message.role !== 'assistant') return
          if (wire === 'chat') {
            const ids = asArray(message.tool_calls)
              .filter(isRecord)
              .map((call) => asString(call.id))
            if (ids.length === 0) return
            const answered: string[] = []
            for (
              let next = index + 1;
              messages[next]?.role === 'tool';
              next++
            ) {
              answered.push(asString(messages[next]?.tool_call_id))
            }
            if (ids.some((id) => !answered.includes(id))) broken.push(index)
            return
          }
          const ids = asArray(message.content)
            .filter(isRecord)
            .filter((part) => part.type === 'tool_use')
            .map((part) => asString(part.id))
          if (ids.length === 0) return
          const following = messages[index + 1]
          const answered = asArray(following?.content)
            .filter(isRecord)
            .filter((part) => part.type === 'tool_result')
            .map((part) => asString(part.tool_use_id))
          if (
            following?.role !== 'user' ||
            ids.some((id) => !answered.includes(id))
          )
            broken.push(index)
        })
        return broken
      }

      /** Adjacent messages of one role: the Anthropic wire rejects two user messages in a row. */
      function sameRoleNeighbours(body: ProbeChatRequest): number[] {
        const roleList = asArray(body.messages)
          .filter(isRecord)
          .map((message) => asString(message.role))
        return roleList.flatMap((role, index) =>
          role !== 'system' && role === roleList[index - 1] ? [index] : [],
        )
      }

      interface TurnResult {
        sessionID: string
        requests: ProbeChatRequest[]
      }

      /** One turn of `steps` tool calls and a closing text, on one session. */
      async function overlayTurn(
        host: ProbeHost,
        directive: string,
        steps: number,
        delayMs: number,
        sessionID?: string,
      ): Promise<TurnResult> {
        host.script.on(directive, [
          ...Array.from({ length: steps }, (_, index) =>
            echoCall(
              `${directive}-${index}`,
              `${directive}-t${index}`,
              delayMs,
            ),
          ),
          { text: `${directive}-DONE` },
        ])
        const id = sessionID ?? (await newSession(host, OVERLAY_AGENT))
        await runTurn(host, id, `${directive} go`)
        await Bun.sleep(300)
        return { sessionID: id, requests: host.requestsFor(directive) }
      }

      /** The usage line a step's result must carry on the Anthropic wire, from request `index`. */
      function usageLine(n: number, index: number): string {
        const usage = anthropicUsage(index)
        return `STEP-LINE ${n} in=${usage.input} out=${usage.output} cost=0`
      }

      for (const wire of ['chat', 'anthropic'] as const) {
        describe(`the overlay on the ${wire} wire`, () => {
          let host: ProbeHost

          beforeAll(async () => {
            host = await startProbeHost({
              wire,
              agents: { [OVERLAY_AGENT]: { system: 'PROBE-OVERLAY-SYSTEM' } },
            })
          }, 300_000)

          afterAll(async () => {
            await host.stop()
          }, TIMEOUT_MS)

          test(
            `S15 a user text message inserted by the context hook lands after each step's tool results on the ${wire} wire without splitting a call from its result`,
            async () => {
              host.setControl(overlayControl({ source: 'context' }))
              const run = await overlayTurn(host, `@@S15${wire}`, 4, 0)
              const last = run.requests.at(-1) ?? {}
              note(`S15.${wire}`, {
                requests: run.requests.length,
                shapes: run.requests.map(shape),
                lines: run.requests.map((request) =>
                  linesIn(request).map(([index, n]) => [index, n]),
                ),
                broken: run.requests.map((request) =>
                  pairsIntact(request, wire),
                ),
                sameRole: run.requests.map(sameRoleNeighbours),
                hook: host
                  .forSession(run.sessionID, 'context')
                  .map((entry) => entry.inserted),
                lastLine: linesIn(last).at(-1)?.[2],
              })
              expect(run.requests).toHaveLength(5)
              run.requests.forEach((request, index) => {
                expect(linesIn(request).map(([, n]) => n)).toEqual(
                  Array.from({ length: index }, (_, line) => line + 1),
                )
                expect(pairsIntact(request, wire)).toEqual([])
              })
            },
            TIMEOUT_MS,
          )

          test.each(['assistant', 'system'] as const)(
            `S15 the same insertion as ${wire === 'chat' ? 'a chat' : 'an Anthropic'} %s-role message: outcome recorded (${wire})`,
            async (role) => {
              host.setControl(overlayControl({ source: 'context', role }))
              const run = await overlayTurn(
                host,
                `@@S15role${role}${wire}`,
                2,
                0,
              )
              const sessionContext = await host.client.session.context({
                sessionID: run.sessionID,
              })
              note(`S15.role.${role}.${wire}`, {
                requests: run.requests.length,
                shapes: run.requests.map((request) =>
                  asArray(request.messages).map((message) =>
                    isRecord(message) ? asString(message.role) : '?',
                  ),
                ),
                system: run.requests.map(
                  (request) =>
                    asArray((request as Record<string, unknown>).system).length,
                ),
                lines: run.requests.map((request) =>
                  linesIn(request).map(([index, n]) => [index, n]),
                ),
                broken: run.requests.map((request) =>
                  pairsIntact(request, wire),
                ),
                sameRole: run.requests.map(sameRoleNeighbours),
                carrier: asArray(run.requests.at(-1)?.messages)
                  .filter((message) =>
                    chatMessageText(message).includes('STEP-LINE 1'),
                  )
                  .map((message) => withoutCacheMarkers(message)),
                lastType: (
                  sessionContext.at(-1) as unknown as { type?: string }
                )?.type,
              })
              expect(run.requests).toHaveLength(3)
              for (const request of run.requests) {
                expect(pairsIntact(request, wire)).toEqual([])
              }
              const lastRequest = run.requests.at(-1) ?? {}
              const carrier = asArray(lastRequest.messages)
                .filter((message) =>
                  chatMessageText(message).includes('STEP-LINE 1'),
                )
                .map((message) => withoutCacheMarkers(message))
              expect(carrier).toHaveLength(1)
              if (role === 'assistant') {
                // The line is an assistant message: the request ends on one (a prefill), and two assistants can touch.
                expect(
                  asArray(run.requests[1]?.messages).filter(isRecord).at(-1)
                    ?.role,
                ).toBe('assistant')
                expect(sameRoleNeighbours(lastRequest).length).toBeGreaterThan(
                  0,
                )
              } else {
                // The host lowers a mid-conversation system message to user text in `<system-update>` tags.
                expect(chatMessageText(carrier[0])).toContain('<system-update>')
                for (const request of run.requests) {
                  expect(sameRoleNeighbours(request)).toEqual([])
                }
                if (wire === 'anthropic') {
                  // It joins the tool-result user message, after the tool_result block.
                  expect(shape(lastRequest)).toEqual([
                    'user',
                    'assistant',
                    'user[tool_result,text]',
                    'assistant',
                    'user[tool_result,text]',
                  ])
                }
              }
            },
            TIMEOUT_MS,
          )

          test(
            `S16 the line for step N is in request N+1 when it is built from the session context in the hook (${wire})`,
            async () => {
              host.setControl(
                overlayControl({ source: 'context', usageProbe: true }),
              )
              const run = await overlayTurn(host, `@@S16c${wire}`, 3, 0)
              const hooks = host.forSession(run.sessionID, 'context')
              note(`S16.context.${wire}`, {
                lines: run.requests.map((request) =>
                  linesIn(request).map(([, , text]) => text),
                ),
                hookSawFinished: hooks.map((entry) =>
                  asArray(entry.usage)
                    .filter(isRecord)
                    .filter((item) => item.finish !== undefined)
                    .map((item) => item.tokens),
                ),
                endedAtHook: hooks.map(
                  (entry) => asArray(entry.endedAtHook).length,
                ),
              })
              run.requests.forEach((request, index) => {
                expect(linesIn(request)).toHaveLength(index)
              })
              if (wire === 'anthropic') {
                // The line for step n carries the usage the server reported for request n-1 of this turn.
                const offset = host.model.requests.indexOf(
                  run.requests[0] ?? {},
                )
                const texts = linesIn(run.requests[3] ?? {}).map(
                  ([, , text]) => text,
                )
                expect(texts).toEqual([
                  usageLine(1, offset),
                  usageLine(2, offset + 1),
                  usageLine(3, offset + 2),
                ])
              }
            },
            TIMEOUT_MS,
          )

          /** What each request of a turn held, and which step-ended events the hook had been given. */
          function timing(run: TurnResult) {
            const hooks = host.forSession(run.sessionID, 'context')
            return run.requests.map((request, index) => {
              const known = new Set(
                asArray(hooks[index]?.before)
                  .filter(isRecord)
                  .map((message) => asString(message.id)),
              )
              const delivered = asStrings(hooks[index]?.endedAtHook).filter(
                (id) => known.has(id),
              )
              return {
                request: index,
                finishedSteps: index,
                eventsDelivered: delivered.length,
                lines: linesIn(request).map(([, n]) => n),
              }
            })
          }

          test.each([
            ['fast tools', 0],
            ['fast tools again', 0],
            ['slow tools', 400],
          ] as const)(
            `S16 with the line built from the step-ended event, %s, the line for step N first appears in request N+2 (${wire})`,
            async (label, delay) => {
              host.setControl(overlayControl({ source: 'event' }))
              const run = await overlayTurn(
                host,
                `@@S16e${wire}${label.replace(/\W/g, '')}`,
                4,
                delay,
              )
              const seen = timing(run)
              note(`S16.event.${wire}.${label}`, seen)
              for (const { request, lines } of seen) {
                // Request k holds the lines of steps 1 to k-2, one request late.
                expect(lines).toEqual(
                  Array.from(
                    { length: Math.max(0, request - 1) },
                    (_, i) => i + 1,
                  ),
                )
              }
            },
            TIMEOUT_MS,
          )

          test(
            `S17 over a 5-step turn each request is the previous one plus appended messages: context source, event source, and events held 150 and 250 ms (${wire})`,
            async () => {
              const reports: Record<string, unknown> = {}
              const steps: Record<string, PrefixStep[]> = {}
              const lastLines: Record<string, number> = {}
              for (const [label, overlay, delay] of [
                ['context', { source: 'context' }, 0],
                ['event', { source: 'event' }, 0],
                ['eventSlowTools', { source: 'event' }, 300],
                // The tool must outlast the hold: held events queue, so on a shorter step each line is later than the last.
                ['eventHeld', { source: 'event', eventDelayMs: 150 }, 300],
                ['eventHeldSlow', { source: 'event', eventDelayMs: 250 }, 100],
              ] as const) {
                host.setControl(overlayControl(overlay))
                const run = await overlayTurn(
                  host,
                  `@@S17${wire}${label}`,
                  5,
                  delay,
                )
                expect(run.requests).toHaveLength(6)
                steps[label] = prefixReport(run.requests)
                lastLines[label] = linesIn(run.requests.at(-1) ?? {}).length
                reports[label] = {
                  steps: prefixReport(run.requests),
                  lines: run.requests.map((request) =>
                    linesIn(request).map(([index, n]) => [index, n]),
                  ),
                }
              }
              note(`S17.${wire}`, reports)
              // A line that arrives within one step of its step keeps every request an extension of the last.
              for (const label of [
                'context',
                'event',
                'eventSlowTools',
                'eventHeld',
              ]) {
                // With no line in the turn, the append-only check would pass without testing anything.
                expect(lastLines[label]).toBeGreaterThan(0)
                expect(steps[label]?.every((step) => step.appendOnly)).toBe(
                  true,
                )
              }
              // A line that arrives later than that is inserted into a list the previous request already sent.
              expect(
                steps.eventHeldSlow?.some((step) => !step.appendOnly),
              ).toBe(true)
            },
            TIMEOUT_MS,
          )
        })
      }

      describe('the overlay across a second user turn and a host restart', () => {
        const host = {
          agents: { [OVERLAY_AGENT]: { system: 'PROBE-OVERLAY-SYSTEM' } },
        }

        async function withOverlayHost<T>(
          run: (probe: ProbeHost) => Promise<T>,
        ): Promise<T> {
          const probe = await startProbeHost(host)
          try {
            return await run(probe)
          } finally {
            await probe.stop()
          }
        }

        test.each([
          [
            'the usage read from the session context, nothing stored',
            { source: 'context' },
            { restartKeepsLines: true, firstTurnLines: 3 },
          ],
          [
            'the line from the step-ended event, kept in ctx.storage',
            { source: 'event', persist: true },
            { restartKeepsLines: true, firstTurnLines: 2 },
          ],
          [
            'the line from the step-ended event, nothing stored',
            { source: 'event' },
            { restartKeepsLines: false, firstTurnLines: 2 },
          ],
        ] as const)(
          'S18 with %s, the lines are unchanged on a second user turn, and a restart keeps them or not as recorded',
          async (label, overlay, expected) => {
            await withOverlayHost(async (probe) => {
              probe.setControl(overlayControl(overlay))
              const tag = label.replace(/\W+/g, '')
              const first = await overlayTurn(probe, `@@S18a${tag}`, 3, 0)
              const second = await overlayTurn(
                probe,
                `@@S18b${tag}`,
                2,
                0,
                first.sessionID,
              )
              await probe.restart()
              probe.setControl(overlayControl(overlay))
              const third = await overlayTurn(
                probe,
                `@@S18c${tag}`,
                1,
                0,
                first.sessionID,
              )
              const lineTexts = (request: ProbeChatRequest | undefined) =>
                linesIn(request ?? {}).map(([, , text]) => text)
              const across = (a: TurnResult, b: TurnResult) =>
                prefixReport([a.requests.at(-1) ?? {}, b.requests[0] ?? {}])[0]
              const hooks = probe.forSession(first.sessionID, 'context')
              const afterRestart = across(second, third)
              note(`S18.${label}`, {
                secondTurn: across(first, second),
                afterRestart,
                linesBefore: lineTexts(second.requests.at(-1)),
                linesAfter: lineTexts(third.requests[0]),
                storageKeysAfterRestart: hooks.at(-1)?.storageKeys,
              })
              expect(lineTexts(first.requests.at(-1))).toHaveLength(
                expected.firstTurnLines,
              )
              // A second user turn only appends: the earlier lines are byte for byte as before.
              expect(across(first, second)?.appendOnly).toBe(true)
              const kept = lineTexts(second.requests.at(-1))
              expect(lineTexts(second.requests[0]).slice(0, 2)).toEqual(
                lineTexts(first.requests.at(-1)).slice(0, 2),
              )
              expect(afterRestart?.appendOnly).toBe(expected.restartKeepsLines)
              if (expected.restartKeepsLines) {
                expect(
                  lineTexts(third.requests[0]).slice(0, kept.length),
                ).toEqual(kept)
              } else {
                expect(lineTexts(third.requests[0])).toEqual([])
              }
            })
          },
          TIMEOUT_MS,
        )

        test(
          'S18 plugin storage is one namespace per plugin, shared by every session and every project location of the host',
          async () => {
            await withOverlayHost(async (probe) => {
              probe.setControl({ storageProbe: { key: 'marker' } })
              const other = path.join(probe.fixture.tempRoot, 'second-project')
              fs.mkdirSync(other, { recursive: true })
              // The plugin list is project config, so the second location needs the same file.
              fs.copyFileSync(
                path.join(probe.fixture.projectDir, 'opencode.json'),
                path.join(other, 'opencode.json'),
              )
              const location = { directory: other }
              await probe.client.provider.list({ location })
              probe.script.on('@@S18d1', [{ text: 'D1' }])
              probe.script.on('@@S18d2', [{ text: 'D2' }])
              probe.script.on('@@S18d3', [{ text: 'D3' }])
              const one = await newSession(probe, OVERLAY_AGENT)
              await runTurn(probe, one, '@@S18d1 go')
              const two = await newSession(probe, OVERLAY_AGENT)
              await runTurn(probe, two, '@@S18d2 go')
              const created = await probe.client.session.create({
                location,
                agent: OVERLAY_AGENT,
                model: MODEL,
              })
              await runTurn(probe, created.id, '@@S18d3 go')
              const read = (id: string) =>
                probe
                  .forSession(id, 'context')
                  .map((entry) => entry.storageRead)
              note('S18.scope', {
                firstSession: read(one),
                secondSession: read(two),
                otherLocation: read(created.id),
                locationOfThird: created.location,
              })
              expect(read(one)[0]).toBeNull()
              expect(read(two)[0]).toMatchObject({ sessionID: one })
              expect(read(created.id)[0]).toMatchObject({ sessionID: one })
              expect(
                probe.entries().filter((entry) => entry.type === 'loaded'),
              ).toHaveLength(2)
            })
          },
          TIMEOUT_MS,
        )
      })

      describe('the overlay and the cache marker on the anthropic wire', () => {
        let host: ProbeHost

        beforeAll(async () => {
          host = await startProbeHost({
            wire: 'anthropic',
            agents: { [OVERLAY_AGENT]: { system: 'PROBE-OVERLAY-SYSTEM' } },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'S19 the final cache_control marker sits on the last message: the inserted line when the overlay is on, the tool result when it is off',
          async () => {
            const control = {
              context: { [OVERLAY_AGENT]: { keepTools: ['probe_echo'] } },
            }
            host.setControl(overlayControl({ source: 'context' }))
            const user = await overlayTurn(host, '@@S19user', 3, 0)
            host.setControl(
              overlayControl({ source: 'context', role: 'system' }),
            )
            const system = await overlayTurn(host, '@@S19system', 3, 0)
            host.setControl(control)
            const off = await overlayTurn(host, '@@S19off', 3, 0)
            const tail = (run: TurnResult) => {
              const messages = asArray(run.requests.at(-1)?.messages).filter(
                isRecord,
              )
              const final = messages.at(-1)
              return {
                index: messages.length - 1,
                role: final?.role,
                blocks: asArray(final?.content)
                  .filter(isRecord)
                  .map((part) => part.type),
                shape: shape(run.requests.at(-1) ?? {}),
              }
            }
            const runs = { user, system, off }
            note(
              'S19',
              Object.fromEntries(
                Object.entries(runs).map(([name, run]) => [
                  name,
                  {
                    markers: run.requests.map(cacheMarkerPositions),
                    tail: tail(run),
                  },
                ]),
              ),
            )
            for (const run of Object.values(runs)) {
              for (const request of run.requests) {
                const markers = cacheMarkerPositions(request).filter((marker) =>
                  marker.startsWith('messages['),
                )
                const messages = asArray(request.messages).filter(isRecord)
                const finalIndex = messages.length - 1
                const finalBlocks = asArray(
                  messages[finalIndex]?.content,
                ).length
                // One message marker, on the last block of the last message.
                expect(markers).toHaveLength(1)
                expect(markers[0]).toStartWith(
                  `messages[${finalIndex}].content[${finalBlocks - 1}]`,
                )
              }
            }
            // The last block is the line (a text block) with the overlay on, and the tool result with it off.
            expect(
              cacheMarkerPositions(user.requests.at(-1) ?? {}).at(-1),
            ).toEndWith(':text')
            expect(
              cacheMarkerPositions(system.requests.at(-1) ?? {}).at(-1),
            ).toEndWith(':text')
            expect(
              cacheMarkerPositions(off.requests.at(-1) ?? {}).at(-1),
            ).toEndWith(':tool_result')
          },
          TIMEOUT_MS,
        )
      })
    },
  )
}
