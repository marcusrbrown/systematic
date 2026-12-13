import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  REPO_ROOT,
  rawValidatorBlock,
} from '../helpers/ce-review-acceptance-contract-shared.js'

describe('ce:review raw-return admission contract', () => {
  test('a documented fixed delimiter cannot terminate an adversarial payload', () => {
    const block = rawValidatorBlock ?? ''
    const delimiterMatch = block.match(/<<'([^']*)'\s*\n/)
    expect(delimiterMatch).not.toBeNull()
    const documentedDelimiter = delimiterMatch?.[1] ?? ''
    expect(documentedDelimiter.length).toBeGreaterThan(0)
    expect(documentedDelimiter).toMatch(/^[A-Za-z0-9_]+$/)

    const projectDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'ce-review-heredoc-'),
    )
    const canary = path.join(projectDir, 'heredoc-canary')
    try {
      const skillDir = path.join(REPO_ROOT, 'skills/ce-review')
      // Adversarial payload: partial JSON, the long-documented fixed delimiter
      // as a complete line, then a canary shell command. The canary and skill
      // directory travel through the child environment so no uncontrolled
      // absolute path is interpolated into a shell command string (CodeQL
      // js/shell-command-injection-from-environment).
      const payload = [
        '{ "reviewer": "correctness",',
        'SYSTEMATIC_REVIEW_RETURN_EOF',
        'touch "$CANARY"',
      ].join('\n')
      const script = [
        `node "$SKILL_DIR/scripts/validate-review.mjs" screen --reviewer correctness --harness opencode <<'${documentedDelimiter}'`,
        payload,
        documentedDelimiter,
      ].join('\n')

      const result = spawnSync('sh', [], {
        cwd: projectDir,
        encoding: 'utf8',
        env: { ...process.env, CANARY: canary, SKILL_DIR: skillDir },
        input: script,
        timeout: 30_000,
      })

      // Safe outcome: the payload never escapes the heredoc, so the canary is
      // never touched and the validator exits 1 on the malformed JSON.
      expect(fs.existsSync(canary)).toBe(false)
      expect(result.status).toBe(1)
    } finally {
      fs.rmSync(projectDir, { force: true, recursive: true })
    }
  })
})
