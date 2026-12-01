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

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const CATALOG = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/references/persona-catalog.md'),
  'utf8',
)
const SKILL = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/SKILL.md'),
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
        const evidence = asRecord(findingProps.evidence)
        const branches = (evidence.items as { anyOf: unknown[] }).anyOf
        const text = asRecord(branches[0])
        const overflow = asRecord(branches[1])
        const excerpt = asRecord(asRecord(overflow.properties).excerpt)

        expect(normalize(section())).toContain(
          `\`evidence\`: a JSON array of ${evidence.minItems} to ${evidence.maxItems} entries. Each entry is a string of at most ${text.maxLength} characters, or \`{ "overflow": true, "excerpt": "..." }\` with an excerpt of at most ${excerpt.maxLength} characters when the evidence does not fit. Never one bare string in place of the array.`,
        )
      })

      test('states the autofix_class to owner pairings', () => {
        expect(normalize(section())).toContain(
          '`safe_auto` with `review-fixer`; `gated_auto` or `manual` with `downstream-resolver` or `human`; `advisory` with `human` or `release`.',
        )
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
})
