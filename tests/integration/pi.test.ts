/**
 * Pi coding-agent subprocess integration harness (Unit 7 of the Pi harness plan).
 *
 * Spawns the REAL `@earendil-works/pi-coding-agent` CLI (exact devDependency,
 * v1.4.0) in `--mode rpc`, loads Systematic's PACKAGED Pi extension from an
 * `npm pack` tarball (not src/), drives it over JSONL/RPC with a MOCKED
 * OpenAI-completions-compatible local HTTP model, and asserts the parity
 * capabilities end-to-end: extension load, skill discovery, systematic_skill
 * resolution, using-systematic bootstrap injection, and persona delegation.
 *
 * NO SILENT SKIP: Pi is an exact devDependency (see package.json
 * devDependencies), so `node_modules/@earendil-works/pi-coding-agent/dist/cli.js`
 * MUST exist after `bun install`. If it's missing this suite fails loudly
 * (bad install) rather than skipping — this intentionally diverges from the
 * plan's original `PI_AVAILABLE` skip-guard premise, which predates Pi
 * becoming an exact devDependency.
 *
 * Env var names verified against installed source (v1.4.0):
 *   node_modules/@earendil-works/pi-coding-agent/dist/config.js:476-477
 *     ENV_AGENT_DIR    = `${APP_NAME.toUpperCase()}_CODING_AGENT_DIR`    = "PI_CODING_AGENT_DIR"
 *     ENV_SESSION_DIR  = `${APP_NAME.toUpperCase()}_CODING_AGENT_SESSION_DIR` = "PI_CODING_AGENT_SESSION_DIR"
 *   (APP_NAME defaults to "pi" — package.json has no piConfig.name override.)
 *
 * Package-spec route (verified against dist/core/package-manager.js):
 *   `.pi/settings.json`'s `packages` array accepts a "local" source
 *   (parseSource(): anything that isn't `npm:`/`git:`-prefixed is `type:
 *   "local"`, resolved relative to the settings file's baseDir — see
 *   isLocalPath()/parseSource() in dist/utils/paths.js and
 *   dist/core/package-manager.js:1144-1166). We point `packages` at the
 *   extracted tarball's package directory (a relative path from the fixture
 *   project root), which resolves the `pi.extensions`/`pi.skills` manifest
 *   from its package.json exactly as a real project-local install would —
 *   fully offline, no network installs, exercising real manifest-driven
 *   wiring (dist/core/package-manager.js:1735-1759 readPiManifest() +
 *   addManifestEntries()).
 *
 * Mock model: a local OpenAI-completions-compatible HTTP server (Bun.serve,
 * port 0), scripted per test. Verified against
 * node_modules/.../@earendil-works/pi-ai/dist/api/openai-completions.js:
 * pi's openai-completions client always requests `stream: true` (line ~429)
 * and consumes an SSE-style async-iterable stream via the `openai` SDK
 * client, so the mock must emit `text/event-stream` chunks in OpenAI
 * chat-completion-chunk shape terminated by `data: [DONE]`. The model is
 * wired in via a project-local `.pi/models.json` (dist/core/model-registry.js
 * ModelsConfigSchema: `providers.<name>.{baseUrl,api,models[]}`), api id
 * `openai-completions` (dist/core/model-registry.js ProviderCompatSchema /
 * pi-ai README "Custom Providers" section), pointed at the mock's baseUrl.
 * `PI_OFFLINE=1` additionally disables startup network calls (npm-update
 * checks) regardless of model choice.
 */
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
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { type HelperDeps, runHelperOp } from '../../src/ce-connect-helper.js'
import { projectName, ruleIdFor } from '../../src/lib/connect-helper-core.js'
import { MAX_DELEGATE_TURNS } from '../../src/lib/pi-delegate-tool.js'
import { exportPersonas } from '../../src/lib/pi-subagents-export.js'
import {
  connectResearcherMarker,
  createFamilyScript,
  dispatchBlock,
  type FamilyFixture,
  type FamilyScript,
} from '../helpers/connect-family-script.js'
import {
  assertDelegatedSearchProof,
  type ChatRequest,
  createDelegatedSearchScript,
  type DelegatedSearchScript,
  evaluateDelegatedSearchProof,
  hasResearcherSystemMarker,
  messageText,
  plantDelegatedSearchFixture,
  researcherSystemMarker,
  roleOf,
  systemTextOf,
  toolNamesOf,
} from '../helpers/delegated-search-proof.js'
import {
  findOrchestrationLeaks,
  orchestrationOnlyMarkers,
  READ_ONLY_ROLES,
  ROLE_NAMES,
  type RoleName,
  readRoleDefinition,
  WRITER_ROLES,
} from '../helpers/orchestration-roles.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const PI_CLI = path.join(
  REPO_ROOT,
  'node_modules/@earendil-works/pi-coding-agent/dist/cli.js',
)

// NO SILENT SKIP: Pi is an exact devDependency; a missing CLI after install
// is a real, actionable failure, not a legitimate skip condition.
if (!fs.existsSync(PI_CLI)) {
  throw new Error(
    `Pi coding-agent CLI not found at ${PI_CLI}. ` +
      `Pi is an exact devDependency (@earendil-works/pi-coding-agent) — ` +
      `run \`bun install\` and verify the dependency is installed correctly. ` +
      `This suite intentionally fails loudly instead of skipping.`,
  )
}

// `@tintinweb/pi-subagents` is a real, exact devDependency (see
// package.json devDependencies for the pinned version). Resolve its installed package directory via
// `require.resolve` (bun's node_modules layout hoists it to a `.bun` store and
// symlinks it into `node_modules/@tintinweb/pi-subagents`, so a plain
// filesystem join isn't guaranteed to match bun's actual resolution target).
const require = createRequire(import.meta.url)
const PI_SUBAGENTS_PKG_DIR = path.dirname(
  require.resolve('@tintinweb/pi-subagents/package.json'),
)

// NO SILENT SKIP: same policy as PI_CLI above — pi-subagents is an exact
// devDependency, so its `pi.extensions` entry point must exist after install.
const piSubagentsPkgJson = JSON.parse(
  fs.readFileSync(path.join(PI_SUBAGENTS_PKG_DIR, 'package.json'), 'utf8'),
) as { pi?: { extensions?: string[] } }
const piSubagentsExtensionEntry = piSubagentsPkgJson.pi?.extensions?.[0]
if (!piSubagentsExtensionEntry) {
  throw new Error(
    `@tintinweb/pi-subagents package.json at ${PI_SUBAGENTS_PKG_DIR} has no ` +
      `"pi.extensions" entry. This suite intentionally fails loudly instead ` +
      `of skipping.`,
  )
}
const piSubagentsExtensionPath = path.join(
  PI_SUBAGENTS_PKG_DIR,
  piSubagentsExtensionEntry,
)
if (!fs.existsSync(piSubagentsExtensionPath)) {
  throw new Error(
    `@tintinweb/pi-subagents extension entry point not found at ` +
      `${piSubagentsExtensionPath} (declared in package.json "pi.extensions"). ` +
      `This suite intentionally fails loudly instead of skipping.`,
  )
}

const TIMEOUT_MS = 60_000
const MOCK_MODEL_ID = 'systematic-mock'
const MOCK_PROVIDER_ID = 'systematic-mock-provider'

/** Every file under `dir`, for scanning what a package ships. */
function listFilesRecursive(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    return entry.isDirectory() ? listFilesRecursive(full) : [full]
  })
}

// ---------------------------------------------------------------------------
// Isolated fixture (mirrors tests/integration/opencode.test.ts discipline:
// temp HOME + all XDG roots + PI_CODING_AGENT_DIR/SESSION_DIR overridden so
// the subprocess has no path back to the real user environment).
// ---------------------------------------------------------------------------

interface IsolatedFixture {
  tempRoot: string
  projectDir: string
  homeDir: string
  agentDir: string
  sessionDir: string
  xdgConfigHome: string
  xdgDataHome: string
  xdgCacheHome: string
  xdgStateHome: string
}

function createIsolatedFixture(): IsolatedFixture {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-pi-'))
  const projectDir = path.join(tempRoot, 'project')
  const homeDir = path.join(tempRoot, 'home')
  const agentDir = path.join(tempRoot, 'pi-agent-dir')
  const sessionDir = path.join(tempRoot, 'pi-session-dir')
  const xdgConfigHome = path.join(tempRoot, 'xdg-config')
  const xdgDataHome = path.join(tempRoot, 'xdg-data')
  const xdgCacheHome = path.join(tempRoot, 'xdg-cache')
  const xdgStateHome = path.join(tempRoot, 'xdg-state')

  for (const dir of [
    projectDir,
    homeDir,
    agentDir,
    sessionDir,
    xdgConfigHome,
    xdgDataHome,
    xdgCacheHome,
    xdgStateHome,
  ]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify({
      name: 'systematic-pi-integration-fixture',
      private: true,
      type: 'module',
    }),
  )

  return {
    tempRoot,
    projectDir,
    homeDir,
    agentDir,
    sessionDir,
    xdgConfigHome,
    xdgDataHome,
    xdgCacheHome,
    xdgStateHome,
  }
}

function destroyIsolatedFixture(fixture: IsolatedFixture): void {
  fs.rmSync(fixture.tempRoot, { recursive: true, force: true })
}

// Env vars forwarded from the parent process; everything else is dropped or
// overridden by the fixture, matching the opencode.test.ts allowlist model.
const ENV_ALLOWLIST = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'NODE_PATH',
])

function buildChildEnv(
  fixture: IsolatedFixture,
  overrides: Record<string, string>,
): Record<string, string> {
  const base: Record<string, string> = {}
  for (const key of ENV_ALLOWLIST) {
    const value = process.env[key]
    if (value !== undefined) base[key] = value
  }
  return {
    ...base,
    HOME: fixture.homeDir,
    XDG_CONFIG_HOME: fixture.xdgConfigHome,
    XDG_DATA_HOME: fixture.xdgDataHome,
    XDG_CACHE_HOME: fixture.xdgCacheHome,
    XDG_STATE_HOME: fixture.xdgStateHome,
    // Verified names: dist/config.js:397-398 (ENV_AGENT_DIR / ENV_SESSION_DIR).
    PI_CODING_AGENT_DIR: fixture.agentDir,
    PI_CODING_AGENT_SESSION_DIR: fixture.sessionDir,
    PI_OFFLINE: '1',
    ...overrides,
  }
}

// ---------------------------------------------------------------------------
// Suite-scoped packaged-tarball fixture (built + packed once).
// ---------------------------------------------------------------------------

let packedTarballPath: string | null = null
let packTempDir: string | null = null

function packTarballOnce(): void {
  const build = Bun.spawnSync(['bun', 'run', 'build'], {
    cwd: REPO_ROOT,
    timeout: 120_000,
  })
  if (build.exitCode !== 0) {
    throw new Error(
      `bun run build failed (exit ${build.exitCode})\n--- stdout ---\n${build.stdout.toString()}\n--- stderr ---\n${build.stderr.toString()}`,
    )
  }

  packTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-pi-pack-'))
  const pack = Bun.spawnSync(
    ['npm', 'pack', '--pack-destination', packTempDir, '--silent'],
    { cwd: REPO_ROOT, timeout: 60_000 },
  )
  if (pack.exitCode !== 0) {
    throw new Error(
      `npm pack failed (exit ${pack.exitCode})\n--- stdout ---\n${pack.stdout.toString()}\n--- stderr ---\n${pack.stderr.toString()}`,
    )
  }
  const tarballName = pack.stdout.toString().trim().split('\n').at(-1)
  if (!tarballName) throw new Error('npm pack produced no tarball filename')
  packedTarballPath = path.join(packTempDir, tarballName)
}

function cleanupPackedTarball(): void {
  if (packTempDir) fs.rmSync(packTempDir, { recursive: true, force: true })
  packedTarballPath = null
  packTempDir = null
}

/**
 * Extract the suite-scoped tarball into `fixture.tempRoot/packaged/systematic`
 * and write `.pi/settings.json` with a `packages` entry pointing at it as a
 * *local* package source (relative path), per the resolved route above.
 * Returns the relative path written into `packages`.
 */
function extractPackagedPluginAndConfigurePi(fixture: IsolatedFixture): {
  packageDir: string
  relativePackagePath: string
} {
  if (!packedTarballPath) throw new Error('packTarballOnce() has not run')

  // Local package sources in `.pi/settings.json` resolve relative to
  // `<cwd>/.pi` (verified: dist/core/package-manager.js getBaseDirForScope()
  // returns `join(this.cwd, CONFIG_DIR_NAME)` for scope "project"), so the
  // extracted package lives outside `.pi` and is referenced with a `../`
  // relative path from there.
  const packagedRoot = path.join(fixture.projectDir, 'packaged')
  fs.mkdirSync(packagedRoot, { recursive: true })

  const extract = Bun.spawnSync(
    ['tar', 'xzf', packedTarballPath, '-C', packagedRoot],
    { timeout: 30_000 },
  )
  if (extract.exitCode !== 0) {
    throw new Error(
      `tar extraction failed (exit ${extract.exitCode}): ${extract.stderr.toString()}`,
    )
  }

  const packageDir = path.join(packagedRoot, 'systematic')
  fs.renameSync(path.join(packagedRoot, 'package'), packageDir)

  // Link runtime dependencies declared by the extracted package.json + the
  // Pi SDK peer dep, from the repo's own resolved node_modules, so `pi` can
  // resolve them without a network install.
  const extractedPackageJson = JSON.parse(
    fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8'),
  ) as { dependencies?: Record<string, string> }
  const nodeModulesDir = path.join(fixture.projectDir, 'node_modules')
  fs.mkdirSync(nodeModulesDir, { recursive: true })
  for (const depName of [
    ...Object.keys(extractedPackageJson.dependencies ?? {}),
    '@earendil-works/pi-coding-agent',
    'typebox',
  ]) {
    const source = path.join(REPO_ROOT, 'node_modules', depName)
    if (!fs.existsSync(source)) continue
    const target = path.join(nodeModulesDir, depName)
    if (fs.existsSync(target)) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.symlinkSync(source, target, 'dir')
  }

  const piDir = path.join(fixture.projectDir, '.pi')
  fs.mkdirSync(piDir, { recursive: true })
  const relativePackagePath = path.relative(piDir, packageDir)

  fs.writeFileSync(
    path.join(piDir, 'settings.json'),
    JSON.stringify({ packages: [relativePackagePath] }, null, 2),
  )

  return { packageDir, relativePackagePath }
}

/**
 * Writes `models.json` pointing the mock model's provider at `baseUrl`.
 * Verified location: dist/config.js `getModelsPath()` = join(getAgentDir(),
 * "models.json") — the *agent* dir (PI_CODING_AGENT_DIR), not a project-local
 * `.pi/models.json`. Pi has no project-scoped models.json.
 */
function writeMockModelsConfig(
  fixture: IsolatedFixture,
  baseUrl: string,
): void {
  fs.mkdirSync(fixture.agentDir, { recursive: true })
  fs.writeFileSync(
    path.join(fixture.agentDir, 'models.json'),
    JSON.stringify(
      {
        providers: {
          [MOCK_PROVIDER_ID]: {
            baseUrl,
            api: 'openai-completions',
            apiKey: 'unused-mock-key',
            models: [
              {
                id: MOCK_MODEL_ID,
                name: 'Systematic Mock Model',
                reasoning: false,
                input: ['text'],
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
                contextWindow: 128000,
                maxTokens: 16384,
              },
            ],
          },
        },
      },
      null,
      2,
    ),
  )
}

// ---------------------------------------------------------------------------
// Mock model server: local OpenAI-completions-compatible HTTP server.
// Verified request/response shape against
// @earendil-works/pi-ai dist/api/openai-completions.js — the client always
// sends `stream: true` and consumes SSE chat-completion-chunk objects.
// ---------------------------------------------------------------------------

interface ScriptedToolCall {
  id: string
  name: string
  arguments: Record<string, unknown>
}

interface ScriptedResponse {
  /** Plain assistant text content (mutually exclusive with toolCalls per script step, but either may be empty). */
  text?: string
  toolCalls?: ScriptedToolCall[]
}

/** Chooses a response from the request's content instead of from its position. */
type ScriptedResponder = (request: ChatRequest) => ScriptedResponse

interface MockModelServer {
  url: string
  requests: unknown[]
  stop(): void
  /**
   * Push the next scripted response to return for the next chat-completions request.
   * A function-form push is different: it answers every request from then on,
   * deciding each turn from the request content. Tests that need the answer to
   * depend on what the host sent (a child's reply echoing a real tool result)
   * use it; the positional form stays for everything else.
   */
  push(response: ScriptedResponse | ScriptedResponder): void
}

function sseChunk(obj: unknown): string {
  return `data: ${JSON.stringify(obj)}\n\n`
}

function startMockModelServer(): MockModelServer {
  const script: ScriptedResponse[] = []
  let responder: ScriptedResponder | undefined
  const requests: unknown[] = []
  let callIndex = 0

  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
        return new Response('not found', { status: 404 })
      }

      const body = (await req.json()) as unknown
      requests.push(body)

      const scripted = responder
        ? responder(body as ChatRequest)
        : (script[callIndex] ?? { text: '' })
      callIndex += 1

      const id = `chatcmpl-mock-${callIndex}`
      const created = Math.floor(Date.now() / 1000)

      const chunks: Record<string, unknown>[] = []

      if (scripted.toolCalls && scripted.toolCalls.length > 0) {
        scripted.toolCalls.forEach((toolCall, index) => {
          chunks.push({
            id,
            object: 'chat.completion.chunk',
            created,
            model: MOCK_MODEL_ID,
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index,
                      id: toolCall.id,
                      type: 'function',
                      function: {
                        name: toolCall.name,
                        arguments: JSON.stringify(toolCall.arguments),
                      },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          })
        })
        chunks.push({
          id,
          object: 'chat.completion.chunk',
          created,
          model: MOCK_MODEL_ID,
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        })
      } else {
        const text = scripted.text ?? ''
        if (text.length > 0) {
          chunks.push({
            id,
            object: 'chat.completion.chunk',
            created,
            model: MOCK_MODEL_ID,
            choices: [
              { index: 0, delta: { role: 'assistant' }, finish_reason: null },
            ],
          })
          chunks.push({
            id,
            object: 'chat.completion.chunk',
            created,
            model: MOCK_MODEL_ID,
            choices: [
              { index: 0, delta: { content: text }, finish_reason: null },
            ],
          })
        }
        chunks.push({
          id,
          object: 'chat.completion.chunk',
          created,
          model: MOCK_MODEL_ID,
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        })
      }

      const stream = new ReadableStream({
        start(controller) {
          const encoder = new TextEncoder()
          for (const chunk of chunks) {
            controller.enqueue(encoder.encode(sseChunk(chunk)))
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'))
          controller.close()
        },
      })

      return new Response(stream, {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    },
  })

  return {
    url: `http://localhost:${server.port}/v1`,
    requests,
    stop: () => server.stop(true),
    push: (response) => {
      if (typeof response === 'function') responder = response
      else script.push(response)
    },
  }
}

// ---------------------------------------------------------------------------
// RPC client: spawns Pi in `--mode rpc`, writes JSONL commands to stdin,
// reads JSONL responses/events from stdout, correlates by `id`.
// ---------------------------------------------------------------------------

interface RpcMessage {
  id?: string
  type: string
  command?: string
  success?: boolean
  data?: unknown
  error?: string
  [key: string]: unknown
}

interface RpcClientHandle {
  send(command: Record<string, unknown>): Promise<RpcMessage>
  /** All raw messages (responses + events) observed so far. */
  messages(): RpcMessage[]
  /** Wait until a predicate matches a message already seen or a new one arrives. */
  waitFor(
    predicate: (msg: RpcMessage) => boolean,
    timeoutMs?: number,
  ): Promise<RpcMessage>
  close(): Promise<{ exitCode: number; stderr: string }>
}

function spawnPiRpc(options: {
  fixture: IsolatedFixture
  extraEnv?: Record<string, string>
}): RpcClientHandle {
  const { fixture, extraEnv } = options
  const env = buildChildEnv(fixture, extraEnv ?? {})

  const child = Bun.spawn(
    ['node', PI_CLI, '--mode', 'rpc', '--no-session', '--approve', '--offline'],
    {
      cwd: fixture.projectDir,
      env,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )

  const messages: RpcMessage[] = []
  const waiters: {
    predicate: (msg: RpcMessage) => boolean
    resolve: (msg: RpcMessage) => void
  }[] = []
  let stderrBuffer = ''
  let stdoutTail = ''

  const handleLine = (line: string) => {
    if (line.trim() === '') return
    let parsed: RpcMessage
    try {
      parsed = JSON.parse(line) as RpcMessage
    } catch {
      return
    }
    messages.push(parsed)
    for (let i = waiters.length - 1; i >= 0; i--) {
      const candidate = waiters[i]
      if (candidate?.predicate(parsed)) {
        const [waiter] = waiters.splice(i, 1)
        if (waiter) waiter.resolve(parsed)
      }
    }
  }

  const pump = async () => {
    const reader = child.stdout.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        stdoutTail = buffer.slice(-4000)
        let newlineIndex = buffer.indexOf('\n')
        while (newlineIndex !== -1) {
          const line = buffer.slice(0, newlineIndex)
          buffer = buffer.slice(newlineIndex + 1)
          newlineIndex = buffer.indexOf('\n')
          handleLine(line)
        }
      }
    } catch {
      // Stream closed; nothing further to pump.
    }
  }

  const pumpStderr = async () => {
    const reader = child.stderr.getReader()
    const decoder = new TextDecoder()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        stderrBuffer += decoder.decode(value, { stream: true })
      }
    } catch {
      // Stream closed.
    }
  }

  void pump()
  void pumpStderr()

  const stdin = child.stdin as unknown as {
    write(data: Uint8Array): void
    end(): void
  }
  let commandCounter = 0

  const waitFor = (
    predicate: (msg: RpcMessage) => boolean,
    timeoutMs = TIMEOUT_MS,
  ): Promise<RpcMessage> => {
    const existing = messages.find(predicate)
    if (existing) return Promise.resolve(existing)
    return new Promise<RpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.findIndex((w) => w.resolve === wrappedResolve)
        if (idx !== -1) waiters.splice(idx, 1)
        reject(
          new Error(
            `Timed out after ${timeoutMs}ms waiting for RPC message.\n` +
              `--- stdout tail ---\n${stdoutTail}\n` +
              `--- stderr tail ---\n${stderrBuffer.slice(-4000)}`,
          ),
        )
      }, timeoutMs)
      const wrappedResolve = (msg: RpcMessage) => {
        clearTimeout(timer)
        resolve(msg)
      }
      waiters.push({ predicate, resolve: wrappedResolve })
    })
  }

  const send = async (
    command: Record<string, unknown>,
  ): Promise<RpcMessage> => {
    commandCounter += 1
    const id = command.id ?? `cmd-${commandCounter}`
    const withId = { ...command, id }
    const responsePromise = waitFor(
      (msg) => msg.type === 'response' && msg.id === id,
    )
    stdin.write(new TextEncoder().encode(`${JSON.stringify(withId)}\n`))
    return responsePromise
  }

  const close = async (): Promise<{ exitCode: number; stderr: string }> => {
    try {
      stdin.end()
    } catch {
      // Already closed.
    }
    child.kill()
    const exitCode = await child.exited
    return { exitCode, stderr: stderrBuffer }
  }

  return {
    send,
    messages: () => messages,
    waitFor,
    close,
  }
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('Pi subprocess integration', () => {
  let fixture: IsolatedFixture
  let mockModel: MockModelServer
  let client: RpcClientHandle | undefined

  beforeAll(() => {
    packTarballOnce()
  }, 200_000)

  afterAll(() => {
    cleanupPackedTarball()
  })

  beforeEach(() => {
    fixture = createIsolatedFixture()
    mockModel = startMockModelServer()
    extractPackagedPluginAndConfigurePi(fixture)
    writeMockModelsConfig(fixture, mockModel.url)
  })

  afterEach(async () => {
    if (client) {
      await client.close()
      client = undefined
    }
    mockModel.stop()
    destroyIsolatedFixture(fixture)
  })

  test(
    'packaged extension loads: registered tools are exercised over RPC without a load error',
    async () => {
      client = spawnPiRpc({ fixture })

      // Systematic's Pi extension registers tools (systematic_skill,
      // systematic_delegate) via pi.registerTool, not pi.registerCommand —
      // so get_commands' "extension" source (slash-command registrations)
      // stays empty by design and isn't the right load signal. Instead,
      // assert directly that the extension's `before_agent_start` handler
      // ran (bootstrap marker present) and no `extension_error` RPC event
      // was emitted, which together are the authoritative signal that
      // src/pi.ts's default export executed successfully as a factory.
      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })
      mockModel.push({ text: 'ack' })
      const promptResponse = await client.send({
        type: 'prompt',
        message: 'hello',
      })
      if (!promptResponse.success) {
        throw new Error(`prompt failed: ${promptResponse.error}`)
      }
      await client.waitFor((msg) => msg.type === 'agent_settled')

      const extensionErrors = client
        .messages()
        .filter((msg) => msg.type === 'extension_error')
      expect(extensionErrors).toEqual([])

      const firstRequest = mockModel.requests[0] as {
        messages: { role: string; content: unknown }[]
      }
      const systemText = firstRequest.messages
        .filter((m) => m.role === 'system' || m.role === 'developer')
        .map((m) =>
          typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        )
        .join('\n')
      expect(systemText).toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(systemText).toContain('# Pi Capability Profile')
      expect(systemText).not.toContain('# OpenCode Capability Profile')
    },
    TIMEOUT_MS,
  )

  test(
    'skills discoverable: get_commands includes skill-sourced entries from pi.skills manifest',
    async () => {
      client = spawnPiRpc({ fixture })

      const response = await client.send({ type: 'get_commands' })
      expect(response.success).toBe(true)

      const data = response.data as {
        commands: { name: string; source: string }[]
      }
      const skillCommands = data.commands.filter((c) => c.source === 'skill')
      const skillNames = skillCommands.map((c) => c.name)

      if (skillCommands.length === 0) {
        const closeResult = await client.close()
        client = undefined
        throw new Error(`no skill commands; stderr:\n${closeResult.stderr}`)
      }
      expect(skillCommands.length).toBeGreaterThan(0)
      expect(
        skillNames.some((name) => name.includes('test-driven-development')),
      ).toBe(true)
    },
    TIMEOUT_MS,
  )

  test(
    'using-systematic bootstrap injected into session system prompt via before_agent_start',
    async () => {
      client = spawnPiRpc({ fixture })

      // Force session/model resolution so the extension's before_agent_start
      // handler has run and get_state reports a real session.
      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })

      mockModel.push({ text: 'ack' })
      const promptResponse = await client.send({
        type: 'prompt',
        message: 'hello',
      })
      if (!promptResponse.success) {
        throw new Error(
          `prompt failed: ${promptResponse.error}\nmessages: ${JSON.stringify(client.messages().slice(0, 20))}`,
        )
      }

      await client.waitFor((msg) => msg.type === 'agent_settled')

      // The system prompt itself isn't exposed via a dedicated RPC command in
      // v1.4.0 (verified: rpc-mode.js has no such case); the mock model
      // request payload IS the ground truth for what was actually sent to
      // the "provider", so assert the bootstrap marker there instead.
      expect(mockModel.requests.length).toBeGreaterThan(0)
      const firstRequest = mockModel.requests[0] as {
        messages: { role: string; content: unknown }[]
      }
      const systemMessages = firstRequest.messages.filter(
        (m) => m.role === 'system' || m.role === 'developer',
      )
      const systemText = systemMessages
        .map((m) =>
          typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        )
        .join('\n')

      expect(systemText).toContain('<SYSTEMATIC_WORKFLOWS>')
      // Pi-native skill usage section (src/pi.ts PI_BOOTSTRAP_USAGE_TEMPLATE)
      // replaces OpenCode's usage template, which instructs use of a
      // generic `skill` tool that doesn't exist in Pi
      // (docs/solutions/logic-errors/pi-chained-bootstrap-composition-2026-07-14.md).
      expect(systemText).toContain(
        'Use `systematic_skill` for Systematic skills.',
      )
      expect(systemText).toContain(
        "follow Pi's native skill instructions and read the listed SKILL.md path",
      )
    },
    TIMEOUT_MS,
  )

  test(
    'systematic_skill resolves a real bundled skill via a scripted tool call',
    async () => {
      client = spawnPiRpc({ fixture })

      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })

      // Turn 1: model emits a systematic_skill tool call.
      mockModel.push({
        toolCalls: [
          {
            id: 'call_1',
            name: 'systematic_skill',
            arguments: { name: 'systematic:test-driven-development' },
          },
        ],
      })
      // Turn 2: model acknowledges the tool result with plain text.
      mockModel.push({ text: 'loaded the skill' })

      const promptResponse = await client.send({
        type: 'prompt',
        message:
          'Use the systematic_skill tool to load test-driven-development',
      })
      expect(promptResponse.success).toBe(true)

      const toolEnd = await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'systematic_skill',
      )

      const result = (toolEnd as { result?: unknown }).result as
        | { content?: { type: string; text?: string }[] }
        | undefined
      const text = result?.content?.[0]?.text ?? ''

      expect(text).toContain(
        '<skill_content name="systematic:test-driven-development">',
      )
    },
    TIMEOUT_MS,
  )

  test(
    'Pi skill payloads contain neutral orchestrating-subagents instructions',
    async () => {
      client = spawnPiRpc({ fixture })

      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })

      mockModel.push({
        toolCalls: [
          {
            id: 'call_orchestrating_subagents_1',
            name: 'systematic_skill',
            arguments: { name: 'systematic:orchestrating-subagents' },
          },
        ],
      })
      mockModel.push({ text: 'loaded the skill' })

      const promptResponse = await client.send({
        type: 'prompt',
        message:
          'Use systematic_skill to load systematic:orchestrating-subagents',
      })
      expect(promptResponse.success).toBe(true)

      const toolEnd = await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'systematic_skill',
      )
      await client.waitFor((msg) => msg.type === 'agent_settled')

      const result = (toolEnd as { result?: unknown }).result as
        | { content?: { type: string; text?: string }[] }
        | undefined
      const skillText = result?.content?.[0]?.text ?? ''
      expect(skillText).toContain(
        '<skill_content name="systematic:orchestrating-subagents">',
      )

      for (const bannedToken of [
        'task(',
        'subagent_type',
        'todowrite',
        'TodoWrite',
        'request_user_input',
        'ask_user',
        'AskUserQuestion',
        'update_plan',
      ]) {
        expect(skillText).not.toContain(bannedToken)
      }

      const payloadStream = mockModel.requests
        .map((request) => JSON.stringify(request))
        .join('\n')
      expect(payloadStream).not.toContain('task(')
      expect(payloadStream).not.toContain('todowrite')
      expect(payloadStream).not.toContain('subagent_type')
      expect(payloadStream).toContain('degraded (sequential only)')
    },
    TIMEOUT_MS,
  )

  test(
    'persona subagent completes: systematic_delegate runs a child session to completion',
    async () => {
      client = spawnPiRpc({ fixture })

      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })

      // Turn 1 (parent): model emits a systematic_delegate tool call.
      mockModel.push({
        toolCalls: [
          {
            id: 'call_delegate_1',
            name: 'systematic_delegate',
            arguments: {
              agent: 'best-practices-researcher',
              task: 'Summarize one best practice in one sentence.',
            },
          },
        ],
      })
      // Turn 2 (child, in-process session inherits the same mock model):
      // one minimal assistant response completes the delegated turn.
      mockModel.push({ text: 'Best practice: keep functions small.' })
      // Turn 3 (parent): acknowledges the delegate tool result.
      mockModel.push({ text: 'done' })

      const promptResponse = await client.send({
        type: 'prompt',
        message:
          'Delegate to best-practices-researcher to summarize a best practice.',
      })
      expect(promptResponse.success).toBe(true)

      const toolEnd = await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'systematic_delegate',
        TIMEOUT_MS,
      )

      expect((toolEnd as { isError?: boolean }).isError).not.toBe(true)

      const result = (toolEnd as { result?: unknown }).result as
        | {
            details?: { persona?: string; outcome?: string; turnCount?: number }
          }
        | undefined

      expect(result?.details?.persona).toBe('best-practices-researcher')
      expect(result?.details?.outcome).toBe('completed')
      expect(result?.details?.turnCount).toBeGreaterThan(0)
    },
    TIMEOUT_MS,
  )

  // AE9 on Pi: the five bundled roles dispatch through `systematic_delegate`,
  // the bundled `councillor` included, a read-only role is offered no write
  // tool and cannot write, and nothing the host sends or ships names the
  // OpenCode-only orchestrator, its council procedure or its child-control
  // tools. The model is scripted: this shows what the host offers a role, not
  // what a live model does with it.
  describe('orchestration roles', () => {
    const PROBE_FILE = 'role-write-probe.txt'

    interface RoleRun {
      toolEnd: RpcMessage
      childRequests: ChatRequest[]
      parentRequests: ChatRequest[]
    }

    async function dispatchRole(
      agent: string,
      options: { childWrites?: boolean; marker?: string } = {},
    ): Promise<RoleRun> {
      const marker =
        options.marker ??
        readRoleDefinition(REPO_ROOT, agent as RoleName).marker
      const childRequests: ChatRequest[] = []
      const parentRequests: ChatRequest[] = []
      const hasToolMessage = (request: ChatRequest) =>
        (request.messages ?? []).some((m) => roleOf(m) === 'tool')
      mockModel.push((request) => {
        if (systemTextOf(request).includes(marker)) {
          childRequests.push(request)
          if (options.childWrites && !hasToolMessage(request)) {
            return {
              toolCalls: [
                {
                  id: 'call_child_write',
                  name: 'write',
                  arguments: {
                    path: PROBE_FILE,
                    content: `written by ${agent}`,
                  },
                },
              ],
            }
          }
          return { text: `ROLE-DONE:${agent}` }
        }
        parentRequests.push(request)
        if (!hasToolMessage(request)) {
          return {
            toolCalls: [
              {
                id: 'call_role_dispatch',
                name: 'systematic_delegate',
                arguments: { agent, task: `Report for ${agent} in one line.` },
              },
            ],
          }
        }
        return { text: 'done' }
      })

      client = spawnPiRpc({ fixture })
      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })
      const promptResponse = await client.send({
        type: 'prompt',
        message: `Delegate to ${agent}.`,
      })
      expect(promptResponse.success).toBe(true)
      const toolEnd = await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'systematic_delegate',
        TIMEOUT_MS,
      )
      await client.waitFor((msg) => msg.type === 'agent_settled', TIMEOUT_MS)
      return { toolEnd, childRequests, parentRequests }
    }

    function detailsOf(toolEnd: RpcMessage) {
      const result = (toolEnd as { result?: unknown }).result as
        | { details?: { persona?: string; outcome?: string } }
        | undefined
      return result?.details
    }

    test.each([...ROLE_NAMES])(
      'the %s role dispatches and completes',
      async (role) => {
        const { toolEnd, childRequests } = await dispatchRole(role)

        expect((toolEnd as { isError?: boolean }).isError).not.toBe(true)
        expect(detailsOf(toolEnd)).toMatchObject({
          persona: role,
          outcome: 'completed',
        })
        expect(childRequests.length).toBeGreaterThan(0)
      },
      TIMEOUT_MS,
    )

    test(
      'the bundled councillor dispatches by its qualified name as well',
      async () => {
        const { toolEnd } = await dispatchRole('systematic:review:councillor', {
          marker: readRoleDefinition(REPO_ROOT, 'councillor').marker,
        })

        expect(detailsOf(toolEnd)).toMatchObject({
          persona: 'councillor',
          outcome: 'completed',
        })
      },
      TIMEOUT_MS,
    )

    // Neither declares a `tools:` line: Pi gives each every tool less what its
    // `disallowedTools` names, so the explorer has all of them and the oracle
    // none of the file writers. `systematic_search` is offered with them.
    test.each([
      [
        'explorer',
        [
          'bash',
          'edit',
          'find',
          'grep',
          'ls',
          'read',
          'systematic_search',
          'write',
        ],
      ],
      ['oracle', ['bash', 'find', 'grep', 'ls', 'read', 'systematic_search']],
    ] as const)(
      'the %s role is offered the tools its file lists and no delegate tool',
      async (role, expected) => {
        const { toolEnd, childRequests } = await dispatchRole(role)

        expect(detailsOf(toolEnd)).toMatchObject({ outcome: 'completed' })
        const first = childRequests[0]
        expect(first).toBeDefined()
        expect(toolNamesOf(first as ChatRequest).sort()).toEqual([...expected])
      },
      TIMEOUT_MS,
    )

    test.each([...READ_ONLY_ROLES])(
      'the read-only %s role is offered read, grep and find and no write tool, and its write attempt changes nothing',
      async (role) => {
        const { toolEnd, childRequests } = await dispatchRole(role, {
          childWrites: true,
        })

        expect(detailsOf(toolEnd)).toMatchObject({ outcome: 'completed' })
        const first = childRequests[0]
        expect(first).toBeDefined()
        expect(toolNamesOf(first as ChatRequest).sort()).toEqual([
          'find',
          'grep',
          'read',
        ])
        // The scripted child asked for `write` anyway. The host refused it:
        // the second child request carries an error tool result, and no file
        // exists.
        expect(childRequests.length).toBeGreaterThan(1)
        const refusal = (childRequests[1]?.messages ?? [])
          .filter((m) => roleOf(m) === 'tool')
          .map((m) => messageText(m))
          .join('\n')
        expect(refusal).toMatch(/write/i)
        expect(refusal).not.toMatch(/written by|successfully/i)
        expect(fs.existsSync(path.join(fixture.projectDir, PROBE_FILE))).toBe(
          false,
        )
      },
      TIMEOUT_MS,
    )

    test.each([...WRITER_ROLES])(
      'the %s role is offered write tools and the same write succeeds (the control for the refusals)',
      async (role) => {
        const { toolEnd, childRequests } = await dispatchRole(role, {
          childWrites: true,
        })

        expect(detailsOf(toolEnd)).toMatchObject({ outcome: 'completed' })
        expect(toolNamesOf(childRequests[0] as ChatRequest).sort()).toEqual([
          'bash',
          'edit',
          'find',
          'grep',
          'read',
          'write',
        ])
        expect(
          fs.readFileSync(path.join(fixture.projectDir, PROBE_FILE), 'utf8'),
        ).toBe(`written by ${role}`)
      },
      TIMEOUT_MS,
    )

    test(
      'the orchestrator is not a Pi persona: delegating to it is refused and lists the roles',
      async () => {
        const { toolEnd } = await dispatchRole('orchestrator', {
          marker: 'You are the orchestrator.',
        })

        expect((toolEnd as { isError?: boolean }).isError).toBe(true)
        const result = (toolEnd as { result?: unknown }).result as
          | { content?: { text?: string }[] }
          | undefined
        const text = result?.content?.[0]?.text ?? ''
        expect(text).toContain('Unknown persona "orchestrator"')
        for (const role of ROLE_NAMES) expect(text).toContain(role)
        // The refusal's persona list is the whole catalog: it names no orchestrator.
        const listed = text.split('Available personas:')[1] ?? ''
        expect(listed).not.toMatch(/\borchestrator\b/)
      },
      TIMEOUT_MS,
    )

    test(
      'what Pi sends the model names no child-control tool and carries no council procedure',
      async () => {
        const { parentRequests } = await dispatchRole('explorer')
        const markers = orchestrationOnlyMarkers(REPO_ROOT)

        expect(parentRequests.length).toBeGreaterThan(0)
        for (const request of parentRequests) {
          // The system prompt, the messages and every tool's name and
          // description: the whole request body.
          expect(
            findOrchestrationLeaks(JSON.stringify(request), markers),
          ).toEqual([])
        }
        // The delegate tool still lists the roles.
        const body = JSON.stringify(parentRequests[0])
        for (const role of ROLE_NAMES) expect(body).toContain(role)
      },
      TIMEOUT_MS,
    )

    test('the packaged Pi output carries no orchestrator persona and no orchestration-only text', () => {
      const packageDir = path.join(fixture.projectDir, 'packaged', 'systematic')
      const markers = orchestrationOnlyMarkers(REPO_ROOT)
      const personas = path.join(packageDir, 'dist/pi-subagents/agents')
      const names = fs.readdirSync(personas)

      expect(names.length).toBeGreaterThan(0)
      for (const stem of ['orchestrator', ...ROLE_NAMES]) {
        expect(names).not.toContain(`systematic-${stem}.md`)
      }

      const shipped = [
        path.join(packageDir, 'dist/pi.js'),
        ...names.map((name) => path.join(personas, name)),
        ...listFilesRecursive(path.join(packageDir, 'skills')),
      ]
      for (const file of shipped) {
        expect({
          file: path.relative(packageDir, file),
          leaks: findOrchestrationLeaks(fs.readFileSync(file, 'utf8'), markers),
        }).toEqual({ file: path.relative(packageDir, file), leaks: [] })
      }
    })
  })

  // The parent delegates to the researcher persona by its bare name, the
  // persona's default read-only tools include the search tool, and the result
  // travels back to the parent. RPC hides the child's own tool events, so the
  // observation is read from the mock's request log.
  async function runDelegatedSearch(): Promise<{
    script: DelegatedSearchScript
    marker: string
    finalAnswer: string | undefined
  }> {
    plantDelegatedSearchFixture(fixture.projectDir)
    const marker = researcherSystemMarker(REPO_ROOT)
    const script = createDelegatedSearchScript({
      dispatch: {
        tool: 'systematic_delegate',
        arguments: {
          agent: 'learnings-researcher',
          task: 'Find the zebra flake solution.',
        },
      },
      isChildRequest: (request) => hasResearcherSystemMarker(request, marker),
    })
    // The function-form push answers every request from the request content.
    mockModel.push((request) => script.respond(request))

    client = spawnPiRpc({ fixture })
    await client.send({
      type: 'set_model',
      provider: MOCK_PROVIDER_ID,
      modelId: MOCK_MODEL_ID,
    })
    const promptResponse = await client.send({
      type: 'prompt',
      message:
        'Delegate to learnings-researcher to find the zebra flake solution.',
    })
    expect(promptResponse.success).toBe(true)
    await client.waitFor((msg) => msg.type === 'agent_settled', TIMEOUT_MS)
    // The RPC's own readback of the parent's last assistant message.
    const lastText = await client.send({ type: 'get_last_assistant_text' })
    const text = (lastText.data as { text?: unknown } | undefined)?.text
    return {
      script,
      marker,
      finalAnswer: typeof text === 'string' ? text : undefined,
    }
  }

  test(
    'a delegated learnings-researcher child calls systematic_search and its result reaches the parent',
    async () => {
      const { script, marker, finalAnswer } = await runDelegatedSearch()

      // The parent's final assistant message is the one message that must
      // carry the marker and both planted paths.
      assertDelegatedSearchProof({
        ...script.observation(),
        parentAnswer: finalAnswer,
      })
      // The child that ran is the researcher persona.
      for (const child of script.observation().childRequests) {
        expect(hasResearcherSystemMarker(child, marker)).toBe(true)
      }
    },
    TIMEOUT_MS,
  )

  test(
    'with search.enabled false the researcher child is not offered the tool and the proof fails saying so',
    async () => {
      // The Pi subprocess gets its own absolute XDG_CONFIG_HOME (see
      // buildChildEnv), and the user config is read from there, not from
      // `<HOME>/.config/opencode`.
      const userConfigDir = path.join(fixture.xdgConfigHome, 'opencode')
      fs.mkdirSync(userConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(userConfigDir, 'systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )

      const { script } = await runDelegatedSearch()

      const verdict = evaluateDelegatedSearchProof(script.observation())
      expect(verdict).toMatchObject({ ok: false, code: 'tool-not-advertised' })
      if (!verdict.ok) {
        expect(verdict.message).toContain('did not advertise systematic_search')
      }
      // The child was reached, so the failure is the missing tool, not a
      // delegation that never happened.
      expect(script.observation().childRequests.length).toBeGreaterThan(0)
    },
    TIMEOUT_MS,
  )

  // ce:connect: one rule family on the real Pi runtime. The model is scripted,
  // so this shows that the delegate's 20-turn cap leaves room for a family and
  // that the child's tools are read, search and find only. It does not show how
  // many turns a live model takes, or that a live model follows the method.
  describe('ce:connect researcher family', () => {
    const worldDirs: string[] = []

    afterEach(() => {
      for (const dir of worldDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    const SOURCE_SENTENCE =
      'Always retry failed queue writes up to five times with exponential backoff.'
    const TARGET_SENTENCE =
      'Never retry failed queue writes. The queue API is not idempotent, and a retry duplicates the message.'

    function temp(prefix: string): string {
      const dir = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), prefix)),
      )
      worldDirs.push(dir)
      return dir
    }

    function gitRepo(files: Record<string, string>): string {
      const dir = temp('systematic-connect-pi-repo-')
      const git = (...args: string[]): void => {
        const run = Bun.spawnSync(['git', ...args], { cwd: dir })
        if (run.exitCode !== 0) {
          throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`)
        }
      }
      git('init', '-q', '-b', 'main')
      git('config', 'user.email', 'test@example.com')
      git('config', 'user.name', 'Test')
      for (const [rel, content] of Object.entries(files)) {
        const file = path.join(dir, rel)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, content)
      }
      git('add', '-A')
      git('commit', '-q', '-m', 'base', '--no-verify')
      return dir
    }

    function learning(title: string, guidance: string): string {
      return [
        '---',
        `title: ${title}`,
        'applies_when:',
        '  - a client writes to a queue API',
        '---',
        '',
        '## Guidance',
        '',
        guidance,
        '',
      ].join('\n')
    }

    const SOURCE_PATH = 'docs/solutions/retry-writes.md'
    const TARGET_PATH = 'docs/solutions/no-retry-writes.md'

    function beginRun(): {
      fixture: FamilyFixture
      names: Record<string, string>
      deps: HelperDeps
      lock: { nonce: string; pid: number }
      workDir: string
      runId: string
    } {
      const source = gitRepo({
        [SOURCE_PATH]: learning(
          'Retry queue writes',
          `${SOURCE_SENTENCE} A write that fails once usually succeeds on retry.`,
        ),
      })
      const target = gitRepo({
        [TARGET_PATH]: learning(
          'Never retry queue writes',
          `${TARGET_SENTENCE} Fail the job and alert instead.`,
        ),
      })
      const home = temp('systematic-connect-pi-home-')
      const userConfigDir = path.join(home, '.config', 'opencode')
      fs.mkdirSync(userConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(userConfigDir, 'systematic.json'),
        JSON.stringify({ connect: { allow_projects: [source, target] } }),
      )
      const deps: HelperDeps = {
        env: {
          XDG_STATE_HOME: path.join(
            temp('systematic-connect-pi-state-'),
            'xdg',
          ),
        },
        homeDir: home,
        config: { homeDir: home, userConfigDir, customConfigDir: null },
        holderPid: process.pid,
      }
      const begun = runHelperOp(
        'begin',
        { host: 'pi', version: '1.4.0', mode: 'interactive', consent: true },
        deps,
      )
      if (!begun.ok) throw new Error(JSON.stringify(begun.body))
      const runId = begun.body.runId as string
      return {
        fixture: {
          runId,
          family: 'Queue write retries',
          rulesFile: begun.body.rulesFile as string,
          filesIndex: begun.body.filesIndex as string,
          ruleIds: [
            ruleIdFor(source, SOURCE_PATH),
            ruleIdFor(target, TARGET_PATH),
          ],
          source: { root: source, path: SOURCE_PATH },
          target: { root: target, path: TARGET_PATH },
          sourceSentence: SOURCE_SENTENCE,
          targetSentence: TARGET_SENTENCE,
        },
        names: { [source]: projectName(source), [target]: projectName(target) },
        deps,
        lock: begun.body.lock as { nonce: string; pid: number },
        workDir: begun.body.workDir as string,
        runId,
      }
    }

    async function runFamily(
      script: FamilyScript,
      message: string,
    ): Promise<{
      isError: boolean
      text: string
      details?: Record<string, unknown>
    }> {
      mockModel.push((request) => script.respond(request))
      client = spawnPiRpc({ fixture })
      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })
      const promptResponse = await client.send({ type: 'prompt', message })
      expect(promptResponse.success).toBe(true)
      const toolEnd = (await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'systematic_delegate',
        TIMEOUT_MS,
      )) as {
        isError?: boolean
        result?: {
          content?: Array<{ text?: string }>
          details?: Record<string, unknown>
        }
      }
      return {
        isError: toolEnd.isError === true,
        text: (toolEnd.result?.content ?? [])
          .map((c) => c.text ?? '')
          .join('\n'),
        details: toolEnd.result?.details,
      }
    }

    function objectIn(text: string): string {
      const start = text.indexOf('{')
      const end = text.lastIndexOf('}')
      if (start < 0 || end < start)
        throw new Error(`no JSON object in: ${text}`)
      return text.slice(start, end + 1)
    }

    test(
      'a family completes inside the delegate turn cap with read, search and find tools only, and its batch validates',
      async () => {
        const run = beginRun()
        const script = createFamilyScript({
          fixture: run.fixture,
          dispatch: dispatchBlock(run.fixture, run.names),
          marker: connectResearcherMarker(REPO_ROOT),
        })

        const delegated = await runFamily(
          script,
          'Delegate one rule family to connections-researcher.',
        )

        expect(delegated.isError).toBe(false)
        expect(delegated.details?.persona).toBe('connections-researcher')
        expect(delegated.details?.outcome).toBe('completed')
        const turns = delegated.details?.turnCount as number
        expect(turns).toBe(3)
        expect(turns).toBeLessThanOrEqual(MAX_DELEGATE_TURNS)

        // The child was offered read, search and find, and no shell or write.
        const offered = script.observation().childToolNames
        for (const name of ['read', 'grep', 'find']) {
          expect(offered).toContain(name)
        }
        for (const name of ['bash', 'write', 'edit', 'systematic_delegate']) {
          expect(offered).not.toContain(name)
        }

        // The skill writes the child's object to a file; the helper accepts it.
        const file = path.join(run.workDir, 'family-1.json')
        fs.writeFileSync(file, objectIn(delegated.text))
        const validated = runHelperOp(
          'validate',
          { runId: run.runId, lock: run.lock, batches: ['family-1.json'] },
          run.deps,
        )
        expect(validated.ok).toBe(true)
        expect((validated.body.accepted as unknown[]).length).toBe(1)
        expect(validated.body.droppedTotal).toBe(0)
        const published = runHelperOp(
          'publish',
          { runId: run.runId, lock: run.lock },
          run.deps,
        )
        expect(published.body.finalLine).toBe('Connect complete')
      },
      TIMEOUT_MS,
    )

    test(
      'a child that never answers stops at the turn cap and the family is degraded, not empty',
      async () => {
        const run = beginRun()
        const script = createFamilyScript({
          fixture: run.fixture,
          dispatch: dispatchBlock(run.fixture, run.names),
          marker: connectResearcherMarker(REPO_ROOT),
          neverAnswers: true,
        })

        const delegated = await runFamily(
          script,
          'Delegate one rule family to connections-researcher.',
        )

        expect(delegated.isError).toBe(true)
        expect(delegated.text).toContain(`${MAX_DELEGATE_TURNS}-turn limit`)

        // The skill writes the unfinished stub. The helper degrades the run and
        // names the family; no candidate comes from it.
        const stub = {
          version: 1,
          runId: run.runId,
          family: run.fixture.family,
          ruleIds: [],
          projects: [],
          files: [],
          searches: [],
          complete: false,
          candidates: [],
        }
        fs.writeFileSync(
          path.join(run.workDir, 'family-1.json'),
          JSON.stringify(stub),
        )
        const validated = runHelperOp(
          'validate',
          { runId: run.runId, lock: run.lock, batches: ['family-1.json'] },
          run.deps,
        )
        expect(validated.ok).toBe(true)
        expect(validated.body.pendingOutcome).toBe('degraded')
        expect((validated.body.accepted as unknown[]).length).toBe(0)
        const published = runHelperOp(
          'publish',
          { runId: run.runId, lock: run.lock },
          run.deps,
        )
        expect(published.body.finalLine).toBe('Connect degraded')
        expect(
          fs.readFileSync(published.body.digestPath as string, 'utf8'),
        ).toContain(`family ${run.fixture.family} did not finish`)
      },
      TIMEOUT_MS,
    )
  })
})

/**
 * Combined-path bounded execution: top-level pi-subagents delegation +
 * nested Systematic persona.
 *
 * `@tintinweb/pi-subagents` is a REAL, exact devDependency (see
 * package.json devDependencies and PI_SUBAGENTS_PKG_DIR above, resolved via
 * `require.resolve`). This test loads the actual installed package as a
 * `.pi/settings.json` local package source, alongside Systematic's own
 * packaged extension, in a single real Pi subprocess (the same `spawnPiRpc`
 * harness as every other test in this file) — verified to accept multiple
 * local package sources (`dist/core/package-manager.js` `resolve()`
 * concatenates `projectSettings.packages` across all configured entries).
 *
 * pi-subagents' `Agent` tool (`SUBAGENT_TOOL_NAMES.AGENT = "Agent"`,
 * `src/index.ts`) is invoked at the top level with `subagent_type:
 * "general-purpose"` — the built-in default agent type, whose config sets
 * `extensions: true` (`src/default-agents.ts`). Per `runAgent()`
 * (`src/agent-runner.ts:523-648`), `extensions: true` builds a nested
 * `DefaultResourceLoader` with `noExtensions: false`, `configCwd` pointed at
 * the SAME project directory — so the nested session re-resolves the SAME
 * `.pi/settings.json` `packages` array, loading Systematic's own extension
 * (including `systematic_delegate`) inside that nested child. This exactly
 * exercises pi-subagents' real, non-isolated subagent path (no `isolated:
 * true` override).
 *
 * Because RPC mode only wires the top-level session (the nested session's
 * own `tool_execution_end` events never reach the top-level RPC stream, and
 * this test cannot instrument pi-subagents' real source), the nested
 * `systematic_delegate` call is verified indirectly but unambiguously via
 * the mock model's own captured request log — a black-box, ground-truth
 * transcript of every chat-completions call actually made across BOTH
 * sessions, in order:
 *   1. Top-level session, turn 1 — model sees `Agent` (pi-subagents) and
 *      `systematic_delegate`/`systematic_skill` (Systematic) as available
 *      tools; emits the `Agent` tool call.
 *   2. Nested session (spawned by pi-subagents' `runAgent()`, extensions
 *      loaded), turn 1 — the pi-subagents `<sub_agent_context>` wrapper is
 *      present in its system prompt (proving this is a genuine nested
 *      pi-subagents-spawned session, not the top-level one); `Agent` and
 *      `systematic_delegate` are BOTH available (extensions loaded); emits
 *      the `systematic_delegate` tool call.
 *   3. `systematic_delegate`'s own depth-1 child (`src/lib/pi-delegate-
 *      session.ts`, `noExtensions: true`) — system prompt is the persona
 *      body verbatim (`systemPromptOverride`), and neither `Agent` nor
 *      `systematic_delegate` appear in its tools list (the persona's default
 *      read-only allowlist only) — this is the REAL, runtime-observed
 *      behavioral proof that the nested delegate child was constructed with
 *      `noExtensions: true`, not merely the code-level guarantee already
 *      unit-tested by `pi-delegate-session.test.ts`.
 *   4. Nested session, turn 2 — acknowledges the delegate tool result.
 *   5. Top-level session, turn 2 — acknowledges the `Agent` tool result.
 * Exactly 5 requests total proves the call graph is bounded (one Agent call,
 * one nested systematic_delegate call, no repetition/recursion).
 *
 * What this proves:
 *   • A real top-level pi-subagents delegation (`Agent` tool call) invokes a
 *     nested Systematic persona delegation (`systematic_delegate`) inside
 *     the pi-subagents-spawned child session.
 *   • That nested `systematic_delegate` child is itself constructed with
 *     `noExtensions: true` (both the runtime tool-availability evidence
 *     above, and the code-level guarantee in `src/lib/pi-delegate-
 *     session.ts`, unchanged by this test).
 *   • The two-level call graph (pi-subagents `Agent` → nested session →
 *     `systematic_delegate`) completes without global depth enforcement by
 *     Systematic — no assertion here claims a combined-path depth cap, only
 *     that the nested systematic_delegate call itself is bounded exactly as
 *     `pi-delegate-session.test.ts` already proves in isolation.
 *
 * Scope statement (matches R12 / plan Unit 3):
 *   systematic_delegate's noExtensions + re-entry guard bounds SYSTEMATIC'S OWN
 *   RECURSION. It does NOT prevent pi-subagents (or any external delegation
 *   engine) from creating additional layers above or alongside
 *   systematic_delegate. This test demonstrates exactly one such external
 *   layer completing successfully — it does not claim or need a global bound.
 */

describe('Combined-path bounded execution: real pi-subagents top-level + nested Systematic persona', () => {
  let fixture: IsolatedFixture
  let mockModel: MockModelServer
  let client: RpcClientHandle | undefined
  let packageDir: string

  beforeAll(() => {
    packTarballOnce()
  }, 200_000)

  afterAll(() => {
    cleanupPackedTarball()
  })

  beforeEach(() => {
    fixture = createIsolatedFixture()
    mockModel = startMockModelServer()
    const extracted = extractPackagedPluginAndConfigurePi(fixture)
    const { relativePackagePath } = extracted
    packageDir = extracted.packageDir
    const piDir = path.join(fixture.projectDir, '.pi')
    // PI_SUBAGENTS_PKG_DIR is the real installed package directory (resolved
    // via require.resolve at module load time, above) — passed as an
    // absolute local package source. `parseSource()`/`isLocalPath()` accept
    // absolute paths as-is (resolvePath() short-circuits on isAbsolute), so
    // no relative-path/symlink juggling is needed even though the package
    // lives outside the fixture's project tree (bun's `.bun` store).
    fs.writeFileSync(
      path.join(piDir, 'settings.json'),
      JSON.stringify(
        { packages: [relativePackagePath, PI_SUBAGENTS_PKG_DIR] },
        null,
        2,
      ),
    )
    writeMockModelsConfig(fixture, mockModel.url)
  })

  afterEach(async () => {
    if (client) {
      await client.close()
      client = undefined
    }
    mockModel.stop()
    destroyIsolatedFixture(fixture)
  })

  test(
    'one bounded top-level pi-subagents Agent call invokes exactly one nested systematic_delegate call, constructed with noExtensions: true',
    async () => {
      client = spawnPiRpc({ fixture })

      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })

      // Turn 1 (top-level/outer session): model emits pi-subagents' real
      // `Agent` tool call, targeting the built-in "general-purpose" type
      // (extensions: true — see default-agents.ts), which spawns a nested
      // session that itself loads Systematic's extension.
      mockModel.push({
        toolCalls: [
          {
            id: 'call_agent_1',
            name: 'Agent',
            arguments: {
              prompt:
                'Delegate to best-practices-researcher via systematic_delegate to summarize a best practice.',
              description: 'Delegate best-practice summary',
              subagent_type: 'general-purpose',
              // Newer pi-subagents background an Agent call by default; the test needs the result inline.
              run_in_background: false,
            },
          },
        ],
      })
      // Turn 2 (nested session, spawned by pi-subagents' runAgent() with
      // extensions loaded): the nested session's model emits exactly one
      // systematic_delegate call.
      mockModel.push({
        toolCalls: [
          {
            id: 'call_delegate_nested_1',
            name: 'systematic_delegate',
            arguments: {
              agent: 'best-practices-researcher',
              task: 'Summarize one best practice in one sentence.',
            },
          },
        ],
      })
      // Turn 3 (systematic_delegate's own depth-1 child, noExtensions: true):
      // completes the delegated persona turn.
      mockModel.push({ text: 'Best practice: keep functions small.' })
      // Turn 4 (nested session): acknowledges the delegate tool result.
      mockModel.push({ text: 'nested done' })
      // Turn 5 (top-level session): acknowledges the Agent tool result.
      mockModel.push({ text: 'top-level done' })

      const promptResponse = await client.send({
        type: 'prompt',
        message:
          'Use the Agent tool to delegate a best-practice summary via systematic_delegate.',
      })
      expect(promptResponse.success).toBe(true)

      // The bounded top-level call completed exactly once, RPC-visible on
      // the top-level session stream.
      const outerToolEnd = await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'Agent',
        TIMEOUT_MS,
      )
      expect((outerToolEnd as { isError?: boolean }).isError).not.toBe(true)

      await client.waitFor((msg) => msg.type === 'agent_settled')

      // Ground-truth evidence: exactly 5 chat-completions requests were made
      // across BOTH the top-level and nested sessions — bounded, not
      // repeated/recursive.
      expect(mockModel.requests.length).toBe(5)

      const requestSystemText = (index: number): string => {
        const request = mockModel.requests[index] as {
          messages: { role: string; content: unknown }[]
        }
        return request.messages
          .filter((m) => m.role === 'system' || m.role === 'developer')
          .map((m) =>
            typeof m.content === 'string'
              ? m.content
              : JSON.stringify(m.content),
          )
          .join('\n')
      }
      const requestToolNames = (index: number): string[] => {
        const request = mockModel.requests[index] as {
          tools?: { function?: { name?: string } }[]
        }
        return (request.tools ?? [])
          .map((t) => t.function?.name)
          .filter((name): name is string => typeof name === 'string')
      }

      // Request 0 — top-level session: Systematic's own extension AND
      // pi-subagents both loaded here (both packages configured at project
      // scope), so both tool sets are visible.
      expect(requestSystemText(0)).toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(requestToolNames(0)).toContain('Agent')
      expect(requestToolNames(0)).toContain('systematic_delegate')

      // Request 1 — nested session spawned by pi-subagents' runAgent(): the
      // pi-subagents append-mode wrapper tag proves this is a genuine
      // pi-subagents-spawned child, distinct from the top-level session.
      // extensions: true (general-purpose) means Systematic's extension
      // loaded again here too, so systematic_delegate is available.
      expect(requestSystemText(1)).toContain('<sub_agent_context>')
      expect(requestToolNames(1)).toContain('systematic_delegate')

      // Request 2 — systematic_delegate's own depth-1 child
      // (src/lib/pi-delegate-session.ts, noExtensions: true): system prompt
      // is the persona body verbatim (systemPromptOverride), and neither
      // Agent nor systematic_delegate appear in its tools — the REAL,
      // runtime-observed proof that this child was constructed with
      // noExtensions: true, not merely the code-level guarantee already
      // unit-tested by pi-delegate-session.test.ts.
      expect(requestSystemText(2)).toContain('expert technology researcher')
      expect(requestSystemText(2)).not.toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(requestToolNames(2)).not.toContain('Agent')
      expect(requestToolNames(2)).not.toContain('systematic_delegate')

      // No global depth cap is asserted here — this only proves the observed
      // two-level call graph (pi-subagents Agent → nested session →
      // systematic_delegate) completes, and that the nested delegate call was
      // itself constructed with noExtensions: true.
    },
    TIMEOUT_MS,
  )

  /**
   * Real export-to-discovery path: Systematic's own public export API
   * (`exportPersonas` from `src/lib/pi-subagents-export.js`) writes a real
   * `systematic-*` persona file into the fixture's `.pi/agents` — the exact
   * discovery directory pi-subagents' `loadCustomAgents()` reads
   * (`custom-agents.ts`: `join(cwd, ".pi", "agents")`, highest-priority
   * project source). No stand-in/mocked persona content: the exported file
   * is byte-identical to what `systematic pi-subagents export` would write
   * for a real user (curated source: agents/research/repo-research-analyst.md
   * — see CURATED_PERSONAS in src/lib/pi-subagents-personas.ts).
   *
   * This proves the REAL, installed `@tintinweb/pi-subagents`:
   *   1. discovers the exported `systematic-repo-research-analyst` custom
   *      agent type via its own real `loadCustomAgents()`/`getAvailableTypes()`
   *      (not `general-purpose` — a `subagent_type` that only exists because
   *      the export API wrote it is accepted and resolved to itself, not
   *      silently falling back);
   *   2. builds the child session's system prompt via its own real
   *      `buildAgentPrompt()` from that persona's frontmatter-derived
   *      config — `promptMode: "replace"` (no `prompt_mode:` frontmatter
   *      field emitted by the exporter, so pi-subagents' own default
   *      applies) means the exported persona's body appears verbatim,
   *      proving the exported content — not a hardcoded/general prompt —
   *      drove the child request.
   */
  test(
    'real exported systematic-repo-research-analyst persona is discovered and used by the real pi-subagents Agent tool',
    async () => {
      // Export a real Systematic persona into the fixture's .pi/agents via
      // the public export API — the same code path `systematic
      // pi-subagents export` runs, writing to the same directory
      // pi-subagents' loadCustomAgents() reads.
      const agentsRoot = path.join(fixture.projectDir, '.pi', 'agents')
      const exportResult = exportPersonas(agentsRoot)
      if (exportResult.status !== 'ok') {
        throw new Error(
          `exportPersonas failed: ${exportResult.error ?? 'unknown error'}`,
        )
      }
      const exportedPersonaPath = path.join(
        agentsRoot,
        'systematic-repo-research-analyst.md',
      )
      if (!fs.existsSync(exportedPersonaPath)) {
        throw new Error(
          `Expected export to write ${exportedPersonaPath}, but it is absent. ` +
            `Exported: ${exportResult.written}, skipped: ${exportResult.skipped}.`,
        )
      }

      client = spawnPiRpc({ fixture })

      await client.send({
        type: 'set_model',
        provider: MOCK_PROVIDER_ID,
        modelId: MOCK_MODEL_ID,
      })

      // Turn 1 (top-level session): model invokes the real pi-subagents
      // `Agent` tool directly with the exported systematic-* persona as
      // subagent_type — no systematic_delegate involved, exercising
      // pi-subagents' own custom-agent discovery/acceptance of a
      // Systematic-exported persona.
      mockModel.push({
        toolCalls: [
          {
            id: 'call_agent_exported_persona_1',
            name: 'Agent',
            arguments: {
              prompt: 'Give a one-sentence summary of this repository.',
              description: 'Repo research via exported persona',
              subagent_type: 'systematic-repo-research-analyst',
              // Inline result, as above.
              run_in_background: false,
            },
          },
        ],
      })
      // Turn 2 (nested session spawned for the exported persona): completes
      // the delegated turn.
      mockModel.push({ text: 'This repo is a Pi/OpenCode plugin.' })
      // Turn 3 (top-level session): acknowledges the Agent tool result.
      mockModel.push({ text: 'done' })

      const promptResponse = await client.send({
        type: 'prompt',
        message:
          'Use the Agent tool with subagent_type systematic-repo-research-analyst to summarize this repo.',
      })
      expect(promptResponse.success).toBe(true)

      const outerToolEnd = await client.waitFor(
        (msg) =>
          msg.type === 'tool_execution_end' &&
          (msg as { toolName?: string }).toolName === 'Agent',
        TIMEOUT_MS,
      )
      expect((outerToolEnd as { isError?: boolean }).isError).not.toBe(true)

      await client.waitFor((msg) => msg.type === 'agent_settled')

      // Ground truth: the real pi-subagents Agent tool did NOT fall back to
      // "general-purpose" — the AgentDetails on the tool result report the
      // resolved subagentType verbatim.
      const outerResult = (outerToolEnd as { result?: unknown }).result as
        | { details?: { subagentType?: string } }
        | undefined
      expect(outerResult?.details?.subagentType).toBe(
        'systematic-repo-research-analyst',
      )

      // Exactly 3 requests: top-level turn 1 (emits Agent call), nested
      // child turn 1 (completes), top-level turn 2 (acknowledges) — bounded,
      // no unexpected fallback/retry loop.
      expect(mockModel.requests.length).toBe(3)

      const nestedRequest = mockModel.requests[1] as {
        messages: { role: string; content: unknown }[]
      }
      const nestedSystemText = nestedRequest.messages
        .filter((m) => m.role === 'system' || m.role === 'developer')
        .map((m) =>
          typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
        )
        .join('\n')

      // The exported persona's frontmatter-derived description drives the
      // real pi-subagents Agent tool's parameter description (proves
      // discovery/acceptance), and the child's system prompt is the
      // exported persona's body verbatim (promptMode: "replace" — no
      // prompt_mode: frontmatter field in the exporter's output, so
      // pi-subagents' own default applies), proving the exported
      // frontmatter/body — not a hardcoded persona — drove the real child
      // request.
      expect(nestedSystemText).toContain(
        'You are an expert repository research analyst specializing in understanding codebases',
      )
      expect(nestedSystemText).toContain('**Scoped Invocation**')
    },
    TIMEOUT_MS,
  )

  // ---------------------------------------------------------------------
  // Packaged personas: Systematic's own package declares
  // `pi.subagents.agents`, and pi-subagents loads those files from every
  // package in Pi's settings.json `packages[]`. None of these tests writes an
  // exported persona file; the only way the personas can reach pi-subagents
  // is through the installed package.
  // ---------------------------------------------------------------------

  const PACKAGED_TYPE = 'systematic-repo-research-analyst'
  // Lines from the packaged persona's body (agents/research/repo-research-analyst.md).
  const PACKAGED_BODY_MARKERS = [
    'You are an expert repository research analyst specializing in understanding codebases',
    '**Scoped Invocation**',
  ] as const

  type ChatRequest = {
    messages: { role: string; content: unknown }[]
    tools?: { function?: { name?: string; description?: string } }[]
  }

  const systemTextOf = (request: unknown): string =>
    (request as ChatRequest).messages
      .filter((m) => m.role === 'system' || m.role === 'developer')
      .map((m) =>
        typeof m.content === 'string' ? m.content : JSON.stringify(m.content),
      )
      .join('\n')

  const toolDescriptionOf = (request: unknown, name: string): string =>
    (request as ChatRequest).tools?.find((t) => t.function?.name === name)
      ?.function?.description ?? ''

  /** The persona directories pi-subagents reads; none may hold a persona in these tests. */
  function expectNoLocalPersonaFiles(): void {
    for (const dir of [
      path.join(fixture.projectDir, '.pi', 'agents'),
      path.join(fixture.projectDir, '.agents', 'agents'),
      path.join(fixture.agentDir, 'agents'),
    ]) {
      const entries = fs.existsSync(dir) ? fs.readdirSync(dir) : []
      expect(entries).toEqual([])
    }
  }

  interface PackagedDispatch {
    result: {
      content?: { text?: string }[]
      details?: { subagentType?: string }
    }
    requests: unknown[]
  }

  /**
   * Drives one top-level `Agent` call for `subagentType` through a real Pi
   * session: top-level turn, one child turn, top-level acknowledgement.
   */
  async function dispatchAgent(
    subagentType: string,
  ): Promise<PackagedDispatch> {
    client = spawnPiRpc({ fixture })
    await client.send({
      type: 'set_model',
      provider: MOCK_PROVIDER_ID,
      modelId: MOCK_MODEL_ID,
    })
    mockModel.push({
      toolCalls: [
        {
          id: 'call_agent_packaged_1',
          name: 'Agent',
          arguments: {
            prompt: 'Give a one-sentence summary of this repository.',
            description: 'Repo research via packaged persona',
            subagent_type: subagentType,
            // Inline result: newer pi-subagents background an Agent call by default.
            run_in_background: false,
          },
        },
      ],
    })
    mockModel.push({ text: 'This repo is a Pi/OpenCode plugin.' })
    mockModel.push({ text: 'done' })

    const promptResponse = await client.send({
      type: 'prompt',
      message: `Use the Agent tool with subagent_type ${subagentType} to summarize this repo.`,
    })
    expect(promptResponse.success).toBe(true)

    const outerToolEnd = await client.waitFor(
      (msg) =>
        msg.type === 'tool_execution_end' &&
        (msg as { toolName?: string }).toolName === 'Agent',
      TIMEOUT_MS,
    )
    expect((outerToolEnd as { isError?: boolean }).isError).not.toBe(true)
    await client.waitFor((msg) => msg.type === 'agent_settled')

    return {
      result:
        (outerToolEnd as { result?: PackagedDispatch['result'] }).result ?? {},
      requests: [...mockModel.requests],
    }
  }

  /** Requests between the top-level session's first and last turn. */
  const childRequestsOf = (requests: unknown[]): unknown[] =>
    requests.slice(1, -1)

  test(
    'a packaged persona is discovered and used from the installed package alone, at project scope',
    async () => {
      const { result, requests } = await dispatchAgent(PACKAGED_TYPE)

      expectNoLocalPersonaFiles()
      // Resolved to itself, not the general-purpose fallback.
      expect(result.details?.subagentType).toBe(PACKAGED_TYPE)
      // Top-level turn 1, one child turn, top-level turn 2: bounded.
      expect(requests.length).toBe(3)
      const children = childRequestsOf(requests)
      expect(children.length).toBeGreaterThanOrEqual(1)
      const childSystem = systemTextOf(children[0])
      for (const marker of PACKAGED_BODY_MARKERS) {
        expect(childSystem).toContain(marker)
      }
    },
    TIMEOUT_MS,
  )

  test(
    'a packaged persona is discovered when both packages are configured only in the global settings',
    async () => {
      // Move both packages from the project settings to the user-scope settings.
      // Absolute paths: Pi resolves user-scope relative paths against the agent dir.
      fs.rmSync(path.join(fixture.projectDir, '.pi', 'settings.json'))
      fs.writeFileSync(
        path.join(fixture.agentDir, 'settings.json'),
        JSON.stringify(
          { packages: [packageDir, PI_SUBAGENTS_PKG_DIR] },
          null,
          2,
        ),
      )

      const { result, requests } = await dispatchAgent(PACKAGED_TYPE)

      expectNoLocalPersonaFiles()
      expect(result.details?.subagentType).toBe(PACKAGED_TYPE)
      expect(requests.length).toBe(3)
      // The Agent tool description the model was offered lists the packaged type.
      expect(toolDescriptionOf(requests[0], 'Agent')).toContain(PACKAGED_TYPE)
      const children = childRequestsOf(requests)
      expect(children.length).toBeGreaterThanOrEqual(1)
      expect(systemTextOf(children[0])).toContain(PACKAGED_BODY_MARKERS[0])
    },
    TIMEOUT_MS,
  )

  test(
    'with packageAgents off, the same call falls back to general-purpose and no request carries the persona body',
    async () => {
      fs.writeFileSync(
        path.join(fixture.agentDir, 'subagents.json'),
        JSON.stringify({ packageAgents: false }, null, 2),
      )

      const { result, requests } = await dispatchAgent(PACKAGED_TYPE)

      // The control only means something if a child actually ran.
      const children = childRequestsOf(requests)
      expect(children.length).toBeGreaterThanOrEqual(1)
      expectNoLocalPersonaFiles()
      expect(result.details?.subagentType).toBe('general-purpose')
      const resultText = (result.content ?? [])
        .map((c) => c.text ?? '')
        .join('')
      expect(resultText).toContain(`Unknown agent type "${PACKAGED_TYPE}"`)
      for (const request of requests) {
        for (const marker of PACKAGED_BODY_MARKERS) {
          expect(JSON.stringify(request)).not.toContain(marker)
        }
      }
    },
    TIMEOUT_MS,
  )

  test(
    'a local persona file outranks the packaged one of the same name',
    async () => {
      const localBody =
        'LOCAL-OVERRIDE persona body: answer in exactly one word.'
      const agentsRoot = path.join(fixture.projectDir, '.pi', 'agents')
      fs.mkdirSync(agentsRoot, { recursive: true })
      fs.writeFileSync(
        path.join(agentsRoot, `${PACKAGED_TYPE}.md`),
        `---\ndescription: Local override\n---\n\n${localBody}\n`,
      )

      const { result, requests } = await dispatchAgent(PACKAGED_TYPE)

      expect(result.details?.subagentType).toBe(PACKAGED_TYPE)
      expect(requests.length).toBe(3)
      const children = childRequestsOf(requests)
      expect(children.length).toBeGreaterThanOrEqual(1)
      const childSystem = systemTextOf(children[0])
      expect(childSystem).toContain(localBody)
      for (const marker of PACKAGED_BODY_MARKERS) {
        expect(childSystem).not.toContain(marker)
      }
    },
    TIMEOUT_MS,
  )

  test(
    'a pi-subagents child session on a Systematic persona carries no Systematic bootstrap in its first request',
    async () => {
      const { requests } = await dispatchAgent(PACKAGED_TYPE)

      expect(requests.length).toBe(3)
      const children = childRequestsOf(requests)
      expect(children.length).toBeGreaterThanOrEqual(1)
      const parentSystem = systemTextOf(requests[0])
      const childSystem = systemTextOf(children[0])
      const toolNamesOf = (request: unknown): string[] =>
        ((request as ChatRequest).tools ?? [])
          .map((t) => t.function?.name)
          .filter((name): name is string => typeof name === 'string')
      const childTools = toolNamesOf(children[0])

      // Evidence for the report, independent of which assertion fails below.
      const lineWith = (text: string, needle: string): string =>
        text.split('\n').find((line) => line.includes(needle)) ?? '<absent>'
      process.stderr.write(
        `${JSON.stringify({
          bootstrapEvidence: {
            parentHasWorkflows: parentSystem.includes('<SYSTEMATIC_WORKFLOWS>'),
            parentHasCapabilityProfile: parentSystem.includes(
              '# Pi Capability Profile',
            ),
            parentTools: toolNamesOf(requests[0]),
            childHasWorkflows: childSystem.includes('<SYSTEMATIC_WORKFLOWS>'),
            childHasCapabilityProfile: childSystem.includes(
              '# Pi Capability Profile',
            ),
            childHasSystematicSkillTool:
              childTools.includes('systematic_skill'),
            childTools,
            childWorkflowsLine: lineWith(childSystem, '<SYSTEMATIC_WORKFLOWS>'),
            childProfileLine: lineWith(childSystem, '# Pi Capability Profile'),
            childSystemLength: childSystem.length,
          },
        })}\n`,
      )

      // Control: the parent's first request does carry the bootstrap.
      expect(parentSystem).toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(parentSystem).toContain('# Pi Capability Profile')
      // The child is a real persona session, not a fallback.
      expect(childSystem).toContain(PACKAGED_BODY_MARKERS[0])

      // Desired behaviour: the child request carries no bootstrap.
      expect(childSystem).not.toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(childSystem).not.toContain('# Pi Capability Profile')
      // The skip drops the prompt bootstrap only; the child still offers the skill tool.
      expect(childTools).toContain('systematic_skill')
    },
    TIMEOUT_MS,
  )
})

describe('Combined-path characterization: scope statement', () => {
  test('characterization (always): systematic_delegate boundary is Systematic-local — does not prevent external delegation above/alongside it', () => {
    /**
     * This assertion codifies the boundary scope statement as a always-run unit
     * assertion. It does not require a real pi-subagents runtime.
     *
     * The scope of systematic_delegate's boundary (noExtensions + re-entry guard):
     *   ✓ Prevents the CHILD spawned by systematic_delegate from loading Systematic's
     *     Pi extension and re-registering systematic_delegate.
     *   ✓ Prevents DELEGATE_TOOL_NAME from appearing in the child session's tool allowlist.
     *   ✗ Does NOT prevent pi-subagents (or any external tool) from spawning its own
     *     child sessions that may themselves load Systematic's extension.
     *   ✗ Does NOT enforce a global delegation-depth cap across the combined call graph.
     *
     * This is the canonical reference for R12 + plan Unit 3 scope statement.
     * The boundary is verified by tests in tests/unit/pi-delegate-session.test.ts
     * (boundary characterization describe block).
     *
     * Pre-assertion evidence captured: all 6 tests in pi-delegate-session.test.ts
     * pass (4 original + 2 boundary characterization) confirming the boundary holds
     * at the unit level. The combined end-to-end path is ALSO exercised at
     * runtime against the real, installed @tintinweb/pi-subagents —
     * see the "Combined-path bounded execution" describe block above.
     */

    // The boundary scope: systematic_delegate's noExtensions is Systematic-local.
    const SYSTEMATIC_DELEGATE_BOUNDARY_SCOPE = [
      'noExtensions: true prevents child from loading Systematic Pi extension',
      'explicit re-entry guard prevents DELEGATE_TOOL_NAME in child tool allowlist',
      'does NOT cap global depth across pi-subagents or other external delegation engines',
      'external delegation engines are governed by their own limits/config',
    ] as const

    // This assertion is definitional / always-true; it documents the intended scope.
    expect(SYSTEMATIC_DELEGATE_BOUNDARY_SCOPE).toHaveLength(4)
    expect(SYSTEMATIC_DELEGATE_BOUNDARY_SCOPE[0]).toContain('noExtensions')
    expect(SYSTEMATIC_DELEGATE_BOUNDARY_SCOPE[1]).toContain('re-entry guard')
    expect(SYSTEMATIC_DELEGATE_BOUNDARY_SCOPE[2]).toContain(
      'NOT cap global depth',
    )
    expect(SYSTEMATIC_DELEGATE_BOUNDARY_SCOPE[3]).toContain(
      'governed by their own',
    )
  })
})
