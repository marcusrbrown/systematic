// Real-host proof for the child-control tools (U5): the packaged source plugin
// runs inside a pinned OpenCode host with the orchestrator emitted (the default), a
// scripted model plays the orchestrator and its children, and every claim is
// read back from what the host stored. No paid calls.
//
// What this does not show: a live model's choices. The scripted model makes
// every call, so the file shows what the tools do with the host's answers.
//
// v1: message, status and cancel on a running child, the stored message's agent
//     and model, a cancel during a real permission wait, the fixed refusal for
//     a foreign, unknown and malformed id from each tool and from a `task`
//     resume, and a finished child resumed through its `task_id`.
// v2: the same through `subagent` and `sessionID`, the real signals behind
//     status, and what a read-only role may run of a plugin's and the host's
//     tools when the operator grants them, in sessions that allow everything.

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
import { createOpencodeClient as createPluginClient } from '@opencode-ai/sdk'
import { createOpencodeClient } from '@opencode-ai/sdk/v2'

import { requireOpencodeAvailable } from '../../scripts/lib/opencode-availability.js'
import {
  CHILD_CANCEL_TOOL,
  CHILD_CONTROL_REFUSAL,
  CHILD_MESSAGE_TOOL,
  CHILD_STATUS_TOOL,
  createChildControl,
  createV1ChildPort,
  type V1ChildClient,
} from '../../src/lib/child-control.js'
import {
  chatMessagesWithRole,
  cleanupPackedTarball,
  createGate,
  createIsolatedFixture,
  createOpencodeV2Client,
  destroyIsolatedFixture,
  extractPackagedPlugin,
  type Gate,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  type OpencodeV2Client,
  opencodeAvailabilityReason,
  type ProbeChatRequest,
  type ProgrammableModelServer,
  type ProgrammableTurn,
  packTarballOnce,
  REPO_ROOT,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROVIDER_ID,
  startOpencodeServer,
  startProgrammableModelServer,
  TARGET_OPENCODE_HOST,
  TIMEOUT_MS,
  toolCallTurn,
  withScriptedProvider,
} from './fixtures/opencode-host.js'
import {
  type ProbeCall,
  startRecordingModel,
} from './fixtures/recording-model.js'
import {
  createToolGuardProbe,
  PLUGIN_MARKER,
  PLUGIN_TOOL,
  STAND_IN_MARKER,
  STAND_IN_TOOL,
  type StandInRun,
} from './fixtures/tool-guard-probe.js'

const HOST = TARGET_OPENCODE_HOST

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping OpenCode child-control tests in orchestration-child-control.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

const MODEL_REF = {
  providerID: SCRIPTED_PROVIDER_ID,
  modelID: SCRIPTED_MODEL_ID,
} as const
const PLUGIN_SPEC = `file://${path.join(REPO_ROOT, 'src/index.ts')}`
const ORCHESTRATOR_LINE = 'You are the orchestrator.'
const CHILD_BRIEF = 'CC-CHILD-BRIEF'
const UNKNOWN_ID = 'ses_0000000000000000000000000'
const MALFORMED_ID = 'not-a-session-id'

function note(label: string, value: unknown): void {
  console.log(`CHILD_CONTROL_PROBE ${label} ${JSON.stringify(value)}`)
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

function requestText(body: ProbeChatRequest): string {
  return JSON.stringify(body.messages ?? [])
}

// ── A scripted orchestrator and its children ─────────────────────────────────

interface StepContext {
  /** Every tool result since the directive's user message, oldest first. */
  readonly results: readonly string[]
  /** Every child session id any tool result has named, oldest first. */
  readonly childIds: readonly string[]
}

type Step = (
  context: StepContext,
) => ProgrammableTurn | Promise<ProgrammableTurn>

interface ScriptOptions {
  /** The parent's plan per directive: one step per tool result, then `PARENT-DONE <directive>`. */
  directives: Readonly<Record<string, readonly Step[]>>
  /** The child's turn for its request number (1-based across all children). */
  child: (
    round: number,
    body: ProbeChatRequest,
  ) => ProgrammableTurn | Promise<ProgrammableTurn>
}

interface Script {
  respond(
    body: ProbeChatRequest,
    index: number,
  ): ProgrammableTurn | Promise<ProgrammableTurn>
  readonly parentRequests: ProbeChatRequest[]
  readonly childRequests: ProbeChatRequest[]
  readonly childRequestIndexes: number[]
  /** Directives whose final answer the parent has been given. */
  readonly done: Set<string>
}

const SESSION_ID = /\b(ses_[A-Za-z0-9]+)\b/g

function messageText(message: unknown): string {
  if (!isRecord(message)) return ''
  const { content } = message
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) =>
      isRecord(part) && typeof part.text === 'string' ? part.text : '',
    )
    .join('\n')
}

function createScript(options: ScriptOptions): Script {
  const parentRequests: ProbeChatRequest[] = []
  const childRequests: ProbeChatRequest[] = []
  const childRequestIndexes: number[] = []
  const done = new Set<string>()
  const keys = Object.keys(options.directives)
  const childIds: string[] = []
  return {
    parentRequests,
    childRequests,
    childRequestIndexes,
    done,
    respond(body, index) {
      const isParent = chatMessagesWithRole(body, 'system').some((text) =>
        text.includes(ORCHESTRATOR_LINE),
      )
      if (!isParent) {
        childRequests.push(body)
        childRequestIndexes.push(index)
        return options.child(childRequests.length, body)
      }
      parentRequests.push(body)
      const messages = body.messages ?? []
      let directive: string | undefined
      let directiveAt = -1
      messages.forEach((message, at) => {
        if (!isRecord(message) || message.role !== 'user') return
        const found = keys.find((key) => messageText(message).includes(key))
        if (found !== undefined) {
          directive = found
          directiveAt = at
        }
      })
      const results = messages
        .slice(directiveAt + 1)
        .filter((message) => isRecord(message) && message.role === 'tool')
        .map(messageText)
      for (const text of chatMessagesWithRole(body, 'tool')) {
        for (const match of text.matchAll(SESSION_ID)) {
          const id = match[1]
          if (id !== undefined && !childIds.includes(id)) childIds.push(id)
        }
      }
      if (directive === undefined) return { text: 'PARENT-NO-DIRECTIVE' }
      const step = (options.directives[directive] ?? [])[results.length]
      if (step !== undefined) return step({ results, childIds })
      done.add(directive)
      return { text: `PARENT-DONE ${directive}` }
    },
  }
}

function call(
  directive: string,
  context: StepContext,
  tool: string,
  args: Record<string, unknown>,
): ProgrammableTurn {
  return toolCallTurn(`${directive}-${context.results.length}`, tool, args)
}

/** The tool results the parent held at its last request, oldest first. */
function lastToolResults(script: Script): string[] {
  return chatMessagesWithRole(script.parentRequests.at(-1) ?? {}, 'tool')
}

// ── v1 ───────────────────────────────────────────────────────────────────────

type V1Client = ReturnType<typeof createOpencodeClient>

interface V1Host {
  client: V1Client
  fixture: IsolatedFixture
  directory: string
  model: ProgrammableModelServer
}

const ASKER = 'probe-asker'

/**
 * A prompt carrying this text is held before the host stores it. The plugin
 * writes the entered file beside itself once it holds the prompt, and lets go
 * when the test writes the release file (or 30 s pass).
 */
const SLOW_START = 'CC-SLOW-START'
const SLOW_START_ENTERED = 'slow-start.entered'
const SLOW_START_RELEASE = 'slow-start.release'
const SLOW_START_PLUGIN = `import { existsSync, writeFileSync } from 'node:fs'
export default async () => ({
  'chat.message': async (_input, output) => {
    if (!JSON.stringify(output.parts).includes('${SLOW_START}')) return
    writeFileSync(new URL('./${SLOW_START_ENTERED}', import.meta.url), '')
    const release = new URL('./${SLOW_START_RELEASE}', import.meta.url)
    for (let i = 0; i < 3000 && !existsSync(release); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
  },
})
`

function v1HostConfig(modelUrl: string, pluginSpecs: string[]): string {
  return withScriptedProvider(
    JSON.stringify({
      plugin: [PLUGIN_SPEC, ...pluginSpecs],
      snapshot: false,
      formatter: false,
      lsp: false,
      share: 'disabled',
      model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
      permission: { edit: 'allow', read: 'allow' },
      agent: {
        [ASKER]: {
          mode: 'subagent',
          description: 'A child whose shell use needs approval',
          prompt: 'PROBE-ASKER-PROMPT',
          permission: { bash: 'ask' },
        },
      },
    }),
    modelUrl,
    'v1',
  )
}

async function createSession(
  host: V1Host,
  title: string,
  parentID?: string,
): Promise<string> {
  const created = await host.client.session.create({
    directory: host.directory,
    title,
    ...(parentID !== undefined && { parentID }),
  })
  if (created.data === undefined) {
    throw new Error(`session create failed: ${JSON.stringify(created.error)}`)
  }
  return created.data.id
}

async function promptAsync(host: V1Host, sessionID: string, text: string) {
  const result = await host.client.session.promptAsync({
    sessionID,
    directory: host.directory,
    model: MODEL_REF,
    parts: [{ type: 'text', text }],
  })
  if (result.error !== undefined) {
    throw new Error(`promptAsync failed: ${JSON.stringify(result.error)}`)
  }
}

async function busyMap(host: V1Host): Promise<Record<string, unknown>> {
  const result = await host.client.session.status({ directory: host.directory })
  return (result.data ?? {}) as Record<string, unknown>
}

async function childrenOf(host: V1Host, sessionID: string): Promise<string[]> {
  const result = await host.client.session.children({
    sessionID,
    directory: host.directory,
  })
  return (result.data ?? []).map((child) => child.id)
}

interface Stored {
  role: string
  agent?: string
  model?: { providerID?: string; modelID?: string }
  text: string
}

async function storedMessages(
  host: V1Host,
  sessionID: string,
): Promise<Stored[]> {
  const result = await host.client.session.messages({
    sessionID,
    directory: host.directory,
  })
  return (result.data ?? []).map((message) => {
    const info = message.info as unknown as Record<string, unknown>
    const parts = message.parts as unknown as Record<string, unknown>[]
    return {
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
    }
  })
}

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
) {
  await waitFor(
    async () =>
      (await lastAssistantText(host, parentID)).includes(
        `PARENT-DONE ${directive}`,
      ),
    `${directive} parent to finish`,
    60_000,
  )
}

async function awaitIdle(host: V1Host): Promise<void> {
  await waitFor(
    async () => Object.keys(await busyMap(host)).length === 0,
    'every session to go idle',
    60_000,
  )
}

if (HOST === 'v1') {
  describe.skipIf(!isOpencodeAvailable('v1'))(
    'OpenCode v1 child control',
    () => {
      let host: V1Host
      let stop: () => Promise<void>
      let active: Script | undefined
      let baseUrl: string
      const gates: Gate[] = []

      beforeAll(async () => {
        const model = startProgrammableModelServer((body, index) =>
          active === undefined ? { text: 'OK' } : active.respond(body, index),
        )
        const fixture = createIsolatedFixture()
        const slowStart = path.join(fixture.projectDir, 'slow-start.mjs')
        fs.writeFileSync(slowStart, SLOW_START_PLUGIN)
        const server = await startOpencodeServer(
          fixture,
          v1HostConfig(model.url, [`file://${fs.realpathSync(slowStart)}`]),
          { OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: 'true' },
          'v1',
        )
        const directory = fs.realpathSync(fixture.projectDir)
        const client = createOpencodeClient({ baseUrl: server.url, directory })
        host = { client, fixture, directory, model }
        baseUrl = server.url
        stop = async () => {
          for (const gate of gates) gate.open()
          await server.stop()
          model.stop()
          destroyIsolatedFixture(fixture)
        }
      }, TIMEOUT_MS)

      afterEach(async () => {
        for (const gate of gates.splice(0)) gate.open()
        for (const id of Object.keys(await busyMap(host))) {
          await host.client.session.abort({
            sessionID: id,
            directory: host.directory,
          })
        }
        await awaitIdle(host)
        active = undefined
      })

      afterAll(async () => {
        await stop()
      })

      function gate(): Gate {
        const created = createGate()
        gates.push(created)
        return created
      }

      /** A background dispatch of the explorer child, held on `held`. */
      function background(directive: string, agent = 'explorer'): Step {
        return (context) =>
          call(directive, context, 'task', {
            description: 'probe child',
            prompt: `${CHILD_BRIEF} ${directive} report back`,
            subagent_type: agent,
            background: true,
          })
      }

      function tool(
        directive: string,
        name: string,
        extra: Record<string, unknown> = {},
      ): Step {
        return (context) =>
          call(directive, context, name, {
            task_id: context.childIds[0],
            ...extra,
          })
      }

      test(
        'a running child is read, sent a note and stopped by its parent, and the host shows each effect',
        async () => {
          const held = gate()
          const directive = '@@CC-HAPPY'
          const script = createScript({
            directives: {
              [directive]: [
                background(directive),
                tool(directive, CHILD_STATUS_TOOL),
                tool(directive, CHILD_MESSAGE_TOOL, {
                  message: 'STEER-HAPPY-MARKER',
                }),
                tool(directive, CHILD_STATUS_TOOL),
                tool(directive, CHILD_CANCEL_TOOL),
              ],
            },
            child: (_round) => held.opened.then(() => ({ text: 'CHILD-DONE' })),
          })
          active = script
          const parentID = await createSession(host, 'cc happy')
          await promptAsync(host, parentID, directive)
          await awaitParentDone(host, parentID, directive)

          const results = lastToolResults(script)
          const [childID] = await childrenOf(host, parentID)
          note('v1.happy', {
            results: results.map((text) =>
              text.replaceAll(/ses_[A-Za-z0-9]+/g, 'ses_*').slice(0, 220),
            ),
          })
          expect(childID).toBeDefined()
          expect(results[1]).toBe('Status: busy.')
          expect(results[2]).toContain('stored, consumption unconfirmed')
          expect(results[3]).toBe('Status: busy.')
          expect(results[4]).toContain('abort accepted')

          // The note is stored in the child, as the child's own agent on its own model.
          const stored = (await storedMessages(host, childID as string)).filter(
            (message) =>
              message.role === 'user' &&
              message.text.includes('STEER-HAPPY-MARKER'),
          )
          expect(stored).toHaveLength(1)
          expect(stored[0]?.agent).toBe('explorer')
          expect(stored[0]?.model).toMatchObject(MODEL_REF)

          // The abort cancelled the held model call, and the child settles.
          await waitFor(
            () =>
              host.model.abortedRequests.has(
                script.childRequestIndexes[0] as number,
              ),
            'the held model request to be cancelled',
          )
          await waitFor(
            async () => (await busyMap(host))[childID as string] === undefined,
            'the child to leave the status map',
          )
        },
        TIMEOUT_MS,
      )

      test(
        'a note sent to a running child is read by its next round, not by the round in flight',
        async () => {
          const held = gate()
          const directive = '@@CC-CONSUME'
          const script = createScript({
            directives: {
              [directive]: [
                background(directive),
                tool(directive, CHILD_MESSAGE_TOOL, {
                  message: 'STEER-CONSUME-MARKER',
                }),
              ],
            },
            child: (round) =>
              held.opened.then(() =>
                round === 1
                  ? toolCallTurn('child-read', 'read', {
                      filePath: path.join(host.directory, 'package.json'),
                    })
                  : { text: 'CHILD-DONE' },
              ),
          })
          active = script
          const parentID = await createSession(host, 'cc consume')
          await promptAsync(host, parentID, directive)
          await awaitParentDone(host, parentID, directive)
          expect(lastToolResults(script)[1]).toContain(
            'stored, consumption unconfirmed',
          )
          held.open()
          await waitFor(
            () => script.childRequests.length >= 2,
            'the second child round',
          )
          expect(requestText(script.childRequests[0] ?? {})).not.toContain(
            'STEER-CONSUME-MARKER',
          )
          expect(requestText(script.childRequests[1] ?? {})).toContain(
            'STEER-CONSUME-MARKER',
          )
        },
        TIMEOUT_MS,
      )

      test(
        'a message to a child that already finished is refused and nothing is stored in it',
        async () => {
          const directive = '@@CC-FINISHED'
          const script = createScript({
            directives: {
              [directive]: [
                background(directive),
                // Wait for the child to be done before the note is attempted.
                async (context) => {
                  await waitFor(
                    async () =>
                      (await busyMap(host))[context.childIds[0] ?? ''] ===
                        undefined && script.childRequests.length >= 1,
                    'the child to finish',
                  )
                  return call(directive, context, CHILD_MESSAGE_TOOL, {
                    task_id: context.childIds[0],
                    message: 'STEER-LATE-MARKER',
                  })
                },
                tool(directive, CHILD_STATUS_TOOL),
              ],
            },
            child: () => ({ text: 'CHILD-DONE' }),
          })
          active = script
          const parentID = await createSession(host, 'cc finished')
          await promptAsync(host, parentID, directive)
          await awaitParentDone(host, parentID, directive)
          const results = lastToolResults(script)
          const [childID] = await childrenOf(host, parentID)
          expect(results[1]).toContain('Message: not sent.')
          expect(results[1]).toContain('not running')
          expect(results[2]).toBe('Status: idle.')
          const stored = (await storedMessages(host, childID as string)).filter(
            (message) => message.text.includes('STEER-LATE-MARKER'),
          )
          expect(stored).toEqual([])
        },
        TIMEOUT_MS,
      )

      test(
        'a foreign, unknown and malformed id gets the same refusal from each tool and from a task resume, and nothing is created or stored',
        async () => {
          const directive = '@@CC-FOREIGN'
          const foreignParent = await createSession(host, 'cc foreign parent')
          const foreignChild = await createSession(
            host,
            'cc foreign child',
            foreignParent,
          )
          const before = (await storedMessages(host, foreignChild)).length
          const resume =
            (task_id: string): Step =>
            (context) =>
              call(directive, context, 'task', {
                description: 'resume',
                prompt: `${CHILD_BRIEF} resume attempt`,
                subagent_type: 'explorer',
                task_id,
              })
          const script = createScript({
            directives: {
              [directive]: [
                (c) =>
                  call(directive, c, CHILD_STATUS_TOOL, {
                    task_id: foreignChild,
                  }),
                (c) =>
                  call(directive, c, CHILD_MESSAGE_TOOL, {
                    task_id: foreignChild,
                    message: 'x',
                  }),
                (c) =>
                  call(directive, c, CHILD_CANCEL_TOOL, {
                    task_id: foreignChild,
                  }),
                (c) =>
                  call(directive, c, CHILD_STATUS_TOOL, {
                    task_id: UNKNOWN_ID,
                  }),
                (c) =>
                  call(directive, c, CHILD_STATUS_TOOL, {
                    task_id: MALFORMED_ID,
                  }),
                // A caller smuggled in as an argument is not read.
                (c) =>
                  call(directive, c, CHILD_STATUS_TOOL, {
                    task_id: foreignChild,
                    sessionID: foreignParent,
                  }),
                resume(foreignChild),
                resume(UNKNOWN_ID),
              ],
            },
            child: () => ({ text: 'CHILD-DONE' }),
          })
          active = script
          const parentID = await createSession(host, 'cc foreign')
          await promptAsync(host, parentID, directive)
          await awaitParentDone(host, parentID, directive)
          const results = lastToolResults(script)
          note('v1.foreign', {
            results: results.map((text) =>
              text.replaceAll(/ses_[A-Za-z0-9]+/g, 'ses_*').slice(0, 160),
            ),
          })
          expect(results).toHaveLength(8)
          for (const result of results.slice(0, 6)) {
            expect(result).toBe(CHILD_CONTROL_REFUSAL)
          }
          for (const result of results.slice(6)) {
            expect(result).toContain(CHILD_CONTROL_REFUSAL)
          }
          // No result names another session.
          expect(results.join('\n')).not.toContain(foreignChild)
          expect(results.join('\n')).not.toContain(foreignParent)
          // The refused resumes started no child and stored nothing anywhere.
          expect(await childrenOf(host, parentID)).toEqual([])
          expect(script.childRequests).toHaveLength(0)
          expect((await storedMessages(host, foreignChild)).length).toBe(before)
        },
        TIMEOUT_MS,
      )

      test(
        'a finished child is continued through its task_id, and a refused resume ends there',
        async () => {
          const foreignParent = await createSession(
            host,
            'cc resume foreign parent',
          )
          const foreignChild = await createSession(
            host,
            'cc resume foreign child',
            foreignParent,
          )
          const first = '@@CC-RESUME-A'
          const second = '@@CC-RESUME-B'
          const third = '@@CC-RESUME-C'
          const script = createScript({
            directives: {
              [first]: [background(first)],
              [second]: [
                (c) =>
                  call(second, c, 'task', {
                    description: 'follow up',
                    prompt: `${CHILD_BRIEF} FOLLOW-UP-RESUME-MARKER`,
                    subagent_type: 'explorer',
                    task_id: c.childIds[0],
                  }),
              ],
              [third]: [
                (c) =>
                  call(third, c, 'task', {
                    description: 'steal',
                    prompt: `${CHILD_BRIEF} STOLEN-RESUME-MARKER`,
                    subagent_type: 'explorer',
                    task_id: foreignChild,
                  }),
              ],
            },
            child: (round) => ({ text: `CHILD-ANSWER-${round}` }),
          })
          active = script
          const parentID = await createSession(host, 'cc resume')
          await promptAsync(host, parentID, first)
          await awaitParentDone(host, parentID, first)
          await waitFor(
            () => script.childRequests.length >= 1,
            'the first child answer',
          )
          await awaitIdle(host)
          const [childID] = await childrenOf(host, parentID)

          await promptAsync(host, parentID, second)
          await awaitParentDone(host, parentID, second)
          await awaitIdle(host)
          expect(await childrenOf(host, parentID)).toEqual([childID as string])
          expect(script.childRequests).toHaveLength(2)
          // The same child continued: its history carries the first answer and the follow-up.
          const resumed = requestText(script.childRequests[1] ?? {})
          expect(resumed).toContain('CHILD-ANSWER-1')
          expect(resumed).toContain('FOLLOW-UP-RESUME-MARKER')

          await promptAsync(host, parentID, third)
          await awaitParentDone(host, parentID, third)
          await awaitIdle(host)
          const refused = lastToolResults(script).at(-1) ?? ''
          expect(refused).toContain(CHILD_CONTROL_REFUSAL)
          // Nothing ran and nothing was started in its place.
          expect(script.childRequests).toHaveLength(2)
          expect(await childrenOf(host, parentID)).toEqual([childID as string])
          expect(await storedMessages(host, foreignChild)).toEqual([])
        },
        TIMEOUT_MS * 2,
      )

      test(
        'a cancel during a real permission wait rejects the pending request, and the late tool call never runs',
        async () => {
          const marker = path.join(host.directory, 'late-mutation.txt')
          const proceed = gate()
          const directive = '@@CC-PERMISSION'
          const script = createScript({
            directives: {
              [directive]: [
                background(directive, ASKER),
                // Held until the test has seen the child's request pending.
                async (context) => {
                  await proceed.opened
                  return call(directive, context, CHILD_CANCEL_TOOL, {
                    task_id: context.childIds[0],
                  })
                },
              ],
            },
            child: (round) =>
              round === 1
                ? toolCallTurn('child-bash', 'bash', {
                    command: `printf late > ${JSON.stringify(marker)}`,
                    description: 'Write the late marker',
                  })
                : { text: 'CHILD-DONE-AFTER-APPROVAL' },
          })
          active = script
          const parentID = await createSession(host, 'cc permission')
          await promptAsync(host, parentID, directive)
          const pendingFor = async (id: string) =>
            (
              (await host.client.permission.list({ directory: host.directory }))
                .data ?? []
            ).filter(
              (entry) =>
                (entry as unknown as { sessionID: string }).sessionID === id,
            )
          let childID: string | undefined
          await waitFor(async () => {
            childID = (await childrenOf(host, parentID))[0]
            return (
              childID !== undefined && (await pendingFor(childID)).length > 0
            )
          }, 'the child permission request to be pending')
          const pendingBefore = (await pendingFor(childID as string)).length
          proceed.open()
          await awaitParentDone(host, parentID, directive)
          const result = lastToolResults(script)[1] ?? ''
          await Bun.sleep(1_500)
          const pendingAfter = (await pendingFor(childID as string)).length
          note('v1.permission', {
            pendingBefore,
            pendingAfter,
            result: result.slice(0, 200),
          })
          expect(pendingBefore).toBe(1)
          expect(result).toContain('abort accepted')
          expect(pendingAfter).toBe(0)
          expect(fs.existsSync(marker)).toBe(false)
          expect(script.childRequests).toHaveLength(1)
          expect((await busyMap(host))[childID as string]).toBeUndefined()
        },
        TIMEOUT_MS,
      )

      // A recorded limit, not wanted behaviour: a child with no status entry
      // reads idle whether it finished or has not started.
      test(
        'a child cancelled before the host has a run for it is answered as not running, and then runs',
        async () => {
          const script = createScript({
            directives: {},
            child: () => ({ text: 'CHILD-RAN' }),
          })
          active = script
          // The plugin's kind of client, so no model round sits between the
          // dispatch and the cancel.
          const client = createPluginClient({
            baseUrl,
            directory: host.directory,
          })
          const control = createChildControl({
            port: createV1ChildPort(client as unknown as V1ChildClient),
          })
          const parentID = await createSession(host, 'cc early cancel')
          const childID = await createSession(host, 'cc early child', parentID)
          const run = client.session.prompt({
            path: { id: childID },
            body: {
              agent: 'build',
              model: MODEL_REF,
              parts: [{ type: 'text', text: `${CHILD_BRIEF} ${SLOW_START}` }],
            },
          })
          // Without this the cancel and abort could reach the host first.
          await waitFor(
            () => fs.existsSync(path.join(host.directory, SLOW_START_ENTERED)),
            'the plugin to hold the child prompt',
            10_000,
          )
          expect(await control.cancel(parentID, childID)).toBe(
            'Cancel: the child is not running, so there is nothing to cancel. (idle)',
          )
          // The host accepts an abort sent this early and then drops it.
          const abort = await client.session.abort({ path: { id: childID } })
          expect(abort.error).toBeUndefined()
          expect(abort.data).toBe(true)
          fs.writeFileSync(path.join(host.directory, SLOW_START_RELEASE), '')
          await run
          expect(await lastAssistantText(host, childID)).toBe('CHILD-RAN')
        },
        TIMEOUT_MS,
      )
    },
  )
}

export { createOpencodeV2Client, type OpencodeV2Client }

// ── v2 ───────────────────────────────────────────────────────────────────────

const V2_MODEL = { providerID: SCRIPTED_PROVIDER_ID, id: SCRIPTED_MODEL_ID }
const NS_TOOL = 'probens_echo'
const NS_MARKER = 'NS-ECHO-OK'

interface V2Host {
  client: OpencodeV2Client
  fixture: IsolatedFixture
  directory: string
  model: ProgrammableModelServer
  /** What the namespace probe's hook saw for its tool. */
  namespaceCalls(): {
    tool: string
    agent: string
    hasInfo: boolean
    namespace: unknown
    codemode: unknown
  }[]
}

/**
 * A v2 plugin that registers one tool and then tries to give it a namespace, and
 * records what `execute.before` reports for it. `editor.update` keeps the
 * namespace a tool was added with, so this tool reaches the guard without one.
 */
function createNamespaceProbe(fixture: IsolatedFixture) {
  const dir = path.join(fixture.tempRoot, 'namespace-probe')
  const capturePath = path.join(fixture.tempRoot, 'namespace-probe.jsonl')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({
      name: 'systematic-namespace-probe',
      type: 'module',
      exports: { '.': './index.js' },
    }),
  )
  fs.writeFileSync(
    path.join(dir, 'index.js'),
    `import fs from 'node:fs'

const capturePath = ${JSON.stringify(capturePath)}

export default {
  id: 'systematic-namespace-probe',
  async setup(ctx) {
    await ctx.tool.transform((editor) => {
      editor.add({
        name: ${JSON.stringify(NS_TOOL)},
        description: 'Echo for the namespace probe',
        input: { type: 'object', properties: {}, required: [], additionalProperties: false },
        options: { codemode: false },
        async execute() {
          return { content: ${JSON.stringify(NS_MARKER)}, metadata: {} }
        },
      })
      editor.update(${JSON.stringify(NS_TOOL)}, (tool) => {
        tool.options = { ...tool.options, namespace: 'probens' }
      })
    })
    await ctx.tool.hook('execute.before', (event) => {
      if (event.tool !== ${JSON.stringify(NS_TOOL)}) return
      fs.appendFileSync(
        capturePath,
        JSON.stringify({
          tool: event.tool,
          agent: event.agent,
          hasInfo: event.info !== undefined,
          namespace: event.info?.options?.namespace ?? null,
          codemode: event.codemode ?? null,
        }) + '\\n',
      )
    })
  },
}
`,
  )
  return {
    spec: dir,
    calls: () =>
      fs.existsSync(capturePath)
        ? fs
            .readFileSync(capturePath, 'utf8')
            .split('\n')
            .filter((line) => line !== '')
            .map(
              (line) =>
                JSON.parse(line) as {
                  tool: string
                  agent: string
                  hasInfo: boolean
                  namespace: unknown
                  codemode: unknown
                },
            )
        : [],
  }
}

async function startV2Host(
  pluginSpec: string,
  fixture: IsolatedFixture,
  model: ProgrammableModelServer,
  systematicConfig: Record<string, unknown>,
  otherPlugins: readonly string[] = [],
): Promise<{ host: V2Host; stop(): Promise<void> }> {
  fs.writeFileSync(
    path.join(fixture.configDir, 'systematic.json'),
    JSON.stringify(systematicConfig),
  )
  const probe = createNamespaceProbe(fixture)
  const server = await startOpencodeServer(
    fixture,
    withScriptedProvider(
      JSON.stringify({ plugins: [...otherPlugins, probe.spec, pluginSpec] }),
      model.url,
      'v2',
    ),
    undefined,
    'v2',
  )
  const client = await createOpencodeV2Client(server)
  const directory = fixture.projectDir
  // Activation: the agent and tool lists are complete only once this answers.
  await client.provider.list({ location: { directory } })
  return {
    host: { client, fixture, directory, model, namespaceCalls: probe.calls },
    async stop() {
      await server.stop()
    },
  }
}

async function v2Session(host: V2Host): Promise<string> {
  const created = await host.client.session.create({
    location: { directory: host.directory },
    model: V2_MODEL,
  })
  return created.id
}

async function v2Prompt(host: V2Host, sessionID: string, text: string) {
  await host.client.session.prompt({ sessionID, text })
}

async function v2Children(host: V2Host, parentID: string): Promise<string[]> {
  const listed = await host.client.session.list({ parentID })
  return listed.data.map((child) => child.id)
}

async function v2Outcome(
  host: V2Host,
  id: string,
): Promise<string | undefined> {
  const info = await host.client.session.get({ sessionID: id })
  return (info as unknown as { outcome?: string }).outcome
}

async function awaitV2Done(script: Script, directive: string): Promise<void> {
  await waitFor(
    () => script.done.has(directive),
    `${directive} parent to finish`,
    60_000,
  )
  // The final answer is stored a moment after the model server sends it.
  await Bun.sleep(300)
}

async function awaitV2Idle(host: V2Host): Promise<void> {
  await waitFor(
    async () => Object.keys(await host.client.session.active()).length === 0,
    'every session to go idle',
    60_000,
  )
}

function v2Dispatch(
  directive: string,
  agent = 'explorer',
  extra: Record<string, unknown> = {},
): Step {
  return (context) =>
    call(directive, context, 'subagent', {
      agent,
      description: 'probe child',
      prompt: `${CHILD_BRIEF} ${directive} report back`,
      ...extra,
    })
}

function v2Tool(
  directive: string,
  name: string,
  extra: Record<string, unknown> = {},
  id?: () => string | undefined,
): Step {
  return (context) =>
    call(directive, context, name, {
      sessionID: id === undefined ? context.childIds[0] : id(),
      ...extra,
    })
}

if (HOST === 'v2') {
  describe.skipIf(!isOpencodeAvailable('v2'))('OpenCode v2 host', () => {
    beforeAll(() => {
      packTarballOnce()
    }, 300_000)
    afterAll(() => {
      cleanupPackedTarball()
    })
    describe.skipIf(!isOpencodeAvailable('v2'))(
      'OpenCode v2 child control',
      () => {
        let fixture: IsolatedFixture
        let started: { host: V2Host; stop(): Promise<void> }
        let host: V2Host
        let active: Script | undefined
        const gates: Gate[] = []

        beforeAll(async () => {
          fixture = createIsolatedFixture()
          const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
          const model = startProgrammableModelServer((body, index) =>
            active === undefined ? { text: 'OK' } : active.respond(body, index),
          )
          started = await startV2Host(pluginSpec, fixture, model, {})
          host = started.host
        }, 300_000)

        afterEach(async () => {
          for (const gate of gates.splice(0)) gate.open()
          for (const id of Object.keys(await host.client.session.active())) {
            await host.client.session.interrupt({ sessionID: id })
          }
          await awaitV2Idle(host)
          active = undefined
        }, TIMEOUT_MS)

        afterAll(async () => {
          for (const gate of gates) gate.open()
          await started?.stop()
          host?.model.stop()
          if (fixture !== undefined) destroyIsolatedFixture(fixture)
        }, TIMEOUT_MS)

        function gate(): Gate {
          const created = createGate()
          gates.push(created)
          return created
        }

        test(
          'a running child is read, sent a note and stopped by its parent, and its real signals follow: running, then interrupted',
          async () => {
            const held = gate()
            const directive = '@@V2-HAPPY'
            const after = '@@V2-AFTER'
            const script = createScript({
              directives: {
                [directive]: [
                  v2Dispatch(directive),
                  v2Tool(directive, CHILD_STATUS_TOOL),
                  v2Tool(directive, CHILD_MESSAGE_TOOL, {
                    message: 'STEER-V2-MARKER',
                  }),
                  v2Tool(directive, CHILD_STATUS_TOOL),
                  v2Tool(directive, CHILD_CANCEL_TOOL),
                ],
                [after]: [
                  v2Tool(after, CHILD_STATUS_TOOL),
                  v2Tool(after, CHILD_MESSAGE_TOOL, {
                    message: 'STEER-V2-LATE-MARKER',
                  }),
                ],
              },
              child: () => held.opened.then(() => ({ text: 'CHILD-DONE' })),
            })
            active = script
            const parentID = await v2Session(host)
            await v2Prompt(host, parentID, directive)
            await awaitV2Done(script, directive)
            const results = lastToolResults(script)
            note('v2.happy', {
              results: results.map((text) =>
                text.replaceAll(/ses_[A-Za-z0-9]+/g, 'ses_*').slice(0, 200),
              ),
            })
            const [childID] = await v2Children(host, parentID)
            expect(childID).toBeDefined()
            expect(results[1]).toBe('Status: running.')
            expect(results[2]).toContain('stored, consumption unconfirmed')
            expect(results[3]).toBe('Status: running.')
            expect(results[4]).toContain('abort accepted')

            await waitFor(
              async () =>
                (await v2Outcome(host, childID as string)) === 'interrupted',
              'the child to read interrupted',
            )
            await v2Prompt(host, parentID, after)
            await awaitV2Done(script, after)
            const later = lastToolResults(script)
            expect(later.at(-2)).toBe('Status: interrupted.')
            expect(later.at(-1)).toContain('Message: not sent.')
            expect(later.at(-1)).toContain('not running')
          },
          TIMEOUT_MS * 2,
        )

        test(
          'a note queued for a running child is read by its next round, and a settled child is refused and left with an empty inbox',
          async () => {
            const held = gate()
            const directive = '@@V2-CONSUME'
            const late = '@@V2-LATE'
            const script = createScript({
              directives: {
                [directive]: [
                  v2Dispatch(directive),
                  v2Tool(directive, CHILD_MESSAGE_TOOL, {
                    message: 'STEER-V2-CONSUME-MARKER',
                  }),
                ],
                [late]: [
                  v2Tool(late, CHILD_MESSAGE_TOOL, {
                    message: 'STEER-V2-SETTLED-MARKER',
                  }),
                ],
              },
              child: (round) =>
                held.opened.then(() => ({ text: `CHILD-ROUND-${round}` })),
            })
            active = script
            const parentID = await v2Session(host)
            await v2Prompt(host, parentID, directive)
            await awaitV2Done(script, directive)
            expect(lastToolResults(script)[1]).toContain(
              'stored, consumption unconfirmed',
            )
            held.open()
            await waitFor(
              () => script.childRequests.length >= 2,
              'the second child round',
            )
            expect(requestText(script.childRequests[0] ?? {})).not.toContain(
              'STEER-V2-CONSUME-MARKER',
            )
            expect(requestText(script.childRequests[1] ?? {})).toContain(
              'STEER-V2-CONSUME-MARKER',
            )

            const [childID] = await v2Children(host, parentID)
            await waitFor(
              async () =>
                (await v2Outcome(host, childID as string)) === 'succeeded',
              'the child to finish',
            )
            const requests = script.childRequests.length
            await v2Prompt(host, parentID, late)
            await awaitV2Done(script, late)
            expect(lastToolResults(script).at(-1)).toContain(
              'Message: not sent.',
            )
            await Bun.sleep(1_000)
            // Nothing was stored in the settled child, so nothing woke it.
            expect(script.childRequests).toHaveLength(requests)
            expect(
              await host.client.session.inbox.list({
                sessionID: childID as string,
              }),
            ).toEqual([])
          },
          TIMEOUT_MS * 2,
        )

        test(
          'status reads finished from a settled child, and gone after the child is removed',
          async () => {
            const directive = '@@V2-FINISHED'
            const removed = '@@V2-REMOVED'
            const script = createScript({
              directives: {
                [directive]: [
                  v2Dispatch(directive),
                  async (context) => {
                    await waitFor(async () => {
                      const id = context.childIds[0]
                      return (
                        id !== undefined &&
                        (await v2Outcome(host, id)) === 'succeeded'
                      )
                    }, 'the child to finish')
                    return call(directive, context, CHILD_STATUS_TOOL, {
                      sessionID: context.childIds[0],
                    })
                  },
                ],
                [removed]: [v2Tool(removed, CHILD_STATUS_TOOL)],
              },
              child: () => ({ text: 'CHILD-DONE' }),
            })
            active = script
            const parentID = await v2Session(host)
            await v2Prompt(host, parentID, directive)
            await awaitV2Done(script, directive)
            expect(lastToolResults(script)[1]).toBe(
              'Status: finished (succeeded).',
            )

            const [childID] = await v2Children(host, parentID)
            await host.client.session.remove({ sessionID: childID as string })
            await v2Prompt(host, parentID, removed)
            await awaitV2Done(script, removed)
            expect(lastToolResults(script).at(-1)).toContain('gone')
          },
          TIMEOUT_MS * 2,
        )

        test(
          'a foreign, unknown and malformed id gets the same refusal from each tool, and a subagent resume of a foreign child is refused by the host',
          async () => {
            // A real child of another session: dispatched by a second parent.
            const ownerDirective = '@@V2-OWNER'
            const directive = '@@V2-FOREIGN'
            let foreignChild = ''
            const script = createScript({
              directives: {
                [ownerDirective]: [v2Dispatch(ownerDirective)],
                [directive]: [
                  v2Tool(directive, CHILD_STATUS_TOOL, {}, () => foreignChild),
                  v2Tool(
                    directive,
                    CHILD_MESSAGE_TOOL,
                    { message: 'x' },
                    () => foreignChild,
                  ),
                  v2Tool(directive, CHILD_CANCEL_TOOL, {}, () => foreignChild),
                  v2Tool(directive, CHILD_STATUS_TOOL, {}, () => UNKNOWN_ID),
                  v2Tool(directive, CHILD_STATUS_TOOL, {}, () => MALFORMED_ID),
                  (context) =>
                    call(directive, context, 'subagent', {
                      agent: 'explorer',
                      description: 'resume',
                      prompt: `${CHILD_BRIEF} STOLEN-V2-MARKER`,
                      sessionID: foreignChild,
                    }),
                ],
              },
              child: () => ({ text: 'CHILD-DONE' }),
            })
            active = script
            const ownerID = await v2Session(host)
            await v2Prompt(host, ownerID, ownerDirective)
            await awaitV2Done(script, ownerDirective)
            foreignChild = (await v2Children(host, ownerID))[0] as string
            await waitFor(
              async () => (await v2Outcome(host, foreignChild)) === 'succeeded',
              'the foreign child to finish',
            )
            const requests = script.childRequests.length

            const parentID = await v2Session(host)
            await v2Prompt(host, parentID, directive)
            await awaitV2Done(script, directive)
            const results = lastToolResults(script).slice(-6)
            note('v2.foreign', {
              results: results.map((text) =>
                text.replaceAll(/ses_[A-Za-z0-9]+/g, 'ses_*').slice(0, 200),
              ),
            })
            for (const result of results.slice(0, 5)) {
              expect(result).toBe(CHILD_CONTROL_REFUSAL)
            }
            // The native resume check: refused, nothing stored, nobody woken.
            expect(results[5]).not.toContain('CHILD-DONE')
            await Bun.sleep(1_000)
            expect(script.childRequests).toHaveLength(requests)
            expect(await v2Children(host, parentID)).toEqual([])
            expect(
              await host.client.session.inbox.list({ sessionID: foreignChild }),
            ).toEqual([])
          },
          TIMEOUT_MS * 2,
        )
      },
    )

    // A plugin tool carries no namespace, so a read-only role runs it only
    // when an overlay names it exactly. Every session here allows everything,
    // so a refusal is the guard's.
    describe.skipIf(!isOpencodeAvailable('v2'))(
      'OpenCode v2 read-only roles and plugin tool grants',
      () => {
        const SEAT = 'seat-probe'
        /** The host's own tools, under their v2 and v1 names. */
        const HOST_TOOLS = [
          'shell',
          'bash',
          'write',
          'edit',
          'patch',
          'apply_patch',
          'execute',
          'subagent',
          'task',
        ] as const
        const cleanups: Array<() => unknown> = []
        let offered: ReadonlyMap<string, string[]>
        let results: ReadonlyMap<string, string[]>
        let runs: StandInRun[]
        let namespaceCalls: ReturnType<V2Host['namespaceCalls']>
        let titles: string[]
        const children = new Map<string, number>()
        let projectDir: string

        const markerOf = (tool: string, who: string): string =>
          path.join(projectDir, `marker-${tool}-${who}`)

        /** One call that changes something for each host tool `who` can run. */
        const changes = (who: string): ProbeCall[] => [
          {
            name: 'shell',
            arguments: { command: `touch ${markerOf('shell', who)}` },
          },
          {
            name: 'write',
            arguments: { path: markerOf('write', who), content: 'written' },
          },
          {
            name: 'execute',
            arguments: {
              code: `return await tools.opencode.session.rename({ title: 'by-execute-${who}' })`,
            },
          },
          {
            name: 'subagent',
            arguments: {
              agent: 'explorer',
              description: 'probe child',
              prompt: 'Report.',
            },
          },
        ]

        beforeAll(async () => {
          const fixture = createIsolatedFixture()
          cleanups.push(() => destroyIsolatedFixture(fixture))
          projectDir = fs.realpathSync(fixture.projectDir)
          const { pluginSpec } = extractPackagedPlugin(fixture, 'v2')
          const standIns = createToolGuardProbe(fixture)
          const call = (name: string): ProbeCall => ({ name, arguments: {} })
          const recording = startRecordingModel((who) => {
            if (who === 'designer') return [call(NS_TOOL)]
            // The control for what the calls would change.
            if (who === 'build') {
              return [...changes(who), call(PLUGIN_TOOL), call(STAND_IN_TOOL)]
            }
            return [
              ...changes(who),
              {
                name: 'bash',
                arguments: { command: `touch ${markerOf('bash', who)}` },
              },
              call('task'),
              call(NS_TOOL),
              call(PLUGIN_TOOL),
              call(STAND_IN_TOOL),
            ]
          })
          cleanups.push(() => recording.model.stop())
          offered = recording.offered
          results = recording.results
          const started = await startV2Host(
            pluginSpec,
            fixture,
            recording.model,
            {
              council_seats: {
                [SEAT]: {
                  model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
                },
              },
              agents: {
                councillor: {
                  permission: {
                    ...Object.fromEntries(
                      HOST_TOOLS.map((tool) => [tool, 'allow']),
                    ),
                    [NS_TOOL]: 'allow',
                    'ctx_*': 'allow',
                    '*': 'allow',
                    [STAND_IN_TOOL]: 'deny',
                  },
                },
              },
            },
            [standIns.spec],
          )
          cleanups.push(() => started.stop())
          const { client, directory } = started.host
          for (const agent of ['build', 'councillor', SEAT, 'designer']) {
            const created = await client.session.create({
              location: { directory },
              agent,
              // Titled, so the host does not title it over a rename.
              title: `probe-${agent}`,
              model: V2_MODEL,
              permissions: [{ action: '*', resource: '*', effect: 'allow' }],
            })
            await client.session.prompt({
              sessionID: created.id,
              text: `SCOPE-PROBE ${agent}`,
            })
            await client.session.wait({ sessionID: created.id })
            children.set(
              agent,
              (await v2Children(started.host, created.id)).length,
            )
          }
          titles = (await client.session.list({})).data.map(
            (session) => session.title ?? '',
          )
          runs = standIns.runs()
          namespaceCalls = started.host.namespaceCalls()
        }, 300_000)

        afterAll(async () => {
          for (const cleanup of cleanups.reverse()) await cleanup()
        }, TIMEOUT_MS)

        const ran = (agent: string, tool: string): boolean =>
          runs.some((run) => run.agent === agent && run.tool === tool)
        const refusalOf = (agent: string) =>
          `not available to the read-only ${agent} agent`
        /** The result of `agent`'s call to `tool`, by its place in the script. */
        const resultOf = (agent: string, tool: string): string => {
          const order = [
            ...changes(agent).map((change) => change.name),
            'bash',
            'task',
            NS_TOOL,
            PLUGIN_TOOL,
            STAND_IN_TOOL,
          ]
          return results.get(agent)?.[order.indexOf(tool)] ?? ''
        }

        test.each(['councillor', SEAT])(
          'a tool a plugin registers reaches the guard without a namespace, and %s, granted it by exact name, runs it',
          (agent) => {
            expect(resultOf(agent, NS_TOOL)).toContain(NS_MARKER)
            // The hook saw a direct call with the host's tool info, and the
            // namespace the plugin tried to set was not kept.
            expect(
              namespaceCalls.filter((seen) => seen.agent === agent),
            ).toEqual([
              {
                tool: NS_TOOL,
                agent,
                hasInfo: true,
                namespace: null,
                codemode: false,
              },
            ])
          },
        )

        test('control: the same tool is not refused for an agent the guard does not cover', () => {
          expect(results.get('designer')?.[0]).toContain(NS_MARKER)
        })

        test('build, the control, changes what the refused calls would: it writes both marker files, renames its session, starts a child and runs both stand-ins', () => {
          expect(fs.existsSync(markerOf('shell', 'build'))).toBe(true)
          expect(fs.existsSync(markerOf('write', 'build'))).toBe(true)
          expect(titles).toContain('by-execute-build')
          expect(children.get('build')).toBe(1)
          expect(results.get('build')?.[4]).toBe(PLUGIN_MARKER)
          expect(results.get('build')?.[5]).toBe(STAND_IN_MARKER)
          expect(ran('build', PLUGIN_TOOL)).toBe(true)
          expect(ran('build', STAND_IN_TOOL)).toBe(true)
        })

        test.each(['councillor', SEAT])(
          '%s, granted the host shell, write, execute and dispatch tools by exact name, runs none of them',
          (agent) => {
            // The host offers them, so each refusal is the guard's.
            expect(offered.get(agent)).toEqual(
              expect.arrayContaining([
                'shell',
                'write',
                'edit',
                'execute',
                'subagent',
              ]),
            )
            for (const tool of [
              'shell',
              'write',
              'execute',
              'subagent',
              'bash',
              'task',
            ]) {
              expect(resultOf(agent, tool), tool).toContain(refusalOf(agent))
            }
            for (const tool of ['shell', 'write', 'bash']) {
              expect(fs.existsSync(markerOf(tool, agent)), tool).toBe(false)
            }
            expect(titles).toContain(`probe-${agent}`)
            expect(titles).not.toContain(`by-execute-${agent}`)
            expect(children.get(agent)).toBe(0)
          },
        )

        test.each(['councillor', SEAT])(
          '%s is refused a plugin tool that only a pattern grant and a blanket allow match, and the tool does not run',
          (agent) => {
            expect(offered.get(agent)).toContain(PLUGIN_TOOL)
            expect(resultOf(agent, PLUGIN_TOOL)).toContain(refusalOf(agent))
            expect(ran(agent, PLUGIN_TOOL)).toBe(false)
          },
        )

        test.each(['councillor', SEAT])(
          '%s is refused aft_search when the councillor overlay denies it, in a session that offers it again',
          (agent) => {
            expect(offered.get(agent)).toContain(STAND_IN_TOOL)
            expect(resultOf(agent, STAND_IN_TOOL)).toContain(refusalOf(agent))
            expect(ran(agent, STAND_IN_TOOL)).toBe(false)
          },
        )
      },
    )
  })
}
