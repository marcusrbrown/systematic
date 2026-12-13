import type { DigestModel } from '../../src/lib/connect-helper-core.js'

export const LOCK_LEARNING = [
  '---',
  'title: Reclaim stale locks only on verified identity',
  'applies_when:',
  '  - A lock file can outlive the process that took it',
  '---',
  '',
  '# Reclaim stale locks only on verified identity',
  '',
  '## Guidance',
  '',
  'Never reclaim a lock without verifying the holder identity first.',
  '',
  '## Prevention',
  '',
  'Record the holder start time next to the pid.',
  '',
].join('\n')

export const OTHER_LEARNING = [
  '---',
  'title: Reclaim stale locks at once',
  'applies_when: A lock file can outlive the process that took it',
  '---',
  '',
  '## Guidance',
  '',
  'Always reclaim a stale lock immediately after the timeout.',
  '',
].join('\n')

// ── Digest ─────────────────────────────────────────────────────────────────

export function digestModel(over: Partial<DigestModel> = {}): DigestModel {
  return {
    runId: '20261107T000000Z-abcd1234',
    outcome: 'complete',
    generatedAt: '2026-11-07T00:00:00.000Z',
    mode: 'interactive',
    hostSupport: { supported: true, host: 'opencode-v2', version: '9999.0.0' },
    degradeReasons: [],
    projects: [
      {
        name: 'alpha',
        root: '/work/alpha',
        files: 10,
        citationsUnsupported: false,
        truncated: false,
      },
    ],
    unmatched: [],
    unread: [],
    dropped: {},
    droppedCandidates: [],
    discardedIncomplete: 0,
    candidates: [],
    recorded: [],
    suppressed: 0,
    staleCitations: [],
    undecidedProvenance: [],
    ...over,
  }
}

export const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
