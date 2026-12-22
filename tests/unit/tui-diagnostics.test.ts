import { describe, expect, test } from 'bun:test'

import type { ToastBody } from '../../src/lib/diagnostic-toast.js'
import type {
  V2DiagnosticNotice,
  V2DiagnosticsSnapshot,
} from '../../src/lib/opencode-v2-diagnostics.js'
import {
  PULL_DEADLINE_MS,
  RETRY_DELAYS_MS,
  startTuiDiagnostics,
  type TuiDiagnosticsHost,
  type TuiLocation,
  type TuiSelectOption,
} from '../../src/lib/tui-diagnostics.js'

const HOME = '/home/dev'
const APP: TuiLocation = { directory: '/home/dev/app' }
const OTHER: TuiLocation = { directory: '/home/dev/other' }
const UNAVAILABLE = {
  type: 'rpc.unavailable',
  message: 'RPC is unavailable: systematic',
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function fakeClock() {
  let now = 0
  let next = 0
  const timers = new Map<number, { at: number; run: () => void }>()
  return {
    scheduler: {
      now: () => now,
      setTimeout: (run: () => void, ms: number) => {
        const id = next++
        timers.set(id, { at: now + ms, run })
        return () => void timers.delete(id)
      },
    },
    now: () => now,
    waiting: () => timers.size,
    async advance(ms: number): Promise<void> {
      const end = now + ms
      for (;;) {
        await settle()
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.at <= end)
          .sort(([, a], [, b]) => a.at - b.at)[0]
        if (due === undefined) break
        timers.delete(due[0])
        now = due[1].at
        due[1].run()
      }
      now = end
      await settle()
    },
  }
}

interface ServerState {
  epoch: string
  notices: V2DiagnosticNotice[]
  lines: { seq: number; line: string }[]
  linesDropped: number
  noticesNotKept: number
}

const emptyState = (epoch = 'epoch-1'): ServerState => ({
  epoch,
  notices: [],
  lines: [],
  linesDropped: 0,
  noticesNotKept: 0,
})

/** The servers of each project, the TUI host's calls, and what was shown. */
function fakeHost() {
  const servers = new Map<string, ServerState>()
  const server = (location: TuiLocation): ServerState => {
    const existing = servers.get(location.directory)
    if (existing !== undefined) return existing
    const created = emptyState()
    servers.set(location.directory, created)
    return created
  }
  let seq = 0
  const raise = (
    location: TuiLocation,
    line: string,
    noticeClass: 'fixable' | 'degraded' | 'none' = 'fixable',
    toast?: string,
  ): void => {
    seq += 1
    const state = server(location)
    const full = `systematic: ${line}`
    state.lines.push({ seq, line: full })
    if (noticeClass === 'none') return
    state.notices.push({
      key: `${line}|${location.directory}`,
      seq,
      noticeClass,
      line: full,
      ...(toast !== undefined && { toast }),
    })
  }

  const calls: string[] = []
  const pulled: TuiLocation[] = []
  const toasts: (ToastBody & { at: number })[] = []
  const selects: { title: string; options: TuiSelectOption[] }[] = []
  const alerts: { title: string; message: string }[] = []
  const changed = new Set<(location: TuiLocation | undefined) => void>()
  const connected = new Set<() => void>()
  const clock = fakeClock()
  const state = {
    viewed: APP as TuiLocation | undefined,
    failure: undefined as unknown,
    choose: (_options: TuiSelectOption[]) => undefined as number | undefined,
    command: undefined as (() => void) | undefined,
  }

  const snapshotOf = (location: TuiLocation): V2DiagnosticsSnapshot => {
    const current = server(location)
    return structuredClone({ ...current, location })
  }

  const host: TuiDiagnosticsHost = {
    viewedLocation: () => state.viewed,
    pull: async (location) => {
      calls.push('pull')
      pulled.push(location)
      if (state.failure !== undefined) throw state.failure
      return snapshotOf(location)
    },
    onChanged(listener) {
      calls.push('subscribe changed')
      changed.add(listener)
      return () => void changed.delete(listener)
    },
    onConnected(listener) {
      calls.push('subscribe connected')
      connected.add(listener)
      return () => void connected.delete(listener)
    },
    toast(body) {
      toasts.push({ ...body, at: clock.now() })
    },
    registerCommand(run) {
      calls.push('register command')
      state.command = run
    },
    async select(title, options) {
      selects.push({ title, options })
      return state.choose(options)
    },
    async alert(title, message) {
      alerts.push({ title, message })
    },
  }

  return {
    host,
    clock,
    state,
    server,
    servers,
    raise,
    calls,
    pulled,
    toasts,
    selects,
    alerts,
    snapshotOf,
    changedListeners: changed,
    connectedListeners: connected,
    emitChanged(location: TuiLocation = APP) {
      for (const listener of changed) listener(location)
    },
    emitConnected() {
      for (const listener of connected) listener()
    },
    async runCommand() {
      state.command?.()
      await clock.advance(0)
    },
    start: (overrides: Partial<TuiDiagnosticsHost> = {}) =>
      startTuiDiagnostics(
        { ...host, ...overrides },
        { scheduler: clock.scheduler, homeDir: HOME },
      ),
  }
}

describe('toasts', () => {
  test('subscribes before the first pull and registers the command', async () => {
    const fake = fakeHost()

    fake.start()
    await fake.clock.advance(0)

    expect(fake.calls.indexOf('subscribe changed')).toBeLessThan(
      fake.calls.indexOf('pull'),
    )
    expect(fake.calls.indexOf('subscribe connected')).toBeLessThan(
      fake.calls.indexOf('pull'),
    )
    expect(fake.calls).toContain('register command')
    expect(fake.pulled).toEqual([APP])
  })

  test('one waiting problem is one toast with its text and the command, no sooner than a second after start', async () => {
    const fake = fakeHost()
    fake.raise(
      APP,
      '`council_seats` in project config (/home/dev/app/.opencode/systematic.json) is only valid in user config',
    )

    fake.start()
    await fake.clock.advance(999)
    expect(fake.toasts).toEqual([])
    await fake.clock.advance(60_000)

    expect(fake.toasts).toEqual([
      {
        title: 'Systematic',
        variant: 'warning',
        duration: 8_000,
        message:
          '`council_seats` in project config (./.opencode/systematic.json) is only valid in user config. Full text: /systematic-diagnostics.',
        at: expect.any(Number),
      },
    ])
    expect(fake.toasts[0]?.at).toBeGreaterThanOrEqual(1_000)
  })

  test('a stopped feature is shown in the error style, with its short text when it has one', async () => {
    const fake = fakeHost()
    fake.raise(
      APP,
      'bootstrap could not be put for a session: store is down',
      'degraded',
      'The Systematic bootstrap was not applied to a session.',
    )

    fake.start()
    await fake.clock.advance(5_000)

    expect(fake.toasts).toMatchObject([
      {
        variant: 'error',
        message:
          'The Systematic bootstrap was not applied to a session. Full text: /systematic-diagnostics.',
      },
    ])
  })

  test('several waiting problems are one summary naming the most serious', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'first fixable')
    fake.raise(APP, 'a feature stopped', 'degraded')
    fake.raise(APP, 'another fixable')
    fake.raise(APP, 'informational', 'none')

    fake.start()
    await fake.clock.advance(60_000)

    expect(fake.toasts).toMatchObject([
      {
        variant: 'error',
        message:
          '3 problems, most serious: a feature stopped. Full text: /systematic-diagnostics.',
      },
    ])
  })

  test('the same problem returned by two pulls is one toast', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'once')

    fake.start()
    await fake.clock.advance(30_000)
    fake.emitChanged()
    fake.emitConnected()
    await fake.clock.advance(30_000)

    expect(fake.toasts).toHaveLength(1)
  })

  test('a changed event for this project pulls and toasts only the new problem', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'old')
    fake.start()
    await fake.clock.advance(30_000)

    fake.raise(APP, 'new')
    fake.emitChanged(APP)
    await fake.clock.advance(30_000)

    expect(fake.pulled).toHaveLength(2)
    expect(fake.toasts.map((toast) => toast.message)).toEqual([
      'old. Full text: /systematic-diagnostics.',
      'new. Full text: /systematic-diagnostics.',
    ])
  })

  test('a changed event for another project does not pull', async () => {
    const fake = fakeHost()
    fake.start()
    await fake.clock.advance(0)

    fake.raise(OTHER, 'theirs')
    fake.emitChanged(OTHER)
    fake.emitChanged({ ...APP, workspaceID: 'wrk_2' })
    await fake.clock.advance(30_000)

    expect(fake.pulled).toEqual([APP])
    expect(fake.toasts).toEqual([])
  })

  test('a server that spells the project differently still has its events heard', async () => {
    const fake = fakeHost()
    const spelled: TuiLocation = { directory: '/private/home/dev/app' }
    fake.start({
      pull: async (location) => ({
        ...fake.snapshotOf(location),
        location: spelled,
      }),
    })
    await fake.clock.advance(0)

    fake.raise(APP, 'late')
    fake.emitChanged(spelled)
    await fake.clock.advance(30_000)

    expect(fake.toasts).toHaveLength(1)
  })

  test('a project switched to shows its waiting problem at its next changed event', async () => {
    const fake = fakeHost()
    fake.raise(OTHER, 'waiting there')
    fake.start()
    await fake.clock.advance(30_000)

    fake.state.viewed = OTHER
    await fake.clock.advance(60_000)
    expect(fake.pulled).toEqual([APP])
    fake.emitChanged(OTHER)
    await fake.clock.advance(30_000)

    expect(fake.pulled.at(-1)).toEqual(OTHER)
    expect(fake.toasts).toMatchObject([
      { message: 'waiting there. Full text: /systematic-diagnostics.' },
    ])
  })

  test('a project switched to shows its waiting problem when the command runs', async () => {
    const fake = fakeHost()
    fake.raise(OTHER, 'waiting there')
    fake.start()
    await fake.clock.advance(30_000)

    fake.state.viewed = OTHER
    await fake.runCommand()
    await fake.clock.advance(30_000)

    expect(fake.pulled.at(-1)).toEqual(OTHER)
    expect(fake.toasts).toHaveLength(1)
  })

  test('a problem raised between subscribing and the first answer, and one raised while disconnected, are each toasted', async () => {
    const fake = fakeHost()
    let release: () => void = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let first = true
    fake.start({
      pull: async (location) => {
        const answer = fake.snapshotOf(location)
        if (first) {
          first = false
          await gate
        }
        return answer
      },
    })
    await fake.clock.advance(0)
    fake.raise(APP, 'between')
    fake.emitChanged(APP)
    release()
    await fake.clock.advance(30_000)
    expect(fake.toasts).toHaveLength(1)

    fake.raise(APP, 'while disconnected')
    fake.emitConnected()
    await fake.clock.advance(30_000)

    expect(fake.toasts.map((toast) => toast.message)).toEqual([
      'between. Full text: /systematic-diagnostics.',
      'while disconnected. Full text: /systematic-diagnostics.',
    ])
  })

  test('a burst of changed events keeps one pull in flight and one queued', async () => {
    const fake = fakeHost()
    let inFlight = 0
    let most = 0
    let pulls = 0
    const release: (() => void)[] = []
    fake.start({
      pull: async (location) => {
        pulls += 1
        inFlight += 1
        most = Math.max(most, inFlight)
        await new Promise<void>((resolve) => release.push(resolve))
        inFlight -= 1
        return fake.snapshotOf(location)
      },
    })
    await fake.clock.advance(0)

    for (let index = 0; index < 20; index++) fake.emitChanged()
    await fake.clock.advance(0)
    expect(pulls).toBe(1)
    release.shift()?.()
    await fake.clock.advance(0)
    expect(pulls).toBe(2)
    release.shift()?.()
    await fake.clock.advance(0)

    expect(pulls).toBe(2)
    expect(most).toBe(1)
  })

  test('a new server epoch toasts the same problem again', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'still broken')
    fake.start()
    await fake.clock.advance(30_000)

    fake.server(APP).epoch = 'epoch-2'
    fake.emitConnected()
    await fake.clock.advance(30_000)

    expect(fake.toasts).toHaveLength(2)
    expect(fake.toasts[1]?.message).toBe(fake.toasts[0]?.message as string)
  })

  test('problems arriving over two seconds do not replace one another: toasts are eight seconds apart', async () => {
    const fake = fakeHost()
    fake.start()
    await fake.clock.advance(5_000)

    for (const line of ['one', 'two', 'three']) {
      fake.raise(APP, line)
      fake.emitChanged()
      await fake.clock.advance(1_000)
    }
    await fake.clock.advance(60_000)

    expect(fake.toasts.map((toast) => toast.message)).toEqual([
      'one. Full text: /systematic-diagnostics.',
      '2 problems, most serious: two. Full text: /systematic-diagnostics.',
    ])
    const [first, second] = fake.toasts
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(8_000)
  })
})

describe('a server that does not answer', () => {
  const retryTotal = RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)

  test('is retried for more than a minute at a capped interval, and toasts once it answers', async () => {
    const fake = fakeHost()
    fake.state.failure = UNAVAILABLE
    fake.raise(APP, 'waiting')
    fake.start()

    await fake.clock.advance(65_000)
    expect(fake.toasts).toEqual([])
    expect(fake.pulled.length).toBeGreaterThan(6)
    expect(Math.max(...RETRY_DELAYS_MS)).toBeLessThanOrEqual(30_000)
    fake.state.failure = undefined
    await fake.clock.advance(60_000)

    expect(fake.toasts).toHaveLength(1)
  })

  test('is given up after a bounded number of attempts, until a connect, a changed event or the command', async () => {
    const fake = fakeHost()
    fake.state.failure = UNAVAILABLE
    fake.start()

    await fake.clock.advance(retryTotal + 600_000)
    const attempts = RETRY_DELAYS_MS.length + 1
    expect(fake.pulled).toHaveLength(attempts)
    expect(fake.clock.waiting()).toBe(0)

    fake.emitConnected()
    await fake.clock.advance(retryTotal + 600_000)
    expect(fake.pulled).toHaveLength(attempts * 2)

    fake.emitChanged()
    await fake.clock.advance(retryTotal + 600_000)
    expect(fake.pulled).toHaveLength(attempts * 3)

    await fake.runCommand()
    await fake.clock.advance(retryTotal + 600_000)
    expect(fake.pulled).toHaveLength(attempts * 4)
    expect(fake.toasts).toEqual([])
  })

  test('a pull that never settles is abandoned and tried again', async () => {
    const fake = fakeHost()
    let pulls = 0
    fake.start({
      pull: () => {
        pulls += 1
        return new Promise(() => {})
      },
    })

    await fake.clock.advance(PULL_DEADLINE_MS + 1_000)

    expect(pulls).toBe(2)
  })

  test('is never called without a location', async () => {
    const fake = fakeHost()
    fake.state.viewed = undefined
    fake.start()
    await fake.clock.advance(5_000)
    expect(fake.pulled).toEqual([])

    fake.state.viewed = APP
    await fake.clock.advance(10_000)

    expect(fake.pulled[0]).toEqual(APP)
  })
})

describe('the /systematic-diagnostics command', () => {
  test('lists notices first, most serious first, then the recent lines newest first', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'raised before the TUI started')
    fake.raise(APP, 'a feature stopped', 'degraded')
    fake.raise(APP, 'informational', 'none')
    fake.start()

    await fake.runCommand()

    expect(fake.selects).toHaveLength(1)
    expect(fake.selects[0]?.title).toBe('Systematic diagnostics')
    expect(
      fake.selects[0]?.options.map((option) => [option.category, option.title]),
    ).toEqual([
      ['Problems', 'a feature stopped'],
      ['Problems', 'raised before the TUI started'],
      ['Recent lines, newest first', 'informational'],
      ['Recent lines, newest first', 'a feature stopped'],
      ['Recent lines, newest first', 'raised before the TUI started'],
    ])
    expect(fake.alerts).toEqual([])
  })

  test('choosing a row opens its full line', async () => {
    const fake = fakeHost()
    fake.raise(
      APP,
      'the file /home/dev/app/.opencode/systematic.json is wrong. See https://example.test/docs for more.',
    )
    fake.start()
    fake.state.choose = (options) => options[0]?.value

    await fake.runCommand()

    expect(fake.selects[0]?.options[0]?.title).toBe(
      'the file ./.opencode/systematic.json is wrong.',
    )
    expect(fake.alerts).toEqual([
      {
        title: 'Systematic',
        message:
          'systematic: the file /home/dev/app/.opencode/systematic.json is wrong. See https://example.test/docs for more.',
      },
    ])
  })

  test('a problem whose line left the recent lines still shows it in full', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'the first problem, long gone from the recent lines')
    fake.server(APP).lines.length = 0
    fake.server(APP).linesDropped = 1
    fake.start()
    fake.state.choose = (options) => options[0]?.value

    await fake.runCommand()

    expect(fake.alerts.at(-1)?.message).toBe(
      'systematic: the first problem, long gone from the recent lines',
    )
  })

  test('states the dropped counts in a last row', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'one')
    fake.server(APP).linesDropped = 12
    fake.server(APP).noticesNotKept = 3
    fake.start()
    fake.state.choose = (options) => options.at(-1)?.value

    await fake.runCommand()

    expect(fake.selects[0]?.options.at(-1)).toMatchObject({
      category: 'Not shown',
      title: '12 older lines and 3 problems are not listed',
    })
    expect(fake.alerts.at(-1)?.message).toBe(
      '12 older lines and 3 problems are not listed: Systematic keeps a limited number for each project.',
    )
  })

  test('says so when nothing is recorded, including after a restart emptied the list', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'before the restart')
    fake.start()
    await fake.runCommand()
    expect(fake.selects).toHaveLength(1)

    fake.servers.set(APP.directory, emptyState('epoch-2'))
    await fake.runCommand()

    expect(fake.selects).toHaveLength(1)
    expect(fake.alerts).toEqual([
      {
        title: 'Systematic diagnostics',
        message: 'No diagnostics are recorded for this project.',
      },
    ])
  })

  test('says Systematic is not running for a project that does not load it', async () => {
    const fake = fakeHost()
    fake.state.failure = UNAVAILABLE
    fake.start()

    await fake.runCommand()

    expect(fake.alerts).toEqual([
      {
        title: 'Systematic diagnostics',
        message: 'Systematic is not running for this project.',
      },
    ])
    expect(fake.toasts).toEqual([])
  })

  test('says the server could not be read for any other failure', async () => {
    const fake = fakeHost()
    fake.state.failure = new Error('connection refused')
    fake.start()

    await fake.runCommand()

    expect(fake.alerts).toEqual([
      {
        title: 'Systematic diagnostics',
        message:
          "Systematic's diagnostics could not be read from the OpenCode server.",
      },
    ])
  })

  test('an answer that is not a diagnostics list is a failure, not a crash', async () => {
    const fake = fakeHost()
    fake.start({ pull: async () => ({ unexpected: true }) })

    await fake.runCommand()

    expect(fake.alerts).toHaveLength(1)
    expect(fake.toasts).toEqual([])
  })
})

describe('a host that fails', () => {
  test('throwing host calls escape nowhere and later events still work', async () => {
    const fake = fakeHost()
    let toastCalls = 0
    fake.raise(APP, 'one')
    fake.start({
      toast: (body) => {
        toastCalls += 1
        if (toastCalls === 1) throw new Error('no toast')
        fake.host.toast(body)
      },
      select: async () => {
        throw new Error('no dialog')
      },
      alert: () => {
        throw new Error('no alert')
      },
    })
    await fake.clock.advance(30_000)
    await fake.runCommand()
    fake.state.failure = new Error('gone')
    await fake.runCommand()
    fake.state.failure = undefined

    fake.emitConnected()
    await fake.clock.advance(30_000)

    // The toast that threw is raised again.
    expect(fake.toasts.map((toast) => toast.message)).toEqual([
      'one. Full text: /systematic-diagnostics.',
    ])
  })

  test('a host with no event stream and no command still pulls at start', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'one')
    fake.start({
      onChanged: () => {
        throw new Error('no events')
      },
      onConnected: () => {
        throw new Error('no events')
      },
      registerCommand: () => {
        throw new Error('no keymap')
      },
    })

    await fake.clock.advance(30_000)

    expect(fake.toasts).toHaveLength(1)
  })

  test('a viewed location that throws is no location', async () => {
    const fake = fakeHost()
    fake.start({
      viewedLocation: () => {
        throw new Error('no router')
      },
    })

    await fake.clock.advance(5_000)
    fake.emitChanged()
    await fake.clock.advance(5_000)

    expect(fake.pulled).toEqual([])
  })

  test('stopping unsubscribes and leaves no timer', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'one')
    const stop = fake.start()
    await fake.clock.advance(0)

    stop()
    await fake.clock.advance(60_000)

    expect(fake.changedListeners.size).toBe(0)
    expect(fake.connectedListeners.size).toBe(0)
    expect(fake.clock.waiting()).toBe(0)
    expect(fake.toasts).toEqual([])
  })
})
