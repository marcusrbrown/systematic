import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'

import path from 'node:path'
import { ROOT, SKILL } from '../helpers/git-worktree-skills-contract-shared.js'

const SCRIPT = path.join(
  ROOT,
  'skills/git-worktree/scripts/worktree-manager.sh',
)

describe('git-worktree SKILL.md', () => {
  test('documents every command and flag the script help lists', () => {
    const help = spawnSync('bash', [SCRIPT, 'help'], { encoding: 'utf8' })
    expect(help.status).toBe(0)
    for (const token of [
      'create',
      'list',
      'switch',
      'copy-env',
      'cleanup',
      '--base',
      '--remove',
    ]) {
      expect(help.stdout).toContain(token)
      expect(SKILL).toContain(token)
    }
  })
})
