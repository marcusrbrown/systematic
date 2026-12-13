/**
 * Contract tests for promoting a `ce:connect` candidate into a learning: the
 * candidate input of `ce:compound` against the helper that writes it, and the
 * exact path scope of `ce:compound-refresh` against the handoff line the helper
 * prints.
 */
import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import {
  formatProvenanceCitation,
  handoffLine,
  scanProvenance,
  type ValidCandidate,
} from '../../src/lib/connect-helper-core.js'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import { SKILL_FRONTMATTER_FIELDS } from '../../src/lib/skills.js'

const ROOT = path.resolve(import.meta.dirname, '../..')
const COMPOUND_DIR = path.join(ROOT, 'skills/ce-compound')
const REFRESH_DIR = path.join(ROOT, 'skills/ce-compound-refresh')

const compoundText = fs.readFileSync(
  path.join(COMPOUND_DIR, 'SKILL.md'),
  'utf8',
)
const candidateInputText = fs.readFileSync(
  path.join(COMPOUND_DIR, 'references/candidate-input.md'),
  'utf8',
)
const refreshText = fs.readFileSync(path.join(REFRESH_DIR, 'SKILL.md'), 'utf8')
const helperSource = fs.readFileSync(
  path.join(ROOT, 'src/ce-connect-helper.ts'),
  'utf8',
)
const coreSource = fs.readFileSync(
  path.join(ROOT, 'src/lib/connect-helper-core.ts'),
  'utf8',
)

const compound = parseFrontmatter<Record<string, unknown>>(compoundText)

/** The text between a heading line and the next heading of the same or a higher level. */
function section(text: string, heading: string): string {
  const level = heading.match(/^#+/)?.[0].length ?? 2
  const start = text.indexOf(`\n${heading}\n`)
  if (start === -1) return ''
  const rest = text.slice(start + heading.length + 2)
  const next = new RegExp(`\\n#{1,${level}} `).exec(rest)
  return next === null ? rest : rest.slice(0, next.index)
}

const candidateSection = section(compoundText, '## Candidate Input')
const pathScopeSection = section(refreshText, '## Exact path scope')

describe('ce:compound candidate input: frontmatter', () => {
  test('uses only fields the skill loader reads', () => {
    for (const key of Object.keys(compound.data)) {
      expect(SKILL_FRONTMATTER_FIELDS as readonly string[]).toContain(key)
    }
  })
})

describe('ce:compound candidate input: the contract it reads', () => {
  const BLOCK_FIELDS = [
    'id',
    'status',
    'standing',
    'possibleMatches',
    'kind',
    'ruleId',
    'target',
    'targetName',
    'title',
    'summary',
    'nextStep',
    'overlapCheck',
    'sources',
    'targetEvidence',
    'counterevidence',
  ]
  const SOURCE_FIELDS = [
    'project',
    'projectName',
    'path',
    'fingerprint',
    'excerpt',
    'cite',
  ]
  const EVIDENCE_FIELDS = [
    'path',
    'start',
    'end',
    'symbol',
    'fingerprint',
    'excerpt',
  ]

  const producer = helperSource.slice(
    helperSource.indexOf('function buildCandidateBlock'),
    helperSource.indexOf('function digestModel'),
  )

  test('every field the helper writes into the candidate block is named in the reference', () => {
    expect(producer).toContain('schemaVersion: 1')
    for (const field of BLOCK_FIELDS) {
      expect(producer).toMatch(new RegExp(`\\b${field}\\b`))
      expect(candidateInputText).toContain(`\`${field}\``)
    }
  })

  test('every source and target-evidence field the helper validates is named', () => {
    const validSource = coreSource.slice(
      coreSource.indexOf('export interface ValidSource'),
      coreSource.indexOf('export interface ValidTargetEvidence'),
    )
    for (const field of SOURCE_FIELDS) {
      expect(validSource).toContain(`readonly ${field}:`)
      expect(candidateInputText).toContain(`\`${field}\``)
    }
    for (const field of EVIDENCE_FIELDS) {
      expect(candidateInputText).toContain(`\`${field}\``)
    }
  })

  test('accepts schema version 1 only and names where the block lives', () => {
    expect(candidateInputText).toMatch(/`candidateBlock`/)
    expect(candidateInputText).toMatch(/`schemaVersion` must be 1\b/)
    expect(candidateSection).toMatch(/`schemaVersion` is 1\b/)
  })

  test('takes only a transferable lesson and sends a contradiction to refresh', () => {
    expect(candidateInputText).toContain('`transferable-lesson`')
    expect(candidateInputText).toContain('`contradiction`')
  })

  test('the citation example is one the helper scan reads back', () => {
    const cite = formatProvenanceCitation(
      'source-svc',
      'docs/solutions/best-practices/example.md',
      'a'.repeat(64),
    )
    expect(cite).toBe(
      `source-svc:docs/solutions/best-practices/example.md@${'a'.repeat(64)}`,
    )
    expect(candidateInputText).toContain('`<project>:<path>@<fingerprint>`')
    const example = candidateInputText.match(
      /[A-Za-z0-9][\w.-]*:docs\/[\w./-]+@[0-9a-f]{64}/,
    )
    expect(example).not.toBeNull()
    expect(scanProvenance(example?.[0] ?? '').cites).toHaveLength(1)
  })
})

describe('the run record gains the portable identity without a new schema version', () => {
  const recordProducer = helperSource.slice(
    helperSource.indexOf('function runRecord'),
    helperSource.indexOf('function abortRun'),
  )
  const projectEntry = recordProducer.slice(
    recordProducer.indexOf('projects: snapshot.projects.map'),
    recordProducer.indexOf('unmatched: snapshot.unmatched'),
  )

  test('the run record stays at schema version 1', () => {
    expect(recordProducer).toMatch(/schemaVersion: 1,\s+runId: snapshot\.runId/)
  })

  test('each project entry carries repo and commit only when they are known', () => {
    expect(projectEntry).toMatch(/project\.repo === undefined/)
    expect(projectEntry).toMatch(/project\.commit === undefined/)
  })
})

describe('an import run record is read through the same candidate input', () => {
  const importProducer = helperSource.slice(
    helperSource.indexOf('function importRunRecord'),
    helperSource.indexOf('function importModel'),
  )

  test('stays at schema version 1 and builds its candidate block with the local run builder', () => {
    expect(importProducer).toMatch(/schemaVersion: 1,\s+runId: model\.runId/)
    expect(importProducer).toMatch(
      /candidateBlock: buildCandidateBlock\(placement\.fresh\)/,
    )
  })

  test('writes only what the import checked: local roots, never a recorded one', () => {
    const importSource = fs.readFileSync(
      path.join(ROOT, 'src/lib/connect-import.ts'),
      'utf8',
    )
    // The candidate that reaches the block comes out of `checkCandidate` on
    // the candidate rewritten with local roots.
    expect(importSource).toMatch(/checkCandidate\(\s*localRaw\(/)
    expect(importSource).not.toMatch(/toCandidateRecord\(raw\)/)
  })
})

describe('ce:compound-refresh exact path scope', () => {
  test('names the ledger statuses and the decide command the helper reads', () => {
    expect(pathScopeSection).toMatch(/rejected/)
    expect(pathScopeSection).toMatch(/promoted/)
    expect(pathScopeSection).toMatch(/`decide`/)
  })
})

// ── The refresh handoff of a code-mismatch candidate ──────────────────────────────────────

/**
 * Whether `ce:compound-refresh` takes one `path:` value, by the reasons its
 * "Exact path scope" section names for the text of a path. The skill is the
 * consumer: a command the helper prints must pass every check it makes.
 */
function refreshAccepts(value: string): boolean {
  const segments = value.split('/')
  return (
    /^[A-Za-z0-9._/-]+$/.test(value) &&
    !value.startsWith('/') &&
    !segments.some((part) => part === '' || part === '.' || part === '..') &&
    value.startsWith('docs/solutions/') &&
    value.endsWith('.md') &&
    segments.at(-1) !== 'README.md' &&
    !value.startsWith('docs/solutions/_archived/') &&
    !value.startsWith('docs/solutions/patterns/')
  )
}

function mismatchCandidateAt(learningPath: string): {
  readonly id: string
  readonly standing: 'new'
  readonly possibleMatches: readonly string[]
  readonly candidate: ValidCandidate
} {
  const learning = {
    project: '/work/target',
    projectName: 'target',
    path: learningPath,
    fingerprint: 'a'.repeat(64),
    excerpt: 'Always reclaim a stale lock immediately after the timeout',
    cite: `target:${learningPath}@${'a'.repeat(64)}`,
  }
  return {
    id: 'b'.repeat(64),
    standing: 'new',
    possibleMatches: [],
    candidate: {
      kind: 'code-mismatch',
      reason: 'stale',
      ruleId: 'rule-0123456789abcdef',
      target: '/work/target',
      targetName: 'target',
      title: 'A claim the code no longer supports',
      summary: 'The learning says one thing; the code does another.',
      nextStep: 'refresh-learning',
      overlapCheck: { queries: ['q'], result: 'none-found' },
      sources: [learning],
      targetEvidence: [],
      counterevidence: [
        {
          ...learning,
          project: '/work/infra',
          projectName: 'infra',
          path: 'Caddyfile',
          start: 1,
          end: 3,
        },
      ],
    },
  }
}

describe('a code-mismatch handoff is an exact path scope the refresh skill takes', () => {
  const RUN_RECORD = '/state/runs/run.json'

  test('prints one path token for the learning, with no autofix and no keyword scope', () => {
    const line = handoffLine(
      mismatchCandidateAt('docs/solutions/logic-errors/lock-now.md'),
      RUN_RECORD,
      true,
    )
    const [command = ''] = line.split('\n')
    const words = command.split(': ')[1]?.split(' ') ?? []
    expect(words[0]).toBe('/ce:compound-refresh')
    const args = words.slice(1)
    expect(args).toEqual(['path:docs/solutions/logic-errors/lock-now.md'])
    for (const arg of args) {
      expect(arg.startsWith('path:')).toBe(true)
      expect(refreshAccepts(arg.slice('path:'.length))).toBe(true)
    }
    expect(line).not.toContain('mode:autofix')
  })

  test.each([
    ['a path outside docs/solutions', 'docs/plans/lock-now.md'],
    ['a README', 'docs/solutions/README.md'],
    ['a nested README', 'docs/solutions/logic-errors/README.md'],
    ['an archived learning', 'docs/solutions/_archived/old.md'],
    ['a legacy patterns learning', 'docs/solutions/patterns/old.md'],
    ['a path with a space', 'docs/solutions/two words.md'],
    ['a path that is not markdown', 'docs/solutions/lock-now.txt'],
  ])(
    'gives review by hand, never a command the skill would refuse, for %s',
    (_name, learningPath) => {
      expect(refreshAccepts(learningPath)).toBe(false)
      const line = handoffLine(
        mismatchCandidateAt(learningPath),
        RUN_RECORD,
        true,
      )
      expect(line).toContain('Review by hand')
      expect(line).not.toContain('/ce:compound-refresh')
    },
  )
})
