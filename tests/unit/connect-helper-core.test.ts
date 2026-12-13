import { afterEach, describe, expect, it } from 'bun:test'

import {
  type Batch,
  checkCoverage,
  type DigestModel,
  extractRule,
  formatProvenanceCitation,
  inline,
  parseBatch,
  projectKey,
  projectName,
  renderDigest,
  renderSummary,
  resolveSelection,
  resolveStateRoot,
  ruleIdFor,
  type Selection,
  type SelectionRequest,
  type SelectionResult,
  scanProvenance,
  selectionIdFor,
} from '../../src/lib/connect-helper-core.js'
import {
  digestModel,
  HEAD,
  LOCK_LEARNING,
  OTHER_LEARNING,
} from '../helpers/connect-helper-core-shared.js'
import { cleanupTempDirs } from './git-worktree-fixtures'

afterEach(cleanupTempDirs)

// ── State root, ids, names ─────────────────────────────────────────────────

describe('resolveStateRoot', () => {
  it('uses an absolute XDG_STATE_HOME', () => {
    expect(resolveStateRoot({ XDG_STATE_HOME: '/var/xdg' }, '/home/u')).toBe(
      '/var/xdg/systematic/connect',
    )
  })

  it('falls back to ~/.local/state when XDG_STATE_HOME is unset, empty or relative', () => {
    for (const value of [undefined, '', 'relative/state']) {
      expect(resolveStateRoot({ XDG_STATE_HOME: value }, '/home/u')).toBe(
        '/home/u/.local/state/systematic/connect',
      )
    }
  })
})

describe('identifiers', () => {
  it('derives a stable rule id from project and path only', () => {
    const a = ruleIdFor('/p/one', 'docs/solutions/a.md')
    expect(a).toMatch(/^rule-[0-9a-f]{16}$/)
    expect(ruleIdFor('/p/one', 'docs/solutions/a.md')).toBe(a)
    expect(ruleIdFor('/p/one', 'docs/solutions/b.md')).not.toBe(a)
    expect(ruleIdFor('/p/two', 'docs/solutions/a.md')).not.toBe(a)
  })

  it('names a project by a safe directory name', () => {
    expect(projectName('/work/my project')).toBe('my-project')
    expect(projectName('/work/plain.repo')).toBe('plain.repo')
    expect(projectKey('/work/a')).toMatch(/^[0-9a-f]{12}$/)
    expect(projectKey('/work/a')).not.toBe(projectKey('/work/b'))
  })
})

// ── Rule index ─────────────────────────────────────────────────────────────

describe('extractRule', () => {
  const base = {
    project: '/p',
    path: 'docs/solutions/a.md',
    sha256: 'f'.repeat(64),
  }

  it('extracts the title, applies_when, Guidance and Prevention with bounds', () => {
    const rule = extractRule(LOCK_LEARNING, base)
    expect(rule.id).toBe(ruleIdFor('/p', 'docs/solutions/a.md'))
    expect(rule.title).toBe('Reclaim stale locks only on verified identity')
    expect(rule.appliesWhen).toEqual([
      'A lock file can outlive the process that took it',
    ])
    expect(rule.guidance?.text).toBe(
      'Never reclaim a lock without verifying the holder identity first.',
    )
    expect(rule.guidance?.startLine).toBe(9)
    expect(rule.prevention?.text).toBe(
      'Record the holder start time next to the pid.',
    )
    expect(rule.guidance?.truncated).toBe(false)
    expect(rule.missing).toEqual([])
    expect(rule.parseError).toBe(false)
  })

  it('accepts a string applies_when and reports missing sections', () => {
    const rule = extractRule(OTHER_LEARNING, base)
    expect(rule.appliesWhen).toEqual([
      'A lock file can outlive the process that took it',
    ])
    expect(rule.missing).toEqual(['prevention'])
    expect(rule.prevention).toBeUndefined()
  })

  it('reports a document with no frontmatter and no sections', () => {
    const rule = extractRule('# Just a note\n\nSome words.\n', base)
    expect(rule.missing).toEqual(['applies_when', 'guidance', 'prevention'])
    expect(rule.parseError).toBe(false)
  })

  it('reports a frontmatter parse error explicitly', () => {
    const rule = extractRule(
      '---\ntitle: [unclosed\n---\n\n## Guidance\n\nKeep going.\n',
      base,
    )
    expect(rule.parseError).toBe(true)
    expect(rule.missing).toContain('applies_when')
    expect(rule.guidance?.text).toBe('Keep going.')
  })

  it('flags a section cut at the cap', () => {
    const long = 'x'.repeat(5000)
    const rule = extractRule(`## Guidance\n\n${long}\n`, base)
    expect(rule.guidance?.truncated).toBe(true)
    expect(rule.guidance?.text.length).toBeLessThan(5000)
  })

  it('ends a section at the next heading of the same or higher level and ignores fenced headings', () => {
    const text = [
      '## Guidance',
      '',
      'Do the thing.',
      '',
      '```md',
      '## Prevention',
      'not a heading',
      '```',
      '',
      '### Detail',
      'Still guidance.',
      '',
      '## Prevention strategies',
      '',
      'Prevent it.',
      '',
    ].join('\n')
    const rule = extractRule(text, base)
    expect(rule.guidance?.text).toContain('Still guidance.')
    expect(rule.guidance?.text).not.toContain('Prevent it.')
    expect(rule.prevention?.text).toBe('Prevent it.')
  })
})

describe('scanProvenance', () => {
  const fp = 'a'.repeat(64)

  it('finds project:path@fingerprint citations and rule ids', () => {
    const text = [
      `Learned from \`${formatProvenanceCitation('other-repo', 'docs/solutions/x.md', fp)}\`.`,
      'See rule-0123456789abcdef for the rule.',
      'Not one: other:docs/x.md@short and rule-xyz.',
    ].join('\n')
    const found = scanProvenance(text)
    expect(found.cites).toEqual([
      { project: 'other-repo', path: 'docs/solutions/x.md', fingerprint: fp },
    ])
    expect(found.ruleIds).toEqual(['rule-0123456789abcdef'])
  })

  it('deduplicates repeated citations', () => {
    const cite = formatProvenanceCitation('r', 'docs/a.md', fp)
    expect(scanProvenance(`${cite} and ${cite}`).cites).toHaveLength(1)
  })
})

// ── Batch parsing ──────────────────────────────────────────────────────────

describe('parseBatch', () => {
  const batch = {
    version: 1,
    runId: 'run-1',
    family: 'locking',
    ruleIds: ['rule-0123456789abcdef'],
    projects: ['/p'],
    files: ['docs/a.md'],
    searches: ['lock'],
    complete: true,
    candidates: [],
  }

  it('accepts a well-formed batch', () => {
    const parsed = parseBatch(JSON.stringify(batch), 'run-1')
    expect(parsed.ok).toBe(true)
  })

  it('rejects invalid JSON, a missing field, a wrong run id and a non-object', () => {
    expect(parseBatch('{ nope', 'run-1')).toEqual({
      ok: false,
      reason: 'malformed-batch',
    })
    const { family: _family, ...noFamily } = batch
    expect(parseBatch(JSON.stringify(noFamily), 'run-1')).toEqual({
      ok: false,
      reason: 'malformed-batch',
    })
    expect(parseBatch(JSON.stringify(batch), 'run-2')).toEqual({
      ok: false,
      reason: 'malformed-batch',
    })
    expect(parseBatch('[]', 'run-1')).toEqual({
      ok: false,
      reason: 'malformed-batch',
    })
  })

  it('names a schema-version mismatch', () => {
    expect(
      parseBatch(JSON.stringify({ ...batch, version: 2 }), 'run-1'),
    ).toEqual({ ok: false, reason: 'batch-version' })
  })

  it('takes at most 50 files, the cap the prompt and the contract state', () => {
    const files = (count: number): string[] =>
      Array.from({ length: count }, (_, i) => `docs/solutions/${i}.md`)
    expect(
      parseBatch(JSON.stringify({ ...batch, files: files(50) }), 'run-1').ok,
    ).toBe(true)
    expect(
      parseBatch(JSON.stringify({ ...batch, files: files(51) }), 'run-1').ok,
    ).toBe(false)
  })

  it('takes a file entry that holds a project root and a path, and no longer one', () => {
    const entry = (length: number): string => `/${'r'.repeat(length - 1)}`
    // A project root of up to 4,096 characters, a slash and a 300-character path.
    const longest = `${entry(4096)}/${'p'.repeat(300)}`
    expect(longest).toHaveLength(4397)
    expect(
      parseBatch(JSON.stringify({ ...batch, files: [longest] }), 'run-1').ok,
    ).toBe(true)
    expect(
      parseBatch(JSON.stringify({ ...batch, files: [`${longest}x`] }), 'run-1')
        .ok,
    ).toBe(false)
    // A search stays at 300.
    expect(
      parseBatch(
        JSON.stringify({ ...batch, searches: ['s'.repeat(301)] }),
        'run-1',
      ).ok,
    ).toBe(false)
  })

  it('rejects a wrongly typed complete flag or candidates list', () => {
    for (const bad of [
      { ...batch, complete: 'yes' },
      { ...batch, candidates: {} },
      { ...batch, ruleIds: [1] },
    ]) {
      expect(parseBatch(JSON.stringify(bad), 'run-1').ok).toBe(false)
    }
  })
})

// ── Coverage ───────────────────────────────────────────────────────────────

describe('checkCoverage', () => {
  function batchOf(over: Partial<Batch>): Batch {
    return {
      version: 1,
      runId: 'r',
      family: 'f',
      ruleIds: [],
      projects: [],
      files: [],
      searches: [],
      complete: true,
      candidates: [],
      ...over,
    }
  }

  it('is complete when every rule is in a complete batch and every project is touched', () => {
    const coverage = checkCoverage({
      ruleIds: ['a', 'b'],
      projects: ['/p', '/q'],
      batches: [
        batchOf({ ruleIds: ['a'], projects: ['/p'] }),
        batchOf({ ruleIds: ['b'], projects: ['/q'] }),
      ],
    })
    expect(coverage).toEqual({
      uncoveredRuleIds: [],
      learningUnreadRuleIds: [],
      untouchedProjects: [],
      incompleteFamilies: [],
    })
  })

  it('lists uncovered rules, untouched projects and incomplete families', () => {
    const coverage = checkCoverage({
      ruleIds: ['a', 'b'],
      projects: ['/p', '/q'],
      batches: [
        batchOf({ family: 'one', ruleIds: ['a'], projects: ['/p'] }),
        batchOf({
          family: 'two',
          ruleIds: ['b'],
          projects: ['/p'],
          complete: false,
        }),
      ],
    })
    expect(coverage.uncoveredRuleIds).toEqual(['b'])
    expect(coverage.untouchedProjects).toEqual(['/q'])
    expect(coverage.incompleteFamilies).toEqual(['two'])
  })

  it('treats a run with no batches as uncovered when rules exist', () => {
    const coverage = checkCoverage({
      ruleIds: ['a'],
      projects: ['/p'],
      batches: [],
    })
    expect(coverage.uncoveredRuleIds).toEqual(['a'])
    expect(coverage.untouchedProjects).toEqual(['/p'])
  })

  it('has nothing to cover when no rules are indexed', () => {
    expect(
      checkCoverage({ ruleIds: [], projects: ['/p'], batches: [] }),
    ).toEqual({
      uncoveredRuleIds: [],
      learningUnreadRuleIds: [],
      untouchedProjects: [],
      incompleteFamilies: [],
    })
  })

  it('does not count a rule id the index never issued', () => {
    const coverage = checkCoverage({
      ruleIds: ['a'],
      projects: ['/p'],
      batches: [batchOf({ ruleIds: ['zzz'], projects: ['/p'] })],
    })
    expect(coverage.uncoveredRuleIds).toEqual(['a'])
  })

  describe('a rule whose learning the family did not list among the files it read', () => {
    const learningPaths = new Map([
      ['a', 'docs/solutions/a.md'],
      ['b', 'docs/solutions/b.md'],
    ])

    it('is not covered, though a complete batch names it', () => {
      const coverage = checkCoverage({
        ruleIds: ['a', 'b'],
        projects: ['/p'],
        learningPaths,
        batches: [
          batchOf({
            ruleIds: ['a', 'b'],
            projects: ['/p'],
            files: ['docs/solutions/a.md', 'src/other.ts'],
          }),
        ],
      })
      expect(coverage.uncoveredRuleIds).toEqual(['b'])
      expect(coverage.learningUnreadRuleIds).toEqual(['b'])
    })

    it('is covered when the batch lists the learning', () => {
      const coverage = checkCoverage({
        ruleIds: ['a', 'b'],
        projects: ['/p'],
        learningPaths,
        batches: [
          batchOf({
            ruleIds: ['a', 'b'],
            projects: ['/p'],
            files: ['docs/solutions/a.md', 'docs/solutions/b.md'],
          }),
        ],
      })
      expect(coverage.uncoveredRuleIds).toEqual([])
      expect(coverage.learningUnreadRuleIds).toEqual([])
    })

    it('counts the read in the batch that names the rule, not one from another family', () => {
      const coverage = checkCoverage({
        ruleIds: ['a', 'b'],
        projects: ['/p'],
        learningPaths,
        batches: [
          batchOf({
            family: 'one',
            ruleIds: ['a'],
            projects: ['/p'],
            files: ['docs/solutions/a.md', 'docs/solutions/b.md'],
          }),
          batchOf({
            family: 'two',
            ruleIds: ['b'],
            projects: ['/p'],
            files: ['docs/solutions/a.md'],
          }),
        ],
      })
      expect(coverage.uncoveredRuleIds).toEqual(['b'])
      expect(coverage.learningUnreadRuleIds).toEqual(['b'])
    })

    it('is not reported as unread when no complete batch names it: it is only uncovered', () => {
      const coverage = checkCoverage({
        ruleIds: ['a', 'b'],
        projects: ['/p'],
        learningPaths,
        batches: [
          batchOf({
            ruleIds: ['a'],
            projects: ['/p'],
            files: ['docs/solutions/a.md'],
          }),
          batchOf({
            family: 'cut',
            ruleIds: ['b'],
            projects: ['/p'],
            files: [],
            complete: false,
          }),
        ],
      })
      expect(coverage.uncoveredRuleIds).toEqual(['b'])
      expect(coverage.learningUnreadRuleIds).toEqual([])
    })

    it('owes no read for a rule whose learning path the index did not record', () => {
      const coverage = checkCoverage({
        ruleIds: ['a', 'c'],
        projects: ['/p'],
        learningPaths,
        batches: [
          batchOf({
            ruleIds: ['a', 'c'],
            projects: ['/p'],
            files: ['docs/solutions/a.md'],
          }),
        ],
      })
      expect(coverage.uncoveredRuleIds).toEqual([])
    })

    it('is a complete batch still: it adds no incomplete family', () => {
      const coverage = checkCoverage({
        ruleIds: ['b'],
        projects: ['/p'],
        learningPaths,
        batches: [batchOf({ ruleIds: ['b'], projects: ['/p'], files: [] })],
      })
      expect(coverage.incompleteFamilies).toEqual([])
    })

    describe('when two projects hold a learning at the same path', () => {
      // Rule `a` is in /p and rule `b` in /q; both learnings are docs/solutions/setup.md.
      const shared = new Map([
        ['a', 'docs/solutions/setup.md'],
        ['b', 'docs/solutions/setup.md'],
      ])
      const learningProjects = new Map([
        ['a', '/p'],
        ['b', '/q'],
      ])
      const cover = (files: string[], ruleIds = ['a', 'b']) =>
        checkCoverage({
          ruleIds: ['a', 'b'],
          projects: ['/p', '/q'],
          learningPaths: shared,
          learningProjects,
          batches: [batchOf({ ruleIds, projects: ['/p', '/q'], files })],
        })

      it('leaves the other rule uncovered when the batch lists the read of only one', () => {
        const coverage = cover(['/p/docs/solutions/setup.md'])
        expect(coverage.uncoveredRuleIds).toEqual(['b'])
        expect(coverage.learningUnreadRuleIds).toEqual(['b'])
      })

      it("covers both when the batch lists each project's own read", () => {
        const coverage = cover([
          '/p/docs/solutions/setup.md',
          '/q/docs/solutions/setup.md',
        ])
        expect(coverage.uncoveredRuleIds).toEqual([])
      })

      it('does not credit either rule for a bare path both could mean', () => {
        const coverage = cover(['docs/solutions/setup.md'])
        expect(coverage.uncoveredRuleIds).toEqual(['a', 'b'])
      })

      it("does not credit a bare path to a rule the batch names alone, when another project's learning has that path", () => {
        // The batch names only a's rule; the bare path may be b's learning, read as evidence.
        const coverage = cover(['docs/solutions/setup.md'], ['a'])
        expect(coverage.uncoveredRuleIds).toEqual(['a', 'b'])
        expect(coverage.learningUnreadRuleIds).toEqual(['a'])
      })

      it('credits the qualified read of the rule the batch names alone', () => {
        const coverage = cover(['/p/docs/solutions/setup.md'], ['a'])
        expect(coverage.uncoveredRuleIds).toEqual(['b'])
        expect(coverage.learningUnreadRuleIds).toEqual([])
      })

      it('still credits a bare path that is unique across the run', () => {
        const unique = checkCoverage({
          ruleIds: ['a', 'c'],
          projects: ['/p', '/q'],
          learningPaths: new Map([
            ['a', 'docs/solutions/setup.md'],
            ['c', 'docs/solutions/other.md'],
          ]),
          learningProjects: new Map([
            ['a', '/p'],
            ['c', '/q'],
          ]),
          batches: [
            batchOf({
              ruleIds: ['a', 'c'],
              projects: ['/p', '/q'],
              files: ['docs/solutions/setup.md', 'docs/solutions/other.md'],
            }),
          ],
        })
        expect(unique.uncoveredRuleIds).toEqual([])
      })

      it("does not take a path under another project root for this project's read", () => {
        const coverage = cover(['/q/docs/solutions/setup.md'])
        expect(coverage.uncoveredRuleIds).toEqual(['a'])
      })
    })
  })
})

describe('renderDigest', () => {
  describe('the host line', () => {
    const hostLine = (hostSupport: DigestModel['hostSupport']): string =>
      renderDigest(digestModel({ hostSupport }))
        .split('\n')
        .find((line) => line.startsWith('Host: ')) ?? ''

    it('says the denies were observed on the row version when the run is on another', () => {
      expect(
        hostLine({
          supported: true,
          host: 'opencode-v2',
          version: '9999.0.3',
          observedOn: '9999.0.0',
        }),
      ).toBe(
        'Host: `opencode-v2 9999.0.3` (tool denies observed on `9999.0.0`, not on this version)',
      )
    })

    it('keeps the plain wording when no other version is recorded', () => {
      expect(
        hostLine({ supported: true, host: 'opencode-v2', version: '9999.0.0' }),
      ).toBe('Host: `opencode-v2 9999.0.0` (tool denies observed)')
    })

    it('cleans the recorded version like the rest of the line', () => {
      const line = hostLine({
        supported: true,
        host: 'opencode-v2',
        version: '9999.0.3',
        observedOn: '9999.0.0\u001b[31m',
      })
      expect(line).not.toContain('\u001b')
    })

    it('does not use it for an unsupported host', () => {
      expect(
        hostLine({
          supported: false,
          host: 'pi',
          version: '1.0.0',
          observedOn: '9999.0.0',
          consented: true,
        }),
      ).toBe(
        'Host: `pi 1.0.0` (tool denies NOT verified on this host; the user agreed to run anyway)',
      )
    })
  })

  it('labels an empty run "no candidate in searched scope" and has all three sections', () => {
    const text = renderDigest(digestModel())
    expect(text).toContain('no candidate in searched scope')
    expect(text).toContain('## Candidates')
    expect(text).toContain('## Connections already recorded')
    expect(text).toContain('## Stale citations')
    expect(text).toContain('Outcome: complete')
  })

  it('names a degraded outcome, the unread items and the unmatched entries', () => {
    const text = renderDigest(
      digestModel({
        outcome: 'degraded',
        degradeReasons: ['unmatched-entry'],
        unread: ['rule rule-0123456789abcdef was not covered'],
        unmatched: [{ entry: '/gone/project', reason: 'stale' }],
        dropped: { 'excerpt-missing': 2, 'unknown-rule-id': 1 },
      }),
    )
    expect(text).toContain('Outcome: degraded')
    expect(text).toContain('/gone/project')
    expect(text).toContain('stale')
    expect(text).toContain('rule-0123456789abcdef was not covered')
    expect(text).toContain('Dropped: 3')
    expect(text).toContain('excerpt-missing: 2')
    expect(text).toContain('not proof of absence')
  })

  it('lists each dropped candidate as a quoted title under its reason, and nothing when none', () => {
    expect(renderDigest(digestModel())).not.toContain('Dropped candidates')
    const text = renderDigest(
      digestModel({
        dropped: { 'text-too-long': 1 },
        droppedCandidates: [
          {
            family: 'locking',
            kind: 'contradiction',
            title: '# Not a heading\u0007',
            reason: 'text-too-long',
          },
        ],
      }),
    )
    expect(text).toContain('## Dropped candidates')
    expect(text).toContain('text-too-long')
    expect(text).toContain('> # Not a heading')
    expect(text).not.toContain('\u0007')
    expect(text).not.toContain('more dropped candidates')
  })

  it('lists stale citations and flags a project with none to check', () => {
    const text = renderDigest(
      digestModel({
        projects: [
          {
            name: 'alpha',
            root: '/work/alpha',
            files: 3,
            citationsUnsupported: true,
            truncated: false,
          },
        ],
        staleCitations: [
          {
            project: 'alpha',
            document: 'docs/solutions/a.md',
            line: 4,
            path: 'src/x.ts',
            start: 10,
            end: 12,
            result: 'not-in-span',
            foundElsewhere: true,
          },
        ],
      }),
    )
    expect(text).toContain('src/x.ts:10-12')
    expect(text).toContain('found elsewhere')
    expect(text).toContain('no path-and-line citations to check')
  })
})

describe('renderSummary', () => {
  const DIGEST = '/state/runs/20261107T000000Z-abcd1234/digest.md'
  const RUN_RECORD = '/state/runs/20261107T000000Z-abcd1234/run.json'

  it('prints no tokens when there is no candidate', () => {
    const text = renderSummary(digestModel(), DIGEST, RUN_RECORD)
    expect(text).not.toContain('candidate:')
    expect(text).not.toContain('candidate-id:')
  })
})

describe('renderDigest: project lines', () => {
  it('prints each project checkout HEAD from the run record', () => {
    const text = renderDigest(
      digestModel({
        projects: [
          {
            name: 'alpha',
            root: '/work/alpha',
            files: 3,
            citationsUnsupported: false,
            truncated: false,
            commit: HEAD,
          },
          {
            name: 'beta',
            root: '/work/beta',
            files: 2,
            citationsUnsupported: false,
            truncated: false,
          },
        ],
      }),
    )
    expect(text).toContain(`\`/work/alpha\`: 3 files; HEAD ${inline(HEAD)}`)
    expect(text).toContain('`/work/beta`: 2 files; HEAD unavailable')
  })

  it('says a project with no learnings was read only as evidence', () => {
    const text = renderDigest(
      digestModel({
        projects: [
          {
            name: 'infra',
            root: '/work/infra',
            files: 7,
            citationsUnsupported: true,
            truncated: false,
            evidenceOnly: true,
          },
        ],
      }),
    )
    expect(text).toContain('read only as evidence')
  })

  it('does not say it of a project that has learnings', () => {
    expect(renderDigest(digestModel())).not.toContain('read only as evidence')
  })
})

// ── Selection ──────────────────────────────────────────────────────────────

describe('resolveSelection', () => {
  const ROOTS = [
    '/w/metacogs',
    '/w/dev-like',
    '/w/systematic',
    '/w/alpha',
    '/w/0123456789ab',
  ]
  const OUTSIDER = '/w/outsider'
  const GROUPS: Record<string, string[]> = {
    'harness-tools': ['/w/metacogs', '/w/dev-like'],
    'harness-tools-reversed': ['/w/dev-like', '/w/metacogs'],
    'same-members': ['/w/metacogs', '/w/dev-like'],
    dup: ['/w/metacogs', '/w/metacogs/.'],
    off: ['/w/metacogs', OUTSIDER],
    stale: ['/w/metacogs', '/w/gone'],
    a: ['/w/alpha'],
  }
  const ALIASES: Record<string, string> = { '/w/metacogs/.': '/w/metacogs' }

  function request(
    words: readonly string[],
    over: Partial<SelectionRequest> = {},
  ): SelectionRequest {
    const allowed = ROOTS.map((root) => ({ entry: root, mainRoot: root }))
    return {
      words,
      groups: GROUPS,
      allowed,
      resolveMember: (entry) => {
        const mainRoot = ALIASES[entry] ?? entry
        return [...ROOTS, OUTSIDER].includes(mainRoot)
          ? { status: 'resolved', mainRoot }
          : { status: 'unmatched', reason: 'stale' }
      },
      ...over,
    }
  }

  function selected(result: ReturnType<typeof resolveSelection>): string[] {
    if (result.status !== 'ok') throw new Error(JSON.stringify(result))
    return result.projects.map((project) => project.mainRoot)
  }

  const keysOf = (roots: readonly string[]): string[] => roots.map(projectKey)

  it('reads the whole allow list for no word at all', () => {
    const result = resolveSelection(request([]))
    expect(result.status).toBe('ok')
    if (result.status !== 'ok') return
    expect(result.selection).toEqual({ kind: 'all' })
    expect(selected(result)).toEqual(ROOTS)
  })

  it('resolves a group to its members, in allow-list order, and names the group and the id', () => {
    const result = resolveSelection(request(['group:harness-tools']))
    expect(selected(result)).toEqual(['/w/metacogs', '/w/dev-like'])
    if (result.status !== 'ok') return
    expect(result.selection).toEqual({
      kind: 'group',
      name: 'harness-tools',
      id: selectionIdFor(keysOf(['/w/metacogs', '/w/dev-like'])),
    })
  })

  it('selects the same projects and the same id however the members are ordered or the group is named', () => {
    const forward = resolveSelection(request(['group:harness-tools']))
    const reversed = resolveSelection(request(['group:harness-tools-reversed']))
    const twin = resolveSelection(request(['group:same-members']))
    expect(selected(reversed)).toEqual(selected(forward))
    if (
      forward.status !== 'ok' ||
      reversed.status !== 'ok' ||
      twin.status !== 'ok'
    ) {
      throw new Error('expected ok')
    }
    const idOf = (selection: Selection): string =>
      selection.kind === 'all' ? '' : selection.id
    expect(idOf(reversed.selection)).toBe(idOf(forward.selection))
    expect(idOf(twin.selection)).toBe(idOf(forward.selection))
  })

  it('reads a group word that repeats identically once', () => {
    const once = resolveSelection(request(['group:harness-tools']))
    const twice = resolveSelection(
      request(['group:harness-tools', 'group:harness-tools']),
    )
    expect(twice).toEqual(once)
  })

  it('counts two group members that resolve to one main root once', () => {
    expect(selected(resolveSelection(request(['group:dup'])))).toEqual([
      '/w/metacogs',
    ])
  })

  it('resolves picks by name, names them in allow-list order, and collapses repeats', () => {
    const result = resolveSelection(
      request(['projects:dev-like,metacogs,dev-like']),
    )
    expect(selected(result)).toEqual(['/w/metacogs', '/w/dev-like'])
    if (result.status !== 'ok') return
    expect(result.selection).toEqual({
      kind: 'projects',
      picks: ['metacogs', 'dev-like'],
      id: selectionIdFor(keysOf(['/w/metacogs', '/w/dev-like'])),
    })
  })

  it('gives a group and a pick of the same projects one selection id', () => {
    const group = resolveSelection(request(['group:harness-tools']))
    const picks = resolveSelection(request(['projects:metacogs,dev-like']))
    if (group.status !== 'ok' || picks.status !== 'ok') {
      throw new Error('expected ok')
    }
    expect(picks.selection.kind === 'projects' && picks.selection.id).toBe(
      group.selection.kind === 'group' && group.selection.id,
    )
  })

  it('resolves a 12-hex pick as a key', () => {
    const key = projectKey('/w/alpha')
    expect(selected(resolveSelection(request([`projects:${key}`])))).toEqual([
      '/w/alpha',
    ])
  })

  it('falls back to a name when a 12-hex pick is no key', () => {
    expect(
      selected(resolveSelection(request(['projects:0123456789ab']))),
    ).toEqual(['/w/0123456789ab'])
  })

  it('tries a 12-hex pick as a key before a name', () => {
    const key = projectKey('/w/alpha')
    const decoy = `/w/${key}`
    const result = resolveSelection(
      request([`projects:${key}`], {
        allowed: [...ROOTS, decoy].map((root) => ({
          entry: root,
          mainRoot: root,
        })),
      }),
    )
    expect(selected(result)).toEqual(['/w/alpha'])
  })

  it('is case sensitive about names', () => {
    expect(resolveSelection(request(['projects:Metacogs']))).toEqual({
      status: 'refused',
      refusal: { reason: 'unknown-project', project: 'Metacogs' },
    })
  })

  describe('refusals', () => {
    const conflict = (detail: string): SelectionResult => ({
      status: 'refused',
      refusal: { reason: 'conflicting-selection', detail },
    })

    it('refuses two different group words', () => {
      expect(
        resolveSelection(request(['group:harness-tools', 'group:a'])),
      ).toEqual(conflict('two different group: words'))
    })

    it('refuses two different projects words, even when they name the same projects', () => {
      expect(
        resolveSelection(request(['projects:alpha', 'projects:metacogs'])),
      ).toEqual(conflict('two different projects: words'))
      expect(
        resolveSelection(
          request(['projects:metacogs,dev-like', 'projects:dev-like,metacogs']),
        ),
      ).toEqual(conflict('two different projects: words'))
    })

    it('refuses a group word with a projects word, repeats or not', () => {
      expect(
        resolveSelection(request(['group:harness-tools', 'projects:metacogs'])),
      ).toEqual(conflict('group: and projects: words together'))
      expect(
        resolveSelection(request(['group:a', 'group:a', 'projects:metacogs'])),
      ).toEqual(conflict('group: and projects: words together'))
    })

    it('finds a conflict before it looks anything up', () => {
      expect(resolveSelection(request(['group:zzz', 'group:yyy'])).status).toBe(
        'refused',
      )
      expect(resolveSelection(request(['group:zzz', 'group:yyy']))).toEqual(
        conflict('two different group: words'),
      )
    })

    it('refuses a group that is not defined, whatever Object.prototype holds', () => {
      for (const name of ['zzz', 'constructor', 'toString', '__proto__']) {
        expect(resolveSelection(request([`group:${name}`]))).toEqual({
          status: 'refused',
          refusal: { reason: 'unknown-group', group: name },
        })
      }
    })

    it('refuses a project that matches no name and no key', () => {
      expect(resolveSelection(request(['projects:metacogs,nope']))).toEqual({
        status: 'refused',
        refusal: { reason: 'unknown-project', project: 'nope' },
      })
    })

    it('refuses a name two allowed projects share, listing both keys, and accepts a key', () => {
      const allowed = [...ROOTS, '/x/alpha'].map((root) => ({
        entry: root,
        mainRoot: root,
      }))
      expect(
        resolveSelection(request(['projects:alpha'], { allowed })),
      ).toEqual({
        status: 'refused',
        refusal: {
          reason: 'ambiguous-project',
          project: 'alpha',
          keys: keysOf(['/w/alpha', '/x/alpha']),
        },
      })
      expect(
        selected(
          resolveSelection(
            request([`projects:${projectKey('/x/alpha')}`], { allowed }),
          ),
        ),
      ).toEqual(['/x/alpha'])
    })

    it('names a group member that resolves but is not on the allow list', () => {
      expect(resolveSelection(request(['group:off']))).toEqual({
        status: 'refused',
        refusal: {
          reason: 'group-member-not-allowed',
          group: 'off',
          member: OUTSIDER,
        },
      })
    })

    it('names a group member that does not resolve, with the reason', () => {
      expect(resolveSelection(request(['group:stale']))).toEqual({
        status: 'refused',
        refusal: {
          reason: 'group-member-not-allowed',
          group: 'stale',
          member: '/w/gone',
          memberReason: 'stale',
        },
      })
    })

    it('shows a long name in one bounded line', () => {
      const result = resolveSelection(request([`group:${'x'.repeat(500)}`]))
      if (result.status !== 'refused') throw new Error('expected a refusal')
      const refusal = result.refusal
      expect(refusal.reason).toBe('unknown-group')
      if (refusal.reason !== 'unknown-group') return
      expect(refusal.group.length).toBeLessThanOrEqual(100)
    })
  })

  describe('words that are not a request', () => {
    const invalid = { status: 'invalid' } as const
    const cases: Array<[string, readonly string[]]> = [
      ['an empty group value', ['group:']],
      ['an empty projects value', ['projects:']],
      ['a trailing comma', ['projects:metacogs,']],
      ['a leading comma', ['projects:,metacogs']],
      ['an empty entry between commas', ['projects:metacogs,,dev-like']],
      ['a word with another prefix', ['mode:headless']],
      ['a prefix in the wrong case', ['Group:harness-tools']],
      ['a word with a space', ['projects:metacogs, dev-like']],
      ['a word with a control character', ['group:a\u0001']],
      ['a value over the length cap', [`group:${'x'.repeat(2043)}`]],
      [
        'more than 32 words',
        Array.from({ length: 33 }, () => 'group:harness-tools'),
      ],
    ]
    for (const [title, words] of cases) {
      it(`refuses ${title}`, () => {
        expect(resolveSelection(request(words))).toEqual(invalid)
      })
    }

    it('accepts a word of exactly the length cap and exactly 32 words', () => {
      const edge = `group:${'x'.repeat(2042)}`
      expect(edge).toHaveLength(2048)
      expect(resolveSelection(request([edge])).status).toBe('refused')
      const thirtyTwo = Array.from({ length: 32 }, () => 'group:harness-tools')
      expect(resolveSelection(request(thirtyTwo)).status).toBe('ok')
    })

    it('calls a malformed word invalid before it looks for a conflict', () => {
      expect(resolveSelection(request(['group:', 'projects:alpha']))).toEqual(
        invalid,
      )
    })
  })
})

describe('selectionIdFor', () => {
  it('is 16 hex characters, stable, and independent of the order of the keys', () => {
    const a = projectKey('/w/a')
    const b = projectKey('/w/b')
    expect(selectionIdFor([a, b])).toMatch(/^[0-9a-f]{16}$/)
    expect(selectionIdFor([b, a])).toBe(selectionIdFor([a, b]))
  })

  it('changes with the membership', () => {
    const a = projectKey('/w/a')
    const b = projectKey('/w/b')
    const c = projectKey('/w/c')
    expect(selectionIdFor([a, b])).not.toBe(selectionIdFor([a, c]))
    expect(selectionIdFor([a])).not.toBe(selectionIdFor([a, b]))
  })
})

describe('renderDigest selection line', () => {
  it('names a group and its id', () => {
    const text = renderDigest(
      digestModel({
        selection: {
          kind: 'group',
          name: 'harness-tools',
          id: 'abcdef0123456789',
        },
      }),
    )
    expect(text).toContain(
      'Selection: group `harness-tools` (id abcdef0123456789)',
    )
  })

  it('names the picked projects and the id', () => {
    const text = renderDigest(
      digestModel({
        selection: {
          kind: 'projects',
          picks: ['metacogs', 'dev-like'],
          id: 'abcdef0123456789',
        },
      }),
    )
    expect(text).toContain(
      'Selection: projects `metacogs`, `dev-like` (id abcdef0123456789)',
    )
  })

  it('says a run with no selection read all allowed projects, and names no group', () => {
    const text = renderDigest(digestModel({ selection: { kind: 'all' } }))
    expect(text).toContain('Selection: all allowed projects')
    expect(text).not.toContain('group')
  })

  it('prints no selection line for a model that carries none', () => {
    expect(renderDigest(digestModel())).not.toContain('Selection:')
  })

  it('shows a group name on one safe line', () => {
    const text = renderDigest(
      digestModel({
        selection: {
          kind: 'group',
          name: 'a\nSelection: all',
          id: 'abcdef0123456789',
        },
      }),
    )
    expect(
      text.split('\n').filter((l) => l.startsWith('Selection:')),
    ).toHaveLength(1)
  })
})
