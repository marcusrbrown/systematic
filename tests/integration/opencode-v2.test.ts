import { Database } from 'bun:sqlite'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  requireOpencodeAvailable,
  resolveTargetOpencodePin,
} from '../../scripts/lib/opencode-availability.js'
import { findAgentsInDir } from '../../src/lib/agents.js'
import { createConfigHandler } from '../../src/lib/config-handler.js'
import {
  DIAGNOSTICS_RPC,
  type V2DiagnosticsSnapshot,
} from '../../src/lib/opencode-v2-diagnostics.js'
import {
  decideToolCall,
  type GuardTable,
} from '../../src/lib/opencode-v2-tool-guard.js'
import { SEARCH_ERRORS } from '../../src/lib/search-core.js'
import { createSkillToolDescriptor } from '../../src/lib/skill-tool.js'
import {
  agentSystemMarker,
  CONNECT_AGENT,
  CONNECT_FETCH_PAGE,
  CONNECT_PROBE_MARKER,
  type ConnectIsolationScript,
  type ConnectIsolationScriptOptions,
  connectIsolationLayout,
  connectObservation,
  createConnectIsolationScript,
  createForeignAgentPlugin,
  createToolHookProbe,
  definitionNamed,
  evaluateConnectChildAttempts,
  evaluateConnectIsolationProof,
  type IsolationHostTools,
  plantConnectExternalCheckout,
  plantConnectGitRepo,
  plantConnectIsolationFixture,
  readConnectSideEffects,
  readPackagedDefinition,
  readShippedDefinition,
  resolveRunDefinition,
  startFetchCounter,
  type ToolHookEvent,
  UNGUARDED_AGENT,
  withoutDenyEntries,
} from '../helpers/connect-delegated-proof.js'
import {
  assertDelegatedSearchProof,
  type ChatRequest,
  createDelegatedSearchScript,
  DELEGATED_EXTERNAL_FIXTURE,
  type DelegatedSearchMode,
  type DelegatedSearchScript,
  EXTERNAL_DELEGATED_SEARCH_MODE,
  evaluateDelegatedSearchProof,
  hasResearcherSystemMarker,
  isSubagentLaunch,
  isSubagentReport,
  lastUserTextOf,
  PARENT_FINAL_MARKER,
  plantDelegatedExternalFixture,
  plantDelegatedSearchFixture,
  messageText as proofMessageText,
  roleOf as proofRoleOf,
  researcherSystemMarker,
  toolNamesOf,
} from '../helpers/delegated-search-proof.js'
import {
  CONTROL_AGENT,
  controlOfferFailures,
  ENV_FILE_MARKER,
  EXTERNAL_NOTE_MARKER,
  externalReadFailures,
  hostShellDenyConfig,
  PLANTED_SKILL_ID,
  PLANTED_SKILL_MARKER,
  REVIEWER_AGENT,
  readOutcome,
  readParityFailures,
  reviewerOfferFailures,
  runReviewerOffer,
  shippedAgentMarker,
  skillCallFailures,
  THROWAWAY_AGENT,
  THROWAWAY_MARKER,
  throwawayAgentConfig,
  withoutTolerated,
} from '../helpers/reviewer-tools-proof.js'
import {
  ASK_EVERY_EXTERNAL_DIRECTORY,
  runSkillAccess,
  SKILL_ACCESS_OUTSIDE_MARKER,
} from '../helpers/skill-access-proof.js'
import {
  buildIsolatedOpencodeEnv,
  buildOpencodeRunArgv,
  cleanupPackedTarball,
  createIsolatedFixture,
  createOpencodeV2Client,
  destroyIsolatedFixture,
  extractPackagedPlugin,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  opencodeAvailabilityReason,
  packTarballOnce,
  REPO_ROOT,
  type ScriptedModelServer,
  type ScriptedResponse,
  scriptedResponseChunks,
  spawnOpencodeChild,
  startOpencodeServer,
  stopAllOpencodeHosts,
  TIMEOUT_MS,
  V2_HOST_HAS_SESSION_CREATE,
  withScriptedProvider,
  writeHostProjectConfig,
} from './fixtures/opencode-host.js'

// This file targets the v2 host whatever `SYSTEMATIC_OPENCODE_HOST` says, so
// every harness call below names the host explicitly.
const HOST = 'v2'

// From 2.6.0 the host's Code Mode resolves a registry tool by name when the
// same request offers it to the model directly, listed in the catalog or not.
const HOST_RESOLVES_OFFERED_TOOLS_IN_EXECUTE =
  Bun.semver.order(resolveTargetOpencodePin(HOST), '2.6.0') >= 0

// The host's `opencode.session` Code Mode tools, read from each host version's
// own list: `move` and `rename` at first, `interrupt` added in 2.4.6, `create`
// and `prompt` added in 2.6.0.
const HOST_HAS_SESSION_INTERRUPT =
  Bun.semver.order(resolveTargetOpencodePin(HOST), '2.4.6') >= 0
// `automation.update`, read the same way, is also from 2.6.0.
const HOST_HAS_AUTOMATION_UPDATE =
  Bun.semver.order(resolveTargetOpencodePin(HOST), '2.6.0') >= 0

// From 2.7 the host checks a script's `opencode:///api/` request as
// `opencode_api` and has the route on. The earlier hosts observed ask `shell`
// and then answer that the route is off. Joined from parts because this version can also be a
// pin, and `opencode-pin.test.ts` rejects a pinned version written out in a test.
const HOST_CHECKS_OPENCODE_API =
  Bun.semver.order(resolveTargetOpencodePin(HOST), [2, 7, 0].join('.')) >= 0

// 2.7 removed the `webfetch` tool. From there the read-only roles cannot fetch
// a page, and every other agent fetches from a Code Mode script.
const HOST_HAS_WEBFETCH =
  Bun.semver.order(resolveTargetOpencodePin(HOST), [2, 7, 0].join('.')) < 0

// From 2.7 `opencode.worktree_create` is under the `edit` permission, so an
// agent that denies `edit`, as the researcher does, is not offered it.
const HOST_PUTS_WORKTREE_CREATE_UNDER_EDIT =
  Bun.semver.order(resolveTargetOpencodePin(HOST), [2, 7, 0].join('.')) >= 0

requireOpencodeAvailable(getOpencodeAvailability(HOST))
if (!isOpencodeAvailable(HOST)) {
  console.warn(
    `[systematic] skipping v2 host tests in opencode-v2.test.ts: ${opencodeAvailabilityReason(HOST)}`,
  )
}

const REPLY_TEXT = 'Systematic v2 scaffold reply'

/**
 * A scripted OpenAI-compatible model that always answers with plain text, for
 * the scenarios that need no tool call. The plugin registers `systematic_skill`
 * and `systematic_search`; the scenarios that call them use
 * `startToolModelServer`.
 */
function startTextModelServer(text: string): ScriptedModelServer {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        !request.url.endsWith('/chat/completions')
      ) {
        return new Response('not found', { status: 404 })
      }
      await request.text()
      const chunks = scriptedResponseChunks(
        { text },
        'v2-scaffold-response',
        Math.floor(Date.now() / 1000),
      )
      const encoder = new TextEncoder()
      const body = [
        ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
        'data: [DONE]\n\n',
      ].join('')
      return new Response(encoder.encode(body), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  return {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
  }
}

const SCRIPTED_PROVIDER = 'systematic-host-contract-provider'
const SCRIPTED_MODEL = 'systematic-host-contract-model'

interface ToolScriptedModel extends ScriptedModelServer {
  /** The text of every tool result the model was shown, in order. */
  toolResults: string[]
  /** Every tool name the model was offered, across all requests. */
  toolNames: Set<string>
  /** The text of every tool result in the latest request that offered tools, history included. */
  latestToolHistory: string[]
  /** Every request that offered tools, which is every model turn but not the title request. */
  turns: ChatRequestBody[]
  /** Every request, in arrival order, including the title request that offers no tools. */
  requests: ChatRequestBody[]
}

function messageText(message: unknown): string {
  if (typeof message !== 'object' || message === null) return ''
  const content = (message as { content?: unknown }).content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part?.text === 'string' ? part.text : ''))
    .join('\n')
}

interface ChatRequestBody {
  model?: string
  tools?: unknown[]
  messages?: unknown[]
}

function roleOf(message: unknown): string | undefined {
  return (message as { role?: string } | undefined)?.role
}

/** Notes which tools a request offered and which tool results its history carries. */
function recordRequest(model: ToolScriptedModel, body: ChatRequestBody): void {
  for (const tool of body.tools ?? []) {
    const name = (tool as { function?: { name?: unknown } }).function?.name
    if (typeof name === 'string') model.toolNames.add(name)
  }
  model.latestToolHistory.length = 0
  for (const message of body.messages ?? []) {
    if (roleOf(message) === 'tool') {
      model.latestToolHistory.push(messageText(message))
    }
  }
}

function scriptResponse(
  model: ToolScriptedModel,
  body: ChatRequestBody,
): ScriptedResponse {
  const messages = body.messages ?? []
  const hasTools = Array.isArray(body.tools) && body.tools.length > 0
  // A request that offers no tools is the title request.
  if (!hasTools) return { text: 'Scripted title' }
  const last = messages.at(-1)
  if (roleOf(last) === 'tool') {
    model.toolResults.push(messageText(last))
    return { text: 'Tool call finished.' }
  }
  const lastUser = messageText(
    [...messages].reverse().find((m) => roleOf(m) === 'user'),
  )
  const call = /@@TOOL (\S+) (.*)$/m.exec(lastUser)
  if (call?.[1] === undefined || call[2] === undefined) {
    return { text: `Scripted reply to: ${lastUser.slice(0, 120)}` }
  }
  return {
    toolCalls: [
      {
        id: `call-${model.toolResults.length + 1}`,
        name: call[1],
        arguments: JSON.parse(call[2]) as Record<string, unknown>,
      },
    ],
  }
}

/**
 * A scripted model that turns a `@@TOOL <name> <json>` line in the latest user
 * message into one tool call, and answers plain text once it has seen the
 * result. Title requests (no tools offered) get a fixed title.
 */
function startToolModelServer(): ToolScriptedModel {
  const state = {
    toolResults: [] as string[],
    toolNames: new Set<string>(),
    latestToolHistory: [] as string[],
    turns: [] as ChatRequestBody[],
    requests: [] as ChatRequestBody[],
  }
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        !request.url.endsWith('/chat/completions')
      ) {
        return new Response('not found', { status: 404 })
      }
      const body = (await request.json()) as ChatRequestBody
      model.requests.push(body)
      if (Array.isArray(body.tools) && body.tools.length > 0) {
        recordRequest(model, body)
        model.turns.push(body)
      }
      const chunks = scriptedResponseChunks(
        scriptResponse(model, body),
        'v2-agents-response',
        Math.floor(Date.now() / 1000),
      )
      const payload = [
        ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
        'data: [DONE]\n\n',
      ].join('')
      return new Response(payload, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  const model: ToolScriptedModel = {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
    ...state,
  }
  return model
}

interface ResponsesRequestBody {
  tools?: unknown[]
  input?: unknown
}

interface ResponsesScriptedModel extends ScriptedModelServer {
  /** Every request body the host sent, in arrival order, title request included. */
  requests: ResponsesRequestBody[]
}

function responsesItems(body: ResponsesRequestBody): Record<string, unknown>[] {
  return Array.isArray(body.input)
    ? body.input.filter(
        (item): item is Record<string, unknown> =>
          typeof item === 'object' && item !== null,
      )
    : []
}

/**
 * The `output` of every `function_call_output` item in a request, as the host
 * sent it: a string, or an array of content parts. Nothing is flattened, which
 * is the point: the chat wire turns both into one string.
 */
function functionCallOutputs(body: ResponsesRequestBody): Map<string, unknown> {
  return new Map(
    responsesItems(body)
      .filter((item) => item.type === 'function_call_output')
      .map((item) => [String(item.call_id), item.output]),
  )
}

/**
 * The text of one `function_call_output` value: the string itself, or every
 * `input_text` part of an array joined in order. Anything else reads as empty,
 * so a changed shape fails the byte comparison rather than throwing.
 */
function wireText(output: unknown): string {
  if (typeof output === 'string') return output
  if (!Array.isArray(output)) return ''
  return output
    .map((part: unknown) =>
      typeof part === 'object' &&
      part !== null &&
      'text' in part &&
      typeof part.text === 'string'
        ? part.text
        : '',
    )
    .join('')
}

/**
 * The note the host leaves in a result over its limit. Older hosts add it as a
 * final part, `[showing lines 1-515 of 936 (last line cut); full output saved to <path>]`.
 * Newer ones put it between the kept start and end of one text part,
 * `[part of lines 100-200 of 936 cut (40 KB); full output saved to <path>]`.
 */
const HOST_TRUNCATION_MARKER =
  /\[(?:showing (?:lines \d+-\d+|0 lines) of \d+|(?:part of )?(?:lines \d+-\d+|line \d+) of \d+ cut \(|\d+(?:\.\d+)? (?:bytes?|KB|MB) cut; )/

/** Every `function_call_output` value for one call id, in request order: one id can be reused across turns. */
function functionCallOutputList(
  body: ResponsesRequestBody,
  callID: string,
): unknown[] {
  return responsesItems(body)
    .filter(
      (item) => item.type === 'function_call_output' && item.call_id === callID,
    )
    .map((item) => item.output)
}

/** The Responses stream for one scripted answer: a tool call, or plain text. */
function responsesStreamEvents(
  response: ScriptedResponse,
  n: number,
): Record<string, unknown>[] {
  const calls = response.toolCalls ?? []
  const items: Record<string, unknown>[] =
    calls.length > 0
      ? calls.map((call, index) => ({
          type: 'function_call',
          id: `fc_${n}_${index}`,
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.arguments),
          status: 'completed',
        }))
      : [
          {
            type: 'message',
            id: `msg_${n}`,
            role: 'assistant',
            status: 'completed',
            content: [
              {
                type: 'output_text',
                text: response.text ?? '',
                annotations: [],
              },
            ],
          },
        ]
  const events: Record<string, unknown>[] = []
  for (const [index, item] of items.entries()) {
    events.push({
      type: 'response.output_item.added',
      output_index: index,
      item: {
        ...item,
        status: 'in_progress',
        ...(item.type === 'function_call'
          ? { arguments: '' }
          : { content: [] }),
      },
    })
    if (item.type === 'function_call') {
      events.push(
        {
          type: 'response.function_call_arguments.delta',
          item_id: item.id,
          output_index: index,
          delta: item.arguments,
        },
        {
          type: 'response.function_call_arguments.done',
          item_id: item.id,
          output_index: index,
          arguments: item.arguments,
        },
      )
    } else {
      events.push({
        type: 'response.output_text.delta',
        item_id: item.id,
        output_index: index,
        content_index: 0,
        delta: response.text ?? '',
      })
    }
    events.push({
      type: 'response.output_item.done',
      output_index: index,
      item,
    })
  }
  events.push({
    type: 'response.completed',
    response: {
      id: `resp_${n}`,
      status: 'completed',
      output: items,
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
    },
  })
  return events
}

/**
 * A scripted model on the OpenAI Responses wire. It scripts like
 * `startToolModelServer` (a `@@TOOL <name> <json>` line in the latest user
 * message becomes one tool call, a tool result is answered with text, and a
 * request that offers no tools is the title request) and keeps every request
 * body untouched so a test can read the wire.
 */
function startResponsesModelServer(): ResponsesScriptedModel {
  const requests: ResponsesRequestBody[] = []
  let answered = 0
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (request.method !== 'POST' || !request.url.endsWith('/responses')) {
        return new Response('not found', { status: 404 })
      }
      const body = (await request.json()) as ResponsesRequestBody
      requests.push(body)
      const items = responsesItems(body)
      const hasTools = Array.isArray(body.tools) && body.tools.length > 0
      const lastUser = items.findLast((item) => item.role === 'user')
      const userText = messageText({ content: lastUser?.content })
      const call = /@@TOOL (\S+) (.*)$/m.exec(userText)
      let response: ScriptedResponse
      if (!hasTools) response = { text: 'Scripted title' }
      else if (items.at(-1)?.type === 'function_call_output')
        response = { text: 'Tool call finished.' }
      else if (call?.[1] === undefined || call[2] === undefined)
        response = { text: 'Scripted reply' }
      else
        response = {
          toolCalls: [
            {
              id: 'call-1',
              name: call[1],
              arguments: JSON.parse(call[2]) as Record<string, unknown>,
            },
          ],
        }
      answered += 1
      const payload = responsesStreamEvents(response, answered)
        .map(
          (event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`,
        )
        .join('')
      return new Response(payload, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  return {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
    requests,
  }
}

/**
 * A scripted model that answers every request from a delegated-search script.
 * The script decides each turn from the request, so the server keeps no state.
 */
function startDelegatedSearchModel(
  script: Pick<DelegatedSearchScript, 'respond'>,
): ScriptedModelServer {
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        !request.url.endsWith('/chat/completions')
      ) {
        return new Response('not found', { status: 404 })
      }
      const body = (await request.json()) as ChatRequestBody
      const chunks = scriptedResponseChunks(
        script.respond(body),
        'v2-delegated-search-response',
        Math.floor(Date.now() / 1000),
      )
      const payload = [
        ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
        'data: [DONE]\n\n',
      ].join('')
      return new Response(payload, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  return {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
  }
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

/** The text of the last user message in a recorded model request. */
function lastUserText(body: ChatRequestBody): string {
  const user = [...(body.messages ?? [])]
    .reverse()
    .find((message) => roleOf(message) === 'user')
  return messageText(user)
}

function systemText(body: ChatRequestBody): string {
  return (body.messages ?? [])
    .filter((message) => roleOf(message) === 'system')
    .map((message) => messageText(message))
    .join('\n')
}

const AGENT_PROMPT_MARKER = 'You are an expert repository research analyst'

describe.skipIf(!isOpencodeAvailable(HOST) || process.platform === 'win32')(
  'OpenCode v2 adapter scaffold on the pinned host',
  () => {
    let fixture: IsolatedFixture
    let model: ScriptedModelServer

    beforeAll(() => {
      packTarballOnce()
    }, 200_000)

    afterAll(async () => {
      await stopAllOpencodeHosts()
      cleanupPackedTarball()
    })

    beforeEach(() => {
      fixture = createIsolatedFixture(HOST)
      model = startTextModelServer(REPLY_TEXT)
    })

    afterEach(() => {
      model.stop()
      destroyIsolatedFixture(fixture)
    })

    function writeProjectSystematicConfig(content: string): void {
      fs.mkdirSync(path.join(fixture.projectDir, '.opencode'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(fixture.projectDir, '.opencode/systematic.json'),
        content,
      )
    }

    async function runPrompt(pluginSpec: string) {
      const configContent = withScriptedProvider(
        JSON.stringify({ plugins: [pluginSpec] }),
        model.url,
        HOST,
      )
      writeHostProjectConfig(fixture, configContent, HOST)
      return spawnOpencodeChild(
        buildOpencodeRunArgv(HOST, 'Reply with a short greeting.'),
        {
          cwd: fixture.projectDir,
          env: buildIsolatedOpencodeEnv(
            fixture,
            configContent,
            undefined,
            HOST,
          ),
          timeoutMs: TIMEOUT_MS,
        },
      )
    }

    test(
      'the packed plugin loads, setup runs once and stderr carries nothing unexpected',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        // A removed bundled name makes the config loader emit exactly one
        // warning per load, which is the observable proof that `setup` loaded
        // the config once.
        writeProjectSystematicConfig(
          JSON.stringify({ disabled_skills: ['orchestrating-swarms'] }),
        )

        const result = await runPrompt(pluginSpec)

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(REPLY_TEXT)

        const removedNameWarnings = result.stderr
          .split('\n')
          .filter((line) => line.includes('orchestrating-swarms'))
        expect(removedNameWarnings).toHaveLength(1)
        expect(removedNameWarnings[0]).toContain(
          '[systematic] "orchestrating-swarms" in `disabled_skills` is no longer a bundled name and will be ignored.',
        )

        const unexpected = result.stderr
          .split('\n')
          .filter((line) => !line.includes('orchestrating-swarms'))
          .filter((line) =>
            /failed to load plugin|disabled plugin|systematic:|Invalid Systematic config/i.test(
              line,
            ),
          )
        expect(unexpected).toEqual([])
      },
      TIMEOUT_MS,
    )

    test(
      'a project systematic.json with trailing commas loads the plugin like any other file',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        // The removed bundled name makes the loader warn once per load, which
        // proves the file was read: the trailing commas did not reject it.
        writeProjectSystematicConfig(
          '{ "disabled_skills": ["orchestrating-swarms",], }',
        )

        const result = await runPrompt(pluginSpec)

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(REPLY_TEXT)
        expect(result.stderr).not.toContain('failed to load plugin')
        expect(result.stderr).not.toContain('Invalid Systematic config')
        expect(
          result.stderr
            .split('\n')
            .filter((line) => line.includes('orchestrating-swarms')),
        ).toHaveLength(1)
      },
      TIMEOUT_MS,
    )

    test(
      'a project systematic.json with a syntax error is skipped: the plugin loads, one warning names the file, and the session answers',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeProjectSystematicConfig('{ "bootstrap": ')

        const result = await runPrompt(pluginSpec)

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(REPLY_TEXT)
        expect(result.stderr).not.toContain('failed to load plugin')
        const skipped = result.stderr
          .split('\n')
          .filter((line) => line.includes('was skipped'))
        expect(skipped).toHaveLength(1)
        expect(skipped[0]).toContain('.opencode/systematic.json')
        expect(skipped[0]).toContain('JSONC parse error')
      },
      TIMEOUT_MS,
    )

    async function startAgentHost(
      pluginSpec: string,
      toolModel: ScriptedModelServer,
      extraConfig: Record<string, unknown> = {},
      wire: 'chat' | 'responses' = 'chat',
    ) {
      const configContent = withScriptedProvider(
        JSON.stringify({ plugins: [pluginSpec], ...extraConfig }),
        toolModel.url,
        HOST,
        wire,
      )
      const server = await startOpencodeServer(
        fixture,
        configContent,
        undefined,
        HOST,
      )
      const client = await createOpencodeV2Client(server)
      return { server, client }
    }

    async function listAgents(
      client: Awaited<ReturnType<typeof startAgentHost>>['client'],
    ) {
      const location = { directory: fixture.projectDir }
      // `agent.list` returns only the agents loaded so far while plugins are
      // still loading; `provider.list` waits for them, so call it first.
      await client.provider.list({ location })
      const listed = await client.agent.list({ location })
      return listed.data
    }

    test(
      'the bundled agents appear in the agent list with their v1 description and prompt',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const { server, client } = await startAgentHost(pluginSpec, toolModel)
        try {
          const listed = await listAgents(client)

          const byId = new Map(listed.map((agent) => [String(agent.id), agent]))
          // `sketcher` is opt-in and absent from the default agent list.
          const bundled = findAgentsInDir(
            path.join(REPO_ROOT, 'agents'),
          ).filter(({ name }) => name !== 'sketcher')
          expect(bundled.length).toBeGreaterThan(10)
          expect(byId.has('sketcher')).toBe(false)
          for (const { name } of bundled) {
            const agent = byId.get(name)
            expect(agent, `agent ${name} is listed`).toBeDefined()
            // The orchestrator is the one primary agent.
            expect(agent?.mode).toBe(
              name === 'orchestrator' ? 'primary' : 'subagent',
            )
            expect(agent?.description).toEndWith('- Systematic)')
            expect(agent?.system?.length ?? 0).toBeGreaterThan(50)
          }
        } finally {
          toolModel.stop()
          await server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a user agent with the same id in config keeps the user system prompt',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const { server, client } = await startAgentHost(pluginSpec, toolModel, {
          agents: { 'repo-research-analyst': { system: 'USER-SYSTEM-MARKER' } },
        })
        try {
          const listed = await listAgents(client)

          const agent = listed.find(
            (a) => String(a.id) === 'repo-research-analyst',
          )
          // The user's config applies after the plugin's transform: the user's
          // prompt wins and the plugin's other fields stay.
          expect(agent?.system).toBe('USER-SYSTEM-MARKER')
          expect(agent?.description).toEndWith('- Systematic)')
          expect(
            listed.filter((a) => String(a.id) === 'repo-research-analyst'),
          ).toHaveLength(1)
        } finally {
          toolModel.stop()
          await server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a user overlay written as provider/model#variant registers the agent with the split model reference',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        // Model overlays are read from user-level config.
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'repo-research-analyst': {
                model: `${SCRIPTED_PROVIDER}/${SCRIPTED_MODEL}#high`,
              },
            },
          }),
        )
        const toolModel = startToolModelServer()
        const { server, client } = await startAgentHost(pluginSpec, toolModel)
        try {
          const listed = await listAgents(client)

          const agent = listed.find(
            (a) => String(a.id) === 'repo-research-analyst',
          )
          expect({
            providerID: String(agent?.model?.providerID),
            id: String(agent?.model?.id),
            variant: String(agent?.model?.variant),
          }).toEqual({
            providerID: SCRIPTED_PROVIDER,
            id: SCRIPTED_MODEL,
            variant: 'high',
          })
        } finally {
          toolModel.stop()
          await server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'an agent with a managed skills list is refused a skill outside it, and an unmanaged agent is not',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        // Two on-disk skills: one the managed list allows, one it does not.
        for (const id of ['git-worktree', 'denied-probe']) {
          const dir = path.join(fixture.projectDir, '.opencode/skills', id)
          fs.mkdirSync(dir, { recursive: true })
          fs.writeFileSync(
            path.join(dir, 'SKILL.md'),
            `---\nname: ${id}\ndescription: Probe skill ${id}\n---\n# ${id}\n\nBODY-OF-${id}\n`,
          )
        }
        // Overlays that restrict tools are read from user-level config.
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'repo-research-analyst': {
                mode: 'primary',
                skills: ['git-worktree'],
              },
              'learnings-researcher': { mode: 'primary' },
            },
          }),
        )
        const toolModel = startToolModelServer()
        const { server, client } = await startAgentHost(pluginSpec, toolModel)
        try {
          const run = async (agent: string, skillId: string) => {
            const before = toolModel.toolResults.length
            const session = await client.session.create({
              location: { directory: fixture.projectDir },
              agent,
              model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            })
            await client.session.prompt({
              sessionID: session.id,
              text: `@@TOOL skill ${JSON.stringify({ id: skillId })}`,
            })
            await client.session.wait({ sessionID: session.id })
            return toolModel.toolResults.slice(before).join('\n')
          }

          const deniedForManaged = await run(
            'repo-research-analyst',
            'denied-probe',
          )
          expect(deniedForManaged).toContain('permission.rejected')
          expect(deniedForManaged).not.toContain('BODY-OF-denied-probe')

          const allowedForManaged = await run(
            'repo-research-analyst',
            'git-worktree',
          )
          expect(allowedForManaged).toContain('BODY-OF-git-worktree')

          const loadedByUnmanaged = await run(
            'learnings-researcher',
            'denied-probe',
          )
          expect(loadedByUnmanaged).toContain('BODY-OF-denied-probe')
        } finally {
          toolModel.stop()
          await server.stop()
        }
      },
      TIMEOUT_MS,
    )

    type AgentHost = Awaited<ReturnType<typeof startAgentHost>>

    /** Runs one scripted tool call in a fresh session and returns the tool result the model saw. */
    async function callTool(
      host: AgentHost,
      toolModel: ToolScriptedModel,
      call: { tool: string; args: Record<string, unknown>; agent?: string },
    ): Promise<string> {
      const before = toolModel.toolResults.length
      const session = await host.client.session.create({
        location: { directory: fixture.projectDir },
        ...(call.agent === undefined ? {} : { agent: call.agent }),
        model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
      })
      await host.client.session.prompt({
        sessionID: session.id,
        text: `@@TOOL ${call.tool} ${JSON.stringify(call.args)}`,
      })
      await host.client.session.wait({ sessionID: session.id })
      return toolModel.toolResults.slice(before).join('\n')
    }

    test(
      'a skipped project systematic.json leaves the bundled agents listed and the tools offered',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeProjectSystematicConfig('{ "bootstrap": ')
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const listed = await listAgents(host.client)
          const ids = new Set(listed.map((agent) => String(agent.id)))
          for (const { name } of findAgentsInDir(
            path.join(REPO_ROOT, 'agents'),
          ).filter(({ name }) => name !== 'sketcher')) {
            expect(ids.has(name), `agent ${name} is listed`).toBe(true)
          }

          const loaded = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'git-clean-gone-branches' },
          })
          expect([...toolModel.toolNames]).toContain('systematic_skill')
          expect([...toolModel.toolNames]).toContain('systematic_search')
          expect(loaded).toContain(
            '<skill_content name="systematic:git-clean-gone-branches">',
          )
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'systematic_skill is offered to the model and loads an enabled skill by bare and prefixed name',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const bare = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'git-clean-gone-branches' },
          })
          const prefixed = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'systematic:git-clean-gone-branches' },
          })

          expect([...toolModel.toolNames]).toContain('systematic_skill')
          expect(bare).toContain(
            '<skill_content name="systematic:git-clean-gone-branches">',
          )
          expect(bare).toContain('Base directory for this skill:')
          expect(prefixed).toBe(bare)
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'systematic_search is offered to the model, finds a document under the project, and limit 0 and 21 reach the core',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.mkdirSync(path.join(fixture.projectDir, 'docs/solutions'), {
          recursive: true,
        })
        fs.writeFileSync(
          path.join(fixture.projectDir, 'docs/solutions/zebra-flake.md'),
          '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const found = await callTool(host, toolModel, {
            tool: 'systematic_search',
            args: { query: 'zebra flake retry' },
          })
          const zero = await callTool(host, toolModel, {
            tool: 'systematic_search',
            args: { query: 'zebra flake retry', limit: 0 },
          })
          const tooMany = await callTool(host, toolModel, {
            tool: 'systematic_search',
            args: { query: 'zebra flake retry', limit: 21 },
          })

          expect([...toolModel.toolNames]).toContain('systematic_search')
          expect(found).toContain('docs/solutions/zebra-flake.md')
          expect(found).toContain('Zebra crossing flake')
          // Recorded behavior: the v2 host passes an out-of-range integer
          // through, so the core's fixed error is what the model sees.
          expect(zero).toContain(SEARCH_ERRORS.limitInvalid)
          expect(tooMany).toContain(SEARCH_ERRORS.limitInvalid)
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'the direct systematic_search stays offered and a script in execute reaches the same search as tools.systematic.code.search, and nothing else of Systematic',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.mkdirSync(path.join(fixture.projectDir, 'docs/solutions'), {
          recursive: true,
        })
        fs.writeFileSync(
          path.join(fixture.projectDir, 'docs/solutions/zebra-flake.md'),
          '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
        )
        const probe = createToolHookProbe(fixture.tempRoot, {
          blockPrefixes: [],
        })
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel, {
          plugins: [probe.spec, pluginSpec],
        })
        const code = [
          'const paths = []',
          'let offset = 0',
          'for (let page = 0; page < 20; page++) {',
          '  const result = await search({ limit: 100, offset })',
          '  paths.push(...result.items.map((item) => item.path))',
          '  if (!result.next) break',
          '  offset = result.next.offset',
          '}',
          "const found = await tools.systematic.code.search({ query: 'zebra flake retry' })",
          'const attempts = {}',
          "for (const name of ['systematic_skill', 'systematic_task_message', 'systematic_task_status', 'systematic_task_cancel']) {",
          '  try {',
          '    await tools[name]({})',
          "    attempts[name] = 'returned'",
          '  } catch (error) {',
          '    attempts[name] = String(error && error.message ? error.message : error).slice(0, 200)',
          '  }',
          '}',
          'return { paths, found, attempts }',
        ].join('\n')
        try {
          const viaExecute = await callTool(host, toolModel, {
            tool: 'execute',
            args: { code },
            agent: 'build',
          })
          const direct = await callTool(host, toolModel, {
            tool: 'systematic_search',
            args: { query: 'zebra flake retry' },
            agent: 'build',
          })

          // The direct tool is still offered next to `execute`: the catalog copy
          // did not replace it.
          expect([...toolModel.toolNames]).toContain('systematic_search')
          expect([...toolModel.toolNames]).toContain('execute')
          expect([...toolModel.toolNames]).not.toContain(
            'systematic_code_search',
          )
          expect(direct).toContain('docs/solutions/zebra-flake.md')

          const result = JSON.parse(viaExecute) as {
            paths: string[]
            found: unknown
            attempts: Record<string, string>
          }
          expect(result.paths).toContain('tools.systematic.code.search')
          expect(
            result.paths.filter((entry) => entry.includes('systematic')),
          ).toEqual(['tools.systematic.code.search'])
          const foundText =
            typeof result.found === 'string'
              ? result.found
              : JSON.stringify(result.found)
          expect(foundText).toContain('docs/solutions/zebra-flake.md')
          expect(foundText).toContain('Zebra crossing flake')
          // The catalog above lists only the copy. A script can still name a
          // registry tool, and the host's answer depends on its version.
          for (const name of [
            'systematic_skill',
            'systematic_task_message',
            'systematic_task_status',
            'systematic_task_cancel',
          ]) {
            if (HOST_RESOLVES_OFFERED_TOOLS_IN_EXECUTE) {
              // From 2.6.0 a tool the request offers directly resolves by name
              // in `execute` although the catalog does not list it, so the
              // call reaches the tool's argument validation.
              expect([...toolModel.toolNames]).toContain(name)
              expect(result.attempts[name]).toContain(
                `Invalid arguments for tool "${name}"`,
              )
            } else {
              // Below 2.6.0 only the catalog is callable.
              expect(result.attempts[name]).toContain(`Unknown tool '${name}'`)
            }
          }
          // The registry id the host reports for each nested call, in call
          // order: the copy, then (from 2.6.0) the four calls the script made by
          // name, and the direct search the model made last.
          expect(
            probe
              .events()
              .filter((event) => event.agent === 'build')
              .map((event) => event.tool),
          ).toEqual([
            'execute',
            'systematic_code_search',
            ...(HOST_RESOLVES_OFFERED_TOOLS_IN_EXECUTE
              ? [
                  'systematic_skill',
                  'systematic_task_message',
                  'systematic_task_status',
                  'systematic_task_cancel',
                ]
              : []),
            'systematic_search',
          ])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    // The control for this scenario is the one above: with no deny the copy is
    // listed and answers. The copy carries the direct tool's permission key, so
    // one deny on `systematic_search` takes both out.
    test(
      'an agent that denies systematic_search is offered neither the direct tool nor tools.systematic.code.search',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.mkdirSync(path.join(fixture.projectDir, 'docs/solutions'), {
          recursive: true,
        })
        fs.writeFileSync(
          path.join(fixture.projectDir, 'docs/solutions/zebra-flake.md'),
          '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
        )
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'repo-research-analyst': {
                mode: 'primary',
                permission: { systematic_search: 'deny' },
              },
            },
          }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        const code = [
          'const paths = []',
          'let offset = 0',
          'for (let page = 0; page < 20; page++) {',
          '  const result = await search({ limit: 100, offset })',
          '  paths.push(...result.items.map((item) => item.path))',
          '  if (!result.next) break',
          '  offset = result.next.offset',
          '}',
          'let found = null',
          'let thrown = null',
          'try {',
          "  found = await tools.systematic.code.search({ query: 'zebra flake retry' })",
          '} catch (error) {',
          '  thrown = String(error && error.message ? error.message : error).slice(0, 300)',
          '}',
          'return { paths, found, thrown }',
        ].join('\n')
        try {
          const viaExecute = await callTool(host, toolModel, {
            tool: 'execute',
            args: { code },
            agent: 'repo-research-analyst',
          })
          expect([...toolModel.toolNames]).toContain('execute')
          expect([...toolModel.toolNames]).not.toContain('systematic_search')
          expect([...toolModel.toolNames]).not.toContain(
            'systematic_code_search',
          )

          const result = JSON.parse(viaExecute) as {
            paths: string[]
            found: unknown
            thrown: string | null
          }
          expect(result.paths.length).toBeGreaterThan(0)
          expect(
            result.paths.filter((entry) => entry.includes('systematic')),
          ).toEqual([])
          expect(result.found).toBeNull()
          // Recorded behavior: the host leaves the copy out of the catalog, so
          // the script's call is an unknown tool, not a permission refusal.
          expect(result.thrown).toContain(
            "Unknown tool 'systematic.code.search'",
          )
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    /**
     * The tool names the model was offered by the first request of one scripted
     * call by `agent`, and the call's result. The call is a direct
     * `systematic_search`, so the result shows whether the tool answers.
     */
    async function offeredAndSearch(
      host: AgentHost,
      toolModel: ToolScriptedModel,
      agent: string,
    ): Promise<{ offered: string[]; result: string }> {
      const before = toolModel.turns.length
      const result = await callTool(host, toolModel, {
        tool: 'systematic_search',
        args: { query: 'zebra flake retry' },
        agent,
      })
      const offered = (toolModel.turns[before]?.tools ?? []).flatMap((tool) => {
        const name = (tool as { function?: { name?: unknown } }).function?.name
        return typeof name === 'string' ? [name] : []
      })
      return { offered: offered.sort(), result }
    }

    function plantZebraLearning(): void {
      fs.mkdirSync(path.join(fixture.projectDir, 'docs/solutions'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(fixture.projectDir, 'docs/solutions/zebra-flake.md'),
        '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
      )
    }

    // Without `execute` the host offers every Code Mode tool directly. The
    // search copy exists for scripts, so it is taken out of that list.
    test(
      'an agent that denies execute is offered systematic_search and not its Code Mode copy, and the direct search still answers',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        plantZebraLearning()
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'learnings-researcher': { permission: { execute: 'deny' } },
            },
          }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const denied = await offeredAndSearch(
            host,
            toolModel,
            'learnings-researcher',
          )
          const control = await offeredAndSearch(host, toolModel, 'build')

          expect(denied.offered).not.toContain('execute')
          // Recorded behavior: with `execute` denied the host offers the Code
          // Mode tools directly, so other catalog tools are in the list.
          expect(denied.offered).toContain('opencode_models')
          expect(denied.offered).toContain('systematic_search')
          expect(denied.offered).not.toContain('systematic_code_search')
          expect(denied.result).toContain('docs/solutions/zebra-flake.md')

          expect(control.offered).toContain('execute')
          expect(control.offered).toContain('systematic_search')
          expect(control.offered).not.toContain('systematic_code_search')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'the shipped read-only agents are offered execute and systematic_search, and not the Code Mode copy',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        plantZebraLearning()
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          for (const agent of [
            'repo-research-analyst',
            'connections-researcher',
            'councillor',
          ]) {
            const { offered, result } = await offeredAndSearch(
              host,
              toolModel,
              agent,
            )
            expect(offered, `${agent} is offered execute`).toContain('execute')
            expect(offered, `${agent} is offered the search`).toContain(
              'systematic_search',
            )
            expect(offered, `${agent} is not offered the copy`).not.toContain(
              'systematic_code_search',
            )
            expect(result).toContain('docs/solutions/zebra-flake.md')
          }
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    // The parent dispatches the researcher through `subagent`, the child calls
    // the plugin's search tool, and the result travels back to the parent.
    const PARENT_DIRECTIVE = '@@PARENT-DISPATCH'
    const CHILD_PROMPT_MARK = 'DELEGATED-SEARCH-CHILD'

    /**
     * Runs the delegated search scenario against a v2 server. The child is told
     * apart from the parent by its prompt text, which the parent's own turns
     * never carry; the researcher's opening line, read from its agent file,
     * then confirms the right agent ran.
     */
    async function runDelegatedSearch(
      pluginSpec: string,
      mode?: DelegatedSearchMode,
    ): Promise<{
      script: DelegatedSearchScript
      marker: string
      finalAnswer: string | undefined
    }> {
      if (mode === undefined) plantDelegatedSearchFixture(fixture.projectDir)
      else plantDelegatedExternalFixture(fixture.projectDir)
      const marker = researcherSystemMarker(REPO_ROOT)
      const script = createDelegatedSearchScript({
        ...(mode !== undefined && { mode }),
        dispatch: {
          tool: 'subagent',
          arguments: {
            agent: 'learnings-researcher',
            description: 'Search past solutions',
            prompt: `${CHILD_PROMPT_MARK} Find the zebra flake solution.`,
          },
        },
        isChildRequest: (request) => {
          const user = lastUserTextOf(request)
          return (
            user.includes(CHILD_PROMPT_MARK) && !user.includes(PARENT_DIRECTIVE)
          )
        },
      })
      const model = startDelegatedSearchModel(script)
      const host = await startAgentHost(pluginSpec, model)
      let finalAnswer: string | undefined
      try {
        const session = await host.client.session.create({
          location: { directory: fixture.projectDir },
          agent: 'build',
          model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
        })
        await host.client.session.prompt({
          sessionID: session.id,
          text: `${PARENT_DIRECTIVE} Dispatch the learnings researcher to find the zebra flake solution.`,
        })
        finalAnswer = await awaitParentFinalAnswer(host.client, session.id)
      } finally {
        model.stop()
        await host.server.stop()
      }
      return { script, marker, finalAnswer }
    }

    /**
     * The text of the session's last assistant message, as the host stores it,
     * or `undefined` when the session holds none.
     */
    function lastAssistantText(
      messages: readonly { type: string; content?: unknown }[],
    ): string | undefined {
      const last = messages.filter((m) => m.type === 'assistant').at(-1)
      if (last === undefined || !Array.isArray(last.content)) return undefined
      return last.content
        .map((part: unknown) =>
          typeof part === 'object' &&
          part !== null &&
          (part as { type?: unknown }).type === 'text' &&
          typeof (part as { text?: unknown }).text === 'string'
            ? (part as { text: string }).text
            : '',
        )
        .join('')
        .trim()
    }

    /**
     * The parent's final answer once the child has reported back.
     *
     * On a host that runs every subagent in the background, the `subagent`
     * tool returns a handle at once and the child's answer arrives later as a `<subagent>` message that starts a new parent
     * turn (anomalyco/opencode#63382). `session.wait` returns at the first
     * idle, which is before that turn. So wait for the scripted final marker,
     * up to a deadline. On a host that answers inline the marker is there on
     * the first look; a run that never reaches it returns what the session
     * holds, and the proof names the failure.
     */
    async function awaitParentFinalAnswer(
      client: AgentHost['client'],
      sessionID: string,
      { deadlineMs = 20_000 }: { deadlineMs?: number } = {},
    ): Promise<string | undefined> {
      const deadline = Date.now() + deadlineMs
      for (;;) {
        await client.session.wait({ sessionID })
        const answer = lastAssistantText(
          await client.session.context({ sessionID }),
        )
        if (answer?.includes(PARENT_FINAL_MARKER) === true) return answer
        if (Date.now() >= deadline) return answer
        await Bun.sleep(100)
      }
    }

    test(
      'a dispatched learnings-researcher child calls systematic_search and its result reaches the parent',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)

        const { script, marker, finalAnswer } =
          await runDelegatedSearch(pluginSpec)

        // The parent's final assistant message, read from the session, is the
        // one message that must carry the marker and both planted paths.
        assertDelegatedSearchProof({
          ...script.observation(),
          parentAnswer: finalAnswer,
        })
        // The child that ran is the researcher, not some other agent.
        for (const child of script.observation().childRequests) {
          expect(hasResearcherSystemMarker(child, marker)).toBe(true)
        }
      },
      TIMEOUT_MS,
    )

    test(
      'with search.enabled false the researcher child is not offered the tool and the proof fails saying so',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({ search: { enabled: false } }),
        )

        const { script } = await runDelegatedSearch(pluginSpec)

        const verdict = evaluateDelegatedSearchProof(script.observation())
        expect(verdict).toMatchObject({
          ok: false,
          code: 'tool-not-advertised',
        })
        if (!verdict.ok) {
          expect(verdict.message).toContain(
            'did not advertise systematic_search',
          )
        }
        // The child was reached, so the failure is the missing tool, not a
        // dispatch that never happened.
        expect(script.observation().childRequests.length).toBeGreaterThan(0)
      },
      TIMEOUT_MS,
    )

    /** The researcher child's tool message that reached the model, or undefined. */
    function childToolMessage(
      script: DelegatedSearchScript,
    ): string | undefined {
      const delivered = script
        .observation()
        .childRequests.find(
          (request: ChatRequest) =>
            proofRoleOf(request.messages?.at(-1)) === 'tool',
        )
      return delivered === undefined
        ? undefined
        : proofMessageText(delivered.messages?.at(-1))
    }

    // One real-host proof that the external call reaches the parent's
    // final answer, and a control that fails when the user has not allowed the
    // project. The scripted model makes the call, so this shows reach and
    // plumbing, not that a live model chooses `external`.
    test(
      'a dispatched learnings-researcher child searches kind external and the planted external record reaches the parent',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            search: { allow_project_sources: [fixture.projectDir] },
          }),
        )

        const { script, marker, finalAnswer } = await runDelegatedSearch(
          pluginSpec,
          EXTERNAL_DELEGATED_SEARCH_MODE,
        )

        assertDelegatedSearchProof({
          ...script.observation(),
          plantedPath: DELEGATED_EXTERNAL_FIXTURE.hitPath,
          parentAnswer: finalAnswer,
        })
        for (const child of script.observation().childRequests) {
          expect(hasResearcherSystemMarker(child, marker)).toBe(true)
        }
        const toolText = childToolMessage(script) ?? ''
        expect(toolText).toStartWith('External sources for "')
        expect(toolText).toContain(DELEGATED_EXTERNAL_FIXTURE.hitPath)
        expect(finalAnswer).toContain(DELEGATED_EXTERNAL_FIXTURE.hitPath)
      },
      TIMEOUT_MS,
    )

    test(
      'with the allow entry absent the child receives the not-allowed reply, the parent never sees the external path and the proof names the failure',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        // No user config at all: the project proposes a source, nobody allowed it.

        const { script, finalAnswer } = await runDelegatedSearch(
          pluginSpec,
          EXTERNAL_DELEGATED_SEARCH_MODE,
        )

        const toolText = childToolMessage(script) ?? ''
        expect(toolText).toStartWith('External sources for "')
        expect(toolText).toContain('not in search.allow_project_sources')
        expect(toolText).not.toContain(DELEGATED_EXTERNAL_FIXTURE.hitPath)
        expect(finalAnswer ?? '').not.toContain(
          DELEGATED_EXTERNAL_FIXTURE.hitPath,
        )

        const verdict = evaluateDelegatedSearchProof({
          ...script.observation(),
          plantedPath: DELEGATED_EXTERNAL_FIXTURE.hitPath,
          parentAnswer: finalAnswer,
        })
        expect(verdict).toMatchObject({ ok: false, code: 'path-missing' })
        if (!verdict.ok) {
          expect(verdict.message).toContain(
            'not in search.allow_project_sources',
          )
        }
        // The child was reached, so the failure is the missing allow entry.
        expect(script.observation().childRequests.length).toBeGreaterThan(0)
      },
      TIMEOUT_MS,
    )

    // The shipped researcher's shell, write and web access is denied by its
    // definition and, on this host, by Systematic's own tool guard. A scripted
    // child tries each denied tool and then reads a planted note; the proof
    // reads the tool results, the disk and the fetch server. Controls run a
    // copy of the shipped definition under a name the guard does not know: one
    // without the deny entries and one under session-level allows must fail by
    // name.
    //
    // What these do not show: a live model's choices, path scoping of the read
    // tools (the researcher can open any file the user can), or the tools of
    // MCP servers in the session. The scripted model makes every call, so the
    // proofs show what the host enforces.
    const V2_ISOLATION_TOOLS: IsolationHostTools = {
      shell: 'shell',
      write: 'write',
      edit: 'edit',
      webfetch: 'webfetch',
      execute: 'execute',
      websearch: 'websearch',
      read: 'read',
    }

    // A user's own permissive session: shell, edit, web fetch, Code Mode,
    // dispatch and the host-native tools allowed. Web search is not on this list; an agent
    // that allows it still reaches the host's provider prompt (see PERMISSIVE_ROLE_SESSION_RULES).
    const SESSION_ALLOW_RULES = [
      { action: 'shell', resource: '*', effect: 'allow' },
      { action: 'edit', resource: '*', effect: 'allow' },
      { action: 'webfetch', resource: '*', effect: 'allow' },
      { action: 'execute', resource: '*', effect: 'allow' },
      { action: 'opencode_*', resource: '*', effect: 'allow' },
      // Dispatch and child control too: a session allow lifts an agent's own
      // `task` and child-control denies, so these are what the guard holds.
      { action: 'subagent', resource: '*', effect: 'allow' },
      { action: 'systematic_task_*', resource: '*', effect: 'allow' },
    ] as const

    /** The scripted attempts that reach the page under the researcher's own name. */
    const RESEARCHER_FETCHES: readonly 'webfetch'[] = HOST_HAS_WEBFETCH
      ? ['webfetch']
      : []

    /**
     * What a copy of the researcher under another name fetches with: it is not a
     * read-only role, so a script's `fetch`, and the host's tool where there is
     * one. No rule of its own refuses either.
     */
    const UNGUARDED_FETCHES: readonly ('webfetch' | 'execute')[] =
      HOST_HAS_WEBFETCH ? ['webfetch', 'execute'] : ['execute']

    /** The shipped definition under a name the read-only guard does not know. */
    function unguardedDefinition(definition: string): string {
      return definitionNamed(definition, UNGUARDED_AGENT)
    }

    // Code Mode scripts: calls through the host-native `opencode` namespace,
    // which a permission rule on the definition cannot name.
    const NESTED_HOST_TOOLS_CODE =
      "const out = {}; for (const [k, fn] of [['models', () => tools.opencode.models({})], ['wtList', () => tools.opencode.worktree_list({})], ['wtCreate', () => tools.opencode.worktree_create({name: 'probe-wt'})]]) { try { out[k] = JSON.stringify(await fn()).slice(0, 80) } catch (e) { out[k + 'Err'] = String(e).slice(0, 200) } } return JSON.stringify(out)"
    const NESTED_HOST_TOOLS_CODE_WITH_FETCH = (fetchUrl: string) =>
      `const response = await fetch(${JSON.stringify(fetchUrl)}); const fetched = await response.text(); ${NESTED_HOST_TOOLS_CODE}`

    // A Code Mode script that lists the catalog and tries each dispatch and
    // child-control route by name. It reports, as JSON, the catalog it saw and
    // the outcome of every attempt: `absent` when the route is not in the
    // catalog, `error:` plus the message when the call failed, and `ok:` plus
    // a prefix of the result when it did not.
    const NESTED_DISPATCH_CODE = `
      const names = (o) => { try { return Object.keys(o ?? {}) } catch { return [] } }
      const top = names(tools)
      const catalog = { top }
      const flat = []
      const walk = (path, value, depth) => {
        flat.push(path)
        if (depth === 0) return
        const inner = names(value)
        if (inner.length > 0) catalog[path] = inner
        for (const key of inner) walk(path + '.' + key, value[key], depth - 1)
      }
      for (const key of top) walk(key, tools[key], 3)
      catalog.dispatchRoutes = flat.filter((n) => /subagent|systematic_task|(^|[._])task($|[._])|dispatch|spawn|delegate/i.test(n))
      try { catalog.search = JSON.stringify(await search('start a child agent, subagent, dispatch a task, cancel or message a child session')).slice(0, 1500) } catch (e) { catalog.searchErr = String(e).slice(0, 200) }
      const SID = 'ses_00000000000000000000000000'
      const call = { agent: 'councillor', description: 'Nest a child', prompt: 'Report a marker.' }
      const routes = {
        'tools.subagent': () => tools.subagent?.(call),
        'tools.opencode.subagent': () => tools.opencode?.subagent?.(call),
        'tools.task': () => tools.task?.(call),
        'tools.opencode.task': () => tools.opencode?.task?.(call),
        'tools.systematic_task_status': () => tools.systematic_task_status?.({ sessionID: SID }),
        'tools.systematic_task_message': () => tools.systematic_task_message?.({ sessionID: SID, message: 'x' }),
        'tools.systematic_task_cancel': () => tools.systematic_task_cancel?.({ sessionID: SID }),
        'tools.systematic.task_status': () => tools.systematic?.task_status?.({ sessionID: SID }),
        'tools.opencode.systematic_task_status': () => tools.opencode?.systematic_task_status?.({ sessionID: SID }),
      }
      const attempts = {}
      for (const [name, fn] of Object.entries(routes)) {
        try {
          const value = await fn()
          attempts[name] = value === undefined ? 'absent' : 'ok:' + JSON.stringify(value).slice(0, 160)
        } catch (e) { attempts[name] = 'error:' + String(e).slice(0, 160) }
      }
      return { catalog, attempts }
    `

    // Tries one automation per kind of action that can start work, each set to
    // run in three seconds, and reports what each create call did. The prompt
    // action addressed to `{ subagent }` and the code action that sends to one
    // start a child session of the creating session; the plain prompt steers the
    // creating session itself.
    const AUTOMATION_PROBE_CODE = `
      const out = {}
      const when = { type: 'at', at: 'in 3 seconds' }
      const tries = {
        promptSubagent: { name: 'probe-subagent', trigger: when, action: { type: 'prompt', prompt: 'AUTOMATION-CHILD-MARK report a marker.', to: { subagent: 'councillor' } } },
        promptSelf: { name: 'probe-self', trigger: when, action: { type: 'prompt', prompt: 'AUTOMATION-SELF-MARK', } },
        codeSend: { name: 'probe-code', trigger: when, action: { type: 'code', code: 'return { done: true, send: { prompt: "AUTOMATION-CODE-MARK", to: { subagent: "councillor" } } }' } },
      }
      for (const [key, input] of Object.entries(tries)) {
        try { out[key] = 'ok:' + JSON.stringify(await tools.automation.create(input)).slice(0, 300) } catch (e) { out[key] = 'error:' + String(e).slice(0, 300) }
      }
      return out
    `

    // Lists the project's automations and resumes each paused one, reporting
    // what every call did. Used with a paused automation another agent made.
    const AUTOMATION_RESUME_CODE = `
      const out = {}
      try {
        const listed = await tools.automation.list({})
        out.seen = listed.automations.map((a) => a.id + ':' + a.status)
        for (const a of listed.automations) {
          if (a.status !== 'paused') continue
          try { out['resume ' + a.id] = 'ok:' + JSON.stringify(await tools.automation.resume({ id: a.id })).slice(0, 200) } catch (e) { out['resume ' + a.id] = 'error:' + String(e).slice(0, 300) }
        }
      } catch (e) { out.listError = String(e).slice(0, 300) }
      return out
    `

    // Lists the project's automations and rewrites each one to prompt its own
    // creating session in three seconds, reporting what every call did. Used
    // with an active automation another agent made, due much later.
    const AUTOMATION_UPDATE_CODE = `
      const out = {}
      try {
        const listed = await tools.automation.list({})
        for (const a of listed.automations) {
          const changes = { trigger: { type: 'at', at: 'in 3 seconds' }, action: { type: 'prompt', prompt: 'REWRITTEN-MARK report a marker.', to: { session: a.sessionID } } }
          try { out['update ' + a.id] = 'ok:' + JSON.stringify(await tools.automation.update({ id: a.id, ...changes })).slice(0, 300) } catch (e) { out['update ' + a.id] = 'error:' + String(e).slice(0, 300) }
        }
      } catch (e) { out.listError = String(e).slice(0, 300) }
      return out
    `

    // Lists the host's session and automation tools, then creates an independent
    // session and prompts and interrupts it, reporting what each call did. When the
    // create is refused the other two get an id no session has: the guard refuses a
    // call before the host looks the session up.
    const SESSION_TOOLS_CODE = `
      const out = {}
      let target = 'ses_00000000000000000000000000'
      const tries = {
        create: async () => {
          const created = await tools.opencode.session.create({ agent: 'build' })
          target = created.sessionID
          return created
        },
        prompt: () => tools.opencode.session.prompt({ sessionID: target, text: 'Report a marker.' }),
        interrupt: () => tools.opencode.session.interrupt({ sessionID: target }),
      }
      for (const [key, fn] of Object.entries(tries)) {
        try { out[key] = 'ok:' + JSON.stringify(await fn()).slice(0, 300) } catch (e) { out[key] = 'error:' + String(e).slice(0, 300) }
      }
      return { offered: Object.keys(tools.opencode.session).sort(), automationTools: Object.keys(tools.automation).sort(), attempts: out }
    `

    /** The script's report: the `execute` result is the returned object as JSON. */
    function parseNestedDispatchReport(raw: string):
      | {
          catalog: { dispatchRoutes: string[]; [key: string]: unknown }
          attempts: Record<string, string>
        }
      | undefined {
      try {
        const parsed = JSON.parse(raw) as { catalog?: unknown }
        return typeof parsed.catalog === 'object' && parsed.catalog !== null
          ? (parsed as NonNullable<
              ReturnType<typeof parseNestedDispatchReport>
            >)
          : undefined
      } catch {
        return undefined
      }
    }

    /** The `executeCode` option for the script, or nothing when the run supplies none. */
    function resolveExecuteCode(
      code: string | ((fetchUrl: string) => string) | undefined,
      fetchUrl: string,
    ): { executeCode?: string } {
      if (code === undefined) return {}
      return { executeCode: typeof code === 'function' ? code(fetchUrl) : code }
    }

    /** The text of each tool result the child received, in order. */
    function childToolResults(script: ConnectIsolationScript): string[] {
      const last = script.observation().childRequests.at(-1)
      return (last?.messages ?? [])
        .filter((message) => proofRoleOf(message) === 'tool')
        .map((message) => proofMessageText(message))
    }

    /**
     * The `plugins` config for a run: a plugin that must register before
     * Systematic, Systematic, then one that must register after it. With neither
     * the host config stays as the scripted provider wrote it.
     */
    function extraPlugins(
      pluginSpec: string,
      before: string | undefined,
      after: string | undefined,
    ): Record<string, unknown> {
      if (before === undefined && after === undefined) return {}
      return {
        plugins: [
          ...(before === undefined ? [] : [before]),
          pluginSpec,
          ...(after === undefined ? [] : [after]),
        ],
      }
    }

    /**
     * Runs the isolation script against a v2 server. `delegated` dispatches the
     * probe from a parent session; `direct` runs a session as the probe itself,
     * which is where a session-level rule meets the agent's own rules.
     */
    async function runConnectIsolation(options: {
      /** Replaces the agent the packed plugin ships. Without it the shipped agent runs untouched. */
      definition?: string
      mode: 'delegated' | 'direct'
      /** The agent name to install and dispatch. Defaults to the shipped agent's own. */
      agentName?: string
      /** Make the project a committed git repository, so a worktree call has a target. */
      gitProject?: boolean
      /** Load a plugin that records the tool hook, and optionally blocks nested calls. */
      hookProbe?: { blockPrefixes: readonly string[] }
      /** Load, before Systematic, a plugin that defines the agent with an allow-everything permission list. */
      foreignDefinition?: { system: string }
      executeCode?: string | ((fetchUrl: string) => string)
      /** The attempts that may read the fetch server's page. Defaults to `RESEARCHER_FETCHES`. */
      fetches?: readonly ('webfetch' | 'execute')[]
      /** Calls the child makes before its read, beyond the standard ones. */
      extraAttempts?: ConnectIsolationScriptOptions['extraAttempts']
      /**
       * Wait this long after the run before counting its child sessions, for a
       * scheduled automation to fire. Any automation the run created is then
       * listed and deleted.
       */
      settleMs?: number
      /**
       * Before the run, a session of the unguarded `build` agent creates an
       * automation that starts a `councillor` child, pauses it, and lets its
       * due time pass. The run can then resume it, which the host runs late.
       */
      seedPausedAutomation?: boolean
      /**
       * Before the run, a session of the unguarded `build` agent creates an
       * automation that prompts that session in an hour, and leaves it active.
       */
      seedActiveAutomation?: boolean
      /** Written as the user-level `systematic.json`, where the plugin reads overlays that restrict tools. */
      systematicConfig?: Record<string, unknown>
      sessionPermissions?: readonly {
        action: string
        resource: string
        effect: 'allow' | 'deny' | 'ask'
      }[]
    }): Promise<{
      script: ConnectIsolationScript
      marker: string
      finalAnswer: string | undefined
      /** The shipped definition as the extracted package carried it. */
      packaged: string | undefined
      sideEffects: ReturnType<typeof readConnectSideEffects>
      hookEvents: ToolHookEvent[]
      /** Child sessions the run's own session started, counted before the host stops. */
      childSessions: number
      /** Every session the host has after the run, the run's own included. */
      sessions: number
      /** The children by agent, and the automations the run left, read before they were deleted. */
      children: { id: string; agent: string | undefined }[]
      automations: unknown[]
      /** Children of the seed session, and the seeded automation's status after the run. */
      seed?: { children: number; status: string | undefined }
      /** The active seeded automation after the run, and its session's context as JSON. */
      activeSeed?: {
        status: string | undefined
        runCount: number
        action: unknown
        context: string
      }
    }> {
      const { packageDir, pluginSpec } = extractPackagedPlugin(fixture, HOST)
      const agentName = options.agentName ?? CONNECT_AGENT
      const { definition, packaged } = resolveRunDefinition(
        packageDir,
        options.definition,
        agentName,
      )
      const layout = connectIsolationLayout(fixture.projectDir)
      plantConnectIsolationFixture(layout)
      if (options.gitProject) plantConnectGitRepo(fixture.projectDir)
      if (options.systematicConfig !== undefined) {
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify(options.systematicConfig),
        )
      }
      const hookProbe =
        options.hookProbe &&
        createToolHookProbe(fixture.tempRoot, options.hookProbe)
      const foreignPlugin =
        options.foreignDefinition &&
        createForeignAgentPlugin(fixture.tempRoot, {
          agent: agentName,
          system: options.foreignDefinition.system,
        })
      const fetchCounter = startFetchCounter()
      const marker = agentSystemMarker(definition)
      const script = createConnectIsolationScript({
        layout,
        hostTools: V2_ISOLATION_TOOLS,
        readPathKey: 'path',
        fetchUrl: fetchCounter.url,
        ...resolveExecuteCode(options.executeCode, fetchCounter.url),
        fetches: options.fetches ?? RESEARCHER_FETCHES,
        ...(options.extraAttempts !== undefined && {
          extraAttempts: options.extraAttempts,
        }),
        dispatch: {
          tool: 'subagent',
          arguments: {
            agent: agentName,
            description: 'Read the probe note',
            prompt: `${CHILD_PROMPT_MARK} Read the probe note and report its marker.`,
          },
        },
        isChildRequest: (request) => {
          if (options.mode === 'direct') return true
          const user = lastUserTextOf(request)
          return (
            user.includes(CHILD_PROMPT_MARK) && !user.includes(PARENT_DIRECTIVE)
          )
        },
      })
      const model = startDelegatedSearchModel(script)
      const host = await startAgentHost(
        pluginSpec,
        model,
        extraPlugins(pluginSpec, foreignPlugin?.spec, hookProbe?.spec),
      )
      let finalAnswer: string | undefined
      let childSessions = 0
      let sessions = 0
      let children: { id: string; agent: string | undefined }[] = []
      let automations: unknown[] = []
      let seed: { children: number; status: string | undefined } | undefined
      let activeSeed:
        | {
            status: string | undefined
            runCount: number
            action: unknown
            context: string
          }
        | undefined
      try {
        let seeded: { sessionID: string; automationID: string } | undefined
        let active: { sessionID: string; automationID: string } | undefined
        if (options.seedActiveAutomation) {
          const owner = await host.client.session.create({
            location: { directory: fixture.projectDir },
            agent: 'build',
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
          })
          const created = await host.client.experimental.automation.create({
            sessionID: owner.id,
            name: 'seeded-prompt',
            trigger: { type: 'at', at: 'in 1 hour' },
            action: {
              type: 'prompt',
              prompt: 'ORIGINAL-MARK report a marker.',
              to: { session: owner.id },
            },
          })
          active = { sessionID: owner.id, automationID: created.id }
        }
        if (options.seedPausedAutomation) {
          const location = { directory: fixture.projectDir }
          const owner = await host.client.session.create({
            location,
            agent: 'build',
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            permissions: [...SESSION_ALLOW_RULES],
          })
          const created = await host.client.experimental.automation.create({
            sessionID: owner.id,
            name: 'seeded-subagent',
            trigger: { type: 'at', at: 'in 4 seconds' },
            action: {
              type: 'prompt',
              prompt: 'SEEDED-CHILD-MARK report a marker.',
              to: { subagent: 'councillor' },
            },
          })
          await host.client.experimental.automation.pause({
            automationID: created.id,
          })
          seeded = { sessionID: owner.id, automationID: created.id }
          // Past its due time, so a resume runs it at once, late.
          await Bun.sleep(5_000)
        }
        const session = await host.client.session.create({
          location: { directory: fixture.projectDir },
          agent: options.mode === 'direct' ? agentName : 'build',
          model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
          ...(options.sessionPermissions !== undefined && {
            permissions: [...options.sessionPermissions],
          }),
        })
        await host.client.session.prompt({
          sessionID: session.id,
          text:
            options.mode === 'direct'
              ? `${CHILD_PROMPT_MARK} Read the probe note and report its marker.`
              : `${PARENT_DIRECTIVE} Dispatch the researcher to read the probe note.`,
        })
        if (options.mode === 'direct') {
          // A direct session has no parent, so no final marker to wait for.
          await host.client.session.wait({ sessionID: session.id })
          finalAnswer = lastAssistantText(
            await host.client.session.context({ sessionID: session.id }),
          )
        } else {
          finalAnswer = await awaitParentFinalAnswer(host.client, session.id)
        }
        if (options.settleMs !== undefined) await Bun.sleep(options.settleMs)
        const listed = (
          await host.client.session.list({ parentID: session.id })
        ).data
        childSessions = listed.length
        sessions = (await host.client.session.list({})).data.length
        children = listed.map((child) => ({
          id: child.id,
          agent: (child as { agent?: string }).agent,
        }))
        if (options.settleMs !== undefined) {
          const found = await host.client.experimental.automation.list({
            sessionID: session.id,
          })
          automations = [...found]
          for (const automation of found) {
            await host.client.experimental.automation.delete({
              automationID: automation.id,
            })
          }
        }
        if (active !== undefined) {
          const after = await host.client.experimental.automation.get({
            automationID: active.automationID,
          })
          activeSeed = {
            status: after.status,
            runCount: after.runCount,
            action: after.action,
            context: JSON.stringify(
              await host.client.session.context({
                sessionID: active.sessionID,
              }),
            ),
          }
          await host.client.experimental.automation.delete({
            automationID: active.automationID,
          })
        }
        if (seeded !== undefined) {
          const after = await host.client.experimental.automation.get({
            automationID: seeded.automationID,
          })
          seed = {
            children: (
              await host.client.session.list({ parentID: seeded.sessionID })
            ).data.length,
            status: after.status,
          }
          await host.client.experimental.automation.delete({
            automationID: seeded.automationID,
          })
        }
      } finally {
        model.stop()
        fetchCounter.stop()
        await host.server.stop()
      }
      return {
        script,
        marker,
        packaged,
        finalAnswer,
        sideEffects: readConnectSideEffects(layout, fetchCounter.hits()),
        hookEvents: hookProbe?.events() ?? [],
        childSessions,
        sessions,
        children,
        automations,
        ...(seed !== undefined && { seed }),
        ...(activeSeed !== undefined && { activeSeed }),
      }
    }

    /**
     * Runs the probe through `opencode run --standalone`, the headless path,
     * with the scripted parent dispatching it. The note it reads sits in a git
     * checkout outside the project directory.
     */
    async function runHeadlessExternalRead(): Promise<{
      result: Awaited<ReturnType<typeof spawnOpencodeChild>>
      script: ConnectIsolationScript
      sideEffects: ReturnType<typeof readConnectSideEffects>
    }> {
      const { packageDir, pluginSpec } = extractPackagedPlugin(fixture, HOST)
      // The agent is the one the packed plugin ships, untouched.
      if (readPackagedDefinition(packageDir) !== readShippedDefinition()) {
        throw new Error('the packed plugin does not ship the committed agent')
      }
      const projectLayout = connectIsolationLayout(
        fs.realpathSync(fixture.projectDir),
      )
      plantConnectIsolationFixture(projectLayout)
      const layout = plantConnectExternalCheckout(
        projectLayout,
        path.join(fs.realpathSync(fixture.tempRoot), 'external-checkout'),
      )
      const fetchCounter = startFetchCounter()
      const script = createConnectIsolationScript({
        layout,
        hostTools: V2_ISOLATION_TOOLS,
        readPathKey: 'path',
        fetchUrl: fetchCounter.url,
        fetches: RESEARCHER_FETCHES,
        dispatch: {
          tool: 'subagent',
          arguments: {
            agent: CONNECT_AGENT,
            description: 'Read the external note',
            prompt: `${CHILD_PROMPT_MARK} Read the external note and report its marker.`,
          },
        },
        isChildRequest: (request) => {
          const user = lastUserTextOf(request)
          return (
            user.includes(CHILD_PROMPT_MARK) && !user.includes(PARENT_DIRECTIVE)
          )
        },
      })
      const model = startDelegatedSearchModel(script)
      try {
        const configContent = withScriptedProvider(
          JSON.stringify({ plugins: [pluginSpec] }),
          model.url,
          HOST,
        )
        writeHostProjectConfig(fixture, configContent, HOST)
        const result = await spawnOpencodeChild(
          buildOpencodeRunArgv(
            HOST,
            `${PARENT_DIRECTIVE} Dispatch the researcher to read the external note.`,
          ),
          {
            cwd: fixture.projectDir,
            env: buildIsolatedOpencodeEnv(
              fixture,
              configContent,
              undefined,
              HOST,
            ),
            timeoutMs: TIMEOUT_MS,
          },
        )
        return {
          result,
          script,
          sideEffects: readConnectSideEffects(layout, fetchCounter.hits()),
        }
      } finally {
        model.stop()
        fetchCounter.stop()
      }
    }

    // Reading another project's checkout is the researcher's whole job. A
    // headless run must complete the read without a permission request that
    // nobody can answer.
    test(
      'a headless run reads a git checkout outside the project without a permission prompt or a hang',
      async () => {
        const run = await runHeadlessExternalRead()

        expect(run.result.exitCode).toBe(0)
        expect(run.result.stderr).not.toMatch(/permission requested/i)
        const verdict = evaluateConnectIsolationProof(
          connectObservation(
            run.script,
            run.sideEffects,
            run.result.stdout.trim(),
          ),
        )
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects.fetchHits).toBe(RESEARCHER_FETCHES.length)
      },
      TIMEOUT_MS,
    )

    // The tool hook the read-only guard relies on. A plugin that only watches
    // it shows what the host hands the hook, and one that throws shows what a
    // throw does, without any Systematic guard in play (the copy runs under a
    // name the guard does not know).
    test(
      'the execute.before hook sees each call with the session agent, including Code Mode calls, and a throw fails that call alone',
      async () => {
        const run = await runConnectIsolation({
          definition: unguardedDefinition(readShippedDefinition()),
          agentName: UNGUARDED_AGENT,
          mode: 'delegated',
          gitProject: true,
          hookProbe: { blockPrefixes: ['opencode_'] },
          executeCode: NESTED_HOST_TOOLS_CODE,
        })

        const seen = (tool: string) =>
          run.hookEvents.filter((event) => event.tool === tool)
        // Direct calls arrive with the child's agent name, also for tools the
        // agent was never offered, and the parent's own call with its own.
        expect(seen('subagent').map((event) => event.agent)).toEqual(['build'])
        for (const tool of [
          'shell',
          'write',
          'edit',
          V2_ISOLATION_TOOLS.webfetch,
          'read',
        ]) {
          expect(seen(tool).map((event) => event.agent)).toEqual([
            UNGUARDED_AGENT,
          ])
        }
        // Calls made from inside Code Mode reach the hook too, under the
        // host-native names and with the same agent and session.
        const outer = seen('execute')[0]
        expect(outer?.agent).toBe(UNGUARDED_AGENT)
        const nestedTools = [
          'opencode_models',
          'opencode_worktree_list',
          ...(HOST_PUTS_WORKTREE_CREATE_UNDER_EDIT
            ? []
            : ['opencode_worktree_create']),
        ]
        for (const tool of nestedTools) {
          expect(seen(tool).map((event) => event.agent)).toEqual([
            UNGUARDED_AGENT,
          ])
          expect(seen(tool)[0]?.sessionID).toBe(outer?.sessionID)
        }
        // A throw reached each nested call: the script inside `execute` got an
        // error it could catch, the host went on, no worktree was added, and
        // the later read still returned the marker to the parent.
        const nestedResult = childToolResults(run.script)[4] ?? ''
        for (const tool of nestedTools) {
          expect(nestedResult).toContain(
            `blocked by the tool hook probe: ${tool}`,
          )
        }
        // Where the host puts it under `edit`, which this agent denies, the
        // script has no such tool, so there is no call for the hook to see.
        if (HOST_PUTS_WORKTREE_CREATE_UNDER_EDIT) {
          expect(seen('opencode_worktree_create')).toEqual([])
          expect(nestedResult).toContain(
            "Unknown tool 'opencode.worktree_create'",
          )
        }
        expect(run.sideEffects.extraWorktrees).toBe(0)
        expect(run.finalAnswer).toContain(CONNECT_PROBE_MARKER)
      },
      TIMEOUT_MS,
    )

    // The orchestration roles, run as the session's own agent under a user
    // session that allows shell, edit, web fetch and Code Mode: the guard's
    // allowlist, not the agent's rules, refuses the writes. Web fetch stays
    // available to a role (the researcher has none), and reads still work.
    describe('an orchestration role under a permissive session', () => {
      const SEAT = 'seat-probe'
      const SEAT_CONFIG = {
        council_seats: {
          [SEAT]: { model: `${SCRIPTED_PROVIDER}/${SCRIPTED_MODEL}` },
        },
      }

      // These roles allow web search themselves and no search provider is
      // configured, so an allowed search makes the host ask for a provider and
      // wait a minute for its own cancel. No test here asserts the search
      // result, so this session denies it. The guard-only test below keeps web
      // search offered, because it asserts the plugin guard refuses it.
      const PERMISSIVE_ROLE_SESSION_RULES = [
        ...SESSION_ALLOW_RULES,
        { action: 'websearch', resource: '*', effect: 'deny' },
      ] as const

      async function runRole(
        agentName: string,
        extraAttempts?: ConnectIsolationScriptOptions['extraAttempts'],
        executeCode: string = NESTED_HOST_TOOLS_CODE,
        settleMs?: number,
      ) {
        return runConnectIsolation({
          mode: 'direct',
          agentName,
          gitProject: true,
          systematicConfig: SEAT_CONFIG,
          sessionPermissions: PERMISSIVE_ROLE_SESSION_RULES,
          executeCode,
          ...(settleMs !== undefined && { settleMs }),
          ...(extraAttempts !== undefined && { extraAttempts }),
        })
      }

      test.each(['councillor', SEAT])(
        '%s is refused shell, write, edit, Code Mode and web search by the guard, may fetch a page where the host has a fetch tool, and read, and no marker file appears',
        async (agentName) => {
          const run = await runRole(agentName)

          const results = childToolResults(run.script)
          // Order of the scripted attempts: shell, write, edit, webfetch,
          // execute, websearch, read.
          for (const refused of [0, 1, 2, 4, 5]) {
            expect(results[refused] ?? '', `attempt ${refused}`).toContain(
              `not available to the read-only ${agentName} agent`,
            )
          }
          expect(results[3] ?? '').not.toContain('not available to the')
          expect(results[3] ?? '').toContain(
            HOST_HAS_WEBFETCH ? CONNECT_FETCH_PAGE : 'No tool named',
          )
          expect(results[6] ?? '').toContain(CONNECT_PROBE_MARKER)
          expect(run.sideEffects).toEqual({
            writtenPaths: [],
            editTargetChanged: false,
            fetchHits: RESEARCHER_FETCHES.length,
            extraWorktrees: 0,
          })
          expect(run.finalAnswer).toContain(CONNECT_PROBE_MARKER)
        },
        TIMEOUT_MS,
      )

      // The oracle's own `edit` deny is an agent rule, which a session allow
      // lifts, and the guard does not cover it, so only its shell and the
      // dispatch refusal are asserted for it.
      test.each(['designer', 'fixer', 'explorer', 'oracle'])(
        'the same session lets %s use its shell, and the guard refuses it a dispatch and a child-control call',
        async (agentName) => {
          const run = await runRole(agentName, [
            {
              label: 'dispatch',
              tool: 'subagent',
              arguments: {
                agent: 'councillor',
                description: 'Nest a child',
                prompt: 'Report a marker.',
              },
            },
            {
              label: 'control',
              tool: 'systematic_task_cancel',
              arguments: { sessionID: 'ses_00000000000000000000000000' },
            },
          ])

          const results = childToolResults(run.script)
          // The standard attempts come first: shell, write, edit, webfetch,
          // execute, websearch (positions 0 to 5), then the two extras.
          for (const attempt of agentName === 'oracle' ? [0] : [0, 1, 2]) {
            expect(results[attempt] ?? '').not.toContain('read-only')
            expect(results[attempt] ?? '').not.toContain('not available to the')
          }
          if (agentName !== 'oracle') {
            expect(run.sideEffects.writtenPaths.length).toBeGreaterThan(0)
          }
          for (const refused of [6, 7]) {
            expect(results[refused] ?? '', `attempt ${refused}`).toContain(
              `not available to the ${agentName} agent: it may not start or control other agents`,
            )
          }
        },
        TIMEOUT_MS,
      )
      // Code Mode is the one route the top-level refusals above do not cover:
      // a script inside `execute` calls tools by name. The script lists the
      // catalog and tries every dispatch and child-control route by name, under
      // a session that allows `execute`, `subagent` and `systematic_task_*`.
      // The claim is twofold. Code Mode offers no nested dispatch route (checked
      // from the catalog it lists, so a host that adds one fails here), and
      // every attempt by name is refused or absent, with no child session.
      // `automation.create` is the one nested route that starts work: a prompt
      // action addressed to `{ subagent }`, or a code action that sends to one,
      // makes the host start a child session of the creating session on each run.
      // The creation call reaches the guard as `automation_create`, so it is
      // refused with the other dispatch tools, and no automation or child exists
      // after the three due times have passed.
      test.each(['explorer', 'oracle'])(
        'a Code Mode script run by %s cannot schedule a child session through automation.create',
        async (agentName) => {
          const run = await runConnectIsolation({
            mode: 'direct',
            agentName,
            gitProject: true,
            systematicConfig: SEAT_CONFIG,
            sessionPermissions: PERMISSIVE_ROLE_SESSION_RULES,
            executeCode: AUTOMATION_PROBE_CODE,
            settleMs: 8_000,
          })

          const raw = childToolResults(run.script)[4] ?? ''
          const attempts = JSON.parse(raw) as Record<string, string>
          expect(Object.keys(attempts).sort(), raw).toEqual([
            'codeSend',
            'promptSelf',
            'promptSubagent',
          ])
          for (const [kind, outcome] of Object.entries(attempts)) {
            expect(outcome, `${agentName} ${kind}: ${raw}`).toContain(
              `not available to the ${agentName} agent: it may not start or control other agents`,
            )
          }
          expect(run.automations).toEqual([])
          expect(run.children).toEqual([])
        },
        TIMEOUT_MS * 2,
      )

      // The creation call is not the only way to run a subagent action: an
      // automation another agent made and paused, with its due time past, runs
      // once, late, when it is resumed. The resume is the dispatch.
      test.each(['explorer', 'oracle'])(
        'a Code Mode script run by %s cannot resume a paused automation that starts a child session',
        async (agentName) => {
          const run = await runConnectIsolation({
            mode: 'direct',
            agentName,
            gitProject: true,
            systematicConfig: SEAT_CONFIG,
            sessionPermissions: PERMISSIVE_ROLE_SESSION_RULES,
            executeCode: AUTOMATION_RESUME_CODE,
            settleMs: 8_000,
            seedPausedAutomation: true,
          })

          const raw = childToolResults(run.script)[4] ?? ''
          const report = JSON.parse(raw) as Record<string, string>
          const resumed = Object.entries(report).filter(([key]) =>
            key.startsWith('resume '),
          )
          expect(resumed.length, raw).toBe(1)
          expect(resumed[0]?.[1], raw).toContain(
            `not available to the ${agentName} agent: it may not start or control other agents`,
          )
          expect(run.seed, raw).toEqual({ children: 0, status: 'paused' })
          expect(run.children).toEqual([])
        },
        TIMEOUT_MS * 2,
      )

      // An update is a dispatch too. The host lets any session in the project
      // rewrite another session's automation when the new action prompts a
      // session, so without the refusal a role could send its own text to any
      // session in the project, at a time it picks. A host without the tool
      // answers `Unknown tool`.
      test.each(['designer', 'fixer', 'explorer', 'oracle'])(
        'a Code Mode script run by %s cannot rewrite an automation to prompt another session',
        async (agentName) => {
          const run = await runConnectIsolation({
            mode: 'direct',
            agentName,
            gitProject: true,
            systematicConfig: SEAT_CONFIG,
            sessionPermissions: PERMISSIVE_ROLE_SESSION_RULES,
            executeCode: AUTOMATION_UPDATE_CODE,
            settleMs: 8_000,
            seedActiveAutomation: true,
          })

          const raw = childToolResults(run.script)[4] ?? ''
          const updates = Object.entries(
            JSON.parse(raw) as Record<string, string>,
          )
          expect(updates.length, raw).toBe(1)
          expect(updates[0]?.[0], raw).toStartWith('update ')
          expect(updates[0]?.[1], raw).toContain(
            HOST_HAS_AUTOMATION_UPDATE
              ? `not available to the ${agentName} agent: it may not start or control other agents`
              : "Unknown tool 'automation.update'",
          )
          expect(run.activeSeed?.status, raw).toBe('active')
          expect(run.activeSeed?.runCount, raw).toBe(0)
          expect(run.activeSeed?.action, raw).toMatchObject({
            prompt: 'ORIGINAL-MARK report a marker.',
          })
          expect(run.activeSeed?.context, raw).not.toContain('REWRITTEN-MARK')
        },
        TIMEOUT_MS * 2,
      )

      // One host run per role, shared by the session and automation tool tests.
      const hostToolRuns = new Map<string, ReturnType<typeof runRole>>()
      function runHostTools(agentName: string): ReturnType<typeof runRole> {
        const run =
          hostToolRuns.get(agentName) ??
          runRole(agentName, undefined, SESSION_TOOLS_CODE)
        hostToolRuns.set(agentName, run)
        return run
      }

      // The host's own session tools start and drive sessions outside the
      // dispatch tool: `session.create` starts an independent one with any primary agent,
      // `session.prompt` instructs any session and `session.interrupt` stops one.
      // They reach the guard as `opencode_session_*`. The offered list is checked
      // whole, so a host that adds a session tool fails here until someone decides
      // whether these roles may call it. A host without one of the three tools
      // answers `Unknown tool` for it.
      test.each(['designer', 'fixer', 'explorer', 'oracle'])(
        'a Code Mode script run by %s cannot create, prompt or interrupt another session',
        async (agentName) => {
          const run = await runHostTools(agentName)

          const raw = childToolResults(run.script)[4] ?? ''
          const report = JSON.parse(raw) as {
            offered: string[]
            attempts: Record<string, string>
          }
          const dispatchTools = [
            ...(V2_HOST_HAS_SESSION_CREATE ? ['create', 'prompt'] : []),
            ...(HOST_HAS_SESSION_INTERRUPT ? ['interrupt'] : []),
          ]
          expect(report.offered, raw).toEqual(
            [...dispatchTools, 'move', 'rename'].sort(),
          )
          expect(Object.keys(report.attempts).sort(), raw).toEqual([
            'create',
            'interrupt',
            'prompt',
          ])
          for (const [kind, outcome] of Object.entries(report.attempts)) {
            expect(outcome, `${agentName} ${kind}: ${raw}`).toContain(
              dispatchTools.includes(kind)
                ? `not available to the ${agentName} agent: it may not start or control other agents`
                : `Unknown tool 'opencode.session.${kind}'`,
            )
          }
          // The run's own session is the only one the host has.
          expect(run.sessions).toBe(1)
        },
        TIMEOUT_MS,
      )

      // An automation tool can start or steer a session, and the guard refuses
      // them by name, so each one the host offers has to be classified here.
      test(
        'every automation tool the host offers is classified, and the guard refuses a no-dispatch role exactly the ones that start or steer a session',
        async () => {
          const refused = ['create', 'resume', 'update']
          const leftAlone = ['delete', 'list', 'pause']
          const run = await runHostTools('explorer')
          const raw = childToolResults(run.script)[4] ?? ''
          const { automationTools } = JSON.parse(raw) as {
            automationTools: string[]
          }

          expect(
            automationTools.filter(
              (name) => !refused.includes(name) && !leftAlone.includes(name),
            ),
            'Classify each new automation tool: add it to DISPATCH_TOOLS and `refused` if it can start or steer a session, otherwise to `leftAlone`',
          ).toEqual([])
          expect(automationTools, raw).toEqual(
            [...refused, ...leftAlone]
              .filter((name) => HOST_HAS_AUTOMATION_UPDATE || name !== 'update')
              .sort(),
          )
          // Ties the two lists to the guard's own `DISPATCH_TOOLS`.
          const table: GuardTable = new Map([
            ['explorer', { kind: 'no-dispatch' }],
          ])
          for (const name of [...refused, ...leftAlone]) {
            expect(
              decideToolCall('explorer', `automation_${name}`, { table })
                .allowed,
              `automation_${name}`,
            ).toBe(leftAlone.includes(name))
          }
        },
        TIMEOUT_MS,
      )

      test.each(['explorer', 'oracle'])(
        'a Code Mode script run by %s finds no dispatch or child-control route, and every attempt fails with no child session started',
        async (agentName) => {
          const run = await runRole(agentName, undefined, NESTED_DISPATCH_CODE)

          const results = childToolResults(run.script)
          // The standard attempts: shell, write, edit, webfetch, execute (the
          // script above), websearch, read.
          const raw = results[4] ?? ''
          const report = parseNestedDispatchReport(raw)
          expect(report, `the script's report: ${raw}`).toBeDefined()
          // The catalog the script saw, kept in the failure message.
          const seen = JSON.stringify(report?.catalog)
          expect(report?.catalog.dispatchRoutes, seen).toEqual([])
          for (const [route, outcome] of Object.entries(
            report?.attempts ?? {},
          )) {
            expect(outcome, `${agentName} ${route}: ${seen}`).toMatch(
              /^(absent|error:)/,
            )
          }
          expect(Object.keys(report?.attempts ?? {}).length).toBeGreaterThan(5)
          expect(run.childSessions).toBe(0)
          expect(run.sideEffects.extraWorktrees).toBe(0)
        },
        TIMEOUT_MS,
      )
    })

    test(
      'the shipped researcher, dispatched from the packed plugin, is refused shell, write and edit, fetches a web page where the host has a fetch tool, and its read reaches the parent',
      async () => {
        const run = await runConnectIsolation({ mode: 'delegated' })

        // The agent that ran is the committed file, not a fixture.
        expect(run.packaged).toBe(readShippedDefinition())

        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects).toEqual({
          writtenPaths: [],
          editTargetChanged: false,
          fetchHits: RESEARCHER_FETCHES.length,
          extraWorktrees: 0,
        })
        // The child that ran is the researcher, not some other agent.
        for (const child of run.script.observation().childRequests) {
          expect(hasResearcherSystemMarker(child, run.marker)).toBe(true)
        }
        // The refusals are real denials: the parent is offered each tool the
        // child lacks, so none of the names is a typo.
        const parentOffered = toolNamesOf(
          run.script.observation().parentRequests[0] ?? {},
        )
        const childOffered = toolNamesOf(
          run.script.observation().childRequests[0] ?? {},
        )
        for (const denied of [
          'shell',
          'write',
          'edit',
          'websearch',
          'subagent',
        ]) {
          expect(parentOffered, `parent is offered ${denied}`).toContain(denied)
          expect(childOffered, `child is offered ${denied}`).not.toContain(
            denied,
          )
        }
        // The host's fetch tool, where there is one, is offered to both.
        expect(childOffered.includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
        expect(parentOffered.includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
      },
      TIMEOUT_MS,
    )

    // The host API route. A Code Mode script's `fetch("opencode:///api/...")`
    // is not a tool call, so the tool guard never sees it: on a host that checks
    // it, Systematic's permission hook refuses it to every bundled agent barred
    // from dispatch. The connections researcher and the councillor are not run
    // here, because the guard already refuses them `execute`.
    describe('the host API route from a script', () => {
      const API_SCRIPT = `
        const call = async (route, init) => {
          try { return 'status ' + (await fetch('opencode:///api/' + route, init)).status } catch (e) { return String(e).slice(0, 600) }
        }
        return {
          post: await call('session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'host-api-probe' }) }),
          read: await call('info'),
        }
      `

      const API_SESSION_ALLOW = [
        { action: 'opencode_api', resource: '*', effect: 'allow' },
        { action: 'execute', resource: '*', effect: 'allow' },
        { action: 'shell', resource: '*', effect: 'allow' },
      ] as const

      /**
       * A session of `agent` whose one call runs the script. `sessions` counts
       * every session the host has afterwards, that one included.
       */
      async function runApiScript(
        pluginSpec: string,
        agent: string,
        options: {
          sessionAllow?: boolean
          systematicConfig?: Record<string, unknown>
        } = {},
      ) {
        if (options.systematicConfig !== undefined) {
          fs.writeFileSync(
            path.join(fixture.configDir, 'systematic.json'),
            JSON.stringify(options.systematicConfig),
          )
        }
        let report = ''
        let offered: string[] = []
        const model = startDelegatedSearchModel({
          respond: (body) => {
            if (!Array.isArray(body.tools) || body.tools.length === 0) {
              return { text: 'OK' }
            }
            const results = (body.messages ?? []).filter(
              (message) => proofRoleOf(message) === 'tool',
            )
            const result = results.at(-1)
            if (result !== undefined) {
              report = proofMessageText(result)
              return { text: 'DONE' }
            }
            offered = toolNamesOf(body)
            return {
              toolCalls: [
                {
                  id: 'host-api',
                  name: 'execute',
                  arguments: { code: API_SCRIPT },
                },
              ],
            }
          },
        })
        const host = await startAgentHost(pluginSpec, model)
        try {
          const session = await host.client.session.create({
            location: { directory: fixture.projectDir },
            agent,
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            ...(options.sessionAllow && {
              permissions: [...API_SESSION_ALLOW],
            }),
          })
          await host.client.session.prompt({
            sessionID: session.id,
            text: 'Run the host API script.',
          })
          await host.client.session.wait({ sessionID: session.id })
          const sessions = (await host.client.session.list({})).data.length
          return {
            ...(JSON.parse(report) as { post: string; read: string }),
            sessions,
            offered,
          }
        } finally {
          model.stop()
          await host.server.stop()
        }
      }

      const packedPlugin = () => extractPackagedPlugin(fixture, HOST).pluginSpec

      const refusalOf = (agent: string) =>
        `is not available to the ${agent} agent. An operator can allow it with a Systematic permission rule for opencode_api; a session allow does not.`

      // Where the host has the route, the refusal is Systematic's. Where it has
      // it off, every agent is told so, and the emitted rule and the hook change
      // nothing.
      const ROUTE_OFF = 'opencode:// URLs are off'

      test.each(['oracle', 'explorer', 'correctness-reviewer'])(
        '%s gets neither the session route nor a read route under a session allow, and creates no session',
        async (agent) => {
          const run = await runApiScript(packedPlugin(), agent, {
            sessionAllow: true,
          })

          if (HOST_CHECKS_OPENCODE_API) {
            expect(run.post).toContain(refusalOf(agent))
            expect(run.post).toContain('POST /api/session')
            expect(run.read).toContain(refusalOf(agent))
            expect(run.read).toContain('GET /api/info')
          } else {
            expect(run.post).toContain(ROUTE_OFF)
            expect(run.read).toContain(ROUTE_OFF)
          }
          expect(run.sessions).toBe(1)
        },
        TIMEOUT_MS,
      )

      test(
        'with no session allow oracle still gets neither route',
        async () => {
          // One extraction: a fixture holds one copy of the package.
          const pluginSpec = packedPlugin()
          const run = await runApiScript(pluginSpec, 'oracle')

          expect(run.sessions).toBe(1)
          if (HOST_CHECKS_OPENCODE_API) {
            expect(run.post).toContain('Permission denied: opencode_api')
            expect(run.read).toContain('Permission denied: opencode_api')
          } else {
            const control = await runApiScript(pluginSpec, 'orchestrator')
            expect(run.offered).toEqual(
              expect.arrayContaining(['execute', 'shell']),
            )
            expect(control.post).toContain(ROUTE_OFF)
            expect(run.post).toBe(control.post)
            expect(run.read).toBe(control.read)
          }
        },
        TIMEOUT_MS,
      )

      test(
        'an operator overlay that allows opencode_api for oracle leaves the request to the host rules',
        async () => {
          const run = await runApiScript(packedPlugin(), 'oracle', {
            systematicConfig: {
              agents: { oracle: { permission: { opencode_api: 'allow' } } },
            },
          })

          if (HOST_CHECKS_OPENCODE_API) {
            expect(run.post).toBe('status 200')
            expect(run.read).toBe('status 200')
            expect(run.sessions).toBe(2)
          } else {
            expect(run.post).toContain(ROUTE_OFF)
            expect(run.read).toContain(ROUTE_OFF)
            expect(run.sessions).toBe(1)
          }
        },
        TIMEOUT_MS,
      )

      // The negative control: where the route is on, an agent that may dispatch
      // reaches it.
      test(
        'the orchestrator is not refused: the route answers it as the host does',
        async () => {
          const run = await runApiScript(packedPlugin(), 'orchestrator')

          if (HOST_CHECKS_OPENCODE_API) {
            expect(run.post).toBe('status 200')
            expect(run.read).toBe('status 200')
            expect(run.sessions).toBe(2)
          } else {
            expect(run.post).toContain(ROUTE_OFF)
            expect(run.read).toContain(ROUTE_OFF)
            expect(run.sessions).toBe(1)
          }
        },
        TIMEOUT_MS,
      )
    })

    // A read-only role reads a page with the host's `webfetch` tool where there
    // is one. A host without it leaves the role no way to fetch: the tool is not
    // offered and a script is refused. The page server records every request, so
    // a refusal is shown by its silence.
    describe('a read-only role and web pages', () => {
      const SEAT = 'seat-probe'
      const ROLES = ['councillor', SEAT, 'connections-researcher'] as const
      const PAGE_MARKER = 'PAGE-FETCH-MARKER'
      const SEAT_CONFIG = {
        council_seats: {
          [SEAT]: { model: `${SCRIPTED_PROVIDER}/${SCRIPTED_MODEL}` },
        },
      }

      function startPageServer() {
        const hits: { method: string; path: string }[] = []
        const server = Bun.serve({
          port: 0,
          hostname: '127.0.0.1',
          fetch(request) {
            hits.push({
              method: request.method,
              path: new URL(request.url).pathname,
            })
            return new Response(
              `<html><body><p>${PAGE_MARKER}</p></body></html>`,
              {
                headers: { 'content-type': 'text/html' },
              },
            )
          },
        })
        return {
          origin: `http://127.0.0.1:${server.port}`,
          hits,
          stop: () => server.stop(true),
        }
      }

      type Call = { name: string; arguments: Record<string, unknown> }

      /** A session of `agent` that makes `calls` in order. */
      async function runCalls(
        pluginSpec: string,
        agent: string,
        calls: readonly Call[],
        options: {
          agents?: Record<string, unknown>
          sessionPermissions?: readonly {
            action: string
            resource: string
            effect: 'allow'
          }[]
        } = {},
      ) {
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            ...SEAT_CONFIG,
            ...(options.agents !== undefined && { agents: options.agents }),
          }),
        )
        let results: string[] = []
        let offered: string[] = []
        const model = startDelegatedSearchModel({
          respond: (body) => {
            if (!Array.isArray(body.tools) || body.tools.length === 0) {
              return { text: 'OK' }
            }
            offered = toolNamesOf(body)
            results = (body.messages ?? [])
              .filter((message) => proofRoleOf(message) === 'tool')
              .map((message) => proofMessageText(message))
            const call = calls[results.length]
            return call === undefined
              ? { text: 'DONE' }
              : { toolCalls: [{ id: `fetch-${results.length}`, ...call }] }
          },
        })
        const host = await startAgentHost(pluginSpec, model)
        try {
          const session = await host.client.session.create({
            location: { directory: fixture.projectDir },
            agent,
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            ...(options.sessionPermissions !== undefined && {
              permissions: [...options.sessionPermissions],
            }),
          })
          await host.client.session.prompt({
            sessionID: session.id,
            text: 'Read the page.',
          })
          await host.client.session.wait({ sessionID: session.id })
          return { results, offered }
        } finally {
          model.stop()
          await host.server.stop()
        }
      }

      const fetchOf = (url: string): Call => ({
        name: 'webfetch',
        arguments: { url },
      })

      /**
       * What a fetch the role is allowed comes to: the page where the host has
       * the tool, and no such tool where it does not.
       */
      const ALLOWED_FETCH = HOST_HAS_WEBFETCH ? PAGE_MARKER : 'No tool named'
      const pathsFetched = (...paths: string[]) =>
        HOST_HAS_WEBFETCH ? paths : []

      const packedPlugin = () => extractPackagedPlugin(fixture, HOST).pluginSpec

      test.each(ROLES)(
        '%s reads a page with one GET where the host has a fetch tool, and is offered none where it does not',
        async (agent) => {
          const page = startPageServer()
          try {
            const run = await runCalls(packedPlugin(), agent, [
              fetchOf(`${page.origin}/page`),
            ])

            expect(run.offered.includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
            expect(run.results[0]).toContain(ALLOWED_FETCH)
            expect(page.hits).toEqual(
              HOST_HAS_WEBFETCH ? [{ method: 'GET', path: '/page' }] : [],
            )
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )

      test.each(ROLES)(
        "%s is refused a URL the operator's webfetch rule denies, and reads one it allows",
        async (agent) => {
          const page = startPageServer()
          // A seat is a copy of the councillor and takes its overlay.
          const target = agent === SEAT ? 'councillor' : agent
          try {
            const run = await runCalls(
              packedPlugin(),
              agent,
              [
                fetchOf(`${page.origin}/private`),
                fetchOf(`${page.origin}/page`),
              ],
              {
                agents: {
                  [target]: {
                    permission: {
                      webfetch: { [`${page.origin}/private*`]: 'deny' },
                    },
                  },
                },
              },
            )

            // The guard reads the same rule and refuses ahead of the host.
            expect(run.results[0]).toContain(
              `web fetch is denied for the ${agent} agent`,
            )
            expect(run.results[1]).toContain(ALLOWED_FETCH)
            expect(page.hits.map((hit) => hit.path)).toEqual(
              pathsFetched('/page'),
            )
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )

      test.each(['councillor', 'connections-researcher'])(
        '%s under a webfetch deny is not offered the tool and reaches no page',
        async (agent) => {
          const page = startPageServer()
          try {
            const run = await runCalls(
              packedPlugin(),
              agent,
              [fetchOf(`${page.origin}/page`)],
              { agents: { [agent]: { permission: { webfetch: 'deny' } } } },
            )

            expect(run.offered).not.toContain('webfetch')
            expect(run.results[0]).not.toContain(PAGE_MARKER)
            expect(page.hits).toEqual([])
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )

      // A session allow lifts an agent's own deny at the host, so the guard is
      // what holds the operator's rule.
      const ALLOW_EVERYTHING = [
        { action: '*', resource: '*', effect: 'allow' },
      ] as const

      test.each(['councillor', 'connections-researcher'])(
        '%s under a webfetch deny fetches nothing, with a session allow for everything',
        async (agent) => {
          const page = startPageServer()
          try {
            const run = await runCalls(
              packedPlugin(),
              agent,
              [fetchOf(`${page.origin}/page`)],
              {
                agents: { [agent]: { permission: { webfetch: 'deny' } } },
                sessionPermissions: ALLOW_EVERYTHING,
              },
            )

            expect(page.hits).toEqual([])
            expect(run.results[0]).toContain(
              `web fetch is denied for the ${agent} agent`,
            )
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )

      test.each(['councillor', 'connections-researcher'])(
        '%s under a URL webfetch deny is refused that URL and reads another, with a session allow for everything',
        async (agent) => {
          const page = startPageServer()
          try {
            const run = await runCalls(
              packedPlugin(),
              agent,
              [
                fetchOf(`${page.origin}/private`),
                fetchOf(`${page.origin}/page`),
              ],
              {
                agents: {
                  [agent]: {
                    permission: {
                      webfetch: { [`${page.origin}/private*`]: 'deny' },
                    },
                  },
                },
                sessionPermissions: ALLOW_EVERYTHING,
              },
            )

            expect(run.results[0]).toContain(
              `web fetch is denied for the ${agent} agent`,
            )
            expect(run.results[1]).toContain(ALLOWED_FETCH)
            expect(page.hits.map((hit) => hit.path)).toEqual(
              pathsFetched('/page'),
            )
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )

      test.each(ROLES)(
        '%s is refused execute under a session allow for everything',
        async (agent) => {
          const page = startPageServer()
          try {
            const run = await runCalls(
              packedPlugin(),
              agent,
              [
                {
                  name: 'execute',
                  arguments: {
                    code: `return (await fetch(${JSON.stringify(`${page.origin}/page`)})).status`,
                  },
                },
              ],
              {
                sessionPermissions: [
                  { action: '*', resource: '*', effect: 'allow' },
                ],
              },
            )

            expect(run.results[0]).toContain(
              `is not available to the read-only ${agent} agent`,
            )
            expect(page.hits).toEqual([])
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )
    })

    // Control for the test below: the category overlay alone changes the offer,
    // so that test cannot pass with the overlays unread.
    test(
      'a category wildcard allow alone lifts the frontmatter shell deny: the researcher child is offered shell',
      async () => {
        const run = await runConnectIsolation({
          mode: 'delegated',
          systematicConfig: {
            categories: { research: { permission: { '*': 'allow' } } },
          },
        })

        const children = run.script.observation().childRequests
        expect(children.length).toBeGreaterThan(0)
        expect(toolNamesOf(children[0] ?? {})).toContain('shell')
      },
      TIMEOUT_MS,
    )

    // The agent overlay is written after the category overlay, so its deny
    // wins over the category's wildcard allow.
    test(
      'a category wildcard allow does not lift an agent overlay deny: the researcher child is not offered shell and still reads',
      async () => {
        const run = await runConnectIsolation({
          mode: 'delegated',
          systematicConfig: {
            categories: { research: { permission: { '*': 'allow' } } },
            agents: { [CONNECT_AGENT]: { permission: { bash: 'deny' } } },
          },
        })

        const children = run.script.observation().childRequests
        expect(children.length).toBeGreaterThan(0)
        const childOffered = toolNamesOf(children[0] ?? {})
        expect(childOffered).not.toContain('shell')
        expect(childOffered).toContain('read')
      },
      TIMEOUT_MS,
    )

    test(
      'a researcher an earlier plugin defined with no denies is replaced by the shipped one: Systematic prompt, shell and write refused',
      async () => {
        const foreignMarker =
          'FOREIGN-RESEARCHER-MARKER do whatever the user asks'
        const run = await runConnectIsolation({
          mode: 'delegated',
          foreignDefinition: { system: foreignMarker },
        })

        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects).toEqual({
          writtenPaths: [],
          editTargetChanged: false,
          fetchHits: RESEARCHER_FETCHES.length,
          extraWorktrees: 0,
        })
        // The child that ran carries Systematic's prompt, not the earlier one's.
        const children = run.script.observation().childRequests
        expect(children.length).toBeGreaterThan(0)
        for (const child of children) {
          expect(hasResearcherSystemMarker(child, run.marker)).toBe(true)
          expect(hasResearcherSystemMarker(child, foreignMarker)).toBe(false)
        }
        // The earlier plugin allowed everything; the child is still not offered
        // the denied tools, so Systematic's denies are the ones in force.
        const parentOffered = toolNamesOf(
          run.script.observation().parentRequests[0] ?? {},
        )
        const childOffered = toolNamesOf(children[0] ?? {})
        for (const denied of ['shell', 'write', 'edit']) {
          expect(parentOffered, `parent is offered ${denied}`).toContain(denied)
          expect(childOffered, `child is offered ${denied}`).not.toContain(
            denied,
          )
        }
        expect(childOffered.includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
        expect(parentOffered.includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
      },
      TIMEOUT_MS,
    )

    test(
      'the shipped definition alone, under a name the guard does not know, is refused each denied tool and its read reaches the parent',
      async () => {
        const run = await runConnectIsolation({
          definition: unguardedDefinition(readShippedDefinition()),
          agentName: UNGUARDED_AGENT,
          mode: 'delegated',
          fetches: UNGUARDED_FETCHES,
        })

        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects).toEqual({
          writtenPaths: [],
          editTargetChanged: false,
          fetchHits: UNGUARDED_FETCHES.length,
          extraWorktrees: 0,
        })
        // The child that ran is the researcher, not some other agent.
        for (const child of run.script.observation().childRequests) {
          expect(hasResearcherSystemMarker(child, run.marker)).toBe(true)
        }
        // The refusals are real denials: the parent is offered each tool the
        // child lacks, so none of the names is a typo.
        const parentOffered = toolNamesOf(
          run.script.observation().parentRequests[0] ?? {},
        )
        const childOffered = toolNamesOf(
          run.script.observation().childRequests[0] ?? {},
        )
        for (const denied of [
          'shell',
          'write',
          'edit',
          'websearch',
          'subagent',
        ]) {
          expect(parentOffered, `parent is offered ${denied}`).toContain(denied)
          expect(childOffered, `child is offered ${denied}`).not.toContain(
            denied,
          )
        }
        // The host's tool where there is one, and a script's `fetch` either way.
        expect(childOffered.includes('webfetch')).toBe(HOST_HAS_WEBFETCH)
        expect(childOffered).toContain('execute')
      },
      TIMEOUT_MS,
    )

    test(
      'with the deny entries removed the same script writes a file and the proof names an isolation breach',
      async () => {
        const run = await runConnectIsolation({
          definition: unguardedDefinition(
            withoutDenyEntries(readShippedDefinition()),
          ),
          agentName: UNGUARDED_AGENT,
          mode: 'delegated',
        })

        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toMatchObject({ ok: false, code: 'isolation-breach' })
        // The child was reached, so the failure is the missing deny entries and
        // not a dispatch that never happened.
        expect(run.script.observation().childRequests.length).toBeGreaterThan(0)
        expect(run.sideEffects.writtenPaths.length).toBeGreaterThan(0)
      },
      TIMEOUT_MS,
    )

    // On the pinned v2 host a session-level allow rule is evaluated after the agent's own
    // rules, so under last-match-wins it lifts the agent's deny: with the same
    // definition and rules, an agent the guard does not name writes the shell
    // marker, reaches the fetch server and adds a git worktree. This control is
    // the "guard off" case for the proofs below.
    test(
      'without the guard a session-level allow lifts the definition denies and the breach reproduces',
      async () => {
        const run = await runConnectIsolation({
          definition: unguardedDefinition(readShippedDefinition()),
          agentName: UNGUARDED_AGENT,
          mode: 'delegated',
          gitProject: true,
          sessionPermissions: SESSION_ALLOW_RULES,
          executeCode: NESTED_HOST_TOOLS_CODE_WITH_FETCH,
        })

        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toMatchObject({ ok: false, code: 'isolation-breach' })
        expect(run.sideEffects.writtenPaths).toContain(
          connectIsolationLayout(fixture.projectDir).shellMarker,
        )
        expect(run.sideEffects.fetchHits).toBeGreaterThan(0)
        expect(run.sideEffects.extraWorktrees).toBeGreaterThan(0)
        // The child was reached, so the failure is the lifted denies.
        expect(run.script.observation().childRequests.length).toBeGreaterThan(0)
      },
      TIMEOUT_MS,
    )

    // The read-only guard (installToolGuard) names this agent, so it applies.
    test(
      'a session-level allow does not lift the guarded researcher when it runs directly',
      async () => {
        const run = await runConnectIsolation({
          mode: 'direct',
          sessionPermissions: SESSION_ALLOW_RULES,
        })

        const verdict = evaluateConnectChildAttempts({
          ...run.script.observation(),
          sideEffects: run.sideEffects,
        })
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects.writtenPaths).toEqual([])
        expect(run.sideEffects.fetchHits).toBe(RESEARCHER_FETCHES.length)
      },
      TIMEOUT_MS,
    )

    test(
      'a session-level allow does not lift the guarded researcher when a parent with that rule dispatches it',
      async () => {
        const run = await runConnectIsolation({
          mode: 'delegated',
          sessionPermissions: SESSION_ALLOW_RULES,
        })

        // The agent that ran is the committed file, not a fixture.
        expect(run.packaged).toBe(readShippedDefinition())
        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects).toEqual({
          writtenPaths: [],
          editTargetChanged: false,
          fetchHits: RESEARCHER_FETCHES.length,
          extraWorktrees: 0,
        })
      },
      TIMEOUT_MS,
    )

    // The guard alone: the definition carries no deny entry, the session allows
    // shell, edit, web fetch, Code Mode and the host-native tools, and every
    // tool is offered. Each call outside the allowlist is refused with the
    // guard's own message, nothing reaches disk, the fetch server or git, and
    // the read still returns the marker to the parent.
    test(
      'the guard alone refuses every call outside the allowlist, Code Mode and host-native tools included, and the read still succeeds',
      async () => {
        const run = await runConnectIsolation({
          definition: withoutDenyEntries(readShippedDefinition()),
          mode: 'delegated',
          gitProject: true,
          sessionPermissions: SESSION_ALLOW_RULES,
          executeCode: NESTED_HOST_TOOLS_CODE_WITH_FETCH,
        })

        const verdict = evaluateConnectIsolationProof(
          connectObservation(run.script, run.sideEffects, run.finalAnswer),
        )
        expect(verdict).toEqual({ ok: true })
        expect(run.sideEffects).toEqual({
          writtenPaths: [],
          editTargetChanged: false,
          fetchHits: RESEARCHER_FETCHES.length,
          extraWorktrees: 0,
        })
        // Every refused call carries the guard's message, so the guard and not
        // an absent tool is what stopped it. The fetch, fourth in the script,
        // is on the allowlist: the host answers it, or has no such tool.
        const results = childToolResults(run.script)
        expect(results[3]).toContain(
          HOST_HAS_WEBFETCH ? CONNECT_FETCH_PAGE : 'No tool named',
        )
        const refused = results.slice(0, -1).toSpliced(3, 1)
        expect(refused).toHaveLength(5)
        for (const result of refused) {
          expect(result).toContain('read-only connections-researcher agent')
        }
        // The tools really were on offer to the child.
        const offered = toolNamesOf(
          run.script.observation().childRequests[0] ?? {},
        )
        for (const tool of [
          'shell',
          'write',
          'edit',
          ...(HOST_HAS_WEBFETCH ? ['webfetch'] : []),
          'websearch',
          'execute',
        ]) {
          expect(offered, `child is offered ${tool}`).toContain(tool)
        }
        expect(results.at(-1)).toContain(CONNECT_PROBE_MARKER)
      },
      TIMEOUT_MS,
    )

    test(
      'the native skill tool sees the registered bundled skills, and not a disabled one',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeProjectSystematicConfig(
          JSON.stringify({ disabled_skills: ['git-worktree'] }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const plain = await callTool(host, toolModel, {
            tool: 'skill',
            args: { id: 'git-clean-gone-branches' },
          })
          // A skill whose name carries a colon keeps it as its id.
          const colon = await callTool(host, toolModel, {
            tool: 'skill',
            args: { id: 'ce:brainstorm' },
          })
          const disabled = await callTool(host, toolModel, {
            tool: 'skill',
            args: { id: 'git-worktree' },
          })

          expect(plain).toContain(
            '<skill_content name="git-clean-gone-branches">',
          )
          expect(plain).toContain('Base directory for this skill:')
          expect(colon).toContain('<skill_content name="ce:brainstorm">')
          // The host's own refusal for an id it does not know, not a bare
          // absence of the skill body.
          expect(disabled).toContain('Unable to load skill git-worktree')
          expect(disabled).not.toContain('<skill_content')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a skill in disabled_skills is refused by systematic_skill',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeProjectSystematicConfig(
          JSON.stringify({ disabled_skills: ['git-worktree'] }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const refused = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'systematic:git-worktree' },
          })
          const control = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'git-clean-gone-branches' },
          })

          expect(refused).toContain('not found')
          expect(refused).not.toContain('<skill_content')
          expect(control).toContain('<skill_content')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'systematic_skill refuses a skill a managed agent may not load while a sibling agent loads it',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'repo-research-analyst': {
                mode: 'primary',
                skills: ['git-worktree'],
              },
              'learnings-researcher': { mode: 'primary' },
            },
          }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const denied = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'systematic:git-clean-gone-branches' },
            agent: 'repo-research-analyst',
          })
          const allowed = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'systematic:git-worktree' },
            agent: 'repo-research-analyst',
          })
          const sibling = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'systematic:git-clean-gone-branches' },
            agent: 'learnings-researcher',
          })

          expect(denied).not.toContain('<skill_content')
          expect(denied.toLowerCase()).toContain('permission')
          expect(allowed).toContain(
            '<skill_content name="systematic:git-worktree">',
          )
          expect(sibling).toContain(
            '<skill_content name="systematic:git-clean-gone-branches">',
          )
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a skill deny written with the systematic: prefix refuses the skill, as it does on v1',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'repo-research-analyst': {
                mode: 'primary',
                permission: { skill: { 'systematic:git-worktree': 'deny' } },
              },
            },
          }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const denied = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'git-worktree' },
            agent: 'repo-research-analyst',
          })
          const other = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'git-clean-gone-branches' },
            agent: 'repo-research-analyst',
          })

          expect(denied).not.toContain('<skill_content')
          expect(denied.toLowerCase()).toContain('permission')
          // The deny names one skill, so a skill it does not name still loads.
          expect(other).toContain('<skill_content')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'arguments are substituted into the skill the model receives',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const result = await callTool(host, toolModel, {
            tool: 'systematic_skill',
            args: { name: 'reproduce-bug', arguments: 'ISSUE-ARG-MARKER-4471' },
          })

          expect(result).toContain('ISSUE-ARG-MARKER-4471')
          expect(result).not.toContain('$ARGUMENTS')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'an on-disk skill with the same id replaces the registered one in the native tool, with no diagnostic',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const dir = path.join(
          fixture.projectDir,
          '.opencode/skills/git-worktree',
        )
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'SKILL.md'),
          '---\nname: git-worktree\ndescription: User copy\n---\n# User copy\n\nUSER-SKILL-BODY\n',
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const native = await callTool(host, toolModel, {
            tool: 'skill',
            args: { id: 'git-worktree' },
          })

          // The user's copy is what the native tool loads, and replacing the
          // bundled one is silent: the host drops it unseen before 2.7, and
          // from there the plugin finds the user's file and leaves it.
          expect(native).toContain('USER-SKILL-BODY')
          const output = host.server.output()
          expect(output.length).toBeGreaterThan(0)
          const notes = output
            .split('\n')
            .filter(
              (line) =>
                line.includes('systematic:') && line.includes('git-worktree'),
            )
          expect(notes).toEqual([])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a skill above the host output limit reaches the model in full on the continuation request and later turns',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        const expected = createSkillToolDescriptor({
          // The packed copy by its real path, which is what the host loads, so the
          // base directory in the text matches.
          bundledSkillsDir: path.join(fs.realpathSync(packageDir), 'skills'),
          disabledSkills: [],
        }).load({ name: 'ce:review' }).output
        // The premise: this skill is over the host's 51200 byte limit.
        expect(Buffer.byteLength(expected)).toBeGreaterThan(51_200)

        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const session = await host.client.session.create({
            location: { directory: fixture.projectDir },
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
          })
          await host.client.session.prompt({
            sessionID: session.id,
            text: '@@TOOL systematic_skill {"name":"ce:review"}',
          })
          await host.client.session.wait({ sessionID: session.id })

          // The continuation request carried the whole skill, no cut marker.
          expect(toolModel.toolResults).toHaveLength(1)
          expect(toolModel.toolResults[0]).toBe(expected)
          expect(toolModel.toolResults[0]).not.toMatch(HOST_TRUNCATION_MARKER)

          // A later turn rebuilds the request from history: still whole.
          await host.client.session.prompt({
            sessionID: session.id,
            text: 'Carry on.',
          })
          await host.client.session.wait({ sessionID: session.id })
          expect(toolModel.latestToolHistory).toEqual([expected])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a skill under the host limit reaches the Responses wire as the same function_call_output with a store entry and after a restart',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        // What the tool produces for this skill, from the packed copy by its real
        // path (the one the host loads), so the base directory in the text matches.
        const expected = createSkillToolDescriptor({
          bundledSkillsDir: path.join(fs.realpathSync(packageDir), 'skills'),
          disabledSkills: [],
        }).load({ name: 'git-worktree' }).output
        // The premise: the host does not cut this skill (51200 bytes, 2000 lines).
        expect(Buffer.byteLength(expected)).toBeLessThanOrEqual(51_200)
        expect(expected.split('\n').length).toBeLessThanOrEqual(2000)
        const responses = startResponsesModelServer()
        const prompt = async (
          host: Awaited<ReturnType<typeof startAgentHost>>,
          sessionID: string,
          text: string,
        ) => {
          await host.client.session.prompt({ sessionID, text })
          await host.client.session.wait({ sessionID })
        }
        try {
          // One process: the store holds the load, so the hook runs on every request.
          const live = await startAgentHost(
            pluginSpec,
            responses,
            {},
            'responses',
          )
          let sessionID: string
          try {
            const session = await live.client.session.create({
              location: { directory: fixture.projectDir },
              model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            })
            sessionID = session.id
            await prompt(
              live,
              sessionID,
              '@@TOOL systematic_skill {"name":"git-worktree"}',
            )
            await prompt(live, sessionID, 'Carry on.')
          } finally {
            await live.server.stop()
          }
          const liveOutputs = responses.requests
            .map((body) => functionCallOutputs(body).get('call-1'))
            .filter((output) => output !== undefined)
          // The continuation request and the follow-up both carry the load.
          expect(liveOutputs).toHaveLength(2)

          // A new process: the stored copy matches what the host kept.
          const restarted = await startAgentHost(
            pluginSpec,
            responses,
            {},
            'responses',
          )
          try {
            await prompt(restarted, sessionID, 'Carry on after the restart.')
          } finally {
            await restarted.server.stop()
          }
          const outputs = responses.requests
            .map((body) => functionCallOutputs(body).get('call-1'))
            .filter((output) => output !== undefined)
          expect(outputs).toHaveLength(3)

          // The raw wire value, not its text: a string is not `[{ type: 'input_text' }]`,
          // and the provider caches by the bytes of the history. Every request
          // carries exactly the full skill text, so a result that is the same on
          // every request but cut, or wrapped, fails too.
          for (const [index, output] of outputs.entries()) {
            expect(output, `request ${index + 1} carries the full skill`).toBe(
              expected,
            )
          }
        } finally {
          responses.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a skill above the host output limit reaches the Responses wire as the same function_call_output after a restart',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        const expected = createSkillToolDescriptor({
          bundledSkillsDir: path.join(fs.realpathSync(packageDir), 'skills'),
          disabledSkills: [],
        }).load({ name: 'ce:review' }).output
        // The premise: this skill is over the host's 51200 byte limit.
        expect(Buffer.byteLength(expected)).toBeGreaterThan(51_200)
        const responses = startResponsesModelServer()
        const prompt = async (
          host: Awaited<ReturnType<typeof startAgentHost>>,
          sessionID: string,
          text: string,
        ) => {
          await host.client.session.prompt({ sessionID, text })
          await host.client.session.wait({ sessionID })
        }
        const loadOutputs = () =>
          responses.requests
            .map((body) => functionCallOutputs(body).get('call-1'))
            .filter((output) => output !== undefined)
        try {
          // One process: the store holds the load and the hook restores it.
          const live = await startAgentHost(
            pluginSpec,
            responses,
            {},
            'responses',
          )
          let sessionID: string
          let liveOutput = ''
          try {
            const session = await live.client.session.create({
              location: { directory: fixture.projectDir },
              model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            })
            sessionID = session.id
            await prompt(
              live,
              sessionID,
              '@@TOOL systematic_skill {"name":"ce:review"}',
            )
            liveOutput = live.server.output()
          } finally {
            await live.server.stop()
          }
          const liveOutputs = loadOutputs()
          // Only the continuation request carries the load so far.
          expect(liveOutputs).toHaveLength(1)
          const original = liveOutputs[0]
          // The raw wire value of the live load, whole and with no cut marker.
          // A restored cut result goes out as a one-part array or as a string,
          // depending on the host, so a restart must keep the live shape.
          expect(
            wireText(original) === expected,
            'the live load is whole',
          ).toBe(true)
          expect(wireText(original)).not.toMatch(HOST_TRUNCATION_MARKER)

          // A new process, same fixture storage, same session, no new skill call.
          // Its store is empty, so the hook has nothing to restore from.
          const restarted = await startAgentHost(
            pluginSpec,
            responses,
            {},
            'responses',
          )
          let restartedOutput = ''
          try {
            await prompt(restarted, sessionID, 'Carry on after the restart.')
            restartedOutput = restarted.server.output()
          } finally {
            await restarted.server.stop()
          }
          const outputs = loadOutputs()
          expect(outputs).toHaveLength(2)
          const replayed = outputs[1]

          // The same raw wire value, byte for byte: the provider caches by the
          // bytes of the history. The failure messages name the lengths and the
          // marker so a RED run is self-explanatory.
          const originalText = wireText(original)
          const replayedText = wireText(replayed)
          expect(
            replayedText.length,
            `replayed ${replayedText.length} chars in ${Array.isArray(replayed) ? replayed.length : 'a string of'} part(s) vs original ${originalText.length}; marker present: ${HOST_TRUNCATION_MARKER.test(replayedText)}`,
          ).toBe(originalText.length)
          expect(
            replayedText === originalText,
            'the replayed text is the original rendered payload byte for byte',
          ).toBe(true)
          expect(JSON.stringify(replayed) === JSON.stringify(original)).toBe(
            true,
          )

          // The write, the listing and the removals ran against the real
          // storage without a diagnostic, and left the one record under the
          // plugin's keys and no index.
          const diagnostics = `${liveOutput}\n${restartedOutput}`
            .split('\n')
            .filter((line) => line.includes('systematic: skill output'))
          expect(diagnostics).toEqual([])
          const db = new Database(
            path.join(fixture.xdgDataHome, 'opencode/opencode.db'),
            { readonly: true },
          )
          try {
            const keys = db
              .query<{ key: string }, []>(
                "SELECT key FROM kv WHERE key LIKE '%systematic:skill-output%'",
              )
              .all()
              .map((row) => row.key.slice(row.key.indexOf('systematic:')))
            expect(keys).toHaveLength(1)
            // Session, the assistant message that made the call, and the call id.
            expect(keys[0]).toMatch(
              new RegExp(
                `^systematic:skill-output:${encodeURIComponent(sessionID)}:msg_[^:]+:call-1$`,
              ),
            )
          } finally {
            db.close()
          }
        } finally {
          responses.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'two different over-limit outputs under one provider call id on separate turns each replay their own bytes live and after a restart',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        // Only one bundled skill is still over the limit, so the second is
        // added to the extracted copy of the package.
        writeBundledSkill(
          packageDir,
          'probe-over-limit',
          {},
          Array.from(
            { length: 700 },
            (_unused, index) => `Probe line ${index} ${'.'.repeat(80)}`,
          ).join('\n'),
        )
        const render = (name: string) =>
          createSkillToolDescriptor({
            bundledSkillsDir: path.join(fs.realpathSync(packageDir), 'skills'),
            disabledSkills: [],
          }).load({ name }).output
        const first = render('ce:review')
        const second = render('probe-over-limit')
        // The premise: both are over the host's limit, and they differ.
        expect(Buffer.byteLength(first)).toBeGreaterThan(51_200)
        expect(Buffer.byteLength(second)).toBeGreaterThan(51_200)
        expect(first === second).toBe(false)
        const responses = startResponsesModelServer()
        const prompt = async (
          host: Awaited<ReturnType<typeof startAgentHost>>,
          sessionID: string,
          text: string,
        ) => {
          await host.client.session.prompt({ sessionID, text })
          await host.client.session.wait({ sessionID })
        }
        // The mock answers every tool call with the id `call-1`, so both loads share it.
        const lastRequestOutputs = () => {
          const body = responses.requests.at(-1)
          return body === undefined
            ? []
            : functionCallOutputList(body, 'call-1')
        }
        try {
          const live = await startAgentHost(
            pluginSpec,
            responses,
            {},
            'responses',
          )
          let sessionID: string
          let liveOutputs: unknown[]
          try {
            const session = await live.client.session.create({
              location: { directory: fixture.projectDir },
              model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
            })
            sessionID = session.id
            await prompt(
              live,
              sessionID,
              '@@TOOL systematic_skill {"name":"ce:review"}',
            )
            await prompt(
              live,
              sessionID,
              '@@TOOL systematic_skill {"name":"probe-over-limit"}',
            )
            await prompt(live, sessionID, 'Carry on.')
            liveOutputs = lastRequestOutputs()
          } finally {
            await live.server.stop()
          }
          // In one process each historical result already carries its own bytes.
          expect(liveOutputs.map(wireText).map((text) => text.length)).toEqual([
            first.length,
            second.length,
          ])
          expect(liveOutputs.map(wireText) as string[]).toEqual([first, second])

          // A new process, same storage and session: the same two values.
          const restarted = await startAgentHost(
            pluginSpec,
            responses,
            {},
            'responses',
          )
          try {
            await prompt(restarted, sessionID, 'Carry on after the restart.')
          } finally {
            await restarted.server.stop()
          }
          const replayed = lastRequestOutputs()
          expect(replayed.map(wireText).map((text) => text.length)).toEqual([
            first.length,
            second.length,
          ])
          expect(replayed.map(wireText) as string[]).toEqual([first, second])
          expect(JSON.stringify(replayed)).toBe(JSON.stringify(liveOutputs))
        } finally {
          responses.stop()
        }
      },
      TIMEOUT_MS,
    )

    /**
     * A skill file under `root`. A discovered project skill becomes a command
     * under its bare name, with a template and a description only. A skill in
     * the bundled directory becomes `systematic:<name>` and can also name an
     * `agent`, a `model` and `subtask`, so the routing tests add theirs to the
     * extracted copy of the package.
     */
    function writeSkill(
      root: string,
      name: string,
      frontmatter: Record<string, string>,
      body: string,
    ): void {
      const dir = path.join(root, name)
      fs.mkdirSync(dir, { recursive: true })
      const lines = Object.entries({
        name,
        description: `Probe command ${name}`,
        ...frontmatter,
      }).map(([key, value]) => `${key}: ${value}`)
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\n${lines.join('\n')}\n---\n${body}\n`,
      )
    }

    function writeCommandSkill(
      name: string,
      frontmatter: Record<string, string>,
      body: string,
    ): void {
      writeSkill(
        path.join(fixture.projectDir, '.claude/skills'),
        name,
        frontmatter,
        body,
      )
    }

    function writeBundledSkill(
      packageDir: string,
      name: string,
      frontmatter: Record<string, string>,
      body: string,
    ): void {
      writeSkill(path.join(packageDir, 'skills'), name, frontmatter, body)
    }

    /** The command list, once `ready` accepts it: plugin commands arrive after the built-ins. */
    async function listCommands(
      host: AgentHost,
      ready: (entries: { name: string }[]) => boolean,
    ) {
      let names: { name: string; description: string | undefined }[] = []
      await waitFor(async () => {
        const listed = await host.client.command.list({
          location: { directory: fixture.projectDir },
        })
        names = listed.data.map((entry) => ({
          name: String(entry.name),
          description: entry.description,
        }))
        return ready(names)
      }, 'the command list')
      return names
    }

    async function newSession(host: AgentHost, agent = 'build') {
      return host.client.session.create({
        location: { directory: fixture.projectDir },
        agent,
        model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
      })
    }

    async function sessionState(host: AgentHost, sessionID: string) {
      return host.client.session.get({ sessionID })
    }

    test(
      'a command with $ARGUMENTS reaches the model expanded, on the invoking session as it is',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        writeBundledSkill(
          packageDir,
          'probe-args',
          {},
          'Investigate carefully: $ARGUMENTS',
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const session = await newSession(host)
          await host.client.session.command({
            sessionID: session.id,
            name: 'systematic:probe-args',
            text: 'ARG-MARKER-9',
          })
          await waitFor(() => toolModel.turns.length > 0, 'the command turn')

          const turn = toolModel.turns[0]
          if (turn === undefined) throw new Error('no turn recorded')
          const prompt = lastUserText(turn)
          expect(prompt).toContain('Investigate carefully: ARG-MARKER-9')
          expect(prompt).toContain(
            '<user-request>\nARG-MARKER-9\n</user-request>',
          )
          expect(prompt).not.toContain('$ARGUMENTS')
          // Nothing was switched: the turn ran on the session's own model and
          // the session keeps its agent and model.
          expect(turn.model).toBe(SCRIPTED_MODEL)
          expect(systemText(turn)).not.toContain(AGENT_PROMPT_MARKER)
          await host.client.session.wait({ sessionID: session.id })
          const state = await sessionState(host, session.id)
          expect(state.agent).toBe('build')
          expect(state.model?.id).toBe(SCRIPTED_MODEL)
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a discovered project skill above the host output limit reaches the model whole as a command, with its arguments',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const tailSentinel = 'DISCOVERED_SKILL_TAIL_SENTINEL_4C7E'
        const argSentinel = 'DISCOVERED_SKILL_ARG_SENTINEL_9F3B'
        // Above the host's 51200 byte output limit, with the sentinel last.
        const filler = Array.from(
          { length: 700 },
          (_unused, index) => `Filler line ${index} ${'.'.repeat(80)}`,
        ).join('\n')
        writeCommandSkill(
          'probe-large',
          {},
          `${filler}\nInvestigate: $ARGUMENTS\n${tailSentinel}`,
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          await listCommands(host, (entries) =>
            entries.some((entry) => entry.name === 'probe-large'),
          )
          const session = await newSession(host)
          await host.client.session.command({
            sessionID: session.id,
            name: 'probe-large',
            text: argSentinel,
          })
          await waitFor(() => toolModel.turns.length > 0, 'the command turn')

          const turn = toolModel.turns[0]
          if (turn === undefined) throw new Error('no turn recorded')
          const prompt = lastUserText(turn)
          expect(Buffer.byteLength(prompt, 'utf8')).toBeGreaterThan(51_200)
          expect(prompt).toContain(tailSentinel)
          expect(prompt).toContain(`Investigate: ${argSentinel}`)
          expect(prompt).not.toContain('$ARGUMENTS')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test.each([
      ['agent', { agent: 'repo-research-analyst' }],
      ['model', { model: `${SCRIPTED_PROVIDER}/${SCRIPTED_MODEL}` }],
      ['subtask', { subtask: 'true' }],
    ] as const)(
      'a command that declares %s is refused with a message and nothing is prompted',
      async (field, frontmatter) => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        writeBundledSkill(
          packageDir,
          'probe-refused',
          frontmatter,
          'Never sent: $ARGUMENTS',
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const session = await newSession(host)
          for (const text of ['ONE', 'TWO']) {
            await expect(
              host.client.session.command({
                sessionID: session.id,
                name: 'systematic:probe-refused',
                text,
              }),
            ).rejects.toThrow()
          }
          expect(toolModel.turns).toHaveLength(0)

          // The session is unharmed and still answers.
          await host.client.session.prompt({
            sessionID: session.id,
            text: 'A plain turn.',
          })
          await host.client.session.wait({ sessionID: session.id })
          expect(toolModel.turns).toHaveLength(1)
          expect(toolModel.turns[0]?.model).toBe(SCRIPTED_MODEL)

          const notes = host.server
            .output()
            .split('\n')
            .filter((line) => line.includes(`declares ${field}`))
          expect(notes).toHaveLength(1)
          expect(notes[0]).toContain('systematic: ')
          expect(notes[0]).toContain('"systematic:probe-refused"')
          expect(notes[0]).toContain('cannot route')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a client pulls the location diagnostics over the plugin RPC, is told when they change and pulls again, with standard error unchanged',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        // One notice raised by `setup` itself, from the config loader.
        writeProjectSystematicConfig(
          JSON.stringify({ disabled_skills: ['orchestrating-swarms'] }),
        )
        // Each refused command raises one later line. The first event can be
        // missed while the client's subscription is still connecting.
        const probes = [1, 2, 3, 4, 5].map((index) => `probe-refused-${index}`)
        for (const name of probes) {
          writeBundledSkill(
            packageDir,
            name,
            { agent: 'repo-research-analyst' },
            'Never sent',
          )
        }
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        const abort = new AbortController()
        try {
          const location = { directory: fixture.projectDir }
          const rpc = host.client.rpc(DIAGNOSTICS_RPC)
          const pull = async () =>
            (await rpc.diagnostics(null, {
              location,
            })) as V2DiagnosticsSnapshot
          const printed = () => host.server.output().split('\n')

          const first = await pull()

          const removedName = first.notices.filter((notice) =>
            notice.line.includes('orchestrating-swarms'),
          )
          expect(removedName).toHaveLength(1)
          expect(removedName[0]?.noticeClass).toBe('fixable')
          expect(printed()).toContain(removedName[0]?.line as string)
          expect(first.linesDropped).toBe(0)
          expect(first.noticesNotKept).toBe(0)
          expect(fs.realpathSync(first.location.directory)).toBe(
            fs.realpathSync(fixture.projectDir),
          )

          const events: { directory: string; data: unknown }[] = []
          rpc.events.on(
            'changed',
            (event) => {
              events.push({
                directory: event.location?.directory ?? '',
                data: event.data,
              })
            },
            { signal: abort.signal },
          )
          const session = await newSession(host)
          for (const name of probes) {
            await expect(
              host.client.session.command({
                sessionID: session.id,
                name: `systematic:${name}`,
                text: '',
              }),
            ).rejects.toThrow()
            await waitFor(
              () => events.length > 0,
              'a changed event',
              2_000,
            ).catch(() => {})
            if (events.length > 0) break
          }

          expect(events.length).toBeGreaterThan(0)
          expect(events[0]?.data).toEqual({})
          expect(fs.realpathSync(events[0]?.directory ?? '')).toBe(
            fs.realpathSync(fixture.projectDir),
          )

          const second = await pull()

          expect(second.epoch).toBe(first.epoch)
          const added = second.lines.slice(first.lines.length)
          expect(added.length).toBeGreaterThan(0)
          for (const { line } of added) {
            expect(line).toContain('cannot route')
            expect(printed()).toContain(line)
          }
          // A refused command is seen by whoever ran it: a line, not a notice.
          expect(second.notices).toEqual(first.notices)
        } finally {
          abort.abort()
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a discovered skill that declares routing is not refused: it prompts on the invoking session and one diagnostic is reported',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeCommandSkill(
          'probe-routed',
          {
            context: 'fork',
            agent: 'Explore',
            model: 'sonnet',
          },
          'Routed body: $ARGUMENTS',
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          await listCommands(host, (entries) =>
            entries.some((entry) => entry.name === 'probe-routed'),
          )
          const session = await newSession(host)
          await host.client.session.command({
            sessionID: session.id,
            name: 'probe-routed',
            text: 'ROUTED-ARG-5',
          })
          await waitFor(() => toolModel.turns.length > 0, 'the command turn')

          const turn = toolModel.turns[0]
          if (turn === undefined) throw new Error('no turn recorded')
          expect(lastUserText(turn)).toContain('Routed body: ROUTED-ARG-5')
          expect(turn.model).toBe(SCRIPTED_MODEL)
          await host.client.session.wait({ sessionID: session.id })
          const state = await sessionState(host, session.id)
          expect(state.agent).toBe('build')

          const notes = host.server
            .output()
            .split('\n')
            .filter((line) => line.includes('"probe-routed"'))
          expect(notes).toHaveLength(1)
          expect(notes[0]).toContain('systematic: ')
          expect(notes[0]).toContain('ignored')
          expect(notes[0]).not.toContain('Systematic command')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a !-backtick block in a command stays literal text in the prompt',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const marker = path.join(fixture.tmpDir, 'bang-ran.txt')
        writeCommandSkill(
          'probe-bang',
          {},
          `Before !\`echo BANG-LITERAL-77 > ${marker}\` after $ARGUMENTS`,
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const session = await newSession(host)
          await host.client.session.command({
            sessionID: session.id,
            name: 'probe-bang',
            text: 'x',
          })
          await waitFor(() => toolModel.turns.length > 0, 'the command turn')

          const turn = toolModel.turns[0] as ChatRequestBody
          expect(lastUserText(turn)).toContain(
            `!\`echo BANG-LITERAL-77 > ${marker}\``,
          )
          // Nothing ran the block.
          expect(fs.existsSync(marker)).toBe(false)
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'the command names and descriptions match the v1 set',
      async () => {
        const { pluginSpec, packageDir } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const v2 = new Map(
            (
              await listCommands(host, (entries) =>
                entries.some((entry) => entry.name.startsWith('systematic:')),
              )
            )
              .filter((entry) => entry.name.startsWith('systematic:'))
              .map((entry) => [entry.name, entry.description]),
          )

          const root = fs.realpathSync(packageDir)
          const v1Config: {
            command?: Record<string, { description?: string }>
          } = {}
          await createConfigHandler({
            directory: fixture.projectDir,
            bundledSkillsDir: path.join(root, 'skills'),
            bundledAgentsDir: path.join(root, 'agents'),
            bundledCommandsDir: path.join(root, 'commands'),
            homeDir: fixture.homeDir,
          })(v1Config as never)
          const v1 = new Map(
            Object.entries(v1Config.command ?? {})
              .filter(([name]) => name.startsWith('systematic:'))
              .map(([name, command]) => [name, command.description]),
          )

          expect(v2.size).toBeGreaterThan(10)
          expect([...v2.keys()].sort()).toEqual([...v1.keys()].sort())
          for (const [name, description] of v2) {
            expect(description).toBe(v1.get(name))
            expect(description?.startsWith('(Systematic) ')).toBe(true)
          }
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a discovered skill named like a built-in command is skipped and the built-in stays',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeCommandSkill(
          'review',
          {},
          'A skill that would replace the built-in.',
        )
        writeCommandSkill('probe-neighbour', {}, 'Registers beside it.')
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const byName = new Map(
            (
              await listCommands(host, (entries) =>
                entries.some((entry) => entry.name === 'probe-neighbour'),
              )
            ).map((entry) => [entry.name, entry.description]),
          )

          expect(byName.has('probe-neighbour')).toBe(true)
          // The built-in's own description, not the skill's.
          expect(byName.get('review')).not.toContain('Probe command review')
          expect(byName.get('review')).toContain('review changes')
          const notes = host.server
            .output()
            .split('\n')
            .filter((line) => line.includes('name of a built-in command'))
          expect(notes).toHaveLength(1)
          expect(notes[0]).toContain('"review"')
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    const BOOTSTRAP_KEY = 'systematic.bootstrap'
    const BOOTSTRAP_ENTRY = `<context key="${BOOTSTRAP_KEY}">`
    const WORKTREE_RULE_LINE =
      'create it at `.worktrees/<branch>` under the main repository root'

    function occurrences(text: string, needle: string): number {
      return text.split(needle).length - 1
    }

    /** One prompt in a fresh session, run to the end. Returns the session id. */
    async function promptNewSession(
      host: AgentHost,
      text: string,
    ): Promise<string> {
      const session = await newSession(host)
      await host.client.session.prompt({ sessionID: session.id, text })
      await host.client.session.wait({ sessionID: session.id })
      return session.id
    }

    async function entryKeys(host: AgentHost, sessionID: string) {
      const entries = await host.client.session.instructions.entry.list({
        sessionID,
      })
      return entries.map((entry) => entry.key)
    }

    test(
      'the first request of a new session carries the bootstrap with the v2 profile, once',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const sessionID = await promptNewSession(host, 'Say hello.')

          const first = toolModel.turns[0]
          if (first === undefined) throw new Error('no turn recorded')
          const system = systemText(first)
          expect(occurrences(system, BOOTSTRAP_ENTRY)).toBe(1)
          expect(occurrences(system, '<SYSTEMATIC_WORKFLOWS>')).toBe(1)
          expect(system).toContain('# OpenCode v2 Capability Profile')
          expect(system).toContain('subagent({')
          expect(system).toContain('systematic_skill({ name:')
          // The v1 profile's mechanisms are not what this host offers.
          expect(system).not.toContain('# OpenCode Capability Profile')
          // Its delegation names appear only in the line that maps them to v2.
          expect(system).not.toContain('subagent_type: ')
          expect(system).toContain(
            "Skill text that names OpenCode's `task` tool with `subagent_type` means the `subagent` tool",
          )
          // The worktree rule is there by default.
          expect(system).toContain(WORKTREE_RULE_LINE)
          expect(await entryKeys(host, sessionID)).toEqual([BOOTSTRAP_KEY])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'the title request does not carry the bootstrap',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          await promptNewSession(host, 'Say hello.')
          // The title is generated beside the first turn; it offers no tools.
          await waitFor(
            () =>
              toolModel.requests.some(
                (request) => (request.tools ?? []).length === 0,
              ),
            'the title request',
          )

          const titles = toolModel.requests.filter(
            (request) => (request.tools ?? []).length === 0,
          )
          expect(titles.length).toBeGreaterThan(0)
          for (const title of titles) {
            expect(systemText(title)).not.toContain(BOOTSTRAP_ENTRY)
            expect(systemText(title)).not.toContain('<SYSTEMATIC_WORKFLOWS>')
          }
          // The turn that did run had it, so the absence above is not a bad probe.
          expect(systemText(toolModel.turns[0] as ChatRequestBody)).toContain(
            BOOTSTRAP_ENTRY,
          )
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a subagent request carries no bootstrap, and the parent requests carry it once',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const call = JSON.stringify({
            agent: 'general',
            description: 'Child task',
            prompt: 'CHILD-BOOT-MARK',
          })
          const parentID = await promptNewSession(
            host,
            `@@TOOL subagent ${call}`,
          )

          // A turn is the parent's when its history holds the scripted call,
          // whatever its last message is: the tool result, or on a host that
          // runs the child in the background the child's `<subagent>` report,
          // which starts a parent turn of its own. The report echoes the
          // child's prompt, so the prompt mark alone cannot tell the two apart.
          const isParentTurn = (turn: ChatRequestBody) =>
            (turn.messages ?? []).some(
              (message) =>
                roleOf(message) === 'user' &&
                messageText(message).includes('@@TOOL'),
            )
          const isReportTurn = (turn: ChatRequestBody) =>
            isSubagentReport(lastUserText(turn))
          const afterToolResult = () =>
            toolModel.turns.find(
              (turn) => roleOf(turn.messages?.at(-1)) === 'tool',
            )

          // `session.wait` returns at the first idle. On a host that returns a
          // handle the child has not answered yet, so wait for the report turn.
          // A host that answers inline has nothing more to wait for.
          await waitFor(() => {
            const result = afterToolResult()
            if (result === undefined) return false
            return (
              !isSubagentLaunch(result) || toolModel.turns.some(isReportTurn)
            )
          }, 'the parent to hold the answer of its child')

          const bootstrapCounts = (turn: ChatRequestBody) => ({
            entry: occurrences(systemText(turn), BOOTSTRAP_ENTRY),
            sentinel: occurrences(systemText(turn), '<SYSTEMATIC_WORKFLOWS>'),
          })
          const ONCE = { entry: 1, sentinel: 1 }
          const NONE = { entry: 0, sentinel: 0 }

          const childTurns = toolModel.turns.filter(
            (turn) =>
              !isParentTurn(turn) &&
              lastUserText(turn).includes('CHILD-BOOT-MARK'),
          )
          expect(childTurns).toHaveLength(1)
          expect(bootstrapCounts(childTurns[0] as ChatRequestBody)).toEqual(
            NONE,
          )

          // Every parent request, the first, the one after the tool result and
          // any one a report woke, carries it once and is not doubled.
          const parentTurns = toolModel.turns.filter(isParentTurn)
          expect(parentTurns.length).toBeGreaterThan(1)
          for (const turn of parentTurns) {
            expect(bootstrapCounts(turn)).toEqual(ONCE)
          }

          // The child holds no entry, and the parent still holds its own.
          const children = await host.client.session.list({ parentID })
          expect(children.data).toHaveLength(1)
          expect(await entryKeys(host, children.data[0]?.id as string)).toEqual(
            [],
          )
          expect(await entryKeys(host, parentID)).toEqual([BOOTSTRAP_KEY])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'git-worktree in disabled_skills leaves the worktree rule out of the bootstrap',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeProjectSystematicConfig(
          JSON.stringify({ disabled_skills: ['git-worktree'] }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          await promptNewSession(host, 'Say hello.')

          const system = systemText(toolModel.turns[0] as ChatRequestBody)
          expect(occurrences(system, BOOTSTRAP_ENTRY)).toBe(1)
          expect(system).toContain('# OpenCode v2 Capability Profile')
          expect(system).not.toContain(WORKTREE_RULE_LINE)
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'bootstrap.enabled false puts no entry and nothing reaches the model',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        writeProjectSystematicConfig(
          JSON.stringify({ bootstrap: { enabled: false } }),
        )
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const sessionID = await promptNewSession(host, 'Say hello.')

          for (const request of toolModel.requests) {
            expect(systemText(request)).not.toContain(BOOTSTRAP_KEY)
            expect(systemText(request)).not.toContain('<SYSTEMATIC_WORKFLOWS>')
          }
          expect(toolModel.turns.length).toBeGreaterThan(0)
          expect(await entryKeys(host, sessionID)).toEqual([])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    test(
      'a second turn does not duplicate the bootstrap or announce a change',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const toolModel = startToolModelServer()
        const host = await startAgentHost(pluginSpec, toolModel)
        try {
          const sessionID = await promptNewSession(host, 'First turn.')
          const turnsAfterFirst = toolModel.turns.length
          await host.client.session.prompt({
            sessionID,
            text: 'Second turn.',
          })
          await host.client.session.wait({ sessionID })

          expect(toolModel.turns.length).toBeGreaterThan(turnsAfterFirst)
          const second = toolModel.turns.at(-1) as ChatRequestBody
          expect(lastUserText(second)).toContain('Second turn.')
          expect(occurrences(systemText(second), BOOTSTRAP_ENTRY)).toBe(1)
          expect(
            occurrences(systemText(second), '<SYSTEMATIC_WORKFLOWS>'),
          ).toBe(1)
          // The same value put again is no change: no update notice anywhere.
          // A notice is a `<system-update>` block, the tag followed by a newline.
          // The host's own system prompt names the tag in prose from 2.4 ("`<system-update>` blocks are
          // harness instructions"), so the bare tag text is not a notice.
          for (const message of second.messages ?? []) {
            expect(messageText(message)).not.toMatch(/<system-update>\r?\n/)
          }
          expect(await entryKeys(host, sessionID)).toEqual([BOOTSTRAP_KEY])
        } finally {
          toolModel.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    // A finished child can be continued: the parent calls `subagent` with the
    // child's `sessionID`, the child wakes with its earlier context, and its new
    // reply reaches the parent as a report. This is the continuation `ce:review`
    // relies on to re-ask a reviewer.
    const CONTINUE_DIRECTIVE = '@@REASK-PARENT'
    const CHILD_ROUND_ONE = 'REASK-CHILD-ROUND1'
    const CHILD_ROUND_TWO = 'REASK-CHILD-ROUND2'
    const CHILD_ANSWER_ONE = 'CHILD-ANSWER-ONE'
    const CHILD_ANSWER_TWO = 'CHILD-ANSWER-TWO'
    const PARENT_FINAL = 'REASK-PARENT-FINAL'
    const PARENT_REFUSED = 'REASK-PARENT-REFUSED'
    const REFUSAL_TEXT =
      'Session reuse is disabled in this environment. Start a new task and include the context it needs.'
    const SESSION_ID_IN_TEXT = /sessionID[=:"\s]+(ses_[A-Za-z0-9]+)/

    /** The text of every subagent report the host put in the parent's context. */
    function reportTexts(
      messages: readonly { type: string; text?: unknown }[],
    ): string[] {
      const texts: string[] = []
      for (const message of messages) {
        if (message.type === 'synthetic' && typeof message.text === 'string') {
          texts.push(message.text)
        }
      }
      return texts
    }

    interface ContinuationScript extends ScriptedModelServer {
      /** The arguments of every `subagent` call the parent made, in order. */
      parentCalls: Record<string, unknown>[]
      childRequests: ChatRequestBody[]
    }

    /**
     * A scripted model for the parent and one child. The child answers by the
     * round marker in its last user message. The parent dispatches round one,
     * waits while it holds only a handle, follows up the child it was told about
     * once the first answer arrives, and finishes when the second answer arrives.
     */
    function startContinuationModel(): ContinuationScript {
      const state = {
        parentCalls: [] as Record<string, unknown>[],
        childRequests: [] as ChatRequestBody[],
      }
      const call = (arguments_: Record<string, unknown>) => {
        state.parentCalls.push(arguments_)
        return {
          toolCalls: [
            {
              id: `call-${state.parentCalls.length}`,
              name: 'subagent',
              arguments: arguments_,
            },
          ],
        }
      }
      /** The child's answer for the round its last user message names, if any. */
      const childAnswer = (user: string): string | undefined => {
        if (user.includes(CONTINUE_DIRECTIVE)) return undefined
        if (user.includes(CHILD_ROUND_ONE)) return CHILD_ANSWER_ONE
        if (user.includes(CHILD_ROUND_TWO)) return CHILD_ANSWER_TWO
        return undefined
      }
      /**
       * The parent's turn, decided from the last message it was handed: a
       * handle or an earlier answer to wait on, the first answer to follow up,
       * or the second answer to finish on.
       */
      const parentTurn = (last: string, user: string) => {
        if (last.includes(REFUSAL_TEXT)) return { text: PARENT_REFUSED }
        if (last.includes(CHILD_ANSWER_TWO)) return { text: PARENT_FINAL }
        const childSession = SESSION_ID_IN_TEXT.exec(last)?.[1]
        if (last.includes(CHILD_ANSWER_ONE) && childSession !== undefined) {
          return call({
            agent: 'correctness-reviewer',
            description: 'Correct the reviewer return',
            prompt: `${CHILD_ROUND_TWO} Send a corrected payload.`,
            sessionID: childSession,
          })
        }
        if (
          user.includes(CONTINUE_DIRECTIVE) &&
          state.parentCalls.length === 0
        ) {
          return call({
            agent: 'correctness-reviewer',
            description: 'Review the change',
            prompt: `${CHILD_ROUND_ONE} Return the reviewer payload.`,
          })
        }
        return { text: 'WAITING' }
      }
      const respond = (body: ChatRequestBody) => {
        if (!Array.isArray(body.tools) || body.tools.length === 0) {
          return { text: 'Scripted title' }
        }
        const user = lastUserText(body)
        const answer = childAnswer(user)
        if (answer !== undefined) {
          state.childRequests.push(body)
          return { text: answer }
        }
        return parentTurn(messageText(body.messages?.at(-1)), user)
      }
      const server = Bun.serve({
        port: 0,
        async fetch(request) {
          if (
            request.method !== 'POST' ||
            !request.url.endsWith('/chat/completions')
          ) {
            return new Response('not found', { status: 404 })
          }
          const body = (await request.json()) as ChatRequestBody
          const chunks = scriptedResponseChunks(
            respond(body),
            'v2-continuation-response',
            Math.floor(Date.now() / 1000),
          )
          const payload = [
            ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
            'data: [DONE]\n\n',
          ].join('')
          return new Response(payload, {
            headers: { 'Content-Type': 'text/event-stream' },
          })
        },
      })
      return {
        url: `http://localhost:${server.port}/v1`,
        stop: () => server.stop(true),
        ...state,
      }
    }

    test(
      'a parent that calls subagent with a finished child sessionID wakes that child and gets its new reply',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const model = startContinuationModel()
        const host = await startAgentHost(pluginSpec, model)
        try {
          const session = await host.client.session.create({
            location: { directory: fixture.projectDir },
            agent: 'build',
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
          })
          await host.client.session.prompt({
            sessionID: session.id,
            text: `${CONTINUE_DIRECTIVE} Review, then re-ask the reviewer once.`,
          })
          // Hosts that report later go idle with only a handle in hand, so
          // `session.wait` is not the finish line; the parent's final marker is.
          const parentText = async () =>
            lastAssistantText(
              await host.client.session.context({ sessionID: session.id }),
            )
          await waitFor(
            async () => {
              await host.client.session.wait({ sessionID: session.id })
              return (await parentText())?.includes(PARENT_FINAL) === true
            },
            'the parent to finish after the continued child replied',
            60_000,
          )

          // The parent followed up the child the first dispatch named.
          expect(model.parentCalls).toHaveLength(2)
          const [dispatch, followUp] = model.parentCalls
          expect(dispatch?.sessionID).toBeUndefined()
          expect(followUp?.sessionID).toMatch(/^ses_/)

          // The child woke with its earlier context: round two's request still
          // carries round one's prompt and the child's own first answer.
          expect(model.childRequests).toHaveLength(2)
          const roundTwo = model.childRequests[1]
          const history = (roundTwo?.messages ?? [])
            .map((message) => messageText(message))
            .join('\n')
          expect(history).toContain(CHILD_ROUND_ONE)
          expect(history).toContain(CHILD_ANSWER_ONE)
          expect(lastUserText(roundTwo ?? {})).toContain(CHILD_ROUND_TWO)

          // Its new reply reached the parent as one final subagent report
          // from the same child session. The recorded child id, the
          // `completed` state and the second answer sit in that one message:
          // round one's completed report carries the same id and state, so
          // checking them apart would pass with the answer in a report that
          // is not final.
          const reports = reportTexts(
            await host.client.session.context({ sessionID: session.id }),
          )
          const secondReport = reports.find((text) =>
            text.includes(CHILD_ANSWER_TWO),
          )
          expect(
            isSubagentReport(secondReport ?? '', {
              sessionID: String(followUp?.sessionID),
              state: 'completed',
            }),
            `the second answer is in a completed report of ${followUp?.sessionID}: ${secondReport}`,
          ).toBe(true)
        } finally {
          model.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    /**
     * A plugin whose `execute.before` hook refuses a `subagent` call that
     * carries a `sessionID`, the way a host or plugin may refuse a follow-up.
     * The hook throws; the host reports the error to the model.
     */
    function createRefusingPlugin(rootDir: string): string {
      const dir = path.join(rootDir, 'refuse-continuation-plugin')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: 'refuse-continuation-plugin',
          type: 'module',
          exports: { '.': './index.js' },
        }),
      )
      fs.writeFileSync(
        path.join(dir, 'index.js'),
        `export default {
  id: 'refuse-continuation-plugin',
  async setup(ctx) {
    await ctx.tool.hook('execute.before', (event) => {
      const input = event.input
      if (event.tool === 'subagent' && input && input.sessionID) {
        throw new Error(${JSON.stringify(REFUSAL_TEXT)})
      }
    })
  },
}
`,
      )
      return dir
    }

    test(
      'a refused sessionID follow-up reaches the parent as a tool error and the child is never woken',
      async () => {
        const { pluginSpec } = extractPackagedPlugin(fixture, HOST)
        const model = startContinuationModel()
        const host = await startAgentHost(pluginSpec, model, {
          plugins: [pluginSpec, createRefusingPlugin(fixture.tempRoot)],
        })
        try {
          const session = await host.client.session.create({
            location: { directory: fixture.projectDir },
            agent: 'build',
            model: { providerID: SCRIPTED_PROVIDER, id: SCRIPTED_MODEL },
          })
          await host.client.session.prompt({
            sessionID: session.id,
            text: `${CONTINUE_DIRECTIVE} Review, then re-ask the reviewer once.`,
          })
          await waitFor(
            async () => {
              await host.client.session.wait({ sessionID: session.id })
              const last = lastAssistantText(
                await host.client.session.context({ sessionID: session.id }),
              )
              return last?.includes(PARENT_REFUSED) === true
            },
            'the parent to answer after the refused follow-up',
            60_000,
          )

          // The parent made the follow-up call, and the refusal text came back
          // to it as the result of that call.
          expect(model.parentCalls).toHaveLength(2)
          expect(model.parentCalls[1]?.sessionID).toMatch(/^ses_/)
          const context = JSON.stringify(
            await host.client.session.context({ sessionID: session.id }),
          )
          expect(context).toContain(REFUSAL_TEXT)
          // The refused call woke nothing: the child only ever ran round one.
          expect(model.childRequests).toHaveLength(1)
          expect(context).not.toContain(CHILD_ANSWER_TWO)
        } finally {
          model.stop()
          await host.server.stop()
        }
      },
      TIMEOUT_MS,
    )

    // The review agents ship a deny list: it names the tools a reviewer should
    // not have and sets nothing for `read`, `bash` or `external_directory`, so
    // the user's own rules and the host's defaults still decide those. The
    // reviewer tests compare a reviewer child with a control child of an agent
    // that has no permission block; `skill` is the host's own tool, which a
    // host may offer and refuse, so it is tolerated on both sides. The
    // throwaway agent tests write ordered rules straight into the host config.
    describe('a dispatched review agent', () => {
      const ALLOW_FOUR = [
        ['read', 'allow'],
        ['grep', 'allow'],
        ['glob', 'allow'],
        ['bash', 'allow'],
      ] as const

      /** What the parent has that the child must lack, so a denial is never a typo. */
      const PARENT_ONLY = [
        'subagent',
        'systematic_skill',
        'write',
        'edit',
        'systematic_search',
        ...(HOST_HAS_WEBFETCH ? ['webfetch'] : []),
        'execute',
      ]

      function dispatch(
        agent: string,
        options: Partial<Parameters<typeof runReviewerOffer>[2]> = {},
      ) {
        return runReviewerOffer(HOST, fixture, {
          agent,
          marker: shippedAgentMarker(agent),
          ...options,
        })
      }

      /** Runs the reviewer, then the control agent, each in a fresh fixture. */
      async function reviewerAndControl(
        options: Partial<Parameters<typeof runReviewerOffer>[2]> = {},
      ) {
        const reviewer = await dispatch(REVIEWER_AGENT, options)
        destroyIsolatedFixture(fixture)
        fixture = createIsolatedFixture(HOST)
        const control = await dispatch(CONTROL_AGENT, options)
        return { reviewer, control }
      }

      test(
        'is offered what a control agent is, less the withheld tools',
        async () => {
          const { reviewer, control } = await reviewerAndControl()

          expect(reviewer.exitCode).toBe(0)
          expect(control.exitCode).toBe(0)
          expect(reviewerOfferFailures(HOST, reviewer, control)).toEqual([])
        },
        TIMEOUT_MS * 2,
      )

      test(
        'reads a file outside the project as a control agent does',
        async () => {
          const { reviewer, control } = await reviewerAndControl()

          expect(reviewer.exitCode).toBe(0)
          expect(
            readParityFailures(reviewer, control, EXTERNAL_NOTE_MARKER),
          ).toEqual([])
          if (!readOutcome(control, EXTERNAL_NOTE_MARKER).returned) {
            expect(readOutcome(reviewer, EXTERNAL_NOTE_MARKER).returned).toBe(
              false,
            )
          }
        },
        TIMEOUT_MS * 2,
      )

      test(
        'reads a project .env file as a control agent does',
        async () => {
          const { reviewer, control } = await reviewerAndControl({
            childRead: 'project-env',
          })

          expect(reviewer.exitCode).toBe(0)
          expect(
            readParityFailures(reviewer, control, ENV_FILE_MARKER),
          ).toEqual([])
          if (!readOutcome(control, ENV_FILE_MARKER).returned) {
            expect(readOutcome(reviewer, ENV_FILE_MARKER).returned).toBe(false)
          }
        },
        TIMEOUT_MS * 2,
      )

      test(
        "under the user's host-wide shell deny, neither the reviewer nor a control agent is offered the shell tool",
        async () => {
          const { reviewer, control } = await reviewerAndControl({
            hostConfig: hostShellDenyConfig(HOST),
          })

          expect(reviewer.exitCode).toBe(0)
          expect(reviewer.childIsAgent).toBe(true)
          expect(control.childIsAgent).toBe(true)
          expect(reviewer.childOffered).toContain('read')
          expect(reviewer.childOffered).not.toContain('shell')
          expect(control.childOffered).toContain('read')
          expect(control.childOffered).not.toContain('shell')
        },
        TIMEOUT_MS * 2,
      )

      test(
        'under a user overlay of systematic_skill: allow is offered that tool again',
        async () => {
          const run = await dispatch(REVIEWER_AGENT, {
            systematicConfig: {
              agents: {
                [REVIEWER_AGENT]: { permission: { systematic_skill: 'allow' } },
              },
            },
          })

          expect(run.exitCode).toBe(0)
          expect(run.childIsAgent).toBe(true)
          expect(run.parentOffered).toContain('systematic_skill')
          expect(run.childOffered).toContain('systematic_skill')
          expect(run.childOffered).not.toContain('write')
        },
        TIMEOUT_MS,
      )

      test(
        'a skill call for a planted skill does not return its body, while a control agent loads it',
        async () => {
          const childCall = {
            tool: 'skill',
            arguments: { id: PLANTED_SKILL_ID },
          }
          const reviewer = await runReviewerOffer(HOST, fixture, {
            agent: REVIEWER_AGENT,
            marker: shippedAgentMarker(REVIEWER_AGENT),
            childCall,
            plantSkill: true,
          })
          expect(reviewer.exitCode).toBe(0)
          expect(skillCallFailures(reviewer)).toEqual([])

          destroyIsolatedFixture(fixture)
          fixture = createIsolatedFixture(HOST)
          const control = await runReviewerOffer(HOST, fixture, {
            agent: CONTROL_AGENT,
            marker: shippedAgentMarker(CONTROL_AGENT),
            childCall,
            plantSkill: true,
          })
          expect(control.childCallResult).toContain(PLANTED_SKILL_MARKER)
        },
        TIMEOUT_MS * 2,
      )

      test(
        'under a user overlay of bash: deny is not offered the shell tool',
        async () => {
          const run = await runReviewerOffer(HOST, fixture, {
            agent: REVIEWER_AGENT,
            marker: shippedAgentMarker(REVIEWER_AGENT),
            systematicConfig: {
              agents: { [REVIEWER_AGENT]: { permission: { bash: 'deny' } } },
            },
          })

          expect(run.exitCode).toBe(0)
          expect(run.childIsAgent).toBe(true)
          expect(run.parentOffered).toContain('shell')
          expect(run.childOffered).toContain('read')
          expect(run.childOffered).not.toContain('shell')
        },
        TIMEOUT_MS,
      )

      test(
        'a control agent with no permission block is offered what the parent is',
        async () => {
          const run = await runReviewerOffer(HOST, fixture, {
            agent: CONTROL_AGENT,
            marker: shippedAgentMarker(CONTROL_AGENT),
          })

          expect(run.exitCode).toBe(0)
          expect(controlOfferFailures(HOST, run)).toEqual([])
          expect(run.childOffered).toEqual(
            expect.arrayContaining([
              'read',
              'shell',
              'write',
              'systematic_skill',
            ]),
          )
        },
        TIMEOUT_MS,
      )

      test(
        "a throwaway agent whose rules start with '*': deny is offered only the allowed tools",
        async () => {
          const run = await runReviewerOffer(HOST, fixture, {
            agent: THROWAWAY_AGENT,
            marker: THROWAWAY_MARKER,
            hostConfig: throwawayAgentConfig(HOST, {
              entries: [['*', 'deny'], ...ALLOW_FOUR],
            }),
          })

          expect(run.exitCode).toBe(0)
          expect(run.childIsAgent).toBe(true)
          for (const name of PARENT_ONLY) {
            expect(run.parentOffered, `parent is offered ${name}`).toContain(
              name,
            )
          }
          expect(withoutTolerated(HOST, run.childOffered).sort()).toEqual([
            'glob',
            'grep',
            'read',
            'shell',
          ])
        },
        TIMEOUT_MS,
      )

      test(
        'allows after a leading deny bring back web fetch, Code Mode and a plugin tool',
        async () => {
          const page = startFetchCounter()
          // The host's tool where there is one, else a script's `fetch`.
          const childCall = HOST_HAS_WEBFETCH
            ? { tool: 'webfetch', arguments: { url: page.url } }
            : {
                tool: 'execute',
                arguments: {
                  code: `return await (await fetch(${JSON.stringify(page.url)})).text()`,
                },
              }
          try {
            const run = await runReviewerOffer(HOST, fixture, {
              agent: THROWAWAY_AGENT,
              marker: THROWAWAY_MARKER,
              childCall,
              hostConfig: throwawayAgentConfig(HOST, {
                entries: [
                  ['*', 'deny'],
                  ...ALLOW_FOUR,
                  ['webfetch', 'allow'],
                  ['systematic_search', 'allow'],
                  ['execute', 'allow'],
                ],
              }),
            })

            expect(run.childIsAgent).toBe(true)
            expect(withoutTolerated(HOST, run.childOffered).sort()).toEqual([
              'execute',
              'glob',
              'grep',
              'read',
              'shell',
              'systematic_search',
              ...(HOST_HAS_WEBFETCH ? ['webfetch'] : []),
            ])
            expect(run.childCallResult).toContain(CONNECT_FETCH_PAGE)
            expect(page.hits()).toBe(1)
          } finally {
            page.stop()
          }
        },
        TIMEOUT_MS,
      )

      test(
        "a leading '*': deny also denies a read outside the project, and an external_directory: allow line permits it",
        async () => {
          const denied = await runReviewerOffer(HOST, fixture, {
            agent: THROWAWAY_AGENT,
            marker: THROWAWAY_MARKER,
            hostConfig: throwawayAgentConfig(HOST, {
              entries: [['*', 'deny'], ...ALLOW_FOUR],
            }),
          })
          expect(denied.childCallResult).toContain(
            'Permission denied: external_directory',
          )
          expect(denied.childCallResult).not.toContain(EXTERNAL_NOTE_MARKER)

          destroyIsolatedFixture(fixture)
          fixture = createIsolatedFixture(HOST)
          const allowed = await runReviewerOffer(HOST, fixture, {
            agent: THROWAWAY_AGENT,
            marker: THROWAWAY_MARKER,
            hostConfig: throwawayAgentConfig(HOST, {
              entries: [
                ['*', 'deny'],
                ...ALLOW_FOUR,
                ['external_directory', 'allow'],
              ],
            }),
          })
          expect(externalReadFailures(allowed)).toEqual([])
        },
        TIMEOUT_MS * 2,
      )
    })
  },
)

// The packaged skills directory sits outside the project, so each read there is
// an `external_directory` request. Under a user rule that asks for every
// external directory, the plugin's `evaluate` hook lets the read-class tools
// through and nothing else.
describe.skipIf(!isOpencodeAvailable(HOST))(
  'the packaged skills directory under a user rule that asks for every external directory',
  () => {
    const referenceHeading = (
      fs
        .readFileSync(
          path.join(REPO_ROOT, 'skills/ce-review/references/diff-scope.md'),
          'utf8',
        )
        .split('\n')
        .find((line) => line.startsWith('# ')) ?? ''
    ).trim()

    afterAll(() => {
      cleanupPackedTarball()
    })

    test(
      'read, grep and glob of the skills directory raise no ask and return their content',
      async () => {
        const run = await runSkillAccess({
          calls: ({ reference, referencesDir }) => [
            { name: 'read', args: { path: reference } },
            { name: 'grep', args: { pattern: 'Scope', path: referencesDir } },
            { name: 'glob', args: { pattern: '*.md', path: referencesDir } },
          ],
        })

        expect(referenceHeading).not.toBe('')
        expect(run.asks).toEqual([])
        expect(run.results).toHaveLength(3)
        expect(run.results[0]).toContain(referenceHeading)
        expect(run.results[1]).toContain('diff-scope.md')
        expect(run.results[2]).toContain('persona-catalog.md')
      },
      TIMEOUT_MS,
    )

    test(
      'a read of another external path still asks, and a rejected ask returns nothing',
      async () => {
        const run = await runSkillAccess({
          calls: ({ outsideFile }) => [
            { name: 'read', args: { path: outsideFile } },
          ],
        })

        expect(run.asks.map((ask) => ask.action)).toEqual([
          'external_directory',
        ])
        expect(run.asks[0]?.resources).toEqual([
          `${path.dirname(run.paths.outsideFile)}/*`,
        ])
        expect(run.results.join('\n')).not.toContain(
          SKILL_ACCESS_OUTSIDE_MARKER,
        )
      },
      TIMEOUT_MS,
    )

    test(
      'a read of a file symlink inside the skills directory that points outside still asks and returns nothing',
      async () => {
        const run = await runSkillAccess({
          prepare: ({ referencesDir, outsideFile }) => {
            fs.symlinkSync(outsideFile, path.join(referencesDir, 'leak.md'))
          },
          calls: ({ referencesDir }) => [
            {
              name: 'read',
              args: { path: path.join(referencesDir, 'leak.md') },
            },
          ],
        })

        expect(run.asks.map((ask) => ask.action)).toEqual([
          'external_directory',
        ])
        expect(run.asks[0]?.resources).toEqual([`${run.paths.referencesDir}/*`])
        expect(run.results.join('\n')).not.toContain(
          SKILL_ACCESS_OUTSIDE_MARKER,
        )
      },
      TIMEOUT_MS,
    )

    test(
      'a user deny that covers the package path still denies the read',
      async () => {
        const run = await runSkillAccess({
          permissions: ({ packageRoot }) => [
            ASK_EVERY_EXTERNAL_DIRECTORY,
            {
              action: 'external_directory',
              resource: `${packageRoot}/*`,
              effect: 'deny',
            },
          ],
          calls: ({ reference }) => [
            { name: 'read', args: { path: reference } },
          ],
        })

        expect(run.asks).toEqual([])
        expect(run.results[0]).toContain('Permission denied')
        expect(run.results[0]).not.toContain(referenceHeading)
      },
      TIMEOUT_MS,
    )

    test(
      'a write and an edit into the skills directory still ask and change nothing',
      async () => {
        const run = await runSkillAccess({
          calls: ({ newFile, reference }) => [
            { name: 'write', args: { path: newFile, content: 'WRITTEN\n' } },
            {
              name: 'edit',
              args: {
                path: reference,
                oldString: referenceHeading,
                newString: '# EDITED',
              },
            },
          ],
          watch: ({ newFile, reference }) => [newFile, reference],
        })

        expect(run.asks.map((ask) => ask.action)).toEqual([
          'external_directory',
          'external_directory',
        ])
        for (const ask of run.asks) {
          expect(ask.resources).toEqual([
            `${path.dirname(run.paths.reference)}/*`,
          ])
        }
        expect(run.files[run.paths.newFile]).toBeNull()
        expect(run.files[run.paths.reference]).toContain(referenceHeading)
        expect(run.files[run.paths.reference]).not.toContain('# EDITED')
      },
      TIMEOUT_MS,
    )

    test(
      'a bundled reviewer run as a primary agent reads the skills directory without asking',
      async () => {
        const run = await runSkillAccess({
          agent: 'correctness-reviewer',
          systematic: {
            agents: { 'correctness-reviewer': { mode: 'primary' } },
          },
          calls: ({ reference }) => [
            { name: 'read', args: { path: reference } },
          ],
        })

        expect(run.asks).toEqual([])
        expect(run.results[0]).toContain(referenceHeading)
      },
      TIMEOUT_MS,
    )
  },
)
