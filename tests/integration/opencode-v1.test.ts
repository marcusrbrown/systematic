// The OpenCode v1 behaviors that have no v2 counterpart, run by the two v1
// host jobs only:
//   - the packaged plugin's catalog is read from the v1 `tool.definition`
//     hook, and a rejected config is read from v1's `debug config` command.
//     The v2 equivalents (the catalog the model is offered, and a config that
//     fails the plugin load) live in opencode-v2.test.ts.
//   - the mixed-version test loads a published release next to the local
//     source, and that release only loads on v1.
// Nothing here may skip on a v2 host; the profile lists keep this file off it.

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
import { pathToFileURL } from 'node:url'

import { createOpencodeClient } from '@opencode-ai/sdk/v2'
import { requireOpencodeAvailable } from '../../scripts/lib/opencode-availability.js'
import { SEARCH_ERRORS } from '../../src/lib/search-core.js'
import {
  assertDelegatedSearchProof,
  type ChatRequest,
  createDelegatedSearchScript,
  type DelegatedSearchScript,
  evaluateDelegatedSearchProof,
  hasResearcherSystemMarker,
  plantDelegatedSearchFixture,
  researcherSystemMarker,
} from '../helpers/delegated-search-proof.js'
import {
  assertMixedVersionProbeEvents,
  assertOk,
  assertProbeCapturedEvents,
  buildIsolatedOpencodeEnv,
  buildOpencodeRunArgv,
  chatMessagesWithRole,
  cleanupPackedTarball,
  createIsolatedFixture,
  createProbePlugin,
  destroyIsolatedFixture,
  EXACT_OPENCODE_VERSION,
  extractPackagedPlugin,
  getOpencodeAvailability,
  type IsolatedFixture,
  isOpencodeAvailable,
  isProbeToolEvent,
  MAX_RETRIES,
  type OpencodeResult,
  opencodeAvailabilityReason,
  type ProbeChatRequest,
  packTarballOnce,
  REPO_ROOT,
  runOpencode,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROVIDER_ID,
  type ScriptedModelServer,
  scriptedResponseChunks,
  seedProjectOpencodeDir,
  spawnOpencodeChild,
  startOpencodeServer,
  startProgrammableModelServer,
  TARGET_OPENCODE_HOST,
  TIMEOUT_MS,
  toolCallTurn,
  withScriptedProvider,
} from './fixtures/opencode-host.js'

// This call lives here rather than in the fixture module, so importing the
// fixture never spawns the launcher at module scope (see
// tests/process/opencode-host-no-spawn.test.ts).
requireOpencodeAvailable(getOpencodeAvailability())
if (!isOpencodeAvailable()) {
  console.warn(
    `[systematic] skipping OpenCode-dependent tests in opencode-v1.test.ts: ${opencodeAvailabilityReason()}`,
  )
}

// The host's own tool-invocation log line, produced only if OpenCode actually
// dispatched the scripted `systematic_skill` call with the expected skill name.
function expectSetupSkillLoaded(result: OpencodeResult): void {
  assertOk(result)
  expect(result.stderr).toMatch(
    /(?:Skill\s+"?git-clean-gone-branches"?|systematic_skill\s*\{"name":"(?:systematic:)?git-clean-gone-branches"\})/i,
  )
}

interface ScriptedToolRun {
  tool: string
  args: Record<string, unknown>
  /** Runs the call as this agent; omitted runs the host's default agent. */
  agent?: string
}

function toolMessageText(message: unknown): string {
  const content = (message as { content?: unknown }).content
  return typeof content === 'string' ? content : JSON.stringify(content)
}

/**
 * A scripted model that makes one tool call and reads the answer. The text of
 * the first tool result the host sent back is `result()`; it is empty when the
 * host never ran the call.
 */
function startToolCallModel(call: ScriptedToolRun): ScriptedModelServer & {
  result(): string
} {
  let issued = false
  let toolResult = ''
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        !request.url.endsWith('/chat/completions')
      ) {
        return new Response('not found', { status: 404 })
      }
      const body = (await request.json()) as {
        tools?: unknown[]
        messages?: { role?: string }[]
      }
      const toolMessage = body.messages?.find((m) => m.role === 'tool')
      if (toolMessage !== undefined && toolResult === '') {
        toolResult = toolMessageText(toolMessage)
      }
      const offersTools = Array.isArray(body.tools) && body.tools.length > 0
      const response =
        offersTools && !issued && toolMessage === undefined
          ? {
              toolCalls: [
                { id: 'v1-skill-call', name: call.tool, arguments: call.args },
              ],
            }
          : { text: 'done' }
      if (response.toolCalls) issued = true
      const chunks = scriptedResponseChunks(
        response,
        'v1-skill-response',
        Math.floor(Date.now() / 1000),
      )
      const encoder = new TextEncoder()
      const sse = [
        ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
        'data: [DONE]\n\n',
      ].join('')
      return new Response(encoder.encode(sse), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  return {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
    result: () => toolResult,
  }
}

/**
 * Runs one scripted tool call through a real v1 host with the packaged plugin
 * and returns what the tool answered. The host's own permission check sits in
 * front of the tool, so a refusal comes back as the host's refusal text.
 */
async function callToolOnHost(
  fixture: IsolatedFixture,
  pluginUrl: string,
  call: ScriptedToolRun,
): Promise<string> {
  const model = startToolCallModel(call)
  try {
    const configContent = withScriptedProvider(
      JSON.stringify({ plugin: [pluginUrl], snapshot: false }),
      model.url,
    )
    const argv = buildOpencodeRunArgv(
      TARGET_OPENCODE_HOST,
      'run the scripted call',
    )
    const prompt = argv.pop()
    if (prompt === undefined) throw new Error('run argv has no prompt')
    if (call.agent !== undefined) argv.push('--agent', call.agent)
    argv.push(prompt)
    const result = await spawnOpencodeChild(argv, {
      cwd: fixture.projectDir,
      env: buildIsolatedOpencodeEnv(fixture, configContent),
      timeoutMs: TIMEOUT_MS,
    })
    assertOk(result)
    return model.result()
  } finally {
    model.stop()
  }
}

/**
 * A scripted model that answers every request from a delegated-search script
 * and keeps no state of its own. The script decides each turn from the request.
 */
function startDelegatedSearchModel(
  script: DelegatedSearchScript,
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
      const body = (await request.json()) as ChatRequest
      const chunks = scriptedResponseChunks(
        script.respond(body),
        'v1-delegated-search-response',
        Math.floor(Date.now() / 1000),
      )
      const sse = [
        ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
        'data: [DONE]\n\n',
      ].join('')
      return new Response(new TextEncoder().encode(sse), {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })
  return {
    url: `http://localhost:${server.port}/v1`,
    stop: () => server.stop(true),
  }
}

/**
 * A scripted model that records every request and answers each with plain
 * text. A compaction request offers no tools, so the programmable server, which
 * counts a tool-less request as a title and drops it, cannot see one.
 */
function startRecordingModel(): ScriptedModelServer & {
  readonly requests: ProbeChatRequest[]
} {
  const requests: ProbeChatRequest[] = []
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      if (
        request.method !== 'POST' ||
        !request.url.endsWith('/chat/completions')
      ) {
        return new Response('not found', { status: 404 })
      }
      requests.push((await request.json()) as ProbeChatRequest)
      const chunks = scriptedResponseChunks(
        { text: 'done' },
        'v1-recording-response',
        Math.floor(Date.now() / 1000),
      )
      const sse = [
        ...chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`),
        'data: [DONE]\n\n',
      ].join('')
      return new Response(new TextEncoder().encode(sse), {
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
 * Runs the parent through `opencode run`, with the scripted parent dispatching
 * the learnings researcher by `task`. Returns what the run printed and what
 * the model saw. The researcher child is told apart from the parent by the
 * researcher's own opening line, read from its agent file.
 */
async function runDelegatedSearch(
  fixture: IsolatedFixture,
  pluginUrl: string,
): Promise<{ result: OpencodeResult; script: DelegatedSearchScript }> {
  plantDelegatedSearchFixture(fixture.projectDir)
  const marker = researcherSystemMarker(REPO_ROOT)
  const script = createDelegatedSearchScript({
    dispatch: {
      tool: 'task',
      arguments: {
        description: 'Search past solutions',
        prompt: 'Find the zebra flake solution.',
        subagent_type: 'learnings-researcher',
      },
    },
    isChildRequest: (request) => hasResearcherSystemMarker(request, marker),
  })
  const model = startDelegatedSearchModel(script)
  try {
    const configContent = withScriptedProvider(
      JSON.stringify({ plugin: [pluginUrl], snapshot: false }),
      model.url,
    )
    const result = await spawnOpencodeChild(
      buildOpencodeRunArgv(
        TARGET_OPENCODE_HOST,
        'Dispatch the learnings researcher to find the zebra flake solution.',
      ),
      {
        cwd: fixture.projectDir,
        env: buildIsolatedOpencodeEnv(fixture, configContent),
        timeoutMs: TIMEOUT_MS,
      },
    )
    return { result, script }
  } finally {
    model.stop()
  }
}

/**
 * Model-free `opencode debug config` invocation, isolated the same way as
 * `runOpencode`. Routed through `spawnOpencodeChild` (not `Bun.spawnSync`)
 * for the same reason `runOpencode` is: `Bun.spawnSync` signals only the
 * direct `bunx` process on timeout, leaving a `opencode-ai` grandchild
 * orphaned; `spawnOpencodeChild` reaps the whole process group instead.
 */
async function runOpencodeDebugConfig(
  fixture: IsolatedFixture,
  configContent: string,
): Promise<OpencodeResult> {
  const childEnv = buildIsolatedOpencodeEnv(fixture, configContent)
  return spawnOpencodeChild(
    [
      'bunx',
      `opencode-ai@${EXACT_OPENCODE_VERSION}`,
      'debug',
      'config',
      '--print-logs',
      '--log-level',
      'ERROR',
    ],
    { cwd: fixture.projectDir, env: childEnv, timeoutMs: TIMEOUT_MS },
  )
}

// Requires real `tar` and symlink semantics for artifact extraction; POSIX only.
describe.skipIf(!isOpencodeAvailable() || process.platform === 'win32')(
  'packaged-plugin runtime validation',
  () => {
    let fixture: IsolatedFixture

    beforeAll(() => {
      packTarballOnce()
    }, 200_000)

    afterAll(() => {
      cleanupPackedTarball()
    })

    beforeEach(() => {
      fixture = createIsolatedFixture()
    })

    afterEach(() => {
      destroyIsolatedFixture(fixture)
    })

    // A v1 host blocks plugin loading on its own cold `npm install` of
    // `@opencode-ai/plugin` into each config directory it finds without a
    // `node_modules`: about two minutes of CPU per start, in a fresh HOME. The
    // fixture seeds that install, so a start takes seconds. A run that waits
    // for the install fails here instead of eating the job's time limit.
    test(
      "a host start with the packaged plugin does not wait for the host's own dependency install",
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        const started = performance.now()
        const result = await runOpencode(
          'Use the systematic_skill tool to load systematic:git-clean-gone-branches',
          { fixture, configContent: JSON.stringify({ plugin: [pluginUrl] }) },
        )
        const seconds = (performance.now() - started) / 1000
        expectSetupSkillLoaded(result)
        expect(seconds).toBeLessThan(60)
      },
      TIMEOUT_MS * MAX_RETRIES,
    )

    // Runs against `runOpencode`'s scripted local provider (no network,
    // no hosted-model dependency); see fixtures/opencode-host.ts.
    test(
      'packaged plugin loads, warns on a removed disabled_skills name, and exposes a compliant catalog',
      async () => {
        const probe = createProbePlugin(fixture)
        const { pluginUrl } = extractPackagedPlugin(fixture)
        seedProjectOpencodeDir(fixture)
        fs.writeFileSync(
          path.join(fixture.projectDir, '.opencode/systematic.json'),
          JSON.stringify({ disabled_skills: ['orchestrating-swarms'] }),
        )
        const configContent = JSON.stringify({
          plugin: [pluginUrl, probe.url],
        })

        const result = await runOpencode(
          'Use the systematic_skill tool to load systematic:git-clean-gone-branches',
          { fixture, configContent },
        )

        // Tool actually being invoked and its output surfacing proves the
        // packaged plugin's hooks registered and ran startup successfully.
        expectSetupSkillLoaded(result)
        expect(result.stderr).toContain(
          '[systematic] "orchestrating-swarms" in `disabled_skills` is no longer a bundled name and will be ignored.',
        )

        const events = assertProbeCapturedEvents(probe)
        const toolEvents = events.filter(isProbeToolEvent)
        expect(toolEvents.length).toBeGreaterThan(0)
        for (const event of toolEvents) {
          expect(event.description).toContain(
            'systematic:orchestrating-subagents',
          )
          expect(event.description).not.toContain(
            'systematic:orchestrating-swarms',
          )
          expect(event.description).not.toContain(
            'systematic:claude-permissions-optimizer',
          )
        }
      },
      TIMEOUT_MS * MAX_RETRIES,
    )

    test(
      'packaged plugin skips a project config with an unrecognized disabled_skills name, model-free',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        seedProjectOpencodeDir(fixture)
        fs.writeFileSync(
          path.join(fixture.projectDir, '.opencode/systematic.json'),
          JSON.stringify({ disabled_skills: ['never-existed-skill'] }),
        )
        const configContent = JSON.stringify({ plugin: [pluginUrl] })

        const result = await runOpencodeDebugConfig(fixture, configContent)

        // The project file comes from a repository, so a failing one is
        // skipped and the plugin still loads: the host does not log a failed
        // load, and the one warning names the file and the failing field.
        // Asserting exitCode === 0 (not just log content) prevents a hang or
        // crash from silently passing.
        expect(result.exitCode).toBe(0)
        expect(result.stderr).not.toContain('failed to load plugin')
        const skipped = result.stderr
          .split('\n')
          .filter((line) => line.includes('was skipped'))
        expect(skipped).toHaveLength(1)
        expect(skipped[0]).toContain('.opencode/systematic.json')
        expect(skipped[0]).toContain('disabled_skills')
        expect(result.stderr).not.toContain('never-existed-skill')
      },
      TIMEOUT_MS,
    )

    // Read over the server's API: `debug config` cuts a piped stdout short on a
    // config this large.
    test(
      'a user overlay written as provider/model#variant reaches the host config as a separate model and variant',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        const project = fs.realpathSync(fixture.projectDir)
        // Model overlays are read from user-level config.
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            agents: {
              'repo-research-analyst': {
                model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}#high`,
              },
            },
          }),
        )
        const server = await startOpencodeServer(
          fixture,
          JSON.stringify({ plugin: [pluginUrl] }),
        )
        try {
          const client = createOpencodeClient({
            baseUrl: server.url,
            directory: project,
          })

          const resolved = await client.config.get({ directory: project })

          const agent = resolved.data?.agent?.['repo-research-analyst']
          expect({ model: agent?.model, variant: agent?.variant }).toEqual({
            model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
            variant: 'high',
          })
        } finally {
          await server.stop()
        }
      },
      TIMEOUT_MS,
    )

    // Delivery only: a paced repeat could not arrive for 8 s, so the unit tests
    // own "once". `serve` is not an interactive screen, so the line stays on
    // standard error. An attached client gets the toast from the event stream. The host's own
    // `--print-logs` mirrors its log there too, so the standard-error check reads
    // the line as the plugin wrote it, at the start of a line.
    test(
      'a diagnostic the person can fix reaches an attached client as a toast on serve and stays on standard error and in the host log',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        seedProjectOpencodeDir(fixture)
        fs.writeFileSync(
          path.join(fixture.projectDir, '.opencode/systematic.json'),
          JSON.stringify({ workflow_guard: true }),
        )
        const project = fs.realpathSync(fixture.projectDir)
        const server = await startOpencodeServer(
          fixture,
          JSON.stringify({ plugin: [pluginUrl], snapshot: false }),
        )
        const toasts: { title?: string; message: string; variant: string }[] =
          []
        try {
          const client = createOpencodeClient({
            baseUrl: server.url,
            directory: project,
          })
          // Subscribing loads the directory's plugins, ahead of the delayed toast.
          // One attempt, so the stream ends when the server stops. (Aborting it
          // by signal leaves the SDK's reader cancel rejecting unhandled.)
          const { stream } = await client.event.subscribe(
            { directory: project },
            { sseMaxRetryAttempts: 1 },
          )
          void (async () => {
            for await (const event of stream) {
              if (event.type === 'tui.toast.show') {
                toasts.push(event.properties)
              }
            }
          })()

          const deadline = Date.now() + 60_000
          while (toasts.length === 0 && Date.now() < deadline) {
            await Bun.sleep(100)
          }

          expect(toasts[0]?.title).toBe('Systematic')
          expect(toasts[0]?.variant).toBe('warning')
          expect(toasts[0]?.message).toStartWith(
            '`workflow_guard` in config (./.opencode/systematic.json) has been removed and is ignored.',
          )
          expect(toasts[0]?.message).toEndWith(
            ' Full text: OpenCode log, service=systematic.',
          )
          const written = server
            .output()
            .split('\n')
            .filter((line) => line.startsWith('[systematic] `workflow_guard`'))
          expect(written.length).toBeGreaterThan(0)

          const logDir = path.join(fixture.xdgDataHome, 'opencode/log')
          const logged = fs
            .readdirSync(logDir)
            .flatMap((file) =>
              fs.readFileSync(path.join(logDir, file), 'utf8').split('\n'),
            )
            .filter(
              (line) =>
                line.includes('service=systematic') &&
                line.includes('workflow_guard'),
            )
          expect(logged.length).toBeGreaterThan(0)
          expect(logged[0]).toContain('level=WARN')
        } finally {
          await server.stop()
        }
      },
      TIMEOUT_MS,
    )

    // The two skill tools ask for permission under different names on v1: the
    // native `skill` tool asks with the bare name, `systematic_skill` with
    // `systematic:<name>`. These two tests run both through the real host.
    test(
      'systematic_skill refuses a skill a managed agent may not load while the listed skill and a sibling agent load',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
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

        const allowed = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_skill',
          args: { name: 'git-worktree' },
          agent: 'repo-research-analyst',
        })
        const denied = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_skill',
          args: { name: 'git-clean-gone-branches' },
          agent: 'repo-research-analyst',
        })
        const native = await callToolOnHost(fixture, pluginUrl, {
          tool: 'skill',
          args: { name: 'git-worktree' },
          agent: 'repo-research-analyst',
        })
        const sibling = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_skill',
          args: { name: 'git-clean-gone-branches' },
          agent: 'learnings-researcher',
        })

        expect(allowed).toContain(
          '<skill_content name="systematic:git-worktree">',
        )
        expect(denied).not.toContain('<skill_content')
        expect(denied.toLowerCase()).toContain('rule')
        // The native tool keeps working for the listed skill.
        expect(native).toContain('<skill_content name="git-worktree">')
        expect(sibling).toContain(
          '<skill_content name="systematic:git-clean-gone-branches">',
        )
      },
      TIMEOUT_MS * 4,
    )

    test(
      'an explicit systematic: deny is kept when a hand-written bare allow wins over a category skills list',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({
            categories: { review: { skills: ['git-worktree'] } },
            agents: {
              'correctness-reviewer': {
                mode: 'primary',
                permission: {
                  systematic_skill: 'allow',
                  skill: {
                    'systematic:git-worktree': 'deny',
                    'git-worktree': 'allow',
                  },
                },
              },
            },
          }),
        )

        const viaSystematic = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_skill',
          args: { name: 'git-worktree' },
          agent: 'correctness-reviewer',
        })
        const viaNative = await callToolOnHost(fixture, pluginUrl, {
          tool: 'skill',
          args: { name: 'git-worktree' },
          agent: 'correctness-reviewer',
        })

        // The user's prefixed deny still refuses systematic_skill ...
        expect(viaSystematic).not.toContain('<skill_content')
        expect(viaSystematic.toLowerCase()).toContain('rule')
        // ... and the bare allow still lets the native tool load the skill.
        expect(viaNative).toContain('<skill_content name="git-worktree">')
      },
      TIMEOUT_MS * 2,
    )
    test(
      'the native skill tool refuses a skill in disabled_skills, and still loads an enabled one',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        seedProjectOpencodeDir(fixture)
        fs.writeFileSync(
          path.join(fixture.projectDir, '.opencode/systematic.json'),
          JSON.stringify({ disabled_skills: ['git-worktree'] }),
        )

        const refused = await callToolOnHost(fixture, pluginUrl, {
          tool: 'skill',
          args: { name: 'git-worktree' },
        })
        const control = await callToolOnHost(fixture, pluginUrl, {
          tool: 'skill',
          args: { name: 'git-clean-gone-branches' },
        })

        expect(refused).not.toContain('<skill_content')
        expect(refused.toLowerCase()).toContain('rule')
        expect(control).toContain(
          '<skill_content name="git-clean-gone-branches">',
        )
      },
      TIMEOUT_MS * 2,
    )

    // A successful call proves the tool registered, so this leg does not
    // assert the offered tool names (the helper returns only the result text).
    // It is also the proof that the host's tool context carries `directory`,
    // on the floor lane too: the adapter has no other directory to use, so the
    // tool finds the document only when `context.directory` is the project.
    test(
      'systematic_search finds a document under the host project, and limit 0 and 21 reach the core',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        fs.mkdirSync(path.join(fixture.projectDir, 'docs/solutions'), {
          recursive: true,
        })
        fs.writeFileSync(
          path.join(fixture.projectDir, 'docs/solutions/zebra-flake.md'),
          '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
        )

        const found = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_search',
          args: { query: 'zebra flake retry' },
        })
        const zero = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_search',
          args: { query: 'zebra flake retry', limit: 0 },
        })
        const tooMany = await callToolOnHost(fixture, pluginUrl, {
          tool: 'systematic_search',
          args: { query: 'zebra flake retry', limit: 21 },
        })

        expect(found).toContain('docs/solutions/zebra-flake.md')
        expect(found).toContain('Zebra crossing flake')
        // Recorded behavior: the v1 host passes an out-of-range integer
        // through, so the core's fixed error is what the model sees.
        expect(zero).toContain(SEARCH_ERRORS.limitInvalid)
        expect(tooMany).toContain(SEARCH_ERRORS.limitInvalid)
      },
      TIMEOUT_MS * 3,
    )

    // The parent dispatches the researcher through `task`, the child calls
    // the plugin's search tool, and the result travels back to the parent.
    // Runs on the floor and current lanes alike.
    test(
      'a dispatched learnings-researcher child calls systematic_search and its result reaches the parent',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)

        const { result, script } = await runDelegatedSearch(fixture, pluginUrl)

        assertOk(result)
        // `opencode run` prints the parent's final message and nothing else
        // on stdout, so stdout is that one message. The proof requires it to
        // carry the parent's marker and both planted paths.
        assertDelegatedSearchProof({
          ...script.observation(),
          parentAnswer: result.stdout.trim(),
        })
      },
      TIMEOUT_MS * 2,
    )

    test(
      'with search.enabled false the researcher child is not offered the tool and the proof fails saying so',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        fs.writeFileSync(
          path.join(fixture.configDir, 'systematic.json'),
          JSON.stringify({ search: { enabled: false } }),
        )

        const { result, script } = await runDelegatedSearch(fixture, pluginUrl)

        assertOk(result)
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
      TIMEOUT_MS * 2,
    )

    // U6: Slim declared in the merged plugin list next to the orchestrator. The
    // stub below is a real, loadable plugin named for Slim, so the host loads
    // both and the warning is the only difference. `debug config` runs every
    // plugin's config hook and needs no model.
    describe('Slim preflight', () => {
      const WARNING_FIX = 'then restart OpenCode. Systematic continues to load.'

      function plantSlimStub(): string {
        const dir = path.join(fixture.tempRoot, 'oh-my-opencode-slim')
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'package.json'),
          JSON.stringify({
            name: 'oh-my-opencode-slim',
            type: 'module',
            main: './index.mjs',
          }),
        )
        fs.writeFileSync(
          path.join(dir, 'index.mjs'),
          'export default async function slimStub() { return {} }\n',
        )
        return pathToFileURL(dir).href
      }

      function countWarnings(stderr: string): number {
        return stderr.split(WARNING_FIX).length - 1
      }

      test(
        'with Slim declared in the project config, one warning names it and both fixes, and the orchestrator still loads',
        async () => {
          const { pluginUrl } = extractPackagedPlugin(fixture)
          const slim = plantSlimStub()
          fs.writeFileSync(
            path.join(fixture.projectDir, 'opencode.json'),
            JSON.stringify({ plugin: [slim] }),
          )

          const result = await runOpencodeDebugConfig(
            fixture,
            JSON.stringify({ plugin: [pluginUrl] }),
          )

          expect(result.exitCode).toBe(0)
          expect(countWarnings(result.stderr)).toBe(1)
          expect(result.stderr).toContain(slim)
          expect(result.stderr).toContain('disabled_agents')
          // Not blocked: the host config still carries the orchestrator.
          expect(result.stdout).toContain('"orchestrator"')
        },
        TIMEOUT_MS * 2,
      )

      test(
        'with Slim declared in the global config, listed before Systematic, one warning',
        async () => {
          const { pluginUrl } = extractPackagedPlugin(fixture)
          const slim = plantSlimStub()
          fs.writeFileSync(
            path.join(fixture.configDir, 'opencode.json'),
            JSON.stringify({ plugin: [slim] }),
          )

          const result = await runOpencodeDebugConfig(
            fixture,
            JSON.stringify({ plugin: [pluginUrl] }),
          )

          expect(result.exitCode).toBe(0)
          expect(countWarnings(result.stderr)).toBe(1)
          expect(result.stderr).toContain(slim)
        },
        TIMEOUT_MS * 2,
      )

      test(
        'with no Slim there is no warning',
        async () => {
          const { pluginUrl } = extractPackagedPlugin(fixture)

          const result = await runOpencodeDebugConfig(
            fixture,
            JSON.stringify({ plugin: [pluginUrl] }),
          )

          expect(result.exitCode).toBe(0)
          expect(countWarnings(result.stderr)).toBe(0)
          expect(result.stdout).toContain('"orchestrator"')
        },
        TIMEOUT_MS * 2,
      )

      test(
        'with the orchestrator disabled and Slim declared there is no warning and no orchestrator',
        async () => {
          const { pluginUrl } = extractPackagedPlugin(fixture)
          const slim = plantSlimStub()
          fs.writeFileSync(
            path.join(fixture.configDir, 'systematic.json'),
            JSON.stringify({ disabled_agents: ['orchestrator'] }),
          )
          fs.writeFileSync(
            path.join(fixture.projectDir, 'opencode.json'),
            JSON.stringify({ plugin: [slim] }),
          )

          const result = await runOpencodeDebugConfig(
            fixture,
            JSON.stringify({ plugin: [pluginUrl] }),
          )

          expect(result.exitCode).toBe(0)
          expect(countWarnings(result.stderr)).toBe(0)
          expect(result.stderr).not.toContain('disabled_agents')
          expect(result.stdout).not.toContain('"orchestrator"')
        },
        TIMEOUT_MS * 2,
      )
    })

    // The compaction agent is a host-internal agent: its request gets no
    // bootstrap, while the same session's ordinary turn does.
    test(
      'a compaction request carries no bootstrap, and the ordinary request in the same session does',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        const project = fs.realpathSync(fixture.projectDir)
        const model = startRecordingModel()
        const server = await startOpencodeServer(
          fixture,
          withScriptedProvider(
            JSON.stringify({
              plugin: [pluginUrl],
              snapshot: false,
              model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
            }),
            model.url,
          ),
        )
        try {
          const client = createOpencodeClient({
            baseUrl: server.url,
            directory: project,
          })
          // A titled session makes the host send no title request.
          const created = await client.session.create({
            directory: project,
            title: 'compaction',
          })
          const sessionID = created.data?.id
          if (sessionID === undefined) throw new Error('no session id')
          const scripted = {
            providerID: SCRIPTED_PROVIDER_ID,
            modelID: SCRIPTED_MODEL_ID,
          }
          const prompted = await client.session.prompt({
            sessionID,
            directory: project,
            model: scripted,
            parts: [{ type: 'text', text: 'Say done.' }],
          })
          expect(prompted.error).toBeUndefined()
          const summarized = await client.session.summarize({
            sessionID,
            directory: project,
            ...scripted,
          })
          expect(summarized.error).toBeUndefined()

          const systems = model.requests.map((body) =>
            chatMessagesWithRole(body, 'system').join('\n'),
          )
          const isCompaction = (system: string): boolean =>
            system.includes('You are a context summarization agent')
          const compaction = systems.filter(isCompaction)
          const ordinary = systems.filter((system) => !isCompaction(system))
          expect(compaction).toHaveLength(1)
          expect(ordinary).toHaveLength(1)
          expect(ordinary[0]).toContain('<SYSTEMATIC_WORKFLOWS>')
          expect(compaction[0]).not.toContain('<SYSTEMATIC_WORKFLOWS>')
        } finally {
          await server.stop()
          model.stop()
        }
      },
      TIMEOUT_MS,
    )

    // AE8: the orchestrator is the default agent and its
    // system prefix is the same bytes on every request of a multi-turn
    // session: a read, an edit, a background dispatch and the completion
    // notice that wakes the parent. A scripted model makes every call, so this
    // pins what the host sends, not what a live model would choose.
    test(
      'the orchestrator system prefix is byte-identical across a session of reads, an edit, a background dispatch and a completion notice',
      async () => {
        const { pluginUrl } = extractPackagedPlugin(fixture)
        const project = fs.realpathSync(fixture.projectDir)
        const notes = path.join(project, 'notes.txt')
        fs.writeFileSync(notes, 'alpha\nbeta\n')

        const ORCHESTRATOR_LINE = 'You are the orchestrator.'
        const CHILD_BRIEF = 'AE8-CHILD-BRIEF'
        const isParent = (body: ProbeChatRequest): boolean =>
          chatMessagesWithRole(body, 'system').some((text) =>
            text.includes(ORCHESTRATOR_LINE),
          )
        let parentTurn = 0
        const model = startProgrammableModelServer((body) => {
          if (!isParent(body)) return { text: 'CHILD-REPORT found beta' }
          const turn = parentTurn
          parentTurn += 1
          switch (turn) {
            case 0:
              return toolCallTurn('ae8-read', 'read', { filePath: notes })
            case 1:
              return toolCallTurn('ae8-edit', 'edit', {
                filePath: notes,
                oldString: 'beta',
                newString: 'gamma',
              })
            case 2:
              return toolCallTurn('ae8-task', 'task', {
                description: 'Find gamma',
                prompt: `${CHILD_BRIEF} Report where gamma appears.`,
                subagent_type: 'explorer',
                background: true,
              })
            case 3:
              return { text: 'PARENT-WAITING' }
            default:
              return { text: 'PARENT-DONE' }
          }
        })
        const server = await startOpencodeServer(
          fixture,
          withScriptedProvider(
            JSON.stringify({
              plugin: [pluginUrl],
              snapshot: false,
              formatter: false,
              lsp: false,
              share: 'disabled',
              model: `${SCRIPTED_PROVIDER_ID}/${SCRIPTED_MODEL_ID}`,
              permission: { edit: 'allow', read: 'allow' },
            }),
            model.url,
          ),
          { OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS: 'true' },
        )
        try {
          const client = createOpencodeClient({
            baseUrl: server.url,
            directory: project,
          })
          const created = await client.session.create({
            directory: project,
            title: 'ae8',
          })
          const sessionID = created.data?.id
          if (sessionID === undefined) throw new Error('no session id')
          // No agent and no model named: the host picks the default agent.
          await client.session.promptAsync({
            sessionID,
            directory: project,
            model: {
              providerID: SCRIPTED_PROVIDER_ID,
              modelID: SCRIPTED_MODEL_ID,
            },
            parts: [{ type: 'text', text: 'Find where beta is, rename it.' }],
          })

          const deadline = Date.now() + TIMEOUT_MS
          while (parentTurn < 5 && Date.now() < deadline) await Bun.sleep(200)
          // Settle: the last parent turn is a plain answer.
          await Bun.sleep(500)

          const parentRequests = model.requests.filter(isParent)
          const prefixes = parentRequests.map((body) =>
            JSON.stringify(chatMessagesWithRole(body, 'system')),
          )
          // The read, the edit, the dispatch, the turn after its handle and
          // the turn after the completion notice: at least five requests.
          expect(parentRequests.length).toBeGreaterThanOrEqual(5)
          expect(new Set(prefixes).size).toBe(1)
          expect(prefixes[0]).toContain(ORCHESTRATOR_LINE)
          expect(prefixes[0]).toContain('systematic_task_message')
          expect(prefixes[0]).toContain('`task_id`')
          expect(fs.readFileSync(notes, 'utf8')).toContain('gamma')
          // The dispatch really ran as a child of this session.
          const children = await client.session.children({
            sessionID,
            directory: project,
          })
          expect(children.data?.length).toBe(1)
          expect(model.requests.some((body) => !isParent(body))).toBe(true)
        } finally {
          await server.stop()
          model.stop()
        }
      },
      TIMEOUT_MS * 3,
    )
  },
)

const MIXED_VERSION_ENABLED = process.env.SYSTEMATIC_MIXED_VERSION_TEST === '1'

function buildMixedVersionConfig(probePluginUrl: string): string {
  // Pin the published package to a known-good OpenCode integration surface;
  // bump this only when intentionally revalidating a newer release here.
  const pinnedPackage = '@fro.bot/systematic@2.14.1'
  const localSource = `file://${path.join(REPO_ROOT, 'src/index.ts')}`
  return JSON.stringify({
    plugin: [pinnedPackage, localSource, probePluginUrl],
  })
}

describe.skipIf(!isOpencodeAvailable())(
  'opencode mixed-version integration',
  () => {
    let fixture: IsolatedFixture

    beforeEach(() => {
      fixture = createIsolatedFixture()
    })

    afterEach(() => {
      destroyIsolatedFixture(fixture)
    })

    test.skipIf(!MIXED_VERSION_ENABLED)(
      'pinned package plus local source keep systematic_skill deterministic and converge bootstrap',
      async () => {
        const probe = createProbePlugin(fixture)
        const result = await runOpencode(
          'Use the systematic_skill tool to load ce:review',
          {
            fixture,
            configContent: buildMixedVersionConfig(probe.url),
            extraEnv: {
              npm_config_cache: path.join(fixture.tempRoot, 'npm-cache'),
              npm_config_prefix: path.join(fixture.tempRoot, 'npm-prefix'),
            },
          },
        )

        assertOk(result)
        expect(result.stderr).toMatch(/systematic_skill/)
        expect(result.stdout).toMatch(/ce:review/i)

        const events = assertProbeCapturedEvents(probe)

        assertMixedVersionProbeEvents(events)

        const toolEvents = events.filter(isProbeToolEvent)
        expect(toolEvents.length).toBeGreaterThanOrEqual(2)
        expect(new Set(toolEvents.map((event) => event.description)).size).toBe(
          1,
        )
        expect(
          new Set(toolEvents.map((event) => JSON.stringify(event.parameters)))
            .size,
        ).toBe(1)
        for (const event of toolEvents) {
          expect(event.description).toContain('## Available Systematic Skills')
          expect(event.description).toMatch(
            /ce:brainstorm|systematic:git-clean-gone-branches/,
          )
          expect(event.description).not.toContain('<available_skills>')
          expect(event.description).not.toContain('<location>')
        }
      },
      TIMEOUT_MS * MAX_RETRIES,
    )
  },
)
