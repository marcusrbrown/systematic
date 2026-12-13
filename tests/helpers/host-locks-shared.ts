import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { HOST_LOCKS, type HostLock } from '../../scripts/sync-host-locks.ts'

/**
 * OpenSSF Scorecard's Pinned-Dependencies check flags `npm install <pkg>@<ver>`
 * in a workflow, because an exact version is not a hash. It accepts `npm ci`,
 * which installs only what a committed lockfile records, integrity hash
 * included. The v2 host CLI is therefore installed from a committed lock under
 * `scripts/host-locks/`, and the lock must name the version in
 * `scripts/opencode-host-pins.json`. Renovate bumps only the pin file; the
 * `host-locks` generated surface (run by `postupgrade`) regenerates the lock
 * in the same PR. These tests keep
 * the three in agreement.
 *
 * The v1 CLI jobs launch through `bunx`, which Scorecard does not parse, and
 * install nothing through npm, so they need no lock.
 */

export const REPO_ROOT = path.resolve(import.meta.dir, '../..')

/** `describe.each` and `test.each` take a mutable array. */
export const LOCKS: HostLock[] = [...HOST_LOCKS]

export function copyLockDir(lock: HostLock): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'host-locks-'))
  const target = path.join(dir, lock.dir)
  fs.mkdirSync(target, { recursive: true })
  for (const file of ['package.json', 'package-lock.json']) {
    fs.copyFileSync(
      path.join(REPO_ROOT, lock.dir, file),
      path.join(target, file),
    )
  }
  return dir
}
