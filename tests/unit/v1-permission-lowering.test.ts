/**
 * The v1 adapter lowers an agent's written rule list to one object per
 * permission name. These tests ask the written list and the lowered object the
 * same questions the host asks, and compare the answers.
 */
import { describe, expect, spyOn, test } from 'bun:test'
import type {
  PermissionRuleTriple,
  PlannedAgent,
} from '../../src/lib/asset-plan.js'
import {
  foldPermissionRulesToV1Map,
  toV1AgentConfig,
} from '../../src/lib/config-handler.js'
import {
  evaluate,
  exactNames,
  flattenV1Permission,
  isPreApproved,
  isToolHidden,
  type PermissionRule,
  type RuleSetting,
} from '../helpers/permission-evaluator.js'

const rule = (
  permission: string,
  pattern: string,
  setting: RuleSetting,
): PermissionRule => ({ permission, pattern, setting })

const fromList = (
  permission: string,
  pattern: string,
  setting: RuleSetting,
): PermissionRuleTriple => ({
  permission,
  pattern,
  setting,
  fromSkillsList: true,
})

function lowered(rules: readonly PermissionRuleTriple[]): PermissionRule[] {
  return flattenV1Permission(foldPermissionRulesToV1Map(rules) ?? {})
}

function entriesOf(
  folded: ReturnType<typeof foldPermissionRulesToV1Map>,
): [string, [string, string][]][] {
  return Object.entries(folded ?? {}).map(([name, entry]) => [
    name,
    Object.entries(entry),
  ])
}

describe('foldPermissionRulesToV1Map: the written order resolves on v1', () => {
  test('category * allow then agent bash deny: bash is denied', () => {
    const rules = lowered([
      rule('bash', '*', 'deny'),
      rule('*', '*', 'allow'),
      rule('bash', '*', 'deny'),
    ])

    expect(evaluate(rules, 'bash', 'ls')).toBe('deny')
    expect(isToolHidden(rules, 'bash')).toBe(true)
    expect(evaluate(rules, 'webfetch', 'x')).toBe('allow')
  })

  test('category * deny then agent webfetch allow: webfetch is allowed', () => {
    const rules = lowered([
      rule('webfetch', '*', 'deny'),
      rule('*', '*', 'deny'),
      rule('webfetch', '*', 'allow'),
    ])

    expect(evaluate(rules, 'webfetch', 'https://example.com')).toBe('allow')
    expect(isToolHidden(rules, 'webfetch')).toBe(false)
    expect(evaluate(rules, 'bash', 'ls')).toBe('deny')
  })

  test('a scoped allow, a star deny, then another scoped allow: both scopes keep their own answer', () => {
    const folded = foldPermissionRulesToV1Map([
      rule('read', 'docs/**', 'allow'),
      rule('*', '*', 'deny'),
      rule('read', 'src/**', 'allow'),
    ])

    expect(entriesOf(folded)).toEqual([
      ['*', [['*', 'deny']]],
      [
        'read',
        [
          ['docs/**', 'allow'],
          ['*', 'deny'],
          ['src/**', 'allow'],
        ],
      ],
    ])
    const rules = flattenV1Permission(folded ?? {})
    expect(evaluate(rules, 'read', 'src/x')).toBe('allow')
    expect(evaluate(rules, 'read', 'docs/x')).toBe('deny')
    expect(evaluate(rules, 'bash', 'ls')).toBe('deny')
  })
})

describe('foldPermissionRulesToV1Map: lowering edge cases', () => {
  test('a star rule written before a name and none after leaves that name with its own rules', () => {
    const folded = foldPermissionRulesToV1Map([
      rule('*', '*', 'deny'),
      rule('read', 'src/**', 'allow'),
    ])

    expect(entriesOf(folded)).toEqual([
      ['*', [['*', 'deny']]],
      ['read', [['src/**', 'allow']]],
    ])
  })

  test('a name with no rule of its own gets no entry under a star rule', () => {
    const folded = foldPermissionRulesToV1Map([
      rule('read', 'src/**', 'allow'),
      rule('*', '*', 'deny'),
    ])

    expect(Object.keys(folded ?? {})).toEqual(['*', 'read'])
    expect(Object.keys(folded ?? {})).not.toContain('bash')
  })

  test('a wildcard name that matches no other written name receives the later star rule', () => {
    let fellBack = false
    const folded = foldPermissionRulesToV1Map(
      [
        rule('*', '*', 'ask'),
        rule('mcp_*', '*', 'allow'),
        rule('*', 'x', 'deny'),
      ],
      () => {
        fellBack = true
      },
    )

    expect(fellBack).toBe(false)
    expect(entriesOf(folded)).toEqual([
      [
        '*',
        [
          ['*', 'ask'],
          ['x', 'deny'],
        ],
      ],
      [
        'mcp_*',
        [
          ['*', 'allow'],
          ['x', 'deny'],
        ],
      ],
    ])
  })

  const OUTPUT_GLOB = '/home/u/.local/share/opencode/tool-output/*'
  const foldReporting = (rules: PermissionRule[]) => {
    let fellBack = false
    const folded = foldPermissionRulesToV1Map(rules, () => {
      fellBack = true
    })
    return { folded, fellBack }
  }

  test("a star rule that would replace a deny of the host tool-output directory keeps today's fold, so the host still finds the deny", () => {
    const { folded, fellBack } = foldReporting([
      rule('external_directory', OUTPUT_GLOB, 'deny'),
      rule('*', OUTPUT_GLOB, 'ask'),
    ])

    expect(fellBack).toBe(true)
    expect(entriesOf(folded)).toEqual([
      ['external_directory', [[OUTPUT_GLOB, 'deny']]],
      ['*', [[OUTPUT_GLOB, 'ask']]],
    ])
  })

  test("a star deny of the host tool-output directory that would add a named deny keeps today's fold", () => {
    const { fellBack } = foldReporting([
      rule('external_directory', 'docs/**', 'allow'),
      rule('*', OUTPUT_GLOB, 'deny'),
    ])

    expect(fellBack).toBe(true)
  })

  test('a tool-output deny that a later named rule restores is lowered, not grouped', () => {
    const { folded, fellBack } = foldReporting([
      rule('external_directory', OUTPUT_GLOB, 'deny'),
      rule('*', OUTPUT_GLOB, 'ask'),
      rule('external_directory', OUTPUT_GLOB, 'deny'),
    ])

    expect(fellBack).toBe(false)
    expect(entriesOf(folded)).toEqual([
      ['*', [[OUTPUT_GLOB, 'ask']]],
      ['external_directory', [[OUTPUT_GLOB, 'deny']]],
    ])
  })

  test('an external_directory deny for any other pattern does not stop the lowering: a later agent deny still beats the category wildcard', () => {
    const written = [
      rule('bash', '*', 'deny'),
      rule('external_directory', '*', 'deny'),
      rule('*', '*', 'allow'),
      rule('external_directory', '*', 'deny'),
      rule('bash', '*', 'deny'),
    ]
    const { folded, fellBack } = foldReporting(written)
    const read = flattenV1Permission(folded ?? {})

    expect(fellBack).toBe(false)
    expect(isToolHidden(read, 'bash')).toBe(true)
    expect(evaluate(read, 'external_directory', '/x')).toBe('deny')
    expect(evaluate(read, 'read', '/x')).toBe('allow')
  })

  test('a star rule written after an external_directory deny for another pattern wins, as written', () => {
    const { folded, fellBack } = foldReporting([
      rule('external_directory', '*', 'deny'),
      rule('*', '*', 'allow'),
    ])

    expect(fellBack).toBe(false)
    expect(
      evaluate(flattenV1Permission(folded ?? {}), 'external_directory', '/x'),
    ).toBe('allow')
  })

  test("names that differ only by case keep today's entries when a copy is needed, with the final deny last: a read outside the scoped pattern stays denied", () => {
    const written = [
      rule('*', '*', 'ask'),
      rule('read', '*', 'deny'),
      rule('READ', 'docs/**', 'ask'),
      rule('*', '*', 'allow'),
      rule('read', '*', 'deny'),
    ]
    const { folded, fellBack } = foldReporting(written)

    expect(fellBack).toBe(true)
    expect(folded).toEqual(groupedObject(groupByName(written)))
    expect(entriesOf(folded)).toContainEqual(['READ', [['docs/**', 'ask']]])
    expect(entriesOf(folded).at(-1)).toEqual(['read', [['*', 'deny']]])
  })

  test('an unrelated wildcard name does not stop the lowering: a deny written after a star allow holds', () => {
    const written = [
      rule('edit', '*', 'deny'),
      rule('*', '*', 'allow'),
      rule('mcp_*', '*', 'allow'),
      rule('edit', '*', 'deny'),
    ]
    const { folded, fellBack } = foldReporting(written)
    const read = flattenV1Permission(folded ?? {})

    expect(fellBack).toBe(false)
    expect(isToolHidden(read, 'edit')).toBe(true)
    expect(evaluate(read, 'mcp_x', 'y')).toBe('allow')
    expect(evaluate(read, 'read', 'y')).toBe('allow')
  })

  test("two wildcard names keep today's fold when a copy is needed, because they may match one tool", () => {
    const written = [
      rule('mcp_*', '*', 'deny'),
      rule('mcp_github_*', '*', 'allow'),
      rule('*', '*', 'ask'),
    ]
    const { folded, fellBack } = foldReporting(written)

    expect(fellBack).toBe(true)
    expect(folded).toEqual(groupedObject(groupByName(written)))
  })

  test("a wildcard name that matches another written name only by case keeps today's fold", () => {
    const written = [
      rule('MCP_x', '*', 'deny'),
      rule('mcp_*', '*', 'allow'),
      rule('*', '*', 'ask'),
    ]
    const { fellBack } = foldReporting(written)

    expect(fellBack).toBe(true)
  })

  test.each([
    ['a trailing " *", which v1 treats as optional', 'read', 'read *'],
    ['case', 'READ_file', 'read_*'],
    ['a backslash where the other name has a slash', 'a/bc', 'a\\b*'],
    [
      'a wildcard with no literal start, which is not compared',
      'edit',
      '*_tool',
    ],
    ['a question mark', 'ab', 'a?'],
  ])(
    "a wildcard name that may match another name, through %s, keeps today's fold",
    (_case, exact, wildcard) => {
      const written = [
        rule('*', '*', 'ask'),
        rule(exact, '*', 'allow'),
        rule(wildcard, '*', 'allow'),
        rule('*', '*', 'deny'),
        rule(exact, '*', 'allow'),
      ]
      const { folded, fellBack } = foldReporting(written)

      expect(fellBack).toBe(true)
      expect(folded).toEqual(groupedObject(groupByName(written)))
      expect(evaluate(flattenV1Permission(folded ?? {}), exact, 'x')).toBe(
        'allow',
      )
    },
  )

  test('with no star rule, a wildcard name written between two rules of a name it may match is reported when the last rule is not a deny of everything, and the output is the grouping', () => {
    const written = [
      rule('edit', '*', 'deny'),
      rule('ed*', '*', 'allow'),
      rule('edit', 'src/**', 'deny'),
    ]
    const { folded, fellBack } = foldReporting(written)

    expect(fellBack).toBe(true)
    expect(folded).toEqual(groupedObject(groupByName(written)))
  })

  test('with no star rule, a name that ends on a deny of everything is not reported: its entry is emitted last', () => {
    const { folded, fellBack } = foldReporting([
      rule('edit', '*', 'deny'),
      rule('ed*', '*', 'allow'),
      rule('edit', '*', 'deny'),
    ])

    expect(fellBack).toBe(false)
    expect(Object.keys(folded ?? {})).toEqual(['ed*', 'edit'])
  })

  test('with no star rule, an exact name written after a wildcard name it may match is not reported: the later entry wins as written', () => {
    const { folded, fellBack } = foldReporting([
      rule('ed*', '*', 'allow'),
      rule('edit', '*', 'deny'),
    ])

    expect(fellBack).toBe(false)
    expect(isToolHidden(flattenV1Permission(folded ?? {}), 'edit')).toBe(true)
  })

  test('with no star rule, a wildcard name that cannot match the interleaved name is not reported', () => {
    const { fellBack } = foldReporting([
      rule('edit', '*', 'deny'),
      rule('mcp_*', '*', 'allow'),
      rule('edit', '*', 'deny'),
    ])

    expect(fellBack).toBe(false)
  })

  test('a wildcard name written after every star rule needs no copy and does not fall back', () => {
    let fellBack = false
    const folded = foldPermissionRulesToV1Map(
      [
        rule('*', '*', 'deny'),
        rule('mcp_*', '*', 'allow'),
        rule('mcp_x', '*', 'deny'),
      ],
      () => {
        fellBack = true
      },
    )

    expect(fellBack).toBe(false)
    expect(entriesOf(folded)).toEqual([
      ['*', [['*', 'deny']]],
      ['mcp_*', [['*', 'allow']]],
      ['mcp_x', [['*', 'deny']]],
    ])
  })

  test("an integer-like pattern that would reorder a copied entry keeps today's fold and warns once, naming the agent", () => {
    const rules = [rule('skill', '*', 'allow'), rule('*', '1', 'deny')]
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const planned: PlannedAgent = {
        name: 'fixture-agent',
        config: {},
        permission: { kind: 'managed', rules },
      }
      const reported = new Set<string>()
      const permission = toV1AgentConfig(planned, reported).permission
      toV1AgentConfig(planned, reported)
      const folded = foldPermissionRulesToV1Map(rules, () => {})

      expect(JSON.stringify(permission)).toBe(
        JSON.stringify({ skill: { '*': 'allow' }, '*': { '1': 'deny' } }),
      )
      // Skill `1` stays denied: the `*` entry is read after the `skill` entry.
      expect(evaluate(flattenV1Permission(folded ?? {}), 'skill', '1')).toBe(
        'deny',
      )
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]?.[0])).toContain('fixture-agent')
    } finally {
      warn.mockRestore()
    }
  })

  test('a config with no star rule never falls back, even with an integer-like pattern', () => {
    let fellBack = false
    const folded = foldPermissionRulesToV1Map(
      [rule('skill', '*', 'allow'), rule('skill', '1', 'deny')],
      () => {
        fellBack = true
      },
    )

    expect(fellBack).toBe(false)
    expect(entriesOf(folded)).toEqual([
      [
        'skill',
        [
          ['1', 'deny'],
          ['*', 'allow'],
        ],
      ],
    ])
  })
})

describe('foldPermissionRulesToV1Map: the skills mirror reads surviving rules only', () => {
  test('a later skills list overrides an earlier deny on the prefixed name', () => {
    const folded = foldPermissionRulesToV1Map([
      rule('skill', 'systematic:x', 'deny'),
      fromList('skill', '*', 'deny'),
      fromList('skill', 'x', 'allow'),
    ])

    expect(entriesOf(folded)).toEqual([
      [
        'skill',
        [
          ['*', 'deny'],
          ['x', 'allow'],
          ['systematic:x', 'allow'],
        ],
      ],
    ])
  })

  test('a later prefixed wildcard ask still applies after the mirror', () => {
    const folded = foldPermissionRulesToV1Map([
      rule('skill', 'systematic:x', 'deny'),
      fromList('skill', '*', 'deny'),
      fromList('skill', 'x', 'allow'),
      rule('skill', 'systematic:*', 'ask'),
    ])

    expect(entriesOf(folded)).toEqual([
      [
        'skill',
        [
          ['*', 'deny'],
          ['x', 'allow'],
          ['systematic:x', 'allow'],
          ['systematic:*', 'ask'],
        ],
      ],
    ])
  })

  test('a skills list then a hand-written deny for the same skill emits no prefixed allow', () => {
    const folded = foldPermissionRulesToV1Map([
      fromList('skill', '*', 'deny'),
      fromList('skill', 'x', 'allow'),
      rule('skill', 'x', 'deny'),
    ])

    expect(entriesOf(folded)).toEqual([
      [
        'skill',
        [
          ['*', 'deny'],
          ['x', 'deny'],
        ],
      ],
    ])
  })

  test('a list allow that a later list repeats is mirrored once, after the surviving rule', () => {
    const folded = foldPermissionRulesToV1Map([
      fromList('skill', '*', 'deny'),
      fromList('skill', 'x', 'allow'),
      fromList('skill', '*', 'deny'),
      fromList('skill', 'y', 'allow'),
      fromList('skill', 'x', 'allow'),
    ])

    expect(entriesOf(folded)).toEqual([
      [
        'skill',
        [
          ['*', 'deny'],
          ['y', 'allow'],
          ['systematic:y', 'allow'],
          ['x', 'allow'],
          ['systematic:x', 'allow'],
        ],
      ],
    ])
  })

  test('a star rule copied into the skill entry is not treated as a list rule', () => {
    const folded = foldPermissionRulesToV1Map([
      fromList('skill', '*', 'deny'),
      fromList('skill', 'a', 'allow'),
      rule('*', 'b', 'allow'),
    ])

    expect(entriesOf(folded)).toEqual([
      ['*', [['b', 'allow']]],
      [
        'skill',
        [
          ['*', 'deny'],
          ['a', 'allow'],
          ['systematic:a', 'allow'],
          ['b', 'allow'],
        ],
      ],
    ])
  })
})

// --- Exhaustive check ------------------------------------------------------

// The two tests here with a 30 s timeout take 1.5 to 3 seconds of pure CPU when
// run alone, and a loaded machine pushes that past Bun's 5 second default.

type Entry = [pattern: string, setting: RuleSetting][]
type Grouped = [name: string, entry: Entry][]

/** Today's fold on a written list: names by first appearance, patterns last-set. */
function groupByName(rules: readonly PermissionRule[]): Grouped {
  const grouped: Grouped = []
  for (const { permission, pattern, setting } of rules) {
    let slot = grouped.find(([name]) => name === permission)
    if (slot === undefined) {
      slot = [permission, []]
      grouped.push(slot)
    }
    const at = slot[1].findIndex(([existing]) => existing === pattern)
    if (at >= 0) slot[1].splice(at, 1)
    slot[1].push([pattern, setting])
  }
  return grouped
}

function groupedObject(grouped: Grouped) {
  const folded: Record<string, Record<string, RuleSetting>> = {}
  for (const [name, entry] of grouped) folded[name] = Object.fromEntries(entry)
  return folded
}

/** Some entry holds a key that the language lists out of its written order. */
function reordersAnEntry(grouped: Grouped): boolean {
  return grouped.some(([, entry]) => {
    const keys = Object.keys(Object.fromEntries(entry))
    return keys.some((key, i) => key !== entry[i]?.[0])
  })
}

const NAMES = ['*', 'a', 'b']
const PATTERNS = ['*', 'p', '1']
const SETTINGS: RuleSetting[] = ['allow', 'deny', 'ask']
const MAX_RULES = 4
const PROBE_NAMES = ['a', 'b', 'c']
const PROBE_RESOURCES = ['p', '1', 'z']

const ALPHABET: PermissionRule[] = NAMES.flatMap((name) =>
  PATTERNS.flatMap((pattern) =>
    SETTINGS.map((setting) => rule(name, pattern, setting)),
  ),
)

function show(rules: readonly PermissionRule[]): string {
  return rules
    .map((r) => `${r.permission}:${r.pattern}=${r.setting}`)
    .join(', ')
}

describe('foldPermissionRulesToV1Map: every written list up to four rules', () => {
  test("answers as the written list does, or equals today's fold", () => {
    const tally = {
      lists: 0,
      equalToday: 0,
      movedDeny: 0,
      fellBack: 0,
      compared: 0,
    }
    const failures: string[] = []
    const written: PermissionRule[] = []

    const check = (): void => {
      tally.lists += 1
      let fellBack = false
      const folded = foldPermissionRulesToV1Map(written, () => {
        fellBack = true
      })
      const hasStar = written.some((r) => r.permission === '*')
      const today = groupByName(written)

      if (!hasStar || fellBack) {
        if (fellBack) tally.fellBack += 1
        if (fellBack && !hasStar) failures.push(`fell back: ${show(written)}`)
        const grouped = groupedObject(today)
        if (JSON.stringify(folded) === JSON.stringify(grouped)) {
          tally.equalToday += 1
        } else if (fellBack && Bun.deepEquals(folded, grouped)) {
          // Same entries; a finally denied name was moved to the end.
          tally.movedDeny += 1
        } else {
          failures.push(`not today's fold: ${show(written)}`)
        }
        return
      }
      // An entry of a name's own rules that the language reorders is a limit
      // today's fold already has; no lowering can answer for it.
      if (reordersAnEntry(today)) return

      tally.compared += 1
      const read = flattenV1Permission(folded ?? {})
      const problems: string[] = []
      if (exactNames(written).join() !== exactNames(read).join()) {
        problems.push('names')
      }
      for (const name of PROBE_NAMES) {
        if (isToolHidden(written, name) !== isToolHidden(read, name)) {
          problems.push(`hidden(${name})`)
        }
        if (isPreApproved(written, name) !== isPreApproved(read, name)) {
          problems.push(`preApproved(${name})`)
        }
        for (const resource of PROBE_RESOURCES) {
          if (
            evaluate(written, name, resource) !== evaluate(read, name, resource)
          ) {
            problems.push(`evaluate(${name}, ${resource})`)
          }
        }
      }
      if (problems.length > 0) {
        failures.push(
          `${show(written)}\n  -> ${show(read)}\n  ${problems.join(' ')}`,
        )
      }
    }

    const walk = (): void => {
      if (written.length > 0) check()
      if (written.length === MAX_RULES || failures.length >= 8) return
      for (const next of ALPHABET) {
        written.push(next)
        walk()
        written.pop()
      }
    }
    walk()

    expect(failures).toEqual([])
    expect(tally.lists).toBe(551_880)
    expect(tally.compared).toBeGreaterThan(250_000)
    expect(tally.fellBack).toBeGreaterThan(0)
  }, 30_000)
})

describe('foldPermissionRulesToV1Map: a wildcard name other than * beside a name it matches', () => {
  test("a narrowing agent overlay keeps the exact tool it allows, as today's fold does", () => {
    const written = [
      rule('*', '*', 'ask'),
      rule('github_list_issues', '*', 'ask'),
      rule('github_*', '*', 'allow'),
      rule('*', '*', 'deny'),
      rule('github_list_issues', '*', 'allow'),
    ]
    let fellBack = false
    const folded = foldPermissionRulesToV1Map(written, () => {
      fellBack = true
    })
    const read = flattenV1Permission(folded ?? {})

    expect(fellBack).toBe(true)
    expect(folded).toEqual(groupedObject(groupByName(written)))
    expect(isToolHidden(read, 'github_list_issues')).toBe(false)
    expect(evaluate(read, 'github_list_issues', 'x')).toBe('allow')
  })

  test("every written list up to five rules is never wrong where today's fold is right", () => {
    const alphabet = ['*', 'a', 'a*'].flatMap((name) =>
      SETTINGS.map((setting) => rule(name, '*', setting)),
    )
    const probes = ['a', 'ab', 'c']
    const answers = (rules: readonly PermissionRule[]): string =>
      probes
        .map((name) =>
          [
            isToolHidden(rules, name),
            isPreApproved(rules, name),
            evaluate(rules, name, 'x'),
          ].join(),
        )
        .join('|')
    const tally = { lists: 0, improved: 0 }
    const failures: string[] = []
    const written: PermissionRule[] = []

    const check = (): void => {
      tally.lists += 1
      const want = answers(written)
      const folded = foldPermissionRulesToV1Map(written)
      const fresh = answers(flattenV1Permission(folded ?? {})) === want
      const today =
        answers(flattenV1Permission(groupedObject(groupByName(written)))) ===
        want
      if (today && !fresh) failures.push(show(written))
      if (!today && fresh) tally.improved += 1
    }
    const walk = (): void => {
      if (written.length > 0) check()
      if (written.length === 5 || failures.length >= 8) return
      for (const next of alphabet) {
        written.push(next)
        walk()
        written.pop()
      }
    }
    walk()

    expect(failures).toEqual([])
    expect(tally.lists).toBe(66_429)
    expect(tally.improved).toBeGreaterThan(0)
  })
})

describe('foldPermissionRulesToV1Map: a wildcard name that matches no other written name', () => {
  test('every written list up to five rules answers as the written list does', () => {
    const alphabet = ['*', 'a', 'b*'].flatMap((name) =>
      SETTINGS.map((setting) => rule(name, '*', setting)),
    )
    const probes = ['a', 'b', 'bc', 'c']
    const answers = (rules: readonly PermissionRule[]): string =>
      probes
        .map((name) =>
          [
            isToolHidden(rules, name),
            isPreApproved(rules, name),
            evaluate(rules, name, 'x'),
          ].join(),
        )
        .join('|')
    const tally = { lists: 0, fellBack: 0 }
    const failures: string[] = []
    const written: PermissionRule[] = []

    const check = (): void => {
      tally.lists += 1
      const folded = foldPermissionRulesToV1Map(written, () => {
        tally.fellBack += 1
      })
      if (answers(flattenV1Permission(folded ?? {})) !== answers(written)) {
        failures.push(show(written))
      }
    }
    const walk = (): void => {
      if (written.length > 0) check()
      if (written.length === 5 || failures.length >= 8) return
      for (const next of alphabet) {
        written.push(next)
        walk()
        written.pop()
      }
    }
    walk()

    expect(failures).toEqual([])
    expect(tally.lists).toBe(66_429)
    expect(tally.fellBack).toBe(0)
  })
})

describe('foldPermissionRulesToV1Map: a final bare deny of an exact name is emitted last', () => {
  const fold = (rules: PermissionRule[]) => {
    let fellBack = false
    const folded = foldPermissionRulesToV1Map(rules, () => {
      fellBack = true
    })
    return { folded, fellBack, read: flattenV1Permission(folded ?? {}) }
  }
  const sameAsGrouping = (rules: PermissionRule[]) =>
    expect(JSON.stringify(fold(rules).folded)).toBe(
      JSON.stringify(groupedObject(groupByName(rules))),
    )

  test('a wildcard name written between two denies of a name it matches no longer wins', () => {
    const { folded, read } = fold([
      rule('edit', '*', 'deny'),
      rule('ed*', '*', 'allow'),
      rule('edit', '*', 'deny'),
    ])

    expect(Object.keys(folded ?? {})).toEqual(['ed*', 'edit'])
    expect(isToolHidden(read, 'edit')).toBe(true)
    expect(evaluate(read, 'edit', 'src/a.ts')).toBe('deny')
    expect(evaluate(read, 'edx', 'y')).toBe('allow')
  })

  test.each([
    ['a question mark', 'e?it'],
    ['another case', 'ED*'],
    ['a leading wildcard', '*dit'],
  ])('it holds for a wildcard name with %s', (_case, wildcard) => {
    const { read } = fold([
      rule('edit', '*', 'deny'),
      rule(wildcard, '*', 'allow'),
      rule('edit', '*', 'deny'),
    ])

    expect(evaluate(read, 'edit', 'x')).toBe('deny')
  })

  test('it holds when the rules fall back to the grouping, where a star allow would otherwise come later', () => {
    const { fellBack, read } = fold([
      rule('edit', '*', 'deny'),
      rule('*', '*', 'allow'),
      rule('ed*', '*', 'ask'),
      rule('edit', '*', 'deny'),
    ])

    expect(fellBack).toBe(true)
    expect(isToolHidden(read, 'edit')).toBe(true)
    expect(evaluate(read, 'read', 'x')).toBe('allow')
  })

  test('no entry is added or removed by the move', () => {
    const written = [
      rule('task', '*', 'deny'),
      rule('todowrite', '*', 'deny'),
      rule('ta*', '*', 'allow'),
      rule('task', '*', 'deny'),
    ]

    expect(Object.keys(fold(written).folded ?? {}).sort()).toEqual(
      ['ta*', 'task', 'todowrite'].sort(),
    )
  })

  test.each([
    [
      'the wildcard name is written first',
      [rule('ed*', '*', 'allow'), rule('edit', '*', 'deny')],
    ],
    [
      'no other name can match it',
      [
        rule('edit', '*', 'deny'),
        rule('mcp_*', '*', 'allow'),
        rule('edit', '*', 'deny'),
      ],
    ],
    [
      'a later rule may match the name',
      [
        rule('edit', '*', 'deny'),
        rule('ed*', '*', 'allow'),
        rule('edit', '*', 'deny'),
        rule('ed*', '*', 'ask'),
      ],
    ],
    [
      'a later rule is written under the same name in another case',
      [
        rule('edit', '*', 'deny'),
        rule('ed*', '*', 'allow'),
        rule('edit', '*', 'deny'),
        rule('EDIT', '*', 'allow'),
      ],
    ],
    [
      'a later rule has a name outside ASCII, whose case rules are not compared',
      [
        rule('demo_\u03c2', '*', 'deny'),
        rule('demo_\u03c2*', '*', 'allow'),
        rule('demo_\u03c2', '*', 'deny'),
        rule('demo_\u03c3', '*', 'allow'),
      ],
    ],
    [
      'the final rule is a scoped deny',
      [
        rule('edit', '*', 'deny'),
        rule('ed*', '*', 'allow'),
        rule('edit', 'src/**', 'deny'),
      ],
    ],
    [
      'the final rule is an allow',
      [
        rule('edit', '*', 'deny'),
        rule('ed*', '*', 'deny'),
        rule('edit', '*', 'allow'),
      ],
    ],
    [
      'the name is integer-like, so the object would not keep it last',
      [
        rule('1', '*', 'deny'),
        rule('1*', '*', 'allow'),
        rule('1', '*', 'deny'),
      ],
    ],
  ])('the output is the grouping, byte for byte, when %s', (_case, written) =>
    sameAsGrouping(written),
  )

  test('every list up to five rules over *, a, a* and ab: a final bare deny holds, and nothing right becomes wrong', () => {
    const alphabet = ['*', 'a', 'a*', 'ab'].flatMap((name) =>
      SETTINGS.map((setting) => rule(name, '*', setting)),
    )
    const probes = ['a', 'ab', 'ax', 'z']
    const answers = (
      rules: readonly PermissionRule[],
      tools: readonly string[],
    ): string =>
      tools
        .map((name) =>
          [
            isToolHidden(rules, name),
            isPreApproved(rules, name),
            evaluate(rules, name, 'x'),
          ].join(),
        )
        .join('|')
    const endsDenied = (rules: readonly PermissionRule[], name: string) => {
      const last = rules.findLastIndex((r) => r.permission === name)
      return (
        last >= 0 &&
        rules[last]?.setting === 'deny' &&
        rules
          .slice(last + 1)
          .every((r) => r.permission === 'ab' || r.permission === 'a')
      )
    }
    const tally = { lists: 0, guaranteed: 0 }
    const failures: string[] = []
    const written: PermissionRule[] = []

    const check = (): void => {
      tally.lists += 1
      const read = flattenV1Permission(
        foldPermissionRulesToV1Map(written) ?? {},
      )
      const today = flattenV1Permission(groupedObject(groupByName(written)))
      for (const probe of probes) {
        const wanted = answers(written, [probe])
        if (
          answers(today, [probe]) === wanted &&
          answers(read, [probe]) !== wanted
        ) {
          failures.push(`regressed for ${probe}: ${show(written)}`)
        }
      }
      for (const name of ['a', 'ab']) {
        if (!endsDenied(written, name)) continue
        tally.guaranteed += 1
        if (evaluate(read, name, 'x') !== 'deny' || !isToolHidden(read, name)) {
          failures.push(`${name} not denied: ${show(written)}`)
        }
      }
    }
    const walk = (): void => {
      if (written.length > 0) check()
      if (written.length === 5 || failures.length >= 8) return
      for (const next of alphabet) {
        written.push(next)
        walk()
        written.pop()
      }
    }
    walk()

    expect(failures).toEqual([])
    expect(tally.lists).toBe(271_452)
    expect(tally.guaranteed).toBeGreaterThan(10_000)
  }, 30_000)
})
