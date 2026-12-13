import fs from 'node:fs'
import path from 'node:path'

// Key terms only. These pin the safety and routing rules an agent must keep
// reading from the skill, not its wording.

export const ROOT = path.resolve(import.meta.dirname, '../..')

export const read = (rel: string) =>
  fs.readFileSync(path.join(ROOT, rel), 'utf8')

export const SKILL = read('skills/git-worktree/SKILL.md')
