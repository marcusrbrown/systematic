import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'

/**
 * Locks the shape of .github/workflows/release.yaml: the gated release
 * pipeline. Credentialed jobs (publish) run no repository code; repository
 * scripts run only in credential-free jobs (verify, build) that hand small
 * data artifacts to the publish job.
 */

export const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/release.yaml',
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
  // CORE_SCHEMA keeps the `on` key a string instead of YAML 1.1 boolean `true`.
  const { CORE_SCHEMA } = yaml
  return asRecord(yaml.load(readSource(), { schema: CORE_SCHEMA }), 'workflow')
}

export function getJobs(): RecordValue {
  return asRecord(readWorkflow().jobs, 'jobs')
}

export function getJob(id: string): RecordValue {
  const job = getJobs()[id]
  if (job === undefined) throw new Error(`job not found: ${id}`)
  return asRecord(job, `job ${id}`)
}

export function getSteps(jobId: string): readonly RecordValue[] {
  return asArray(getJob(jobId).steps, `${jobId} steps`).map((step, i) =>
    asRecord(step, `${jobId} step ${i}`),
  )
}

export function findStep(jobId: string, name: string): RecordValue {
  const step = getSteps(jobId).find((candidate) => candidate.name === name)
  if (!step) throw new Error(`step not found: ${jobId} / ${name}`)
  return step
}

export function runOf(step: RecordValue): string {
  return String(step.run ?? '')
}
