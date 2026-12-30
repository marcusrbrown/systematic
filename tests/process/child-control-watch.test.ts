// Cancel's status watch on OpenCode v1, over a stubbed client. The watch runs
// against the real clock, so these cases wait on real time and live here; the
// rest of child control is in `tests/unit/child-control.test.ts`.
import { describe, expect, test } from 'bun:test'
import {
  createChildControl,
  createV1ChildPort,
  type V1ChildClient,
} from '../../src/lib/child-control.js'

const CALLER = 'ses_caller0000000000000001'
const CHILD = 'ses_child00000000000000001'

const ABSENT = { data: {} }
const BUSY = { data: { [CHILD]: { type: 'busy' } } }
const NOT_SEEN =
  'Cancel: the child is not running, so there is nothing to cancel. (idle) An abort was sent in case it had not started yet.'
const CONFIRMED =
  'Cancel: abort accepted, stop confirmed (the child reads idle).'
const UNREADABLE =
  'Cancel: abort accepted, stop unconfirmed (the child reads unreadable).'

const NEVER = (): Promise<never> => new Promise(() => {})

/** A v1 child whose status reads and aborts the test scripts, both 1-based. */
function v1Child(script: {
  status: (read: number, aborts: number) => unknown
  abort?: (abort: number) => unknown
  pending?: { id: string; sessionID: string }[]
}) {
  const count = { reads: 0, aborts: 0 }
  const rejected: unknown[] = []
  // Tests add to this while a cancel runs; a rejected request leaves it.
  const pending = [...(script.pending ?? [])]
  const client = {
    session: {
      get: async () => ({ data: { id: CHILD, parentID: CALLER } }),
      status: async () => {
        count.reads += 1
        return script.status(count.reads, count.aborts)
      },
      abort: async () => {
        count.aborts += 1
        return script.abort?.(count.aborts) ?? { data: true }
      },
    },
    _client: {
      get: async () => ({ data: [...pending] }),
      post: async (args: { path: { requestID: string } }) => {
        rejected.push(args.path)
        const at = pending.findIndex(
          (entry) => entry.id === args.path.requestID,
        )
        if (at !== -1) pending.splice(at, 1)
        return { data: true }
      },
    },
  } as unknown as V1ChildClient
  return { port: createV1ChildPort(client), count, rejected, pending }
}

function cancelWithin(
  child: ReturnType<typeof v1Child>,
  windowMs: number,
  deadlineMs = 2000,
): Promise<string> {
  return createChildControl({
    port: child.port,
    deadlineMs,
    settleDelaysMs: [windowMs],
  }).cancel(CALLER, CHILD)
}

describe('cancel on a v1 child with no status entry', () => {
  test('the abort is sent once, and a child never seen running is not called stopped', async () => {
    const child = v1Child({ status: () => ABSENT })
    expect(await cancelWithin(child, 80)).toBe(NOT_SEEN)
    expect(child.count.aborts).toBe(1)
    // The pre-read, then more than one read across the window.
    expect(child.count.reads).toBeGreaterThan(2)
  })

  test('a child that turns busy during the watch is aborted again, and its stop is then confirmed', async () => {
    const child = v1Child({
      status: (read, aborts) => (read >= 3 && aborts < 2 ? BUSY : ABSENT),
    })
    expect(await cancelWithin(child, 500)).toBe(CONFIRMED)
    expect(child.count.aborts).toBe(2)
  })

  test('a child still running when the window closes reads unconfirmed', async () => {
    const child = v1Child({
      status: (read) => (read === 1 ? ABSENT : BUSY),
    })
    expect(await cancelWithin(child, 80)).toBe(
      'Cancel: abort accepted, stop unconfirmed (the child reads busy).',
    )
    expect(child.count.aborts).toBeGreaterThan(2)
  })

  test('status reads that fail throughout the watch leave the stop unconfirmed', async () => {
    const child = v1Child({
      status: (read) => {
        if (read === 1) return ABSENT
        throw new Error('down')
      },
    })
    expect(await cancelWithin(child, 80)).toBe(UNREADABLE)
  })

  test('an idle read followed only by failed reads is not reported as not running', async () => {
    const child = v1Child({
      status: (read) => {
        if (read <= 2) return ABSENT
        throw new Error('down')
      },
    })
    expect(await cancelWithin(child, 100)).toBe(UNREADABLE)
    // The watch kept reading after the first failure.
    expect(child.count.reads).toBeGreaterThan(3)
  })

  test('one failed status read during the watch does not end it', async () => {
    const child = v1Child({
      status: (read) => {
        if (read === 2) throw new Error('down')
        return ABSENT
      },
    })
    expect(await cancelWithin(child, 80)).toBe(NOT_SEEN)
  })

  // The third read would start with a few milliseconds left and be cut off.
  test('no read is started that the window would cut off', async () => {
    const child = v1Child({
      status: async () => {
        await Bun.sleep(12)
        return ABSENT
      },
    })
    expect(await cancelWithin(child, 80)).toBe(NOT_SEEN)
  })

  test('a failed first read still watches, so a child that starts after the abort is aborted again', async () => {
    const child = v1Child({
      status: (read, aborts) => {
        if (read === 1) throw new Error('down')
        return read >= 3 && aborts < 2 ? BUSY : ABSENT
      },
    })
    expect(await cancelWithin(child, 500)).toBe(CONFIRMED)
    expect(child.count.aborts).toBe(2)
  })

  test('a stalled status read leaves room for a later one to find the child busy', async () => {
    const child = v1Child({
      status: (read, aborts) => {
        if (read === 2) return NEVER()
        return read >= 3 && aborts < 2 ? BUSY : ABSENT
      },
    })
    expect(await cancelWithin(child, 500)).toBe(CONFIRMED)
    expect(child.count.aborts).toBe(2)
  })

  test('a stalled repeat abort leaves room for another', async () => {
    const child = v1Child({
      status: (read) => (read === 1 ? ABSENT : BUSY),
      abort: (abort) => (abort === 2 ? NEVER() : undefined),
    })
    await cancelWithin(child, 500)
    expect(child.count.aborts).toBeGreaterThan(2)
  })

  test.each([
    [
      'status read',
      { status: (read: number) => (read === 1 ? ABSENT : NEVER()) },
      'unreadable',
    ],
    [
      'repeat abort',
      {
        status: (read: number) => (read === 1 ? ABSENT : BUSY),
        abort: (abort: number) => (abort === 1 ? undefined : NEVER()),
      },
      'busy',
    ],
  ])(
    'a %s that never answers does not stretch the window to the call deadline',
    async (_name, script, reading) => {
      const child = v1Child(script)
      const started = performance.now()
      const result = await cancelWithin(child, 100)
      expect(performance.now() - started).toBeLessThan(400)
      expect(result).toBe(
        `Cancel: abort accepted, stop unconfirmed (the child reads ${reading}).`,
      )
    },
  )

  test('a pending request is rejected while a status read is still held, and a later one by the end', async () => {
    let release: () => void = () => {}
    let released = false
    const held = new Promise<typeof ABSENT>((resolve) => {
      release = () => {
        released = true
        resolve(ABSENT)
      }
    })
    const child = v1Child({
      status: (read) => (read === 2 ? held : ABSENT),
      pending: [{ id: 'per_first', sessionID: CHILD }],
    })
    const cancelled = cancelWithin(child, 300)
    while (child.count.reads < 2) await Bun.sleep(1)
    await Bun.sleep(5)
    expect(released).toBe(false)
    expect(child.rejected).toEqual([{ requestID: 'per_first' }])
    child.pending.push({ id: 'per_second', sessionID: CHILD })
    release()
    expect(await cancelled).toBe(NOT_SEEN)
    expect(child.rejected).toEqual([
      { requestID: 'per_first' },
      { requestID: 'per_second' },
    ])
  })

  test('a first abort that has not answered does not hold the rejection', async () => {
    const child = v1Child({
      status: () => ABSENT,
      abort: (abort) => (abort === 1 ? NEVER() : undefined),
      pending: [{ id: 'per_stuck', sessionID: CHILD }],
    })
    const cancelled = cancelWithin(child, 50, 300)
    await Bun.sleep(30)
    expect(child.rejected).toEqual([{ requestID: 'per_stuck' }])
    await cancelled
  })

  test('a lost first reply, then an acknowledged abort and a run seen to end, reads confirmed', async () => {
    const child = v1Child({
      status: (read, aborts) => (read >= 3 && aborts < 2 ? BUSY : ABSENT),
      abort: (abort) =>
        abort === 1 ? Promise.reject(new Error('lost')) : undefined,
    })
    expect(await cancelWithin(child, 500)).toBe(CONFIRMED)
    expect(child.count.aborts).toBe(2)
  })

  test('a lost first reply stays uncertain when no later abort is acknowledged either', async () => {
    const child = v1Child({
      status: (read) => (read === 2 ? BUSY : ABSENT),
      abort: () => Promise.reject(new Error('lost')),
    })
    expect(await cancelWithin(child, 500)).toBe(
      'Cancel: abort outcome uncertain, stop unconfirmed.',
    )
    expect(child.count.aborts).toBe(2)
  })

  test('a first abort that times out still rejects the stranded permission request', async () => {
    const child = v1Child({
      status: () => ABSENT,
      abort: NEVER,
      pending: [{ id: 'per_stuck', sessionID: CHILD }],
    })
    expect(await cancelWithin(child, 80, 40)).toBe(
      'Cancel: abort outcome uncertain, stop unconfirmed.',
    )
    expect(child.rejected).toEqual([{ requestID: 'per_stuck' }])
  })
})
