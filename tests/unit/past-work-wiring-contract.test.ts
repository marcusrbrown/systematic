import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  EXTERNAL_TRUNCATION_MARKER,
  renderExternalFixedReply,
  renderExternalResult,
  TRUNCATION_MARKER,
} from '../../src/lib/search-render.js'

// These tests pin the tokens the researcher prompt shares with the search
// renderer: the prompt names what the renderer prints, so a renderer change
// that the prompt does not follow fails here.

const ROOT = path.resolve(import.meta.dirname, '../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

const RESEARCHER = read('agents/research/learnings-researcher.md')

/**
 * The text under a heading, up to the next heading of any level. A `#` line
 * inside a code fence is a comment, not a heading.
 */
function section(text: string, heading: string): string {
  const start = text.indexOf(heading)
  if (start === -1) throw new Error(`heading not found: ${heading}`)
  const rest = text.slice(start + heading.length)
  let inFence = false
  let offset = 0
  for (const line of rest.split('\n')) {
    if (line.startsWith('```')) inFence = !inFence
    else if (!inFence && /^#{1,4} /.test(line)) return rest.slice(0, offset)
    offset += line.length + 1
  }
  return rest
}

describe('learnings-researcher Step 1b under past-work', () => {
  const step1b = section(RESEARCHER, '### Step 1b')

  test('the truncation row recognizes the 12 KB external marker too', () => {
    const row = step1b
      .split('\n')
      .find((line) => line.startsWith('|') && line.includes(TRUNCATION_MARKER))
    expect(row).toContain(EXTERNAL_TRUNCATION_MARKER)
  })
})

describe('external state reaches Search Context whatever the hit count', () => {
  const step1b = section(RESEARCHER, '### Step 1b')
  const rows = step1b.split('\n').filter((line) => line.startsWith('|'))
  const row = rows.find((line) => line.startsWith('| Any external reply'))

  /** A result with one section per state, rendered by the real renderer. */
  const rendered = renderExternalResult({
    query: 'q',
    queryTerms: ['q'],
    homeDir: '/home/me',
    project: { kind: 'not-allowed', proposals: 1, mainRoot: '/home/me/app' },
    notes: [],
    warnings: ['w'],
    sections: (
      ['loaded', 'missing', 'empty', 'unreadable', 'dropped'] as const
    ).map((state) => ({
      name: state,
      origin: 'user' as const,
      roots: [`/home/me/${state}`],
      state,
      recordCount: 0,
      hits:
        state === 'loaded'
          ? Array.from({ length: 80 }, (_, i) => i + 1).map((rank) => ({
              rank,
              record: {
                source: state,
                origin: 'user' as const,
                path: `${state}/${rank}.md`,
                title: `T${rank}`,
                body: 'q '.repeat(1000),
              },
            }))
          : [],
    })),
  })
  const renderedLines = rendered.split('\n')

  test('it names the note, project and warning lines the renderer prints', () => {
    expect(renderedLines.some((l) => l.startsWith('Project sources:'))).toBe(
      true,
    )
    expect(renderedLines).toContain('Warnings:')
    for (const token of ['`Notes:`', '`Project sources:`', '`Warnings:`']) {
      expect(row).toContain(token)
    }
  })

  test('it names every source-state line exactly as the renderer prints it', () => {
    const stateLines = renderedLines
      .filter((l) => /^ {3}(missing|empty|unreadable|dropped):/.test(l))
      .map((l) => l.trim())
    expect(stateLines).toHaveLength(4)
    for (const line of stateLines) expect(row).toContain(line)
  })

  test('a project config that could not be read is reported', () => {
    const unreadable = renderExternalFixedReply(
      { kind: 'no-active-source' },
      {
        query: 'q',
        notes: [],
        warnings: [],
        project: { kind: 'config-unreadable' },
      },
    )
    const line = unreadable.split('\n').find((l) => l.startsWith('Project'))
    expect(line).toContain('the project config could not be read')
    expect(row).toContain('the project config could not be read')
  })

  test('hits and a not-allowed project line: route the hits and report the project sources not read', () => {
    expect(
      renderedLines.some(
        (l) =>
          l.startsWith('Project sources:') &&
          l.includes('not in search.allow_project_sources'),
      ),
    ).toBe(true)
    expect(row).toContain('not in search.allow_project_sources')
  })

  test('a per-source +N more hits line is a cut, reported like the 12 KB marker', () => {
    expect(
      renderedLines.some((l) => /^\+\d+ more hits not shown$/.test(l)),
    ).toBe(true)
    expect(row).toContain('+N more hits not shown')
  })
})
