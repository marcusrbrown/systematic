/**
 * Wiring tests for the consumers of the generated-surface list (U5).
 *
 * CI, `postupgrade` and the Fro Bot autoheal prompt all call
 * `surfaces:regen` / `surfaces:drift` instead of keeping their own lists of
 * generators. These tests parse the workflow YAML and `package.json` (no
 * brittle line numbers, no step-name pinning) and assert:
 *   - CI has one drift step, in the job that fetches full history;
 *   - the autoheal prompt points at that command;
 *   - the prompt's never-hand-edit list names every surface output (R14).
 *
 * Read-only: nothing here writes a tracked file.
 */

import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import * as yaml from 'js-yaml'
import {
  GENERATED_SURFACES,
  type GeneratedSurface,
  literalPrefix,
} from '../../scripts/lib/generated-surfaces.js'
import { ROOT_DIR } from './git-worktree-fixtures.js'

type RecordValue = Record<string, unknown>

function isRecord(value: unknown): value is RecordValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asRecord(value: unknown, label: string): RecordValue {
  if (!isRecord(value)) {
    throw new Error(`${label} must be a mapping`)
  }
  return value
}

function asArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be a sequence`)
  }
  return value
}

function asString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`)
  }
  return value
}

function parseWorkflow(source: string): RecordValue {
  const { CORE_SCHEMA } = yaml
  return asRecord(yaml.load(source, { schema: CORE_SCHEMA }), 'workflow')
}

function readWorkflowSource(file: string): string {
  return fs.readFileSync(path.join(ROOT_DIR, '.github/workflows', file), 'utf8')
}

function jobSteps(
  workflow: RecordValue,
  jobId: string,
): readonly RecordValue[] {
  const jobs = asRecord(workflow.jobs, 'jobs')
  const job = asRecord(jobs[jobId], `${jobId} job`)
  return asArray(job.steps, `${jobId} steps`).map((step, index) =>
    asRecord(step, `${jobId} step ${index}`),
  )
}

/** The per-surface check commands the single drift step replaces. */
function perSurfaceDriftCommands(
  surfaces: readonly GeneratedSurface[],
): string[] {
  return surfaces.map((surface) => `bun run ${surface.checkScript}`)
}

const SINGLE_DRIFT_COMMAND = 'bun run surfaces:drift'

const STEP_ORDER_REFERENCES = [
  'bun install --frozen-lockfile',
  'bun run build',
  'bun run claude-code:build',
] as const

/**
 * Problems with the order of the `build` job's steps: the drift step must come
 * after install, build and the Claude Code build. A reference step that is
 * missing is a problem of its own, because `findIndex` returns -1 and
 * `-1 < drift` would otherwise pass.
 */
function driftStepOrderProblems(workflow: RecordValue): string[] {
  const steps = jobSteps(workflow, 'build')
  const runIndex = (command: string) =>
    steps.findIndex(
      (step) => typeof step.run === 'string' && step.run.trim() === command,
    )
  const problems: string[] = []
  const drift = runIndex(SINGLE_DRIFT_COMMAND)
  if (drift < 0) {
    problems.push(`the build job has no \`${SINGLE_DRIFT_COMMAND}\` step`)
  }
  for (const reference of STEP_ORDER_REFERENCES) {
    const index = runIndex(reference)
    if (index < 0) {
      problems.push(`the build job has no \`${reference}\` step`)
    } else if (drift >= 0 && drift < index) {
      problems.push(
        `\`${SINGLE_DRIFT_COMMAND}\` must come after \`${reference}\``,
      )
    }
  }
  return problems
}

/**
 * Problems with the `build` job's drift wiring; empty when it is right.
 * Takes the parsed workflow so a test can hand it a mutated copy.
 */
function buildJobDriftProblems(
  workflow: RecordValue,
  surfaces: readonly GeneratedSurface[],
): string[] {
  const steps = jobSteps(workflow, 'build')
  const problems: string[] = []

  const driftSteps = steps.filter(
    (step) =>
      typeof step.run === 'string' && step.run.trim() === SINGLE_DRIFT_COMMAND,
  )
  if (driftSteps.length !== 1) {
    problems.push(
      `expected exactly one \`${SINGLE_DRIFT_COMMAND}\` step, found ${driftSteps.length}`,
    )
  }

  const checkout = steps.find(
    (step) =>
      typeof step.uses === 'string' &&
      step.uses.startsWith('actions/checkout@'),
  )
  const checkoutWith = checkout?.with
  if (!isRecord(checkoutWith) || checkoutWith['fetch-depth'] !== 0) {
    problems.push('the build job checkout must use fetch-depth: 0')
  }

  for (const command of perSurfaceDriftCommands(surfaces)) {
    const stragglers = steps.filter(
      (step) => typeof step.run === 'string' && step.run.includes(command),
    )
    if (stragglers.length > 0) {
      problems.push(`a step still calls \`${command}\` directly`)
    }
  }
  return problems
}

/**
 * The text of the never-hand-edit bullet in the autoheal prompt: from the
 * "Never manually edit generated artifacts" sentence to the next blank line.
 */
function neverHandEditSection(prompt: string): string {
  const start = prompt.indexOf('Never manually edit generated artifacts')
  if (start < 0) {
    throw new Error('never-hand-edit bullet not found in the autoheal prompt')
  }
  const end = prompt.indexOf('\n\n', start)
  return prompt.slice(start, end < 0 ? undefined : end)
}

/**
 * Backticked tokens in `text`, parsed across line wraps: a token that wraps
 * onto the next line loses the wrap whitespace. Paths never contain spaces,
 * so dropping all whitespace inside a token is safe.
 */
function backtickedTokens(text: string): string[] {
  return [...text.matchAll(/`([^`]+)`/g)].map((match) =>
    (match[1] ?? '').replace(/\s+/g, ''),
  )
}

/**
 * Outputs whose literal prefix is not covered by any backticked token in the
 * prompt's never-hand-edit list. An output is covered when its literal prefix
 * starts with a token, so `docs/public/schemas/` covers `docs/public/schemas/v`.
 */
function uncoveredOutputs(
  prompt: string,
  surfaces: readonly GeneratedSurface[],
): string[] {
  const tokens = backtickedTokens(neverHandEditSection(prompt))
  const gaps: string[] = []
  for (const surface of surfaces) {
    for (const output of surface.outputs) {
      const prefix = literalPrefix(output)
      if (!tokens.some((token) => prefix.startsWith(token))) {
        gaps.push(`${surface.name}: ${output}`)
      }
    }
  }
  return gaps
}

function autohealPrompt(): string {
  const workflow = parseWorkflow(readWorkflowSource('fro-bot.yaml'))
  const env = asRecord(workflow.env, 'workflow env')
  return asString(env.AUTOHEAL_PROMPT, 'AUTOHEAL_PROMPT')
}

describe('generated-surface wiring: main.yaml', () => {
  const source = readWorkflowSource('main.yaml')

  test('the build job runs one drift step in the job that fetches full history', () => {
    const workflow = parseWorkflow(source)

    expect(buildJobDriftProblems(workflow, GENERATED_SURFACES)).toEqual([])
  })

  test('the drift step runs after install, build and the Claude Code build', () => {
    expect(driftStepOrderProblems(parseWorkflow(source))).toEqual([])
  })
})

describe('generated-surface wiring: Fro Bot autoheal prompt', () => {
  test('names the single drift command in the code-quality bullets', () => {
    const prompt = autohealPrompt()

    expect(prompt).toContain(SINGLE_DRIFT_COMMAND)
  })

  test('does not list per-surface drift commands', () => {
    const prompt = autohealPrompt()

    for (const command of perSurfaceDriftCommands(GENERATED_SURFACES)) {
      expect(prompt).not.toContain(command)
    }
  })

  test('names surfaces:regen as the canonical regenerate command', () => {
    expect(neverHandEditSection(autohealPrompt())).toContain(
      'bun run surfaces:regen',
    )
  })

  test('the never-hand-edit list names every surface output (R14)', () => {
    expect(uncoveredOutputs(autohealPrompt(), GENERATED_SURFACES)).toEqual([])
  })
})

describe('generated-surface wiring: postupgrade', () => {
  test('runs the build first and ends with surfaces:regen', () => {
    const packageJson = asRecord(
      JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8')),
      'package.json',
    )
    const scripts = asRecord(packageJson.scripts, 'scripts')
    const postupgrade = asString(scripts.postupgrade, 'postupgrade')
    const commands = postupgrade.split('&&').map((command) => command.trim())

    expect(commands[0]).toBe('bun run build')
    expect(commands.at(-1)).toBe('bun run surfaces:regen')
    expect(commands.indexOf('bun run surfaces:regen')).toBeGreaterThan(
      commands.indexOf('bun run build'),
    )
  })
})
