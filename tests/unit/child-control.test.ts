import { describe, expect, test } from 'bun:test'
import {
  CHILD_CANCEL_TOOL,
  CHILD_CONTROL_REFUSAL,
  CHILD_CONTROL_RESULT,
  CHILD_MESSAGE_TOOL,
  CHILD_STATUS_TOOL,
  type ChildPort,
  type ChildState,
  createChildControl,
  createChildControlV1Tools,
  createChildControlV2Tools,
  createResumeGuard,
  createV1ChildPort,
  createV2ChildPort,
  type Lookup,
  MAX_CHILD_MESSAGE_CHARS,
  readV2State,
  type V1ChildClient,
  type V2ChildSession,
} from '../../src/lib/child-control.js'

const CALLER = 'ses_caller0000000000000001'
const CHILD = 'ses_child00000000000000001'
const OTHER = 'ses_other00000000000000001'
const GRAND = 'ses_grand00000000000000001'

const RUNNING: ChildState = { label: 'busy', phase: 'running' }
const IDLE: ChildState = { label: 'idle', phase: 'settled' }

interface FakePort extends ChildPort {
  calls: string[]
  setState(state: ChildState | Error): void
}

/** A port over a small session table: id -> parent. */
function fakePort(
  sessions: Record<string, string | undefined> = { [CHILD]: CALLER },
  overrides: Partial<ChildPort> = {},
): FakePort {
  const calls: string[] = []
  let state: ChildState | Error = RUNNING
  const port: FakePort = {
    calls,
    setState(next) {
      state = next
    },
    async lookup(id): Promise<Lookup> {
      calls.push(`lookup:${id}`)
      return Object.hasOwn(sessions, id)
        ? { kind: 'found', parentID: sessions[id] }
        : { kind: 'absent' }
    },
    async state(id) {
      calls.push(`state:${id}`)
      if (state instanceof Error) throw state
      return state
    },
    async deliver(id, text) {
      calls.push(`deliver:${id}:${text}`)
      return 'stored'
    },
    async stop(id) {
      calls.push(`stop:${id}`)
      return { accepted: true }
    },
    ...overrides,
  }
  return port
}

function control(port: ChildPort, deadlineMs = 200) {
  return createChildControl({ port, deadlineMs, settleDelaysMs: [0, 0, 0] })
}

const NEVER = (): Promise<never> => new Promise(() => {})

describe('ownership: one fixed refusal for every child the caller may not control', () => {
  const idCases: [string, unknown][] = [
    ['an id of another session', OTHER],
    ['a grandchild', GRAND],
    ['an unknown, well-formed id', 'ses_0000000000000000000000000'],
    ['an empty id', ''],
    ['a malformed id', 'not-a-session'],
    ['the bare prefix', 'ses_'],
    ['an id with a space', 'ses_abc def'],
    ['an id with a newline', 'ses_abc\nrefuse'],
    ['an id carrying a path', 'ses_../../x'],
    ['an over-long id', `ses_${'a'.repeat(200)}`],
    ['a number', 7],
    ['an object', { id: CHILD }],
    ['null', null],
    ['undefined', undefined],
  ]
  const sessions = {
    [CHILD]: CALLER,
    [OTHER]: 'ses_someoneelse00000000001',
    [GRAND]: CHILD,
  }

  test.each(idCases)(
    '%s gets the refusal from message, status and cancel',
    async (_name, id) => {
      const port = fakePort(sessions)
      const c = control(port)
      expect(await c.message(CALLER, id, 'hello')).toBe(CHILD_CONTROL_REFUSAL)
      expect(await c.status(CALLER, id)).toBe(CHILD_CONTROL_REFUSAL)
      expect(await c.cancel(CALLER, id)).toBe(CHILD_CONTROL_REFUSAL)
      expect(port.calls.some((call) => /^(deliver|stop):/.test(call))).toBe(
        false,
      )
    },
  )

  test.each(idCases)(
    '%s refuses a resume with the same text',
    async (_name, id) => {
      const c = control(fakePort(sessions))
      if (id === undefined || id === null || id === '') return
      await expect(c.assertResumable(CALLER, id)).rejects.toThrow(
        CHILD_CONTROL_REFUSAL,
      )
    },
  )

  test('the refusal names no session and no id', () => {
    expect(CHILD_CONTROL_REFUSAL).not.toMatch(/ses_/)
    expect(CHILD_CONTROL_REFUSAL).toMatch(/not a child/)
  })

  test('a missing or empty caller is refused, even for a real child', async () => {
    const c = control(fakePort())
    for (const caller of [undefined, null, '', 5]) {
      expect(await c.status(caller, CHILD)).toBe(CHILD_CONTROL_REFUSAL)
    }
  })

  test("a session whose parent is unset, or is the child itself, is not the caller's child", async () => {
    const c = control(fakePort({ [CHILD]: undefined, [CALLER]: undefined }))
    expect(await c.status(CALLER, CHILD)).toBe(CHILD_CONTROL_REFUSAL)
    expect(await c.status(CALLER, CALLER)).toBe(CHILD_CONTROL_REFUSAL)
  })

  test('a failed lookup and a lookup that throws are never allowed, and say ownership could not be verified, not that the id is foreign', async () => {
    const failed = control(
      fakePort({}, { lookup: async () => ({ kind: 'failed' }) }),
    )
    const thrown = control(
      fakePort(
        {},
        {
          lookup: async () => {
            throw new Error('transport down')
          },
        },
      ),
    )
    for (const c of [failed, thrown]) {
      const answers = [
        await c.status(CALLER, CHILD),
        await c.message(CALLER, CHILD, 'x'),
        await c.cancel(CALLER, CHILD),
      ]
      for (const answer of answers) {
        expect(answer).toContain('could not be verified')
        expect(answer).toContain('Retry')
        expect(answer).not.toBe(CHILD_CONTROL_REFUSAL)
        expect(answer).not.toMatch(/ses_/)
      }
      await expect(c.assertResumable(CALLER, CHILD)).rejects.toThrow(
        'could not be verified',
      )
    }
  })

  test('a lookup that fails once and then answers lets the same call through on retry', async () => {
    let lookups = 0
    const c = control(
      fakePort(
        { [CHILD]: CALLER },
        {
          lookup: async (): Promise<Lookup> => {
            lookups += 1
            return lookups === 1
              ? { kind: 'failed' }
              : { kind: 'found', parentID: CALLER }
          },
        },
      ),
    )
    expect(await c.status(CALLER, CHILD)).toContain('could not be verified')
    expect(await c.status(CALLER, CHILD)).toStartWith('Status:')
  })

  test('a confirmed foreign or unknown child still gets the final refusal, never the retry text', async () => {
    const c = control(fakePort({ [OTHER]: 'ses_someoneelse00000000001' }))
    for (const id of [OTHER, 'ses_0000000000000000000000000']) {
      const answer = await c.status(CALLER, id)
      expect(answer).toBe(CHILD_CONTROL_REFUSAL)
      expect(answer).not.toContain('Retry')
    }
  })

  test('a lookup that never answers is unverified at the deadline, and its signal aborts', async () => {
    let seen: AbortSignal | undefined
    const c = control(
      fakePort(
        {},
        {
          lookup: (_id, signal) => {
            seen = signal
            return NEVER()
          },
        },
      ),
      30,
    )
    const started = Date.now()
    expect(await c.status(CALLER, CHILD)).toContain('could not be verified')
    expect(Date.now() - started).toBeLessThan(500)
    expect(seen?.aborted).toBe(true)
  })

  test('the lookup is fresh on every call: a child that gets a new parent is refused at once', async () => {
    const sessions: Record<string, string | undefined> = { [CHILD]: CALLER }
    const c = control(fakePort(sessions))
    expect(await c.status(CALLER, CHILD)).toStartWith('Status:')
    sessions[CHILD] = OTHER
    expect(await c.status(CALLER, CHILD)).toBe(CHILD_CONTROL_REFUSAL)
  })

  test('a child verified for one caller is not owned by another', async () => {
    const c = control(fakePort({ [CHILD]: CALLER }))
    expect(await c.status(CALLER, CHILD)).toStartWith('Status:')
    expect(await c.status(OTHER, CHILD)).toBe(CHILD_CONTROL_REFUSAL)
  })
})

describe('resume ownership (v1 task_id)', () => {
  test('no task_id is a new dispatch and asks the host nothing', async () => {
    const port = fakePort()
    const c = control(port)
    for (const id of [undefined, null, '']) {
      await c.assertResumable(CALLER, id)
    }
    expect(port.calls).toEqual([])
  })

  test('a direct child resumes', async () => {
    await control(fakePort()).assertResumable(CALLER, CHILD)
  })

  test('the guard refuses only `task` calls that name a task_id, and reads the caller from the hook input', async () => {
    const port = fakePort({
      [CHILD]: CALLER,
      [OTHER]: 'ses_x0000000000000000001',
    })
    const guard = createResumeGuard(control(port))
    const hookInput = (tool: string, sessionID: unknown) => ({
      tool,
      sessionID,
      callID: 'call_1',
    })
    await guard(hookInput('task', CALLER), { args: {} })
    await guard(hookInput('task', CALLER), { args: { task_id: CHILD } })
    await guard(hookInput('read', CALLER), { args: { task_id: OTHER } })
    await expect(
      guard(hookInput('task', CALLER), { args: { task_id: OTHER } }),
    ).rejects.toThrow(CHILD_CONTROL_REFUSAL)
    await expect(
      guard(hookInput('task', 'ses_stranger00000000001'), {
        args: { task_id: CHILD },
      }),
    ).rejects.toThrow(CHILD_CONTROL_REFUSAL)
    await expect(
      guard(hookInput('task', CALLER), {
        args: { task_id: 'ses_0000000000000000000000000' },
      }),
    ).rejects.toThrow(CHILD_CONTROL_REFUSAL)
    await expect(
      guard(hookInput('task', CALLER), { args: { task_id: 12 } }),
    ).rejects.toThrow(CHILD_CONTROL_REFUSAL)
  })

  test('the guard ignores a model-supplied caller in the arguments', async () => {
    const guard = createResumeGuard(control(fakePort({ [CHILD]: CALLER })))
    await expect(
      guard(
        { tool: 'task', sessionID: 'ses_stranger00000000001', callID: 'c' },
        { args: { task_id: CHILD, sessionID: CALLER, caller: CALLER } },
      ),
    ).rejects.toThrow(CHILD_CONTROL_REFUSAL)
  })

  test('the guard tolerates hook shapes it does not know', async () => {
    const guard = createResumeGuard(control(fakePort()))
    for (const input of [undefined, null, 3, {}, { tool: 'task' }]) {
      await guard(input, undefined)
      await guard(input, { args: undefined })
    }
  })
})

describe('message', () => {
  test('a running child gets the text once and the result says stored, consumption unconfirmed', async () => {
    const port = fakePort()
    const result = await control(port).message(
      CALLER,
      CHILD,
      'use the other file',
    )
    expect(result).toContain('stored, consumption unconfirmed')
    expect(port.calls.filter((call) => call.startsWith('deliver:'))).toEqual([
      `deliver:${CHILD}:use the other file`,
    ])
  })

  test.each([
    ['idle', IDLE],
    ['finished', { label: 'finished', phase: 'settled' }],
    ['interrupted', { label: 'interrupted', phase: 'settled' }],
  ] as const)(
    'a %s child is refused, and nothing is sent',
    async (_name, state) => {
      const port = fakePort()
      port.setState(state)
      const result = await control(port).message(CALLER, CHILD, 'late note')
      expect(result).toContain(CHILD_CONTROL_RESULT.notSent)
      expect(result).toContain('not running')
      expect(result).toContain('Continue a finished child')
      expect(port.calls.some((call) => call.startsWith('deliver:'))).toBe(false)
    },
  )

  test('a retrying child counts as running', async () => {
    const port = fakePort()
    port.setState({ label: 'retry', phase: 'running' })
    expect(await control(port).message(CALLER, CHILD, 'x')).toContain('stored')
  })

  test('an unreadable state sends nothing', async () => {
    const port = fakePort()
    port.setState(new Error('status down'))
    const result = await control(port).message(CALLER, CHILD, 'x')
    expect(result).toContain(CHILD_CONTROL_RESULT.notSent)
    expect(port.calls.some((call) => call.startsWith('deliver:'))).toBe(false)
  })

  test.each([
    [
      'throws',
      async () => {
        throw new Error('socket hang up')
      },
    ],
    ['never answers', NEVER],
  ])(
    'a write that %s is reported uncertain and attempted exactly once',
    async (_name, deliver) => {
      const port = fakePort(
        { [CHILD]: CALLER },
        { deliver: deliver as ChildPort['deliver'] },
      )
      let attempts = 0
      const counting: ChildPort = {
        ...port,
        deliver: (...args) => {
          attempts += 1
          return (deliver as ChildPort['deliver'])(...args)
        },
      }
      const c = control(counting, 40)
      const result = await c.message(CALLER, CHILD, 'x')
      expect(result).toContain('outcome uncertain, not resent')
      expect(attempts).toBe(1)
      // A second call is a new, deliberate send; the core never repeats the first.
      expect(attempts).toBe(1)
    },
  )

  test('a host refusal and an unreadable agent are not-sent, not uncertain', async () => {
    for (const outcome of ['rejected', 'unreadable'] as const) {
      const port = fakePort(
        { [CHILD]: CALLER },
        { deliver: async () => outcome },
      )
      const result = await control(port).message(CALLER, CHILD, 'x')
      expect(result).toContain(CHILD_CONTROL_RESULT.notSent)
      expect(result).not.toContain('uncertain')
    }
  })

  test('an empty, blank, non-string or over-long text is refused before any host call', async () => {
    const port = fakePort()
    const c = control(port)
    for (const text of [
      '',
      '   ',
      undefined,
      5,
      'x'.repeat(MAX_CHILD_MESSAGE_CHARS + 1),
    ]) {
      expect(await c.message(CALLER, CHILD, text)).toContain(
        CHILD_CONTROL_RESULT.notSent,
      )
    }
    expect(port.calls).toEqual([])
  })

  test('a finish-and-resume race never produces a second write', async () => {
    const port = fakePort()
    let attempts = 0
    const racing: ChildPort = {
      ...port,
      async deliver() {
        attempts += 1
        // The child finished between the state read and the write.
        port.setState(IDLE)
        return 'stored'
      },
    }
    const result = await control(racing).message(CALLER, CHILD, 'x')
    expect(result).toContain('stored, consumption unconfirmed')
    expect(attempts).toBe(1)
  })

  test('a deleted child that was owned is reported gone and nothing is sent', async () => {
    const sessions: Record<string, string | undefined> = { [CHILD]: CALLER }
    const port = fakePort(sessions)
    const c = control(port)
    await c.status(CALLER, CHILD)
    delete sessions[CHILD]
    const result = await c.message(CALLER, CHILD, 'x')
    expect(result).toContain('no longer exists')
    expect(port.calls.some((call) => call.startsWith('deliver:'))).toBe(false)
  })
})

describe('status', () => {
  test('words the host state and says nothing else', async () => {
    const port = fakePort()
    expect(await control(port).status(CALLER, CHILD)).toBe('Status: busy.')
    port.setState({ label: 'retry', phase: 'running', note: 'attempt 2' })
    expect(await control(port).status(CALLER, CHILD)).toBe(
      'Status: retry (attempt 2).',
    )
    port.setState(IDLE)
    expect(await control(port).status(CALLER, CHILD)).toBe('Status: idle.')
  })

  test('a child that was verified and then deleted reads gone; one never verified is refused', async () => {
    const sessions: Record<string, string | undefined> = { [CHILD]: CALLER }
    const c = control(fakePort(sessions))
    await c.status(CALLER, CHILD)
    delete sessions[CHILD]
    expect(await c.status(CALLER, CHILD)).toContain('gone')
    expect(await control(fakePort({})).status(CALLER, CHILD)).toBe(
      CHILD_CONTROL_REFUSAL,
    )
  })

  test('a state the host does not answer is unknown, not a guess', async () => {
    const port = fakePort()
    port.setState(new Error('down'))
    expect(await control(port).status(CALLER, CHILD)).toContain('unknown')
  })
})

describe('cancel', () => {
  test('an abort the host accepted, followed by a settled child, reads confirmed', async () => {
    const port = fakePort()
    let stopped = false
    const c = control({
      ...port,
      async stop(id, signal) {
        stopped = true
        port.setState(IDLE)
        return port.stop(id, signal)
      },
    })
    const result = await c.cancel(CALLER, CHILD)
    expect(stopped).toBe(true)
    expect(result).toContain('abort accepted, stop confirmed')
  })

  test('an abort the host accepted while the child still reads busy says stop unconfirmed (stubbed client)', async () => {
    const port = fakePort()
    const result = await control(port).cancel(CALLER, CHILD)
    expect(result).toContain('abort accepted, stop unconfirmed')
    expect(result).not.toContain('stop confirmed')
  })

  test('a child that is not running is not aborted', async () => {
    const port = fakePort()
    port.setState(IDLE)
    const result = await control(port).cancel(CALLER, CHILD)
    expect(result).toContain('nothing to cancel')
    expect(port.calls.some((call) => call.startsWith('stop:'))).toBe(false)
  })

  test.each([
    [
      'throws',
      async () => {
        throw new Error('boom')
      },
    ],
    ['is refused by the host', async () => ({ accepted: false })],
    ['never answers', NEVER],
  ])(
    'an abort that %s is reported uncertain and not confirmed',
    async (_name, stop) => {
      const port = fakePort(
        { [CHILD]: CALLER },
        { stop: stop as ChildPort['stop'] },
      )
      const result = await control(port, 40).cancel(CALLER, CHILD)
      expect(result).toContain('abort outcome uncertain, stop unconfirmed')
    },
  )

  test('the stop note, such as a permission request left standing, is carried through', async () => {
    const port = fakePort()
    const result = await control({
      ...port,
      async stop() {
        port.setState(IDLE)
        return {
          accepted: true,
          note: '1 pending permission request(s) could not be rejected.',
        }
      },
    }).cancel(CALLER, CHILD)
    expect(result).toContain('stop confirmed')
    expect(result).toContain('could not be rejected')
  })

  describe('the abort, the approval cleanup and the stop check are reported apart', () => {
    function withCleanup(
      clearPending: NonNullable<ChildPort['clearPending']>,
    ): { port: ChildPort } {
      const base = fakePort()
      const port: ChildPort = {
        ...base,
        async stop() {
          base.setState(IDLE)
          return { accepted: true }
        },
        clearPending,
      }
      return { port }
    }

    test('an accepted abort stays accepted and confirmed when the cleanup outruns its deadline, and the result says the cleanup timed out', async () => {
      const { port } = withCleanup(NEVER)
      const result = await control(port, 40).cancel(CALLER, CHILD)
      expect(result).toContain('abort accepted, stop confirmed')
      expect(result).not.toContain('outcome uncertain')
      expect(result).toContain('cleanup timed out')
    })

    test('a cleanup that throws is reported failed beside the accepted abort and the confirmed stop', async () => {
      const { port } = withCleanup(async () => {
        throw new Error('boom')
      })
      const result = await control(port).cancel(CALLER, CHILD)
      expect(result).toContain('abort accepted, stop confirmed')
      expect(result).toContain('cleanup failed')
    })

    test('a cleanup that finishes says nothing extra', async () => {
      const { port } = withCleanup(async () => ({}))
      const result = await control(port).cancel(CALLER, CHILD)
      expect(result).toBe(
        'Cancel: abort accepted, stop confirmed (the child reads idle).',
      )
    })

    test('a cleanup note, such as a request that could not be rejected, is carried through', async () => {
      const { port } = withCleanup(async () => ({
        note: '1 pending permission request(s) could not be rejected.',
      }))
      const result = await control(port).cancel(CALLER, CHILD)
      expect(result).toContain('stop confirmed')
      expect(result).toContain('could not be rejected')
    })

    test('an abort the host did not accept is uncertain and the cleanup is not attempted', async () => {
      const calls: string[] = []
      const base = fakePort()
      const port: ChildPort = {
        ...base,
        async stop() {
          return { accepted: false }
        },
        async clearPending() {
          calls.push('clear')
          return {}
        },
      }
      const result = await control(port).cancel(CALLER, CHILD)
      expect(result).toContain('abort outcome uncertain')
      expect(calls).toEqual([])
    })

    test('an accepted abort with a cleanup that timed out still reports the stop as unconfirmed when the child never settles', async () => {
      const base = fakePort()
      const port: ChildPort = {
        ...base,
        async stop() {
          return { accepted: true }
        },
        clearPending: NEVER,
      }
      const result = await control(port, 40).cancel(CALLER, CHILD)
      expect(result).toContain('abort accepted, stop unconfirmed')
      expect(result).toContain('cleanup timed out')
    })
  })

  test('the state is re-read until the child settles, within the waits', async () => {
    const port = fakePort()
    let reads = 0
    const c = control({
      ...port,
      async stop() {
        return { accepted: true }
      },
      async state() {
        reads += 1
        return reads >= 3 ? IDLE : RUNNING
      },
    })
    const result = await c.cancel(CALLER, CHILD)
    expect(result).toContain('stop confirmed')
    // One read before the abort, then reads after it until idle.
    expect(reads).toBe(3)
  })
})

describe('the tool surface', () => {
  test('v1: three tools, id and text only, caller from the context', async () => {
    const port = fakePort()
    const tools = createChildControlV1Tools(control(port))
    expect(Object.keys(tools).sort()).toEqual(
      [CHILD_CANCEL_TOOL, CHILD_MESSAGE_TOOL, CHILD_STATUS_TOOL].sort(),
    )
    expect(Object.keys(tools[CHILD_STATUS_TOOL].args)).toEqual(['task_id'])
    expect(Object.keys(tools[CHILD_CANCEL_TOOL].args)).toEqual(['task_id'])
    expect(Object.keys(tools[CHILD_MESSAGE_TOOL].args).sort()).toEqual([
      'message',
      'task_id',
    ])

    const context = { sessionID: CALLER } as never
    expect(
      await tools[CHILD_STATUS_TOOL].execute({ task_id: CHILD }, context),
    ).toBe('Status: busy.')
    // A model-supplied caller is not an argument, and is ignored if sent.
    const forged = { task_id: CHILD, sessionID: OTHER, caller: OTHER } as never
    expect(
      await tools[CHILD_STATUS_TOOL].execute(forged, {
        sessionID: OTHER,
      } as never),
    ).toBe(CHILD_CONTROL_REFUSAL)
    expect(
      await tools[CHILD_MESSAGE_TOOL].execute(
        { task_id: CHILD, message: 'hi' },
        context,
      ),
    ).toContain('stored, consumption unconfirmed')
  })

  test('v2: three tools out of Code Mode, strict schemas with only the id and text', async () => {
    const port = fakePort()
    const tools = createChildControlV2Tools(control(port))
    expect(tools.map((tool) => tool.name).sort()).toEqual(
      [CHILD_CANCEL_TOOL, CHILD_MESSAGE_TOOL, CHILD_STATUS_TOOL].sort(),
    )
    for (const tool of tools) {
      expect(tool.options).toEqual({ codemode: false })
      expect(tool.input.additionalProperties).toBe(false)
      expect(tool.input.properties).toHaveProperty('sessionID')
      expect(tool.input.properties).not.toHaveProperty('caller')
    }
    const message = tools.find((tool) => tool.name === CHILD_MESSAGE_TOOL)
    expect(Object.keys(message?.input.properties ?? {}).sort()).toEqual([
      'message',
      'sessionID',
    ])
    const status = tools.find((tool) => tool.name === CHILD_STATUS_TOOL)
    const context = {
      sessionID: CALLER,
      agent: 'orchestrator',
      messageID: 'm',
      id: 'c',
      progress: async () => {},
    }
    expect(
      (await status?.execute({ sessionID: CHILD }, context))?.content,
    ).toBe('Status: busy.')
    expect(
      (
        await status?.execute(
          { sessionID: CHILD },
          { ...context, sessionID: OTHER },
        )
      )?.content,
    ).toBe(CHILD_CONTROL_REFUSAL)
  })
})

// ── v1 port ──────────────────────────────────────────────────────────────────

interface V1Stub {
  client: V1ChildClient
  calls: { method: string; args: unknown }[]
  raw: {
    gets: string[]
    posts: { url: string; path: unknown; body: unknown }[]
  }
}

function v1Stub(
  options: {
    session?: unknown
    statusMap?: unknown
    messages?: unknown
    prompt?: unknown
    abort?: unknown
    pending?: unknown
    withRaw?: boolean
    reply?: unknown
  } = {},
): V1Stub {
  const calls: V1Stub['calls'] = []
  const raw: V1Stub['raw'] = { gets: [], posts: [] }
  // As on the host, an answered request is no longer pending.
  const answered = new Set<unknown>()
  const settle = async (name: string, args: unknown, value: unknown) => {
    calls.push({ method: name, args })
    if (value instanceof Error) throw value
    return value
  }
  const client = {
    session: {
      get: (args: unknown) => settle('get', args, options.session),
      status: (args: unknown) => settle('status', args, options.statusMap),
      messages: (args: unknown) => settle('messages', args, options.messages),
      prompt: (args: unknown) =>
        settle('prompt', args, options.prompt ?? { data: {} }),
      abort: (args: unknown) =>
        settle('abort', args, options.abort ?? { data: true }),
    },
    ...(options.withRaw !== false && {
      _client: {
        get: async (args: { url: string }) => {
          raw.gets.push(args.url)
          const pending = (options.pending ?? { data: [] }) as {
            data?: unknown
          }
          return Array.isArray(pending.data)
            ? { data: pending.data.filter((entry) => !answered.has(entry.id)) }
            : pending
        },
        post: async (args: { url: string; path: unknown; body: unknown }) => {
          raw.posts.push({ url: args.url, path: args.path, body: args.body })
          const reply = (options.reply ?? { data: true }) as { error?: unknown }
          if (reply.error === undefined) {
            answered.add((args.path as { requestID: string }).requestID)
          }
          return reply
        },
      },
    }),
  } as unknown as V1ChildClient
  return { client, calls, raw }
}

const signal = new AbortController().signal

describe('v1 port', () => {
  test('lookup: found with a parent, found without, absent on 404, failed on anything else', async () => {
    const found = createV1ChildPort(
      v1Stub({ session: { data: { id: CHILD, parentID: CALLER } } }).client,
    )
    expect(await found.lookup(CHILD, signal)).toEqual({
      kind: 'found',
      parentID: CALLER,
    })
    const orphan = createV1ChildPort(
      v1Stub({ session: { data: { id: CHILD } } }).client,
    )
    expect(await orphan.lookup(CHILD, signal)).toEqual({
      kind: 'found',
      parentID: undefined,
    })
    const gone = createV1ChildPort(
      v1Stub({
        session: {
          data: undefined,
          error: { name: 'NotFoundError' },
          response: { status: 404 },
        },
      }).client,
    )
    expect(await gone.lookup(CHILD, signal)).toEqual({ kind: 'absent' })
    for (const session of [
      { data: { id: OTHER, parentID: CALLER } },
      { data: undefined, error: {}, response: { status: 500 } },
      {},
      undefined,
    ]) {
      expect(
        await createV1ChildPort(v1Stub({ session }).client).lookup(
          CHILD,
          signal,
        ),
      ).toEqual({ kind: 'failed' })
    }
    await expect(
      createV1ChildPort(v1Stub({ session: new Error('down') }).client).lookup(
        CHILD,
        signal,
      ),
    ).rejects.toThrow('down')
  })

  test('state: busy and retry are running; an absent entry reads idle for a known session', async () => {
    const map = {
      data: {
        [CHILD]: { type: 'busy' },
        [OTHER]: { type: 'retry', attempt: 3, message: 'x', next: 1 },
      },
    }
    const port = createV1ChildPort(v1Stub({ statusMap: map }).client)
    expect(await port.state(CHILD, signal)).toEqual({
      label: 'busy',
      phase: 'running',
    })
    expect(await port.state(OTHER, signal)).toEqual({
      label: 'retry',
      phase: 'running',
      note: 'attempt 3',
    })
    expect(await port.state(GRAND, signal)).toEqual({
      label: 'idle',
      phase: 'settled',
      absent: true,
    })
    await expect(
      createV1ChildPort(v1Stub({ statusMap: { error: {} } }).client).state(
        CHILD,
        signal,
      ),
    ).rejects.toThrow()
  })

  const assistant = (extra: Record<string, unknown> = {}) => ({
    info: {
      role: 'assistant',
      providerID: 'prov',
      modelID: 'mod',
      mode: 'explorer',
      ...extra,
    },
  })

  test('state: a recognized idle entry reads idle, and an omitted entry reads idle', async () => {
    const port = createV1ChildPort(
      v1Stub({ statusMap: { data: { [CHILD]: { type: 'idle' } } } }).client,
    )
    expect(await port.state(CHILD, signal)).toEqual({
      label: 'idle',
      phase: 'settled',
    })
    expect(await port.state(OTHER, signal)).toEqual({
      label: 'idle',
      phase: 'settled',
      absent: true,
    })
  })

  // v1 lists no status entry for an idle child, nor for one it has not started,
  // and drops an abort sent before it has started the child. The cases that wait
  // on the status watch are in `tests/process/child-control-watch.test.ts`.
  describe('cancel on a child with no status entry', () => {
    const owned = { data: { id: CHILD, parentID: CALLER } }
    const omitted = (extra: Parameters<typeof v1Stub>[0] = {}) =>
      v1Stub({ session: owned, statusMap: { data: {} }, ...extra })
    const aborts = (stub: V1Stub) =>
      stub.calls.filter((call) => call.method === 'abort').length

    test('the abort is sent, and a child never seen running is not called stopped', async () => {
      const stub = omitted()
      expect(
        await control(createV1ChildPort(stub.client)).cancel(CALLER, CHILD),
      ).toBe(
        'Cancel: the child is not running, so there is nothing to cancel. (idle) An abort was sent in case it had not started yet.',
      )
      expect(aborts(stub)).toBe(1)
      expect(stub.calls.some((call) => call.method === 'messages')).toBe(false)
    })

    test.each([
      ['rejects', new Error('boom')],
      ['is refused by the host', { error: {} }],
    ])(
      'a first abort that %s is uncertain, and still rejects the stranded permission request',
      async (_name, abort) => {
        const stub = omitted({
          abort,
          pending: { data: [{ id: 'per_stuck', sessionID: CHILD }] },
        })
        expect(
          await control(createV1ChildPort(stub.client)).cancel(CALLER, CHILD),
        ).toBe('Cancel: abort outcome uncertain, stop unconfirmed.')
        expect(stub.raw.posts.map((post) => post.path)).toEqual([
          { requestID: 'per_stuck' },
        ])
      },
    )

    test.each([
      ['reply is lost', new Error('boom')],
      ['is accepted', { data: true }],
    ])(
      'a cleanup that fails both times when the first abort %s is said once',
      async (_name, abort) => {
        const stub = omitted({
          abort,
          pending: { error: {}, response: { status: 500 } },
        })
        const result = await control(createV1ChildPort(stub.client)).cancel(
          CALLER,
          CHILD,
        )
        expect(stub.raw.gets).toHaveLength(2)
        expect(result.match(/could not be listed/g)).toHaveLength(1)
      },
    )

    test('a first abort whose reply is lost is sent again when the child then reads busy', async () => {
      let reads = 0
      const stub = omitted({ abort: new Error('boom') })
      const client = {
        ...stub.client,
        session: {
          ...stub.client.session,
          status: async () => {
            reads += 1
            return { data: reads === 1 ? {} : { [CHILD]: { type: 'busy' } } }
          },
        },
      } as V1ChildClient
      expect(
        await control(createV1ChildPort(client)).cancel(CALLER, CHILD),
      ).toBe('Cancel: abort outcome uncertain, stop unconfirmed.')
      expect(aborts(stub)).toBe(2)
    })

    test('an abort sent as the window closes is followed by one more read', async () => {
      let reads = 0
      const stub = omitted()
      const client = {
        ...stub.client,
        session: {
          ...stub.client.session,
          status: async () => {
            reads += 1
            return { data: reads === 2 ? { [CHILD]: { type: 'busy' } } : {} }
          },
        },
      } as V1ChildClient
      expect(
        await control(createV1ChildPort(client)).cancel(CALLER, CHILD),
      ).toBe('Cancel: abort accepted, stop confirmed (the child reads idle).')
      expect(reads).toBe(3)
    })

    test('an explicit refusal on the first abort stops further aborts', async () => {
      let reads = 0
      const stub = omitted({ abort: { error: {} } })
      const client = {
        ...stub.client,
        session: {
          ...stub.client.session,
          status: async () => {
            reads += 1
            if (reads === 1) return { data: {} }
            // The refusal has arrived by the time the child reads busy.
            await Bun.sleep(1)
            return { data: { [CHILD]: { type: 'busy' } } }
          },
        },
      } as V1ChildClient
      expect(
        await control(createV1ChildPort(client)).cancel(CALLER, CHILD),
      ).toBe('Cancel: abort outcome uncertain, stop unconfirmed.')
      expect(aborts(stub)).toBe(1)
    })

    test('a cleanup that fails after a refused abort is named beside it', async () => {
      const stub = omitted({
        abort: { error: {} },
        pending: { error: {}, response: { status: 500 } },
      })
      expect(
        await control(createV1ChildPort(stub.client)).cancel(CALLER, CHILD),
      ).toBe(
        'Cancel: abort outcome uncertain, stop unconfirmed. Pending permission requests could not be listed.',
      )
    })

    test('a failed abort of a child that read busy runs no cleanup', async () => {
      const stub = omitted({
        statusMap: { data: { [CHILD]: { type: 'busy' } } },
        abort: new Error('boom'),
        pending: { data: [{ id: 'per_stuck', sessionID: CHILD }] },
      })
      expect(
        await control(createV1ChildPort(stub.client)).cancel(CALLER, CHILD),
      ).toBe('Cancel: abort outcome uncertain, stop unconfirmed.')
      expect(stub.raw.gets).toEqual([])
    })

    test('a listed idle entry has nothing to cancel and sends no abort', async () => {
      const stub = omitted({
        statusMap: { data: { [CHILD]: { type: 'idle' } } },
      })
      expect(
        await control(createV1ChildPort(stub.client)).cancel(CALLER, CHILD),
      ).toBe(
        'Cancel: the child is not running, so there is nothing to cancel. (idle)',
      )
      expect(aborts(stub)).toBe(0)
    })

    test('status and message still read a missing entry as idle', async () => {
      const stub = omitted()
      const c = control(createV1ChildPort(stub.client))
      expect(await c.status(CALLER, CHILD)).toBe('Status: idle.')
      expect(await c.message(CALLER, CHILD, 'x')).toContain(
        'The child is not running (idle).',
      )
      expect(aborts(stub)).toBe(0)
    })

    test('a child already busy at the first read is aborted once', async () => {
      const stub = omitted({
        statusMap: { data: { [CHILD]: { type: 'busy' } } },
      })
      await control(createV1ChildPort(stub.client)).cancel(CALLER, CHILD)
      expect(aborts(stub)).toBe(1)
    })
  })

  test.each([
    ['an entry that is not an object', 'busy'],
    ['a null entry', null],
    ['an array', ['busy']],
    ['an entry with no type', {}],
    ['an unrecognized type', { type: 'compacting' }],
    ['a type that is not text', { type: 7 }],
  ])('state: %s is unknown, not idle', async (_name, entry) => {
    const port = createV1ChildPort(
      v1Stub({ statusMap: { data: { [CHILD]: entry } } }).client,
    )
    const state = await port.state(CHILD, signal)
    expect(state.phase).toBe('unknown')
    expect(state.label).toBe('unknown')
  })

  test('cancel still interrupts a child whose status entry is unrecognized, and does not confirm the stop', async () => {
    const stub = v1Stub({
      session: { data: { id: CHILD, parentID: CALLER } },
      statusMap: { data: { [CHILD]: { type: 'compacting' } } },
    })
    const result = await control(createV1ChildPort(stub.client)).cancel(
      CALLER,
      CHILD,
    )
    expect(stub.calls.some((call) => call.method === 'abort')).toBe(true)
    expect(result).toContain('abort accepted, stop unconfirmed')
    expect(result).not.toContain('stop confirmed')
    expect(result).not.toContain('nothing to cancel')
  })

  test("deliver: passes the child's agent and model from its latest assistant message, with noReply", async () => {
    const stub = v1Stub({
      messages: {
        data: [
          assistant({ mode: 'old-agent', modelID: 'old' }),
          { info: { role: 'user' } },
          assistant(),
        ],
      },
    })
    const outcome = await createV1ChildPort(stub.client).deliver(
      CHILD,
      'steer',
      signal,
    )
    expect(outcome).toBe('stored')
    const prompt = stub.calls.find((call) => call.method === 'prompt')
      ?.args as {
      path: { id: string }
      body: Record<string, unknown>
    }
    expect(prompt.path.id).toBe(CHILD)
    expect(prompt.body).toEqual({
      noReply: true,
      agent: 'explorer',
      model: { providerID: 'prov', modelID: 'mod' },
      parts: [{ type: 'text', text: 'steer' }],
    })
    expect(prompt.body).not.toHaveProperty('variant')
  })

  test('deliver: an `agent` field wins over the deprecated `mode`', async () => {
    const stub = v1Stub({ messages: { data: [assistant({ agent: 'fixer' })] } })
    await createV1ChildPort(stub.client).deliver(CHILD, 'x', signal)
    const prompt = stub.calls.find((call) => call.method === 'prompt')
      ?.args as { body: { agent: string } }
    expect(prompt.body.agent).toBe('fixer')
  })

  test('deliver: no assistant message to read means nothing is sent', async () => {
    for (const messages of [
      { data: [] },
      { data: [{ info: { role: 'user' } }] },
      { data: [assistant({ providerID: 7 })] },
      { error: {} },
    ]) {
      const stub = v1Stub({ messages })
      expect(
        await createV1ChildPort(stub.client).deliver(CHILD, 'x', signal),
      ).toBe('unreadable')
      expect(stub.calls.some((call) => call.method === 'prompt')).toBe(false)
    }
  })

  test('deliver: a 4xx answer is a definite refusal; a 5xx, a throw and no response are uncertain', async () => {
    const messages = { data: [assistant()] }
    expect(
      await createV1ChildPort(
        v1Stub({ messages, prompt: { error: {}, response: { status: 400 } } })
          .client,
      ).deliver(CHILD, 'x', signal),
    ).toBe('rejected')
    await expect(
      createV1ChildPort(
        v1Stub({ messages, prompt: { error: {}, response: { status: 502 } } })
          .client,
      ).deliver(CHILD, 'x', signal),
    ).rejects.toThrow()
    await expect(
      createV1ChildPort(
        v1Stub({ messages, prompt: new Error('timeout') }).client,
      ).deliver(CHILD, 'x', signal),
    ).rejects.toThrow()
    await expect(
      createV1ChildPort(
        v1Stub({ messages, prompt: { error: {} } }).client,
      ).deliver(CHILD, 'x', signal),
    ).rejects.toThrow()
  })

  test('stop: only aborts, and touches no permission request', async () => {
    const stub = v1Stub({
      pending: { data: [{ id: 'per_mine1', sessionID: CHILD }] },
    })
    const outcome = await createV1ChildPort(stub.client).stop(CHILD, signal)
    expect(outcome).toEqual({ accepted: true })
    expect(stub.calls.map((call) => call.method)).toEqual(['abort'])
    expect(stub.raw.gets).toEqual([])
    expect(stub.raw.posts).toEqual([])
  })

  test("clearPending: rejects only this child's pending permission requests", async () => {
    const stub = v1Stub({
      pending: {
        data: [
          { id: 'per_mine1', sessionID: CHILD, permission: 'bash' },
          { id: 'per_other', sessionID: OTHER, permission: 'bash' },
          { id: 'per_mine2', sessionID: CHILD, permission: 'edit' },
        ],
      },
    })
    const outcome = await createV1ChildPort(stub.client).clearPending?.(
      CHILD,
      signal,
    )
    expect(outcome).toEqual({})
    expect(stub.raw.gets).toEqual(['/permission'])
    expect(stub.raw.posts.map((post) => post.path)).toEqual([
      { requestID: 'per_mine1' },
      { requestID: 'per_mine2' },
    ])
    for (const post of stub.raw.posts) {
      expect(post.url).toBe('/permission/{requestID}/reply')
      expect(post.body).toEqual({ reply: 'reject' })
    }
  })

  test('stop: a refused abort touches no permission request', async () => {
    const stub = v1Stub({ abort: { error: {}, response: { status: 404 } } })
    expect(await createV1ChildPort(stub.client).stop(CHILD, signal)).toEqual({
      accepted: false,
    })
    expect(stub.raw.gets).toEqual([])
  })

  test('clearPending: a request that is already gone is not a failure', async () => {
    const stub = v1Stub({
      pending: { data: [{ id: 'per_1', sessionID: CHILD }] },
      reply: { error: {}, response: { status: 404 } },
    })
    const outcome = await createV1ChildPort(stub.client).clearPending?.(
      CHILD,
      signal,
    )
    expect(outcome?.note).toBeUndefined()
  })

  test('clearPending: a permission listing the host answers with an error is reported, not read as an empty list', async () => {
    const stub = v1Stub({ pending: { error: {}, response: { status: 500 } } })
    const outcome = await createV1ChildPort(stub.client).clearPending?.(
      CHILD,
      signal,
    )
    expect(outcome?.note).toContain('could not be listed')
    expect(stub.raw.posts).toEqual([])
  })

  describe('cancel on a child that already reads idle', () => {
    const idleChild = (extra: Parameters<typeof v1Stub>[0] = {}) =>
      v1Stub({
        session: { data: { id: CHILD, parentID: CALLER } },
        statusMap: { data: {} },
        ...extra,
      })

    test('still rejects the permission requests an earlier abort stranded', async () => {
      const stub = idleChild({
        pending: { data: [{ id: 'per_stuck', sessionID: CHILD }] },
      })
      const result = await control(createV1ChildPort(stub.client)).cancel(
        CALLER,
        CHILD,
      )
      expect(result).toContain('nothing to cancel')
      expect(stub.calls.filter((call) => call.method === 'abort')).toHaveLength(
        1,
      )
      expect(stub.raw.posts.map((post) => post.path)).toEqual([
        { requestID: 'per_stuck' },
      ])
    })

    test('says so when the permission listing fails, so a later cancel can try again', async () => {
      const stub = idleChild({
        pending: { error: {}, response: { status: 500 } },
      })
      const result = await control(createV1ChildPort(stub.client)).cancel(
        CALLER,
        CHILD,
      )
      expect(result).toContain('nothing to cancel')
      expect(result).toContain('could not be listed')
    })

    test('a second cancel recovers a prompt the first one could not clear', async () => {
      let failing = true
      const stub = idleChild({
        pending: { data: [{ id: 'per_stuck', sessionID: CHILD }] },
      })
      const raw = (
        stub.client as unknown as {
          _client: { get: (args: { url: string }) => Promise<unknown> }
        }
      )._client
      const originalGet = raw.get
      raw.get = async (args) =>
        failing ? { error: {}, response: { status: 500 } } : originalGet(args)
      const c = control(createV1ChildPort(stub.client))
      expect(await c.cancel(CALLER, CHILD)).toContain('could not be listed')
      expect(stub.raw.posts).toEqual([])
      failing = false
      await c.cancel(CALLER, CHILD)
      expect(stub.raw.posts.map((post) => post.path)).toEqual([
        { requestID: 'per_stuck' },
      ])
    })
  })

  test('clearPending: permission trouble is reported in a note, not hidden and not fatal', async () => {
    const noRaw = await createV1ChildPort(
      v1Stub({ withRaw: false }).client,
    ).clearPending?.(CHILD, signal)
    expect(noRaw?.note).toContain('could not be listed')
    const failedReply = await createV1ChildPort(
      v1Stub({
        pending: { data: [{ id: 'per_1', sessionID: CHILD }] },
        reply: { error: {} },
      }).client,
    ).clearPending?.(CHILD, signal)
    expect(failedReply?.note).toContain('could not be rejected')
  })
})

// ── v2 port ──────────────────────────────────────────────────────────────────

function v2Info(partial: Record<string, unknown>) {
  return {
    id: CHILD,
    parentID: CALLER,
    time: { created: 1, updated: 2 },
    ...partial,
  }
}

describe('v2 state from the session record', () => {
  test('running: a busy time, no idle time, no outcome', () => {
    expect(
      readV2State(v2Info({ time: { created: 1, busy: 5 } }), undefined),
    ).toEqual({ label: 'running', phase: 'running' })
  })

  test('finished: an outcome and an idle time', () => {
    expect(
      readV2State(
        v2Info({ outcome: 'succeeded', time: { busy: 5, idle: 9 } }),
        undefined,
      ),
    ).toEqual({
      label: 'finished',
      phase: 'settled',
      note: 'succeeded',
    })
  })

  test('interrupted: the interrupted outcome', () => {
    expect(
      readV2State(
        v2Info({ outcome: 'interrupted', time: { busy: 5, idle: 9 } }),
        undefined,
      ),
    ).toEqual({
      label: 'interrupted',
      phase: 'settled',
    })
  })

  test.each([
    ['not a record', undefined],
    ['no times and no outcome', v2Info({})],
    ['an idle time and no outcome', v2Info({ time: { busy: 5, idle: 9 } })],
    [
      'an outcome and no idle time',
      v2Info({ outcome: 'succeeded', time: { busy: 5 } }),
    ],
    [
      'an outcome that is not text',
      v2Info({ outcome: 3, time: { busy: 5, idle: 9 } }),
    ],
  ])('unknown: %s', (_name, info) => {
    const state = readV2State(info, undefined)
    expect(state.label).toBe('unknown')
    expect(state.phase).toBe('unknown')
  })

  test('a host that also reports activity and disagrees is unknown', () => {
    const running = v2Info({ time: { busy: 5 } })
    const finished = v2Info({
      outcome: 'succeeded',
      time: { busy: 5, idle: 9 },
    })
    expect(readV2State(running, false).label).toBe('unknown')
    expect(readV2State(finished, true).label).toBe('unknown')
    expect(readV2State(running, true).label).toBe('running')
    expect(readV2State(finished, false).label).toBe('finished')
  })
})

describe('v2 port', () => {
  function v2Stub(info: unknown, extra: Partial<V2ChildSession> = {}) {
    const calls: { method: string; input: unknown }[] = []
    const session: V2ChildSession = {
      async get(input) {
        calls.push({ method: 'get', input })
        if (info instanceof Error) throw info
        return info
      },
      async prompt(input) {
        calls.push({ method: 'prompt', input })
      },
      async interrupt(input) {
        calls.push({ method: 'interrupt', input })
        return { interrupted: true }
      },
      ...extra,
    }
    return { session, calls }
  }

  describe('the deadline signal reaches every v2 host call', () => {
    function signalStub() {
      const seen: { method: string; signal: AbortSignal | undefined }[] = []
      const session: V2ChildSession = {
        async get(_input, options) {
          seen.push({ method: 'get', signal: options?.signal })
          return v2Info({})
        },
        async prompt(_input, options) {
          seen.push({ method: 'prompt', signal: options?.signal })
        },
        async interrupt(_input, options) {
          seen.push({ method: 'interrupt', signal: options?.signal })
          return { interrupted: true }
        },
      }
      return { session, seen }
    }

    test('lookup, state, deliver and stop each pass the signal they were given', async () => {
      const { session, seen } = signalStub()
      const port = createV2ChildPort(session)
      const own = new AbortController().signal
      await port.lookup(CHILD, own)
      await port.state(CHILD, own)
      await port.deliver(CHILD, 'hi', own)
      await port.stop(CHILD, own)
      expect(seen.map((call) => call.method)).toEqual([
        'get',
        'get',
        'prompt',
        'interrupt',
      ])
      for (const call of seen) expect(call.signal).toBe(own)
    })

    test('a v2 call that never answers gets an aborted signal at the deadline', async () => {
      let received: AbortSignal | undefined
      const session: V2ChildSession = {
        get(_input, options) {
          received = options?.signal
          return new Promise(() => {})
        },
        async prompt() {},
        async interrupt() {
          return {}
        },
      }
      const result = await control(createV2ChildPort(session), 30).status(
        CALLER,
        CHILD,
      )
      expect(result).toContain('could not be verified')
      expect(received?.aborted).toBe(true)
    })
  })

  test('lookup: found with the parent; SessionNotFoundError is absent; any other error is failed', async () => {
    expect(
      await createV2ChildPort(v2Stub(v2Info({})).session).lookup(CHILD, signal),
    ).toEqual({ kind: 'found', parentID: CALLER })
    const shapes = [
      Object.assign(new Error('gone'), { name: 'Session.NotFoundError' }),
      Object.assign(new Error('gone'), { name: 'SessionNotFoundError' }),
      // What the pinned host throws: an error with a tag and the id, no message.
      Object.assign(new Error(''), {
        _tag: 'Session.NotFoundError',
        sessionID: CHILD,
      }),
    ]
    for (const notFound of shapes) {
      expect(
        await createV2ChildPort(v2Stub(notFound).session).lookup(CHILD, signal),
      ).toEqual({ kind: 'absent' })
    }
    const lookalike = Object.assign(new Error('x'), {
      name: 'NotFoundErrorish',
    })
    expect(
      await createV2ChildPort(v2Stub(lookalike).session).lookup(CHILD, signal),
    ).toEqual({ kind: 'failed' })
    expect(
      await createV2ChildPort(v2Stub(new Error('socket')).session).lookup(
        CHILD,
        signal,
      ),
    ).toEqual({ kind: 'failed' })
    expect(
      await createV2ChildPort(v2Stub('nope').session).lookup(CHILD, signal),
    ).toEqual({ kind: 'failed' })
  })

  test('state: from session.get alone, and checked against active() when the host has one', async () => {
    const running = v2Info({ time: { busy: 5 } })
    expect(
      (await createV2ChildPort(v2Stub(running).session).state(CHILD, signal))
        .label,
    ).toBe('running')
    const disagree = v2Stub(running, { active: async () => ({}) })
    expect(
      (await createV2ChildPort(disagree.session).state(CHILD, signal)).label,
    ).toBe('unknown')
    const agree = v2Stub(running, {
      active: async () => ({ [CHILD]: { type: 'running' } }),
    })
    expect(
      (await createV2ChildPort(agree.session).state(CHILD, signal)).label,
    ).toBe('running')
  })

  test('deliver: queues behind the current round and never sets resume', async () => {
    const stub = v2Stub(v2Info({}))
    expect(
      await createV2ChildPort(stub.session).deliver(CHILD, 'steer', signal),
    ).toBe('stored')
    expect(stub.calls).toEqual([
      {
        method: 'prompt',
        input: { sessionID: CHILD, text: 'steer', delivery: 'queue' },
      },
    ])
    expect(JSON.stringify(stub.calls)).not.toContain('resume')
  })

  test('deliver: a rejection propagates, so the core reports it uncertain', async () => {
    const stub = v2Stub(v2Info({}), {
      async prompt() {
        throw new Error('rpc timeout')
      },
    })
    await expect(
      createV2ChildPort(stub.session).deliver(CHILD, 'x', signal),
    ).rejects.toThrow('rpc timeout')
  })

  test('stop: interrupts the child', async () => {
    const stub = v2Stub(v2Info({}))
    expect(await createV2ChildPort(stub.session).stop(CHILD, signal)).toEqual({
      accepted: true,
    })
    expect(stub.calls).toEqual([
      { method: 'interrupt', input: { sessionID: CHILD } },
    ])
  })

  describe('a child whose state the host signals leave unknown', () => {
    // No times and no outcome: neither running nor settled.
    const unknownInfo = () => v2Info({})

    test('readV2State keeps running, settled and unknown apart', () => {
      expect(
        readV2State(v2Info({ time: { busy: 5 } }), undefined),
      ).toMatchObject({ phase: 'running' })
      expect(
        readV2State(
          v2Info({ outcome: 'succeeded', time: { busy: 5, idle: 9 } }),
          undefined,
        ),
      ).toMatchObject({ phase: 'settled' })
      expect(
        readV2State(
          v2Info({ outcome: 'interrupted', time: { busy: 5, idle: 9 } }),
          undefined,
        ),
      ).toMatchObject({ phase: 'settled' })
      expect(readV2State(unknownInfo(), undefined)).toMatchObject({
        label: 'unknown',
        phase: 'unknown',
      })
    })

    test('cancel still attempts the interrupt, and says the stop is unconfirmed while the state stays unreadable', async () => {
      const stub = v2Stub(unknownInfo())
      const result = await control(createV2ChildPort(stub.session)).cancel(
        CALLER,
        CHILD,
      )
      expect(stub.calls.some((call) => call.method === 'interrupt')).toBe(true)
      expect(result).toContain('abort accepted, stop unconfirmed')
      expect(result).not.toContain('stop confirmed')
      expect(result).not.toContain('nothing to cancel')
    })

    test('cancel confirms the stop only when the state afterwards reads settled', async () => {
      let interrupted = false
      const stub = v2Stub(null, {
        async get() {
          return interrupted
            ? v2Info({ outcome: 'interrupted', time: { busy: 5, idle: 9 } })
            : unknownInfo()
        },
        async interrupt() {
          interrupted = true
          return { interrupted: true }
        },
      })
      const result = await control(createV2ChildPort(stub.session)).cancel(
        CALLER,
        CHILD,
      )
      expect(interrupted).toBe(true)
      expect(result).toContain('abort accepted, stop confirmed')
    })

    test('cancel on a settled child still skips the interrupt', async () => {
      const stub = v2Stub(
        v2Info({ outcome: 'succeeded', time: { busy: 5, idle: 9 } }),
      )
      const result = await control(createV2ChildPort(stub.session)).cancel(
        CALLER,
        CHILD,
      )
      expect(result).toContain('nothing to cancel')
      expect(stub.calls.some((call) => call.method === 'interrupt')).toBe(false)
    })

    test('message says the state could not be read, not that the child finished, and stores nothing', async () => {
      const stub = v2Stub(unknownInfo())
      const result = await control(createV2ChildPort(stub.session)).message(
        CALLER,
        CHILD,
        'steer',
      )
      expect(result).toContain(CHILD_CONTROL_RESULT.notSent)
      expect(result).toContain('could not be read')
      expect(result).not.toContain('not running')
      expect(result).not.toContain('Continue a finished child')
      expect(stub.calls.some((call) => call.method === 'prompt')).toBe(false)
    })
  })

  test('a v2 settled child is refused a message and nothing is stored in it', async () => {
    const settled = v2Stub(
      v2Info({ outcome: 'succeeded', time: { busy: 5, idle: 9 } }),
    )
    const c = control(createV2ChildPort(settled.session))
    const result = await c.message(CALLER, CHILD, 'late')
    expect(result).toContain(CHILD_CONTROL_RESULT.notSent)
    expect(settled.calls.some((call) => call.method === 'prompt')).toBe(false)
  })

  test('v2 status reports running, finished, interrupted and unknown from real-shaped records, and gone after a verified child is removed', async () => {
    const infos: [unknown, string][] = [
      [v2Info({ time: { busy: 5 } }), 'Status: running.'],
      [
        v2Info({ outcome: 'succeeded', time: { busy: 5, idle: 9 } }),
        'Status: finished (succeeded).',
      ],
      [
        v2Info({ outcome: 'interrupted', time: { busy: 5, idle: 9 } }),
        'Status: interrupted.',
      ],
    ]
    for (const [info, expected] of infos) {
      const c = control(createV2ChildPort(v2Stub(info).session))
      expect(await c.status(CALLER, CHILD)).toBe(expected)
    }
    const unknown = control(createV2ChildPort(v2Stub(v2Info({})).session))
    expect(await unknown.status(CALLER, CHILD)).toStartWith('Status: unknown')

    let current: unknown = v2Info({ time: { busy: 5 } })
    const session = v2Stub(null, {
      async get() {
        if (current instanceof Error) throw current
        return current
      },
    }).session
    const c = control(createV2ChildPort(session))
    expect(await c.status(CALLER, CHILD)).toBe('Status: running.')
    current = Object.assign(new Error(''), { _tag: 'Session.NotFoundError' })
    expect(await c.status(CALLER, CHILD)).toContain('gone')
  })
})
