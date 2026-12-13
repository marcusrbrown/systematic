import { describe, expect, test } from 'bun:test'

import { SKILL } from '../helpers/git-worktree-skills-contract-shared.js'

function fencedBlocks(text: string): string[] {
  const blocks: string[] = []
  let buffer: string[] | undefined
  for (const line of text.split('\n')) {
    if (!line.startsWith('```')) {
      buffer?.push(line)
    } else if (buffer === undefined) {
      buffer = []
    } else {
      blocks.push(buffer.join('\n'))
      buffer = undefined
    }
  }
  return blocks
}

describe('git-worktree SKILL.md', () => {
  test('keeps its name', () => {
    expect(SKILL).toMatch(/^name: git-worktree$/m)
  })

  test('removal output carries the ignored= token the script prints', () => {
    expect(SKILL).toContain('ignored=')
  })

  test('names the base-unresolved error code the script emits', () => {
    expect(SKILL).toContain('`base-unresolved`')
  })

  test('every block that calls the script anchors it with SKILL_DIR', () => {
    const calling = fencedBlocks(SKILL).filter((block) =>
      block.includes('worktree-manager.sh'),
    )
    expect(calling.length).toBeGreaterThan(0)
    for (const block of calling) {
      expect(block).toMatch(/SKILL_DIR="[^"]*";/)
      expect(block).toContain('"$SKILL_DIR/scripts/worktree-manager.sh"')
    }
  })
})
