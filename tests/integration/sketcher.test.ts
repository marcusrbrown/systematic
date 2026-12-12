// Real-host proof that a `sketcher` request is limited: only the selected tools,
// no Systematic bootstrap, and nothing changed for any other agent or for a
// user's own agent of the same name. A scripted model records every request
// the host builds, so the assertions are on what a real v2 host sent. No paid
// calls.
//
// What this does not show: a live model's choices, a Code Mode host with the
// full-Code-Mode flag on (the probe file covers what that flag does), or the
// meter line (a later unit).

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
  client: OpencodeV2Client
  fixture: IsolatedFixture
  model: ProgrammableModelServer
  script: Script
  /** The requests whose latest directive is `directive`, in order. */
  requestsFor(directive: string): ProbeChatRequest[]
  newSession(agent: string): Promise<string>
  /** Prompts and waits for the session to settle. */
  runTurn(sessionID: string, text: string): Promise<void>
  agentIds(): Promise<string[]>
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
  const server = await startOpencodeServer(
    fixture,
    withScriptedProvider(
      JSON.stringify({ plugins: [pluginSpec], ...options.config }),
      model.url,
      'v2',
    ),
    undefined,
    'v2',
  )
  const client = await createOpencodeV2Client(server)
  const location = { directory: fixture.projectDir }
  // Activation: the agent and tool lists are complete only once this answers.
  await client.provider.list({ location })
  return {
    client,
    fixture,
    model,
    script,
    requestsFor: (directive) =>
      model.requests.filter((request) => directiveOf(request) === directive),
    async newSession(agent) {
      const created = await client.session.create({
        location,
        agent,
        model: MODEL,
      })
      return created.id
    },
    async runTurn(sessionID, text) {
      await client.session.prompt({ sessionID, text })
      await client.session.wait({ sessionID })
      await Bun.sleep(300)
    },
    async agentIds() {
      const listed = await client.agent.list({ location })
      return listed.data.map((agent) => String(agent.id))
    },
    async stop() {
      await server.stop()
      model.stop()
      destroyIsolatedFixture(fixture)
    },
  }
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
      })
    },
  )
}
