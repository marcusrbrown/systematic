import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { RenderRequest } from '../../src/lib/connect-ci.js'
import {
  INVOCATION_FILE,
  type LedgerEntry,
  revisionOf,
} from '../../src/lib/connect-state.js'
import { makeDir } from '../unit/git-worktree-fixtures'

// ── Fixtures ────────────────────────────────────────────────────────────────

export const DAY_ONE = '2026-11-12'

export const CONNECT_RUN = '20261112T010000Z-abcd1234'

export const PROJECT_ROOT = '/runner/work/connect/checkouts/acme__target'

export const PROJECT_KEY = '0123456789ab'

export function sha(text: string): string {
  return createHash('sha256').update(text).digest('hex')
}

/** The id of the nth fixture candidate. A real id is a sha256 as well. */
export function idOf(index: number): string {
  return sha(`candidate-${index}`)
}

export function makeRoot(): string {
  const root = path.join(makeDir('connect-ci-'), 'state')
  fs.mkdirSync(path.join(root, 'runs'), { recursive: true })
  return root
}

export function entryOf(
  index: number,
  over: Partial<LedgerEntry> = {},
): LedgerEntry {
  return {
    id: idOf(index),
    kind: 'transferable-lesson',
    target: PROJECT_ROOT,
    ruleId: 'rule-0123456789abcdef',
    sources: [
      {
        role: 'source',
        path: `docs/solutions/lesson-${index}.md`,
        fingerprint: sha(`fingerprint-${index}`),
      },
    ],
    targetEvidence: [],
    status: 'candidate',
    history: [],
    // Candidate 1 is the oldest; the number is the minute of the record.
    recordedAt: new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString(),
    ...over,
  }
}

export function writeLedger(
  root: string,
  entries: readonly LedgerEntry[],
): void {
  fs.writeFileSync(
    path.join(root, 'ledger.json'),
    `${JSON.stringify({ version: 2, entries }, null, 2)}\n`,
  )
}

export type Json = Record<string, unknown>

export function blockCandidate(index: number, over: Json = {}): Json {
  return {
    id: idOf(index),
    // What the run's digest was written against: the entry's own revision.
    revision: revisionOf(entryOf(index)),
    status: 'candidate',
    standing: 'new',
    possibleMatches: [],
    kind: 'transferable-lesson',
    ruleId: 'rule-0123456789abcdef',
    target: PROJECT_ROOT,
    targetName: 'target',
    title: `Lesson ${index}`,
    summary: `Summary of lesson ${index}.`,
    nextStep: 'compound-learning',
    overlapCheck: { queries: ['q'], result: 'none-found' },
    sources: [
      {
        project: PROJECT_KEY,
        projectName: 'source',
        path: `docs/solutions/lesson-${index}.md`,
        fingerprint: sha(`fingerprint-${index}`),
        excerpt: `Excerpt of lesson ${index} from the source learning.`,
        cite: 'x',
      },
    ],
    targetEvidence: [],
    counterevidence: [],
    ...over,
  }
}

export function writeRunRecord(
  root: string,
  candidates: readonly Json[],
  over: Json = {},
  runId: string = CONNECT_RUN,
): void {
  const dir = path.join(root, 'runs', runId)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'run.json'),
    JSON.stringify({
      schemaVersion: 1,
      runId,
      createdAt: '2026-11-12T01:00:00.000Z',
      outcome: 'complete',
      degradeReasons: [],
      mode: 'headless',
      selection: { kind: 'all' },
      projects: [
        {
          name: 'target',
          root: PROJECT_ROOT,
          key: PROJECT_KEY,
          repo: 'acme/target',
          commit: 'a'.repeat(40),
        },
      ],
      sweep: { total: 40, covered: 12, coveredThisRun: 8, runsLeft: 4 },
      candidateBlock: { schemaVersion: 1, candidates },
      ...over,
    }),
  )
}

export function writeInvocation(
  root: string,
  marker: string,
  over: Json = {},
  runId: string | null = CONNECT_RUN,
): void {
  fs.writeFileSync(
    path.join(root, INVOCATION_FILE),
    JSON.stringify({
      version: 1,
      marker,
      phase: 'terminal',
      outcome: 'complete',
      finalLine: 'Connect complete',
      ...(runId === null ? {} : { runId }),
      projects: [{ key: PROJECT_KEY, name: 'target', repo: 'acme/target' }],
      ...over,
    }),
  )
}

export function request(over: Partial<RenderRequest> = {}): RenderRequest {
  return {
    date: DAY_ONE,
    runId: '900',
    attempt: '1',
    cacheRestored: true,
    ...over,
  }
}

/** A state root with `count` open candidates, all proposed by one run. */
export function seeded(count: number, over: Json = {}): string {
  const root = makeRoot()
  const numbers = Array.from({ length: count }, (_, i) => i + 1)
  writeLedger(
    root,
    numbers.map((n) => entryOf(n)),
  )
  writeRunRecord(
    root,
    numbers.map((n) => blockCandidate(n)),
    over,
  )
  writeInvocation(root, '900-1')
  return root
}

/** The heading of the one section that collapses the rows with no bundle for their live revision. */
export const NO_DETAILS = '## No verified details'
