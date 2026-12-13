import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { findStep, runOf } from '../helpers/release-gate-workflow-shared.js'

const HAS_JQ = spawnSync('jq', ['--version']).status === 0

describe('release-gate approval subject', () => {
  const HEAD = 'a'.repeat(40)

  function approveRun(): string {
    return runOf(findStep('approve', 'Approve'))
  }

  test.skipIf(!HAS_JQ)(
    'jq emits compact sorted-key JSON with no trailing newline',
    () => {
      const match = approveRun().match(/^\s*(jq -cjnS .*)$/m)
      expect(match).not.toBeNull()
      const command = match?.[1] ?? ''

      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-'))
      try {
        fs.mkdirSync(path.join(dir, 'approval'))
        const result = spawnSync('bash', ['-e', '-c', command], {
          cwd: dir,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '',
            RUNNER_TEMP: dir,
            HEAD_SHA: HEAD,
            PR: '42',
            GITHUB_REPOSITORY: 'marcusrbrown/systematic',
            REVIEW_ID: '123',
          },
        })
        expect(result.status).toBe(0)
        expect(
          fs.readFileSync(path.join(dir, 'approval', 'approval.json'), 'utf8'),
        ).toBe(
          `{"headSha":"${HEAD}","pr":42,"repo":"marcusrbrown/systematic","reviewId":123}`,
        )
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})

describe('release-gate approve step (executed)', () => {
  const HEAD = 'a'.repeat(40)
  const OTHER = 'b'.repeat(40)

  // Answers from env: STUB_HEAD_BEFORE / STUB_HEAD_AFTER for the first and
  // later head reads, STUB_REVIEW_ID for the approval POST, STUB_DISMISS_FAIL to fail the dismissal PUT.
  const GH_STUB = `#!/usr/bin/env bash
echo "gh $*" >> "$STUB_LOG"
case "$*" in
  *"-X POST"*/reviews*) printf '%s\\n' "$STUB_REVIEW_ID"; exit 0 ;;
  *"-X PUT"*/dismissals*) [ -z "\${STUB_DISMISS_FAIL:-}" ] || { echo "HTTP 403" >&2; exit 1; }; echo '{}'; exit 0 ;;
  *"/pulls/"*"--jq .head.sha"*)
    n=$(cat "$STUB_COUNT" 2>/dev/null || echo 0)
    echo $((n + 1)) > "$STUB_COUNT"
    if [ "$n" -eq 0 ]; then printf '%s\\n' "$STUB_HEAD_BEFORE"; else printf '%s\\n' "$STUB_HEAD_AFTER"; fi
    exit 0 ;;
esac
echo "unexpected gh call: $*" >&2
exit 1
`

  interface Scenario {
    headBefore?: string
    headAfter?: string
    dismissFails?: boolean
  }

  function runApprove(scenario: Scenario) {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'release-gate-'))
    try {
      const bin = path.join(cwd, 'bin')
      fs.mkdirSync(bin)
      fs.writeFileSync(path.join(bin, 'gh'), GH_STUB, { mode: 0o755 })
      const log = path.join(cwd, 'stub.log')
      const output = path.join(cwd, 'github-output')
      fs.writeFileSync(log, '')
      fs.writeFileSync(output, '')

      const result = spawnSync(
        'bash',
        ['-e', '-c', runOf(findStep('approve', 'Approve'))],
        {
          cwd,
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env.PATH ?? ''}`,
            HOME: cwd,
            RUNNER_TEMP: cwd,
            GITHUB_OUTPUT: output,
            GITHUB_REPOSITORY: 'marcusrbrown/systematic',
            GH_TOKEN: 'token',
            PR: '42',
            HEAD_SHA: HEAD,
            STUB_LOG: log,
            STUB_COUNT: path.join(cwd, 'count'),
            STUB_HEAD_BEFORE: scenario.headBefore ?? HEAD,
            STUB_HEAD_AFTER: scenario.headAfter ?? HEAD,
            STUB_REVIEW_ID: '123',
            ...(scenario.dismissFails ? { STUB_DISMISS_FAIL: '1' } : {}),
          },
        },
      )

      const calls = fs.readFileSync(log, 'utf8').split('\n').filter(Boolean)
      const subjectPath = path.join(cwd, 'approval', 'approval.json')
      return {
        status: result.status,
        output: `${result.stdout}${result.stderr}`,
        outputs: fs.readFileSync(output, 'utf8'),
        posts: calls.filter((c) => c.includes('-X POST')),
        dismissals: calls.filter((c) => c.includes('-X PUT')),
        subject: fs.existsSync(subjectPath)
          ? fs.readFileSync(subjectPath, 'utf8')
          : undefined,
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  }

  test.skipIf(!HAS_JQ)(
    'head unchanged: approves once and writes the subject',
    () => {
      const r = runApprove({})

      expect(r.status).toBe(0)
      expect(r.posts).toHaveLength(1)
      expect(r.posts[0]).toContain(
        'repos/marcusrbrown/systematic/pulls/42/reviews',
      )
      expect(r.posts[0]).toContain(`commit_id=${HEAD}`)
      expect(r.posts[0]).toContain('event=APPROVE')
      expect(r.posts[0]).toContain(
        `body=Scheduled release approval for ${HEAD}.`,
      )
      expect(r.dismissals).toEqual([])
      expect(r.subject).toBe(
        `{"headSha":"${HEAD}","pr":42,"repo":"marcusrbrown/systematic","reviewId":123}`,
      )
      expect(r.outputs).toContain('approved=true')
    },
  )

  test('head changed before approval: no POST and approved=false', () => {
    const r = runApprove({ headBefore: OTHER })

    expect(r.status).toBe(0)
    expect(r.posts).toEqual([])
    expect(r.dismissals).toEqual([])
    expect(r.subject).toBeUndefined()
    expect(r.output).toContain('::notice::')
    expect(r.outputs).toContain('approved=false')
    expect(r.outputs).not.toContain('approved=true')
  })

  test('head changed after approval: dismisses the review and approved=false', () => {
    const r = runApprove({ headAfter: OTHER })

    expect(r.status).toBe(0)
    expect(r.posts).toHaveLength(1)
    expect(r.dismissals).toHaveLength(1)
    expect(r.dismissals[0]).toContain('pulls/42/reviews/123/dismissals')
    expect(r.dismissals[0]).toContain('event=DISMISS')
    expect(r.subject).toBeUndefined()
    expect(r.outputs).toContain('approved=false')
    expect(r.outputs).not.toContain('approved=true')
  })

  test('a failed dismissal warns but still exits 0 with approved=false', () => {
    const r = runApprove({ headAfter: OTHER, dismissFails: true })

    expect(r.status).toBe(0)
    expect(r.dismissals).toHaveLength(1)
    expect(r.output).toContain('::warning::')
    expect(r.outputs).toContain('approved=false')
  })
})
