import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'

/**
 * Locks the shape of .github/workflows/release-gate.yaml: a deterministic gate
 * (no LLM) that approves the pending release PR as fro-bot on schedule or on
 * Marcus's dispatch, then attests that approval. Each credential lives in
 * exactly one job: decide reads, approve holds the PAT, attest holds OIDC.
 */

export const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/release-gate.yaml',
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

export function getJob(id: string): RecordValue {
  return asRecord(asRecord(readWorkflow().jobs, 'jobs')[id], `job ${id}`)
}

export function getSteps(jobId: string): readonly RecordValue[] {
  return asArray(getJob(jobId).steps, `${jobId} steps`).map((step, i) =>
    asRecord(step, `${jobId} step ${i}`),
  )
}

export function findStep(jobId: string, name: string): RecordValue {
  const step = getSteps(jobId).find((candidate) => candidate.name === name)
  if (!step) throw new Error(`step not found: ${jobId}/${name}`)
  return step
}

export function runOf(step: RecordValue): string {
  return String(step.run ?? '')
}
