import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { extractAgentFrontmatter } from '../../src/lib/agents.js'
import {
  CHILD_CONTROL_TOOL_NAMES,
  composeOrchestratorPrompt,
  type OrchestratorHost,
  providerOf,
  renderHostSection,
  renderRoster,
} from '../../src/lib/orchestrator.js'

const ORCHESTRATOR_FILE = fileURLToPath(
  new URL('../../agents/workflow/orchestrator.md', import.meta.url),
)
const BASE = extractAgentFrontmatter(
  fs.readFileSync(ORCHESTRATOR_FILE, 'utf8'),
).prompt

const SEATS = {
  'seat-openai': { model: 'openai/gpt-6-astra', variant: 'high' },
  'seat-anthropic': { model: 'anthropic/claude-opus-5-5' },
  'seat-anthropic-2': { model: 'anthropic/claude-sonnet-5-5' },
}

const APPEND = 'Route every `fast-generic` task for logs to the cheap agent.'

function compose(
  host: OrchestratorHost,
  options: {
    seats?: typeof SEATS
    routingAppend?: string
  } = {},
): string {
  return composeOrchestratorPrompt({
    base: BASE,
    host,
    ...(options.seats !== undefined && { seats: options.seats }),
    ...(options.routingAppend !== undefined && {
      routingAppend: options.routingAppend,
    }),
  })
}

const HOSTS: OrchestratorHost[] = ['opencode-v1', 'opencode-v2']

describe('the roster', () => {
  test('lists seats in sorted order with their providers', () => {
    const roster = renderRoster(SEATS)
    const names = [...roster.matchAll(/^- `([^`]+)`/gm)].map((m) => m[1])
    expect(names).toEqual(['seat-anthropic', 'seat-anthropic-2', 'seat-openai'])
    expect(roster).toContain('`seat-openai` (provider `openai`)')
    expect(roster).toContain('`seat-anthropic` (provider `anthropic`)')
  })

  test('is independent of the order the seats were written in', () => {
    const reversed = Object.fromEntries(Object.entries(SEATS).reverse())
    expect(renderRoster(reversed)).toBe(renderRoster(SEATS))
  })

  test('marks seats that share a provider to run one at a time', () => {
    const roster = renderRoster(SEATS)
    expect(roster).toContain('One at a time')
    expect(roster).toMatch(/`seat-anthropic`, `seat-anthropic-2`/)
    // The lone openai seat is not in a one-at-a-time group.
    expect(roster).not.toMatch(/One at a time[^\n]*seat-openai/)
  })

  test('with all seats on different providers nothing is marked sequential', () => {
    const roster = renderRoster({
      a: { model: 'openai/x' },
      b: { model: 'anthropic/y' },
    })
    expect(roster).not.toContain('One at a time')
    expect(roster).toMatch(/in parallel/i)
  })

  test('with no seats the bundled councillor is the single seat', () => {
    const roster = renderRoster(undefined)
    expect(roster).toContain('`councillor`')
    expect(roster).not.toContain('One at a time')
    expect(renderRoster({})).toBe(roster)
  })

  test('takes the provider from the model prefix', () => {
    expect(providerOf('openai/gpt-6-astra')).toBe('openai')
    expect(providerOf('github-copilot/gpt-5/mini')).toBe('github-copilot')
  })

  test('carries no model id, variant or count: only seat and provider', () => {
    const roster = renderRoster(SEATS)
    expect(roster).not.toContain('gpt-6-astra')
    expect(roster).not.toContain('high')
    expect(roster).not.toMatch(/\d seats?\b/)
  })
})

describe('the host section (child-control tools)', () => {
  test.each(HOSTS)(
    '%s: names exactly the three child-control tools',
    (host) => {
      const section = renderHostSection(host)
      expect(
        [...section.matchAll(/systematic_task_[a-z]+/g)].map((m) => m[0]),
      ).toEqual([...CHILD_CONTROL_TOOL_NAMES])
      expect(CHILD_CONTROL_TOOL_NAMES).toEqual([
        'systematic_task_message',
        'systematic_task_status',
        'systematic_task_cancel',
      ])
    },
  )
})

describe('composeOrchestratorPrompt: assembly and stability', () => {
  test.each(HOSTS)(
    '%s: base text, roster, host section, then the append, in that order',
    (host) => {
      const prompt = compose(host, { seats: SEATS, routingAppend: APPEND })
      const at = (needle: string) => prompt.indexOf(needle)
      expect(at(BASE)).toBe(0)
      expect(at('Council roster')).toBeGreaterThan(BASE.length - 1)
      expect(at('systematic_task_message')).toBeGreaterThan(
        at('Council roster'),
      )
      expect(at(APPEND)).toBeGreaterThan(at('systematic_task_cancel'))
      expect(prompt.endsWith(APPEND)).toBe(true)
    },
  )

  test.each(HOSTS)(
    '%s: an append is appended, never replaces: the prompt differs only by the tail',
    (host) => {
      const without = compose(host, { seats: SEATS })
      const withAppend = compose(host, { seats: SEATS, routingAppend: APPEND })
      expect(withAppend.startsWith(without)).toBe(true)
      expect(withAppend.slice(without.length)).toContain(APPEND)
      expect(withAppend.length).toBeGreaterThan(without.length)
    },
  )

  test('an append of only whitespace changes nothing', () => {
    expect(compose('opencode-v1', { routingAppend: '  \n' })).toBe(
      compose('opencode-v1'),
    )
  })

  test.each(HOSTS)('%s: composing twice gives the same bytes', (host) => {
    expect(compose(host, { seats: SEATS, routingAppend: APPEND })).toBe(
      compose(host, { seats: SEATS, routingAppend: APPEND }),
    )
  })

  test('the two hosts differ only in the host section', () => {
    const v1 = compose('opencode-v1', { seats: SEATS, routingAppend: APPEND })
    const v2 = compose('opencode-v2', { seats: SEATS, routingAppend: APPEND })
    const shared = (prompt: string) =>
      prompt.slice(0, prompt.indexOf('## This host'))
    const tail = (prompt: string) =>
      prompt.slice(prompt.indexOf('Each of the three refuses'))
    expect(shared(v1)).toBe(shared(v2))
    expect(shared(v1).length).toBeGreaterThan(BASE.length)
    expect(tail(v1)).toBe(tail(v2))
    expect(v1).not.toBe(v2)
  })
})

describe('composeOrchestratorPrompt: only the agents the plan emitted are routed to', () => {
  const ALL = [
    'explorer',
    'oracle',
    'designer',
    'fixer',
    'councillor',
    'framework-docs-researcher',
    'best-practices-researcher',
  ]
  const routeLine = (role: string) => new RegExp(`^- \`${role}\`: `, 'm')

  function composeFor(emitted: readonly string[], seats?: typeof SEATS) {
    return composeOrchestratorPrompt({
      base: BASE,
      host: 'opencode-v1',
      agents: emitted,
      ...(seats !== undefined && { seats }),
    })
  }

  test('with every role emitted the prompt is the same bytes as with no list given', () => {
    expect(composeFor(ALL)).toBe(compose('opencode-v1'))
  })

  test.each(['explorer', 'oracle', 'designer', 'fixer'])(
    'a disabled %s has no route line and the other roles keep theirs',
    (role) => {
      const prompt = composeFor(ALL.filter((name) => name !== role))
      expect(prompt).not.toMatch(routeLine(role))
      for (const other of ['explorer', 'oracle', 'designer', 'fixer']) {
        if (other !== role) expect(prompt).toMatch(routeLine(other))
      }
      expect(prompt).toContain('systematic-implementer')
    },
  )

  test.each(['framework-docs-researcher', 'best-practices-researcher'])(
    'a disabled %s has no route and the other researcher keeps its own',
    (name) => {
      const researchers = [
        'framework-docs-researcher',
        'best-practices-researcher',
      ]
      const prompt = composeFor(ALL.filter((agent) => agent !== name))
      expect(prompt).not.toContain(`\`${name}\``)
      for (const other of researchers) {
        if (other !== name) expect(prompt).toContain(`\`${other}\``)
      }
    },
  )

  test('a disabled councillor with no seats leaves no council section, roster or council route', () => {
    const prompt = composeFor(ALL.filter((name) => name !== 'councillor'))
    expect(prompt).not.toContain('## Council')
    expect(prompt).not.toContain('## Council roster')
    expect(prompt).not.toMatch(/Council seats:/)
    expect(prompt).not.toContain('`councillor`')
    expect(prompt).not.toMatch(/the roster below/i)
    // The rest is intact: the host section and every other route.
    expect(prompt).toContain('## This host')
    expect(prompt).toMatch(routeLine('oracle'))
  })

  test('a disabled councillor with seats keeps the council and lists only the seats', () => {
    const prompt = composeFor(
      ALL.filter((name) => name !== 'councillor'),
      SEATS,
    )
    expect(prompt).toContain('## Council\n')
    expect(prompt).toContain('`seat-openai` (provider `openai`)')
    expect(prompt).not.toContain('`councillor`')
  })

  test('the operator append still ends the prompt', () => {
    const prompt = composeOrchestratorPrompt({
      base: BASE,
      host: 'opencode-v1',
      agents: ALL.filter((name) => name !== 'councillor'),
      routingAppend: APPEND,
    })
    expect(prompt.endsWith(APPEND)).toBe(true)
  })

  test('the same emitted set gives the same bytes every time', () => {
    const list = ALL.filter((name) => name !== 'fixer')
    expect(composeFor(list)).toBe(composeFor([...list].reverse()))
  })
})

describe('pruning the council keeps every section that is not the council', () => {
  const BASE_WITH_TAIL = [
    'Intro.',
    '',
    '## Choose',
    '',
    '- Council seats: one decision that needs several views.',
    '- `oracle`: a hard decision.',
    '',
    '## Council',
    '',
    'Run the seats.',
    '',
    '### Statuses',
    '',
    'valid, failed.',
    '',
    '## After the council',
    '',
    'This section must survive.',
    '',
    '# Appendix',
    '',
    'So must this one.',
  ].join('\n')

  function composeWithout(agents: readonly string[]) {
    return composeOrchestratorPrompt({
      base: BASE_WITH_TAIL,
      host: 'opencode-v1',
      agents,
    })
  }

  test('with no council the council section and its subsections go and the sections after it stay', () => {
    const prompt = composeWithout(['oracle'])
    expect(prompt).not.toContain('## Council\n')
    expect(prompt).not.toContain('Run the seats.')
    expect(prompt).not.toContain('### Statuses')
    expect(prompt).not.toMatch(/Council seats:/)
    expect(prompt).toContain(
      '## After the council\n\nThis section must survive.',
    )
    expect(prompt).toContain('# Appendix\n\nSo must this one.')
    expect(prompt).toContain('## This host')
  })

  test('with a council nothing is removed from that base', () => {
    const prompt = composeWithout(['oracle', 'councillor'])
    expect(prompt).toContain('Run the seats.')
    expect(prompt).toContain('## After the council')
  })
})
