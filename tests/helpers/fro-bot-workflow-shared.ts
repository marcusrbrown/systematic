import fs from 'node:fs'

import path from 'node:path'
import * as yaml from 'js-yaml'

export const WORKFLOW_PATH = path.resolve(
  process.cwd(),
  '.github/workflows/fro-bot.yaml',
)

export type RecordValue = Record<string, unknown>

export function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asRecord(value: unknown, label: string): RecordValue {
  if (!isRecord(value)) {
    throw new Error(`${label} must be a mapping`)
  }
  return value
}

export function asArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be a sequence`)
  }
  return value
}

export function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`)
  }
  return value
}

export function readWorkflow(): { source: string; workflow: RecordValue } {
  const source = fs.readFileSync(WORKFLOW_PATH, 'utf8')
  const { CORE_SCHEMA } = yaml
  const parsed = yaml.load(source, { schema: CORE_SCHEMA })
  return {
    source,
    workflow: asRecord(parsed, 'workflow'),
  }
}

export function findStep(steps: readonly unknown[], name: string): RecordValue {
  const step = steps.find(
    (candidate): candidate is RecordValue =>
      isRecord(candidate) && candidate.name === name,
  )
  if (!step) {
    throw new Error(`step not found: ${name}`)
  }
  return step
}

export interface RoutingInputs {
  mode: string
  prompt: string
  'correlation-id': string
  'release-tag': string
}

/**
 * Evaluates a `${{ ... }}` expression limited to the operators the routing
 * expressions use (`&&`, `||`, `==`, `!=`, parentheses, string literals and
 * `github.event_name` / `github.event.schedule` / `inputs.<name>` lookups).
 * Inputs a dispatch does not carry resolve to the empty string, as in Actions;
 * `mode` defaults to `autoheal`, as declared on workflow_dispatch.
 *
 * `github.token` and `secrets.FRO_BOT_PAT` resolve to their own names so a
 * test can tell which credential an expression selects without a real secret.
 *
 * `steps.<id>.outputs.<name>` and `needs.<job>.outputs.<name>` read from the
 * optional `context` and resolve to the empty string when absent, as in Actions.
 */
export interface OutputsContext {
  readonly steps?: Record<string, Record<string, string>>
  readonly needs?: Record<string, Record<string, string>>
}

export function compileExpression(
  expression: string,
): (
  github: { event_name: string; schedule: string },
  inputs: Partial<RoutingInputs>,
  vars?: Record<string, string>,
  context?: OutputsContext,
) => string {
  const body = expression
    .trim()
    .replace(/^\$\{\{/, '')
    .replace(/\}\}$/, '')
    .replace(/github\.event\.schedule/g, 'github.schedule')
    .replace(/inputs\.correlation-id/g, "inputs['correlation-id']")
    .replace(
      /\b(steps|needs)\.([\w-]+)\.outputs\.([\w-]+)/g,
      "output('$1', '$2', '$3')",
    )
    .replace(/([=!])=/g, '$1==')
  const evaluate = new Function(
    'github',
    'inputs',
    'vars',
    'secrets',
    'output',
    `return (${body});`,
  )
  return (github, inputs, vars = {}, context = {}) => {
    const result: unknown = evaluate(
      { token: 'github.token', ...github },
      {
        mode: 'autoheal',
        prompt: '',
        'correlation-id': '',
        'release-tag': '',
        ...inputs,
      },
      vars,
      { FRO_BOT_PAT: 'secrets.FRO_BOT_PAT' },
      (root: 'steps' | 'needs', id: string, name: string) =>
        context[root]?.[id]?.[name] ?? '',
    )
    return typeof result === 'string' ? result : String(result)
  }
}

export const RUN_CONTEXT_STEP = 'Compute UTC run context'

export const APPROVAL_RULE_STEP = 'Decide whether Fro Bot may approve'

export const BACKSTOP_STEP = 'Dismiss disallowed Fro Bot approvals'

export function froBotSteps(): readonly unknown[] {
  const { workflow } = readWorkflow()
  const jobs = asRecord(workflow.jobs, 'jobs')
  const froBot = asRecord(jobs['fro-bot'], 'fro-bot job')
  return asArray(froBot.steps, 'fro-bot steps')
}

export function backstopJob(): RecordValue {
  const { workflow } = readWorkflow()
  const jobs = asRecord(workflow.jobs, 'jobs')
  return asRecord(jobs['approval-backstop'], 'approval-backstop job')
}

export function backstopSteps(): readonly unknown[] {
  return asArray(backstopJob().steps, 'approval-backstop steps')
}

/** The backstop runs in its own job; every other step here is in the agent job. */
export function stepNamed(name: string): RecordValue {
  return findStep(
    name === BACKSTOP_STEP ? backstopSteps() : froBotSteps(),
    name,
  )
}

export const PREHEAD_STEP = 'Refuse fork PR heads from comment triggers'
