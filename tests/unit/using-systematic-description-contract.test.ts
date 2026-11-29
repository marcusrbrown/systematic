/**
 * The `using-systematic` description is shown in every agent's skill index,
 * including a dispatched subagent's, which gets no bootstrap. It must scope
 * itself to primary sessions so a subagent does not load it as its first act.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'

const SKILL = fs.readFileSync(
  path.resolve(import.meta.dirname, '../../skills/using-systematic/SKILL.md'),
  'utf8',
)
const description = String(
  (parseFrontmatter(SKILL).data as { description?: unknown }).description,
)

describe('using-systematic description', () => {
  test('scopes the skill to the start of a primary session', () => {
    expect(description).toMatch(/^Use when starting a primary session\b/)
  })

  test('tells a dispatched subagent to skip it', () => {
    expect(description).toMatch(/A dispatched subagent skips it\./)
  })

  test('no longer asks every conversation to load it', () => {
    expect(description).not.toMatch(/any conversation/)
  })
})
