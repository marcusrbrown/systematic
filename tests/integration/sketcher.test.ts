// Real-host proof that a `sketcher` request is limited: only the selected tools,
// no Systematic bootstrap, and nothing changed for any other agent or for a
// user's own agent of the same name. A scripted model records every request
// the host builds, so the assertions are on what a real v2 host sent. No paid
// calls.
//
// What this does not show: a live model's choices, a Code Mode host with the
// full-Code-Mode flag on (the probe file covers what that flag does), a
// non-zero cost (the scripted provider has no price), or a live provider
// accepting the meter line's `user` message.

import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import { requireOpencodeAvailable } from '../../scripts/lib/opencode-availability.js'
import {
  DIAGNOSTICS_RPC,
  type V2DiagnosticsSnapshot,
} from '../../src/lib/opencode-v2-diagnostics.js'
import {
  MCP_FIXTURE_INSTRUCTIONS,
  MCP_FIXTURE_SERVER,
} from './fixtures/mcp-instructions-server.js'
import {
  chatMessagesWithRole,
  chatMessageText,
  chatToolNames,
  cleanupPackedTarball,
  createIsolatedFixture,
  createOpencodeV2Client,
  destroyIsolatedFixture,
  EXACT_OPENCODE_VERSION,
  extractPackagedPlugin,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  type OpencodeV2Client,
  opencodeAvailabilityReason,
  type ProbeChatRequest,
  type ProgrammableModelServer,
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

// The host's Code Mode agents guide, as its source writes it: the heading of the
// 2.4.3 guide (`agent()` and `llm()`), of the full guide from 2.4.4 (`agent()`,
// `agent.start()` and `llm()`) or of the `llm()`-only one, and the sentence that follows.
const AGENTS_GUIDE_HEADING =
  /## (?:agent\(\)(?:, agent\.start\(\))? and )?llm\(\) in Code Mode/
// The host adds the guide (instruction key `core/codemode-agents`) from 2.4.3;
// a host below that has no such entry, with the flag on or off.
const HOST_HAS_AGENTS_GUIDE =
  Bun.semver.order(EXACT_OPENCODE_VERSION, '2.4.3') >= 0
// The first host version whose guide opens with the newer sentence. Joined from
// parts because this version can also be a pin, and `opencode-pin.test.ts`
// rejects a pinned version written out in a test.
const HOST_REWORDED_AGENTS_GUIDE =
  Bun.semver.order(EXACT_OPENCODE_VERSION, [2, 6, 5].join('.')) >= 0
const AGENTS_GUIDE_SENTENCE = HOST_REWORDED_AGENTS_GUIDE
  ? 'Inside `execute`, these globals accept an optional options object.'
  : 'Scripts you run with `execute` also have'
// The host default `experimental.subagent_depth` is 1 below 2.6.0 and 2 from it: from 2.6.0 a child can
// start a grandchild unless its permissions deny `subagent`.
const HOST_ALLOWS_GRANDCHILD =
  Bun.semver.order(EXACT_OPENCODE_VERSION, '2.6.0') >= 0

const MCP_FIXTURE_PATH = path.resolve(
  import.meta.dir,
  'fixtures/mcp-instructions-server.ts',
)

const HOST = TARGET_OPENCODE_HOST

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping OpenCode sketcher tests in sketcher.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

const MODEL = { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID }
const BOOTSTRAP_MARKER = '<SYSTEMATIC_WORKFLOWS>'
const SKETCHER_PROMPT_MARKER = 'You run inside a minimal framework'
const SKETCHER = 'sketcher'
const ORCHESTRATOR = 'orchestrator'
// A second model of the scripted provider, for the agent overlay of the Code Mode agents group.
const SECOND_MODEL_ID = 'systematic-host-contract-second-model'
const PARENT_MODEL_REF = `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`
const SECOND_MODEL_REF = `${SCRIPTED_PROVIDER_ID}/${SECOND_MODEL_ID}`

type Entry = Record<string, unknown>

function isRecord(value: unknown): value is Entry {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Every `system` message of a request, joined. */
function systemText(body: ProbeChatRequest | undefined): string {
  return (body?.messages ?? [])
    .filter((message) => isRecord(message) && message.role === 'system')
    .map(chatMessageText)
    .join('\n')
}

/** The text of the `tool` messages of a request, in order. */
function toolResults(body: ProbeChatRequest | undefined): string[] {
  return (body?.messages ?? [])
    .filter((message) => isRecord(message) && message.role === 'tool')
    .map(chatMessageText)
}

/** One offered tool's JSON schema properties, by tool name. */
function toolProperties(
  body: ProbeChatRequest | undefined,
  name: string,
): string[] {
  for (const tool of body?.tools ?? []) {
    if (!isRecord(tool) || !isRecord(tool.function)) continue
    if (tool.function.name !== name) continue
    const parameters = tool.function.parameters
    if (!isRecord(parameters) || !isRecord(parameters.properties)) return []
    return Object.keys(parameters.properties)
  }
  return []
}

// ── The scripted model ───────────────────────────────────────────────────────

const DIRECTIVE = /@@([A-Za-z0-9-]+)/g

/** The directive of the latest user message that carries one. */
function directiveOf(body: ProbeChatRequest): string | undefined {
  let found: string | undefined
  for (const text of chatMessagesWithRole(body, 'user')) {
    for (const match of text.matchAll(DIRECTIVE)) found = match[1]
  }
  return found
}

type Step = ProgrammableTurn | ((body: ProbeChatRequest) => ProgrammableTurn)

interface Script {
  respond(body: ProbeChatRequest): ProgrammableTurn
  /** Sets the steps a directive answers with, one per request; a request past them answers `DONE`. */
  on(directive: string, steps: Step[]): void
}

function createScript(): Script {
  const steps = new Map<string, Step[]>()
  const rounds = new Map<string, number>()
  return {
    on(directive, list) {
      steps.set(directive, list)
      rounds.delete(directive)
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

// ── The host ─────────────────────────────────────────────────────────────────

interface SketcherHost {
  /** Replaced by `restart`. */
  client: OpencodeV2Client
  fixture: IsolatedFixture
  model: ProgrammableModelServer
  script: Script
  /** The requests whose latest directive is `directive`, in order. */
  requestsFor(directive: string): ProbeChatRequest[]
  newSession(
    agent: string,
    permissions?: {
      action: string
      resource: string
      effect: 'allow' | 'deny' | 'ask'
    }[],
  ): Promise<string>
  /** Prompts and waits for the session to settle. */
  runTurn(sessionID: string, text: string): Promise<void>
  agentIds(): Promise<string[]>
  /** The running host process's stdout and stderr so far. */
  output(): string
  /** Stops the host process and starts a new one on the same data directories. Sessions carry over. */
  restart(): Promise<void>
  stop(): Promise<void>
}

interface HostOptions {
  /** Written to the user-level `systematic.json`. */
  systematic: Record<string, unknown>
  /** Merged over the host config. */
  config?: Record<string, unknown>
  /** Set on the scripted model: a price (USD per million tokens) and a context window. */
  model?: {
    cost?: { input: number; output: number }
    limit?: { context: number }
  }
  /** Ids of more models of the scripted provider, with the same settings as `model`. */
  extraModels?: string[]
  /** Writes plugins under `rootDir` and returns their specs, listed before Systematic, so their hooks run first. */
  pluginsBefore?: (rootDir: string) => string[]
}

/** The host config with the scripted model's price and window set, and any extra models added. */
function withModelSettings(
  config: string,
  settings: HostOptions['model'],
  extraModels: string[] = [],
): string {
  if (settings === undefined && extraModels.length === 0) return config
  const parsed: unknown = JSON.parse(config)
  if (!isRecord(parsed) || !isRecord(parsed.providers)) return config
  const provider = parsed.providers[SCRIPTED_PROVIDER_ID]
  if (!isRecord(provider) || !isRecord(provider.models)) return config
  const model = provider.models[SCRIPTED_MODEL_ID]
  if (!isRecord(model)) return config
  Object.assign(model, settings)
  for (const id of extraModels) {
    provider.models[id] = { name: id, ...settings }
  }
  return JSON.stringify(parsed)
}

async function startSketcherHost(options: HostOptions): Promise<SketcherHost> {
  packTarballOnce()
  const fixture = createIsolatedFixture()
  const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
  const plugins = [
    ...(options.pluginsBefore?.(fixture.tempRoot) ?? []),
    pluginSpec,
  ]
  fs.writeFileSync(
    path.join(fixture.configDir, 'systematic.json'),
    JSON.stringify(options.systematic),
  )
  const script = createScript()
  const model = startProgrammableModelServer((body) => script.respond(body))
  const location = { directory: fixture.projectDir }
  const launch = async () => {
    const started = await startOpencodeServer(
      fixture,
      withModelSettings(
        withScriptedProvider(
          JSON.stringify({ plugins, ...options.config }),
          model.url,
          'v2',
        ),
        options.model,
        options.extraModels,
      ),
      undefined,
      'v2',
    )
    const connected = await createOpencodeV2Client(started)
    // Activation: the agent and tool lists are complete only once this answers.
    await connected.provider.list({ location })
    return { started, connected }
  }
  let { started: server, connected: client } = await launch()
  const host: SketcherHost = {
    client,
    fixture,
    model,
    script,
    requestsFor: (directive) =>
      model.requests.filter((request) => directiveOf(request) === directive),
    async newSession(agent, permissions) {
      const created = await client.session.create({
        location,
        agent,
        model: MODEL,
        ...(permissions === undefined ? {} : { permissions }),
      })
      return created.id
    },
    async runTurn(sessionID, text) {
      await client.session.prompt({ sessionID, text })
      await client.session.wait({ sessionID })
      await Bun.sleep(300)
    },
    async agentIds() {
      const listed = await host.client.agent.list({ location })
      return listed.data.map((agent) => String(agent.id))
    },
    output: () => server.output(),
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

async function pendingAsks(host: SketcherHost, sessionID: string) {
  const listed = await host.client.permission.list({ sessionID })
  return listed.map((item) => {
    const record = item as unknown as Entry
    return {
      id: String(record.id),
      action: String(record.action),
    }
  })
}

/** The first request of a one-step turn by `agent`. */
async function firstRequest(
  host: SketcherHost,
  agent: string,
  directive: string,
): Promise<ProbeChatRequest | undefined> {
  host.script.on(directive, [{ text: `${directive}-DONE` }])
  const id = await host.newSession(agent)
  await host.runTurn(id, `@@${directive} hello`)
  return host.requestsFor(directive)[0]
}

/** A text turn by `agent`, then the host's manual compaction; returns the requests of the directive: the step, then the summary request. */
async function compactedRequests(
  host: SketcherHost,
  agent: string,
  tag: string,
) {
  host.script.on(tag, [
    { text: `${tag}-DONE` },
    { text: '## Objective\n- scripted summary\n\n## Next Move\n1. (none)' },
  ])
  const id = await host.newSession(agent)
  await host.runTurn(id, `@@${tag} first`)
  await host.client.session.compact({ sessionID: id })
  await host.client.session.wait({ sessionID: id })
  await Bun.sleep(500)
  return host.requestsFor(tag)
}

/** The Systematic tools no call inside `execute` reaches; the search has its own catalog path. */
const NAMES_INSIDE_EXECUTE = [
  'systematic_skill',
  'systematic_search',
  'systematic_task_message',
  'systematic_task_status',
  'systematic_task_cancel',
] as const

const SEARCH_CATALOG_PATH = 'tools.systematic.code.search'

/** Lists what a call inside `execute` can reach, calls the search at its catalog path, then tries each Systematic tool by name. */
const REACH_CODE = `const paths = []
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
for (const name of ${JSON.stringify(NAMES_INSIDE_EXECUTE)}) {
  try {
    await tools[name]({})
    attempts[name] = 'returned'
  } catch (error) {
    attempts[name] = String(error && error.message ? error.message : error).slice(0, 200)
  }
}
return { paths, found, attempts }`

// ── Another plugin's system text ─────────────────────────────────────────────

const APPENDED_MARKER = 'FIXTURE-PLUGIN-APPENDED-BLOCK'

/** A plugin whose `context` hook rewrites the text of the first system part, `first.text`, with `rewrite`. */
function createSystemPlugin(
  rootDir: string,
  name: string,
  rewrite: string,
): string {
  const dir = path.join(rootDir, name)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name, type: 'module', exports: { '.': './index.js' } }),
  )
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    `export default {
  id: ${JSON.stringify(name)},
  async setup(ctx) {
    await ctx.session.hook('context', (event) => {
      const first = event.system[0]
      if (first) first.text = ${rewrite}
    })
  },
}
`,
  )
  return dir
}

/** Adds a block to the end of the first system part, as a prompt-injecting plugin does. */
function createAppendingPlugin(rootDir: string): string {
  return createSystemPlugin(
    rootDir,
    'append-system-plugin',
    `first.text + ${JSON.stringify(`\n\n## ${APPENDED_MARKER}`)}`,
  )
}

const REPLACEMENT_MARKER = 'FIXTURE-PLUGIN-REPLACEMENT'

/** Another plugin's two ways of changing the bundled prompt itself, by the expression that gives the first part's new text. */
const PROMPT_REWRITES = [
  [
    'replaces a sentence inside the prompt',
    'SK61',
    `first.text.replace(${JSON.stringify(SKETCHER_PROMPT_MARKER)}, ${JSON.stringify(REPLACEMENT_MARKER)})`,
  ],
  [
    'replaces the whole first system part',
    'SK62',
    JSON.stringify(REPLACEMENT_MARKER),
  ],
] as const

/** The server output lines that report a `sketcher` request whose limits were not applied. */
function notAppliedLines(host: SketcherHost): string[] {
  return host
    .output()
    .split('\n')
    .filter((line) =>
      line.includes('sketcher: another plugin changed its system prompt'),
    )
}

/** The same problem in the list a v2 TUI pulls over the plugin RPC. */
async function notAppliedNotices(host: SketcherHost) {
  const rpc = host.client.rpc(DIAGNOSTICS_RPC)
  const pulled = (await rpc.diagnostics(null, {
    location: { directory: host.fixture.projectDir },
  })) as V2DiagnosticsSnapshot
  return pulled.notices.filter((notice) =>
    notice.key.includes('sketcher-limits-not-applied'),
  )
}

// ── The meter lines ──────────────────────────────────────────────────────────

const METER_LINE =
  /^\[harness\] turn (\d+) \| context [\d,]+( \/ [\d,]+)? tokens \| total in [\d,]+ \(cached [\d,]+\) out [\d,]+( \| \$\d+\.\d\d)?( \| \d+\.\d min elapsed)?$/

interface MeterLine {
  /** Index in the request's message list. */
  index: number
  text: string
  turn: number
}

function messagesOf(body: ProbeChatRequest | undefined): Entry[] {
  return (body?.messages ?? []).filter(isRecord)
}

/** The meter lines of a request, in order. A line is a `user` message whose text starts `[harness]`; the host can append its own `<system-update>` to that message, so only the first line is the meter's. */
function meterLines(body: ProbeChatRequest | undefined): MeterLine[] {
  return messagesOf(body).flatMap((message, index) => {
    const text = chatMessageText(message).split('\n')[0] ?? ''
    if (message.role !== 'user' || !text.startsWith('[harness]')) return []
    return [{ index, text, turn: Number(METER_LINE.exec(text)?.[1] ?? 0) }]
  })
}

/** The list of messages as strings, to compare byte for byte. */
function serialized(body: ProbeChatRequest | undefined): string[] {
  return messagesOf(body).map((message) => JSON.stringify(message))
}

/** The earlier request's whole message list is the start of the later one. */
function extendsPrevious(
  previous: ProbeChatRequest | undefined,
  next: ProbeChatRequest | undefined,
): boolean {
  const before = serialized(previous)
  const after = serialized(next)
  return before.every((message, index) => after[index] === message)
}

/** How many messages from the start two requests share byte for byte. */
function sharedPrefix(
  a: ProbeChatRequest | undefined,
  b: ProbeChatRequest | undefined,
): number {
  const left = serialized(a)
  const right = serialized(b)
  let shared = 0
  while (shared < left.length && left[shared] === right[shared]) shared += 1
  return shared
}

/** The text of each meter line of a request, in order. */

function lineTexts(body: ProbeChatRequest | undefined): string[] {
  return meterLines(body).map((line) => line.text)
}

/** The role of each message of a request, in order. */
function roles(body: ProbeChatRequest | undefined): string[] {
  return messagesOf(body).map((message) => String(message.role))
}

/** Every assistant tool call is answered by `tool` messages that start right after it. */
function callsAnswered(body: ProbeChatRequest | undefined): boolean {
  const messages = messagesOf(body)
  return messages.every((message, index) => {
    if (message.role !== 'assistant') return true
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : []
    if (calls.length === 0) return true
    let next = index + 1
    const answered: unknown[] = []
    while (messages[next]?.role === 'tool') {
      answered.push(messages[next]?.tool_call_id)
      next += 1
    }
    return calls.every((call) => isRecord(call) && answered.includes(call.id))
  })
}

function shellCall(id: string): ProgrammableTurn {
  return toolCallTurn(id, 'shell', {
    command: `echo ${id}`,
    description: 'meter probe',
  })
}

/** A text-only turn of `agent`, twice, on one session; returns the requests of each. */
async function twoTextTurns(host: SketcherHost, agent: string, tag: string) {
  host.script.on(`${tag}a`, [{ text: `${tag}a-DONE` }])
  host.script.on(`${tag}b`, [{ text: `${tag}b-DONE` }])
  const id = await host.newSession(agent)
  await host.runTurn(id, `@@${tag}a first`)
  await host.runTurn(id, `@@${tag}b second`)
  return {
    first: host.requestsFor(`${tag}a`),
    second: host.requestsFor(`${tag}b`),
  }
}

/** The server output lines that report a `sketcher.extra_tools` id. */
function extraToolReports(host: SketcherHost): string[] {
  return host
    .output()
    .split('\n')
    .filter((line) => line.includes('sketcher.extra_tools names'))
}

/** The server output lines that report an MCP server `sketcher` cannot reach. */
function unreachableReports(host: SketcherHost): string[] {
  return host
    .output()
    .split('\n')
    .filter((line) => line.includes('out of Code Mode'))
}

/** The fixture server's one tool, as the host ids it. */
const MCP_FIXTURE_TOOL = `${MCP_FIXTURE_SERVER}_probe`

/** The fixture server, configured to stay out of Code Mode. */
const DIRECT_MCP_CONFIG = {
  mcp: {
    [MCP_FIXTURE_SERVER]: {
      type: 'local',
      command: [process.execPath, MCP_FIXTURE_PATH],
      codemode: false,
    },
  },
}

/** The orchestrator's first request once the host offers it the fixture server's tool: the server has connected. */
async function requestWithMcpTool(host: SketcherHost, tag: string) {
  let request: ProbeChatRequest | undefined
  for (let attempt = 0; attempt < 20; attempt += 1) {
    request = await firstRequest(host, ORCHESTRATOR, `${tag}${attempt}`)
    if (chatToolNames(request ?? {}).includes(MCP_FIXTURE_TOOL)) break
    await Bun.sleep(500)
  }
  return request
}

/** The forms waiting on a session once one appears, or none once the turn has gone on without one. */
async function pendingForms(
  host: SketcherHost,
  sessionID: string,
  directive: string,
) {
  const limit = Date.now() + 15_000
  for (;;) {
    const forms = await host.client.session.form.list({ sessionID })
    if (
      forms.length > 0 ||
      host.requestsFor(directive).length > 1 ||
      Date.now() >= limit
    ) {
      return forms
    }
    await Bun.sleep(100)
  }
}

if (HOST === 'v2') {
  describe.skipIf(!isOpencodeAvailable('v2'))(
    'OpenCode v2 sketcher request limits',
    () => {
      afterAll(() => {
        cleanupPackedTarball()
      })

      describe('sketcher on with the shell setting', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            // A user rule that asks for shell commands: the limits must not change it.
            config: {
              permissions: [{ action: 'shell', resource: '*', effect: 'ask' }],
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'the first request has the sketcher prompt, the host environment block, exactly one tool and no bootstrap text',
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK1')
            const system = systemText(request)
            const directories = [
              host.fixture.projectDir,
              fs.realpathSync(host.fixture.projectDir),
            ]
            expect(chatToolNames(request ?? {})).toEqual(['shell'])
            expect(system).toContain(SKETCHER_PROMPT_MARKER)
            expect(system).toContain('Tool: shell.')
            expect(directories.some((dir) => system.includes(dir))).toBe(true)
            expect(system).not.toContain(BOOTSTRAP_MARKER)
          },
          TIMEOUT_MS,
        )

        test(
          'the shell tool in a sketcher request still has its timeout and background fields',
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK2')
            const properties = toolProperties(request, 'shell')
            expect(properties).toContain('timeout')
            expect(properties).toContain('background')
            expect(properties).toContain('command')
          },
          TIMEOUT_MS,
        )

        test(
          'the request has no host skills block and no instruction to use a skill tool',
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK3')
            const system = systemText(request)
            expect(system).not.toContain('<available_skills>')
            expect(system).not.toContain('Use the skill tool')
            expect(chatToolNames(request ?? {})).not.toContain('skill')
          },
          TIMEOUT_MS,
        )

        test(
          'a session created with a skill allow rule still has no host skills block, and keeps the composed skills list',
          async () => {
            host.script.on('SK3b', [{ text: 'SK3b-DONE' }])
            const id = await host.newSession(SKETCHER, [
              { action: 'skill', resource: '*', effect: 'allow' },
            ])
            await host.runTurn(id, '@@SK3b hello')
            const request = host.requestsFor('SK3b')[0]
            const system = systemText(request)
            expect(system).toContain('<skills>')
            expect(system).not.toContain('<available_skills>')
            expect(system).not.toContain('Use the skill tool')
            expect(chatToolNames(request ?? {})).not.toContain('skill')
          },
          TIMEOUT_MS,
        )

        test(
          'a session started in the orchestrator and switched to sketcher has no bootstrap text in the sketcher request, and has it again after switching back',
          async () => {
            for (const name of ['SK4a', 'SK4b', 'SK4c']) {
              host.script.on(name, [{ text: `${name}-DONE` }])
            }
            const id = await host.newSession(ORCHESTRATOR)
            await host.runTurn(id, '@@SK4a first, orchestrator')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: SKETCHER,
            })
            await host.runTurn(id, '@@SK4b second, sketcher')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: ORCHESTRATOR,
            })
            await host.runTurn(id, '@@SK4c third, orchestrator again')
            const [first] = host.requestsFor('SK4a')
            const [second] = host.requestsFor('SK4b')
            const [third] = host.requestsFor('SK4c')
            expect(systemText(first)).toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(first ?? {}).length).toBeGreaterThan(1)
            expect(systemText(second)).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(second)).toContain(SKETCHER_PROMPT_MARKER)
            expect(chatToolNames(second ?? {})).toEqual(['shell'])
            expect(systemText(third)).toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(third ?? {}).length).toBeGreaterThan(1)
          },
          TIMEOUT_MS,
        )

        test(
          'a session switched sketcher, orchestrator, sketcher has no host skills text and no bootstrap text anywhere in the last request, and its meter line is a whole message',
          async () => {
            for (const name of ['SK6a', 'SK6b', 'SK6c']) {
              host.script.on(name, [{ text: `${name}-DONE` }])
            }
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@SK6a first')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: ORCHESTRATOR,
            })
            await host.runTurn(id, '@@SK6b second, orchestrator')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: SKETCHER,
            })
            await host.runTurn(id, '@@SK6c third, sketcher again')
            const [orchestrated] = host.requestsFor('SK6b')
            const [back] = host.requestsFor('SK6c')
            // The host did send the skills update to the orchestrator.
            expect(
              messagesOf(orchestrated).map(chatMessageText).join('\n'),
            ).toContain('available_skills')
            const whole = [
              systemText(back),
              ...messagesOf(back).map((message) => chatMessageText(message)),
            ].join('\n')
            expect(whole).toContain('<skills>')
            // The host escapes `<` inside a `<system-update>` block, so match the bare words.
            expect(whole).not.toContain('available_skills')
            expect(whole).not.toContain('skill_content')
            expect(whole).not.toContain('Use the skill tool')
            expect(whole).not.toContain('Skills provide specialized')
            expect(whole).not.toContain('Skill guidance is no longer available')
            expect(whole).not.toContain('<system-update>')
            expect(whole).not.toContain(BOOTSTRAP_MARKER)
            const lines = meterLines(back)
            expect(lines).toHaveLength(1)
            for (const line of lines) {
              expect(line.text).toMatch(METER_LINE)
              expect(chatMessageText(messagesOf(back)[line.index])).toBe(
                line.text,
              )
            }
          },
          TIMEOUT_MS,
        )

        test(
          'a user rule that asks for shell commands still asks under sketcher',
          async () => {
            host.script.on('SK5', [
              toolCallTurn('sh1', 'shell', {
                command: 'touch sk5-ran.txt',
                description: 'probe',
              }),
              { text: 'SK5-DONE' },
            ])
            const id = await host.newSession(SKETCHER)
            await host.client.session.prompt({
              sessionID: id,
              text: '@@SK5 go',
            })
            let asks: Awaited<ReturnType<typeof pendingAsks>> = []
            const limit = Date.now() + 15_000
            while (Date.now() < limit) {
              asks = await pendingAsks(host, id)
              if (asks.length > 0 || host.requestsFor('SK5').length > 1) break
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
            expect(asks.map((ask) => ask.action)).toEqual(['shell'])
            expect(
              fs.existsSync(path.join(host.fixture.projectDir, 'sk5-ran.txt')),
            ).toBe(false)
          },
          TIMEOUT_MS,
        )

        test(
          'a subagent dispatch naming sketcher does not run it',
          async () => {
            const marker = 'SKETCHER-CHILD-MARK'
            host.script.on('SK6', [
              toolCallTurn('dispatch1', 'subagent', {
                agent: SKETCHER,
                description: 'Run sketcher as a child',
                prompt: `${marker} report a marker.`,
              }),
              { text: 'SK6-DONE' },
            ])
            const id = await host.newSession('build')
            await host.runTurn(id, '@@SK6 dispatch sketcher')
            const requests = host.requestsFor('SK6')
            const ran = host.model.requests.filter((request) =>
              chatMessagesWithRole(request, 'user').some(
                (text) => text.includes(marker) && !text.includes('@@SK6'),
              ),
            )
            expect(requests.length).toBeGreaterThanOrEqual(2)
            expect(ran).toHaveLength(0)
            const [result] = toolResults(requests[1])
            expect(result).toBeDefined()
            expect(result ?? '').not.toContain('DONE')
          },
          TIMEOUT_MS,
        )

        test(
          'the summary request of an orchestrator session is not touched: bootstrap, every tool, no meter line',
          async () => {
            const requests = await compactedRequests(host, ORCHESTRATOR, 'SK20')
            expect(requests).toHaveLength(2)
            const summary = requests[1]
            expect(systemText(summary)).toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(summary ?? {}).length).toBeGreaterThan(10)
            expect(JSON.stringify(summary?.tools)).toBe(
              JSON.stringify(requests[0]?.tools),
            )
            expect(JSON.stringify(summary)).not.toContain('[harness]')
            expect(chatMessageText(messagesOf(summary).at(-1))).toStartWith(
              'You MUST summarize the conversation above',
            )
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on with the shell setting and a host MCP server that has instructions', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            config: {
              mcp: {
                [MCP_FIXTURE_SERVER]: {
                  type: 'local',
                  command: [process.execPath, MCP_FIXTURE_PATH],
                },
              },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        /** The whole text a request sends: system messages and every other message. */
        const wholeText = (request: ProbeChatRequest | undefined) =>
          [
            systemText(request),
            ...messagesOf(request).map((message) => chatMessageText(message)),
          ].join('\n')

        /** The orchestrator's first request once the host has connected the MCP server. */
        async function orchestratorWithMcp(tag: string) {
          let request: ProbeChatRequest | undefined
          for (let attempt = 0; attempt < 20; attempt += 1) {
            request = await firstRequest(host, ORCHESTRATOR, `${tag}${attempt}`)
            if (systemText(request).includes(MCP_FIXTURE_INSTRUCTIONS)) break
            await Bun.sleep(500)
          }
          return request
        }

        test(
          'the orchestrator request has the MCP instructions block and the sketcher request has no MCP text',
          async () => {
            const orchestrator = await orchestratorWithMcp('SK30o')
            expect(systemText(orchestrator)).toContain('<mcp_instructions>')
            expect(systemText(orchestrator)).toContain(MCP_FIXTURE_INSTRUCTIONS)

            const sketcher = await firstRequest(host, SKETCHER, 'SK30s')
            expect(chatToolNames(sketcher ?? {})).toEqual(['shell'])
            const whole = wholeText(sketcher)
            expect(whole).toContain(SKETCHER_PROMPT_MARKER)
            expect(whole).not.toContain('mcp_instructions')
            expect(whole).not.toContain(MCP_FIXTURE_INSTRUCTIONS)
            expect(whole).not.toContain(MCP_FIXTURE_SERVER)
          },
          TIMEOUT_MS,
        )

        test(
          'a session switched orchestrator, sketcher, orchestrator has no MCP text in the sketcher request and has it again in the last one',
          async () => {
            await orchestratorWithMcp('SK31w')
            for (const name of ['SK31a', 'SK31b', 'SK31c']) {
              host.script.on(name, [{ text: `${name}-DONE` }])
            }
            const id = await host.newSession(ORCHESTRATOR)
            await host.runTurn(id, '@@SK31a first, orchestrator')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: SKETCHER,
            })
            await host.runTurn(id, '@@SK31b second, sketcher')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: ORCHESTRATOR,
            })
            await host.runTurn(id, '@@SK31c third, orchestrator again')
            const [first] = host.requestsFor('SK31a')
            const [second] = host.requestsFor('SK31b')
            const [third] = host.requestsFor('SK31c')
            expect(wholeText(first)).toContain(MCP_FIXTURE_INSTRUCTIONS)
            expect(chatToolNames(second ?? {})).toEqual(['shell'])
            const whole = wholeText(second)
            expect(whole).toContain(SKETCHER_PROMPT_MARKER)
            expect(whole).not.toContain('mcp_instructions')
            expect(whole).not.toContain(MCP_FIXTURE_INSTRUCTIONS)
            expect(wholeText(third)).toContain(MCP_FIXTURE_INSTRUCTIONS)
          },
          TIMEOUT_MS,
        )
      })

      for (const tools of ['shell', 'both'] as const) {
        describe(`sketcher on with the ${tools} setting and the host's Code Mode agents flag on`, () => {
          let host: SketcherHost

          beforeAll(async () => {
            host = await startSketcherHost({
              systematic: { sketcher: { enabled: true, tools } },
              config: { experimental: { codemode_agents: true } },
            })
          }, 300_000)

          afterAll(async () => {
            await host.stop()
          }, TIMEOUT_MS)

          /** The host's own text, from its Code Mode agents guide: a heading with the `execute` scripts it describes. */
          const hasGuide = (text: string) => AGENTS_GUIDE_HEADING.test(text)

          test(
            tools === 'shell'
              ? "the orchestrator request has the host's Code Mode agents guide and the sketcher request has none"
              : "the orchestrator and the sketcher requests both have the host's Code Mode agents guide",
            async () => {
              const orchestrator = await firstRequest(
                host,
                ORCHESTRATOR,
                'SK32o',
              )
              // A host below 2.4.3 sends no guide to any agent, so there is
              // nothing for the setting to keep or cut.
              expect(hasGuide(systemText(orchestrator))).toBe(
                HOST_HAS_AGENTS_GUIDE,
              )
              if (HOST_HAS_AGENTS_GUIDE) {
                expect(systemText(orchestrator)).toContain(
                  AGENTS_GUIDE_SENTENCE,
                )
              } else {
                expect(systemText(orchestrator)).not.toContain(
                  AGENTS_GUIDE_SENTENCE,
                )
              }

              const sketcher = await firstRequest(host, SKETCHER, 'SK32s')
              const whole = [
                systemText(sketcher),
                ...messagesOf(sketcher).map((message) =>
                  chatMessageText(message),
                ),
              ].join('\n')
              expect(whole).toContain(SKETCHER_PROMPT_MARKER)
              if (tools === 'shell') {
                expect(chatToolNames(sketcher ?? {})).toEqual(['shell'])
                expect(hasGuide(whole)).toBe(false)
                expect(whole).not.toContain(AGENTS_GUIDE_SENTENCE)
                expect(whole).not.toContain('agent.start()')
              } else {
                expect(chatToolNames(sketcher ?? {}).sort()).toEqual([
                  'execute',
                  'shell',
                ])
                expect(hasGuide(systemText(sketcher))).toBe(
                  HOST_HAS_AGENTS_GUIDE,
                )
                if (HOST_HAS_AGENTS_GUIDE) {
                  expect(systemText(sketcher)).toContain(AGENTS_GUIDE_SENTENCE)
                } else {
                  expect(systemText(sketcher)).not.toContain(
                    AGENTS_GUIDE_SENTENCE,
                  )
                }
              }
            },
            TIMEOUT_MS,
          )
        })
      }

      describe('sketcher on with the both setting', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'both' } },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'the request offers the shell and execute and nothing else',
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK7')
            expect([...chatToolNames(request ?? {})].sort()).toEqual([
              'execute',
              'shell',
            ])
            expect(systemText(request)).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(request)).toContain('Tools: shell and execute.')
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on with the execute setting', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'execute' } },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'the request offers execute alone and keeps the Code Mode catalog',
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK8')
            expect(chatToolNames(request ?? {})).toEqual(['execute'])
            expect(systemText(request)).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(request)).toContain('# Code Mode')
          },
          TIMEOUT_MS,
        )

        test(
          'a call inside execute reaches the Systematic search at its catalog path, and not its skill or child-control tools',
          async () => {
            fs.mkdirSync(path.join(host.fixture.projectDir, 'docs/solutions'), {
              recursive: true,
            })
            fs.writeFileSync(
              path.join(
                host.fixture.projectDir,
                'docs/solutions/zebra-flake.md',
              ),
              '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
            )
            host.script.on('SK9', [
              toolCallTurn('x1', 'execute', { code: REACH_CODE }),
              { text: 'SK9-DONE' },
            ])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@SK9 go')
            const [result] = toolResults(host.requestsFor('SK9')[1])
            expect(result).toBeDefined()
            for (const name of NAMES_INSIDE_EXECUTE) {
              expect(
                result ?? '',
                `${name} is unknown inside execute`,
              ).toContain(`Unknown tool '${name}'`)
            }
            const reached = JSON.parse(result ?? '{}') as {
              paths?: string[]
              found?: unknown
            }
            expect(reached.paths?.length ?? 0).toBeGreaterThan(0)
            expect(
              reached.paths?.filter((entry) => entry.includes('systematic')),
            ).toEqual([SEARCH_CATALOG_PATH])
            const found =
              typeof reached.found === 'string'
                ? reached.found
                : JSON.stringify(reached.found)
            expect(found).toContain('docs/solutions/zebra-flake.md')
            expect(found).toContain('Zebra crossing flake')
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on with the both setting and an MCP server that stays out of Code Mode', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'both' } },
            config: DIRECT_MCP_CONFIG,
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'two requests of one session offer the shell and execute only, and the server is reported once',
          async () => {
            const orchestrator = await requestWithMcpTool(host, 'UM0o')
            expect(chatToolNames(orchestrator ?? {})).toContain(
              MCP_FIXTURE_TOOL,
            )
            expect(unreachableReports(host)).toEqual([])

            const { first, second } = await twoTextTurns(host, SKETCHER, 'UM1')
            for (const request of [first[0], second[0]]) {
              expect([...chatToolNames(request ?? {})].sort()).toEqual([
                'execute',
                'shell',
              ])
            }
            const reports = unreachableReports(host)
            expect(reports).toHaveLength(1)
            expect(reports[0]).toContain(
              `sketcher removed tools of an MCP server that stays out of Code Mode: "${MCP_FIXTURE_SERVER}" (all of its offered tools); to reach them, let the server into Code Mode in the host config, or list their tool ids in sketcher.extra_tools`,
            )
          },
          TIMEOUT_MS,
        )
      })

      describe("sketcher on with the both setting and the out-of-Code-Mode server's tool named in extra_tools", () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: {
              sketcher: {
                enabled: true,
                tools: 'both',
                extra_tools: [MCP_FIXTURE_TOOL],
              },
            },
            config: DIRECT_MCP_CONFIG,
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          "the request offers the tool, a call returns the server's answer and nothing is reported",
          async () => {
            await requestWithMcpTool(host, 'UM2o')
            host.script.on('UM2', [
              toolCallTurn('m1', MCP_FIXTURE_TOOL, {}),
              { text: 'UM2-DONE' },
            ])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@UM2 probe the server')
            const [before, after] = host.requestsFor('UM2')
            expect([...chatToolNames(before ?? {})].sort()).toEqual([
              'execute',
              'shell',
              MCP_FIXTURE_TOOL,
            ])
            expect(toolResults(after)).toEqual(['ok'])
            expect(unreachableReports(host)).toEqual([])
            expect(extraToolReports(host)).toEqual([])
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on with the shell setting and question named in extra_tools', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: {
              sketcher: {
                enabled: true,
                tools: 'shell',
                extra_tools: ['question'],
              },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        const offered = (request: ProbeChatRequest | undefined) =>
          [...chatToolNames(request ?? {})].sort()

        test(
          'the sketcher request offers the shell and question only, and the orchestrator request is not limited',
          async () => {
            const sketcher = await firstRequest(host, SKETCHER, 'EX1')
            expect(offered(sketcher)).toEqual(['question', 'shell'])
            expect(systemText(sketcher)).not.toContain(BOOTSTRAP_MARKER)

            const orchestrator = await firstRequest(host, ORCHESTRATOR, 'EX1o')
            expect(offered(orchestrator).length).toBeGreaterThan(10)
            expect(offered(orchestrator)).toContain('question')
            expect(offered(orchestrator)).toContain('read')
            expect(systemText(orchestrator)).toContain(BOOTSTRAP_MARKER)
            expect(extraToolReports(host)).toEqual([])
          },
          TIMEOUT_MS,
        )

        test(
          'the host accepts a question call from sketcher: it raises a form, and the answer comes back as the result',
          async () => {
            host.script.on('EX2', [
              toolCallTurn('q1', 'question', {
                questions: [
                  {
                    question: 'Which colour?',
                    header: 'Colour',
                    options: [
                      { label: 'Vermilion', description: 'A red' },
                      { label: 'Cerulean', description: 'A blue' },
                    ],
                  },
                ],
              }),
              { text: 'EX2-DONE' },
            ])
            const id = await host.newSession(SKETCHER)
            await host.client.session.prompt({
              sessionID: id,
              text: '@@EX2 ask me',
            })
            const forms = await pendingForms(host, id, 'EX2')
            const [form] = forms
            const [field] = form?.fields ?? []
            if (form !== undefined && field !== undefined) {
              const chosen =
                field.type === 'multiselect' ? ['Cerulean'] : 'Cerulean'
              await host.client.session.form.reply({
                sessionID: id,
                formID: form.id,
                answer: { [field.key]: chosen },
              })
            }
            await host.client.session.wait({ sessionID: id })
            expect(forms).toHaveLength(1)
            const [, after] = host.requestsFor('EX2')
            expect(offered(after)).toEqual(['question', 'shell'])
            const [result] = toolResults(after)
            expect(result).toContain('Which colour?')
            expect(result).toContain('Cerulean')
          },
          TIMEOUT_MS,
        )

        test(
          'the summary request offers the same tools as the turn before it',
          async () => {
            const [step, summary] = await compactedRequests(
              host,
              SKETCHER,
              'EX3',
            )
            expect(offered(step)).toEqual(['question', 'shell'])
            expect(offered(summary)).toEqual(['question', 'shell'])
            expect(JSON.stringify(summary?.tools)).toBe(
              JSON.stringify(step?.tools),
            )
          },
          TIMEOUT_MS,
        )

        test(
          'a session switched to the orchestrator and back keeps the same selection and reports nothing',
          async () => {
            for (const name of ['EX4a', 'EX4b', 'EX4c']) {
              host.script.on(name, [{ text: `${name}-DONE` }])
            }
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@EX4a first')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: ORCHESTRATOR,
            })
            await host.runTurn(id, '@@EX4b second, orchestrator')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: SKETCHER,
            })
            await host.runTurn(id, '@@EX4c third, sketcher again')
            const [first] = host.requestsFor('EX4a')
            const [orchestrated] = host.requestsFor('EX4b')
            const [back] = host.requestsFor('EX4c')
            expect(offered(first)).toEqual(['question', 'shell'])
            expect(offered(orchestrated).length).toBeGreaterThan(10)
            expect(offered(back)).toEqual(['question', 'shell'])
            expect(extraToolReports(host)).toEqual([])
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on with the shell setting and an unknown id in extra_tools', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: {
              sketcher: {
                enabled: true,
                tools: 'shell',
                extra_tools: ['no_such_tool'],
              },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'two requests of one session offer the shell alone, both turns finish and the id is reported once',
          async () => {
            const before = extraToolReports(host).length
            const { first, second } = await twoTextTurns(host, SKETCHER, 'NT1')
            expect(chatToolNames(first[0] ?? {})).toEqual(['shell'])
            expect(chatToolNames(second[0] ?? {})).toEqual(['shell'])
            // The second request carries the first turn's answer: that turn finished.
            expect(
              messagesOf(second[0]).map(chatMessageText).join('\n'),
            ).toContain('NT1a-DONE')
            const added = extraToolReports(host).slice(before)
            expect(added).toHaveLength(1)
            expect(added[0]).toContain(
              'sketcher.extra_tools names "no_such_tool", not offered as a direct tool on this request; nothing is substituted',
            )
            expect(added[0]).not.toContain('execute')
          },
          TIMEOUT_MS,
        )

        test(
          'switching to the orchestrator and back, and compacting, add no report for the session',
          async () => {
            const before = extraToolReports(host).length
            for (const name of ['NT2a', 'NT2b']) {
              host.script.on(name, [{ text: `${name}-DONE` }])
            }
            host.script.on('NT2c', [
              { text: 'NT2c-DONE' },
              {
                text: '## Objective\n- scripted summary\n\n## Next Move\n1. (none)',
              },
            ])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@NT2a first')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: ORCHESTRATOR,
            })
            await host.runTurn(id, '@@NT2b second, orchestrator')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: SKETCHER,
            })
            await host.runTurn(id, '@@NT2c third, sketcher again')
            await host.client.session.compact({ sessionID: id })
            await host.client.session.wait({ sessionID: id })
            await Bun.sleep(500)
            const [step, summary] = host.requestsFor('NT2c')
            expect(chatToolNames(step ?? {})).toEqual(['shell'])
            expect(chatToolNames(summary ?? {})).toEqual(['shell'])
            expect(extraToolReports(host).slice(before)).toHaveLength(1)
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher off', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({ systematic: {} })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          "the host's agent list has no sketcher, and the orchestrator's request still has the bootstrap",
          async () => {
            const ids = await host.agentIds()
            expect(ids).not.toContain(SKETCHER)
            expect(ids).toContain(ORCHESTRATOR)
            const request = await firstRequest(host, ORCHESTRATOR, 'SK10')
            expect(systemText(request)).toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(request ?? {}).length).toBeGreaterThan(1)
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on and a user agent of the same name', () => {
        let host: SketcherHost
        const USER_PROMPT = 'USER-OWN-SKETCHER-PROMPT'

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            config: {
              agents: { [SKETCHER]: { system: USER_PROMPT, mode: 'primary' } },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          "the user's agent keeps its own prompt, its tools and the bootstrap",
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK11')
            const system = systemText(request)
            expect(system).toContain(USER_PROMPT)
            expect(system).not.toContain(SKETCHER_PROMPT_MARKER)
            expect(system).toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(request ?? {})).toContain('shell')
            expect(chatToolNames(request ?? {}).length).toBeGreaterThan(1)
          },
          TIMEOUT_MS,
        )

        test(
          'the user’s own sketcher is not reported as missing its limits',
          async () => {
            const request = await firstRequest(host, SKETCHER, 'SK63')
            expect(systemText(request)).toContain(USER_PROMPT)
            // The check runs after the request has gone; give it longer than it takes to report.
            await Bun.sleep(1000)
            expect(notAppliedLines(host)).toEqual([])
            expect(await notAppliedNotices(host)).toEqual([])
          },
          TIMEOUT_MS,
        )

        test(
          'a second turn of the same session carries no meter line',
          async () => {
            const { first, second } = await twoTextTurns(host, SKETCHER, 'SK13')
            expect(first).toHaveLength(1)
            expect(second).toHaveLength(1)
            expect(meterLines(second[0])).toEqual([])
            expect(JSON.stringify(second[0])).not.toContain('[harness]')
          },
          TIMEOUT_MS,
        )

        test(
          'the summary request of the user’s own sketcher is not touched: its prompt, the bootstrap, every tool, no meter line',
          async () => {
            const requests = await compactedRequests(host, SKETCHER, 'SK21')
            expect(requests).toHaveLength(2)
            const summary = requests[1]
            expect(systemText(summary)).toContain(USER_PROMPT)
            expect(systemText(summary)).toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(summary ?? {}).length).toBeGreaterThan(10)
            expect(JSON.stringify(summary)).not.toContain('[harness]')
            expect(chatMessageText(messagesOf(summary).at(-1))).toStartWith(
              'You MUST summarize the conversation above',
            )
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on and a user overlay that changes only its model', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            config: {
              agents: {
                [SKETCHER]: {
                  model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
                },
              },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'the request keeps the bundled prompt, gets the selected tools only and has no bootstrap',
          async () => {
            const listed = await host.client.agent.list({
              location: { directory: host.fixture.projectDir },
            })
            const agent = listed.data.find(
              (entry) => String(entry.id) === SKETCHER,
            )
            // A bundled agent has no model of its own, so this one is the overlay's.
            expect(JSON.stringify(agent?.model)).toContain(SCRIPTED_MODEL_ID)
            const request = await firstRequest(host, SKETCHER, 'SK12')
            const system = systemText(request)
            expect(system).toContain(SKETCHER_PROMPT_MARKER)
            expect(system).not.toContain(BOOTSTRAP_MARKER)
            expect(chatToolNames(request ?? {})).toEqual(['shell'])
          },
          TIMEOUT_MS,
        )

        test(
          'the second turn of the same session carries the meter line of the first step',
          async () => {
            const { second } = await twoTextTurns(host, SKETCHER, 'SK14')
            const [only] = meterLines(second[0])
            expect(meterLines(second[0])).toHaveLength(1)
            expect(only?.turn).toBe(1)
            expect(only?.text).toMatch(METER_LINE)
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher on behind a plugin that appends to the first system part', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            pluginsBefore: (rootDir) => [createAppendingPlugin(rootDir)],
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'the request is still limited, gets the meter line of the first step and keeps the other plugin’s block',
          async () => {
            const { first, second } = await twoTextTurns(host, SKETCHER, 'SK60')
            expect(first).toHaveLength(1)
            expect(second).toHaveLength(1)
            for (const request of [first[0], second[0]]) {
              const system = systemText(request)
              expect(system).toContain(SKETCHER_PROMPT_MARKER)
              expect(system).toContain(APPENDED_MARKER)
              expect(chatToolNames(request ?? {})).toEqual(['shell'])
              expect(system).not.toContain(BOOTSTRAP_MARKER)
            }
            expect(meterLines(second[0]).map((line) => line.turn)).toEqual([1])
            expect(meterLines(second[0])[0]?.text).toMatch(METER_LINE)
            expect(notAppliedLines(host)).toEqual([])
          },
          TIMEOUT_MS,
        )
      })

      describe.each(PROMPT_REWRITES)(
        'sketcher on behind a plugin that %s',
        (_change, tag, rewrite) => {
          let host: SketcherHost

          beforeAll(async () => {
            host = await startSketcherHost({
              systematic: { sketcher: { enabled: true, tools: 'shell' } },
              pluginsBefore: (rootDir) => [
                createSystemPlugin(rootDir, 'rewrite-system-plugin', rewrite),
              ],
            })
          }, 300_000)

          afterAll(async () => {
            await host.stop()
          }, TIMEOUT_MS)

          test(
            'the request goes unlimited and the session is reported once',
            async () => {
              const { first, second } = await twoTextTurns(host, SKETCHER, tag)
              expect(first).toHaveLength(1)
              expect(second).toHaveLength(1)
              for (const request of [first[0], second[0]]) {
                const system = systemText(request)
                expect(system).toContain(REPLACEMENT_MARKER)
                expect(system).not.toContain(SKETCHER_PROMPT_MARKER)
                expect(system).toContain(BOOTSTRAP_MARKER)
                expect(chatToolNames(request ?? {}).length).toBeGreaterThan(1)
              }
              expect(meterLines(second[0])).toEqual([])
              expect(notAppliedLines(host)).toHaveLength(1)
              expect(notAppliedLines(host)[0]).toContain(
                'systematic: sketcher: another plugin changed its system prompt, so its tool limit, system-text cuts and usage lines were not applied to this session.',
              )
              const notices = await notAppliedNotices(host)
              expect(notices).toHaveLength(1)
              expect(notices[0]?.noticeClass).toBe('fixable')
            },
            TIMEOUT_MS,
          )
        },
      )

      describe('sketcher meter lines', () => {
        let host: SketcherHost
        let turnOne:
          | Promise<{ sessionID: string; requests: ProbeChatRequest[] }>
          | undefined

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            config: {
              permissions: [
                { action: 'shell', resource: '*', effect: 'allow' },
              ],
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        /** Four tool steps and a closing text on one session, run once. */
        function firstTurn() {
          turnOne ??= (async () => {
            host.script.on('MT1', [
              shellCall('m1'),
              shellCall('m2'),
              shellCall('m3'),
              shellCall('m4'),
              { text: 'MT1-DONE' },
            ])
            const sessionID = await host.newSession(SKETCHER)
            await host.runTurn(sessionID, '@@MT1 go')
            return { sessionID, requests: host.requestsFor('MT1') }
          })()
          return turnOne
        }

        /** Asserts each line is right after the tool messages of its step, or after the final text. */
        function expectLinesInPlace(request: ProbeChatRequest | undefined) {
          const messages = messagesOf(request)
          const lines = meterLines(request)
          lines.forEach(({ index }, position) => {
            const before = messages[index - 1]
            expect(['tool', 'assistant']).toContain(String(before?.role))
            if (before?.role === 'assistant') {
              expect(
                (before.tool_calls as unknown[] | undefined)?.length ?? 0,
              ).toBe(0)
            }
            // The line is followed by the next step's assistant message, the next line never, or the end.
            const after = messages[index + 1]
            expect([undefined, 'assistant', 'user']).toContain(
              after?.role as string,
            )
            expect(lines[position]?.turn).toBe(position + 1)
          })
          expect(callsAnswered(request)).toBe(true)
        }

        test(
          'over a four-step turn each request carries one line per finished step and extends the previous request',
          async () => {
            const { requests } = await firstTurn()
            expect(requests).toHaveLength(5)
            requests.forEach((request, index) => {
              const lines = meterLines(request)
              expect(lines.map((line) => line.turn)).toEqual(
                Array.from({ length: index }, (_, step) => step + 1),
              )
              for (const line of lines) expect(line.text).toMatch(METER_LINE)
              expectLinesInPlace(request)
              if (index > 0) {
                expect(extendsPrevious(requests[index - 1], request)).toBe(true)
              }
            })
            // Step N's line is the message right after the tool result that answers step N.
            const last = requests[4]
            const messages = messagesOf(last)
            for (const { index } of meterLines(last)) {
              expect(messages[index - 1]?.role).toBe('tool')
            }
          },
          TIMEOUT_MS,
        )

        test(
          'the scripted provider has no price, so no line has a cost part',
          async () => {
            const { sessionID, requests } = await firstTurn()
            const stored = await host.client.session.context({ sessionID })
            const costs = stored.flatMap((message) => {
              const record = message as unknown as Entry
              return record.type === 'assistant'
                ? [Number(record.cost ?? 0)]
                : []
            })
            expect(costs.length).toBeGreaterThan(0)
            expect(costs.every((cost) => cost === 0)).toBe(true)
            for (const line of meterLines(requests[4])) {
              expect(line.text).not.toContain('$')
            }
          },
          TIMEOUT_MS,
        )

        test(
          'a step with two parallel tool calls gets one line, after both results',
          async () => {
            host.script.on('MT2', [
              {
                toolCalls: [
                  {
                    id: 'p1',
                    name: 'shell',
                    arguments: {
                      command: 'echo p1',
                      description: 'meter probe',
                    },
                  },
                  {
                    id: 'p2',
                    name: 'shell',
                    arguments: {
                      command: 'echo p2',
                      description: 'meter probe',
                    },
                  },
                ],
              },
              { text: 'MT2-DONE' },
            ])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@MT2 go')
            const requests = host.requestsFor('MT2')
            expect(requests).toHaveLength(2)
            const messages = messagesOf(requests[1])
            const [line] = meterLines(requests[1])
            expect(meterLines(requests[1])).toHaveLength(1)
            const toolRun = messages
              .slice(0, line?.index)
              .map((message) => String(message.role))
              .slice(-3)
            expect(toolRun).toEqual(['assistant', 'tool', 'tool'])
            expect(line?.index).toBe(messages.length - 1)
            expectLinesInPlace(requests[1])
          },
          TIMEOUT_MS,
        )

        test(
          'a second user turn keeps the earlier lines byte for byte and adds the closing step’s line after its answer',
          async () => {
            const { sessionID, requests } = await firstTurn()
            host.script.on('MT3', [shellCall('m5'), { text: 'MT3-DONE' }])
            await host.runTurn(sessionID, '@@MT3 again')
            const second = host.requestsFor('MT3')
            expect(second).toHaveLength(2)
            const before = meterLines(requests[4])
            const after = meterLines(second[0])
            expect(after.map((line) => line.turn)).toEqual([1, 2, 3, 4, 5])
            expect(after.slice(0, 4)).toEqual(before)
            expect(extendsPrevious(requests[4], second[0])).toBe(true)
            const messages = messagesOf(second[0])
            expect(messages[(after[4]?.index ?? 0) - 1]?.role).toBe('assistant')
            expect(
              chatMessageText(messages[(after[4]?.index ?? 0) - 1]),
            ).toContain('MT1-DONE')
            expect(extendsPrevious(second[0], second[1])).toBe(true)
            expect(meterLines(second[1]).map((line) => line.turn)).toEqual([
              1, 2, 3, 4, 5, 6,
            ])
            expectLinesInPlace(second[1])
          },
          TIMEOUT_MS,
        )

        test(
          'a session switched to the orchestrator has no meter lines in its request, and the lines return unchanged after switching back',
          async () => {
            host.script.on('MT4a', [
              shellCall('s1'),
              shellCall('s2'),
              { text: 'a' },
            ])
            host.script.on('MT4b', [{ text: 'b' }])
            host.script.on('MT4c', [{ text: 'c' }])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@MT4a first')
            const first = host.requestsFor('MT4a')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: ORCHESTRATOR,
            })
            await host.runTurn(id, '@@MT4b second')
            await host.client.session.switchAgent({
              sessionID: id,
              agent: SKETCHER,
            })
            await host.runTurn(id, '@@MT4c third')
            const [orchestrated] = host.requestsFor('MT4b')
            const [back] = host.requestsFor('MT4c')
            expect(systemText(orchestrated)).toContain(BOOTSTRAP_MARKER)
            expect(meterLines(orchestrated)).toEqual([])
            expect(JSON.stringify(orchestrated)).not.toContain('[harness]')
            const kept = meterLines(first.at(-1))
            expect(kept).toHaveLength(2)
            for (const line of meterLines(back)) {
              expect(line.text).toMatch(METER_LINE)
            }
            // The orchestrator's step is not counted: the three sketcher steps are turns 1 to 3.
            expect(meterLines(back).map((line) => line.turn)).toEqual([1, 2, 3])
            expect(
              meterLines(back)
                .slice(0, 2)
                .map((line) => line.text),
            ).toEqual(kept.map((line) => line.text))
            expect(systemText(back)).not.toContain(BOOTSTRAP_MARKER)
          },
          TIMEOUT_MS,
        )

        test(
          'after a host restart on the same session the lines are byte for byte as before',
          async () => {
            host.script.on('MT5a', [
              shellCall('r1'),
              shellCall('r2'),
              { text: 'MT5a-DONE' },
            ])
            host.script.on('MT5b', [{ text: 'MT5b-DONE' }])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@MT5a go')
            const before = host.requestsFor('MT5a').at(-1)
            expect(meterLines(before)).toHaveLength(2)
            await host.restart()
            await host.runTurn(id, '@@MT5b after the restart')
            const [after] = host.requestsFor('MT5b')
            const kept = meterLines(after).slice(0, 2)
            expect(kept.map((line) => line.text)).toEqual(
              meterLines(before).map((line) => line.text),
            )
            expect(kept.map((line) => line.index)).toEqual(
              meterLines(before).map((line) => line.index),
            )
            expect(meterLines(after).map((line) => line.turn)).toEqual([
              1, 2, 3,
            ])
            expect(extendsPrevious(before, after)).toBe(true)
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher after a host compaction', () => {
        // The scripted model reports usage `usage(n)` for its n-th answer, so a
        // line's figures say which steps it counted. Price: 1,000 USD per
        // million input tokens and 2,000 per million output tokens; cached
        // tokens are free, so step n costs 0.92 n.
        const usage = (n: number) => ({
          prompt: 1000 * n,
          completion: 10 * n,
          cached: 100 * n,
        })
        const SUMMARY =
          '## Objective\n- scripted summary\n\n## Next Move\n1. (none)'
        const SUMMARY_PROMPT_START =
          'You MUST summarize the conversation above into a structured summary'

        let host: SketcherHost
        let scenario:
          | Promise<{
              sessionID: string
              before: Entry[]
              compacted: Entry[]
              after: Entry[]
              hostTotals: Entry
            }>
          | undefined

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            config: {
              permissions: [
                { action: 'shell', resource: '*', effect: 'allow' },
              ],
              // The summary is written in the foreground, by the one request a manual compaction makes.
              compaction: { background: false },
            },
            model: {
              cost: { input: 1000, output: 2000 },
              limit: { context: 200_000 },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        async function stored(sessionID: string): Promise<Entry[]> {
          const listed = await host.client.session.context({ sessionID })
          return listed.map((message) => message as unknown as Entry)
        }

        /**
         * Five sketcher steps over two user turns, then `session.compact`
         * (the host's own manual compaction, the `/compact` command), then three
         * more steps over two user turns. The session carries a `skill` allow
         * rule so the host's skills block is part of its instructions.
         */
        function run() {
          scenario ??= (async () => {
            host.script.on('CK1', [
              { ...shellCall('k1'), usage: usage(1) },
              { ...shellCall('k2'), usage: usage(2) },
              { text: 'CK1-DONE', usage: usage(3) },
            ])
            // The third answer of this directive is the summary: the compaction request still carries `@@CK2`.
            host.script.on('CK2', [
              { ...shellCall('k3'), usage: usage(4) },
              { text: 'CK2-DONE', usage: usage(5) },
              { text: SUMMARY, usage: usage(6) },
            ])
            host.script.on('CK3', [
              { ...shellCall('k4'), usage: usage(7) },
              { text: 'CK3-DONE', usage: usage(8) },
            ])
            host.script.on('CK4', [{ text: 'CK4-DONE', usage: usage(9) }])
            host.script.on('CK5', [{ text: 'CK5-DONE', usage: usage(10) }])
            const sessionID = await host.newSession(SKETCHER, [
              { action: 'skill', resource: '*', effect: 'allow' },
            ])
            await host.runTurn(sessionID, '@@CK1 go')
            await host.runTurn(sessionID, '@@CK2 more')
            const before = await stored(sessionID)
            const requestsBefore = host.model.requests.length
            await host.client.session.compact({ sessionID })
            await host.client.session.wait({ sessionID })
            await Bun.sleep(500)
            // One request: the summary. Nothing else ran.
            expect(host.model.requests.length).toBe(requestsBefore + 1)
            const compacted = await stored(sessionID)
            await host.runTurn(sessionID, '@@CK3 after')
            await host.runTurn(sessionID, '@@CK4 again')
            const after = await stored(sessionID)
            const hostTotals = (await host.client.session.get({
              sessionID,
            })) as unknown as Entry
            return { sessionID, before, compacted, after, hostTotals }
          })()
          return scenario
        }

        const text = (message: Entry | undefined) => chatMessageText(message)

        test(
          'the host compacts on session.compact with one summary request, and the sketcher requests stay limited around it',
          async () => {
            await run()
            const before = host.requestsFor('CK2')
            const after = host.requestsFor('CK3')
            // CK2: two sketcher steps, then the summary request (three requests with `@@CK2`).
            expect(before).toHaveLength(3)
            expect(chatToolNames(before[0] ?? {})).toEqual(['shell'])
            expect(chatToolNames(before[1] ?? {})).toEqual(['shell'])
            // The host's own compaction message: a completed manual compaction that kept the latest exchange as text.
            const { compacted } = await run()
            const [message] = compacted
            expect(message?.type).toBe('compaction')
            expect(message?.status).toBe('completed')
            expect(String(message?.summary)).toContain('scripted summary')
            expect(Object.keys(message?.metadata as Entry)).toContain('keepID')
            // After it, the sketcher is limited again.
            expect(chatToolNames(after[0] ?? {})).toEqual(['shell'])
            expect(systemText(after[0])).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(after[0])).toContain(SKETCHER_PROMPT_MARKER)
          },
          TIMEOUT_MS,
        )

        test(
          'the summary request has the sketcher’s tool and instruction limits and no meter line: the same system text and tools as the request before it, and the same messages up to that request’s first line',
          async () => {
            await run()
            const requests = host.requestsFor('CK2')
            const [, before, summary] = requests
            // The host builds the summary under the `compaction` hook kind with the same agent and system parts.
            expect(chatToolNames(summary ?? {})).toEqual(['shell'])
            const system = systemText(summary)
            expect(system).toContain(SKETCHER_PROMPT_MARKER)
            expect(system).toContain('<skills>')
            expect(system).not.toContain(BOOTSTRAP_MARKER)
            expect(system).not.toContain('available_skills')
            expect(system).not.toContain('# Code Mode')
            expect(system).toBe(systemText(before))
            expect(JSON.stringify(summary?.tools)).toBe(
              JSON.stringify(before?.tools),
            )
            // No line: a standalone `user` message would be a group of its own in the host's text fallback.
            expect(meterLines(summary)).toEqual([])
            expect(JSON.stringify(summary)).not.toContain('[harness]')
            expect(roles(summary)).toEqual([
              'system',
              'user',
              'assistant',
              'tool',
              'assistant',
              'tool',
              'assistant',
              'user',
              'assistant',
              'tool',
              'assistant',
              'user',
            ])
            const messages = messagesOf(summary)
            expect(text(messages.at(-1))).toStartWith(SUMMARY_PROMPT_START)
            expect(callsAnswered(summary)).toBe(true)
            // The request before it has its first line at index 4, right after the first tool result; the summary
            // request is the same up to there (system, user, the first step, its tool result) and no further.
            expect(meterLines(before)[0]?.index).toBe(4)
            expect(sharedPrefix(before, summary)).toBe(4)
            expect(extendsPrevious(before, summary)).toBe(false)
          },
          TIMEOUT_MS,
        )

        test(
          'the first request after compaction is the system text, the summary as one user message, then the new user message, with no earlier step',
          async () => {
            await run()
            const [first] = host.requestsFor('CK3')
            expect(roles(first)).toEqual(['system', 'user', 'user'])
            const messages = messagesOf(first)
            const checkpoint = text(messages[1])
            expect(checkpoint).toStartWith('<conversation-checkpoint>')
            expect(checkpoint).toContain('<summary>')
            expect(checkpoint).toContain('scripted summary')
            // The kept exchange is text in the same message, not messages of their own.
            expect(checkpoint).toContain('<recent-context>')
            expect(checkpoint).toContain('[User]: @@CK2 more')
            expect(checkpoint).toContain('[Assistant]: CK2-DONE')
            expect(text(messages[2])).toBe('@@CK3 after')
            // Nothing of the older turns is a message any more, and no line is left.
            expect(toolResults(first)).toEqual([])
            expect(meterLines(first)).toEqual([])
            expect(text(messages[0])).toContain(SKETCHER_PROMPT_MARKER)
          },
          TIMEOUT_MS,
        )

        test(
          'after compaction the stored context holds no earlier step, so turn, totals, cost and elapsed time count from the first step after it, and the context figure stays the step’s own prompt',
          async () => {
            const { before, compacted, after, hostTotals } = await run()
            const steps = (list: Entry[]) =>
              list.filter((message) => message.type === 'assistant')
            // Five finished sketcher steps before; the compaction replaced them in the stored context.
            expect(steps(before)).toHaveLength(5)
            expect(steps(compacted)).toHaveLength(0)
            expect(compacted[0]?.type).toBe('compaction')
            // The three steps after it are all the context holds.
            expect(steps(after)).toHaveLength(3)
            const earlier = new Set(steps(before).map((message) => message.id))
            for (const step of steps(after)) {
              expect(earlier.has(step.id)).toBe(false)
            }
            // Before: line N of the last request of CK2 counted N steps.
            const last = host.requestsFor('CK2')[1]
            expect(lineTexts(last)).toEqual([
              '[harness] turn 1 | context 1,000 / 200,000 tokens | total in 1,000 (cached 100) out 10 | $0.92 | 0.0 min elapsed',
              '[harness] turn 2 | context 2,000 / 200,000 tokens | total in 3,000 (cached 300) out 30 | $2.76 | 0.0 min elapsed',
              '[harness] turn 3 | context 3,000 / 200,000 tokens | total in 6,000 (cached 600) out 60 | $5.52 | 0.0 min elapsed',
              '[harness] turn 4 | context 4,000 / 200,000 tokens | total in 10,000 (cached 1,000) out 100 | $9.20 | 0.0 min elapsed',
            ])
            // After: the first counted step is the fourth sketcher step of the session (answer 7), and it is turn 1.
            const [afterFirst, afterSecond] = host.requestsFor('CK3')
            expect(lineTexts(afterFirst)).toEqual([])
            expect(lineTexts(afterSecond)).toEqual([
              '[harness] turn 1 | context 7,000 / 200,000 tokens | total in 7,000 (cached 700) out 70 | $6.44 | 0.0 min elapsed',
            ])
            const [next] = host.requestsFor('CK4')
            expect(lineTexts(next)).toEqual([
              '[harness] turn 1 | context 7,000 / 200,000 tokens | total in 7,000 (cached 700) out 70 | $6.44 | 0.0 min elapsed',
              '[harness] turn 2 | context 8,000 / 200,000 tokens | total in 15,000 (cached 1,500) out 150 | $13.80 | 0.0 min elapsed',
            ])
            // The context figure is each step's own prompt, so it stays right. The summary call's own usage is on the
            // compaction message, which is not a step, so it is in no total.
            const summaryCall = compacted[0]?.tokens as Entry
            expect(summaryCall.input).toBe(5400)
            expect(Number(compacted[0]?.cost)).toBeCloseTo(5.52, 2)
            // The host's own session totals still hold every call, the compacted steps and the summary call too: nine
            // answers of 1,000 n prompt tokens, at 0.92 n.
            expect(hostTotals.cost).toBeCloseTo(41.4, 2)
            expect(
              Number((hostTotals.tokens as Entry).input) +
                Number(((hostTotals.tokens as Entry).cache as Entry).read),
            ).toBe(1000 * (1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9))
          },
          TIMEOUT_MS,
        )

        test(
          'after compaction each request is the previous request plus appended messages; the break at the compaction is one request, and the lines are byte for byte after a host restart',
          async () => {
            const { sessionID } = await run()
            const [summary, firstAfter] = [
              host.requestsFor('CK2')[2],
              host.requestsFor('CK3')[0],
            ]
            const secondAfter = host.requestsFor('CK3')[1]
            const [third] = host.requestsFor('CK4')
            const lastBefore = host.requestsFor('CK2')[1]
            // The one break: the first request after the compaction does not continue anything before it.
            expect(extendsPrevious(lastBefore, firstAfter)).toBe(false)
            expect(extendsPrevious(summary, firstAfter)).toBe(false)
            // From there on every request is the previous one plus appended messages.
            expect(extendsPrevious(firstAfter, secondAfter)).toBe(true)
            expect(extendsPrevious(secondAfter, third)).toBe(true)
            for (const request of [secondAfter, third]) {
              expect(callsAnswered(request)).toBe(true)
            }
            // Restart the host process on the same data; the session carries over.
            await host.restart()
            await host.runTurn(sessionID, '@@CK5 after the restart')
            const [restarted] = host.requestsFor('CK5')
            expect(extendsPrevious(third, restarted)).toBe(true)
            expect(lineTexts(restarted).slice(0, 2)).toEqual(lineTexts(third))
            expect(lineTexts(restarted)).toHaveLength(3)
            expect(
              meterLines(restarted)
                .slice(0, 2)
                .map((line) => line.index),
            ).toEqual(meterLines(third).map((line) => line.index))
            // The host's own checkpoint message is the same bytes too.
            expect(serialized(restarted).slice(0, 3)).toEqual(
              serialized(third).slice(0, 3),
            )
            expect(lineTexts(restarted).at(-1)).toBe(
              '[harness] turn 3 | context 9,000 / 200,000 tokens | total in 24,000 (cached 2,400) out 240 | $22.08 | 0.0 min elapsed',
            )
          },
          TIMEOUT_MS,
        )

        test(
          'after compaction the host adds no skills or bootstrap text to the sketcher requests, and the summary message holds only the summary and the kept exchange',
          async () => {
            await run()
            const requests = [
              ...host.requestsFor('CK3'),
              ...host.requestsFor('CK4'),
            ]
            expect(requests.length).toBeGreaterThanOrEqual(3)
            for (const request of requests) {
              const whole = [
                systemText(request),
                ...messagesOf(request).map((message) =>
                  chatMessageText(message),
                ),
              ].join('\n')
              expect(
                roles(request).filter((role) => role === 'system'),
              ).toEqual(['system'])
              expect(whole).toContain('<skills>')
              expect(whole).not.toContain('available_skills')
              expect(whole).not.toContain('Skills provide specialized')
              expect(whole).not.toContain('Use the skill tool')
              expect(whole).not.toContain('<system-update>')
              expect(whole).not.toContain(BOOTSTRAP_MARKER)
              expect(whole).not.toContain('# Code Mode')
              expect(chatToolNames(request)).toEqual(['shell'])
            }
            // What the model reads of the old turns is the host's checkpoint. It has no instruction text and no line,
            // because lines are never stored and the summary request carried none; the summary itself is the
            // model's, so what a live model writes into it is not covered here.
            const checkpoint = chatMessageText(messagesOf(requests[0])[1])
            expect(checkpoint).not.toContain('[harness]')
            expect(checkpoint).not.toContain(BOOTSTRAP_MARKER)
            expect(checkpoint).not.toContain('available_skills')
            expect(checkpoint).not.toContain('<skills>')
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher automatic compaction in the middle of a turn', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            config: {
              permissions: [
                { action: 'shell', resource: '*', effect: 'allow' },
              ],
              compaction: { background: false },
              // The bundled agent's limit is 1,000 steps; four makes the cap reachable. The hook still acts: a changed
              // limit is not a different prompt.
              agents: { [SKETCHER]: { steps: 4 } },
            },
            // The compaction threshold is the window less 15%: 17,000 tokens.
            model: {
              cost: { input: 1000, output: 2000 },
              limit: { context: 20_000 },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        test(
          'a step that reports a prompt past the threshold makes the host compact before the next step; the summary request is not a step, the step cap runs on across it, and the lines restart',
          async () => {
            // The marker `@@AU1` is repeated in the summary: the one user message is summarised away, and the
            // scripted model finds its directive in the checkpoint.
            host.script.on('AU1', [
              { ...shellCall('a1'), usage: { prompt: 5000, completion: 10 } },
              { ...shellCall('a2'), usage: { prompt: 18_000, completion: 10 } },
              {
                text: '## Objective\n- scripted summary @@AU1\n\n## Next Move\n1. (none)',
                usage: { prompt: 3000, completion: 50 },
              },
              { ...shellCall('a3'), usage: { prompt: 4000, completion: 10 } },
              { ...shellCall('a4'), usage: { prompt: 5000, completion: 10 } },
              { text: 'AU1-DONE' },
            ])
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@AU1 go')
            const requests = host.requestsFor('AU1')
            // Four sketcher steps and one summary request.
            expect(requests).toHaveLength(5)
            const toolChoice = (request: ProbeChatRequest | undefined) =>
              (request as unknown as Entry | undefined)?.tool_choice
            expect(requests.map((request) => chatToolNames(request))).toEqual([
              ['shell'],
              ['shell'],
              ['shell'],
              ['shell'],
              ['shell'],
            ])
            // The summary request: limited like the steps, with no line; it shares the first four messages with the
            // step before it (system, user, the first step, its tool result) and no more.
            const summary = requests[2]
            expect(systemText(summary)).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(summary)).toBe(systemText(requests[1]))
            expect(JSON.stringify(summary?.tools)).toBe(
              JSON.stringify(requests[1]?.tools),
            )
            expect(lineTexts(summary)).toEqual([])
            expect(JSON.stringify(summary)).not.toContain('[harness]')
            expect(sharedPrefix(requests[1], summary)).toBe(4)
            expect(roles(summary)).toEqual([
              'system',
              'user',
              'assistant',
              'tool',
              'assistant',
              'tool',
              'user',
            ])
            expect(chatMessageText(messagesOf(summary).at(-1))).toStartWith(
              'You MUST summarize the conversation above',
            )
            // After it the whole turn is the host's checkpoint; the user message is not kept as a message.
            const resumed = requests[3]
            expect(messagesOf(resumed).map((message) => message.role)).toEqual([
              'system',
              'user',
            ])
            expect(chatMessageText(messagesOf(resumed)[1])).toContain(
              '<conversation-checkpoint>',
            )
            expect(meterLines(resumed)).toEqual([])
            // The cap counts the steps across the compaction: steps 1 and 2, then 3 and 4 after it. Step 4 is the
            // last, so the host sends no tool choice before it and the closing text on it; the summary was no step.
            // On the last step the host sends `tool_choice: none` (below 2.6.0) or no field and refuses the
            // calls itself (from 2.6.0); S9b in sketcher-probe.test.ts asserts the refusal on every host.
            expect(requests.slice(0, 4).map(toolChoice)).toEqual([
              undefined,
              undefined,
              undefined,
              undefined,
            ])
            const last = requests[4]
            expect(toolChoice(last) ?? 'none').toBe('none')
            // The closing text: `CRITICAL - MAXIMUM STEPS REACHED` up to 2.5.1, `This is your last step` from 2.6.0.
            expect(chatMessageText(messagesOf(last).at(-1))).toMatch(
              /MAXIMUM STEPS REACHED|This is your last step/,
            )
            // The first step after the compaction is turn 1 again, and its context figure is the shorter prompt.
            expect(lineTexts(last)).toEqual([
              '[harness] turn 1 | context 4,000 / 20,000 tokens | total in 4,000 (cached 0) out 10 | $4.02 | 0.0 min elapsed',
            ])
            expect(extendsPrevious(resumed, last)).toBe(true)
          },
          TIMEOUT_MS,
        )
      })

      describe('sketcher with the host’s default, background, compaction', () => {
        let host: SketcherHost

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: { sketcher: { enabled: true, tools: 'shell' } },
            // No `compaction` setting: background summaries are on, as they are by default.
            config: {
              permissions: [
                { action: 'shell', resource: '*', effect: 'allow' },
              ],
            },
            model: {
              cost: { input: 1000, output: 2000 },
              limit: { context: 20_000 },
            },
          })
        }, 300_000)

        afterAll(async () => {
          await host.stop()
        }, TIMEOUT_MS)

        // The summary request and the next step run side by side, so the model answers from the request's content
        // and not from the order its requests arrive in.
        const answer = (body: ProbeChatRequest): ProgrammableTurn => {
          const messages = messagesOf(body)
          const last = chatMessageText(messages.at(-1))
          if (last.startsWith('You MUST summarize the conversation above')) {
            return {
              text: '## Objective\n- scripted summary @@BG1\n\n## Next Move\n1. (none)',
              usage: { prompt: 3000, completion: 50 },
            }
          }
          const resumed = messages.some((message) =>
            chatMessageText(message).includes('<conversation-checkpoint>'),
          )
          const steps = messages.filter(
            (message) => message.role === 'assistant',
          ).length
          if (!resumed) {
            const prompts = [1000, 10_000, 18_000]
            return {
              ...shellCall(`b${steps + 1}`),
              usage: { prompt: prompts[steps] ?? 18_000, completion: 10 },
            }
          }
          return steps === 0
            ? { ...shellCall('b4'), usage: { prompt: 4000, completion: 10 } }
            : { text: 'BG1-DONE', usage: { prompt: 5000, completion: 10 } }
        }

        test(
          'a summary written in the background is limited like any sketcher request, is installed, and leaves the next step and its lines as in the foreground case',
          async () => {
            host.script.on(
              'BG1',
              Array.from({ length: 12 }, () => answer),
            )
            const id = await host.newSession(SKETCHER)
            await host.runTurn(id, '@@BG1 go')
            const requests = host.requestsFor('BG1')
            const isSummary = (request: ProbeChatRequest) =>
              chatMessageText(messagesOf(request).at(-1)).startsWith(
                'You MUST summarize the conversation above',
              )
            const summaries = requests.filter(isSummary)
            // Three steps, one background summary, then the steps after the swap.
            expect(summaries).toHaveLength(1)
            const [summary] = summaries
            expect(chatToolNames(summary ?? {})).toEqual(['shell'])
            expect(systemText(summary)).not.toContain(BOOTSTRAP_MARKER)
            expect(systemText(summary)).toContain(SKETCHER_PROMPT_MARKER)
            expect(JSON.stringify(summary)).not.toContain('[harness]')
            expect(roles(summary)).toEqual([
              'system',
              'user',
              'assistant',
              'tool',
              'user',
            ])
            const steps = requests.filter((request) => !isSummary(request))
            // The summary installed: one completed compaction, written by the scripted answer, from the background call.
            const stored = await host.client.session.context({ sessionID: id })
            const [compaction] = stored.map(
              (message) => message as unknown as Entry,
            )
            expect(compaction?.type).toBe('compaction')
            expect(compaction?.status).toBe('completed')
            expect(String(compaction?.summary)).toContain('scripted summary')
            const resumed = steps.filter((request) =>
              messagesOf(request).some((message) =>
                chatMessageText(message).includes('<conversation-checkpoint>'),
              ),
            )
            expect(resumed).toHaveLength(2)
            expect(roles(resumed[0])).toEqual(['system', 'user'])
            expect(chatToolNames(resumed[0] ?? {})).toEqual(['shell'])
            expect(lineTexts(resumed[0])).toEqual([])
            expect(lineTexts(resumed[1])).toEqual([
              '[harness] turn 1 | context 4,000 / 20,000 tokens | total in 4,000 (cached 0) out 10 | $4.02 | 0.0 min elapsed',
            ])
            expect(extendsPrevious(resumed[0], resumed[1])).toBe(true)
            // Before the swap the steps were the usual steps.
            const before = steps.filter((request) => !resumed.includes(request))
            expect(before).toHaveLength(3)
            expect(
              before.map((request) => chatToolNames(request).join(',')),
            ).toEqual(['shell', 'shell', 'shell'])
            expect(before.map((request) => lineTexts(request).length)).toEqual([
              0, 1, 2,
            ])
          },
          TIMEOUT_MS,
        )
      })

      describe('Code Mode agents from a sketcher script', () => {
        let host: SketcherHost
        let denied: SketcherHost | undefined

        beforeAll(async () => {
          host = await startSketcherHost({
            systematic: {
              sketcher: { enabled: true, tools: 'both' },
              agents: { explorer: { model: SECOND_MODEL_REF } },
            },
            config: { experimental: { codemode_agents: true } },
            // A price, so the meter line has a cost part a child's tokens could change.
            model: {
              cost: { input: 1000, output: 2000 },
              limit: { context: 200_000 },
            },
            extraModels: [SECOND_MODEL_ID],
          })
          if (HOST_HAS_AGENTS_GUIDE) {
            denied = await startSketcherHost({
              systematic: {
                sketcher: { enabled: true, tools: 'both' },
                agents: { [SKETCHER]: { permission: { subagent: 'deny' } } },
              },
              config: { experimental: { codemode_agents: true } },
            })
          }
        }, 600_000)

        afterAll(async () => {
          await host.stop()
          await denied?.stop()
        }, TIMEOUT_MS)

        /** One `execute` call by a fresh sketcher session; the session id, its requests and the call's result. */
        async function runScript(
          on: SketcherHost,
          directive: string,
          code: string,
          usage?: { prompt: number; completion: number },
        ) {
          on.script.on(directive, [
            {
              ...toolCallTurn(`${directive}-x`, 'execute', { code }),
              ...(usage === undefined ? {} : { usage }),
            },
            { text: `${directive}-DONE` },
          ])
          const sessionID = await on.newSession(SKETCHER)
          await on.runTurn(sessionID, `@@${directive} go`)
          const requests = on.requestsFor(directive)
          return {
            sessionID,
            requests,
            result: toolResults(requests[1])[0] ?? '',
          }
        }

        /** The child sessions of a session: who they belong to, the agent and the model each recorded, and their tokens. */
        async function childSessions(on: SketcherHost, parentID: string) {
          const listed = await on.client.session.list({ parentID })
          const found: {
            parentID: string | undefined
            agent: string
            model: string
            inputTokens: number
          }[] = []
          for (const entry of listed.data) {
            const child = await on.client.session.get({ sessionID: entry.id })
            found.push({
              parentID: child.parentID,
              agent: String(child.agent),
              model: `${child.model?.providerID}/${child.model?.id}`,
              inputTokens: child.tokens?.input ?? 0,
            })
          }
          return found
        }

        if (HOST_HAS_AGENTS_GUIDE) {
          test(
            'a script starts a default child that is a child session of the sketcher session and gets its text back',
            async () => {
              host.script.on('c1', [{ text: 'CHILD-1 says hi' }])
              const { sessionID, result } = await runScript(
                host,
                'AG1',
                'return await agent("say hi @@c1")',
              )
              expect(result).toBe('CHILD-1 says hi')
              const children = await childSessions(host, sessionID)
              expect(children).toHaveLength(1)
              expect(children[0]?.parentID).toBe(sessionID)
              // The host's default child agent, on the parent's model.
              expect(children[0]?.agent).toBe('general')
              expect(children[0]?.model).toBe(PARENT_MODEL_REF)
              expect(host.requestsFor('c1')).toHaveLength(1)
            },
            TIMEOUT_MS,
          )

          test(
            'a bundled agent is named by its bare name, runs on its overlay model when it has one and on the parent’s model when it has none',
            async () => {
              host.script.on('c5', [{ text: 'CHILD-5 explorer' }])
              host.script.on('c6', [{ text: 'CHILD-6 reviewer' }])
              const { sessionID, result } = await runScript(
                host,
                'AG2',
                'const a = await agent("scan @@c5", { agent: "explorer" })\nconst b = await agent("review @@c6", { agent: "correctness-reviewer" })\nreturn [a, b]',
              )
              expect(JSON.parse(result)).toEqual([
                'CHILD-5 explorer',
                'CHILD-6 reviewer',
              ])
              const byAgent = Object.fromEntries(
                (await childSessions(host, sessionID)).map((child) => [
                  child.agent,
                  child.model,
                ]),
              )
              expect(byAgent).toEqual({
                explorer: SECOND_MODEL_REF,
                'correctness-reviewer': PARENT_MODEL_REF,
              })
              // The model the child's request named, not only the session's record.
              expect(host.requestsFor('c5')[0]?.model).toBe(SECOND_MODEL_ID)
              expect(host.requestsFor('c6')[0]?.model).toBe(SCRIPTED_MODEL_ID)
            },
            TIMEOUT_MS,
          )

          test(
            'a child named sketcher or orchestrator is refused and starts no session and no request',
            async () => {
              host.script.on('c7', [{ text: 'should not run' }])
              const { sessionID, result } = await runScript(
                host,
                'AG3',
                'const out = []\nfor (const name of ["sketcher", "orchestrator"]) {\n  out.push(await agent("x @@c7", { agent: name }).catch((error) => "ERR " + error.message))\n}\nreturn out',
              )
              expect(JSON.parse(result)).toEqual([
                'ERR Agent sketcher cannot run as a subagent',
                'ERR Agent orchestrator cannot run as a subagent',
              ])
              expect(await childSessions(host, sessionID)).toEqual([])
              expect(host.requestsFor('c7')).toEqual([])
            },
            TIMEOUT_MS,
          )

          test(
            'a child starts a grandchild only where the host default depth allows it: refused inside the child below 2.6.0, a grandchild session from 2.6.0',
            async () => {
              host.script.on('c9', [
                toolCallTurn('c9-x', 'execute', {
                  code: 'return await agent("deeper @@c9b").catch((error) => "ERR " + error.message)',
                }),
                { text: 'CHILD-9 done' },
              ])
              host.script.on('c9b', [{ text: 'GRANDCHILD-9 ran' }])
              const { sessionID, result } = await runScript(
                host,
                'AG4',
                'return await agent("go @@c9")',
              )
              expect(result).toBe('CHILD-9 done')
              const [childAnswer] = toolResults(host.requestsFor('c9')[1])
              const children = await childSessions(host, sessionID)
              expect(children).toHaveLength(1)
              const listed = await host.client.session.list({
                parentID: sessionID,
              })
              const childID = listed.data[0]?.id
              expect(childID).toBeDefined()
              const grandchildren = await childSessions(host, childID ?? '')
              if (HOST_ALLOWS_GRANDCHILD) {
                // `experimental.subagent_depth` defaults to 2 from 2.6.0, so the child's own script starts a grandchild.
                expect(childAnswer).toContain('GRANDCHILD-9 ran')
                expect(grandchildren).toHaveLength(1)
                expect(grandchildren[0]?.parentID).toBe(childID)
                expect(host.requestsFor('c9b')).toHaveLength(1)
              } else {
                // Below 2.6.0 the default depth is 1: the child's own script saw the refusal.
                expect(childAnswer).toStartWith('ERR ')
                expect(grandchildren).toEqual([])
                expect(host.requestsFor('c9b')).toEqual([])
              }
            },
            TIMEOUT_MS,
          )

          test(
            'two children awaited together come back in one tool result',
            async () => {
              host.script.on('c11', [{ text: 'CHILD-11 A' }])
              host.script.on('c12', [{ text: 'CHILD-12 B' }])
              const { sessionID, requests, result } = await runScript(
                host,
                'AG5',
                'return await Promise.all([agent("a @@c11"), agent("b @@c12")])',
              )
              expect(toolResults(requests[1])).toHaveLength(1)
              expect(JSON.parse(result)).toEqual(['CHILD-11 A', 'CHILD-12 B'])
              const children = await childSessions(host, sessionID)
              expect(children).toHaveLength(2)
              for (const child of children) {
                expect(child.parentID).toBe(sessionID)
              }
              expect(host.requestsFor('c11')).toHaveLength(1)
              expect(host.requestsFor('c12')).toHaveLength(1)
            },
            TIMEOUT_MS,
          )

          test(
            'the request after a call that starts a child is the previous request plus the assistant, tool and meter messages, and the meter counts only the sketcher session',
            async () => {
              host.script.on('c13', [
                // A big child: if its tokens counted, the line would show them.
                {
                  text: 'CHILD-13 big',
                  usage: { prompt: 50_000, completion: 5000 },
                },
              ])
              const { sessionID, requests } = await runScript(
                host,
                'AG6',
                'return await agent("work @@c13")',
                { prompt: 1000, completion: 100 },
              )
              expect(requests).toHaveLength(2)
              const [before, after] = requests
              expect(extendsPrevious(before, after)).toBe(true)
              expect(roles(after).slice(roles(before).length)).toEqual([
                'assistant',
                'tool',
                'user',
              ])
              const messages = messagesOf(after)
              const lines = meterLines(after)
              expect(lines).toHaveLength(1)
              // The meter line is the last message and follows the tool message directly.
              expect(lines[0]?.index).toBe(messages.length - 1)
              expect(messages[(lines[0]?.index ?? 0) - 1]?.role).toBe('tool')
              const text = lines[0]?.text ?? ''
              expect(text).toMatch(METER_LINE)
              // 1,000 prompt and 100 output tokens at $1,000 and $2,000 per million: $1.20. The child's 55,000 would show.
              expect(text).toStartWith(
                '[harness] turn 1 | context 1,000 / 200,000 tokens | total in 1,000 (cached 0) out 100 | $1.20 | ',
              )
              // The child did report its tokens, to its own session.
              const [child] = await childSessions(host, sessionID)
              expect(child?.inputTokens).toBe(50_000)
            },
            TIMEOUT_MS,
          )

          test(
            'a subagent deny on sketcher refuses the call, starts nothing and leaves the host’s llm-only guide',
            async () => {
              if (denied === undefined) throw new Error('no denied host')
              denied.script.on('c10', [{ text: 'should not run' }])
              const { sessionID, requests, result } = await runScript(
                denied,
                'AG7',
                'return await agent("x @@c10").catch((error) => "ERR " + error.message)',
              )
              expect(result).toBe('ERR Permission denied: subagent')
              expect(await childSessions(denied, sessionID)).toEqual([])
              expect(denied.requestsFor('c10')).toEqual([])
              const system = systemText(requests[0])
              expect(system).toContain('## llm() in Code Mode')
              expect(system).not.toContain('await agent(')
            },
            TIMEOUT_MS,
          )
        } else {
          // A host below 2.4.3 has no flag to turn on and no `agent()` global.
          test(
            'with the flag set, agent() is unknown to a script and no child starts',
            async () => {
              host.script.on('c30', [{ text: 'should not run' }])
              const { sessionID, result } = await runScript(
                host,
                'AG8',
                'return await agent("x @@c30")',
              )
              expect(result).toContain("Unknown identifier 'agent'")
              expect(await childSessions(host, sessionID)).toEqual([])
              expect(host.requestsFor('c30')).toEqual([])
            },
            TIMEOUT_MS,
          )
        }
      })
    },
  )
}
