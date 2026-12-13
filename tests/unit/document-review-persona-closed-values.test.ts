/**
 * Contract test: the `document-review` roster. The personas the skill
 * dispatches are read from its "Build Agent List"; each must exist on disk and
 * every `agents/document-review` persona must be on the list.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const SKILL = fs.readFileSync(
  path.join(REPO_ROOT, 'skills/document-review/SKILL.md'),
  'utf8',
)

/** The personas the skill dispatches: its "Build Agent List". */
function dispatchedPersonaFiles(): string[] {
  const start = SKILL.indexOf('### Build Agent List')
  const end = SKILL.indexOf('### Dispatch')
  if (start === -1 || end === -1 || end < start) {
    throw new Error('Build Agent List not found')
  }
  const agents = [
    ...SKILL.slice(start, end).matchAll(
      /`systematic:document-review:([a-z-]+)`/g,
    ),
  ].map((m) => m[1] ?? '')
  return [...new Set(agents)].map((name) => `agents/document-review/${name}.md`)
}

const personaFiles = dispatchedPersonaFiles()

describe('persona roster', () => {
  test('is read from the skill and every file exists', () => {
    expect(personaFiles.length).toBeGreaterThan(0)
    for (const file of personaFiles) {
      expect(fs.existsSync(path.join(REPO_ROOT, file)), file).toBe(true)
    }
  })

  test('covers every agents/document-review persona', () => {
    const onDisk = fs
      .readdirSync(path.join(REPO_ROOT, 'agents/document-review'))
      .filter((name) => name.endsWith('.md'))
      .map((name) => `agents/document-review/${name}`)

    expect([...personaFiles].sort()).toEqual(onDisk.sort())
  })
})
