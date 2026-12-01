// Pinned-host probe for the native-orchestration plan (U1). Each test asserts
// what one pinned OpenCode host does, with a scripted provider and no paid
// calls, so the child-control tools (U5) are built on observed behavior. A
// behavior the host does not support is asserted as such: the assertion is
// the finding.
//
// Q1  a plugin-supplied `mode: primary` agent and `default_agent`
// Q2  v1 `session.status` for busy, retry, finished, deleted and unknown ids
// Q3  v1 `session.prompt` with `noReply` to a running, finished or unreachable child
// Q4  v1 `session.abort` on a running child and during a permission wait
// Q5  v1 `tool.execute.before` for `task`: `task_id`, caller, refusal, failed lookup
// Q6  v2 child-state signals and steering a running versus a settled child
//
// What this does not show: a live model's choices. The scripted model makes
// every call, so the file shows what the host does with them.

import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { createOpencodeClient } from '@opencode-ai/sdk/v2'

import { requireOpencodeAvailable } from '../../scripts/lib/opencode-availability.js'
import { createToolHookProbe } from '../helpers/connect-delegated-proof.js'
import {
  chatMessagesWithRole,
  createDispatchResponder,
  createGate,
  createIsolatedFixture,
  createOpencodeV2Client,
  createV1OrchestrationProbe,
  createV2AgentProbe,
  type DispatchModelOptions,
  type DispatchResponder,
  destroyIsolatedFixture,
  type Gate,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  type OpencodeV2Client,
  opencodeAvailabilityReason,
  type ProbeChatRequest,
  type ProgrammableModelServer,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROVIDER_ID,
  startOpencodeServer,
  startProgrammableModelServer,
  TARGET_OPENCODE_HOST,
  TIMEOUT_MS,
  toolCallTurn,
  type V1OrchestrationProbe,
  withScriptedProvider,
} from './fixtures/opencode-host.js'

const HOST = TARGET_OPENCODE_HOST

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping OpenCode orchestration probe in orchestration-probe.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

const MODEL_REF = {
  providerID: SCRIPTED_PROVIDER_ID,
  modelID: SCRIPTED_MODEL_ID,
} as const

/** Recorded evidence, printed so a run's log carries the observed values. */
function note(label: string, value: unknown): void {
  console.log(`ORCHESTRATION_PROBE ${label} ${JSON.stringify(value)}`)
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  what: string,
  timeoutMs = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await check()) return
    await Bun.sleep(100)
  }
  throw new Error(`timed out waiting for ${what}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// ── v1 ───────────────────────────────────────────────────────────────────────

type V1Client = ReturnType<typeof createOpencodeClient>

interface V1Host {
  baseUrl: string
  client: V1Client
  fixture: IsolatedFixture
  directory: string
  probe: V1OrchestrationProbe
  /** The scripted model every session of the host talks to. */
  model: ProgrammableModelServer
}

interface V1HostOptions {
  /** The scripted model; defaults to one that answers `OK` to every request. */
  model?: ProgrammableModelServer
  probe?: Parameters<typeof createV1OrchestrationProbe>[1]
  /** Merged over the base host config. */
  config?: Record<string, unknown>
  /** Marks the scripted model as a reasoning model, which gives it variants. */
  reasoning?: boolean
}

function v1Config(
  options: V1HostOptions,
  probe: V1OrchestrationProbe,
  modelUrl: string,
): string {
  const base = JSON.stringify({
    plugin: [probe.url],
    snapshot: false,
    formatter: false,
    lsp: false,
    share: 'disabled',
    model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
    permission: { bash: 'allow', edit: 'allow', read: 'allow' },
    ...options.config,
  })
  const withProvider = withScriptedProvider(base, modelUrl, 'v1')
  if (options.reasoning !== true) return withProvider
  const parsed = JSON.parse(withProvider) as {
    provider: Record<string, { models: Record<string, { reasoning: boolean }> }>
  }
  const model = parsed.provider[SCRIPTED_PROVIDER_ID]?.models[SCRIPTED_MODEL_ID]
  if (model === undefined) throw new Error('scripted model is not configured')
  model.reasoning = true
  return JSON.stringify(parsed)
}

async function withV1Host<T>(
  options: V1HostOptions,
  run: (host: V1Host) => Promise<T>,
): Promise<T> {
  const fixture = createIsolatedFixture()
  const model =
    options.model ?? startProgrammableModelServer(() => ({ text: 'OK' }))
  const probe = createV1OrchestrationProbe(fixture, options.probe)
  const server = await startOpencodeServer(
    fixture,
    v1Config(options, probe, model.url),
    undefined,
    'v1',
  )
  try {
    const directory = fs.realpathSync(fixture.projectDir)
    const client = createOpencodeClient({ baseUrl: server.url, directory })
    return await run({
      baseUrl: server.url,
      client,
      fixture,
      directory,
      probe,
      model,
    })
  } finally {
    await server.stop()
    model.stop()
    destroyIsolatedFixture(fixture)
  }
}

async function createSession(host: V1Host, title: string): Promise<string> {
  const created = await host.client.session.create({
    directory: host.directory,
    title,
  })
  if (created.data === undefined) {
    throw new Error(`session create failed: ${JSON.stringify(created.error)}`)
  }
  return created.data.id
}

/** Sends a prompt without waiting for the turn to finish. */
async function promptAsync(
  host: V1Host,
  sessionID: string,
  text: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const result = await host.client.session.promptAsync({
    sessionID,
    directory: host.directory,
    model: MODEL_REF,
    parts: [{ type: 'text', text }],
    ...extra,
  })
  if (result.error !== undefined) {
    throw new Error(`promptAsync failed: ${JSON.stringify(result.error)}`)
  }
}

async function childrenOf(host: V1Host, sessionID: string): Promise<string[]> {
  const result = await host.client.session.children({
    sessionID,
    directory: host.directory,
  })
  return (result.data ?? []).map((child) => child.id)
}

async function busyMap(host: V1Host): Promise<Record<string, unknown>> {
  const result = await host.client.session.status({ directory: host.directory })
  return (result.data ?? {}) as Record<string, unknown>
}

interface StoredMessage {
  id: string
  role: string
  agent?: string
  model?: { providerID?: string; modelID?: string; variant?: string }
  text: string
  info: Record<string, unknown>
  parts: Record<string, unknown>[]
}

async function storedMessages(
  host: V1Host,
  sessionID: string,
): Promise<StoredMessage[]> {
  const result = await host.client.session.messages({
    sessionID,
    directory: host.directory,
  })
  if (result.data === undefined) {
    throw new Error(`messages failed: ${JSON.stringify(result.error)}`)
  }
  return result.data.map((message) => {
    const info = message.info as unknown as Record<string, unknown>
    const parts = message.parts as unknown as Record<string, unknown>[]
    return {
      id: String(info.id),
      role: String(info.role),
      ...(typeof info.agent === 'string' && { agent: info.agent }),
      ...(isRecord(info.model) && { model: info.model }),
      text: parts
        .map((part) =>
          part.type === 'text' && typeof part.text === 'string'
            ? part.text
            : '',
        )
        .join(''),
      info,
      parts,
    }
  })
}

function requestText(body: ProbeChatRequest): string {
  return JSON.stringify(body.messages ?? [])
}

const PRIMARY_MARKER = 'PROBE-ORCHESTRATOR-PROMPT-MARKER'
const PROBE_PRIMARY = 'probe-orchestrator'

const probePrimaryAgent = {
  [PROBE_PRIMARY]: {
    mode: 'primary',
    description: 'Probe orchestrator',
    prompt: PRIMARY_MARKER,
  },
}

/** Prompts a fresh session without naming an agent and reports the agent the host chose. */
async function agentChosenForPlainPrompt(host: V1Host): Promise<{
  ok: boolean
  agent?: string
  error?: unknown
  systemSawMarker: boolean
}> {
  const sessionID = await createSession(host, 'default agent probe')
  const result = await host.client.session.prompt({
    sessionID,
    directory: host.directory,
    model: MODEL_REF,
    parts: [{ type: 'text', text: 'plain prompt' }],
  })
  const messages =
    result.error === undefined ? await storedMessages(host, sessionID) : []
  const user = messages.find((message) => message.role === 'user')
  const last = host.model.requests.at(-1)
  return {
    ok: result.error === undefined,
    ...(user?.agent !== undefined && { agent: user.agent }),
    ...(result.error !== undefined && { error: result.error }),
    systemSawMarker:
      last !== undefined &&
      chatMessagesWithRole(last, 'system').some((text) =>
        text.includes(PRIMARY_MARKER),
      ),
  }
}

// ── v1: one shared host for the dispatch probes ──────────────────────────────

const CHILD_MARKER = 'CHILD-BRIEF'
const WORKER = 'probe-worker'
const ASKER = 'probe-asker'
const WORKER_VARIANT = 'high'

/** Agents the shared host defines: a worker with a variant, and one whose shell use needs approval. */
const dispatchAgents = {
  [WORKER]: {
    mode: 'subagent',
    description: 'Probe worker',
    prompt: 'PROBE-WORKER-PROMPT',
    variant: WORKER_VARIANT,
  },
  [ASKER]: {
    mode: 'subagent',
    description: 'Probe asker',
    prompt: 'PROBE-ASKER-PROMPT',
    permission: { bash: 'ask' },
  },
}

function taskArgs(
  prompt: string,
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    description: 'probe child',
    prompt: `${CHILD_MARKER} ${prompt}`,
    subagent_type: WORKER,
    ...extra,
  }
}

interface SharedV1 {
  host: V1Host
  /** Installs the next test's script. */
  script(
    options: Omit<DispatchModelOptions, 'childMarker' | 'tool'>,
  ): DispatchResponder
  /** Gates a test opened or left closed; closed ones are opened at teardown. */
  gate(): Gate
  /** Aborts every busy session and opens every gate. */
  reset(): Promise<void>
  stop(): Promise<void>
}

async function startSharedV1(): Promise<SharedV1> {
  let active: DispatchResponder | undefined
  const gates: Gate[] = []
  const model = startProgrammableModelServer((body, index) =>
    active === undefined ? { text: 'OK' } : active.respond(body, index),
  )
  const fixture = createIsolatedFixture()
  const probe = createV1OrchestrationProbe(fixture, { agents: dispatchAgents })
  const server = await startOpencodeServer(
    fixture,
    v1Config({ reasoning: true }, probe, model.url),
    undefined,
    'v1',
  )
  const directory = fs.realpathSync(fixture.projectDir)
  const client = createOpencodeClient({ baseUrl: server.url, directory })
  const host: V1Host = {
    baseUrl: server.url,
    client,
    fixture,
    directory,
    probe,
    model,
  }
  const shared: SharedV1 = {
    host,
    script(options) {
      active = createDispatchResponder({
        childMarker: CHILD_MARKER,
        tool: 'task',
        ...options,
      })
      return active
    },
    gate() {
      const gate = createGate()
      gates.push(gate)
      return gate
    },
    async reset() {
      for (const gate of gates.splice(0)) gate.open()
      for (const id of Object.keys(await busyMap(host))) {
        await client.session.abort({ sessionID: id, directory })
      }
      await waitFor(
        async () => Object.keys(await busyMap(host)).length === 0,
        'every session to go idle',
      )
      probe.setRefusals({})
      active = undefined
    },
    async stop() {
      for (const gate of gates) gate.open()
      await server.stop()
      model.stop()
      destroyIsolatedFixture(fixture)
    },
  }
  return shared
}

/** The id of the one child of `parentID`, once it exists. */
async function awaitChild(host: V1Host, parentID: string): Promise<string> {
  let child: string | undefined
  await waitFor(async () => {
    child = (await childrenOf(host, parentID))[0]
    return child !== undefined
  }, `a child of ${parentID}`)
  return child as string
}

/** The text of the last assistant message of a session. */
async function lastAssistantText(host: V1Host, id: string): Promise<string> {
  const messages = await storedMessages(host, id)
  return (
    messages.filter((message) => message.role === 'assistant').at(-1)?.text ??
    ''
  )
}

async function awaitParentDone(
  host: V1Host,
  parentID: string,
  directive: string,
): Promise<void> {
  await waitFor(
    async () =>
      (await lastAssistantText(host, parentID)).includes(
        `PARENT-DONE ${directive}`,
      ),
    `${directive} parent to finish`,
    60_000,
  )
}

/** A child session's stored user messages carrying `text`. */
async function userMessagesWith(
  host: V1Host,
  id: string,
  text: string,
): Promise<StoredMessage[]> {
  return (await storedMessages(host, id)).filter(
    (message) => message.role === 'user' && message.text.includes(text),
  )
}

// A host's tests are defined only for that host, so a run on the other host
// reports no skips (the host-contract guard tolerates none outside its list).
if (HOST === 'v1') {
  describe.skipIf(!isOpencodeAvailable('v1'))(
    'OpenCode v1 orchestration probe',
    () => {
      describe('Q1 plugin-supplied primary agent', () => {
        test(
          'a plugin primary agent appears in the agent list as a non-native primary',
          async () => {
            await withV1Host(
              { probe: { agents: probePrimaryAgent } },
              async (host) => {
                const agents = await host.client.app.agents({
                  directory: host.directory,
                })
                const probe = agents.data?.find(
                  (agent) => agent.name === PROBE_PRIMARY,
                )
                note('Q1.v1.list', { mode: probe?.mode, native: probe?.native })
                expect(probe?.mode).toBe('primary')
                expect(probe?.native).toBe(false)
              },
            )
          },
          TIMEOUT_MS,
        )

        test(
          'with default_agent unset the planned rule makes the plugin primary agent the one a plain prompt runs',
          async () => {
            await withV1Host(
              {
                probe: {
                  agents: probePrimaryAgent,
                  defaultAgentRule: PROBE_PRIMARY,
                },
              },
              async (host) => {
                const chosen = await agentChosenForPlainPrompt(host)
                note('Q1.v1.unset', chosen)
                expect(host.probe.configEvents()).toEqual([
                  { type: 'config', defaultAfter: PROBE_PRIMARY },
                ])
                expect(chosen.ok).toBe(true)
                expect(chosen.agent).toBe(PROBE_PRIMARY)
                expect(chosen.systemSawMarker).toBe(true)
              },
            )
          },
          TIMEOUT_MS,
        )

        test(
          'control: with default_agent naming a subagent and no plugin override the host refuses a plain prompt',
          async () => {
            await withV1Host(
              {
                config: { default_agent: 'general' },
                probe: { agents: probePrimaryAgent },
              },
              async (host) => {
                const chosen = await agentChosenForPlainPrompt(host)
                note('Q1.v1.subagent-control', chosen)
                expect(chosen.agent).not.toBe(PROBE_PRIMARY)
                expect(chosen.systemSawMarker).toBe(false)
              },
            )
          },
          TIMEOUT_MS,
        )

        test(
          'with default_agent naming a subagent the planned rule replaces it with the plugin primary agent',
          async () => {
            await withV1Host(
              {
                config: { default_agent: 'general' },
                probe: {
                  agents: probePrimaryAgent,
                  defaultAgentRule: PROBE_PRIMARY,
                },
              },
              async (host) => {
                const chosen = await agentChosenForPlainPrompt(host)
                note('Q1.v1.subagent', chosen)
                expect(host.probe.configEvents()).toEqual([
                  {
                    type: 'config',
                    defaultBefore: 'general',
                    defaultAfter: PROBE_PRIMARY,
                  },
                ])
                expect(chosen.ok).toBe(true)
                expect(chosen.agent).toBe(PROBE_PRIMARY)
                expect(chosen.systemSawMarker).toBe(true)
              },
            )
          },
          TIMEOUT_MS,
        )

        test(
          'with default_agent naming a primary agent the planned rule leaves it, and the plugin agent stays listed',
          async () => {
            await withV1Host(
              {
                config: { default_agent: 'plan' },
                probe: {
                  agents: probePrimaryAgent,
                  defaultAgentRule: PROBE_PRIMARY,
                },
              },
              async (host) => {
                const chosen = await agentChosenForPlainPrompt(host)
                const agents = await host.client.app.agents({
                  directory: host.directory,
                })
                note('Q1.v1.primary', chosen)
                expect(host.probe.configEvents()).toEqual([
                  {
                    type: 'config',
                    defaultBefore: 'plan',
                    defaultAfter: 'plan',
                  },
                ])
                expect(chosen.ok).toBe(true)
                expect(chosen.agent).toBe('plan')
                expect(chosen.systemSawMarker).toBe(false)
                expect(
                  agents.data?.some((agent) => agent.name === PROBE_PRIMARY),
                ).toBe(true)
              },
            )
          },
          TIMEOUT_MS,
        )
      })

      describe('child-session probes on one shared host', () => {
        let shared: SharedV1
        let host: V1Host

        beforeAll(async () => {
          shared = await startSharedV1()
          host = shared.host
        }, TIMEOUT_MS)

        afterEach(async () => {
          await shared.reset()
        })

        afterAll(async () => {
          await shared.stop()
        }, TIMEOUT_MS)

        /** Dispatches one gated child from a fresh parent and returns the ids once the child's request is held. */
        async function dispatchHeldChild(
          directive: string,
          gate: Gate,
          child: DispatchModelOptions['child'],
          agent = WORKER,
        ): Promise<{
          script: DispatchResponder
          parentID: string
          childID: string
        }> {
          const script = shared.script({
            directives: {
              [directive]: [
                () => taskArgs(directive, { subagent_type: agent }),
              ],
            },
            child: (round, body) => gate.opened.then(() => child(round, body)),
          })
          const parentID = await createSession(host, directive)
          await promptAsync(host, parentID, directive)
          const childID = await awaitChild(host, parentID)
          await waitFor(
            () => script.childRequests.length >= 1,
            'the child request to reach the model',
          )
          return { script, parentID, childID }
        }

        describe('Q2 session.status', () => {
          test(
            'a running child and its parent read busy',
            async () => {
              const gate = shared.gate()
              const { parentID, childID } = await dispatchHeldChild(
                '@@Q2-BUSY',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              const status = await busyMap(host)
              note('Q2.v1.busy', status)
              expect(status[childID]).toEqual({ type: 'busy' })
              expect(status[parentID]).toEqual({ type: 'busy' })
            },
            TIMEOUT_MS,
          )

          test(
            'a child whose provider call fails with a retryable error reads retry with an attempt and a next time',
            async () => {
              const gate = shared.gate()
              gate.open()
              const { childID } = await dispatchHeldChild(
                '@@Q2-RETRY',
                gate,
                () => ({
                  httpError: {
                    status: 503,
                    headers: { 'retry-after-ms': '60000' },
                  },
                }),
              )
              const entryOf = async () =>
                (await busyMap(host))[childID] as { type?: string } | undefined
              await waitFor(
                async () => (await entryOf())?.type === 'retry',
                'the child to read retry',
              )
              const entry = (await busyMap(host))[childID]
              note('Q2.v1.retry', entry)
              expect(entry).toMatchObject({ type: 'retry', attempt: 1 })
              expect(typeof (entry as { next: unknown }).next).toBe('number')
            },
            TIMEOUT_MS,
          )

          test(
            'a finished child and its parent have no entry, and the child is still readable',
            async () => {
              const gate = shared.gate()
              const { parentID, childID } = await dispatchHeldChild(
                '@@Q2-DONE',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              gate.open()
              await awaitParentDone(host, parentID, '@@Q2-DONE')
              await waitFor(
                async () => Object.keys(await busyMap(host)).length === 0,
                'idle',
              )
              const status = await busyMap(host)
              const got = await host.client.session.get({
                sessionID: childID,
                directory: host.directory,
              })
              note('Q2.v1.finished', { status, found: got.data !== undefined })
              expect(status[childID]).toBeUndefined()
              expect(status[parentID]).toBeUndefined()
              expect(got.data?.parentID).toBe(parentID)
            },
            TIMEOUT_MS,
          )

          test(
            'a deleted child and an id that never existed have no entry, and session.get refuses both',
            async () => {
              const gate = shared.gate()
              const { parentID, childID } = await dispatchHeldChild(
                '@@Q2-DELETED',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              gate.open()
              await awaitParentDone(host, parentID, '@@Q2-DELETED')
              const removed = await host.client.session.delete({
                sessionID: childID,
                directory: host.directory,
              })
              const unknownID = 'ses_0000000000000000000000000'
              const deleted = await host.client.session.get({
                sessionID: childID,
                directory: host.directory,
              })
              const unknown = await host.client.session.get({
                sessionID: unknownID,
                directory: host.directory,
              })
              const status = await busyMap(host)
              note('Q2.v1.absent', {
                removed: removed.data,
                deletedStatus: deleted.response.status,
                unknownStatus: unknown.response.status,
              })
              expect(removed.data).toBe(true)
              expect(status[childID]).toBeUndefined()
              expect(status[unknownID]).toBeUndefined()
              expect(deleted.data).toBeUndefined()
              expect(unknown.data).toBeUndefined()
              expect(deleted.response.status).toBe(404)
              expect(unknown.response.status).toBe(404)
            },
            TIMEOUT_MS,
          )
        })

        /** Stores a message in `sessionID` without asking for a reply. */
        async function storeMessage(
          sessionID: string,
          text: string,
          extra: Record<string, unknown> = {},
          client: V1Client = host.client,
        ) {
          return client.session.prompt({
            sessionID,
            directory: host.directory,
            noReply: true,
            parts: [{ type: 'text', text }],
            ...extra,
          })
        }

        describe('Q3 session.prompt with noReply to a child', () => {
          const readTarget = () => path.join(host.directory, 'package.json')

          /**
           * A child that holds its first model call, stores `text` in it while it
           * is held, then lets the call answer: with a tool call (so a second
           * round must follow) or with a final answer.
           */
          async function storeWhileRunning(
            directive: string,
            text: string,
            first: 'tool' | 'stop',
            extra: Record<string, unknown> = {},
          ) {
            const gate = shared.gate()
            const { script, parentID, childID } = await dispatchHeldChild(
              directive,
              gate,
              (round) =>
                round === 1 && first === 'tool'
                  ? toolCallTurn('child-read', 'read', {
                      filePath: readTarget(),
                    })
                  : { text: `CHILD-ROUND-${round}-STOP` },
            )
            const stored = await storeMessage(childID, text, extra)
            const during = {
              childRequests: script.childRequests.length,
              status: (await busyMap(host))[childID],
            }
            gate.open()
            await awaitParentDone(host, parentID, directive)
            await Bun.sleep(1_000)
            return { script, parentID, childID, stored, during }
          }

          test(
            'a message stored while the child runs a tool round is consumed by its next round, not by the generation in flight',
            async () => {
              const run = await storeWhileRunning(
                '@@Q3-TOOL',
                'STEER-TOOL-MARKER',
                'tool',
              )
              const [first, second] = run.script.childRequests
              note('Q3.v1.tool-round', {
                stored: run.stored.response.status,
                during: run.during,
                requests: run.script.childRequests.length,
                firstHasIt: requestText(first ?? {}).includes(
                  'STEER-TOOL-MARKER',
                ),
                secondHasIt: requestText(second ?? {}).includes(
                  'STEER-TOOL-MARKER',
                ),
              })
              expect(run.stored.response.status).toBe(200)
              expect(run.during).toEqual({
                childRequests: 1,
                status: { type: 'busy' },
              })
              expect(requestText(first ?? {})).not.toContain(
                'STEER-TOOL-MARKER',
              )
              expect(run.script.childRequests.length).toBeGreaterThanOrEqual(2)
              expect(requestText(second ?? {})).toContain('STEER-TOOL-MARKER')
            },
            TIMEOUT_MS,
          )

          test(
            'a message stored while the child runs its last round is consumed by a further round the host starts',
            async () => {
              const run = await storeWhileRunning(
                '@@Q3-STOP',
                'STEER-STOP-MARKER',
                'stop',
              )
              const [first, second] = run.script.childRequests
              note('Q3.v1.final-round', {
                requests: run.script.childRequests.length,
                firstHasIt: requestText(first ?? {}).includes(
                  'STEER-STOP-MARKER',
                ),
                secondHasIt: requestText(second ?? {}).includes(
                  'STEER-STOP-MARKER',
                ),
              })
              expect(requestText(first ?? {})).not.toContain(
                'STEER-STOP-MARKER',
              )
              expect(run.script.childRequests.length).toBeGreaterThanOrEqual(2)
              expect(requestText(second ?? {})).toContain('STEER-STOP-MARKER')
            },
            TIMEOUT_MS,
          )

          test(
            'a stored message without agent, model or variant takes the default agent and the last model, and the child agent variant never applies',
            async () => {
              const run = await storeWhileRunning(
                '@@Q3-DEFAULTS',
                'STEER-DEFAULTS-MARKER',
                'tool',
              )
              const messages = await storedMessages(host, run.childID)
              const users = messages.filter(
                (message) => message.role === 'user',
              )
              const brief = users.find((message) =>
                message.text.includes(CHILD_MARKER),
              )
              const steer = users.find((message) =>
                message.text.includes('STEER-DEFAULTS-MARKER'),
              )
              note('Q3.v1.defaults', {
                brief: { agent: brief?.agent, model: brief?.model },
                steer: { agent: steer?.agent, model: steer?.model },
              })
              // The host's task dispatch does not apply the agent's configured
              // variant to the child's own first message either.
              expect(brief?.agent).toBe(WORKER)
              expect(brief?.model?.variant).toBeUndefined()
              // The default agent, not the child's: the message would run the
              // child's next round as `build`.
              expect(steer?.agent).toBe('build')
              expect(steer?.model).toEqual(brief?.model ?? {})
            },
            TIMEOUT_MS,
          )

          test(
            'a stored message that names agent, model and variant is stored exactly as named',
            async () => {
              const run = await storeWhileRunning(
                '@@Q3-EXPLICIT',
                'STEER-EXPLICIT-MARKER',
                'tool',
                {
                  agent: WORKER,
                  model: MODEL_REF,
                  variant: WORKER_VARIANT,
                },
              )
              const messages = await storedMessages(host, run.childID)
              const users = messages.filter(
                (message) => message.role === 'user',
              )
              const brief = users.find((message) =>
                message.text.includes(CHILD_MARKER),
              )
              const steer = users.find((message) =>
                message.text.includes('STEER-EXPLICIT-MARKER'),
              )
              note('Q3.v1.explicit', {
                brief: { agent: brief?.agent, model: brief?.model },
                steer: { agent: steer?.agent, model: steer?.model },
              })
              expect(steer?.agent).toBe(WORKER)
              expect(steer?.model).toEqual({
                ...MODEL_REF,
                variant: WORKER_VARIANT,
              })
            },
            TIMEOUT_MS,
          )

          test(
            'a later stored message without a variant does not inherit one from the child history',
            async () => {
              const gate = shared.gate()
              gate.open()
              const { parentID, childID } = await dispatchHeldChild(
                '@@Q3-VARIANT',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              await awaitParentDone(host, parentID, '@@Q3-VARIANT')
              await storeMessage(childID, 'VARIANT-SET-MARKER', {
                agent: WORKER,
                model: MODEL_REF,
                variant: WORKER_VARIANT,
              })
              await storeMessage(childID, 'VARIANT-LATER-MARKER')
              const users = (await storedMessages(host, childID)).filter(
                (message) => message.role === 'user',
              )
              const named = users.find((message) =>
                message.text.includes('VARIANT-SET-MARKER'),
              )
              const later = users.find((message) =>
                message.text.includes('VARIANT-LATER-MARKER'),
              )
              note('Q3.v1.variant-history', {
                named: named?.model,
                later: { agent: later?.agent, model: later?.model },
              })
              expect(named?.model?.variant).toBe(WORKER_VARIANT)
              expect(later?.model?.variant).toBeUndefined()
              expect(later?.model?.modelID).toBe(MODEL_REF.modelID)
              expect(later?.agent).toBe('build')
            },
            TIMEOUT_MS,
          )

          test(
            'a message stored in a finished child starts no run and waits for the next prompt',
            async () => {
              const gate = shared.gate()
              const { script, parentID, childID } = await dispatchHeldChild(
                '@@Q3-FINISHED',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              gate.open()
              await awaitParentDone(host, parentID, '@@Q3-FINISHED')
              const before = host.model.requests.length
              const stored = await storeMessage(
                childID,
                'STEER-FINISHED-MARKER',
              )
              await Bun.sleep(1_500)
              const afterStore = {
                requests: host.model.requests.length,
                status: (await busyMap(host))[childID],
                messages: (
                  await userMessagesWith(host, childID, 'STEER-FINISHED')
                ).length,
              }
              await promptAsync(host, childID, 'FOLLOW-UP', {
                agent: WORKER,
              })
              await waitFor(
                () => script.childRequests.length >= 2,
                'the follow-up to reach the model',
              )
              note('Q3.v1.finished', {
                stored: stored.response.status,
                afterStore,
                followUpHasIt: requestText(
                  script.childRequests[1] ?? {},
                ).includes('STEER-FINISHED-MARKER'),
              })
              expect(stored.response.status).toBe(200)
              expect(afterStore).toEqual({
                requests: before,
                status: undefined,
                messages: 1,
              })
              expect(requestText(script.childRequests[1] ?? {})).toContain(
                'STEER-FINISHED-MARKER',
              )
            },
            TIMEOUT_MS,
          )

          test(
            'a request that times out on the caller side may still have stored the message, and a resend stores a second copy',
            async () => {
              const gate = shared.gate()
              const { parentID, childID } = await dispatchHeldChild(
                '@@Q3-TIMEOUT',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              gate.open()
              await awaitParentDone(host, parentID, '@@Q3-TIMEOUT')
              // A transport that sends the request and then reports a timeout
              // before any answer is read: the caller cannot tell stored from lost.
              const lostAnswerFetch = Object.assign(
                async (
                  input: Parameters<typeof fetch>[0],
                  init?: Parameters<typeof fetch>[1],
                ): Promise<Response> => {
                  void fetch(input, init).catch(() => undefined)
                  throw new DOMException(
                    'The operation timed out.',
                    'TimeoutError',
                  )
                },
                { preconnect: fetch.preconnect },
              )
              const lostAnswer = createOpencodeClient({
                baseUrl: host.baseUrl,
                directory: host.directory,
                fetch: lostAnswerFetch,
              })
              const lost = await storeMessage(
                childID,
                'STEER-TIMEOUT-MARKER',
                {},
                lostAnswer,
              )
              await waitFor(
                async () =>
                  (await userMessagesWith(host, childID, 'STEER-TIMEOUT'))
                    .length >= 1,
                'the timed-out message to be stored',
              )
              const afterTimeout = (
                await userMessagesWith(host, childID, 'STEER-TIMEOUT')
              ).length
              await storeMessage(childID, 'STEER-TIMEOUT-MARKER')
              const afterResend = (
                await userMessagesWith(host, childID, 'STEER-TIMEOUT')
              ).length
              note('Q3.v1.timeout', {
                data: lost.data !== undefined,
                error: String(lost.error),
                afterTimeout,
                afterResend,
              })
              expect(lost.data).toBeUndefined()
              expect(lost.error).toBeDefined()
              expect(afterTimeout).toBe(1)
              expect(afterResend).toBe(2)
            },
            TIMEOUT_MS,
          )
        })

        describe('Q4 session.abort', () => {
          interface PendingPermission {
            id: string
            sessionID: string
            permission: string
          }

          async function pendingPermissions(): Promise<PendingPermission[]> {
            const result = await host.client.permission.list({
              directory: host.directory,
            })
            return (result.data ?? []) as unknown as PendingPermission[]
          }

          /** The stored tool part for `callID` in a session, if any. */
          async function toolPart(
            sessionID: string,
            callID: string,
          ): Promise<Record<string, unknown> | undefined> {
            for (const message of await storedMessages(host, sessionID)) {
              const part = message.parts.find(
                (candidate) =>
                  candidate.type === 'tool' && candidate.callID === callID,
              )
              if (part !== undefined) return part
            }
            return undefined
          }

          test(
            'aborting a running child cancels its model call and clears its status, and the parent goes on',
            async () => {
              const gate = shared.gate()
              const { script, parentID, childID } = await dispatchHeldChild(
                '@@Q4-RUNNING',
                gate,
                () => ({ text: 'CHILD-DONE' }),
              )
              const aborted = await host.client.session.abort({
                sessionID: childID,
                directory: host.directory,
              })
              await waitFor(
                async () => (await busyMap(host))[childID] === undefined,
                'the child to leave the status map',
              )
              const requestIndex = script.childRequestIndexes[0] as number
              await waitFor(
                () => host.model.abortedRequests.has(requestIndex),
                'the held model request to be cancelled',
              )
              await waitFor(
                async () => (await busyMap(host))[parentID] === undefined,
                'the parent to settle',
                60_000,
              )
              const childLast = (await storedMessages(host, childID))
                .filter((message) => message.role === 'assistant')
                .at(-1)
              const parentText = await lastAssistantText(host, parentID)
              note('Q4.v1.running', {
                aborted: aborted.data,
                childError: childLast?.info.error,
                childRequests: script.childRequests.length,
                parentText,
              })
              expect(aborted.data).toBe(true)
              expect(childLast?.info.error).toMatchObject({
                name: 'MessageAbortedError',
              })
              expect(script.childRequests).toHaveLength(1)
            },
            TIMEOUT_MS,
          )

          for (const reply of ['once', 'reject'] as const) {
            test(
              `aborting a child during a permission wait leaves the request pending, and ${reply === 'once' ? 'a late once does not complete the tool call' : 'a late reject runs nothing'}`,
              async () => {
                // The host is shared by every test in this describe and so is
                // its project directory: a marker an earlier test left behind
                // would read as this test's. Each test gets its own file.
                const marker = path.join(
                  host.directory,
                  `late-mutation-${reply}.txt`,
                )
                fs.rmSync(marker, { force: true })
                const gate = shared.gate()
                gate.open()
                const { script, childID } = await dispatchHeldChild(
                  '@@Q4-PERMISSION',
                  gate,
                  (round) =>
                    round === 1
                      ? toolCallTurn('child-bash', 'bash', {
                          command: `printf late > ${JSON.stringify(marker)}`,
                          description: 'Write the late marker',
                        })
                      : { text: 'CHILD-DONE-AFTER-APPROVAL' },
                  ASKER,
                )
                await waitFor(
                  async () =>
                    (await pendingPermissions()).some(
                      (entry) => entry.sessionID === childID,
                    ),
                  'the child permission request to be pending',
                )
                const pending = (await pendingPermissions()).filter(
                  (entry) => entry.sessionID === childID,
                )
                const statusWhileWaiting = (await busyMap(host))[childID]
                const aborted = await host.client.session.abort({
                  sessionID: childID,
                  directory: host.directory,
                })
                await waitFor(
                  async () => (await busyMap(host))[childID] === undefined,
                  'the child to leave the status map',
                )
                const pendingAfter = (await pendingPermissions()).filter(
                  (entry) => entry.sessionID === childID,
                )
                const late = await host.client.permission.reply({
                  requestID: pending[0]?.id ?? 'missing',
                  directory: host.directory,
                  reply,
                })
                await Bun.sleep(1_500)
                const pendingAfterReply = (await pendingPermissions()).filter(
                  (entry) => entry.sessionID === childID,
                )
                const part = await toolPart(childID, 'child-bash')
                note(`Q4.v1.permission-${reply}`, {
                  pending,
                  statusWhileWaiting,
                  aborted: aborted.data,
                  pendingAfter,
                  late: { data: late.data, status: late.response.status },
                  markerExists: fs.existsSync(marker),
                  toolState: isRecord(part?.state)
                    ? part.state.status
                    : undefined,
                  childRequests: script.childRequests.length,
                  pendingAfterReply: pendingAfterReply.length,
                  statusAfter: (await busyMap(host))[childID],
                })
                expect(pending).toHaveLength(1)
                expect(pending[0]?.permission).toBe('bash')
                expect(statusWhileWaiting).toEqual({ type: 'busy' })
                expect(aborted.data).toBe(true)
                // The abort leaves the request pending: a client that shows it
                // still shows a prompt for a tool that will never run.
                expect(pendingAfter.map((entry) => entry.id)).toEqual(
                  pending.map((entry) => entry.id),
                )
                expect(late.data).toBe(true)
                expect(pendingAfterReply).toEqual([])
                // What the host guarantees differs by reply. A reject fails the
                // permission wait, so the command is never spawned: the marker
                // cannot exist. A late once succeeds the wait on a tool call
                // whose session was already aborted. The pinned shell tool
                // spawns the process before it checks the abort signal, so the
                // command can start and finish before the kill (observed on
                // Linux CI, not on macOS). Only a reject is a guarantee that
                // nothing ran, and that is what a cancel relies on.
                if (reply === 'reject') {
                  expect(fs.existsSync(marker)).toBe(false)
                }
                expect(isRecord(part?.state) ? part.state.status : '').not.toBe(
                  'completed',
                )
                expect(script.childRequests).toHaveLength(1)
                expect((await busyMap(host))[childID]).toBeUndefined()
              },
              TIMEOUT_MS,
            )
          }
        })

        describe('Q5 tool.execute.before for task', () => {
          function taskEvents(sessionID: string) {
            return host.probe
              .events()
              .filter(
                (event) =>
                  event.tool === 'task' && event.sessionID === sessionID,
              )
          }

          function resumeScript(directive: string) {
            return shared.script({
              directives: {
                [directive]: [
                  () => taskArgs(`${directive} first`),
                  ({ childIds }) =>
                    taskArgs(`${directive} second`, { task_id: childIds[0] }),
                ],
              },
              child: (round) => ({ text: `CHILD-ANSWER-${round}` }),
            })
          }

          test(
            'the hook sees the task_id and the calling session, and can read the target parentID',
            async () => {
              const script = resumeScript('@@Q5-SEES')
              const parentID = await createSession(host, 'q5 sees')
              await promptAsync(host, parentID, '@@Q5-SEES')
              await awaitParentDone(host, parentID, '@@Q5-SEES')
              const childID = await awaitChild(host, parentID)
              const [dispatch, resume] = taskEvents(parentID)
              note('Q5.v1.sees', { dispatch, resume })
              expect(dispatch?.args.task_id).toBeUndefined()
              expect(resume?.args.task_id).toBe(childID)
              expect(resume?.sessionID).toBe(parentID)
              expect(resume?.callID).toEqual(expect.any(String))
              expect(resume?.lookup).toEqual({ found: true, parentID })
              // The native resume continued the same child, with its history.
              expect(await childrenOf(host, parentID)).toEqual([childID])
              expect(script.childRequests).toHaveLength(2)
              expect(requestText(script.childRequests[1] ?? {})).toContain(
                'CHILD-ANSWER-1',
              )
            },
            TIMEOUT_MS,
          )

          test(
            'a throw in the hook refuses the resume: the model sees the error and no child runs',
            async () => {
              host.probe.setRefusals({ allTaskResumes: true })
              const script = resumeScript('@@Q5-REFUSE')
              const parentID = await createSession(host, 'q5 refuse')
              await promptAsync(host, parentID, '@@Q5-REFUSE')
              await awaitParentDone(host, parentID, '@@Q5-REFUSE')
              const childID = await awaitChild(host, parentID)
              const last = script.parentRequests.at(-1)
              const toolResults = chatMessagesWithRole(last ?? {}, 'tool')
              note('Q5.v1.refuse', {
                toolResults: toolResults.map((text) => text.slice(0, 160)),
                children: (await childrenOf(host, parentID)).length,
                childRequests: script.childRequests.length,
              })
              expect(toolResults.at(-1)).toContain('PROBE-REFUSED-RESUME')
              expect(await childrenOf(host, parentID)).toEqual([childID])
              expect(script.childRequests).toHaveLength(1)
              expect(
                await userMessagesWith(host, childID, '@@Q5-REFUSE second'),
              ).toEqual([])
            },
            TIMEOUT_MS,
          )

          test(
            'a task_id the host cannot find starts a new child instead of failing, whether it is well formed or not',
            async () => {
              const script = shared.script({
                directives: {
                  '@@Q5-LOOKUP': [
                    () => taskArgs('@@Q5-LOOKUP first'),
                    () =>
                      taskArgs('@@Q5-LOOKUP unknown', {
                        task_id: 'ses_0000000000000000000000000',
                      }),
                    () =>
                      taskArgs('@@Q5-LOOKUP malformed', {
                        task_id: 'not-a-session-id',
                      }),
                  ],
                },
                child: (round) => ({ text: `CHILD-ANSWER-${round}` }),
              })
              const parentID = await createSession(host, 'q5 lookup')
              await promptAsync(host, parentID, '@@Q5-LOOKUP')
              await awaitParentDone(host, parentID, '@@Q5-LOOKUP')
              const children = await childrenOf(host, parentID)
              const events = taskEvents(parentID)
              const results = chatMessagesWithRole(
                script.parentRequests.at(-1) ?? {},
                'tool',
              ).map((text) =>
                text.replaceAll(/ses_[A-Za-z0-9]+/g, 'ses_*').slice(0, 300),
              )
              note('Q5.v1.lookup', {
                results,
                children: children.length,
                lookups: events.map((event) => event.lookup),
                childRequests: script.childRequests.length,
              })
              expect(events[1]?.lookup?.found).toBe(false)
              expect(events[2]?.lookup?.found).toBe(false)
              // A well-formed id that names nothing quietly starts a new child
              // and hands the parent that child's id; a malformed id is an error
              // and starts nothing.
              expect(children).toHaveLength(2)
              expect(children).not.toContain('ses_0000000000000000000000000')
              expect(script.childRequests).toHaveLength(2)
              expect(results[1]).toContain('state="completed"')
              expect(results[1]).toContain('CHILD-ANSWER-2')
              expect(results[2]).toContain(
                'Expected a string starting with "ses"',
              )
            },
            TIMEOUT_MS,
          )

          test(
            'a session that did not dispatch a child can resume it through task_id, and the hook sees the owner differ',
            async () => {
              const script = shared.script({
                directives: {
                  '@@Q5-OWNER': [() => taskArgs('@@Q5-OWNER first')],
                  '@@Q5-STRANGER': [
                    ({ childIds }) =>
                      taskArgs('@@Q5-STRANGER hijack', {
                        task_id: childIds[0],
                      }),
                  ],
                },
                child: (round) => ({ text: `CHILD-ANSWER-${round}` }),
              })
              const ownerID = await createSession(host, 'q5 owner')
              await promptAsync(host, ownerID, '@@Q5-OWNER')
              await awaitParentDone(host, ownerID, '@@Q5-OWNER')
              const childID = await awaitChild(host, ownerID)
              const strangerID = await createSession(host, 'q5 stranger')
              await promptAsync(host, strangerID, '@@Q5-STRANGER')
              await awaitParentDone(host, strangerID, '@@Q5-STRANGER')
              const [event] = taskEvents(strangerID)
              const child = await host.client.session.get({
                sessionID: childID,
                directory: host.directory,
              })
              note('Q5.v1.stranger', {
                event,
                childParent: child.data?.parentID,
                strangerChildren: (await childrenOf(host, strangerID)).length,
                childRequests: script.childRequests.length,
              })
              expect(event?.sessionID).toBe(strangerID)
              expect(event?.args.task_id).toBe(childID)
              expect(event?.lookup).toEqual({ found: true, parentID: ownerID })
              // Nothing in the host refuses it: the stranger's prompt ran in the
              // owner's child, which still belongs to the owner.
              expect(
                await userMessagesWith(host, childID, '@@Q5-STRANGER hijack'),
              ).toHaveLength(1)
              expect(child.data?.parentID).toBe(ownerID)
              expect(await childrenOf(host, strangerID)).toEqual([])
            },
            TIMEOUT_MS,
          )
        })
      })
    },
  )
}

// ── v2 ───────────────────────────────────────────────────────────────────────

const V2_PRIMARY_MARKER = 'V2-PROBE-ORCHESTRATOR-PROMPT-MARKER'
const V2_WORKER = 'probe-worker-v2'
const v2Agents = {
  [PROBE_PRIMARY]: { mode: 'primary', system: V2_PRIMARY_MARKER },
  [V2_WORKER]: { mode: 'subagent', system: 'V2-PROBE-WORKER-PROMPT' },
} as const

interface V2Host {
  client: OpencodeV2Client
  fixture: IsolatedFixture
  directory: string
  model: ProgrammableModelServer
  agentProbe: ReturnType<typeof createV2AgentProbe>
  hookProbe: ReturnType<typeof createToolHookProbe>
}

interface V2HostOptions {
  model?: ProgrammableModelServer
  defaultAgent?: string
  /** Merged over the base host config. */
  config?: Record<string, unknown>
}

async function startV2(options: V2HostOptions): Promise<{
  host: V2Host
  stop(): Promise<void>
}> {
  const fixture = createIsolatedFixture()
  const model =
    options.model ?? startProgrammableModelServer(() => ({ text: 'OK' }))
  const agentProbe = createV2AgentProbe(fixture, {
    agents: v2Agents,
    ...(options.defaultAgent !== undefined && {
      defaultAgent: options.defaultAgent,
    }),
  })
  const hookProbe = createToolHookProbe(fixture.tempRoot, {
    blockPrefixes: [],
  })
  const configContent = withScriptedProvider(
    JSON.stringify({
      plugins: [agentProbe.spec, hookProbe.spec],
      ...options.config,
    }),
    model.url,
    'v2',
  )
  const server = await startOpencodeServer(
    fixture,
    configContent,
    undefined,
    'v2',
  )
  const client = await createOpencodeV2Client(server)
  return {
    host: {
      client,
      fixture,
      directory: fixture.projectDir,
      model,
      agentProbe,
      hookProbe,
    },
    async stop() {
      await server.stop()
      model.stop()
      destroyIsolatedFixture(fixture)
    },
  }
}

async function withV2Host<T>(
  options: V2HostOptions,
  run: (host: V2Host) => Promise<T>,
): Promise<T> {
  const started = await startV2(options)
  try {
    return await run(started.host)
  } finally {
    await started.stop()
  }
}

const V2_MODEL = { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID }

async function v2Session(host: V2Host, agent?: string) {
  return host.client.session.create({
    location: { directory: host.directory },
    ...(agent !== undefined && { agent }),
    model: V2_MODEL,
  })
}

/** Runs a plain prompt in a session that names no agent and reports what the host chose. */
async function v2PlainPrompt(host: V2Host) {
  await host.client.provider.list({ location: { directory: host.directory } })
  const session = await host.client.session.create({
    location: { directory: host.directory },
    model: V2_MODEL,
  })
  await host.client.session.prompt({
    sessionID: session.id,
    text: 'plain prompt',
  })
  await host.client.session.wait({ sessionID: session.id })
  const info = await host.client.session.get({ sessionID: session.id })
  const context = await host.client.session.context({ sessionID: session.id })
  const last = host.model.requests.at(-1)
  return {
    created: session.agent,
    info: info.agent,
    agent: context
      .filter((message) => message.type === 'assistant')
      .map((message) => (message as { agent?: string }).agent)
      .at(-1),
    systemSawMarker:
      last !== undefined &&
      chatMessagesWithRole(last, 'system').some((text) =>
        text.includes(V2_PRIMARY_MARKER),
      ),
  }
}

if (HOST === 'v2') {
  describe.skipIf(!isOpencodeAvailable('v2'))(
    'OpenCode v2 orchestration probe',
    () => {
      describe('Q1 plugin-supplied primary agent', () => {
        test(
          'a plugin primary agent appears in the agent list as a primary',
          async () => {
            await withV2Host({}, async (host) => {
              const location = { directory: host.directory }
              await host.client.provider.list({ location })
              const listed = await host.client.agent.list({ location })
              const probe = listed.data.find(
                (agent) => String(agent.id) === PROBE_PRIMARY,
              )
              note('Q1.v2.list', {
                listed: listed.data.map((agent) => [agent.id, agent.mode]),
                mode: probe?.mode,
                transforms: host.agentProbe.transforms(),
              })
              expect(probe?.mode).toBe('primary')
            })
          },
          TIMEOUT_MS,
        )

        test(
          'with no default named anywhere a plain prompt does not run the plugin primary agent',
          async () => {
            await withV2Host({}, async (host) => {
              const chosen = await v2PlainPrompt(host)
              note('Q1.v2.none', chosen)
              expect(chosen.agent).toBe('build')
              expect(chosen.systemSawMarker).toBe(false)
            })
          },
          TIMEOUT_MS,
        )

        test(
          'with default_agent unset the plugin names its primary agent the default and a plain prompt runs it',
          async () => {
            await withV2Host({ defaultAgent: PROBE_PRIMARY }, async (host) => {
              const chosen = await v2PlainPrompt(host)
              note('Q1.v2.unset', chosen)
              expect(chosen.agent).toBe(PROBE_PRIMARY)
              expect(chosen.systemSawMarker).toBe(true)
            })
          },
          TIMEOUT_MS,
        )

        test(
          'control: a default_agent in the user config that names a subagent, with no plugin default, runs build',
          async () => {
            await withV2Host(
              { config: { default_agent: V2_WORKER } },
              async (host) => {
                const chosen = await v2PlainPrompt(host)
                note('Q1.v2.subagent-control', chosen)
                expect(chosen.agent).toBe('build')
              },
            )
          },
          TIMEOUT_MS,
        )

        test(
          'a default_agent in the user config that names a subagent overrides the plugin default',
          async () => {
            await withV2Host(
              {
                defaultAgent: PROBE_PRIMARY,
                config: { default_agent: V2_WORKER },
              },
              async (host) => {
                const chosen = await v2PlainPrompt(host)
                note('Q1.v2.subagent', chosen)
                expect(chosen.agent).toBe('build')
                expect(chosen.systemSawMarker).toBe(false)
              },
            )
          },
          TIMEOUT_MS,
        )

        test(
          'a default_agent in the user config that names a primary agent overrides the plugin default',
          async () => {
            await withV2Host(
              {
                defaultAgent: PROBE_PRIMARY,
                config: { default_agent: 'plan' },
              },
              async (host) => {
                const chosen = await v2PlainPrompt(host)
                note('Q1.v2.primary', chosen)
                expect(chosen.agent).toBe('plan')
                expect(chosen.systemSawMarker).toBe(false)
              },
            )
          },
          TIMEOUT_MS,
        )

        describe('Q6 child-state signals and steering', () => {
          let started: Awaited<ReturnType<typeof startV2>>
          let host: V2Host
          let active: DispatchResponder | undefined
          const gates: Gate[] = []

          beforeAll(async () => {
            const model = startProgrammableModelServer((body, index) =>
              active === undefined
                ? { text: 'OK' }
                : active.respond(body, index),
            )
            started = await startV2({ model })
            host = started.host
          }, TIMEOUT_MS)

          afterEach(async () => {
            for (const gate of gates.splice(0)) gate.open()
            for (const id of Object.keys(await host.client.session.active())) {
              await host.client.session.interrupt({ sessionID: id })
            }
            await waitFor(
              async () =>
                Object.keys(await host.client.session.active()).length === 0,
              'every session to go idle',
            )
            active = undefined
          }, TIMEOUT_MS)

          afterAll(async () => {
            for (const gate of gates) gate.open()
            await started.stop()
          }, TIMEOUT_MS)

          function gate(): Gate {
            const created = createGate()
            gates.push(created)
            return created
          }

          function subagentArgs(
            prompt: string,
            extra: Record<string, unknown> = {},
          ): Record<string, unknown> {
            return {
              agent: V2_WORKER,
              description: 'probe child',
              prompt: `${CHILD_MARKER} ${prompt}`,
              ...extra,
            }
          }

          function script(
            options: Omit<DispatchModelOptions, 'childMarker' | 'tool'>,
          ): DispatchResponder {
            active = createDispatchResponder({
              childMarker: CHILD_MARKER,
              tool: 'subagent',
              ...options,
            })
            return active
          }

          async function awaitChildV2(parentID: string): Promise<string> {
            let child: string | undefined
            await waitFor(async () => {
              const listed = await host.client.session.list({ parentID })
              child = listed.data[0]?.id
              return child !== undefined
            }, `a child of ${parentID}`)
            return child as string
          }

          async function dispatchHeldChildV2(
            directive: string,
            held: Gate,
            child: DispatchModelOptions['child'],
          ) {
            const responder = script({
              directives: { [directive]: [() => subagentArgs(directive)] },
              child: (round, body) =>
                held.opened.then(() => child(round, body)),
            })
            const session = await v2Session(host, 'build')
            await host.client.session.prompt({
              sessionID: session.id,
              text: directive,
            })
            const childID = await awaitChildV2(session.id)
            await waitFor(
              () => responder.childRequests.length >= 1,
              'the child request to reach the model',
            )
            return { script: responder, parentID: session.id, childID }
          }

          /** What a rejected host call reports, without anything that varies per run. */
          async function failure(call: () => Promise<unknown>): Promise<{
            threw: boolean
            name?: string
            status?: unknown
          }> {
            try {
              await call()
              return { threw: false }
            } catch (error) {
              const record = isRecord(error) ? error : {}
              return {
                threw: true,
                name: error instanceof Error ? error.name : undefined,
                status: record.status,
              }
            }
          }

          /** The synthetic reports the parent holds, as `[state, text]`. */
          async function reportsIn(
            parentID: string,
          ): Promise<[string, string][]> {
            const context = await host.client.session.context({
              sessionID: parentID,
            })
            return context.flatMap((message) => {
              const record = message as unknown as {
                type: string
                text?: string
                metadata?: { source?: string; state?: string }
              }
              return record.type === 'synthetic' &&
                record.metadata?.source === 'subagent'
                ? [
                    [String(record.metadata.state), String(record.text)] as [
                      string,
                      string,
                    ],
                  ]
                : []
            })
          }

          async function outcomeOf(childID: string) {
            await waitFor(async () => {
              const info = await host.client.session.get({ sessionID: childID })
              return info.outcome !== undefined
            }, 'the child outcome')
            return host.client.session.get({ sessionID: childID })
          }

          test(
            'a running child reads active with a busy time and no idle time or outcome',
            async () => {
              const held = gate()
              const {
                script: responder,
                parentID,
                childID,
              } = await dispatchHeldChildV2('@@Q6-RUNNING', held, () => ({
                text: 'CHILD-DONE',
              }))
              const info = await host.client.session.get({ sessionID: childID })
              const activeMap = await host.client.session.active()
              const inbox = await host.client.session.inbox.list({
                sessionID: childID,
              })
              const handle = chatMessagesWithRole(
                responder.parentRequests.at(-1) ?? {},
                'tool',
              ).at(-1)
              note('Q6.v2.running', {
                time: info.time,
                outcome: info.outcome,
                active: activeMap[childID],
                handle: handle?.replaceAll(/ses_[A-Za-z0-9]+/g, 'ses_*'),
              })
              expect(info.parentID).toBe(parentID)
              expect(typeof info.time.busy).toBe('number')
              expect(info.time.idle).toBeUndefined()
              expect(info.outcome).toBeUndefined()
              expect(activeMap[childID]).toEqual({ type: 'running' })
              expect(inbox).toEqual([])
              // The native result names the child and says it runs in the background.
              expect(handle).toContain(`sessionID: ${childID}`)
              expect(handle).toContain('working in the background')
            },
            TIMEOUT_MS,
          )

          test(
            'a finished child leaves active, reads an idle time and a succeeded outcome, and reports completed to its parent',
            async () => {
              const held = gate()
              const { parentID, childID } = await dispatchHeldChildV2(
                '@@Q6-DONE',
                held,
                () => ({ text: 'CHILD-DONE' }),
              )
              held.open()
              const info = await outcomeOf(childID)
              await waitFor(
                async () => (await reportsIn(parentID)).length > 0,
                'the completion report',
              )
              const activeMap = await host.client.session.active()
              const reports = await reportsIn(parentID)
              note('Q6.v2.finished', {
                outcome: info.outcome,
                time: info.time,
                reports: reports.map(([state]) => state),
              })
              expect(info.outcome).toBe('succeeded')
              expect(typeof info.time.idle).toBe('number')
              expect(activeMap[childID]).toBeUndefined()
              expect(reports.map(([state]) => state)).toEqual(['completed'])
              expect(reports[0]?.[1]).toContain('CHILD-DONE')
            },
            TIMEOUT_MS,
          )

          test(
            'a removed child and an id that never existed both fail session.get and are absent from active',
            async () => {
              const held = gate()
              const { childID } = await dispatchHeldChildV2(
                '@@Q6-GONE',
                held,
                () => ({ text: 'CHILD-DONE' }),
              )
              held.open()
              await outcomeOf(childID)
              await host.client.session.remove({ sessionID: childID })
              const unknownID = 'ses_0000000000000000000000000'
              const removed = await failure(() =>
                host.client.session.get({ sessionID: childID }),
              )
              const unknown = await failure(() =>
                host.client.session.get({ sessionID: unknownID }),
              )
              const activeMap = await host.client.session.active()
              note('Q6.v2.gone', { removed, unknown })
              expect(removed.threw).toBe(true)
              expect(unknown.threw).toBe(true)
              expect(removed).toEqual(unknown)
              expect(activeMap[childID]).toBeUndefined()
              expect(activeMap[unknownID]).toBeUndefined()
            },
            TIMEOUT_MS,
          )

          test(
            'interrupting a running child cancels its model call and reads interrupted',
            async () => {
              const held = gate()
              const {
                script: responder,
                parentID,
                childID,
              } = await dispatchHeldChildV2('@@Q6-INTERRUPT', held, () => ({
                text: 'CHILD-DONE',
              }))
              const interrupted = await host.client.session.interrupt({
                sessionID: childID,
              })
              const info = await outcomeOf(childID)
              const requestIndex = responder.childRequestIndexes[0] as number
              await waitFor(
                () => host.model.abortedRequests.has(requestIndex),
                'the held model request to be cancelled',
              )
              await waitFor(
                async () => (await reportsIn(parentID)).length > 0,
                'the interruption report',
              )
              const reports = await reportsIn(parentID)
              note('Q6.v2.interrupt', {
                interrupted,
                outcome: info.outcome,
                time: info.time,
                reports: reports.map(([state]) => state),
              })
              expect(interrupted).toEqual({ interrupted: true })
              expect(info.outcome).toBe('interrupted')
              expect(
                (await host.client.session.active())[childID],
              ).toBeUndefined()
            },
            TIMEOUT_MS,
          )

          /** The text of the user items still waiting in a child's inbox. */
          async function pendingInbox(childID: string): Promise<string[]> {
            const inbox = await host.client.session.inbox.list({
              sessionID: childID,
            })
            return inbox.map((item) => {
              const record = item as unknown as {
                delivery: string
                payload?: { text?: string }
              }
              return `${record.delivery}:${record.payload?.text ?? ''}`
            })
          }

          for (const delivery of ['steer', 'queue'] as const) {
            test(
              `a ${delivery} prompt sent to a running child waits in its inbox, and the child's next round consumes it`,
              async () => {
                const held = gate()
                const text = `STEER-${delivery.toUpperCase()}-MARKER`
                const { script: responder, childID } =
                  await dispatchHeldChildV2(
                    `@@Q6-${delivery.toUpperCase()}`,
                    held,
                    (round) => ({ text: `CHILD-ROUND-${round}` }),
                  )
                await host.client.session.prompt({
                  sessionID: childID,
                  text,
                  delivery,
                })
                const waiting = await pendingInbox(childID)
                const during = {
                  requests: responder.childRequests.length,
                  active: (await host.client.session.active())[childID],
                }
                held.open()
                await waitFor(
                  async () =>
                    responder.childRequests.length >= 2 &&
                    (await pendingInbox(childID)).length === 0,
                  'the stored prompt to be consumed',
                )
                await outcomeOf(childID)
                const [first, second] = responder.childRequests
                note(`Q6.v2.${delivery}-running`, {
                  waiting,
                  during,
                  requests: responder.childRequests.length,
                  firstHasIt: requestText(first ?? {}).includes(text),
                  secondHasIt: requestText(second ?? {}).includes(text),
                })
                expect(waiting).toEqual([`${delivery}:${text}`])
                expect(during).toEqual({
                  requests: 1,
                  active: { type: 'running' },
                })
                expect(requestText(first ?? {})).not.toContain(text)
                expect(requestText(second ?? {})).toContain(text)
              },
              TIMEOUT_MS,
            )
          }

          test(
            'a prompt sent to a settled child wakes it by default, and with resume false it waits in the inbox without a run',
            async () => {
              const held = gate()
              held.open()
              const { script: responder, childID } = await dispatchHeldChildV2(
                '@@Q6-SETTLED',
                held,
                (round) => ({ text: `CHILD-ROUND-${round}` }),
              )
              await outcomeOf(childID)
              await host.client.session.prompt({
                sessionID: childID,
                text: 'STORED-NO-RESUME',
                delivery: 'steer',
                resume: false,
              })
              await Bun.sleep(1_500)
              const stored = {
                requests: responder.childRequests.length,
                inbox: await pendingInbox(childID),
                active: (await host.client.session.active())[childID],
              }
              await host.client.session.prompt({
                sessionID: childID,
                text: 'WAKE-MARKER',
                delivery: 'steer',
              })
              await waitFor(
                () => responder.childRequests.length >= 2,
                'the woken child to reach the model',
              )
              await waitFor(
                async () =>
                  (await host.client.session.active())[childID] === undefined,
                'the woken child to settle',
              )
              const woken = responder.childRequests[1] ?? {}
              note('Q6.v2.settled', {
                stored,
                wokenRequests: responder.childRequests.length,
                wokenHasStored: requestText(woken).includes('STORED-NO-RESUME'),
                wokenHasWake: requestText(woken).includes('WAKE-MARKER'),
                inboxAfter: await pendingInbox(childID),
              })
              expect(stored).toEqual({
                requests: 1,
                inbox: ['steer:STORED-NO-RESUME'],
                active: undefined,
              })
              expect(requestText(woken)).toContain('STORED-NO-RESUME')
              expect(requestText(woken)).toContain('WAKE-MARKER')
            },
            TIMEOUT_MS,
          )

          test(
            'a parent that calls subagent with the sessionID of a running child steers it, and the hook sees the caller',
            async () => {
              const held = gate()
              const responder = script({
                directives: {
                  '@@Q6-FOLLOW': [
                    () => subagentArgs('@@Q6-FOLLOW first'),
                    ({ childIds }) =>
                      subagentArgs('FOLLOW-UP-MARKER', {
                        sessionID: childIds[0],
                      }),
                  ],
                },
                child: (round) =>
                  held.opened.then(() => ({ text: `CHILD-ROUND-${round}` })),
              })
              const session = await v2Session(host, 'build')
              await host.client.session.prompt({
                sessionID: session.id,
                text: '@@Q6-FOLLOW',
              })
              const childID = await awaitChildV2(session.id)
              await waitFor(
                () => responder.parentRequests.length >= 3,
                'the parent to see the follow-up result',
              )
              const followResult = chatMessagesWithRole(
                responder.parentRequests.at(-1) ?? {},
                'tool',
              ).at(-1)
              const during = {
                children: (
                  await host.client.session.list({ parentID: session.id })
                ).data.length,
                inbox: await pendingInbox(childID),
              }
              held.open()
              await waitFor(
                () => responder.childRequests.length >= 2,
                'the child to run its follow-up round',
              )
              const subagentEvents = host.hookProbe
                .events()
                .filter((event) => event.tool === 'subagent')
                .filter((event) => event.sessionID === session.id)
              note('Q6.v2.follow-up-running', {
                followResult: followResult?.replaceAll(
                  /ses_[A-Za-z0-9]+/g,
                  'ses_*',
                ),
                during,
                secondHasIt: requestText(
                  responder.childRequests[1] ?? {},
                ).includes('FOLLOW-UP-MARKER'),
                events: subagentEvents.map((event) => [
                  event.tool,
                  event.agent,
                ]),
              })
              expect(during.children).toBe(1)
              expect(requestText(responder.childRequests[1] ?? {})).toContain(
                'FOLLOW-UP-MARKER',
              )
              expect(subagentEvents).toHaveLength(2)
              expect(subagentEvents.map((event) => event.agent)).toEqual([
                'build',
                'build',
              ])
            },
            TIMEOUT_MS,
          )
        })
      })
    },
  )
}
