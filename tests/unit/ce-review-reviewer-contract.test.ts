/**
 * Contract tests for what a `ce:review` reviewer is shown and must return.
 *
 * The reviewer template carries a reviewer-rooted schema view and one
 * populated example. These tests run that example, and a finding on a deleted
 * file, through the packaged validator's `screen` phase and through
 * `screenReviewReturn`, so the text a reviewer sees cannot drift from what
 * `screen` accepts. They also pin the contrast with a parent-owned payload.
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  generateReviewerReturnSchemaContent,
  REVIEWER_RETURN_SCHEMA_RELATIVE_PATH,
} from '../../scripts/generate-review-artifact-schema.js'
import { screenReviewReturn } from '../../src/lib/review-pipeline.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const VALIDATOR = path.join(
  REPO_ROOT,
  'skills/ce-review/scripts/validate-review.mjs',
)
const TEMPLATE = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/references/subagent-template.md'),
  'utf8',
)
const SKILL = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/SKILL.md'),
  'utf8',
)
function read(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}
const VIEW_PATH = path.join(REPO_ROOT, REVIEWER_RETURN_SCHEMA_RELATIVE_PATH)

const REVIEWER = 'correctness'

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error('expected an object')
  return value
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** The populated example, with the `{reviewer_name}` slot filled the way a spawn fills it. */
function templateExample(): JsonRecord {
  const match = /<example-return>\s*([\s\S]*?)\s*<\/example-return>/.exec(
    TEMPLATE,
  )
  if (!match?.[1]) throw new Error('template has no <example-return> block')
  const filled = match[1].replaceAll('{reviewer_name}', REVIEWER)
  return asRecord(JSON.parse(filled))
}

function packagedScreen(payload: unknown): { status: number; stdout: string } {
  const result = spawnSync(
    'node',
    [VALIDATOR, 'screen', '--reviewer', REVIEWER, '--harness', 'opencode'],
    { input: JSON.stringify(payload), encoding: 'utf8', timeout: 30_000 },
  )
  return { status: result.status ?? -1, stdout: result.stdout ?? '' }
}

function inProcessScreen(payload: unknown) {
  return screenReviewReturn({
    expected_reviewer: REVIEWER,
    invoking_harness: 'opencode',
    raw_return: JSON.stringify(payload),
  })
}

function firstFinding(example: JsonRecord): JsonRecord {
  const findings = example.findings
  if (!Array.isArray(findings)) throw new Error('example has no findings')
  return asRecord(findings[0])
}

describe('reviewer schema view', () => {
  const view = asRecord(JSON.parse(fs.readFileSync(VIEW_PATH, 'utf8')))
  const full = asRecord(
    JSON.parse(
      fs.readFileSync(
        path.join(
          REPO_ROOT,
          'skills/ce-review/references/findings-schema.json',
        ),
        'utf8',
      ),
    ),
  )

  test('the committed view is the generator output', () => {
    expect(fs.readFileSync(VIEW_PATH, 'utf8')).toBe(
      generateReviewerReturnSchemaContent(),
    )
  })

  test('the view is rooted at the reviewer return, not the parent record', () => {
    expect(view.$ref).toBe('#/definitions/subAgentReturn')
    expect(full.$ref).toBe('#/definitions/parentRecord')
  })

  test('the reviewer template slot is filled from the view, not the full schema', () => {
    expect(TEMPLATE).toContain('`references/reviewer-return-schema.json`')
    expect(TEMPLATE).not.toContain('`references/findings-schema.json`')
    expect(SKILL).toContain('`references/reviewer-return-schema.json`')
    expect(SKILL).not.toContain('`references/findings-schema.json`')
  })
})

describe('reviewer template example', () => {
  const view = asRecord(JSON.parse(fs.readFileSync(VIEW_PATH, 'utf8')))
  const definitions = asRecord(view.definitions)

  test('exits 0 through the packaged screen and admits one finding', () => {
    const result = packagedScreen(templateExample())

    expect(result.status, result.stdout).toBe(0)
    const output = asRecord(JSON.parse(result.stdout))
    expect(output.dispatch_outcome).toBe('findings')
    expect(output.admitted_findings).toHaveLength(1)
  })

  test('is admitted by screenReviewReturn', () => {
    expect(inProcessScreen(templateExample()).dispatch_outcome).toBe('findings')
  })

  test('carries every required field of the view and no field outside it', () => {
    const example = templateExample()
    const returnShape = asRecord(definitions.subAgentReturn)
    const findingShape = asRecord(definitions.subAgentFinding)

    expect(Object.keys(example).sort()).toEqual(
      [...(returnShape.required as string[])].sort(),
    )
    const finding = firstFinding(example)
    for (const name of findingShape.required as string[]) {
      expect(Object.keys(finding), name).toContain(name)
    }
    const allowed = Object.keys(asRecord(findingShape.properties))
    for (const name of Object.keys(finding)) {
      expect(allowed, name).toContain(name)
    }
  })

  test('populates residual_risks and testing_gaps', () => {
    const example = templateExample()

    expect((example.residual_risks as unknown[]).length).toBeGreaterThan(0)
    expect((example.testing_gaps as unknown[]).length).toBeGreaterThan(0)
  })

  test('fails when a schema bound is violated instead of passing silently', () => {
    const finding = firstFinding(templateExample())
    const broken = {
      ...templateExample(),
      findings: [{ ...finding, line: 0 }],
    }

    expect(packagedScreen(broken).status).toBe(1)
    expect(inProcessScreen(broken).dispatch_outcome).toBe('malformed')
  })

  test('echoes the reviewer name slot instead of a fixed persona', () => {
    expect(TEMPLATE).toContain('"reviewer": "{reviewer_name}"')
  })
})

describe('deleted-file finding', () => {
  function deletedFileReturn(): JsonRecord {
    const example = templateExample()
    const finding = firstFinding(example)
    return {
      ...example,
      findings: [
        {
          ...finding,
          file: 'src/auth/guard.ts',
          line: 12,
          evidence: [
            'Deleted file: base-side path and line, src/auth/guard.ts:12 no longer exists at head.',
            'The removed guard at src/auth/guard.ts:12 rejected unauthenticated callers.',
          ],
        },
      ],
    }
  }

  test('a base-side path and line, stated in the first evidence entry, exits 0 through the packaged screen', () => {
    const result = packagedScreen(deletedFileReturn())

    expect(result.status, result.stdout).toBe(0)
    const output = asRecord(JSON.parse(result.stdout))
    expect(output.dispatch_outcome).toBe('findings')
  })

  test('the template tells the reviewer to cite the base side and say so first', () => {
    const text = normalize(TEMPLATE)

    expect(text).toMatch(
      /deleted file[^.]*base-side path and line[^.]*first evidence entry/i,
    )
  })
})

describe('parent-owned fields', () => {
  const parentOwned: readonly (readonly [
    string,
    (p: JsonRecord) => JsonRecord,
  ])[] = [
    ['harness', (p) => ({ ...p, harness: 'opencode' })],
    ['dispatch_outcome', (p) => ({ ...p, dispatch_outcome: 'findings' })],
    [
      'a finding disposition',
      (p) => ({
        ...p,
        findings: [{ ...firstFinding(p), disposition: 'surviving' }],
      }),
    ],
  ]

  for (const [label, mutate] of parentOwned) {
    test(`screen rejects a payload with ${label}`, () => {
      const payload = mutate(templateExample())

      expect(packagedScreen(payload).status).toBe(1)
      expect(inProcessScreen(payload).dispatch_outcome).toBe('malformed')
    })
  }

  test('the template names them as parent-owned next to the schema', () => {
    const text = normalize(TEMPLATE)

    expect(text).toMatch(
      /exactly the `subAgentReturn` shape[^.]*`harness`, `dispatch_outcome`,? and `disposition`[^.]*parent-owned/i,
    )
  })
})

describe('traps the schema enforces', () => {
  const text = normalize(TEMPLATE)

  test('paths and evidence are repository-relative with the checkout prefix stripped', () => {
    expect(text).toMatch(
      /repository-relative[^.]*checkout prefix[^.]*(?:stripped|removed)/i,
    )
    expect(text).toMatch(/evidence[^.]*(?:absolute|begins with)/i)
  })

  test('line is one positive integer', () => {
    expect(text).toMatch(/`line` is one positive integer/i)
  })

  test('confidence is 0 to 1', () => {
    expect(text).toMatch(/`confidence` is a number from 0 to 1/i)
  })

  test('reviewer echoes the Reviewer name value exactly', () => {
    expect(text).toMatch(
      /`reviewer` (?:is|must be)[^.]*Reviewer name[^.]*exactly/i,
    )
  })

  test('shows the autofix_class and owner pairing from the routing table', () => {
    expect(text).toMatch(/`safe_auto`[^.]*`review-fixer`/)
    expect(text).toMatch(/`advisory`[^.]*`human`[^.]*`release`/)
    expect(text).toMatch(/`gated_auto`[^.]*`downstream-resolver`[^.]*`human`/)
  })
})

describe('closed values block', () => {
  const view = asRecord(JSON.parse(fs.readFileSync(VIEW_PATH, 'utf8')))
  const findingProps = asRecord(
    asRecord(asRecord(view.definitions).subAgentFinding).properties,
  )

  function schemaEnum(field: string): string[] {
    const values = asRecord(findingProps[field]).enum
    if (!Array.isArray(values)) throw new Error(`${field} has no enum`)
    return values.map(String)
  }

  const CLOSED_FIELDS = ['severity', 'autofix_class', 'owner'] as const

  const EXAMPLE_END = '</example-return>'
  const RUBRIC_START = 'Confidence rubric'

  /** The text between the example and the confidence rubric, or null when it is not there in that order. */
  function blockText(template: string): string | null {
    const exampleEnd = template.indexOf(EXAMPLE_END)
    const rubricStart = template.indexOf(RUBRIC_START)
    if (exampleEnd === -1 || rubricStart === -1 || rubricStart < exampleEnd) {
      return null
    }
    const between = template.slice(exampleEnd + EXAMPLE_END.length, rubricStart)
    return /Closed values/.test(between) ? between : null
  }

  function backtickTokens(text: string): string[] {
    return [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '')
  }

  /** The allowed-value list a field's bullet states, i.e. the tokens before the first "Never". */
  function listedValues(block: string, field: string): string[] {
    const line = block
      .split('\n')
      .find((l) => l.trimStart().startsWith(`- \`${field}\``))
    if (!line) throw new Error(`closed values block has no ${field} bullet`)
    const afterField = line.slice(
      line.indexOf(`\`${field}\``) + field.length + 2,
    )
    const beforeNever = afterField.split(/\bNever\b/)[0] ?? ''
    return backtickTokens(beforeNever)
  }

  test('sits between the example and the confidence rubric', () => {
    const block = blockText(TEMPLATE)

    expect(block).not.toBeNull()
  })

  test('says any other value fails validation and rejects the whole return', () => {
    const block = normalize(blockText(TEMPLATE) ?? '')

    expect(block).toMatch(
      /any other value fails validation and the whole return is rejected/i,
    )
  })

  for (const field of CLOSED_FIELDS) {
    test(`${field} lists exactly the schema's allowed values`, () => {
      const block = blockText(TEMPLATE) ?? ''

      expect(listedValues(block, field).sort()).toEqual(
        schemaEnum(field).sort(),
      )
    })
  }

  test('names the wrong values production reviewers returned', () => {
    const block = normalize(blockText(TEMPLATE) ?? '')

    expect(block).toMatch(/`severity`[^.]*\.\s*never[^.]*`high`/i)
    expect(block).toMatch(/`autofix_class`[^.]*\.\s*never[^.]*`safe`/i)
    expect(block).toMatch(/`owner`[^.]*\.\s*never[^.]*`pr_author`/i)
  })

  test('evidence is an array of 1 to 5 entries, a string or the overflow form, never one string', () => {
    const evidence = asRecord(findingProps.evidence)
    const branches = (evidence.items as { anyOf: unknown[] }).anyOf
    const text = asRecord(branches[0] as JsonRecord)
    const overflow = asRecord(branches[1] as JsonRecord)
    const excerpt = asRecord(asRecord(overflow.properties).excerpt)
    const block = normalize(blockText(TEMPLATE) ?? '')

    expect(branches).toHaveLength(2)
    expect(overflow.required).toEqual(['overflow', 'excerpt'])
    expect(excerpt.maxLength).toBe(text.maxLength)
    expect(block).toContain(
      `\`evidence\`: a JSON array of ${evidence.minItems} to ${evidence.maxItems} entries. Each entry is a string of at most ${text.maxLength} characters, or \`{ "overflow": true, "excerpt": "..." }\` with an excerpt of at most ${excerpt.maxLength} characters when the evidence does not fit. A string or an excerpt must not be blank and must not start with an absolute path (\`/...\`, \`\\...\`, or \`C:\\...\`). Never one bare string in place of the array.`,
    )
  })

  test('states the autofix_class to owner pairings', () => {
    const block = normalize(blockText(TEMPLATE) ?? '')

    expect(block).toContain(
      '`safe_auto` with `review-fixer`; `gated_auto` or `manual` with `downstream-resolver` or `human`; `advisory` with `human` or `release`.',
    )
  })

  test('each closed-value list appears once: no second list outside the block and the example', () => {
    const block = blockText(TEMPLATE) ?? ''
    const outside = TEMPLATE.replace(block, '').replace(
      /<example-return>[\s\S]*?<\/example-return>/,
      '',
    )
    const allowedByField = CLOSED_FIELDS.map(
      (field) => [field, schemaEnum(field)] as const,
    )

    for (const line of outside.split('\n')) {
      const tokens = new Set(backtickTokens(line))
      const bare = new Set(line.match(/\bP[0-3]\b/g) ?? [])
      for (const [field, values] of allowedByField) {
        // Naming some values is guidance ("classify it as `safe_auto` or
        // `gated_auto`"); naming all of them is a second copy of the list.
        const named = values.filter((v) => tokens.has(v) || bare.has(v))
        expect(
          named.length,
          `${field} list restated outside the block: ${line.trim()}`,
        ).toBeLessThan(values.length)
      }
    }
  })
})

// A reviewer's sandbox may allow only the skill's exact directory, so a reviewer
// that is told a bare file name globs from $HOME and is refused. The prompt must
// carry file contents, and a name must never reach it.
describe('reviewer prompts name no skill file', () => {
  const REFERENCES_DIR = path.join(REPO_ROOT, 'skills/ce-review/references')

  function templateBody(): string {
    const lines = TEMPLATE.split('\n')
    const start = lines.indexOf('## Template')
    const open = lines.findIndex((line, i) => i > start && line === '```')
    const close = lines.findIndex((line, i) => i > open && line === '```')
    if (start < 0 || open < 0 || close < 0) {
      throw new Error('template has no fenced body under "## Template"')
    }
    return lines.slice(open + 1, close).join('\n')
  }

  test('the template body is the whole prompt, not an empty match', () => {
    const body = templateBody()
    expect(body).toContain('{diff_scope_rules}')
    expect(body).toContain('{schema}')
    expect(body).toContain('<output-contract>')
  })

  test('the template body has no references/ path and no reference file name', () => {
    const body = templateBody()
    const names = fs.readdirSync(REFERENCES_DIR)
    expect(names).toContain('diff-scope.md')
    expect(names).toContain('reviewer-return-schema.json')
    expect(body).not.toContain('references/')
    expect(names.filter((name) => body.includes(name))).toEqual([])
  })

  test('Spawning bans telling a reviewer to read a skill file, not file names as text', () => {
    const spawning = normalize(sectionByHeading(SKILL, '#### Spawning'))
    expect(spawning).toMatch(/persona prompt is self-contained/)
    expect(spawning).toMatch(
      /never tells a reviewer to fetch, read or locate a skill file by name or relative path/,
    )
    expect(spawning).toMatch(
      /Text that merely contains such a name, such as a path in the pinned manifest, stays verbatim/,
    )
    expect(spawning).toMatch(
      /absolute filesystem path, built from the `Base directory/,
    )
    expect(spawning).toMatch(/converted from a `file:\/\/` URL/)
  })

  test.each([
    ['SKILL.md', sectionByHeading(SKILL, '#### Re-ask a rejected return')],
    [
      'pipeline-invocation.md',
      sectionByHeading(
        read('skills/ce-review/references/pipeline-invocation.md'),
        '### Re-ask after a screen rejection',
      ),
    ],
  ])(
    'the %s re-ask names the pasted <output-contract> block, not a file',
    (_name, section) => {
      const reask = normalize(section)
      expect(reask).toMatch(
        /return contract is the `<output-contract>` block of that persona's prompt, pasted as text/,
      )
      expect(reask).not.toContain('existing return contract')
    },
  )

  test('the SKILL.md re-ask says the message never tells the reviewer to read a file', () => {
    const reask = normalize(
      sectionByHeading(SKILL, '#### Re-ask a rejected return'),
    )
    expect(reask).toMatch(
      /never tells the reviewer to read `reviewer-return-schema\.json`/,
    )
  })

  test('the reference file list is for the parent only', () => {
    const list = normalize(sectionByHeading(SKILL, '## Reference Files'))
    expect(list).toMatch(/Only the parent reads them/)
    expect(list).toMatch(/never tells the reviewer to read one by name/)
  })
})

// A Node crash such as MODULE_NOT_FOUND also exits 1, with no stdout. It must
// not be read as a reviewer rejection, which would trigger a re-ask.
describe('screen exit 1 needs the rejection envelope', () => {
  const PIPELINE = read('skills/ce-review/references/pipeline-invocation.md')
  const sections = [
    [
      'SKILL.md',
      sectionByHeading(SKILL, '#### Screen each return (all modes)'),
    ],
    [
      'pipeline-invocation.md',
      // Sliced by text: a `# comment` line in the block's bash fence reads as a heading.
      PIPELINE.slice(
        PIPELINE.indexOf('\n## screen'),
        PIPELINE.indexOf('### Rejection output on exit 1'),
      ),
    ],
  ] as const

  test.each(sections)(
    '%s maps exit 1 to a rejection only with the envelope',
    (_name, section) => {
      const text = normalize(section)
      expect(text).toMatch(/reviewer rejection only when stdout is /)
      expect(text).toContain(
        'with a `screen` object (`dispatch_outcome: "malformed"`) and a `rejection` object (a fixed `code`)',
      )
      expect(text).toContain('An exit 1 without that envelope')
      expect(text).toContain(
        'is validation unavailable: handle it as exit 2, never as evidence against the reviewer and never as a re-ask',
      )
    },
  )

  // Every place that allows a continuation or records `malformed` must key on
  // the envelope, on the first screen and on the corrected return's screen.
  describe('continuation and the malformed record', () => {
    const reaskSkill = normalize(
      sectionByHeading(SKILL, '#### Re-ask a rejected return'),
    )
    const reaskPipeline = normalize(
      sectionByHeading(PIPELINE, '### Re-ask after a screen rejection'),
    )
    const contractSection = sectionByHeading(
      read('skills/ce-review/references/synthesis-artifact-contract.md'),
      '## Raw-return admission and validation availability',
    )
    const contract = normalize(contractSection)

    test.each([
      ['SKILL.md', reaskSkill],
      ['pipeline-invocation.md', reaskPipeline],
    ])(
      'the %s re-ask starts only after an exit 1 with the envelope',
      (_name, text) => {
        expect(text).toMatch(
          /first `screen` exits 1 with the rejection envelope|first exit 1 with the rejection envelope/,
        )
        expect(text).toContain(
          'A second exit 1 is final; in this section, exit 1 means an exit 1 with the envelope',
        )
        expect(text).toContain(
          'exits 1 without the envelope is validation unavailable, handled as exit 2, never a second rejection',
        )
        expect(text).toContain(
          'An exit 1 without the envelope on the first `screen` starts no re-ask at all',
        )
      },
    )

    test('the SKILL.md result table records validation_unavailable, not malformed, for an exit 1 without the envelope', () => {
      const table = normalize(SKILL)
      expect(table).toContain(
        '| Rejected, then exit 1 without the envelope or exit 2 on the corrected return | `validation_unavailable` |',
      )
      expect(table).toContain(
        '| Exit 1 without the envelope on the first return | `validation_unavailable` |',
      )
    })

    test('the synthesis contract maps malformed only to an exit 1 with the envelope', () => {
      expect(contractSection).not.toBe('')
      expect(contract).toContain(
        '**exit 1** with the rejection envelope (one JSON object with `screen` and `rejection` on stdout) — `malformed`',
      )
      expect(contract).toContain(
        'An exit 1 without that envelope is validation unavailable, handled as exit 2 below, on a first return and on the screen of a corrected return; never `malformed` and never a re-ask',
      )
    })

    test('Never-bypass sends an envelope-less screen exit 1 to exit 2 handling', () => {
      const text = normalize(sectionByHeading(PIPELINE, '## Never-bypass'))
      expect(text).toContain(
        'an exit 1 from `screen` with the rejection envelope follows the [re-ask policy](#re-ask-after-a-screen-rejection) instead, and one without it is validation unavailable, handled as exit 2',
      )
    })
  })

  test('the envelope the prose names is what the helper prints on a rejection', () => {
    const result = spawnSync(
      'node',
      [VALIDATOR, 'screen', '--reviewer', REVIEWER, '--harness', 'opencode'],
      { input: '{not json', encoding: 'utf8', timeout: 30_000 },
    )
    expect(result.status).toBe(1)
    const out = asRecord(JSON.parse(result.stdout))
    expect(asRecord(out.screen).dispatch_outcome).toBe('malformed')
    expect(typeof asRecord(out.rejection).code).toBe('string')
  })

  test('a missing helper also exits 1, with no envelope on stdout', () => {
    const result = spawnSync(
      'node',
      [
        path.join(REPO_ROOT, 'skills/ce-review/scripts/does-not-exist.mjs'),
        'screen',
      ],
      { encoding: 'utf8', timeout: 30_000 },
    )
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('MODULE_NOT_FOUND')
  })
})

function sectionByHeading(text: string, heading: string): string {
  const lines = text.split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index < 0) return ''
  const level = (heading.match(/^#+/) ?? [''])[0]?.length ?? 0
  const out: string[] = []
  for (let i = index + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const next = line.match(/^(#+)\s/)
    if (next && (next[1]?.length ?? 0) <= level) break
    out.push(line)
  }
  return out.join('\n')
}
