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

describe('the shipped orchestrator file', () => {
  test('is the one primary agent, model-free, with an explicit temperature', () => {
    const agent = extractAgentFrontmatter(
      fs.readFileSync(ORCHESTRATOR_FILE, 'utf8'),
    )
    expect(agent.name).toBe('orchestrator')
    expect(agent.mode).toBe('primary')
    expect(agent.model).toBeUndefined()
    expect(typeof agent.temperature).toBe('number')
  })

  test('keeps its base text to about nine hundred words', () => {
    const words = BASE.split(/\s+/).filter(Boolean).length
    expect(words).toBeGreaterThan(300)
    expect(words).toBeLessThanOrEqual(900)
  })

  test('carries no digit, date or id: the base text is stable input', () => {
    // The numbered council steps are list markers, not counts.
    expect(BASE.replaceAll(/^\d+\.\s/gm, '')).not.toMatch(/\d/)
    expect(BASE).not.toMatch(/ses_[A-Za-z0-9]/)
  })
})

describe('composeOrchestratorPrompt: routing', () => {
  test.each(HOSTS)(
    '%s: routes all five roles by the artifact they produce',
    (host) => {
      const prompt = compose(host)
      for (const role of ['explorer', 'oracle', 'designer', 'fixer']) {
        expect(prompt).toContain(`\`${role}\``)
      }
      expect(prompt).toMatch(/council seats/i)
      expect(prompt).toContain('systematic-implementer')
      expect(prompt).toMatch(/reviewers, researchers/)
    },
  )

  test.each(HOSTS)(
    '%s: outside libraries and practices go to the research agents, and explorer keeps the local codebase',
    (host) => {
      const prompt = compose(host)
      // Native dispatch takes the bare agent name, not a qualified id.
      expect(prompt).toContain('`framework-docs-researcher`')
      expect(prompt).toContain('`best-practices-researcher`')
      expect(prompt).not.toContain('systematic:research:')
      const explorer = /^- `explorer`: .*$/m.exec(prompt)?.[0] ?? ''
      expect(explorer).toMatch(/local codebase/i)
      // Explorer is a scout that runs commands; it is not the route for libraries.
      expect(explorer).toMatch(/runs commands/i)
      expect(explorer).toMatch(/does not change repo source unless you ask/i)
      expect(explorer).not.toMatch(/read-only/i)
      const oracle = /^- `oracle`: .*$/m.exec(prompt)?.[0] ?? ''
      expect(oracle).toMatch(/runs read commands/i)
      expect(oracle).toMatch(/no file edits/i)
      expect(oracle).not.toMatch(/read-only/i)
    },
  )

  test('names the workflow as the authority and restates none of it', () => {
    expect(BASE).toMatch(/workflow is the authority/i)
  })

  test('requires a self-contained brief with scope and a validation owner', () => {
    expect(BASE).toMatch(/Brief each child/)
    expect(BASE).toMatch(/scope/i)
    expect(BASE).toMatch(/who validates/i)
  })

  test('treats a return as a claim to verify', () => {
    expect(BASE).toMatch(/return is a claim/i)
    expect(BASE).toMatch(/verified/i)
  })

  test('continues a finished child with the id the host section names, and treats a refused follow-up as final', () => {
    expect(BASE).not.toContain('task_id')
    expect(BASE).toMatch(/"This host" below names the field/)
    expect(BASE).toMatch(/refused follow-up is final/i)
    expect(BASE).toMatch(/do not start a replacement child/i)
  })

  test('allows one retry of a refusal that says ownership could not be verified, and keeps every other refusal final', () => {
    expect(BASE).toMatch(/could not be verified/)
    expect(BASE).toMatch(/retry the same call once/i)
    expect(BASE).toMatch(/second such answer as final/i)
    // The rule for a confirmed refusal is untouched.
    expect(BASE).toMatch(/refused follow-up is final/i)
    expect(BASE).toMatch(/do not start a replacement child/i)
  })

  test.each(HOSTS)(
    '%s: a refusal that says session reuse is disabled replaces only the refused child, after it stops, unless the workflow forbids a replacement',
    (host) => {
      const prompt = compose(host).replace(/\s+/g, ' ')
      // The exceptions are kinds of refusal, not a count.
      expect(prompt).toMatch(/Two kinds of refusal are not final\./)
      expect(prompt).not.toMatch(/Two refusals are not final/)
      // The workflow veto sits in the same sentence as the replacement dispatch.
      expect(prompt).toMatch(
        /says session reuse is disabled \([^)]*start a new task[^)]*\), replace only that child with a fresh dispatch, unless the workflow in progress forbids a replacement child \(`ce:review` marks a refused re-ask malformed and never replaces it\)\./i,
      )
      // The fallback is per child, not per session.
      expect(prompt).not.toMatch(/rest of the session/i)
      expect(prompt).not.toMatch(/dispatch fresh instead of continuing/i)
      expect(prompt).toMatch(/A later follow-up continues the replacement\./)
      // A child that may still be running stops before it is replaced.
      expect(prompt).toMatch(
        /If the refused child may still be running, wait for its report or confirmed stop before dispatching\./,
      )
      // The replacement keeps the original limits and carries findings as context.
      expect(prompt).toMatch(
        /Brief the replacement with the original scope and tool limits, its earlier findings as context, and the follow-up\./,
      )
      // Continuation stays the default for a follow-up.
      expect(prompt).toMatch(
        /To follow up on a finished child, call the same agent again/,
      )
    },
  )

  test.each(HOSTS)(
    '%s: an ownership or other refusal is still final, and the reuse rule has one source in the base text',
    (host) => {
      const prompt = compose(host).replace(/\s+/g, ' ')
      expect(prompt).toMatch(/refused follow-up is final/i)
      expect(prompt).toMatch(/do not start a replacement child/i)
      expect(prompt).toMatch(/second such answer as final/i)
      // The fresh dispatch is tied to the reuse refusal, not to any refusal.
      expect(prompt).not.toMatch(/ownership[^.]*dispatch a fresh child/i)
      expect(prompt.match(/session reuse is disabled/gi)).toHaveLength(1)
      expect(renderHostSection(host)).not.toMatch(/session reuse/i)
    },
  )

  test('the base text is host-neutral on dispatch mode: dependent work waits for the report, and it never says foreground', () => {
    expect(BASE).toMatch(
      /depends on a child's result waits for the child's report/i,
    )
    expect(BASE).not.toMatch(/foreground/i)
  })

  test('dispatches independent work in parallel, never polls, and wakes on a completion notice', () => {
    expect(BASE).toMatch(/independent work together/i)
    expect(BASE).toMatch(/never poll/i)
    expect(BASE).toMatch(/completion notice/i)
    expect(BASE).toMatch(/status only when/i)
  })
})

describe('composeOrchestratorPrompt: no skill authority', () => {
  test.each(HOSTS)(
    '%s: no skill index and no load-first instruction',
    (host) => {
      const prompt = compose(host, { seats: SEATS })
      expect(prompt).not.toMatch(/using-systematic/i)
      expect(prompt).not.toMatch(/\bload\b/i)
      expect(prompt).not.toMatch(/skill index|available skills|skill list/i)
      expect(prompt).not.toMatch(/systematic_skill/)
      expect(prompt).not.toMatch(/first,? (call|use|invoke)/i)
    },
  )
})

describe('composeOrchestratorPrompt: council procedure', () => {
  test('one entry per seat with a status from the four', () => {
    expect(BASE).toMatch(/one entry per seat/i)
    for (const status of ['valid', 'failed', 'malformed', 'unavailable']) {
      expect(BASE).toContain(`${status} (`)
    }
  })

  test('classifies as the plan does', () => {
    expect(BASE).toMatch(
      /valid \(a verdict with stance, reasoning and uncertainty\)/,
    )
    expect(BASE).toMatch(/failed \(child error, exhausted retry or cancel\)/)
    expect(BASE).toMatch(/malformed \(empty or unusable output\)/)
    expect(BASE).toMatch(
      /unavailable \(dispatch refused or the agent is missing\)/,
    )
  })

  test('synthesizes valid entries only and labels partial coverage', () => {
    expect(BASE).toMatch(/valid entries only/i)
    expect(BASE).toMatch(/label the result partial/i)
  })

  test('makes no recommendation when no entry is usable', () => {
    expect(BASE).toMatch(/no entry is valid, make no recommendation/i)
  })

  test('keeps dissent attributed to its seat', () => {
    expect(BASE).toMatch(/keep dissent/i)
    expect(BASE).toMatch(/attribute each view to its seat/i)
  })

  test('runs seats that share a provider one at a time and treats exhausted as failed', () => {
    expect(BASE).toMatch(/share a provider one at a time/i)
    expect(BASE).toMatch(/exhausts its retries is failed/i)
  })

  test('returns the synthesis and every seat entry', () => {
    expect(BASE).toMatch(/synthesis first, then every seat/i)
  })

  test('never shows one seat another seat view', () => {
    expect(BASE).toMatch(/never show one seat another/i)
  })
})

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

  test('v1 names the task tool and task_id, and v2 the subagent tool and sessionID', () => {
    const v1 = renderHostSection('opencode-v1')
    const v2 = renderHostSection('opencode-v2')
    expect(v1).toContain('`task`')
    expect(v1).toContain('`task_id`')
    expect(v1).not.toContain('sessionID')
    expect(v2).toContain('`subagent`')
    expect(v2).toContain('`sessionID`')
    expect(v2).not.toContain('task_id')
  })

  test('v1 says background dispatch needs the experimental flag and falls back to the foreground without it; v2 names no flag', () => {
    const v1 = renderHostSection('opencode-v1')
    expect(v1).toContain('OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true')
    expect(v1).toMatch(/without it/i)
    expect(v1).toMatch(/foreground/i)
    expect(v1).toMatch(/repeat the dispatch in the foreground/i)
    // The dispatch rule lives here: background is the default, and the
    // foreground is for a report that is the direct input to the next step
    // or for a host known to have the flag off.
    expect(v1).toMatch(/background is the default/i)
    expect(v1).toMatch(
      /foreground when the child's report is the direct input to your next step, or when you know the flag is off/i,
    )
    const v2 = renderHostSection('opencode-v2')
    expect(v2).not.toContain('OPENCODE_')
    expect(v2).not.toMatch(/foreground/i)
    expect(v2).toMatch(/returns a handle/i)
    expect(v2).toMatch(/waits for that report/i)
  })

  test('the v1 host text and the v1 profile give the same rule when the flag state is unknown: try background, fall back only on rejection', () => {
    const v1 = renderHostSection('opencode-v1')
    const profile = fs
      .readFileSync(
        fileURLToPath(
          new URL(
            '../../skills/using-systematic/references/opencode-profile.md',
            import.meta.url,
          ),
        ),
        'utf8',
      )
      .replace(/\s+/g, ' ')
    for (const text of [v1, profile]) {
      expect(text).toMatch(/background[^.]*default/i)
      expect(text).toMatch(
        /direct input to your next step, or when you know the flag is off/i,
      )
      expect(text).toMatch(
        /host rejects[^.]*(repeat|dispatch)[^.]*in the foreground/i,
      )
      expect(text).not.toMatch(/(off or unknown|unknown[^.]*foreground)/i)
    }
    expect(profile).toMatch(
      /do not know the flag state, try `background: true`/i,
    )
  })

  test('the composed v2 prompt never names the v1 resume field', () => {
    expect(
      composeOrchestratorPrompt({
        base: BASE,
        host: 'opencode-v2',
        seats: {},
      }),
    ).not.toContain('task_id')
  })

  test('says each tool refuses a child the caller did not dispatch, naming no id', () => {
    for (const host of HOSTS) {
      expect(renderHostSection(host)).toMatch(/refuses? .*did not dispatch/i)
    }
  })

  test('is free of any digit, date or id', () => {
    for (const host of HOSTS) {
      expect(renderHostSection(host)).not.toMatch(/\d/)
    }
  })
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

  test.each(HOSTS)(
    '%s: carries no date or id outside the operator append',
    (host) => {
      const prompt = compose(host, { seats: SEATS })
      expect(prompt).not.toMatch(/\d{4}-\d{2}-\d{2}/)
      expect(prompt).not.toMatch(/ses_[A-Za-z0-9]/)
      expect(prompt).not.toMatch(/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/)
    },
  )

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

describe('the pinned prompt', () => {
  test.each(HOSTS)('%s: with seats and no append', (host) => {
    expect(compose(host, { seats: SEATS })).toMatchSnapshot()
  })

  test.each(HOSTS)('%s: with seats and an append', (host) => {
    expect(
      compose(host, { seats: SEATS, routingAppend: APPEND }),
    ).toMatchSnapshot()
  })

  test.each(HOSTS)('%s: with no seats', (host) => {
    expect(compose(host)).toMatchSnapshot()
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
