import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'

import path from 'node:path'
import {
  acquireLock,
  processStartTime,
  releaseLock,
} from '../../src/lib/connect-state.js'
import {
  expectAcquired,
  newRoot,
  readHolder,
} from '../helpers/connect-state-shared.js'
import { cleanupTempDirs } from '../unit/git-worktree-fixtures'

afterEach(cleanupTempDirs)

// ── Process start time ──────────────────────────────────────────────────────

describe('processStartTime', () => {
  const supported =
    process.platform === 'darwin' || process.platform === 'linux'

  it.skipIf(!supported)('reads a stable value for a live process', () => {
    const first = processStartTime(process.pid)
    expect(typeof first).toBe('string')
    expect(first?.length).toBeGreaterThan(0)
    expect(processStartTime(process.pid)).toBe(first)
  })

  it.skipIf(!supported)(
    'returns undefined for a process that has exited',
    () => {
      const child = spawnSync('true')
      expect(child.pid).toBeGreaterThan(0)
      expect(processStartTime(child.pid)).toBeUndefined()
    },
  )
})

describe('lock with the real process table', () => {
  const supported =
    process.platform === 'darwin' || process.platform === 'linux'

  it.skipIf(!supported)(
    'is busy for a second acquire in a live process',
    () => {
      const root = newRoot()
      const first = expectAcquired(acquireLock(root))
      expect(acquireLock(root)).toEqual({ status: 'busy', reason: 'held' })
      expect(releaseLock(first)).toBe('released')
    },
  )

  it.skipIf(!supported)(
    'reclaims the lock a crashed process left behind',
    () => {
      const root = newRoot()
      const module = path.resolve(
        import.meta.dirname,
        '../../src/lib/connect-state.ts',
      )
      const child = spawnSync(
        process.execPath,
        [
          '-e',
          `import { acquireLock } from ${JSON.stringify(module)};
           const r = acquireLock(process.argv[1]);
           process.exit(r.status === 'acquired' ? 0 : 3)`,
          root,
        ],
        { encoding: 'utf8' },
      )
      expect(child.status).toBe(0)
      // The child exited without releasing, so its lock is still on disk.
      expect(readHolder(root).pid).toBe(child.pid)

      const result = acquireLock(root)
      const lock = expectAcquired(result)
      expect(result).toMatchObject({
        reclaimed: { reason: 'holder-dead', previousPid: child.pid },
      })
      expect(releaseLock(lock)).toBe('released')
    },
  )
})
