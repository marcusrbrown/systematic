import { afterEach, describe, expect, it } from 'bun:test'

import { readPinValue } from '../../src/lib/connect-pins.js'
import { PIN_FILE, project } from '../helpers/connect-pins-shared.js'
import { cleanupTempDirs, git } from '../unit/git-worktree-fixtures'

afterEach(cleanupTempDirs)

// ── Happy path ──────────────────────────────────────────────────────────────

describe('readPinValue: reading', () => {
  it('reads an untracked file in a git checkout', () => {
    const root = project({ [PIN_FILE]: '{"v":"3.0.0"}' })
    git(root, ['init', '-q'])
    expect(readPinValue(root, PIN_FILE, 'v')).toEqual({
      kind: 'ok',
      value: '3.0.0',
    })
  })
})
