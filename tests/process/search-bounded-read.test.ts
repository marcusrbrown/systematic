import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'

import path from 'node:path'
import { fixture } from '../helpers/search-bounded-read-shared.js'
import { cleanupTempDirs } from '../unit/git-worktree-fixtures'

afterEach(cleanupTempDirs)

describe('readBytesBounded', () => {
  // A blocked synchronous read cannot be interrupted by a test timeout, so the
  // read runs in a child process that is killed after a deadline.
  test('a FIFO is not a regular file and does not block the reader', () => {
    const dir = fixture()
    const fifo = path.join(dir, 'pipe')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    const script = `import { readBytesBounded } from ${JSON.stringify(
      path.resolve(import.meta.dirname, '../../src/lib/search-bounded-read.ts'),
    )}
console.log(JSON.stringify(readBytesBounded(process.env.TARGET ?? '', 100)))`

    const child = spawnSync(process.execPath, ['-e', script], {
      env: { ...process.env, TARGET: fifo },
      encoding: 'utf8',
      timeout: 10_000,
    })

    expect(child.signal).toBeNull()
    expect(JSON.parse(child.stdout)).toEqual({ kind: 'not-regular' })
  }, 20_000)
})
