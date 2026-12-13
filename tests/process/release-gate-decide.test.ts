import { describe, expect, test } from 'bun:test'

import os from 'node:os'
import { REPO } from '../helpers/release-gate-decide-shared.js'

describe('gate-decide CLI', () => {
  test('exits 1 with an ::error:: line when GH_TOKEN is missing', () => {
    const result = Bun.spawnSync(
      ['bun', 'scripts/release/gate-decide.ts', '--out', os.tmpdir()],
      {
        env: {
          ...process.env,
          GH_TOKEN: '',
          GITHUB_REPOSITORY: REPO,
        },
      },
    )
    expect(result.exitCode).toBe(1)
    expect(result.stdout.toString()).toContain('::error::gate-decide failed:')
    expect(result.stdout.toString()).toContain('GH_TOKEN')
  })
})
