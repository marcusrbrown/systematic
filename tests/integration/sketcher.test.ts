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
  chatMessagesWithRole,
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
  /** Stops the host process and starts a new one on the same data directories. Sessions carry over. */
  restart(): Promise<void>
  stop(): Promise<void>
}

interface HostOptions {
  /** Written to the user-level `systematic.json`. */
  systematic: Record<string, unknown>
  /** Merged over the host config. */
  config?: Record<string, unknown>
}

async function startSketcherHost(options: HostOptions): Promise<SketcherHost> {
  packTarballOnce()
  const fixture = createIsolatedFixture()
  const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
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
      withScriptedProvider(
        JSON.stringify({ plugins: [pluginSpec], ...options.config }),
        model.url,
        'v2',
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

const NAMES_INSIDE_EXECUTE = [
  'systematic_skill',
  'systematic_search',
  'systematic_task_message',
  'systematic_task_status',
  'systematic_task_cancel',
] as const

/** Lists what a call inside `execute` can reach, then tries each Systematic tool by name. */
const REACH_CODE = `const paths = []
let offset = 0
for (let page = 0; page < 20; page++) {
  const result = await search({ limit: 100, offset })
  paths.push(...result.items.map((item) => item.path))
  if (!result.next) break
  offset = result.next.offset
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
return { paths, attempts }`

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
      })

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
          "a call inside execute cannot reach Systematic's skill, search or child-control tools",
          async () => {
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
            const reached = JSON.parse(result ?? '{}') as { paths?: string[] }
            expect(reached.paths?.length ?? 0).toBeGreaterThan(0)
            expect(
              reached.paths?.filter((entry) => entry.includes('systematic')),
            ).toEqual([])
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
    },
  )
}
