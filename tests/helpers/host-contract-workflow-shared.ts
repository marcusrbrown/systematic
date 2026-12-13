import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'

/**
 * Locks the structural invariants the host-contract guard
 * (scripts/host-contract-guard.ts) depends on but cannot itself verify,
 * since they live in the workflow YAML, not in the guard script. Kept as a
 * sibling of host-contract-guard.test.ts (not merged into it) because these
 * assertions are about the workflow file's shape, not the guard's parsing
 * logic -- one file per concern keeps a workflow-YAML-format regression
 * from being misdiagnosed as a guard-logic regression.
 */

export const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/main.yaml',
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

export function readWorkflow(): RecordValue {
  const source = fs.readFileSync(WORKFLOW_PATH, 'utf8')
  const { CORE_SCHEMA } = yaml
  return asRecord(yaml.load(source, { schema: CORE_SCHEMA }), 'workflow')
}

export function findStep(steps: readonly unknown[], name: string): RecordValue {
  const step = steps.find(
    (candidate): candidate is RecordValue =>
      isRecord(candidate) && candidate.name === name,
  )
  if (!step) throw new Error(`step not found: ${name}`)
  return step
}

export function normalizeCondition(condition: string): string {
  return condition.replace(/\s+/g, ' ').trim()
}

/** A `${{ ... }}`-wrapped expression and the bare expression are the same. */
export function bareExpression(condition: unknown): string {
  const text = normalizeCondition(String(condition ?? ''))
  const wrapped = /^\$\{\{\s*([\s\S]*?)\s*\}\}$/.exec(text)
  return wrapped?.[1] ? normalizeCondition(wrapped[1]) : text
}

export const REPO_ROOT = path.resolve(process.cwd())

export const V1_JOBS = [
  'host-contract-v1-floor',
  'host-contract-v1-current',
] as const

export function getJob(id: string): RecordValue {
  const workflow = readWorkflow()
  const jobs = asRecord(workflow.jobs, 'jobs')
  return asRecord(jobs[id], `${id} job`)
}

export function jobSteps(id: string): readonly unknown[] {
  return asArray(getJob(id).steps, `${id} steps`)
}
