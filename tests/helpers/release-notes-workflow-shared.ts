import { expect } from 'bun:test'

import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'

/**
 * Locks the shape of .github/workflows/release-notes.yaml: the release-notes
 * narrative runs in its own workflow on `release: published` (not inside
 * semantic-release's publish job), holds no secrets, and only triggers the docs
 * rebuild after the narrative step has verified the release body.
 */

export const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/release-notes.yaml',
)

export type RecordValue = Record<string, unknown>

export function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asRecord(value: unknown, label: string): RecordValue {
  if (!isRecord(value)) throw new Error(`${label} must be a mapping`)
  return value
}

export function asArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be a sequence`)
  return value
}

export function readSource(): string {
  return fs.readFileSync(WORKFLOW_PATH, 'utf8')
}

export function readWorkflow(): RecordValue {
  const { CORE_SCHEMA } = yaml
  return asRecord(yaml.load(readSource(), { schema: CORE_SCHEMA }), 'workflow')
}

export function getJobs(): RecordValue {
  return asRecord(readWorkflow().jobs, 'jobs')
}

/** The workflow has a single job; tests address it without hard-coding its id. */
export function getJob(): RecordValue {
  const entries = Object.entries(getJobs())
  expect(entries).toHaveLength(1)
  return asRecord(entries[0]?.[1], 'job')
}

export function getSteps(): readonly RecordValue[] {
  return asArray(getJob().steps, 'steps').map((step, i) =>
    asRecord(step, `step ${i}`),
  )
}

export function findStep(name: string): RecordValue {
  const step = getSteps().find((candidate) => candidate.name === name)
  if (!step) throw new Error(`step not found: ${name}`)
  return step
}

export function runOf(step: RecordValue): string {
  return String(step.run ?? '')
}
