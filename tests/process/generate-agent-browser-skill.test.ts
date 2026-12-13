import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'

import path from 'node:path'

import { REPO_ROOT } from '../helpers/generate-agent-browser-skill-shared.js'

// ---------------------------------------------------------------------------
// Temp dir helpers
// ---------------------------------------------------------------------------

const TEMP_ROOTS: string[] = []

afterAll(() => {
  for (const root of TEMP_ROOTS) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// --check integration: real repo artifacts are in sync
// ---------------------------------------------------------------------------

describe('--check integration', () => {
  test('drift check passes on the real repo (both artifacts up to date)', () => {
    const result = Bun.spawnSync(
      [
        'bun',
        path.join(REPO_ROOT, 'scripts/generate-agent-browser-skill.ts'),
        '--check',
      ],
      { cwd: REPO_ROOT, stdout: 'pipe', stderr: 'pipe' },
    )
    expect(result.exitCode).toBe(0)
    expect(result.stdout.toString()).toContain('up to date')
  })
})
