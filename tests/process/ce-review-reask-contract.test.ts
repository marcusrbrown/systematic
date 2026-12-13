/**
 * Contract tests for how `ce:review` handles a rejected reviewer return.
 *
 * The skill text sets the re-ask limit, the same-session rule, the ban on
 * payload rewriting and repair agents, and the one-terminal-result rule. The
 * pipeline behavior behind it runs the packaged validator as a subprocess, so
 * a rejected return, a corrected return and a return with no continuation are
 * carried through the real `screen`, `prepare`, `merge` and `finalize` phases.
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'

import path from 'node:path'
import { REPO_ROOT } from '../helpers/ce-review-reask-contract-shared.js'
import { buildScreenReturn } from '../unit/review-run-fixtures.js'

const VALIDATOR = path.join(
  REPO_ROOT,
  'skills/ce-review/scripts/validate-review.mjs',
)

// --- real helper pipeline ---------------------------------------------------

interface HelperRun {
  readonly status: number
  readonly stdout: string
  readonly stderr: string
}

type Json = Record<string, unknown>

function isJson(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asJson(value: unknown): Json {
  if (!isJson(value)) throw new Error('expected a JSON object')
  return value
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('expected a JSON array')
  return value
}

function runHelper(args: readonly string[], input: string): HelperRun {
  const result = spawnSync('node', [VALIDATOR, ...args], {
    input,
    encoding: 'utf8',
    timeout: 30_000,
    maxBuffer: 64 * 1024 * 1024,
  })
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

/** One `screen` call, parsed. Exit 2 has no stdout, so `parsed` is undefined. */
function screen(reviewer: string, rawReturn: string) {
  const run = runHelper(
    ['screen', '--reviewer', reviewer, '--harness', 'opencode'],
    rawReturn,
  )
  return {
    status: run.status,
    stderr: run.stderr,
    parsed: run.stdout.length > 0 ? asJson(JSON.parse(run.stdout)) : undefined,
  }
}

/** The persona's `prepare` entry: a bare result on exit 0, `screen` on exit 1. */
function terminalOf(
  reviewer: string,
  call: ReturnType<typeof screen>,
): { reviewer: string; result: unknown } {
  if (call.parsed === undefined) throw new Error('screen produced no result')
  return {
    reviewer,
    result: call.status === 0 ? call.parsed : call.parsed.screen,
  }
}

const SECURITY_SURFACE = ['src/auth.ts']
const CLEAN_VERDICT = 'All requirements met.'
const WITHHELD_VERDICT =
  'Review did not reach a clean verdict; see blocking reasons and coverage for detail.'

/** What the parent writes for a persona that never produced a `screen` result. */
function lifecycleEntry(
  reviewer: string,
  outcome: 'never_returned' | 'validation_unavailable',
): Terminal {
  return {
    reviewer,
    result: {
      dispatch_outcome: outcome,
      admitted_findings: [],
      residual_risks: [],
      testing_gaps: [],
      harness: 'opencode',
    },
  }
}

function validReturn(reviewer: string, file: string): string {
  return JSON.stringify(buildScreenReturn({ reviewer, findings: [{ file }] }))
}

/** A return `screen` rejects on `field`, with a value outside the closed set. */
function returnBrokenAt(
  reviewer: string,
  file: string,
  field: 'severity' | 'owner',
): string {
  const payload = asJson(buildScreenReturn({ reviewer, findings: [{ file }] }))
  const finding = asJson(asArray(payload.findings)[0])
  finding[field] = 'not-in-the-set'
  return JSON.stringify(payload)
}

interface Dispatch {
  readonly persona: string
  readonly dispatch_outcome: string
  readonly selection_surface?: readonly string[]
}

interface Terminal {
  readonly reviewer: string
  readonly result: unknown
}

function phase(name: string, input: unknown) {
  const run = runHelper([name], JSON.stringify(input))
  return {
    status: run.status,
    stderr: run.stderr,
    value: run.status === 0 ? asJson(JSON.parse(run.stdout)) : undefined,
  }
}

/** Real `prepare`, `merge` and `finalize` over the personas' terminal results. */
function finalizeTerminals(
  terminals: readonly Terminal[],
  dispatches: readonly Dispatch[],
) {
  const prepared = phase('prepare', {
    screen_results: terminals,
    selected_dispatches: dispatches,
  })
  if (prepared.value === undefined) {
    throw new Error(`prepare exited ${prepared.status}: ${prepared.stderr}`)
  }
  expect(asArray(prepared.value.candidate_groups)).toEqual([])
  const merged = phase('merge', {
    prepared: prepared.value,
    adjudication: { decisions: [] },
  })
  if (merged.value === undefined) {
    throw new Error(`merge exited ${merged.status}: ${merged.stderr}`)
  }
  const finalized = phase('finalize', {
    merge: merged.value,
    prepared: prepared.value,
    screen_results: terminals,
    dispatch_records: dispatches,
    validator_lifecycle_results: [],
    plan_assessment: { verdict: 'All requirements met.', results: [] },
    parent_run_metadata: {
      run_id: 'run-1',
      mode: 'interactive',
      harness: 'opencode',
      branch: 'main',
      head_sha: 'a'.repeat(40),
      selected_dispatches: dispatches,
      timestamps: {
        started_at: '2026-01-01T00:00:00.000Z',
        completed_at: '2026-01-01T00:05:00.000Z',
      },
      validation: { status: 'not_attempted', reason: 'no autofix applied' },
      applied_fixes: [],
    },
  })
  if (finalized.value === undefined) {
    throw new Error(`finalize exited ${finalized.status}: ${finalized.stderr}`)
  }
  const artifact = asJson(finalized.value.artifact)
  const report = asJson(finalized.value.report)
  return {
    artifact,
    dispatches: asArray(artifact.dispatches).map(asJson),
    verdict: artifact.verdict,
    riskCoverage: asArray(artifact.risk_coverage ?? []),
    failedReviewers: asArray(asJson(report.coverage).failed_reviewers),
  }
}

function dispatchFor(
  dispatches: readonly Json[],
  persona: string,
): Json | undefined {
  return dispatches.find((entry) => entry.persona === persona)
}

const CORRECTNESS_DISPATCH: Dispatch = {
  persona: 'correctness',
  dispatch_outcome: 'findings',
}

function securityDispatch(outcome: string): Dispatch {
  return {
    persona: 'security',
    dispatch_outcome: outcome,
    selection_surface: SECURITY_SURFACE,
  }
}

describe('one terminal result per persona (real helper)', () => {
  test('reject then accept: only the corrected return enters prepare and finalize', () => {
    const first = screen(
      'security',
      returnBrokenAt('security', 'src/auth.ts', 'severity'),
    )
    const second = screen('security', validReturn('security', 'src/auth.ts'))
    const correctness = screen(
      'correctness',
      validReturn('correctness', 'src/a.ts'),
    )

    expect(first.status).toBe(1)
    expect(second.status).toBe(0)
    expect(correctness.status).toBe(0)

    const run = finalizeTerminals(
      [terminalOf('correctness', correctness), terminalOf('security', second)],
      [CORRECTNESS_DISPATCH, securityDispatch('findings')],
    )

    expect(run.dispatches).toHaveLength(2)
    const security = dispatchFor(run.dispatches, 'security')
    expect(security?.dispatch_outcome).toBe('findings')
    expect(security?.input_finding_count).toBe(1)
    expect(security && 'rejection_reason' in security).toBe(false)
    expect(run.artifact.run_status).toBe('completed')
    expect(run.verdict).toBe(CLEAN_VERDICT)
    expect(run.riskCoverage).toEqual([])
    expect(run.failedReviewers).toEqual([])
  })

  test('prepare still rejects the rejected and the corrected result together as a duplicate persona', () => {
    const first = screen(
      'security',
      returnBrokenAt('security', 'src/auth.ts', 'severity'),
    )
    const second = screen('security', validReturn('security', 'src/auth.ts'))

    const both = phase('prepare', {
      screen_results: [
        terminalOf('security', first),
        terminalOf('security', second),
      ],
      selected_dispatches: [securityDispatch('findings')],
    })

    expect(both.status).toBe(1)
    expect(both.stderr).toContain('duplicate persona outcome')
  })

  test('reject then reject: the second malformed result is terminal, carries its reason, and blocks a clean verdict', () => {
    const first = screen(
      'security',
      returnBrokenAt('security', 'src/auth.ts', 'severity'),
    )
    const second = screen(
      'security',
      returnBrokenAt('security', 'src/auth.ts', 'owner'),
    )
    const correctness = screen(
      'correctness',
      validReturn('correctness', 'src/a.ts'),
    )

    expect(first.status).toBe(1)
    expect(second.status).toBe(1)
    expect(asJson(first.parsed?.rejection).code).toBe('schema_validation')
    expect(asJson(second.parsed?.rejection).code).toBe('schema_validation')

    const run = finalizeTerminals(
      [terminalOf('correctness', correctness), terminalOf('security', second)],
      [CORRECTNESS_DISPATCH, securityDispatch('malformed')],
    )

    expect(run.dispatches).toHaveLength(2)
    const security = dispatchFor(run.dispatches, 'security')
    expect(security?.dispatch_outcome).toBe('malformed')
    expect(security?.rejection_reason).toContain('findings.0.owner')
    expect(security?.rejection_reason).not.toContain('findings.0.severity')
    expect(run.artifact.run_status).toBe('degraded')
    expect(run.verdict).toBe(WITHHELD_VERDICT)
    expect(run.riskCoverage).toEqual([
      { persona: 'security', satisfied: false },
    ])
    expect(run.failedReviewers).toContain('security')
  })

  test('no continuation: the first malformed result is terminal after a single screen', () => {
    const only = screen(
      'security',
      returnBrokenAt('security', 'src/auth.ts', 'severity'),
    )
    const correctness = screen(
      'correctness',
      validReturn('correctness', 'src/a.ts'),
    )

    expect(only.status).toBe(1)

    const run = finalizeTerminals(
      [terminalOf('correctness', correctness), terminalOf('security', only)],
      [CORRECTNESS_DISPATCH, securityDispatch('malformed')],
    )

    expect(run.dispatches).toHaveLength(2)
    const security = dispatchFor(run.dispatches, 'security')
    expect(security?.dispatch_outcome).toBe('malformed')
    expect(security?.rejection_reason).toContain('findings.0.severity')
    expect(run.artifact.run_status).toBe('degraded')
    expect(run.verdict).toBe(WITHHELD_VERDICT)
    expect(run.riskCoverage).toEqual([
      { persona: 'security', satisfied: false },
    ])
  })

  test('a rejection without a helper row stays malformed with no invented rejection_reason', () => {
    const fenced = screen(
      'correctness',
      `\`\`\`json\n${validReturn('correctness', 'src/a.ts')}\n\`\`\``,
    )

    expect(fenced.status).toBe(1)
    expect(asJson(fenced.parsed?.rejection).code).toBe('malformed_json')
    expect(asJson(fenced.parsed?.screen).rejected_summary).toBeUndefined()

    const run = finalizeTerminals(
      [terminalOf('correctness', fenced)],
      [{ persona: 'correctness', dispatch_outcome: 'malformed' }],
    )

    const correctness = dispatchFor(run.dispatches, 'correctness')
    expect(correctness?.dispatch_outcome).toBe('malformed')
    expect(correctness && 'rejection_reason' in correctness).toBe(false)
    expect(asArray(run.artifact.input_findings)).toEqual([])
  })

  test('malformed, never-returned and validation-unavailable keep three distinct outcomes', () => {
    const accepted = screen(
      'correctness',
      validReturn('correctness', 'src/a.ts'),
    )
    const malformed = screen('testing', 'not json at all')
    const withheld = screen('adversarial', '   \n')

    expect(malformed.status).toBe(1)
    // Empty stdin never arrived, so it is a launch failure with no stdout.
    expect(withheld.status).toBe(2)
    expect(withheld.parsed).toBeUndefined()

    const run = finalizeTerminals(
      [
        terminalOf('correctness', accepted),
        terminalOf('testing', malformed),
        lifecycleEntry('maintainability', 'never_returned'),
        lifecycleEntry('adversarial', 'validation_unavailable'),
      ],
      [
        CORRECTNESS_DISPATCH,
        { persona: 'testing', dispatch_outcome: 'malformed' },
        { persona: 'maintainability', dispatch_outcome: 'never_returned' },
        { persona: 'adversarial', dispatch_outcome: 'validation_unavailable' },
      ],
    )

    expect(run.dispatches).toHaveLength(4)
    const outcomes = Object.fromEntries(
      run.dispatches.map((entry) => [entry.persona, entry.dispatch_outcome]),
    )
    expect(outcomes).toEqual({
      correctness: 'findings',
      testing: 'malformed',
      maintainability: 'never_returned',
      adversarial: 'validation_unavailable',
    })
    expect(run.artifact.run_status).toBe('degraded')
    for (const persona of ['testing', 'maintainability', 'adversarial']) {
      expect(run.failedReviewers).toContain(persona)
    }
    expect(
      asArray(run.artifact.input_findings).map((row) => asJson(row).reviewer),
    ).not.toContain('adversarial')
  })

  test('an exit 2 retry with identical bytes yields the same empty result and no screen result', () => {
    const first = screen('security', '')
    const retry = screen('security', '')

    expect(first.status).toBe(2)
    expect(retry.status).toBe(2)
    expect(first.parsed).toBeUndefined()
    expect(retry.parsed).toBeUndefined()
    expect(retry.stderr).toBe(first.stderr)

    // The persona can still be re-asked afterwards: nothing was consumed.
    const rejected = screen(
      'security',
      returnBrokenAt('security', 'src/auth.ts', 'severity'),
    )
    const corrected = screen('security', validReturn('security', 'src/auth.ts'))
    expect(rejected.status).toBe(1)
    expect(corrected.status).toBe(0)
  })
})
