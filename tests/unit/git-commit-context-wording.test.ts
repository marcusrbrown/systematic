import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

// Contract for how git-commit and git-commit-push-pr keep their shell-expansion
// blocks (a line that is an exclamation mark plus a backticked command). Some
// hosts run those blocks, so the blocks must stay exact and no prose may
// contain a stray expansion marker.

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

/** Lines that a shell-expanding host would run: `!` then a backticked command. */
function expansionBlocks(markdown: string): string[] {
  return markdown.split('\n').filter((line) => /^!`[^`]+`$/.test(line))
}

interface SkillCase {
  name: string
  blocks: string[]
}

const SKILLS: SkillCase[] = [
  {
    name: 'git-commit',
    blocks: [
      '!`git status`',
      '!`git diff HEAD`',
      '!`git branch --show-current`',
      '!`git log --oneline -10`',
      "!`git rev-parse --abbrev-ref origin/HEAD 2>/dev/null || echo '__DEFAULT_BRANCH_UNRESOLVED__'`",
    ],
  },
  {
    name: 'git-commit-push-pr',
    blocks: [
      '!`git status`',
      '!`git diff HEAD`',
      '!`git branch --show-current`',
      '!`git log --oneline -10`',
      "!`git rev-parse --abbrev-ref origin/HEAD 2>/dev/null || echo 'DEFAULT_BRANCH_UNRESOLVED'`",
      "!`gh pr view --json url,title,state 2>/dev/null || echo 'NO_OPEN_PR'`",
    ],
  },
]

describe.each(SKILLS)('$name context wording', ({ name, blocks }) => {
  const skill = fs.readFileSync(
    path.join(REPO_ROOT, `skills/${name}/SKILL.md`),
    'utf8',
  )
  test('keeps every expansion block, byte for byte and in order', () => {
    expect(expansionBlocks(skill)).toEqual(blocks)
  })

  test('mentions no expansion marker in prose, where a host would run it', () => {
    // A shell-expanding host runs every exclamation-mark-plus-backtick match,
    // not only the whole-line ones. The blocks must be the only matches.
    const matches = [...skill.matchAll(/!`[^`]+`/g)].map((match) => match[0])
    expect(matches).toEqual(blocks)
  })
})
