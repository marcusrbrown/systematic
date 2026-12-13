import { afterEach, describe, expect, it } from 'bun:test'

import fs from 'node:fs'
import path from 'node:path'
import {
  assembleReport,
  DECISIONS_BEGIN,
  DECISIONS_END,
  decisionLine,
  fenceText,
  fitReport,
  MAX_UNVERIFIED_IDS,
  manifestMarker,
  neutraliseText,
  PAYLOAD_FILE,
  parseReportBody,
  REPORT_FILE,
  REPORT_MAX_CHARS,
  readReportBody,
  renderReport,
} from '../../src/lib/connect-ci.js'
import {
  idOf,
  NO_DETAILS,
  request,
  seeded,
} from '../helpers/connect-ci-shared.js'
import { cleanupTempDirs, makeDir } from './git-worktree-fixtures'

afterEach(cleanupTempDirs)

// ── Neutralisation ──────────────────────────────────────────────────────────

describe('neutraliseText', () => {
  it('leaves ordinary text as it is', () => {
    const text = 'Verify the holder before reclaiming a lock (see section 2).'
    expect(neutraliseText(text)).toBe(text)
  })

  it('breaks a mention so it cannot notify anyone', () => {
    const out = neutraliseText('ping @octocat and @acme/security-team now')
    expect(out).not.toMatch(/@[A-Za-z0-9_]/)
  })

  it('breaks #n, GH-n and owner/repo#n references', () => {
    const out = neutraliseText(
      'see #12, gh-34, GH-56 and acme/target#78 for details',
    )
    expect(out).not.toMatch(/#\d/)
    expect(out).not.toMatch(/gh-\d/i)
  })

  it('breaks comment delimiters so a marker cannot be written', () => {
    const out = neutraliseText(
      `${DECISIONS_BEGIN}\n${manifestMarker('0123456789abcdef')}\n${decisionLine(idOf(1), 'promoted', true)}`,
    )
    expect(out).not.toContain('<!--')
    expect(out).not.toContain('-->')
  })

  it('loses nothing but the break itself', () => {
    const text = 'a @b #1 GH-2 <!-- c --> d'
    expect(neutraliseText(text).replaceAll('\u200b', '')).toBe(text)
  })

  it('removes control and format characters but keeps line breaks', () => {
    const out = neutraliseText('a\u0000b\u202ec\r\nd\u200be\tf')
    expect(out).toBe('abc\nde f')
  })
})

describe('fenceText', () => {
  function fenceLines(fenced: string): string[] {
    return fenced.split('\n')
  }

  it('uses a fence longer than any backtick run inside the text', () => {
    const fenced = fenceText('before\n```\n- [x] Promoted\n````\nafter')
    const lines = fenceLines(fenced)
    const opening = lines[0] ?? ''
    expect(opening).toMatch(/^`{5,}/)
    const closing = lines.at(-1) ?? ''
    expect(closing).toMatch(/^`{5,}$/)
    for (const line of lines.slice(1, -1)) {
      expect(line.trim()).not.toBe('`'.repeat(opening.length))
    }
  })

  it('neutralises before it fences', () => {
    expect(fenceText('@octocat #12')).not.toMatch(/@[A-Za-z0-9_]|#\d/)
  })
})

// ── Parsing a body ──────────────────────────────────────────────────────────

describe('parseReportBody', () => {
  const MARKER = '0123456789abcdef'

  function body(inner: string, marker: string[] = [manifestMarker(MARKER)]) {
    return [...marker, 'text', DECISIONS_BEGIN, inner, DECISIONS_END, ''].join(
      '\n',
    )
  }

  it('pins the generated line format', () => {
    expect(decisionLine(idOf(1), 'promoted', false)).toBe(
      `- [ ] Promoted <!-- connect-decision:promoted:${idOf(1)} -->`,
    )
    expect(decisionLine(idOf(1), 'rejected', true)).toBe(
      `- [x] Rejected <!-- connect-decision:rejected:${idOf(1)} -->`,
    )
  })

  it('reads unticked and ticked boxes inside the section', () => {
    const parsed = parseReportBody(
      body(
        [
          decisionLine(idOf(1), 'promoted', true),
          decisionLine(idOf(1), 'rejected', false),
        ].join('\n'),
      ),
    )
    expect(parsed.section).toBe('ok')
    expect(parsed.manifest).toBe(MARKER)
    expect(parsed.boxes).toEqual([
      { id: idOf(1), status: 'promoted', ticked: true, revision: undefined },
      { id: idOf(1), status: 'rejected', ticked: false, revision: undefined },
    ])
  })

  it('accepts an upper-case X and carriage returns, as GitHub and a browser write them', () => {
    const text = body(decisionLine(idOf(1), 'rejected', true)).replace(
      '[x]',
      '[X]',
    )
    const parsed = parseReportBody(text.replaceAll('\n', '\r\n'))
    expect(parsed.boxes).toEqual([
      { id: idOf(1), status: 'rejected', ticked: true, revision: undefined },
    ])
  })

  it('ignores a box outside the section', () => {
    const text = `${decisionLine(idOf(1), 'rejected', true)}\n${body('')}\n${decisionLine(idOf(2), 'rejected', true)}`
    expect(parseReportBody(text).boxes).toEqual([])
  })

  it('ignores a box inside a code fence', () => {
    const inner = [
      '````text',
      decisionLine(idOf(1), 'rejected', true),
      '```',
      decisionLine(idOf(2), 'rejected', true),
      '````',
      decisionLine(idOf(3), 'rejected', true),
    ].join('\n')
    expect(parseReportBody(body(inner)).boxes.map((box) => box.id)).toEqual([
      idOf(3),
    ])
  })

  it('ignores a box inside a tilde fence', () => {
    const inner = [
      '~~~text',
      decisionLine(idOf(1), 'rejected', true),
      '~~~',
      decisionLine(idOf(2), 'rejected', true),
    ].join('\n')
    expect(parseReportBody(body(inner)).boxes.map((box) => box.id)).toEqual([
      idOf(2),
    ])
  })

  it('closes a fence only on its own character and at least its own length', () => {
    const inner = [
      '~~~~',
      '```',
      decisionLine(idOf(1), 'rejected', true),
      '~~~',
      decisionLine(idOf(2), 'rejected', true),
      '~~~~~',
      decisionLine(idOf(3), 'rejected', true),
      '````',
      '~~~~',
      decisionLine(idOf(4), 'rejected', true),
      '````',
      decisionLine(idOf(5), 'rejected', true),
    ].join('\n')
    expect(parseReportBody(body(inner)).boxes.map((box) => box.id)).toEqual([
      idOf(3),
      idOf(5),
    ])
  })

  it('opens a tilde fence whose info string holds a backtick', () => {
    const inner = [
      '~~~ a`b',
      decisionLine(idOf(1), 'rejected', true),
      '~~~',
      decisionLine(idOf(2), 'rejected', true),
    ].join('\n')
    expect(parseReportBody(body(inner)).boxes.map((box) => box.id)).toEqual([
      idOf(2),
    ])
  })

  it('ignores a manifest marker inside a tilde fence', () => {
    const text = body(decisionLine(idOf(1), 'rejected', true), [
      '~~~',
      manifestMarker('fedcba9876543210'),
      '~~~',
      manifestMarker(MARKER),
    ])
    expect(parseReportBody(text).manifest).toBe(MARKER)
  })

  it('ignores a line whose label disagrees with its marker, or whose id is not a candidate id', () => {
    const inner = [
      `- [x] Promoted <!-- connect-decision:rejected:${idOf(1)} -->`,
      '- [x] Promoted <!-- connect-decision:promoted:not-an-id -->',
      `- [x] Promoted <!-- connect-decision:promoted:${idOf(2)} --> trailing`,
      `  - [x] Rejected <!-- connect-decision:rejected:${idOf(3)} -->`,
    ].join('\n')
    expect(parseReportBody(body(inner)).boxes).toEqual([])
  })

  it('reads no section when there is none', () => {
    const parsed = parseReportBody(manifestMarker(MARKER))
    expect(parsed.section).toBe('missing')
    expect(parsed.boxes).toEqual([])
  })

  it('reads no section when a delimiter appears twice', () => {
    const text = `${DECISIONS_BEGIN}\n${decisionLine(idOf(1), 'rejected', true)}\n${DECISIONS_BEGIN}\n${DECISIONS_END}`
    const parsed = parseReportBody(text)
    expect(parsed.section).toBe('malformed')
    expect(parsed.boxes).toEqual([])
  })

  it('reads no section when the end comes before the begin', () => {
    const parsed = parseReportBody(`${DECISIONS_END}\n${DECISIONS_BEGIN}`)
    expect(parsed.section).toBe('malformed')
  })

  it('reads no manifest from a body with two markers, or none', () => {
    const inner = decisionLine(idOf(1), 'rejected', true)
    expect(
      parseReportBody(
        body(inner, [
          manifestMarker(MARKER),
          manifestMarker('fedcba9876543210'),
        ]),
      ).manifest,
    ).toBeUndefined()
    expect(parseReportBody(body(inner, [])).manifest).toBeUndefined()
  })

  it('ignores a manifest marker inside a code fence', () => {
    const text = body(decisionLine(idOf(1), 'rejected', true), [
      '````',
      manifestMarker('fedcba9876543210'),
      '````',
      manifestMarker(MARKER),
    ])
    expect(parseReportBody(text).manifest).toBe(MARKER)
  })
})

// ── Rendering ───────────────────────────────────────────────────────────────

describe('renderReport', () => {
  describe('untrusted files', () => {
    it('refuses a request that is not a date and a GitHub run', () => {
      const root = seeded(1)
      for (const bad of [
        { date: '2026-13-40' },
        { date: '12/11/2026' },
        { runId: 'abc' },
        { runId: '' },
        { attempt: '0x1' },
        { attempt: '' },
      ]) {
        expect(renderReport(root, request(bad))).toMatchObject({
          status: 'failed',
          reason: 'invalid-request',
        })
      }
      expect(fs.existsSync(path.join(root, REPORT_FILE))).toBe(false)
    })
  })
})

describe('the revision of a report', () => {
  it('writes a line without a revision exactly as a report did before revisions', () => {
    expect(decisionLine(idOf(1), 'rejected', false)).toBe(
      `- [ ] Rejected <!-- connect-decision:rejected:${idOf(1)} -->`,
    )
  })

  it('writes the revision into the line', () => {
    expect(decisionLine(idOf(1), 'promoted', false, 'a1b2c3d4e5f6')).toBe(
      `- [ ] Promoted <!-- connect-decision:promoted:${idOf(1)}:ra1b2c3d4e5f6 -->`,
    )
  })

  it('reads the revision of a line, and reads a line without one as from before revisions', () => {
    const body = [
      manifestMarker('0123456789abcdef'),
      DECISIONS_BEGIN,
      decisionLine(idOf(1), 'promoted', true),
      decisionLine(idOf(2), 'rejected', true, 'a1b2c3d4e5f6'),
      DECISIONS_END,
    ].join('\n')
    expect(parseReportBody(body).boxes).toEqual([
      { id: idOf(1), status: 'promoted', ticked: true, revision: undefined },
      {
        id: idOf(2),
        status: 'rejected',
        ticked: true,
        revision: 'a1b2c3d4e5f6',
      },
    ])
  })

  it('ignores a line whose revision is not 12 lowercase hex characters', () => {
    for (const text of [
      'r',
      'rA1B2C3D4E5F6',
      'ra1b2c3d4e5',
      'ra1b2c3d4e5f67',
      'g1',
      'a1b2c3d4e5f6',
    ]) {
      const line = `- [x] Rejected <!-- connect-decision:rejected:${idOf(1)}:${text} -->`
      const body = [DECISIONS_BEGIN, line, DECISIONS_END].join('\n')
      expect(parseReportBody(body).boxes).toEqual([])
    }
  })
})

describe('the report lists the rows that can be settled before the rows that cannot', () => {
  describe('when the section would leave too little room', () => {
    const named = (body: string): number =>
      [...body.matchAll(/`[0-9a-f]{64}`/g)].length
    const ids = Array.from({ length: 30 }, (_, i) => idOf(i + 1))
    /** One row of \`size\` characters, then the backlog: the section competes with it for the cap. */
    const input = (size: number, unverified: readonly string[] = ids) => ({
      outcome: 'complete' as const,
      facts: [],
      cacheRestored: true,
      stateUpdated: true,
      unverified,
      rows: [
        {
          id: idOf(99),
          payload: {
            id: idOf(99),
            title: 't',
            summary: 's',
            kind: 'transferable-lesson' as const,
            nextStep: 'compound-learning' as const,
            targetName: 'target',
            sources: [],
            runId: '900',
            attempt: '1',
            revision: 'a'.repeat(12),
          },
          isNew: false,
          block: `### Candidate 1\n\n${'r'.repeat(size)}\n`,
        },
      ],
    })
    const sectionRoom = (body: string): number => REPORT_MAX_CHARS - body.length

    it('names fewer ids when the full list would push the first row out', () => {
      // Sized so the row fits beside a short list but not beside twenty ids.
      const roomy = fitReport(input(10))
      expect(roomy.shown).toBe(1)
      expect(roomy.named).toBe(MAX_UNVERIFIED_IDS)
      const size =
        REPORT_MAX_CHARS - assembleReport(input(0), 1, 0).body.length - 400
      const tight = fitReport(input(size))
      expect(tight.shown).toBe(1)
      expect(tight.named).toBeLessThan(MAX_UNVERIFIED_IDS)
      const body = assembleReport(input(size), tight.shown, tight.named).body
      expect(body.length).toBeLessThanOrEqual(REPORT_MAX_CHARS)
      expect(named(body)).toBe(tight.named)
      expect(sectionRoom(body)).toBeGreaterThanOrEqual(0)
      expect(body).toContain(`, and ${ids.length - tight.named} more`)
    })

    it('falls back to a count-only line, and the body still fits', () => {
      const base = assembleReport(input(0), 1, 0).body.length
      // A row that fits only with the count-only line.
      const size = REPORT_MAX_CHARS - base
      const result = fitReport(input(size))
      expect(result).toEqual({ shown: 1, named: 0 })
      const body = assembleReport(input(size), 1, 0).body
      expect(body.length).toBeLessThanOrEqual(REPORT_MAX_CHARS)
      expect(body).toContain('30 open candidates have no verified details')
      expect(named(body)).toBe(0)
      expect(body).not.toContain('Oldest first')
    })

    it('never names an id past the cap, and says nothing when there is no backlog', () => {
      expect(fitReport(input(10, ids)).named).toBe(MAX_UNVERIFIED_IDS)
      expect(fitReport(input(10, [])).named).toBe(0)
      expect(assembleReport(input(10, []), 1, 0).body).not.toContain(NO_DETAILS)
    })
  })
})

describe('the fetch word names the caller repository', () => {
  it.each([
    '',
    ' ',
    'fro-bot',
    'fro-bot/',
    '/agent',
    'fro-bot//agent',
    'fro bot/agent',
    'fro-bot/age nt',
    'fro-bot/agent/extra',
    'fro-bot/agent\n',
    'fro-bot/agent`',
    'fro-bot/agent:1',
    '-fro/agent',
    'fro-/agent',
    'fro_bot/agent',
    'fro-bot/..',
    'fro-bot/.',
    '../agent',
    './agent',
    `${'o'.repeat(40)}/agent`,
    `fro-bot/${'r'.repeat(101)}`,
    'fro-bot/agént',
  ])('refuses the repository %j and renders nothing', (repo) => {
    const root = seeded(1)
    expect(renderReport(root, request({ repo }))).toEqual({
      status: 'failed',
      reason: 'invalid-request',
    })
    expect(fs.existsSync(path.join(root, REPORT_FILE))).toBe(false)
    expect(fs.existsSync(path.join(root, PAYLOAD_FILE))).toBe(false)
  })
})

describe('readReportBody', () => {
  it('reads a regular file', () => {
    const dir = makeDir('connect-ci-body-')
    fs.writeFileSync(path.join(dir, 'body.md'), 'hello')
    expect(readReportBody(path.join(dir, 'body.md'))).toEqual({
      status: 'ok',
      body: 'hello',
    })
  })

  it('refuses a missing file, a symlink, a directory and a file over the bound', () => {
    const dir = makeDir('connect-ci-body-')
    fs.writeFileSync(path.join(dir, 'real.md'), 'x')
    fs.symlinkSync(path.join(dir, 'real.md'), path.join(dir, 'link.md'))
    fs.mkdirSync(path.join(dir, 'folder'))
    fs.writeFileSync(path.join(dir, 'big.md'), 'x'.repeat(2 * 1024 * 1024))
    const reasons = ['missing.md', 'link.md', 'folder', 'big.md'].map(
      (name) => {
        const read = readReportBody(path.join(dir, name))
        return read.status === 'failed' ? read.reason : 'read'
      },
    )
    expect(reasons).toEqual([
      'body-missing',
      'body-symlink',
      'body-not-regular',
      'body-too-large',
    ])
  })
})
