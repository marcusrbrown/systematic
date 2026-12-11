/**
 * Contract test: every `document-review` persona agent file carries the
 * findings schema's closed values itself.
 *
 * The parent is told to copy a "Closed values" block into each persona prompt,
 * and a persona's own agent file reaches the child verbatim on every host. The
 * roster is read from the skill's "Build Agent List", every enum is read from
 * `findings-schema.json`, and the section must match the parent's block, so
 * the two copies cannot drift apart.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const SKILL = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/document-review/SKILL.md'),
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
        'skills/document-review/references/findings-schema.json',
      ),
      'utf8',
    ),
  ),
)
const findingProps = asRecord(
  asRecord(asRecord(asRecord(schema.properties).findings).items).properties,
)

function schemaEnum(field: string): string[] {
  const values = asRecord(findingProps[field]).enum
  if (!Array.isArray(values)) throw new Error(`${field} has no enum`)
  return values.map(String)
}

/** The personas the skill dispatches: its "Build Agent List". */
function dispatchedPersonaFiles(): string[] {
  const start = SKILL.indexOf('### Build Agent List')
  const end = SKILL.indexOf('### Dispatch')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('Build Agent List not found')
  }
  const agents = [
    ...SKILL.slice(start, end).matchAll(
      /`systematic:document-review:([a-z-]+)`/g,
    ),
  ].map((m) => m[1] ?? '')
  return [...new Set(agents)].map((name) => `agents/document-review/${name}.md`)
}

const CLOSED_FIELDS = ['severity', 'autofix_class', 'finding_type'] as const

/** The "Closed values" section: its heading up to the next heading or the end. */
function closedValuesSection(file: string): string | null {
  const text = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8')
  const match = /^## Closed values\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)
  return match?.[1] ?? null
}

/** The parent's fenced block, without its "Closed values." lead word. */
function parentBlock(): string {
  const dispatch = SKILL.slice(SKILL.indexOf('### Dispatch'))
  const match = /```text\n(Closed values\.[\s\S]*?)\n```/.exec(dispatch)
  if (!match?.[1]) throw new Error('parent closed values block not found')
  return match[1].replace(/^Closed values\.\s*/, '')
}

function backtickTokens(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '')
}

/** The allowed-value list a field's bullet states: the tokens before the first "Never" or "There is no". */
function listedValues(block: string, field: string): string[] {
  const line = block
    .split('\n')
    .find((l) => l.trimStart().startsWith(`- \`${field}\``))
  if (!line) throw new Error(`closed values block has no ${field} bullet`)
  const afterField = line.slice(line.indexOf(`\`${field}\``) + field.length + 2)
  return backtickTokens(afterField.split(/\bNever\b|\bThere is no\b/)[0] ?? '')
}

const evidenceSchema = asRecord(findingProps.evidence)
const evidenceItems = asRecord(evidenceSchema.items)

const personaFiles = dispatchedPersonaFiles()

describe('persona roster', () => {
  test('is read from the skill and every file exists', () => {
    expect(personaFiles.length).toBeGreaterThan(0)
    for (const file of personaFiles) {
      expect(fs.existsSync(path.join(REPO_ROOT, file)), file).toBe(true)
    }
  })

  test('covers every agents/document-review persona', () => {
    const onDisk = fs
      .readdirSync(path.join(REPO_ROOT, 'agents/document-review'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `agents/document-review/${name}`)

    expect([...personaFiles].sort()).toEqual(onDisk.sort())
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

      test('says a finding with any other value fails validation and is dropped', () => {
        expect(normalize(section())).toMatch(
          /a finding with any other value fails validation and is dropped/i,
        )
      })

      for (const field of CLOSED_FIELDS) {
        test(`${field} lists exactly the schema's allowed values`, () => {
          expect(listedValues(section(), field).sort()).toEqual(
            schemaEnum(field).sort(),
          )
        })
      }

      test('confidence lists exactly the schema anchors, never a fraction', () => {
        const anchors = asRecord(findingProps.confidence).enum
        if (!Array.isArray(anchors)) throw new Error('confidence has no enum')

        expect(
          listedValues(section(), 'confidence').map(Number).sort(),
        ).toEqual(anchors.map(Number).sort())
        expect(normalize(section())).toMatch(/Never a fraction such as `0\.8`/)
      })

      test('evidence is an array of at least the schema minimum of items of the schema item type, never one string', () => {
        expect(normalize(section())).toContain(
          `\`evidence\`: a JSON array of at least ${evidenceSchema.minItems} ${evidenceItems.type}, each a direct quote from the document. Never one bare string.`,
        )
      })

      test('matches the parent block', () => {
        expect(normalize(section())).toBe(normalize(parentBlock()))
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

describe('document-review Dispatch', () => {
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
    const dispatch = normalize(SKILL)

    expect(dispatch).toMatch(
      /dispatched as its named bundled agent already carries its persona[^.]*no `<persona>` block/,
    )
    expect(dispatch).toMatch(
      /Paste the persona body only when the reviewer is not dispatched as its named bundled agent[^.]*can fall back to a generic agent/,
    )
    expect(dispatch).toMatch(
      /\| `\{persona_file\}` \|[^|]*frontmatter stripped[^|]*delete the whole `<persona>` block/,
    )
  })
})

describe('what the schema enforces for evidence', () => {
  test('items are strings with no blank or path rule, so the block states none', () => {
    expect(evidenceItems.type).toBe('string')
    for (const keyword of ['pattern', 'minLength', 'maxLength', 'allOf']) {
      expect(evidenceItems[keyword], keyword).toBeUndefined()
    }
    for (const file of personaFiles) {
      expect(closedValuesSection(file) ?? '', file).not.toMatch(
        /blank|absolute path/i,
      )
    }
  })
})
