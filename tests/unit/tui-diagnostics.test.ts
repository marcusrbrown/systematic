import { describe, expect, test } from 'bun:test'

import type { ToastBody } from '../../src/lib/diagnostic-toast.js'
import type {
  V2DiagnosticNotice,
  V2DiagnosticsSnapshot,
} from '../../src/lib/opencode-v2-diagnostics.js'
import {
  ALERT_MAX_ROWS,
  chunkLine,
  PULL_DEADLINE_MS,
  RETRY_DELAYS_MS,
  ROW_CHARS,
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

  test('a pull past its deadline is aborted, and one that stops is tried again', async () => {
    const fake = fakeHost()
    const signals: AbortSignal[] = []
    fake.start({
      pull: (_location, signal) => {
        signals.push(signal)
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
      },
    })

    await fake.clock.advance(PULL_DEADLINE_MS - 1)
    expect(signals.map((signal) => signal.aborted)).toEqual([false])
    await fake.clock.advance(1_000)

    expect(signals.map((signal) => signal.aborted)).toEqual([true, false])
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

/** A pull whose answers the test releases, one at a time. */
function gatedPull(fake: ReturnType<typeof fakeHost>) {
  const calls: { location: TuiLocation; release: () => void }[] = []
  let outstanding = 0
  let most = 0
  const pull: TuiDiagnosticsHost['pull'] = (location) => {
    outstanding += 1
    most = Math.max(most, outstanding)
    return new Promise((resolve) => {
      calls.push({
        location,
        release: () => {
          outstanding -= 1
          resolve(fake.snapshotOf(location))
        },
      })
    })
  }
  return { pull, calls, most: () => most }
}

const messages = (fake: ReturnType<typeof fakeHost>) =>
  fake.toasts.map((toast) => toast.message)
const said = (line: string) => `${line}. Full text: /systematic-diagnostics.`

describe('a project switch', () => {
  test('while a pull is in flight: the old answer is not toasted, and is not marked shown', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    const gate = gatedPull(fake)
    fake.start({ pull: gate.pull })
    await fake.clock.advance(0)

    fake.state.viewed = OTHER
    gate.calls[0]?.release()
    await fake.clock.advance(30_000)
    expect(fake.toasts).toEqual([])

    fake.state.viewed = APP
    fake.emitChanged(APP)
    await fake.clock.advance(0)
    gate.calls[1]?.release()
    await fake.clock.advance(30_000)

    expect(messages(fake)).toEqual([said('from app')])
  })

  test('during the coalescing delay: the notice waits for its project to be refreshed', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    fake.start()
    await fake.clock.advance(100)

    fake.state.viewed = OTHER
    await fake.clock.advance(60_000)
    expect(fake.toasts).toEqual([])

    fake.state.viewed = APP
    fake.emitConnected()
    await fake.clock.advance(30_000)

    expect(messages(fake)).toEqual([said('from app')])
  })

  test('during the quiet period: the next notice is not shown in another project', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'first')
    fake.start()
    await fake.clock.advance(2_000)
    fake.raise(APP, 'second')
    fake.emitChanged(APP)
    await fake.clock.advance(1_000)

    fake.state.viewed = OTHER
    await fake.clock.advance(60_000)
    expect(messages(fake)).toEqual([said('first')])

    fake.state.viewed = APP
    await fake.runCommand()
    await fake.clock.advance(30_000)

    expect(messages(fake)).toEqual([said('first'), said('second')])
  })

  test('two projects with a waiting notice toast separately, each when viewed, never as one summary', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    fake.raise(OTHER, 'from other')
    fake.start()
    await fake.clock.advance(100)

    fake.state.viewed = OTHER
    fake.emitChanged(OTHER)
    await fake.clock.advance(30_000)
    expect(messages(fake)).toEqual([said('from other')])

    fake.state.viewed = APP
    fake.emitChanged(APP)
    await fake.clock.advance(30_000)

    expect(messages(fake)).toEqual([said('from other'), said('from app')])
  })

  test('the pacing is one for all projects', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    fake.raise(OTHER, 'from other')
    fake.start()
    await fake.clock.advance(1_500)

    fake.state.viewed = OTHER
    fake.emitChanged(OTHER)
    await fake.clock.advance(30_000)

    const [first, second] = fake.toasts
    expect((second?.at ?? 0) - (first?.at ?? 0)).toBeGreaterThanOrEqual(8_000)
  })

  test('the command run during a switch shows the list of the project now viewed', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    fake.raise(OTHER, 'from other')
    const gate = gatedPull(fake)
    fake.start({ pull: gate.pull })
    await fake.clock.advance(0)
    gate.calls[0]?.release()
    await fake.clock.advance(30_000)

    await fake.runCommand()
    fake.state.viewed = OTHER
    gate.calls[1]?.release()
    await fake.clock.advance(0)
    expect(fake.selects).toEqual([])
    gate.calls[2]?.release()
    await fake.clock.advance(0)

    expect(gate.calls[2]?.location).toEqual(OTHER)
    expect(fake.selects).toHaveLength(1)
    expect(fake.selects[0]?.options[0]?.title).toBe('from other')
  })
})

describe('a malformed answer', () => {
  const notice = {
    key: 'k',
    seq: 1,
    noticeClass: 'fixable',
    line: 'systematic: x',
  }
  const good = {
    epoch: 'e',
    location: APP,
    notices: [notice],
    noticesNotKept: 0,
    lines: [{ seq: 1, line: 'systematic: x' }],
    linesDropped: 0,
  }

  test.each([
    ['a notice with no line', { notices: [{ ...notice, line: undefined }] }],
    ['a line entry that is a string', { lines: ['systematic: x'] }],
    ['a wrong noticeClass', { notices: [{ ...notice, noticeClass: 'none' }] }],
    ['a notice with no key', { notices: [{ ...notice, key: 7 }] }],
    ['a toast that is not text', { notices: [{ ...notice, toast: 4 }] }],
    ['a line with no seq', { lines: [{ line: 'systematic: x' }] }],
    ['a count that is not a number', { linesDropped: '2' }],
    ['a count that is missing', { noticesNotKept: undefined }],
    ['a workspace that is not text', { location: { ...APP, workspaceID: 3 } }],
  ])('%s is a failed pull', async (_name, broken) => {
    const fake = fakeHost()
    let pulls = 0
    fake.start({
      pull: async () => {
        pulls += 1
        return { ...good, ...broken }
      },
    })

    await fake.clock.advance(600)
    expect(pulls).toBe(2)
    await fake.runCommand()
    await fake.clock.advance(30_000)

    expect(fake.toasts).toEqual([])
    expect(fake.selects).toEqual([])
    expect(fake.alerts).toEqual([
      {
        title: 'Systematic diagnostics',
        message:
          "Systematic's diagnostics could not be read from the OpenCode server.",
      },
    ])
  })
})

describe('a host call that does not settle', () => {
  const retryTotal = RETRY_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)

  test('is the only one for its project, and one follow-up runs when it settles', async () => {
    const fake = fakeHost()
    const gate = gatedPull(fake)
    fake.start({ pull: gate.pull })
    await fake.clock.advance(100)

    for (let round = 0; round < 3; round++) {
      fake.emitChanged()
      fake.emitConnected()
      await fake.runCommand()
      await fake.clock.advance(PULL_DEADLINE_MS + retryTotal)
    }
    expect(gate.calls).toHaveLength(1)
    expect(gate.most()).toBe(1)
    expect(fake.alerts.at(-1)?.message).toBe(
      "Systematic's diagnostics could not be read from the OpenCode server.",
    )

    gate.calls[0]?.release()
    await fake.clock.advance(0)
    expect(gate.calls).toHaveLength(2)
    gate.calls[1]?.release()
    await fake.clock.advance(retryTotal)

    expect(gate.calls).toHaveLength(2)
    expect(gate.most()).toBe(1)
  })

  test('its late answer is used, and with nothing asked meanwhile no further pull follows', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'slow but real')
    const gate = gatedPull(fake)
    fake.start({ pull: gate.pull })
    await fake.clock.advance(PULL_DEADLINE_MS + 5_000)

    gate.calls[0]?.release()
    await fake.clock.advance(retryTotal)

    expect(messages(fake)).toEqual([said('slow but real')])
    expect(gate.calls).toHaveLength(1)
  })

  test('its late answer for a project no longer viewed is not toasted', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    const gate = gatedPull(fake)
    fake.start({ pull: gate.pull })
    await fake.clock.advance(PULL_DEADLINE_MS + 100)

    fake.state.viewed = OTHER
    gate.calls[0]?.release()
    await fake.clock.advance(30_000)

    expect(fake.toasts).toEqual([])
  })

  test('does not hold up the pull for another project', async () => {
    const fake = fakeHost()
    const gate = gatedPull(fake)
    fake.start({ pull: gate.pull })
    await fake.clock.advance(PULL_DEADLINE_MS + 100)

    fake.state.viewed = OTHER
    fake.emitConnected()
    await fake.clock.advance(100)

    expect(gate.calls.map((call) => call.location)).toEqual([APP, OTHER])
  })
})

describe('an event before the server has named the project', () => {
  const spelled: TuiLocation = { directory: '/private/home/dev/app' }

  test('with another spelling, during the first pull, brings a follow-up pull', async () => {
    const fake = fakeHost()
    const gate = gatedPull(fake)
    fake.start({
      pull: async (location, signal) => ({
        ...((await gate.pull(location, signal)) as object),
        location: spelled,
      }),
    })
    await fake.clock.advance(0)

    fake.raise(APP, 'late')
    fake.emitChanged(spelled)
    gate.calls[0]?.release()
    await fake.clock.advance(0)
    expect(gate.calls).toHaveLength(2)
    gate.calls[1]?.release()
    await fake.clock.advance(30_000)

    expect(messages(fake)).toEqual([said('late')])
  })

  test('once named, another directory or workspace is ignored', async () => {
    const fake = fakeHost()
    let pulls = 0
    fake.start({
      pull: async (location) => {
        pulls += 1
        return { ...fake.snapshotOf(location), location: spelled }
      },
    })
    await fake.clock.advance(0)

    fake.emitChanged(OTHER)
    fake.emitChanged({ ...spelled, workspaceID: 'wrk_2' })
    await fake.clock.advance(30_000)

    expect(pulls).toBe(1)
  })

  test('does not restart the retries of a project that does not answer', async () => {
    const fake = fakeHost()
    fake.state.failure = UNAVAILABLE
    fake.start()
    await fake.clock.advance(600_000)
    const attempts = fake.pulled.length

    fake.emitChanged(OTHER)
    await fake.clock.advance(600_000)

    expect(fake.pulled).toHaveLength(attempts + 1)
  })
})

describe('a full line too long for the alert', () => {
  const budget = ALERT_MAX_ROWS * ROW_CHARS
  const lineOf = (length: number) =>
    'systematic: '
      .concat('word '.repeat(length))
      .slice(0, length - 3)
      .concat('END')

  async function open(full: string) {
    const fake = fakeHost()
    fake.server(APP).lines.push({ seq: 1, line: full })
    fake.start()
    fake.state.choose = () => (fake.selects.length === 1 ? 0 : undefined)
    await fake.runCommand()
    await fake.clock.advance(0)
    return fake
  }

  test('a line at the budget keeps the alert', async () => {
    const full = lineOf(budget)

    const fake = await open(full)

    expect([budget, ROW_CHARS]).toEqual([480, 48])
    expect(full).toHaveLength(budget)
    expect(fake.selects).toHaveLength(1)
    expect(fake.alerts).toEqual([{ title: 'Systematic', message: full }])
  })

  test('a line over the budget opens as a scrolling list of its chunks', async () => {
    const full = lineOf(budget + 1)

    const fake = await open(full)

    expect(fake.alerts).toEqual([])
    expect(fake.selects).toHaveLength(2)
    const shown = fake.selects[1]
    expect(shown?.title).toBe('Systematic: full line')
    const titles = shown?.options.map((option) => option.title) ?? []
    expect(titles.join(' ')).toBe(full)
    expect(titles.length).toBeGreaterThan(ALERT_MAX_ROWS)
    expect(
      Math.max(...titles.map((title) => title.length)),
    ).toBeLessThanOrEqual(ROW_CHARS)
    expect(titles.at(-1)).toEndWith('END')
    expect(shown?.options.map((option) => option.value)).toEqual(
      titles.map((_title, index) => index),
    )
  })

  test('many short lines also count as rows', async () => {
    const full = Array.from(
      { length: ALERT_MAX_ROWS + 1 },
      (_, i) => `row ${i}`,
    ).join('\n')

    const fake = await open(full)

    expect(fake.selects[1]?.options.map((option) => option.title)).toEqual(
      full.split('\n'),
    )
  })

  test.each([
    ['words', 'one two three '.repeat(40)],
    ['a token longer than a row', `before ${'x'.repeat(130)} after`],
    ['newlines and tabs', 'a\n\nb\tc\r\n'.concat('d '.repeat(60))],
    ['characters of two code units', '🙂'.repeat(100)],
    ['nothing', ''],
  ])('chunks of %s rejoin to the text and fit a row', (_name, text) => {
    const chunks = chunkLine(text)

    expect(chunks.join('')).toBe(text)
    for (const chunk of chunks) {
      expect([...chunk].length).toBeLessThanOrEqual(ROW_CHARS)
      expect([...chunk].length).toBeGreaterThan(0)
      expect(chunk.isWellFormed()).toBe(true)
    }
  })

  test('a token longer than a row is split hard, and words are not split', () => {
    const chunks = chunkLine(`before ${'x'.repeat(130)} after the end`)

    expect(chunks[0]).toBe('before ')
    expect(chunks[1]).toBe('x'.repeat(ROW_CHARS))
    expect(chunks.at(-1)).toEndWith('after the end')
  })
})

describe('retries belong to the project they were for', () => {
  test("one project's late success leaves another's retry alone", async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    fake.raise(OTHER, 'from other')
    let releaseApp: (() => void) | undefined
    let otherFails = true
    fake.start({
      pull: async (location) => {
        if (location.directory === APP.directory && !releaseApp) {
          return new Promise((resolve) => {
            releaseApp = () => resolve(fake.snapshotOf(location))
          })
        }
        if (location.directory === OTHER.directory && otherFails) {
          otherFails = false
          throw UNAVAILABLE
        }
        return fake.snapshotOf(location)
      },
    })
    await fake.clock.advance(PULL_DEADLINE_MS + 100)

    fake.state.viewed = OTHER
    fake.emitChanged(OTHER)
    await fake.clock.advance(100)
    releaseApp?.()
    await fake.clock.advance(60_000)

    expect(messages(fake)).toEqual([said('from other')])

    fake.state.viewed = APP
    fake.emitChanged(APP)
    await fake.clock.advance(30_000)

    expect(messages(fake)).toEqual([said('from other'), said('from app')])
  })

  test('switching back and forth, each project keeps its own, and none calls for a project off screen', async () => {
    const fake = fakeHost()
    fake.raise(APP, 'from app')
    fake.raise(OTHER, 'from other')
    fake.state.failure = UNAVAILABLE
    fake.start()
    await fake.clock.advance(0)
    fake.state.viewed = OTHER
    fake.emitChanged(OTHER)
    await fake.clock.advance(0)
    expect(fake.pulled).toEqual([APP, OTHER])

    fake.state.failure = undefined
    await fake.clock.advance(1_200)
    expect(fake.pulled).toEqual([APP, OTHER, OTHER])
    await fake.clock.advance(2_000)
    expect(messages(fake)).toEqual([said('from other')])

    fake.state.viewed = APP
    await fake.clock.advance(60_000)

    expect(fake.pulled).toEqual([APP, OTHER, OTHER, APP])
    expect(messages(fake)).toEqual([said('from other'), said('from app')])
  })
})
