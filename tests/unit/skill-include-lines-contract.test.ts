/**
 * Contract tests for how `ce:review` and `document-review` hand their
 * reference files to the parent, and what they tell it to copy into a
 * reviewer's prompt.
 *
 * Nothing in the plugin or the hosts expands a bare `@./references/<file>`
 * line, so the skill tool returns it as literal text and the parent never
 * receives the template. These tests pin three things:
 * - no skill body relies on an `@./` include line
 * - every reference file a skill names exists
 * - the `ce:review` closed values inlined at the dispatch step equal the
 *   schema's enums, read from the schema rather than restated here
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

function read(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error('expected an object')
  return value
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new Error('expected a string array')
  }
  return value as string[]
}

function asNumber(value: unknown): number {
  if (typeof value !== 'number') throw new Error('expected a number')
  return value
}

/** The text of a section: from its heading to the next heading of the same or a higher level, ignoring fenced code. */
function section(markdown: string, heading: string): string {
  const lines = markdown.split('\n')
  const start = lines.indexOf(heading)
  if (start === -1) throw new Error(`no heading "${heading}"`)
  const level = /^#+/.exec(heading)?.[0].length ?? 0
  let end = lines.length
  let fenced = false
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.startsWith('```')) fenced = !fenced
    const match = fenced ? null : /^(#+) /.exec(line)
    if (match?.[1] && match[1].length <= level) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

/** The fenced block that encloses the first occurrence of `marker` in `text`. */
function fencedBlockContaining(text: string, marker: string): string {
  const at = text.indexOf(marker)
  if (at === -1) throw new Error(`no text "${marker}"`)
  const open = text.lastIndexOf('```', at)
  const close = text.indexOf('```', at)
  if (open === -1 || close === -1) {
    throw new Error(`"${marker}" is not inside a fenced block`)
  }
  return text.slice(text.indexOf('\n', open) + 1, close)
}

/** The line of `block` that starts with a bullet for `field`. */
function bulletFor(block: string, field: string): string {
  const line = block
    .split('\n')
    .find((candidate) => candidate.startsWith(`- \`${field}\`:`))
  if (line === undefined) throw new Error(`no bullet for ${field}`)
  return line
}

/** Backticked tokens that follow the first "one of" in a bullet. */
function oneOfValues(bullet: string): string[] {
  const afterOneOf = bullet.slice(bullet.indexOf('one of') + 'one of'.length)
  const sentence = afterOneOf.split('. ')[0] ?? ''
  return [...sentence.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '')
}

const SKILLS = {
  'ce-review': read('skills/ce-review/SKILL.md'),
  'document-review': read('skills/document-review/SKILL.md'),
}

describe('skill include lines', () => {
  for (const [name, body] of Object.entries(SKILLS)) {
    test(`${name} has no line that starts with @./`, () => {
      const offenders = body
        .split('\n')
        .map((line, index) => ({ line, number: index + 1 }))
        .filter(({ line }) => line.startsWith('@./'))
      expect(offenders).toEqual([])
    })

    test(`every reference file ${name} names exists on disk`, () => {
      const named = new Set<string>()
      for (const match of body.matchAll(/references\/([A-Za-z0-9._-]+)/g)) {
        if (match[1]) named.add(match[1])
      }
      expect(named.size).toBeGreaterThan(0)
      const missing = [...named].filter(
        (file) =>
          !fs.existsSync(
            path.join(REPO_ROOT, 'skills', name, 'references', file),
          ),
      )
      expect(missing).toEqual([])
    })
  }
})

describe('ce:review dispatch closed values', () => {
  // Looked up lazily so a missing section fails the tests that need it, not the file.
  const stage4 = () =>
    section(SKILLS['ce-review'], '### Stage 4: Spawn sub-agents')
  const block = () => fencedBlockContaining(stage4(), 'Closed values')
  const schema = asRecord(
    JSON.parse(read('skills/ce-review/references/reviewer-return-schema.json')),
  )
  const finding = asRecord(asRecord(schema.definitions).subAgentFinding)
  const properties = asRecord(finding.properties)

  function enumOf(field: string): string[] {
    return asStringArray(asRecord(properties[field]).enum)
  }

  for (const field of ['severity', 'autofix_class', 'owner']) {
    test(`${field} values equal the schema enum`, () => {
      expect(oneOfValues(bulletFor(block(), field)).sort()).toEqual(
        enumOf(field).sort(),
      )
    })
  }

  test('evidence bound matches the schema', () => {
    const evidence = asRecord(properties.evidence)
    const variants = asRecord(evidence.items).anyOf
    if (!Array.isArray(variants)) throw new Error('expected anyOf variants')
    const stringVariant = asRecord(variants[0])
    const overflowVariant = asRecord(variants[1])
    const excerptMax = asNumber(
      asRecord(asRecord(overflowVariant.properties).excerpt).maxLength,
    )
    const stringMax = asNumber(stringVariant.maxLength)

    const bullet = bulletFor(block(), 'evidence')
    const range = /(\d+) to (\d+) entries/.exec(bullet)
    expect(range?.slice(1).map(Number)).toEqual([
      asNumber(evidence.minItems),
      asNumber(evidence.maxItems),
    ])
    const lengths = [...bullet.matchAll(/at most (\d+) characters/g)].map((m) =>
      Number(m[1]),
    )
    expect(lengths).toEqual([stringMax, excerptMax])
    expect(bullet).toContain('{ "overflow": true, "excerpt": "..." }')
  })
})
