/**
 * Contract test: every `ce:review` persona agent file that returns the
 * findings schema carries the reviewer return's closed values itself.
 *
 * The parent is told to copy a "Closed values" block into each persona prompt,
 * but traces show it paraphrasing or dropping that block. A persona's own agent
 * file reaches the child verbatim on every host, so the values live there too.
 * The roster is read from the persona catalog, and every enum is read from the
 * reviewer-return schema, never from a literal in this file.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { screenReviewReturn } from '../../src/lib/review-pipeline.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const CATALOG = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/references/persona-catalog.md'),
  'utf8',
)
const SKILL = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/SKILL.md'),
  'utf8',
)
const TEMPLATE = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/references/subagent-template.md'),
  'utf8',
)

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

const schema = asRecord(
  JSON.parse(
    fs.readFileSync(
      path.join(
        REPO_ROOT,
        'skills/ce-review/references/reviewer-return-schema.json',
      ),
      'utf8',
    ),
  ),
)
const findingProps = asRecord(
  asRecord(asRecord(schema.definitions).subAgentFinding).properties,
)

function schemaEnum(field: string): string[] {
  const values = asRecord(findingProps[field]).enum
  if (!Array.isArray(values)) throw new Error(`${field} has no enum`)
  return values.map(String)
}

/**
 * The structured personas ce:review selects: the agents in the catalog's
 * core, conditional and stack-specific tables. The CE conditional table is
 * excluded because those agents return unstructured output.
 */
function dispatchedPersonaFiles(): string[] {
  const start = CATALOG.indexOf('## Always-on')
  const end = CATALOG.indexOf('## CE Conditional Agents')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('persona catalog sections not found')
  }
  const agents = [
    ...CATALOG.slice(start, end).matchAll(/`systematic:review:([a-z-]+)`/g),
  ].map((m) => m[1] ?? '')
  return [...new Set(agents)].map((name) => `agents/review/${name}.md`)
}

const CLOSED_FIELDS = ['severity', 'autofix_class', 'owner'] as const

/** The "Closed values" section: its heading up to the next heading or the end. */
function closedValuesSection(file: string): string | null {
  const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')
  const match = /^## Closed values\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)
  return match?.[1] ?? null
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
  const afterField = line.slice(line.indexOf(`\`${field}\``) + field.length + 2)
  return backtickTokens(afterField.split(/\bNever\b/)[0] ?? '')
}

const PAIRINGS =
  '`safe_auto` with `review-fixer`; `gated_auto` or `manual` with `downstream-resolver` or `human`; `advisory` with `human` or `release`.'
const PAIRINGS_LEAD =
  'Routing pairings of `autofix_class` with `owner` (the parent routes by them; validation does not check them):'

const evidenceSchema = asRecord(findingProps.evidence)
const evidenceBranches = (evidenceSchema.items as { anyOf: unknown[] }).anyOf
const evidenceString = asRecord(evidenceBranches[0])
const evidenceOverflow = asRecord(evidenceBranches[1])
const evidenceExcerpt = asRecord(asRecord(evidenceOverflow.properties).excerpt)

function overflowConst(): string {
  const marker = asRecord(asRecord(evidenceOverflow.properties).overflow)
  expect(evidenceOverflow.required).toEqual(['overflow', 'excerpt'])
  return String(marker.const)
}

/** The `pattern` entries a schema node declares directly or inside `allOf`. */
function patternsOf(node: JsonRecord): RegExp[] {
  const nodes = [node, ...((node.allOf as unknown[] | undefined) ?? [])]
  return nodes
    .map((n) => asRecord(n).pattern)
    .filter((p): p is string => typeof p === 'string')
    .map((p) => new RegExp(p))
}

/** The single-sentence evidence bullet, with the numbers read from the schema. */
function evidenceBullet(): string {
  return `\`evidence\`: a JSON array of ${evidenceSchema.minItems} to ${evidenceSchema.maxItems} entries. Each entry is a string of at most ${evidenceString.maxLength} characters, or \`{ "overflow": ${overflowConst()}, "excerpt": "..." }\` with an excerpt of at most ${evidenceExcerpt.maxLength} characters when the evidence does not fit. A string or an excerpt must not be blank and must not start with an absolute path (\`/...\`, \`\\...\`, or \`C:\\...\`). Never one bare string in place of the array.`
}

const personaFiles = dispatchedPersonaFiles()

describe('persona roster', () => {
  test('is read from the catalog and every file exists', () => {
    expect(personaFiles.length).toBeGreaterThan(0)
    for (const file of personaFiles) {
      expect(fs.existsSync(path.join(REPO_ROOT, file)), file).toBe(true)
    }
  })

  test('leaves out the shared-pool and unstructured agents the catalog does not select', () => {
    for (const name of [
      'oracle',
      'councillor',
      'architecture-strategist',
      'pattern-recognition-specialist',
      'code-simplicity-reviewer',
      'agent-native-reviewer',
      'deployment-verification-agent',
    ]) {
      expect(personaFiles, name).not.toContain(`agents/review/${name}.md`)
    }
  })
})

describe('persona closed values block', () => {
  for (const file of personaFiles) {
    describe(file, () => {
      const section = (): string => {
        const found = closedValuesSection(file)
        if (found === null)
          throw new Error(`${file} has no Closed values section`)
        return found
      }

      test('has a Closed values section', () => {
        expect(closedValuesSection(file)).not.toBeNull()
      })

      test('says any other value rejects the whole return', () => {
        expect(normalize(section())).toMatch(
          /any other value fails validation and the whole return is rejected/i,
        )
      })

      for (const field of CLOSED_FIELDS) {
        test(`${field} lists exactly the schema's allowed values`, () => {
          expect(listedValues(section(), field).sort()).toEqual(
            schemaEnum(field).sort(),
          )
        })
      }

      test('evidence is an array of the schema-bounded entries, never one string', () => {
        expect(normalize(section())).toContain(evidenceBullet())
      })

      test('evidence states the overflow marker the schema declares', () => {
        expect(normalize(section())).toContain(
          `\`{ "overflow": ${overflowConst()}, "excerpt": "..." }\``,
        )
      })

      test('evidence says an entry must not be blank and must not start with an absolute path', () => {
        expect(normalize(section())).toMatch(
          /A string or an excerpt must not be blank and must not start with an absolute path/,
        )
      })

      test('states the autofix_class to owner pairings', () => {
        expect(normalize(section())).toContain(PAIRINGS)
      })

      test('says the pairings guide the parent routing and validation does not check them', () => {
        expect(normalize(section())).toContain(PAIRINGS_LEAD)
      })
    })
  }

  test('the block is identical in every persona file', () => {
    const blocks = new Set(
      personaFiles.map((file) => closedValuesSection(file)?.trim() ?? ''),
    )

    expect(blocks.size).toBe(1)
    expect([...blocks][0]).not.toBe('')
  })
})

describe('ce:review Stage 4', () => {
  test('keeps the copy instruction for the parent block', () => {
    expect(normalize(SKILL)).toContain(
      'Copy this block verbatim into every persona prompt.',
    )
  })

  test('says the bundled personas also carry the closed values', () => {
    expect(normalize(SKILL)).toMatch(
      /bundled persona[^.]*(?:also )?carr(?:y|ies)[^.]*closed values/i,
    )
  })

  test('gives a named bundled reviewer no persona block and names the paste exception', () => {
    const stage4 = normalize(SKILL)

    expect(stage4).toMatch(
      /dispatched as its named bundled agent already carries its persona[^.]*no `<persona>` block/,
    )
    expect(stage4).toMatch(
      /Paste the persona file body[^.]*frontmatter stripped[^.]*only when the reviewer is not dispatched as its named bundled agent[^.]*can fall back to a generic agent/,
    )
    expect(normalize(TEMPLATE)).toMatch(
      /\| `\{persona_file\}` \|[^|]*frontmatter stripped[^|]*\|[^|]*delete the whole `<persona>` block/,
    )
  })
})

describe('what the validator enforces for evidence', () => {
  for (const [label, node] of [
    ['a string entry', evidenceString],
    ['an overflow excerpt', evidenceExcerpt],
  ] as const) {
    test(`${label} must not be blank`, () => {
      const patterns = patternsOf(node)

      expect(patterns.some((p) => !p.test('   ') && p.test('x'))).toBe(true)
    })

    test(`${label} must not start with an absolute path`, () => {
      const patterns = patternsOf(node)
      const rejects = (value: string): boolean =>
        patterns.some((p) => !p.test(value))

      expect(rejects('/work/repo/src/a.ts')).toBe(true)
      expect(rejects('\\\\host\\share\\a.ts')).toBe(true)
      expect(rejects('C:\\work\\a.ts')).toBe(true)
      expect(rejects('src/a.ts')).toBe(false)
    })
  }

  test('the overflow object requires the marker and the excerpt and nothing else', () => {
    expect(overflowConst()).toBe('true')
    expect(evidenceOverflow.additionalProperties).toBe(false)
  })
})

describe('autofix_class to owner pairings are not validated', () => {
  const finding = (autofix_class: string, owner: string) => ({
    title: 'Pairing probe',
    severity: 'P2',
    file: 'src/a.ts',
    line: 1,
    why_it_matters: 'Probe for pairing validation.',
    autofix_class,
    owner,
    requires_verification: false,
    confidence: 0.9,
    evidence: ['src/a.ts:1 probe'],
    pre_existing: false,
  })
  const screen = (autofix_class: string, owner: string) =>
    screenReviewReturn({
      expected_reviewer: 'correctness',
      invoking_harness: 'opencode',
      raw_return: JSON.stringify({
        reviewer: 'correctness',
        findings: [finding(autofix_class, owner)],
        residual_risks: [],
        testing_gaps: [],
      }),
    })

  test('a pairing outside the routing guide is still admitted by validation', () => {
    expect(screen('advisory', 'review-fixer').dispatch_outcome).toBe('findings')
    expect(screen('safe_auto', 'release').dispatch_outcome).toBe('findings')
  })

  test('the finding schema declares no cross-field rule between them', () => {
    const findingSchema = asRecord(asRecord(schema.definitions).subAgentFinding)

    for (const keyword of ['if', 'then', 'else', 'oneOf', 'anyOf', 'allOf']) {
      expect(findingSchema[keyword], keyword).toBeUndefined()
    }
  })
})

describe('the parent block and the template carry the same evidence and pairings bullets', () => {
  function bulletLine(text: string, lead: string): string {
    const line = text.split('\n').find((l) => l.trimStart().startsWith(lead))
    if (!line) throw new Error(`no bullet starting ${lead}`)
    return normalize(line).replace(/^- /, '')
  }

  for (const [label, text] of [
    ['ce-review SKILL.md', SKILL],
    ['subagent-template.md', TEMPLATE],
  ] as const) {
    test(`${label} evidence bullet equals the persona bullet`, () => {
      expect(bulletLine(text, '- `evidence`')).toBe(evidenceBullet())
    })

    test(`${label} pairings bullet states the guide and the unchecked validation`, () => {
      const line = bulletLine(text, '- Routing pairings')
      expect(line).toBe(`${PAIRINGS_LEAD} ${PAIRINGS}`)
    })
  }
})
