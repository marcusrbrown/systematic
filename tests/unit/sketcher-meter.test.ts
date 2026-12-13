import { describe, expect, test } from 'bun:test'

import {
  buildMeterLines,
  METER_MESSAGE_PREFIX,
  type MeterStep,
  modelKey,
  placeMeterLines,
  readMeterSteps,
} from '../../src/lib/sketcher-meter.js'

const MODEL = { providerID: 'prov', id: 'model-1' }

interface StoredOverrides {
  agent?: string
  finish?: string | null
  tokens?: unknown
  cost?: number | null
  created?: number
  completed?: number | null
  streamed?: number
}

/** A stored assistant message the way `ctx.session.context` returns it. */
function stored(
  n: number,
  over: StoredOverrides = {},
): Record<string, unknown> {
  const created = over.created ?? n * 60_000
  return {
    id: `a${n}`,
    type: 'assistant',
    agent: over.agent ?? 'sketcher',
    model: MODEL,
    ...(over.finish === null ? {} : { finish: over.finish ?? 'tool-calls' }),
    ...(over.tokens === undefined
      ? {
          tokens: {
            input: 100 * n,
            output: 10 * n,
            reasoning: n,
            cache: { read: 1000 * n, write: 50 * n },
          },
        }
      : over.tokens === null
        ? {}
        : { tokens: over.tokens }),
    ...(over.cost === null ? {} : { cost: over.cost ?? 0.5 * n }),
    time: {
      created,
      ...(over.streamed === undefined ? {} : { streamed: over.streamed }),
      ...(over.completed === null
        ? {}
        : { completed: over.completed ?? created + 30_000 }),
    },
  }
}

function steps(...messages: Record<string, unknown>[]): MeterStep[] {
  return readMeterSteps(messages)
}

const WINDOWS = new Map([[modelKey(MODEL), 200_000]])

function lines(
  list: readonly MeterStep[],
  windows: ReadonlyMap<string, number> = WINDOWS,
): Map<string, string> {
  return buildMeterLines(list, 'sketcher', windows)
}

describe('readMeterSteps', () => {
  test('keeps assistant messages in order and drops everything else', () => {
    const read = readMeterSteps([
      { id: 'u1', type: 'user' },
      stored(1),
      { id: 's1', type: 'synthetic' },
      stored(2),
    ])
    expect(read.map((step) => step.id)).toEqual(['a1', 'a2'])
  })

  test('tolerates input that is not a message list', () => {
    expect(readMeterSteps(undefined)).toEqual([])
    expect(readMeterSteps('x')).toEqual([])
    expect(
      readMeterSteps([
        null,
        3,
        'x',
        {},
        { type: 'assistant' },
        { type: 'assistant', id: 5 },
      ]),
    ).toEqual([])
  })

  test('a step with no finish is not finished', () => {
    const [step] = steps(stored(1, { finish: null }))
    expect(step?.finished).toBe(false)
  })
})

describe('buildMeterLines: the line', () => {
  test('pins the format of the first step', () => {
    const built = lines(steps(stored(1)))
    expect(built.get('a1')).toBe(
      '[harness] turn 1 | context 1,150 / 200,000 tokens | total in 1,150 (cached 1,000) out 11 | $0.50 | 0.5 min elapsed',
    )
  })

  test('totals accumulate and the turn number increments', () => {
    const built = lines(steps(stored(1), stored(2)))
    // Step 2: context 200 + 2000 + 100; totals add step 1; cost 0.5 + 1.0; elapsed from step 1's start to step 2's end.
    expect(built.get('a2')).toBe(
      '[harness] turn 2 | context 2,300 / 200,000 tokens | total in 3,450 (cached 3,000) out 33 | $1.50 | 1.5 min elapsed',
    )
  })

  test('a step with no price renders no cost part', () => {
    const built = lines(
      steps(stored(1, { cost: 0 }), stored(2, { cost: null })),
    )
    expect(built.get('a1')).not.toContain('$')
    expect(built.get('a2')).not.toContain('$')
    expect(built.get('a2')).toContain('out 33 | 1.5 min elapsed')
  })

  test('an unknown context window renders the size without a denominator', () => {
    const built = lines(steps(stored(1)), new Map())
    expect(built.get('a1')).toContain('| context 1,150 tokens |')
    expect(built.get('a1')).not.toContain(' / ')
  })

  test('counts reasoning tokens in the output total', () => {
    const [step] = steps(
      stored(1, {
        tokens: {
          input: 0,
          output: 5,
          reasoning: 7,
          cache: { read: 0, write: 0 },
        },
      }),
    )
    expect(lines([step as MeterStep]).get('a1')).toContain('out 12')
  })

  test('streamed ends a step that has no completed time', () => {
    const built = lines(
      steps(stored(1, { completed: null, streamed: 60_000 + 12_000 })),
    )
    expect(built.get('a1')).toContain('| 0.2 min elapsed')
  })

  test('leaves the elapsed part out when a step has no end time', () => {
    const built = lines(steps(stored(1, { completed: null })))
    expect(built.get('a1')).toMatch(/\$0\.50$/)
  })

  test('rendering the same steps twice gives the same bytes', () => {
    const list = steps(stored(1), stored(2), stored(3))
    expect([...lines(list)]).toEqual([...lines(list)])
    expect([...lines(list)]).toEqual([
      ...lines(steps(stored(1), stored(2), stored(3))),
    ])
  })

  test('a line does not change when later steps are added', () => {
    const early = lines(steps(stored(1), stored(2)))
    const late = lines(steps(stored(1), stored(2), stored(3), stored(4)))
    expect(late.get('a1')).toBe(early.get('a1'))
    expect(late.get('a2')).toBe(early.get('a2'))
  })

  test('formats large figures with grouping and the cost to cents', () => {
    const built = lines(
      steps(
        stored(1, {
          tokens: {
            input: 1_234_567,
            output: 8_901,
            reasoning: 0,
            cache: { read: 7_000_000, write: 0 },
          },
          cost: 12.346,
        }),
      ),
    )
    expect(built.get('a1')).toContain('context 8,234,567 / 200,000')
    expect(built.get('a1')).toContain('(cached 7,000,000) out 8,901 | $12.35')
  })
})

describe('buildMeterLines: which steps count', () => {
  test("another agent's steps get no line and are not counted", () => {
    const built = lines(
      steps(stored(1), stored(2, { agent: 'orchestrator' }), stored(3)),
    )
    expect([...built.keys()]).toEqual(['a1', 'a3'])
    expect(built.get('a3')).toContain('turn 2 |')
    // Totals are sketcher's alone: step 1 plus step 3.
    expect(built.get('a3')).toContain(
      'context 3,450 / 200,000 tokens | total in 4,600 (cached 4,000) out 44 | $2.00',
    )
  })

  test('elapsed runs from the first counted step, not from another agent', () => {
    const built = lines(
      steps(
        stored(1, { agent: 'orchestrator', created: 0, completed: 10_000 }),
        stored(2, { created: 120_000, completed: 150_000 }),
        stored(3, { created: 150_000, completed: 270_000 }),
      ),
    )
    expect(built.get('a2')).toContain('0.5 min elapsed')
    expect(built.get('a3')).toContain('2.5 min elapsed')
  })

  test('a step that has not finished gets no line and is not counted', () => {
    const built = lines(
      steps(stored(1), stored(2, { finish: null }), stored(3)),
    )
    expect([...built.keys()]).toEqual(['a1', 'a3'])
    expect(built.get('a3')).toContain('turn 2 |')
  })

  test('switching away and back keeps every earlier line', () => {
    const before = lines(steps(stored(1), stored(2)))
    const after = lines(
      steps(
        stored(1),
        stored(2),
        stored(3, { agent: 'orchestrator' }),
        stored(4, { agent: 'orchestrator' }),
        stored(5),
      ),
    )
    expect(after.get('a1')).toBe(before.get('a1'))
    expect(after.get('a2')).toBe(before.get('a2'))
    expect(after.get('a5')).toContain('turn 3 |')
  })

  test('a step with no usage data counts as zero and shifts no earlier line', () => {
    const clean = lines(steps(stored(1), stored(2)))
    const broken = lines(
      steps(stored(1), stored(2), stored(3, { tokens: null, cost: null })),
    )
    expect(broken.get('a1')).toBe(clean.get('a1'))
    expect(broken.get('a2')).toBe(clean.get('a2'))
    expect(broken.get('a3')).toContain('turn 3 | context 0 / 200,000 tokens')
    expect(broken.get('a3')).toContain('total in 3,450 (cached 3,000)')
  })

  test('malformed token fields count as zero', () => {
    const built = lines(
      steps(stored(1, { tokens: { input: 'x', cache: null } })),
    )
    expect(built.get('a1')).toContain('context 0 / 200,000 tokens')
  })

  test('looks the window up by the step’s own model', () => {
    const other = { ...stored(2), model: { providerID: 'prov', id: 'model-2' } }
    const built = lines(
      readMeterSteps([stored(1), other]),
      new Map([
        [modelKey(MODEL), 200_000],
        [modelKey({ providerID: 'prov', id: 'model-2' }), 1_000_000],
      ]),
    )
    expect(built.get('a1')).toContain('/ 200,000')
    expect(built.get('a2')).toContain('/ 1,000,000')
  })
})

// ── Placement ───────────────────────────────────────────────────────────────

interface Msg {
  id?: string
  role: string
  content?: unknown
}

const user = (id: string): Msg => ({
  id,
  role: 'user',
  content: [{ type: 'text', text: id }],
})
const assistant = (id: string, withTool: boolean): Msg => ({
  id,
  role: 'assistant',
  content: withTool
    ? [{ type: 'tool-call', id: `${id}-call`, name: 'shell' }]
    : [{ type: 'text', text: 'done' }],
})
const tool = (id: string): Msg => ({
  role: 'tool',
  content: [{ type: 'tool-result', id: `${id}-call` }],
})

const L = (id: string) => `LINE ${id}`
const lineMessageText = (message: unknown): string | undefined => {
  const record = message as Msg
  if (record.role !== 'user' || !Array.isArray(record.content)) return undefined
  const [part] = record.content as { type: string; text: string }[]
  return part?.text.startsWith('LINE ') ? part.text : undefined
}
const shapeOf = (messages: readonly unknown[]): string[] =>
  messages.map((message) => {
    const text = lineMessageText(message)
    if (text !== undefined) return text
    const record = message as Msg
    return record.id ?? record.role
  })

describe('placeMeterLines', () => {
  const map = (...ids: string[]) => new Map(ids.map((id) => [id, L(id)]))

  test('puts a step’s line after the tool message that answers it', () => {
    const placed = placeMeterLines(
      [
        user('u1'),
        assistant('a1', true),
        tool('a1'),
        assistant('a2', true),
        tool('a2'),
      ],
      map('a1', 'a2'),
    )
    expect(shapeOf(placed)).toEqual([
      'u1',
      'a1',
      'tool',
      'LINE a1',
      'a2',
      'tool',
      'LINE a2',
    ])
  })

  test('puts the line of a final text step right after the assistant message', () => {
    const placed = placeMeterLines(
      [
        user('u1'),
        assistant('a1', true),
        tool('a1'),
        assistant('a2', false),
        user('u2'),
      ],
      map('a1', 'a2'),
    )
    expect(shapeOf(placed)).toEqual([
      'u1',
      'a1',
      'tool',
      'LINE a1',
      'a2',
      'LINE a2',
      'u2',
    ])
  })

  test('puts one line after the last of several tool messages', () => {
    const placed = placeMeterLines(
      [
        user('u1'),
        assistant('a1', true),
        tool('a1'),
        tool('a1b'),
        assistant('a2', false),
      ],
      map('a1'),
    )
    expect(shapeOf(placed)).toEqual([
      'u1',
      'a1',
      'tool',
      'tool',
      'LINE a1',
      'a2',
    ])
  })

  test('never places a line between a tool call and its result', () => {
    const placed = placeMeterLines(
      [
        user('u1'),
        assistant('a1', true),
        tool('a1'),
        assistant('a2', true),
        tool('a2'),
        assistant('a3', false),
      ],
      map('a1', 'a2', 'a3'),
    )
    placed.forEach((message, index) => {
      const record = message as Msg
      if (
        record.role === 'assistant' &&
        JSON.stringify(record.content).includes('tool-call')
      ) {
        expect((placed[index + 1] as Msg).role).toBe('tool')
      }
    })
  })

  test('leaves assistant messages with no line, and every other message, alone', () => {
    const messages = [
      user('u1'),
      assistant('other', true),
      tool('other'),
      assistant('a1', false),
    ]
    const placed = placeMeterLines(messages, map('a1'))
    expect(shapeOf(placed)).toEqual(['u1', 'other', 'tool', 'a1', 'LINE a1'])
    expect(placed[0]).toBe(messages[0])
    expect(placed[1]).toBe(messages[1])
  })

  test('returns the list unchanged when there are no lines, and does not mutate its input', () => {
    const messages = [user('u1'), assistant('a1', true), tool('a1')]
    const copy = structuredClone(messages)
    expect(placeMeterLines(messages, new Map())).toEqual(copy)
    placeMeterLines(messages, map('a1'))
    expect(messages).toEqual(copy)
  })

  test('the inserted message is a user text message carrying the line', () => {
    const placed = placeMeterLines(
      [user('u1'), assistant('a1', false)],
      map('a1'),
    )
    expect(placed[2]).toEqual({
      id: `${METER_MESSAGE_PREFIX}a1`,
      role: 'user',
      content: [{ type: 'text', text: 'LINE a1' }],
    })
  })

  test('tolerates entries that are not messages', () => {
    const placed = placeMeterLines(
      [null, 'x', { role: 'assistant' }, assistant('a1', false)],
      map('a1'),
    )
    expect(placed).toHaveLength(5)
  })

  test('each request is the previous request’s list plus appended messages across a turn and a second turn', () => {
    // The lists the host builds for requests 1 to 7: step N is finished only from request N+1 on.
    const history: Msg[] = [user('u1')]
    const requests: { messages: Msg[]; finished: string[] }[] = [
      { messages: [...history], finished: [] },
    ]
    const finished: string[] = []
    for (const id of ['a1', 'a2', 'a3']) {
      history.push(assistant(id, true), tool(id))
      finished.push(id)
      requests.push({ messages: [...history], finished: [...finished] })
    }
    history.push(assistant('a4', false))
    finished.push('a4')
    history.push(user('u2'))
    requests.push({ messages: [...history], finished: [...finished] })
    history.push(assistant('a5', true), tool('a5'))
    finished.push('a5')
    requests.push({ messages: [...history], finished: [...finished] })

    const placed = requests.map(({ messages, finished: done }) =>
      shapeOf(placeMeterLines(messages, map(...done))),
    )
    placed.forEach((current, index) => {
      if (index === 0) return
      expect(current.slice(0, placed[index - 1]?.length ?? 0)).toEqual(
        placed[index - 1] ?? [],
      )
    })
    expect(placed.at(-1)).toEqual([
      'u1',
      'a1',
      'tool',
      'LINE a1',
      'a2',
      'tool',
      'LINE a2',
      'a3',
      'tool',
      'LINE a3',
      'a4',
      'LINE a4',
      'u2',
      'a5',
      'tool',
      'LINE a5',
    ])
  })
})
