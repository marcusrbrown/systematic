import fs from 'node:fs'
import path from 'node:path'

import { makeDir } from '../unit/git-worktree-fixtures'

// ── Fixtures ────────────────────────────────────────────────────────────────

/** A project root holding `files` (path to content). */
export function project(files: Record<string, string>): string {
  const root = makeDir('connect-pins-')
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return root
}

export const PIN_FILE = 'pins.json'
