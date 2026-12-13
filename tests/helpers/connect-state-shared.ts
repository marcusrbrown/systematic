import fs from 'node:fs'
import path from 'node:path'
import {
  type LockHandle,
  type LockResult,
  prepareStateRoot,
} from '../../src/lib/connect-state.js'
import { makeDir } from '../unit/git-worktree-fixtures'

export function newRoot(allowedRoots: readonly string[] = []): string {
  const result = prepareStateRoot(
    path.join(makeDir('connect-state-'), 'state'),
    {
      allowedRoots,
    },
  )
  if (result.status !== 'ok') throw new Error(`state root ${result.reason}`)
  return result.root
}

export function expectAcquired(result: LockResult): LockHandle {
  if (result.status !== 'acquired') {
    throw new Error(`lock ${result.status}: ${JSON.stringify(result)}`)
  }
  return result.lock
}

export function readHolder(root: string): Record<string, unknown> {
  return JSON.parse(
    fs.readFileSync(path.join(root, 'lock', 'holder.json'), 'utf8'),
  )
}
