import fs from 'node:fs'

import { makeDir } from '../unit/git-worktree-fixtures'

export function fixture(): string {
  return fs.realpathSync(makeDir('bounded-read-'))
}
