/**
 * Contract tests for what a `ce:review` reviewer is shown and must return.
 *
 * The reviewer template carries a reviewer-rooted schema view and one
 * populated example. These tests run that example, and a finding on a deleted
 * file, through the packaged validator's `screen` phase and through
 * `screenReviewReturn`, so the text a reviewer sees cannot drift from what
 * `screen` accepts. They also pin the contrast with a parent-owned payload.
 */
import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { generateReviewerReturnSchemaContent } from '../../scripts/generate-review-artifact-schema.js'

import {
  asRecord,
  firstFinding,
  inProcessScreen,
  type JsonRecord,
  REPO_ROOT,
  REVIEWER,
  templateExample,
  VIEW_PATH,
} from '../helpers/ce-review-reviewer-contract-shared.js'

const VALIDATOR = path.join(
  REPO_ROOT,
  'skills/ce-review/scripts/validate-review.mjs',
)

function packagedScreen(payload: unknown): { status: number; stdout: string } {
  const result = spawnSync(
    'node',
    [VALIDATOR, 'screen', '--reviewer', REVIEWER, '--harness', 'opencode'],
    { input: JSON.stringify(payload), encoding: 'utf8', timeout: 30_000 },
  )
  return { status: result.status ?? -1, stdout: result.stdout ?? '' }
}

describe('reviewer schema view', () => {
  test('the committed view is the generator output', () => {
    expect(fs.readFileSync(VIEW_PATH, 'utf8')).toBe(
      generateReviewerReturnSchemaContent(),
    )
  })
})

describe('reviewer template example', () => {
  test('exits 0 through the packaged screen and admits one finding', () => {
    const result = packagedScreen(templateExample())

    expect(result.status, result.stdout).toBe(0)
    const output = asRecord(JSON.parse(result.stdout))
    expect(output.dispatch_outcome).toBe('findings')
    expect(output.admitted_findings).toHaveLength(1)
  })

  test('fails when a schema bound is violated instead of passing silently', () => {
    const finding = firstFinding(templateExample())
    const broken = {
      ...templateExample(),
      findings: [{ ...finding, line: 0 }],
    }

    expect(packagedScreen(broken).status).toBe(1)
    expect(inProcessScreen(broken).dispatch_outcome).toBe('malformed')
  })
})

describe('deleted-file finding', () => {
  function deletedFileReturn(): JsonRecord {
    const example = templateExample()
    const finding = firstFinding(example)
    return {
      ...example,
      findings: [
        {
          ...finding,
          file: 'src/auth/guard.ts',
          line: 12,
          evidence: [
            'Deleted file: base-side path and line, src/auth/guard.ts:12 no longer exists at head.',
            'The removed guard at src/auth/guard.ts:12 rejected unauthenticated callers.',
          ],
        },
      ],
    }
  }

  test('a base-side path and line, stated in the first evidence entry, exits 0 through the packaged screen', () => {
    const result = packagedScreen(deletedFileReturn())

    expect(result.status, result.stdout).toBe(0)
    const output = asRecord(JSON.parse(result.stdout))
    expect(output.dispatch_outcome).toBe('findings')
  })
})

describe('parent-owned fields', () => {
  const parentOwned: readonly (readonly [
    string,
    (p: JsonRecord) => JsonRecord,
  ])[] = [
    ['harness', (p) => ({ ...p, harness: 'opencode' })],
    ['dispatch_outcome', (p) => ({ ...p, dispatch_outcome: 'findings' })],
    [
      'a finding disposition',
      (p) => ({
        ...p,
        findings: [{ ...firstFinding(p), disposition: 'surviving' }],
      }),
    ],
  ]

  for (const [label, mutate] of parentOwned) {
    test(`screen rejects a payload with ${label}`, () => {
      const payload = mutate(templateExample())

      expect(packagedScreen(payload).status).toBe(1)
      expect(inProcessScreen(payload).dispatch_outcome).toBe('malformed')
    })
  }
})

// A Node crash such as MODULE_NOT_FOUND also exits 1, with no stdout. It must
// not be read as a reviewer rejection, which would trigger a re-ask.
describe('screen exit 1 needs the rejection envelope', () => {
  test('the envelope the prose names is what the helper prints on a rejection', () => {
    const result = spawnSync(
      'node',
      [VALIDATOR, 'screen', '--reviewer', REVIEWER, '--harness', 'opencode'],
      { input: '{not json', encoding: 'utf8', timeout: 30_000 },
    )
    expect(result.status).toBe(1)
    const out = asRecord(JSON.parse(result.stdout))
    expect(asRecord(out.screen).dispatch_outcome).toBe('malformed')
    expect(typeof asRecord(out.rejection).code).toBe('string')
  })

  test('a missing helper also exits 1, with no envelope on stdout', () => {
    const result = spawnSync(
      'node',
      [
        path.join(REPO_ROOT, 'skills/ce-review/scripts/does-not-exist.mjs'),
        'screen',
      ],
      { encoding: 'utf8', timeout: 30_000 },
    )
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('MODULE_NOT_FOUND')
  })
})
