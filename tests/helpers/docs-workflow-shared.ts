import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'

/**
 * Locks the privilege-separation invariants of .github/workflows/docs.yaml:
 *
 * - `build` runs repo code (bun install, docs/scripts, the docs build) with
 *   read-only credentials and never sees the deploy key.
 * - Only `deploy` and `notify-fro-bot-agent` touch FRO_BOT_APPLICATION_*, and
 *   neither runs repo code: `deploy` clone/replace/force-pushes the downloaded
 *   artifact, and the notify job starts Renovate in fro-bot/agent.
 * - A manual dispatch can only rebuild an existing published release tag.
 *
 * These are properties of the workflow YAML, not of any script, so they are
 * asserted against the parsed file.
 */

export const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/docs.yaml',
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

export function getJob(name: string): RecordValue {
  const jobs = asRecord(readWorkflow().jobs, 'jobs')
  return asRecord(jobs[name], `${name} job`)
}

export function getSteps(jobName: string): readonly RecordValue[] {
  return asArray(getJob(jobName).steps, `${jobName} steps`).map((step, i) =>
    asRecord(step, `${jobName} step ${i}`),
  )
}

export function findStep(
  steps: readonly RecordValue[],
  name: string,
): RecordValue {
  const step = steps.find((candidate) => candidate.name === name)
  if (!step) throw new Error(`step not found: ${name}`)
  return step
}

export function runOf(step: RecordValue): string {
  return String(step.run ?? '')
}
