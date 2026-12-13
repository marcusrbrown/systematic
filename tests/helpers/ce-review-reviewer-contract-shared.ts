import fs from 'node:fs'
import path from 'node:path'
import { REVIEWER_RETURN_SCHEMA_RELATIVE_PATH } from '../../scripts/generate-review-artifact-schema.js'
import { screenReviewReturn } from '../../src/lib/review-pipeline.js'

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

export const TEMPLATE = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/ce-review/references/subagent-template.md'),
  'utf8',
)

export const VIEW_PATH = path.join(
  REPO_ROOT,
  REVIEWER_RETURN_SCHEMA_RELATIVE_PATH,
)

export const REVIEWER = 'correctness'

export type JsonRecord = Record<string, unknown>

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asRecord(value: unknown): JsonRecord {
  if (!isRecord(value)) throw new Error('expected an object')
  return value
}

/** The populated example, with the `{reviewer_name}` slot filled the way a spawn fills it. */
export function templateExample(): JsonRecord {
  const match = /<example-return>\s*([\s\S]*?)\s*<\/example-return>/.exec(
    TEMPLATE,
  )
  if (!match?.[1]) throw new Error('template has no <example-return> block')
  const filled = match[1].replaceAll('{reviewer_name}', REVIEWER)
  return asRecord(JSON.parse(filled))
}

export function inProcessScreen(payload: unknown) {
  return screenReviewReturn({
    expected_reviewer: REVIEWER,
    invoking_harness: 'opencode',
    raw_return: JSON.stringify(payload),
  })
}

export function firstFinding(example: JsonRecord): JsonRecord {
  const findings = example.findings
  if (!Array.isArray(findings)) throw new Error('example has no findings')
  return asRecord(findings[0])
}
