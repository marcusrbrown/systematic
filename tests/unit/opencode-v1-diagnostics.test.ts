import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PluginInput } from '@opencode-ai/plugin'
import type { Config } from '@opencode-ai/sdk'
import {
  readHarnessProfile,
  readWorktreePlacementRule,
} from '../../src/lib/bootstrap.js'
import { loadConfigWithSources } from '../../src/lib/config.js'
import { createConfigHandler } from '../../src/lib/config-handler.js'
import {
  type DiagnosticNotice,
  diagnosticNotice,
  resetDiagnosticClaims,
} from '../../src/lib/diagnostics.js'
import { formatFrontmatter } from '../../src/lib/frontmatter.js'
import { createOpenCodeV1Hooks } from '../../src/lib/opencode-v1.js'
import {
  createV1Diagnostics,
  isInteractiveScreen,
  resetV1ToastState,
  TOAST_TEXT_LIMIT,
  toastText,
  type V1DiagnosticClient,
} from '../../src/lib/opencode-v1-diagnostics.js'
import { REMOVED_BUNDLED_SKILL_NAMES } from '../../src/lib/removed-names.js'
import { createSlimPreflight } from '../../src/lib/slim-preflight.js'

const PACKAGE_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const POINTER = 'Full text: OpenCode log, service=systematic.'

interface FakeTimer {
  readonly at: number
  readonly run: () => void
  unrefed: boolean
  done: boolean
}

/** A clock that only moves when a test moves it. */
function fakeScheduler() {
  let now = 0
  const timers: FakeTimer[] = []
  const due = (end: number) =>
    timers
      .filter((timer) => !timer.done && timer.at <= end)
      .sort((a, b) => a.at - b.at)[0]
  return {
    timers,
    pending: () => timers.filter((timer) => !timer.done),
    now: () => now,
    setTimeout(run: () => void, ms: number) {
      const timer = { at: now + ms, run, unrefed: false, done: false }
      timers.push(timer)
      return {
        unref() {
          timer.unrefed = true
        },
      }
    },
    advance(ms: number) {
      const end = now + ms
      for (let timer = due(end); timer !== undefined; timer = due(end)) {
        now = timer.at
        timer.done = true
        timer.run()
      }
      now = end
    },
  }
}

interface LogBody {
  service: string
  level: string
  message: string
  extra?: Record<string, unknown>
}

interface ToastCall {
  body: {
    title: string
    message: string
    variant: string
    duration?: number
  }
  query: { directory: string }
}

function fakeClient() {
  const logs: LogBody[] = []
  const toasts: ToastCall[] = []
  const client: V1DiagnosticClient = {
    app: {
      log: async (entry) => {
        logs.push(entry.body)
      },
    },
    tui: {
      showToast: async (call) => {
        toasts.push(call)
      },
    },
  }
  return { client, logs, toasts }
}

const fixable = (subject: string, toast?: string) =>
  diagnosticNotice('fixable', 'removed-key', subject, undefined, toast)
const degraded = (subject: string) =>
  diagnosticNotice('degraded', 'harness-profile-unreadable', subject)
const quiet = (subject: string) =>
  diagnosticNotice('none', 'config-file-invalid', subject)

let root: string
let homeDir: string
let projectDir: string
let savedHomedir: typeof os.homedir
let savedConfigDir: string | undefined
let savedXdg: string | undefined
let warn: ReturnType<typeof spyOn<Console, 'warn'>>
let error: ReturnType<typeof spyOn<Console, 'error'>>

const printed = () => [
  ...(warn.mock.calls as unknown[][]),
  ...(error.mock.calls as unknown[][]),
]

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-v1-diagnostics-')),
  )
  homeDir = path.join(root, 'home')
  projectDir = path.join(root, 'project')
  fs.mkdirSync(path.join(homeDir, '.config/opencode'), { recursive: true })
  fs.mkdirSync(projectDir, { recursive: true })
  savedHomedir = os.homedir
  savedConfigDir = process.env.OPENCODE_CONFIG_DIR
  savedXdg = process.env.XDG_CONFIG_HOME
  delete process.env.OPENCODE_CONFIG_DIR
  delete process.env.XDG_CONFIG_HOME
  os.homedir = () => homeDir
  resetDiagnosticClaims()
  resetV1ToastState()
  warn = spyOn(console, 'warn').mockImplementation(() => {})
  error = spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  warn.mockRestore()
  error.mockRestore()
  resetV1ToastState()
  resetDiagnosticClaims()
  os.homedir = savedHomedir
  if (savedConfigDir !== undefined) {
    process.env.OPENCODE_CONFIG_DIR = savedConfigDir
  }
  if (savedXdg !== undefined) process.env.XDG_CONFIG_HOME = savedXdg
  fs.rmSync(root, { recursive: true, force: true })
})

function sink(
  options: {
    client?: V1DiagnosticClient
    scheduler?: ReturnType<typeof fakeScheduler>
    directory?: string
    interactive?: boolean
  } = {},
) {
  return createV1Diagnostics({
    client: options.client ?? fakeClient().client,
    directory: options.directory ?? projectDir,
    scheduler: options.scheduler ?? fakeScheduler(),
    interactive: () => options.interactive ?? true,
  })
}

function writeUserConfig(value: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(homeDir, '.config/opencode/systematic.json'),
    JSON.stringify(value),
  )
}

function writeProjectConfig(value: Record<string, unknown>): string {
  const file = path.join(projectDir, '.opencode/systematic.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, JSON.stringify(value))
  return file
}

function startPlugin(
  client: unknown,
  scheduler: ReturnType<typeof fakeScheduler>,
  interactive = true,
) {
  return createOpenCodeV1Hooks(
    { client, directory: projectDir } as unknown as PluginInput,
    {
      packageRoot: PACKAGE_ROOT,
      diagnostics: { scheduler, interactive: () => interactive },
    },
  )
}

async function runConfigHook(
  hooks: Awaited<ReturnType<typeof startPlugin>>,
): Promise<Config> {
  const config: Config = {}
  await hooks.config?.(config as never)
  return config
}

describe('isInteractiveScreen', () => {
  test('is the local TUI, whose server runs in a worker', () => {
    expect(isInteractiveScreen({ isMainThread: false, argv: [] })).toBe(true)
  })

  test('is --mini on the main thread', () => {
    expect(
      isInteractiveScreen({
        isMainThread: true,
        argv: ['bun', 'opencode', '--mini'],
      }),
    ).toBe(true)
  })

  test('is not a --mini that follows the -- separator', () => {
    expect(
      isInteractiveScreen({
        isMainThread: true,
        argv: ['opencode', 'run', '--', '--mini'],
      }),
    ).toBe(false)
  })

  test('is a --mini that comes before the -- separator', () => {
    for (const argv of [
      ['opencode', '--mini'],
      ['opencode', '--mini', '--', 'x'],
    ]) {
      expect(isInteractiveScreen({ isMainThread: true, argv })).toBe(true)
    }
  })

  test('is neither run nor serve', () => {
    for (const command of ['run', 'serve']) {
      expect(
        isInteractiveScreen({ isMainThread: true, argv: ['bun', command] }),
      ).toBe(false)
    }
  })

  test('reads this process when given nothing', () => {
    expect(isInteractiveScreen()).toBe(false)
  })
})

describe('v1 diagnostics in an interactive screen', () => {
  test('logs one fixable diagnostic at start and toasts it after five seconds', async () => {
    writeUserConfig({ workflow_guard: true })
    const scheduler = fakeScheduler()
    const host = fakeClient()

    await startPlugin(host.client, scheduler)

    expect(printed()).toEqual([])
    expect(host.logs).toEqual([
      {
        service: 'systematic',
        level: 'warn',
        message: expect.stringContaining(
          '[systematic] `workflow_guard` in config (',
        ) as unknown as string,
        // What makes the toast's `service=systematic` pointer findable.
        extra: { service: 'systematic' },
      },
    ])
    scheduler.advance(4_999)
    expect(host.toasts).toEqual([])
    scheduler.advance(1)
    expect(host.toasts).toHaveLength(1)
    const [toast] = host.toasts
    expect(toast?.query).toEqual({ directory: projectDir })
    expect(toast?.body.title).toBe('Systematic')
    expect(toast?.body.variant).toBe('warning')
    expect(toast?.body.duration).toBe(8_000)
    expect(toast?.body.message).toStartWith(
      '`workflow_guard` in config (~/.config/opencode/systematic.json) has been removed and is ignored.',
    )
    expect(toast?.body.message).toBe(
      `\`workflow_guard\` in config (~/.config/opencode/systematic.json) has been removed and is ignored. Delete it from that file to silence this warning. ${POINTER}`,
    )
    expect(host.logs[0]?.message).toEndWith(
      ' See https://fro.bot/systematic/reference/configuration#removed-settings for details.',
    )
  })

  test('sends one summary for three ignored settings and logs each', async () => {
    writeProjectConfig({ connect: {}, sketcher: {}, council_seats: [] })
    const scheduler = fakeScheduler()
    const host = fakeClient()

    await startPlugin(host.client, scheduler)
    scheduler.advance(5_000)

    expect(host.logs).toHaveLength(3)
    expect(host.toasts).toHaveLength(1)
    expect(host.toasts[0]?.body.message).toStartWith(
      '3 problems, most serious: `connect` ',
    )
    expect(host.toasts[0]?.body.message).toEndWith(` ${POINTER}`)
    expect(host.toasts[0]?.body.variant).toBe('warning')
    expect(host.toasts[0]?.body.duration).toBe(8_000)
  })

  test('leads a summary with a stopped feature raised after an ignored setting', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const diagnostics = sink({ client: host.client, scheduler })

    diagnostics.warn('[systematic] `a` is ignored.', fixable('a'))
    diagnostics.error('Failed to read b', degraded('b'))
    diagnostics.error('Failed to read c', degraded('c'))
    scheduler.advance(5_000)

    expect(host.toasts.map((toast) => toast.body)).toEqual([
      {
        title: 'Systematic',
        message: `3 problems, most serious: Failed to read b. ${POINTER}`,
        variant: 'error',
        duration: 8_000,
      },
    ])
  })

  test('toasts one stopped feature in the error style, logged at error level', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()

    sink({ client: host.client, scheduler }).error(
      'Failed to read b',
      degraded('b'),
    )
    scheduler.advance(5_000)

    expect(host.logs.map((entry) => entry.level)).toEqual(['error'])
    expect(host.toasts[0]?.body.variant).toBe('error')
  })

  test('only logs a diagnostic of class none', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()

    sink({ client: host.client, scheduler }).warn(
      '[systematic] nothing to fix',
      quiet('a'),
    )

    expect(host.logs).toEqual([
      {
        service: 'systematic',
        level: 'warn',
        message: '[systematic] nothing to fix',
        extra: { service: 'systematic' },
      },
    ])
    expect(printed()).toEqual([])
    expect(scheduler.timers).toEqual([])
    expect(host.toasts).toEqual([])
  })

  test('toasts once for a problem raised at start and by every config hook run', async () => {
    writeUserConfig({ workflow_guard: true })
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const hooks = await startPlugin(host.client, scheduler)

    for (let run = 0; run < 4; run += 1) await runConfigHook(hooks)
    scheduler.advance(60_000)

    expect(host.logs).toHaveLength(5)
    expect(new Set(host.logs.map((entry) => entry.message)).size).toBe(1)
    expect(host.toasts).toHaveLength(1)
    expect(host.toasts[0]?.body.message).toStartWith('`workflow_guard` ')
    expect(printed()).toEqual([])
  })

  test('toasts once after a second plugin load for the same directory', async () => {
    writeUserConfig({ workflow_guard: true })
    const scheduler = fakeScheduler()
    const host = fakeClient()

    await startPlugin(host.client, scheduler)
    await startPlugin(host.client, scheduler)
    scheduler.advance(60_000)

    expect(host.logs).toHaveLength(2)
    expect(host.toasts).toHaveLength(1)
    // One problem, not a summary of the same one twice.
    expect(host.toasts[0]?.body.message).toStartWith('`workflow_guard` ')
  })
})

describe('v1 diagnostics outside an interactive screen', () => {
  test('writes each line to the stream it used before, logs it and still toasts', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const diagnostics = sink({
      client: host.client,
      scheduler,
      interactive: false,
    })

    diagnostics.warn('[systematic] `a` is ignored.', fixable('a'))
    diagnostics.error('Failed to read b', degraded('b'))
    scheduler.advance(5_000)

    expect(warn.mock.calls as unknown[][]).toEqual([
      ['[systematic] `a` is ignored.'],
    ])
    expect(error.mock.calls as unknown[][]).toEqual([['Failed to read b']])
    expect(host.logs).toHaveLength(2)
    expect(host.toasts).toHaveLength(1)
  })

  test('keeps the plugin start line on standard error', async () => {
    writeUserConfig({ workflow_guard: true })

    await startPlugin(fakeClient().client, fakeScheduler(), false)

    expect(printed()).toHaveLength(1)
    expect(String(printed()[0]?.[0])).toStartWith(
      '[systematic] `workflow_guard` in config (',
    )
  })

  test('decides by the process mode when no test is injected', () => {
    createV1Diagnostics({
      client: fakeClient().client,
      directory: projectDir,
      scheduler: fakeScheduler(),
    }).warn('[systematic] line', quiet('a'))

    expect(printed()).toEqual([['[systematic] line']])
  })
})

describe('v1 toast pacing', () => {
  test('queues per project directory and sends each with its own directory', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const other = path.join(root, 'other')
    const first = sink({ client: host.client, scheduler })
    const second = sink({ client: host.client, scheduler, directory: other })

    first.warn('[systematic] `a` is ignored.', fixable('a'))
    second.warn('[systematic] `a` is ignored.', fixable('a'))
    scheduler.advance(13_000)

    expect(host.toasts.map((toast) => toast.query.directory)).toEqual([
      projectDir,
      other,
    ])
  })

  test('sends the toasts of two projects at least eight seconds apart', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const other = path.join(root, 'other')
    sink({ client: host.client, scheduler }).warn('a', fixable('a'))
    sink({ client: host.client, scheduler, directory: other }).warn(
      'b',
      fixable('b'),
    )

    scheduler.advance(5_000)
    expect(host.toasts.map((toast) => toast.body.message)).toEqual([
      `a. ${POINTER}`,
    ])
    scheduler.advance(7_999)
    expect(host.toasts).toHaveLength(1)
    scheduler.advance(1)
    expect(host.toasts.map((toast) => toast.body.message)).toEqual([
      `a. ${POINTER}`,
      `b. ${POINTER}`,
    ])
    expect(scheduler.pending()).toEqual([])
  })

  test('paces a second copy of the module by the same clock', async () => {
    const specifier = '../../src/lib/opencode-v1-diagnostics.ts?second-copy'
    const copy = (await import(specifier)) as {
      createV1Diagnostics: typeof createV1Diagnostics
    }
    expect(copy.createV1Diagnostics).not.toBe(createV1Diagnostics)
    const scheduler = fakeScheduler()
    const host = fakeClient()
    sink({ client: host.client, scheduler }).warn('a', fixable('a'))
    scheduler.advance(5_000)

    copy
      .createV1Diagnostics({
        client: host.client,
        directory: path.join(root, 'other'),
        scheduler,
        interactive: () => true,
      })
      .warn('b', fixable('b'))
    scheduler.advance(7_999)
    expect(host.toasts).toHaveLength(1)
    scheduler.advance(1)
    expect(host.toasts).toHaveLength(2)
  })

  test('gathers what arrives while another project holds the screen', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const other = sink({
      client: host.client,
      scheduler,
      directory: path.join(root, 'other'),
    })
    sink({ client: host.client, scheduler }).warn('a', fixable('a'))
    other.warn('b', fixable('b'))
    scheduler.advance(9_000)

    other.warn('c', fixable('c'))
    scheduler.advance(60_000)

    expect(host.toasts.map((toast) => toast.body.message)).toEqual([
      `a. ${POINTER}`,
      `2 problems, most serious: b. ${POINTER}`,
    ])
  })

  test('sends the next toast no sooner than eight seconds after the last', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const diagnostics = sink({ client: host.client, scheduler })
    diagnostics.warn('a', fixable('a'))
    scheduler.advance(5_000)

    scheduler.advance(2_000)
    diagnostics.warn('b', fixable('b'))
    scheduler.advance(5_999)
    expect(host.toasts).toHaveLength(1)
    scheduler.advance(1)
    expect(host.toasts).toHaveLength(2)
    expect(host.toasts.map((toast) => toast.body.duration)).toEqual([
      8_000, 8_000,
    ])
  })

  test('holds the same gap after a summary', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const diagnostics = sink({ client: host.client, scheduler })
    diagnostics.warn('a', fixable('a'))
    diagnostics.warn('b', fixable('b'))
    scheduler.advance(5_000)

    diagnostics.warn('c', fixable('c'))
    scheduler.advance(7_999)
    expect(host.toasts).toHaveLength(1)
    scheduler.advance(1)
    expect(host.toasts).toHaveLength(2)
  })

  test('gathers three problems raised over two seconds into one summary', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const diagnostics = sink({ client: host.client, scheduler })
    diagnostics.warn('a', fixable('a'))
    scheduler.advance(5_000)

    for (const subject of ['b', 'c', 'd']) {
      diagnostics.warn(subject, fixable(subject))
      scheduler.advance(1_000)
    }
    scheduler.advance(10_000)

    expect(host.toasts.map((toast) => toast.body.message)).toEqual([
      `a. ${POINTER}`,
      `3 problems, most serious: b. ${POINTER}`,
    ])
  })

  test('waits one second for company once the start delay has passed', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    sink({ scheduler })
    scheduler.advance(30_000)

    sink({
      client: host.client,
      scheduler,
      directory: path.join(root, 'late'),
    }).warn('a', fixable('a'))

    scheduler.advance(999)
    expect(host.toasts).toEqual([])
    scheduler.advance(1)
    expect(host.toasts).toHaveLength(1)
  })

  test('counts the start delay from the first plugin start in the process', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    sink({ scheduler })
    scheduler.advance(3_000)

    sink({ client: host.client, scheduler }).warn('a', fixable('a'))
    scheduler.advance(2_000)

    expect(host.toasts).toHaveLength(1)
  })

  test('sets no timer until something is queued, and leaves every timer unrefed', () => {
    const scheduler = fakeScheduler()
    const diagnostics = sink({ scheduler })
    expect(scheduler.timers).toEqual([])

    diagnostics.warn('a', fixable('a'))
    diagnostics.warn('b', fixable('b'))

    expect(scheduler.timers).toHaveLength(1)
    expect(scheduler.timers.every((timer) => timer.unrefed)).toBe(true)
    scheduler.advance(5_000)
    expect(scheduler.pending()).toEqual([])
  })
})

describe('v1 diagnostics when the host misbehaves', () => {
  const failures: Readonly<Record<string, () => unknown>> = {
    'throws at once': () => {
      throw new Error('host broke')
    },
    rejects: () => Promise.reject(new Error('host broke')),
    'never settles': () => new Promise(() => {}),
  }

  for (const [name, fail] of Object.entries(failures)) {
    test(`still logs and returns when showToast ${name}`, async () => {
      writeUserConfig({ workflow_guard: true })
      const scheduler = fakeScheduler()
      const host = fakeClient()
      const broken = { ...host.client, tui: { showToast: fail } }

      const hooks = await startPlugin(broken, scheduler)
      scheduler.advance(5_000)
      const config = await runConfigHook(hooks)

      expect(config.agent).toBeDefined()
      expect(host.logs).toHaveLength(2)
    })

    test(`still toasts and prints nothing when app.log ${name}`, async () => {
      writeUserConfig({ workflow_guard: true })
      const scheduler = fakeScheduler()
      const host = fakeClient()
      const broken = { ...host.client, app: { log: fail } }

      const hooks = await startPlugin(broken, scheduler)
      await runConfigHook(hooks)
      scheduler.advance(5_000)

      expect(host.toasts).toHaveLength(1)
      expect(printed()).toEqual([])
    })

    test(`loads the same config, project settings included, when every host call ${name}`, async () => {
      // A warning raised from the project file, which a failing sink would
      // turn into a load without that file.
      writeProjectConfig({
        workflow_guard: true,
        disabled_skills: ['git-worktree'],
      })
      const good = await runConfigHook(
        await startPlugin(fakeClient().client, fakeScheduler()),
      )
      const bad = await runConfigHook(
        await startPlugin(
          { app: { log: fail }, tui: { showToast: fail } },
          fakeScheduler(),
        ),
      )

      expect(bad).toEqual(good)
      expect(JSON.stringify(bad.permission)).toContain('"git-worktree":"deny"')
    })
  }

  test('loads project settings when the console throws outside an interactive screen', async () => {
    writeProjectConfig({
      workflow_guard: true,
      disabled_skills: ['git-worktree'],
    })
    warn.mockImplementation(() => {
      throw new Error('stderr closed')
    })
    const host = fakeClient()

    const config = await runConfigHook(
      await startPlugin(host.client, fakeScheduler(), false),
    )

    expect(JSON.stringify(config.permission)).toContain('"git-worktree":"deny"')
    expect(host.logs.length).toBeGreaterThan(0)
  })

  test('does nothing for a client with no tui or no app', () => {
    const scheduler = fakeScheduler()
    for (const client of [{}, { app: {} }, { tui: {} }]) {
      const diagnostics = sink({ client: client as never, scheduler })
      expect(() =>
        diagnostics.warn('a', fixable(JSON.stringify(client))),
      ).not.toThrow()
    }
    expect(() => scheduler.advance(10_000)).not.toThrow()
  })

  test('calls the host methods on their own objects', () => {
    const scheduler = fakeScheduler()
    const seen: string[] = []
    const host = {
      app: {
        name: 'app',
        log() {
          seen.push(this.name)
        },
      },
      tui: {
        name: 'tui',
        showToast() {
          seen.push(this.name)
        },
      },
    }

    sink({ client: host, scheduler }).warn('a', fixable('a'))
    scheduler.advance(5_000)

    expect(seen).toEqual(['app', 'tui'])
  })
})

describe('v1 toasts of a startup that throws', () => {
  /** A custom bootstrap file that is a directory: reading it throws. */
  function writeFailingSetup(): string {
    const notAFile = path.join(root, 'not-a-file')
    fs.mkdirSync(notAFile, { recursive: true })
    writeUserConfig({
      workflow_guard: true,
      bootstrap: { enabled: true, file: notAFile },
    })
    return notAFile
  }

  const failureOf = (run: () => unknown): Promise<NodeJS.ErrnoException> =>
    Promise.resolve()
      .then(run)
      .then(
        () => {
          throw new Error('expected a failure')
        },
        (error: NodeJS.ErrnoException) => error,
      )

  test('sends none, keeps the log entry and rethrows the same error', async () => {
    const notAFile = writeFailingSetup()
    const expected = await failureOf(() => fs.readFileSync(notAFile, 'utf8'))
    const scheduler = fakeScheduler()
    const host = fakeClient()

    const failure = await failureOf(() => startPlugin(host.client, scheduler))
    scheduler.advance(60_000)

    expect(failure.code).toBe('EISDIR')
    expect(failure.message).toBe(expected.message)
    expect(host.toasts).toEqual([])
    expect(host.logs.map((entry) => entry.message)).toEqual([
      expect.stringContaining('`workflow_guard`'),
    ])
  })

  test('leaves the problem for a later startup that succeeds', async () => {
    writeFailingSetup()
    const scheduler = fakeScheduler()
    const host = fakeClient()
    await failureOf(() => startPlugin(host.client, scheduler))

    writeUserConfig({ workflow_guard: true })
    await startPlugin(host.client, scheduler)
    scheduler.advance(60_000)

    expect(host.toasts).toHaveLength(1)
    expect(host.toasts[0]?.body.message).toStartWith('`workflow_guard` ')
  })

  test('reports a skipped project file again after a startup that throws, then once', async () => {
    // The project file is skipped, and the user's bootstrap file then throws.
    writeProjectConfig({ bootstrap: 'nope' })
    const notAFile = path.join(root, 'not-a-file')
    fs.mkdirSync(notAFile, { recursive: true })
    writeUserConfig({ bootstrap: { enabled: true, file: notAFile } })
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const skipped = (lines: readonly unknown[]) =>
      lines.filter((line) => String(line).includes('was skipped:'))
    const logged = () => skipped(host.logs.map((entry) => entry.message))
    const written = () => skipped(warn.mock.calls.map(([line]) => line))
    await failureOf(() => startPlugin(host.client, scheduler, false))
    scheduler.advance(60_000)
    expect([logged().length, written().length, host.toasts.length]).toEqual([
      1, 1, 0,
    ])

    // Only the bootstrap is fixed, in the same process.
    writeUserConfig({})
    const hooks = await startPlugin(host.client, scheduler, false)
    scheduler.advance(60_000)

    expect([logged().length, written().length]).toEqual([2, 2])
    expect(host.toasts.map((toast) => toast.body.message)).toEqual([
      expect.stringContaining('Project config was skipped.'),
    ])

    await runConfigHook(hooks)
    await runConfigHook(hooks)
    scheduler.advance(60_000)

    expect([logged().length, written().length, host.toasts.length]).toEqual([
      2, 2, 1,
    ])
  })

  test('does not take the toasts of an earlier startup with it', async () => {
    writeUserConfig({ workflow_guard: true })
    const scheduler = fakeScheduler()
    const host = fakeClient()
    await startPlugin(host.client, scheduler)

    writeFailingSetup()
    await failureOf(() => startPlugin(host.client, scheduler))
    scheduler.advance(60_000)

    expect(host.toasts).toHaveLength(1)
  })

  test('drops only what the discarding sink queued, and frees those claims', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()
    const kept = sink({ client: host.client, scheduler })
    const dropped = sink({ client: host.client, scheduler })
    kept.warn('a', fixable('a'))
    dropped.warn('b', fixable('b'))

    dropped.discard()
    scheduler.advance(5_000)
    kept.warn('b', fixable('b'))
    scheduler.advance(60_000)

    expect(host.toasts.map((toast) => toast.body.message)).toEqual([
      `a. ${POINTER}`,
      `b. ${POINTER}`,
    ])
  })
})

describe('toast text', () => {
  const roots = {
    homeDir: '/home/someone',
    directory: '/home/someone/src/project',
  }

  test('drops a sentence that refers to a URL, with its words', () => {
    for (const reference of [
      'See https://fro.bot/systematic/reference/configuration#removed-settings for details.',
      'See http://example.test/a.',
      'See https://example.test/a',
      'See\nhttps://example.test/v3.0.0/ for the `a.b` notes.',
    ]) {
      expect(toastText(`Delete \`a\`. ${reference}`, undefined, roots)).toBe(
        'Delete `a`.',
      )
    }
  })

  test('keeps what follows a dropped reference', () => {
    expect(
      toastText(
        'See https://example.test/a. Delete it. See https://example.test/b for more! Then restart.',
        undefined,
        roots,
      ),
    ).toBe('Delete it. Then restart.')
  })

  test('drops a reference from a short text too', () => {
    expect(
      toastText('line', 'Fix it. See https://example.test/a.', roots),
    ).toBe('Fix it.')
  })

  test('leaves any other URL, and a line with none, as they are', () => {
    for (const line of [
      'The source https://example.test/a was dropped.',
      'Set it (see https://example.test/a) and restart.',
      'See the log. Nothing else to read.',
    ]) {
      expect(toastText(line, undefined, roots)).toBe(line)
    }
  })

  test('drops the reference before the length cut', () => {
    const line = `${'x'.repeat(190)}. See https://example.test/${'a'.repeat(100)} for details.`

    expect(toastText(line, undefined, roots)).toBe(`${'x'.repeat(190)}.`)
  })

  test('drops the line prefix', () => {
    expect(toastText('[systematic] `a` is ignored.', undefined, roots)).toBe(
      '`a` is ignored.',
    )
    expect(toastText('systematic: `a` is ignored.', undefined, roots)).toBe(
      '`a` is ignored.',
    )
  })

  test('abbreviates the project directory before the home directory', () => {
    expect(
      toastText(
        'config (/home/someone/src/project/.opencode/systematic.json) and (/home/someone/.config/x), not /home/someone/src/project-other in /home/someone/src/project.',
        undefined,
        roots,
      ),
    ).toBe(
      'config (./.opencode/systematic.json) and (~/.config/x), not ~/src/project-other in ..',
    )
  })

  test('leaves a home directory that does not start a path', () => {
    const alex = { homeDir: '/home/alex', directory: '/home/alex/src/app' }
    for (const text of [
      '/mnt/snapshot/home/alex/config.json',
      '/mnt/snapshot/home/alex/src/app/config.json',
      '/home/alexander/x',
    ]) {
      expect(toastText(text, undefined, alex)).toBe(text)
    }
  })

  test('shortens a root that starts a path, after any delimiter', () => {
    const alex = { homeDir: '/home/alex', directory: '/home/alex/src/app' }
    for (const [text, expected] of [
      ['/home/alex/config.json', '~/config.json'],
      ['Read /home/alex/config.json', 'Read ~/config.json'],
      ['(/home/alex/config.json)', '(~/config.json)'],
      ['`/home/alex/config.json`', '`~/config.json`'],
      ['\'/home/alex/a\' "/home/alex/b"', '\'~/a\' "~/b"'],
      ['[/home/alex/a] {/home/alex/b} </home/alex/c>', '[~/a] {~/b} <~/c>'],
      ['file=/home/alex/a', 'file=~/a'],
      ['file:/home/alex/a', 'file:~/a'],
      ['/home/alex/a,/home/alex/b;/home/alex/c', '~/a,~/b;~/c'],
      ['(/home/alex/src/app/systematic.json)', '(./systematic.json)'],
    ] as const) {
      expect(toastText(text, undefined, alex)).toBe(expected)
    }
  })

  test('leaves the filesystem root alone', () => {
    expect(toastText('/a/b', undefined, { homeDir: '/', directory: '/' })).toBe(
      '/a/b',
    )
  })

  test('flattens lines and runs of space', () => {
    expect(toastText('one\n  two\t\tthree', undefined, roots)).toBe(
      'one two three',
    )
  })

  test('uses the short text in place of the line, treated the same way', () => {
    expect(
      toastText(
        '[systematic] a long line',
        'Fix /home/someone/src/project/x\nnow.',
        roots,
      ),
    ).toBe('Fix ./x now.')
  })

  test('cuts a long line and keeps the pointer whole', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()

    sink({ client: host.client, scheduler }).warn('x'.repeat(600), fixable('a'))
    scheduler.advance(5_000)

    expect(TOAST_TEXT_LIMIT).toBe(200)
    expect(host.toasts[0]?.body.message).toBe(`${'x'.repeat(199)}… ${POINTER}`)
  })

  test('shows a short text for the diagnostic that gives one', () => {
    const scheduler = fakeScheduler()
    const host = fakeClient()

    sink({ client: host.client, scheduler }).warn(
      '[systematic] a long line',
      fixable('a', 'Short.'),
    )
    scheduler.advance(5_000)

    expect(host.toasts[0]?.body.message).toBe(`Short. ${POINTER}`)
  })
})

// ── Every template, raised by its own emit site, under long paths ──────────

/**
 * The directories a template is raised in: long, as a real checkout's are. The
 * temporary prefix is kept short, so no whole path passes the 200 characters a
 * line shows of one.
 */
interface LongPaths {
  readonly home: string
  /** A repository under the home directory, with a `.git`. */
  readonly repo: string
  /**
   * A package directory inside it, so the repository's config file is not
   * under the project directory and abbreviates only to `~/...`.
   */
  readonly directory: string
  /** Where an installed plugin's skills are. */
  readonly skillsDir: string
  /** An install outside both, so its path is never abbreviated. */
  readonly farSkillsDir: string
}

interface Raised {
  readonly line: string
  readonly notice: DiagnosticNotice
}

interface TemplateCase {
  readonly kind: string
  /** Raise the template for real and return every diagnostic it produced. */
  readonly raise: (paths: LongPaths) => Raised[] | Promise<Raised[]>
  /** What its toast must still say: the name involved, then any remedy. */
  readonly keeps: readonly string[]
}

function longPaths(base: string): LongPaths {
  const home = path.join(base, 'Users/someone-with-a-long-name')
  const repo = path.join(home, 'src/github.com/example-org/example-repository')
  const directory = path.join(repo, 'packages/application')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  fs.mkdirSync(directory, { recursive: true })
  return {
    home,
    repo,
    directory,
    skillsDir: path.join(
      home,
      '.cache/opencode/packages/@fro.bot/systematic@latest/node_modules/@fro.bot/systematic/skills',
    ),
    farSkillsDir: path.join(
      base,
      'opt/tools/language-runtimes/node/24.11.0/installation/lib/node_modules/@fro.bot/systematic/skills',
    ),
  }
}

function writeFile(file: string, content: unknown): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(
    file,
    typeof content === 'string' ? content : JSON.stringify(content),
  )
  return file
}

function loadWith(
  paths: LongPaths,
  files: { user?: unknown; project?: unknown },
): Raised[] {
  if (files.user !== undefined) {
    writeFile(
      path.join(paths.home, '.config/opencode/systematic.json'),
      files.user,
    )
  }
  if (files.project !== undefined) {
    writeFile(
      path.join(paths.repo, '.opencode/systematic.jsonc'),
      files.project,
    )
  }
  const raised: Raised[] = []
  loadConfigWithSources(paths.directory, {
    homeDir: paths.home,
    userConfigDir: path.join(paths.home, '.config/opencode'),
    customConfigDir: null,
    warningSink: (line, notice) => {
      if (notice !== undefined) raised.push({ line, notice })
    },
  })
  return raised
}

const userSearch =
  (search: unknown) =>
  (paths: LongPaths): Raised[] =>
    loadWith(paths, { user: { search } })

const projectField =
  (field: string, value: unknown) =>
  (paths: LongPaths): Raised[] => {
    const [head, leaf] = field.split('.')
    return loadWith(paths, {
      project: {
        [head ?? field]: leaf === undefined ? value : { [leaf]: value },
      },
    })
  }

const LONG_SOURCE = 'team-decision-records-and-runbooks'
const LONG_SKILL = 'compound-docs-retrospective-helper'
const LONG_AGENT = 'compound-engineering:review:security-sentinel'
const LONG_MODEL = 'openrouter/anthropic/claude-sonnet-5-5-thinking'

const longestName = (names: readonly string[]) =>
  [...names].sort((a, b) => b.length - a.length)[0] ?? ''

/** Run the v1 config hook's handler over the given bundled agents and skills. */
async function hookWith(
  paths: LongPaths,
  input: {
    user?: unknown
    agents?: Readonly<Record<string, Record<string, unknown>>>
    skill?: string
    config?: Config
  },
): Promise<Raised[]> {
  const bundled = path.join(paths.home, 'bundled')
  for (const [file, frontmatter] of Object.entries(input.agents ?? {})) {
    const name = path.basename(file)
    writeFile(
      path.join(bundled, 'agents', `${file}.md`),
      `${formatFrontmatter({ name, description: name, ...frontmatter })}\n# ${name}\n`,
    )
  }
  if (input.skill !== undefined) {
    writeFile(
      path.join(paths.directory, '.opencode/skills', LONG_SKILL, 'SKILL.md'),
      `---\nname: ${LONG_SKILL}\ndescription: Routed\n${input.skill}---\nBody\n`,
    )
  }
  if (input.user !== undefined) {
    writeFile(
      path.join(paths.home, '.config/opencode/systematic.json'),
      input.user,
    )
  }
  const raised: Raised[] = []
  await createConfigHandler({
    directory: paths.directory,
    bundledSkillsDir: path.join(bundled, 'skills'),
    bundledAgentsDir: path.join(bundled, 'agents'),
    bundledCommandsDir: path.join(bundled, 'commands'),
    homeDir: paths.home,
    opencodeConfigDir: path.join(paths.home, '.config/opencode'),
    report: (line, notice) => raised.push({ line, notice }),
  })(input.config ?? {})
  return raised
}

const PROTECTED_FIELDS: readonly (readonly [string, unknown])[] = [
  ['profiles', { p: {} }],
  ['allow_project_profiles', true],
  ['connect', {}],
  ['council_seats', []],
  ['orchestrator_routing_file', 'routing.md'],
  ['sketcher', {}],
  ['search.enabled', false],
  ['search.allow_project_sources', []],
]

const TEMPLATE_CASES: readonly TemplateCase[] = [
  {
    kind: 'removed-name',
    raise: (paths) =>
      loadWith(paths, {
        user: {
          disabled_skills: [longestName(REMOVED_BUNDLED_SKILL_NAMES)],
        },
      }),
    keeps: [
      longestName(REMOVED_BUNDLED_SKILL_NAMES),
      'disabled_skills',
      'Remove it from your config',
    ],
  },
  {
    kind: 'removed-name',
    raise: (paths) =>
      loadWith(paths, {
        user: { categories: { docs: { model: 'a/b' } } },
      }),
    keeps: ['categories.docs', 'Remove it from your config'],
  },
  ...PROTECTED_FIELDS.map(([field, value]) => ({
    kind: 'project-protected-field',
    raise: projectField(field, value),
    keeps: [`\`${field}\``, 'user config'],
  })),
  {
    kind: 'project-protected-field',
    raise: (paths) =>
      loadWith(paths, {
        project: { agents: { 'agent-native-reviewer': { model: 'a/b' } } },
      }),
    keeps: ['agents.agent-native-reviewer.model', 'user config'],
  },
  {
    kind: 'removed-key',
    raise: (paths) => loadWith(paths, { project: { workflow_guard: true } }),
    keeps: ['workflow_guard', 'systematic.jsonc', 'Delete it'],
  },
  ...(
    [
      ['model-suffix-invalid', { model: `${LONG_MODEL}#a#b` }, 'second "#"'],
      [
        'model-variant-doubled',
        { model: `${LONG_MODEL}#high`, variant: 'low' },
        'separate `variant`',
      ],
      [
        'model-string-unreadable',
        { model: 'openrouter/#high' },
        'left as written',
      ],
      ['model-suffix-pi', { pi: { model: `${LONG_MODEL}#high` } }, 'Pi'],
    ] as const
  ).map(
    ([kind, overlay, outcome]): TemplateCase => ({
      kind,
      raise: (paths) =>
        loadWith(paths, {
          user: { agents: { 'agent-native-reviewer': overlay } },
        }),
      keeps: ['agents.agent-native-reviewer.', outcome],
    }),
  ),
  {
    kind: 'project-config-skipped',
    raise: (paths) =>
      loadWith(paths, {
        project: {
          agents: { 'agent-native-reviewer': { temperature: 'hot' } },
        },
      }),
    keeps: ['.opencode/systematic.jsonc', 'Fix'],
  },
  {
    kind: 'project-config-shadowed',
    raise: (paths) => {
      writeFile(path.join(paths.repo, '.systematic.jsonc'), {})
      return loadWith(paths, { project: {} })
    },
    keeps: ['.opencode/systematic.jsonc', '.systematic.jsonc'],
  },
  {
    kind: 'project-config-below-root',
    raise: (paths) => {
      writeFile(path.join(paths.directory, '.opencode/systematic.jsonc'), {})
      return loadWith(paths, { project: {} })
    },
    keeps: [
      './.opencode/systematic.jsonc',
      'example-repository/.opencode/systematic.jsonc',
    ],
  },
  {
    kind: 'profile-fallback',
    raise: (paths) =>
      loadWith(paths, {
        user: {
          profile: 'everyday-review-profile',
          profiles: { 'everyday-review-profile': {} },
        },
        project: { profile: 'long-running-review-profile' },
      }),
    keeps: [
      'long-running-review-profile',
      'everyday-review-profile',
      '`profiles`',
    ],
  },
  {
    kind: 'profile-missing',
    raise: (paths) =>
      loadWith(paths, { user: { profile: 'long-running-review-profile' } }),
    keeps: ['long-running-review-profile', '`profiles`'],
  },
  {
    kind: 'search-invalid-field',
    raise: userSearch({ allow_project_sources: 'no' }),
    keeps: ['search.allow_project_sources'],
  },
  {
    kind: 'search-unknown-field',
    raise: userSearch({ surprise: 1 }),
    keeps: ['`search`', 'unknown field'],
  },
  {
    kind: 'search-source-dropped',
    raise: userSearch({ sources: [{ name: LONG_SOURCE }] }),
    keeps: [LONG_SOURCE, 'the format must be markdown or deciduous'],
  },
  {
    // A project entry is named only for an allowed project; its reason is the
    // longest the validator gives.
    kind: 'search-source-dropped',
    raise: (paths) =>
      loadWith(paths, {
        user: { search: { allow_project_sources: [paths.repo] } },
        project: {
          search: {
            sources: [
              { name: LONG_SOURCE, format: 'markdown', roots: ['../up'] },
            ],
          },
        },
      }),
    keeps: [LONG_SOURCE, 'a root must be a relative subfolder'],
  },
  {
    kind: 'search-exclude-dropped',
    raise: userSearch({
      sources: [
        {
          name: LONG_SOURCE,
          format: 'markdown',
          roots: ['~/notes'],
          projects: ['~/work'],
          exclude: ['/abs'],
        },
      ],
    }),
    keeps: [LONG_SOURCE, 'exclude[0]'],
  },
  {
    kind: 'search-allow-entry-ignored',
    raise: userSearch({ allow_project_sources: ['relative'] }),
    keeps: ['search.allow_project_sources', 'absolute or ~-prefixed'],
  },
  ...(['skillsDir', 'farSkillsDir'] as const).flatMap(
    (install): TemplateCase[] => [
      {
        kind: 'harness-profile-unreadable',
        raise: (paths) => {
          const raised: Raised[] = []
          readHarnessProfile(paths[install], 'opencode', (line, notice) =>
            raised.push({ line, notice }),
          )
          return raised
        },
        keeps: [
          'opencode harness profile',
          'opencode-profile.md',
          'ENOENT',
          'Reinstall Systematic',
        ],
      },
      {
        kind: 'worktree-rule-unreadable',
        raise: (paths) => {
          const raised: Raised[] = []
          readWorktreePlacementRule(paths[install], (line, notice) =>
            raised.push({ line, notice }),
          )
          return raised
        },
        keeps: [
          'worktree placement rule',
          'worktree-placement.md',
          'ENOENT',
          'Reinstall Systematic',
        ],
      },
    ],
  ),
  {
    kind: 'agent-definition-replaced',
    raise: (paths) =>
      hookWith(paths, {
        agents: {
          'research/connections-researcher': { mode: 'subagent' },
        },
        config: {
          agent: { 'connections-researcher': { model: 'openai/gpt-5' } },
        },
      }),
    keeps: ['connections-researcher'],
  },
  {
    kind: 'permission-order-not-kept',
    raise: (paths) =>
      hookWith(paths, {
        agents: {
          'review/correctness-reviewer': {
            mode: 'subagent',
            permission: { edit: 'deny' },
          },
        },
        user: {
          categories: { review: { permission: { 'ed*': 'allow' } } },
          agents: {
            'correctness-reviewer': {
              permission: { edit: { 'src/**': 'deny' } },
            },
          },
        },
      }),
    keeps: ['correctness-reviewer', 'exact tool names'],
  },
  {
    kind: 'skill-routing-ignored',
    raise: (paths) => hookWith(paths, { skill: `agent: ${LONG_AGENT}\n` }),
    keeps: [LONG_SKILL, 'agent', 'Write an OpenCode command'],
  },
  {
    kind: 'skill-routing-ignored',
    raise: (paths) =>
      hookWith(paths, {
        skill: `context: fork\nagent: ${LONG_AGENT}\n`,
      }),
    keeps: [LONG_SKILL, 'agent', 'Write an OpenCode command'],
  },
  {
    kind: 'skill-routing-ignored',
    raise: (paths) =>
      hookWith(paths, {
        skill: 'model: claude-sonnet-4-5-20250929\n',
      }),
    keeps: [LONG_SKILL, 'model', 'Write an OpenCode command'],
  },
  {
    kind: 'slim-declared',
    raise: (paths) => {
      const raised: Raised[] = []
      createSlimPreflight(
        { directory: paths.directory, homeDir: paths.home },
        (line, notice) => raised.push({ line, notice }),
      )({ plugin: ['oh-my-opencode-slim@latest'] }, true)
      return raised
    },
    keeps: ['oh-my-opencode-slim', '`plugin`', 'disabled_agents'],
  },
]

describe('the toast of every shared and v1 diagnostic', () => {
  let base: string

  beforeEach(() => {
    base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tt-')))
  })

  afterEach(() => {
    fs.rmSync(base, { recursive: true, force: true })
  })

  for (const [index, template] of TEMPLATE_CASES.entries()) {
    test(`keeps what the person needs: ${template.kind} (${index})`, async () => {
      const paths = longPaths(base)

      const raised = (await template.raise(paths)).filter(
        ({ notice }) =>
          notice.identity.kind === template.kind &&
          notice.noticeClass !== 'none',
      )

      expect(raised).toHaveLength(1)
      const [{ line, notice } = { line: '', notice: quiet('missing') }] = raised
      const text = toastText(line, notice.toast, {
        homeDir: paths.home,
        directory: paths.directory,
      })
      expect(text.length).toBeLessThanOrEqual(TOAST_TEXT_LIMIT)
      expect(text).not.toMatch(/https?:|\bSee\b/)
      for (const kept of template.keeps) expect(text).toContain(kept)
    })
  }

  test('covers every kind that can toast', () => {
    expect(
      [...new Set(TEMPLATE_CASES.map((template) => template.kind))].sort(),
    ).toEqual(
      [
        'agent-definition-replaced',
        'harness-profile-unreadable',
        'model-string-unreadable',
        'model-suffix-invalid',
        'model-suffix-pi',
        'model-variant-doubled',
        'permission-order-not-kept',
        'profile-fallback',
        'profile-missing',
        'project-config-below-root',
        'project-config-shadowed',
        'project-config-skipped',
        'project-protected-field',
        'removed-key',
        'removed-name',
        'search-allow-entry-ignored',
        'search-exclude-dropped',
        'search-invalid-field',
        'search-source-dropped',
        'search-unknown-field',
        'skill-routing-ignored',
        'slim-declared',
        'worktree-rule-unreadable',
      ].sort(),
    )
  })
})
