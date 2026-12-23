import { describe, expect, test } from 'bun:test'

import * as tuiModule from '../../src/tui.js'

/** A host context on which any access is a failure of the test. */
function untouchable(accessed: string[]): unknown {
  return new Proxy(
    {},
    {
      get(_target, property) {
        accessed.push(String(property))
        throw new Error(`the v1 entry read ${String(property)}`)
      },
    },
  )
}

describe('the ./tui entry', () => {
  test('exports only a default with an id, a v1 tui function and a v2 setup', () => {
    expect(Object.keys(tuiModule)).toEqual(['default'])
    const entry = tuiModule.default
    expect(Object.keys(entry).sort()).toEqual(['id', 'setup', 'tui'])
    expect(entry.id).toBe('systematic')
    expect(typeof entry.tui).toBe('function')
    expect(typeof entry.setup).toBe('function')
  })

  test('the v1 tui function touches nothing: v1 shows its toasts from the server part', async () => {
    const accessed: string[] = []

    await tuiModule.default.tui(
      untouchable(accessed),
      untouchable(accessed),
      untouchable(accessed),
    )

    expect(accessed).toEqual([])
  })
})

interface FakeRoute {
  type: string
  sessionID?: string
  location?: { directory: string; workspaceID?: string }
}

/** The parts of a v2 TUI context the entry uses. */
function fakeContext() {
  const calls: unknown[][] = []
  const listeners = new Map<string, (event: unknown) => void>()
  const state = {
    route: { type: 'home' } as FakeRoute,
    location: undefined as FakeRoute['location'],
    sessions: {} as Record<string, unknown>,
    commands: [] as {
      id: string
      title: string
      palette: boolean
      slash: { name: string }
      run: () => void
    }[],
    mode: '',
    choice: undefined as number | undefined,
  }
  const context = {
    get location() {
      return state.location
    },
    client: {
      rpc: (definition: { id: string }) => ({
        diagnostics: async (input: unknown, options: unknown) => {
          calls.push(['pull', definition.id, input, options])
          return {
            epoch: 'e',
            location: (options as { location: unknown }).location,
            notices: [
              {
                key: 'k',
                seq: 1,
                noticeClass: 'fixable',
                line: 'systematic: a problem',
              },
            ],
            noticesNotKept: 0,
            lines: [{ seq: 1, line: 'systematic: a problem' }],
            linesDropped: 0,
          }
        },
      }),
    },
    data: {
      on(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler)
        return () => listeners.delete(type)
      },
      location: {
        default: () => ({ directory: '/default', extra: 'ignored' }),
      },
      session: { get: (id: string) => state.sessions[id] },
    },
    keymap: {
      layer(factory: () => { mode: string; commands: typeof state.commands }) {
        const layer = factory()
        state.mode = layer.mode
        state.commands = layer.commands
      },
    },
    ui: {
      router: { current: () => state.route },
      toast: { show: (toast: unknown) => calls.push(['toast', toast]) },
      dialog: {
        select: async (options: unknown) => {
          calls.push(['select', options])
          return state.choice
        },
        alert: async (options: unknown) => {
          calls.push(['alert', options])
        },
      },
    },
  }
  const pulls = () =>
    calls.filter((call) => call[0] === 'pull').map((call) => call[3])
  return { context, calls, listeners, state, pulls }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 5))

describe('the v2 setup of the ./tui entry', () => {
  async function start(context: unknown): Promise<() => void> {
    const stop = tuiModule.default.setup(context)
    await settle()
    if (stop === undefined) throw new Error('setup returned no cleanup')
    return stop
  }

  test('subscribes to the changed event and to connects, and pulls with the viewed location', async () => {
    const fake = fakeContext()

    const stop = await start(fake.context)

    expect([...fake.listeners.keys()].sort()).toEqual([
      'rpc.systematic.changed',
      'server.connected',
    ])
    expect(fake.calls[0]).toEqual([
      'pull',
      'systematic',
      null,
      { location: { directory: '/default' }, signal: expect.any(AbortSignal) },
    ])
    stop()
    expect(fake.listeners.size).toBe(0)
  })

  test('reads the project from the router: home, session and any other page', async () => {
    const fake = fakeContext()
    fake.state.sessions = {
      ses_1: { location: { directory: '/session', workspaceID: 'wrk_1' } },
    }
    fake.state.location = { directory: '/current' }
    const stop = await start(fake.context)

    for (const route of [
      { type: 'home', location: { directory: '/chosen' } },
      { type: 'session', sessionID: 'ses_1' },
      { type: 'session', sessionID: 'ses_unknown' },
      { type: 'plugin' },
    ]) {
      fake.state.route = route
      fake.listeners.get('server.connected')?.({})
      await settle()
    }

    const asked = fake
      .pulls()
      .slice(1)
      .map((options) => (options as { location: unknown }).location)
    expect(asked).toEqual([
      { directory: '/chosen' },
      { directory: '/session', workspaceID: 'wrk_1' },
      { directory: '/current' },
      { directory: '/current' },
    ])
    stop()
  })

  test('filters changed events by the location they carry', async () => {
    const fake = fakeContext()
    const stop = await start(fake.context)
    const changed = fake.listeners.get('rpc.systematic.changed')

    changed?.({ location: { directory: '/elsewhere' } })
    await settle()
    expect(fake.pulls()).toHaveLength(1)
    changed?.({ location: { directory: '/default' } })
    await settle()

    expect(fake.pulls()).toHaveLength(2)
    stop()
  })

  test('registers /systematic-diagnostics for slash and palette, showing the list then the full line', async () => {
    const fake = fakeContext()
    fake.state.choice = 0
    const stop = await start(fake.context)

    expect(fake.state.mode).toBe('global')
    expect(fake.state.commands).toMatchObject([
      {
        id: 'systematic.diagnostics',
        title: 'Systematic: diagnostics',
        palette: true,
        slash: { name: 'systematic-diagnostics' },
      },
    ])
    fake.state.commands[0]?.run()
    await settle()

    const shown = fake.calls.filter((call) => call[0] !== 'pull')
    expect(shown).toEqual([
      [
        'select',
        {
          title: 'Systematic diagnostics',
          options: [
            { title: 'a problem', value: 0, category: 'Problems' },
            {
              title: 'a problem',
              value: 1,
              category: 'Recent lines, newest first',
            },
          ],
        },
      ],
      ['alert', { title: 'Systematic', message: 'systematic: a problem' }],
    ])
    stop()
  })

  test.each([
    ['nothing', {}],
    ['nothing usable', undefined],
  ])('a context with %s neither throws nor rejects', async (_name, context) => {
    const stop = tuiModule.default.setup(context)
    await settle()

    expect(() => stop?.()).not.toThrow()
  })
})
