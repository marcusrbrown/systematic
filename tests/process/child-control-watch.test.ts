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

/** A reply the test releases when it chooses. */
function gate<T>() {
  let open: (value: T) => void = () => {}
  let opened = false
  const reply = new Promise<T>((resolve) => {
    open = (value) => {
      opened = true
      resolve(value)
    }
  })
  return { reply, open, isOpen: () => opened }
}

/** Waits until `check` holds, and fails the test if it does not in time. */
async function until(check: () => boolean, timeoutMs = 400): Promise<void> {
  const deadline = performance.now() + timeoutMs
  while (!check()) {
    if (performance.now() > deadline) throw new Error('condition never held')
    await Bun.sleep(1)
  }
}

/** A v1 child whose status reads and aborts the test scripts, both 1-based. */
function v1Child(script: {
  status: (read: number, aborts: number) => unknown
  abort?: (abort: number) => unknown
  pending?: { id: string; sessionID: string }[]
  /** Replaces the answer to the nth permission listing, 1-based. */
  list?: (list: number) => Promise<unknown> | undefined
  /** Waits before the host applies the nth permission reply, 1-based. */
  beforeReply?: (reply: number) => Promise<unknown> | undefined
}) {
  const count = { reads: 0, aborts: 0 }
  const rejected: unknown[] = []
  // Tests add to this while a cancel runs; a rejected request leaves it.
  const pending = [...(script.pending ?? [])]
  let lists = 0
  let replies = 0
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
      get: async () => {
        lists += 1
        return script.list?.(lists) ?? { data: [...pending] }
      },
      post: async (args: { path: { requestID: string } }) => {
        replies += 1
        await script.beforeReply?.(replies)
        const at = pending.findIndex(
          (entry) => entry.id === args.path.requestID,
        )
        // The host answers 404 for a request that is no longer pending.
        if (at === -1) return { error: {}, response: { status: 404 } }
        rejected.push(args.path)
        pending.splice(at, 1)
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

  test('a child seen running is aborted again while the first abort is still unanswered', async () => {
    const first = gate<unknown>()
    const child = v1Child({
      status: (read, aborts) => (read > 1 && aborts < 2 ? BUSY : ABSENT),
      abort: (abort) => (abort === 1 ? first.reply : undefined),
    })
    const cancelled = cancelWithin(child, 300)
    await until(() => child.count.aborts === 2)
    expect(first.isOpen()).toBe(false)
    first.open({ data: true })
    expect(await cancelled).toBe(CONFIRMED)
  })

  const accepted = () => ({ data: true })
  const lost = () => Promise.reject(new Error('lost'))

  // The child starts and ends between the first abort being sent and answered.
  test.each([
    ['accepted', 'accepted', accepted, accepted, CONFIRMED],
    ['lost', 'accepted', lost, accepted, CONFIRMED],
    [
      'lost',
      'lost',
      lost,
      lost,
      'Cancel: abort outcome uncertain, stop unconfirmed.',
    ],
  ])(
    'a run seen and ended while the first abort is unanswered (first reply %s, repeat %s) is not reported as never running',
    async (_first, _repeat, firstReply, repeatReply, expected) => {
      const first = gate<unknown>()
      const child = v1Child({
        status: (read) => (read === 3 ? BUSY : ABSENT),
        abort: (abort) => (abort === 1 ? first.reply : repeatReply()),
      })
      const cancelled = cancelWithin(child, 150)
      await until(() => child.count.reads >= 4)
      first.open(firstReply())
      expect(await cancelled).toBe(expected)
      expect(child.count.aborts).toBe(2)
    },
  )

  test('a child that starts after the window while the first abort is unanswered is still aborted', async () => {
    const first = gate<unknown>()
    let startsAt = Number.POSITIVE_INFINITY
    const child = v1Child({
      status: (_read, aborts) =>
        aborts < 2 && performance.now() >= startsAt ? BUSY : ABSENT,
      abort: (abort) => (abort === 1 ? first.reply : undefined),
    })
    startsAt = performance.now() + 150
    const cancelled = cancelWithin(child, 80)
    await until(() => child.count.aborts === 2)
    first.open({ data: true })
    expect(await cancelled).toBe(CONFIRMED)
  })

  test('an explicit refusal of the first abort stops further aborts', async () => {
    const first = gate<unknown>()
    const child = v1Child({
      status: (read) => (read === 1 ? ABSENT : BUSY),
      abort: (abort) => (abort === 1 ? first.reply : undefined),
    })
    const cancelled = cancelWithin(child, 500)
    await until(() => child.count.aborts >= 3)
    first.open({ error: {} })
    await Bun.sleep(5)
    const sent = child.count.aborts
    const started = performance.now()
    await cancelled
    expect(performance.now() - started).toBeLessThan(200)
    expect(child.count.aborts).toBe(sent)
  })

  test('the second pass rejects a new request while the first listing is still held', async () => {
    const listing = gate<unknown>()
    const child = v1Child({
      status: () => ABSENT,
      list: (list) => (list === 1 ? listing.reply : undefined),
    })
    const cancelled = cancelWithin(child, 80)
    await until(() => child.count.reads >= 2)
    child.pending.push({ id: 'per_new', sessionID: CHILD })
    await until(() => child.rejected.length === 1)
    expect(listing.isOpen()).toBe(false)
    // The first pass now tries the same request and finds it gone.
    listing.open({ data: [{ id: 'per_new', sessionID: CHILD }] })
    expect(await cancelled).toBe(NOT_SEEN)
    expect(child.rejected).toEqual([{ requestID: 'per_new' }])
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
