/**
 * Contract tests for what a `ce:review` reviewer is shown and must return.
 *
 * The reviewer template carries a reviewer-rooted schema view and one
 * populated example. These tests run that example through
 * `screenReviewReturn`, and compare the template's closed-value lists with
 * the schema's enums, so the template a reviewer sees cannot drift from what
 * `screen` accepts.
 */
import { describe, expect, test } from 'bun:test'

import fs from 'node:fs'

import {
  asRecord,
  firstFinding,
  inProcessScreen,
  type JsonRecord,
  TEMPLATE,
  templateExample,
  VIEW_PATH,
} from '../helpers/ce-review-reviewer-contract-shared.js'

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

describe('reviewer template example', () => {
  const view = asRecord(JSON.parse(fs.readFileSync(VIEW_PATH, 'utf8')))
  const definitions = asRecord(view.definitions)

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

  for (const field of CLOSED_FIELDS) {
    test(`${field} lists exactly the schema's allowed values`, () => {
      const block = blockText(TEMPLATE) ?? ''

      expect(listedValues(block, field).sort()).toEqual(
        schemaEnum(field).sort(),
      )
    })
  }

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
})
