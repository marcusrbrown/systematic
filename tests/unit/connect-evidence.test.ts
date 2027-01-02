import { afterEach, describe, expect, it } from 'bun:test'

import fs from 'node:fs'
import path from 'node:path'
import {
  buildGitArgv,
  CONNECT_BOUNDS,
  checkCitation,
  extractCitations,
  GIT_HARDENING_ARGS,
  GIT_SUBCOMMANDS,
  gitEnvironment,
  readContainedFile,
  reportProjectCitations,
} from '../../src/lib/connect-evidence.js'
import { MAX_DELEGATE_TURNS } from '../../src/lib/pi-delegate-tool.js'
import { sha256 } from '../helpers/connect-evidence-shared.js'
import { cleanupTempDirs, makeDir } from './git-worktree-fixtures'

afterEach(cleanupTempDirs)

const IS_ROOT = process.getuid?.() === 0

describe('bounds', () => {
  it('pins the frozen values, so a change is a deliberate edit of this list', () => {
    expect({ ...CONNECT_BOUNDS }).toEqual({
      maxFilesPerProject: 4000,
      maxFileBytes: 256 * 1024,
      maxHashedBytesPerProject: 32 * 1024 * 1024,
      maxListingBytes: 16 * 1024 * 1024,
      maxCitationsPerProject: 500,
      maxRulesPerFamily: 8,
      maxCandidatesPerBatch: 5,
      maxFamiliesPerRun: 6,
      recheckCoveredAfterDays: 90,
    })
  })

  it('sizes a family so that serial tool use still fits the Pi delegate turn cap', () => {
    // Three turns to orient and one to answer, then at most one search turn and
    // one read turn per rule when the model makes one call per turn.
    const fixedTurns = 3
    const turnsPerRule = 2
    expect(
      fixedTurns + turnsPerRule * CONNECT_BOUNDS.maxRulesPerFamily,
    ).toBeLessThanOrEqual(MAX_DELEGATE_TURNS)
    expect(
      fixedTurns + turnsPerRule * (CONNECT_BOUNDS.maxRulesPerFamily + 1),
    ).toBeGreaterThan(MAX_DELEGATE_TURNS - 1)
  })

  it('names every bound as a positive integer', () => {
    for (const key of [
      'maxFilesPerProject',
      'maxFileBytes',
      'maxHashedBytesPerProject',
      'maxRulesPerFamily',
      'maxCandidatesPerBatch',
      'maxFamiliesPerRun',
      'maxCitationsPerProject',
      'maxListingBytes',
    ] as const) {
      const value = CONNECT_BOUNDS[key]
      expect(Number.isInteger(value)).toBe(true)
      expect(value).toBeGreaterThan(0)
    }
    expect(Object.isFrozen(CONNECT_BOUNDS)).toBe(true)
  })
})

describe('git boundary', () => {
  it('allows exactly ls-files, cat-file and check-ignore', () => {
    expect([...GIT_SUBCOMMANDS]).toEqual([
      'ls-files',
      'cat-file',
      'check-ignore',
    ])
  })

  it('puts the hardening flags before the subcommand and the arguments after it', () => {
    expect(buildGitArgv('ls-files', ['-z', '--cached', '--stage'])).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.untrackedCache=false',
      'ls-files',
      '-z',
      '--cached',
      '--stage',
    ])
    expect(GIT_HARDENING_ARGS).toEqual([
      '-c',
      'core.fsmonitor=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'core.untrackedCache=false',
    ])
  })

  it('builds a scrubbed environment: no inherited GIT_ variables, no optional locks, literal pathspecs', () => {
    const env = gitEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/x',
      GIT_DIR: '/elsewhere/.git',
      GIT_WORK_TREE: '/elsewhere',
      GIT_INDEX_FILE: '/elsewhere/index',
      GIT_EXTERNAL_DIFF: '/bin/evil',
      SECRET_TOKEN: 'abc',
    })
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0')
    expect(env.GIT_LITERAL_PATHSPECS).toBeUndefined()
    expect(gitEnvironment({}, true).GIT_LITERAL_PATHSPECS).toBe('1')
    expect(env.GIT_TERMINAL_PROMPT).toBe('0')
    expect(env.PATH).toBe('/usr/bin')
    expect(env.HOME).toBe('/home/x')
    expect(env.GIT_DIR).toBeUndefined()
    expect(env.GIT_WORK_TREE).toBeUndefined()
    expect(env.GIT_INDEX_FILE).toBeUndefined()
    expect(env.GIT_EXTERNAL_DIFF).toBeUndefined()
    expect(env.SECRET_TOKEN).toBeUndefined()
  })
})

describe('readContainedFile', () => {
  function project(files: Record<string, string> = {}): string {
    const dir = makeDir('connect-read-')
    for (const [rel, content] of Object.entries(files)) {
      const file = path.join(dir, rel)
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, content)
    }
    return dir
  }

  it('reads a regular file with its hash', () => {
    const dir = project({ 'src/a.ts': 'export const a = 1\n' })
    const result = readContainedFile(dir, 'src/a.ts')
    expect(result.kind).toBe('bytes')
    if (result.kind === 'bytes') {
      expect(result.bytes.toString()).toBe('export const a = 1\n')
      expect(result.sha256).toBe(sha256('export const a = 1\n'))
    }
  })

  it('rejects a path that escapes the root, an absolute path and malformed paths', () => {
    const dir = project({ 'src/a.ts': 'x\n' })
    const outside = path.join(makeDir('connect-outside-'), 'o.ts')
    fs.writeFileSync(outside, 'secret\n')
    for (const rel of [
      '../../outside',
      '../o.ts',
      'src/../../o.ts',
      'src/../src/a.ts',
      './src/a.ts',
      outside,
      '/etc/hosts',
      '',
      'src//a.ts',
      'src/a.ts/',
      'src/\0a.ts',
    ]) {
      expect(readContainedFile(dir, rel)).toEqual({
        kind: 'refused',
        reason: 'outside-root',
      })
    }
  })

  it('rejects a path through a symlinked directory', () => {
    const dir = project({ 'real/a.ts': 'x\n' })
    fs.symlinkSync(path.join(dir, 'real'), path.join(dir, 'linked'))
    expect(readContainedFile(dir, 'linked/a.ts')).toEqual({
      kind: 'refused',
      reason: 'symlink',
    })
  })

  it('rejects a final component that is a symlink, even to a file inside the root', () => {
    const dir = project({ 'real.ts': 'x\n' })
    fs.symlinkSync(path.join(dir, 'real.ts'), path.join(dir, 'link.ts'))
    expect(readContainedFile(dir, 'link.ts')).toEqual({
      kind: 'refused',
      reason: 'symlink',
    })
  })

  it('reports a missing file and a missing directory', () => {
    const dir = project({ 'src/a.ts': 'x\n' })
    expect(readContainedFile(dir, 'src/none.ts')).toEqual({
      kind: 'refused',
      reason: 'missing',
    })
    expect(readContainedFile(dir, 'nodir/none.ts')).toEqual({
      kind: 'refused',
      reason: 'missing',
    })
  })

  it('reports a directory as not a regular file', () => {
    const dir = project({ 'src/a.ts': 'x\n' })
    expect(readContainedFile(dir, 'src')).toEqual({
      kind: 'refused',
      reason: 'not-regular',
    })
  })

  it('refuses a file over the cap', () => {
    const dir = project({ 'big.ts': 'x'.repeat(50) })
    expect(readContainedFile(dir, 'big.ts', { maxBytes: 49 })).toEqual({
      kind: 'refused',
      reason: 'too-large',
    })
    expect(readContainedFile(dir, 'big.ts', { maxBytes: 50 }).kind).toBe(
      'bytes',
    )
  })

  it.skipIf(IS_ROOT)('reports an unreadable file', () => {
    const dir = project({ 'secret.ts': 'x\n' })
    fs.chmodSync(path.join(dir, 'secret.ts'), 0o000)
    expect(readContainedFile(dir, 'secret.ts')).toEqual({
      kind: 'refused',
      reason: 'unreadable',
    })
  })

  it('fails the identity check when the file is replaced by a symlink after the lstat', () => {
    const dir = project({ 'a.ts': 'x\n' })
    const outside = path.join(makeDir('connect-outside-'), 'o.ts')
    fs.writeFileSync(outside, 'secret\n')
    const result = readContainedFile(dir, 'a.ts', {
      beforeOpen: () => {
        fs.rmSync(path.join(dir, 'a.ts'))
        fs.symlinkSync(outside, path.join(dir, 'a.ts'))
      },
    })
    expect(result).toEqual({ kind: 'refused', reason: 'changed' })
  })

  it('refuses a symlink swapped in after the lstat even when it points at the same inode', () => {
    const dir = project({ 'a.ts': 'x\n' })
    const result = readContainedFile(dir, 'a.ts', {
      beforeOpen: () => {
        fs.linkSync(path.join(dir, 'a.ts'), path.join(dir, 'twin.ts'))
        fs.rmSync(path.join(dir, 'a.ts'))
        fs.symlinkSync(path.join(dir, 'twin.ts'), path.join(dir, 'a.ts'))
      },
    })
    expect(result).toEqual({ kind: 'refused', reason: 'changed' })
  })

  it('fails the identity check when another regular file takes the path after the lstat', () => {
    const dir = project({ 'a.ts': 'x\n', 'b.ts': 'other\n' })
    const result = readContainedFile(dir, 'a.ts', {
      beforeOpen: () => {
        fs.renameSync(path.join(dir, 'b.ts'), path.join(dir, 'a.ts'))
      },
    })
    expect(result).toEqual({ kind: 'refused', reason: 'changed' })
  })

  it('fails when an ancestor directory becomes a symlink to the same file after the walk', () => {
    const dir = project({ 'sub/a.ts': 'x\n' })
    const result = readContainedFile(dir, 'sub/a.ts', {
      beforeOpen: () => {
        fs.renameSync(path.join(dir, 'sub'), path.join(dir, 'sub-real'))
        fs.symlinkSync(path.join(dir, 'sub-real'), path.join(dir, 'sub'))
      },
    })
    expect(result).toEqual({ kind: 'refused', reason: 'changed' })
  })
})

describe('checkCitation', () => {
  const source = [
    'line one',
    'export function targetThing() {',
    '  return 1',
    '}',
    'line five',
    'line six',
    'export function alphaBetaAsync() {}',
    '',
  ].join('\n')

  function project(): string {
    const dir = makeDir('connect-cite-')
    fs.mkdirSync(path.join(dir, 'src'))
    fs.writeFileSync(path.join(dir, 'src/a.ts'), source)
    return dir
  }

  it('passes when the symbol is in the cited span', () => {
    const dir = project()
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 2,
        end: 3,
        symbol: 'targetThing',
      }),
    ).toEqual({ verdict: 'passed' })
  })

  it('passes a single-line span and a span that ends on the last line', () => {
    const dir = project()
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 2,
        end: 2,
        symbol: 'targetThing',
      }).verdict,
    ).toBe('passed')
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 7,
        end: 7,
        symbol: 'alphaBetaAsync',
      }).verdict,
    ).toBe('passed')
  })

  it('reports not-in-span with found-elsewhere when the symbol moved out of its span', () => {
    const dir = project()
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 5,
        end: 6,
        symbol: 'targetThing',
      }),
    ).toEqual({ verdict: 'not-in-span', foundElsewhere: true })
  })

  it('reports not-in-span without found-elsewhere when the symbol is gone from the file', () => {
    const dir = project()
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 2,
        end: 3,
        symbol: 'vanishedThing',
      }),
    ).toEqual({ verdict: 'not-in-span', foundElsewhere: false })
  })

  it('matches whole names only', () => {
    const dir = project()
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 7,
        end: 7,
        symbol: 'alphaBeta',
      }),
    ).toEqual({ verdict: 'not-in-span', foundElsewhere: false })
  })

  it('treats a span past the end of the file as not in span', () => {
    const dir = project()
    expect(
      checkCitation(dir, {
        path: 'src/a.ts',
        start: 40,
        end: 50,
        symbol: 'targetThing',
      }),
    ).toEqual({ verdict: 'not-in-span', foundElsewhere: true })
  })

  it('is unchecked when no symbol is named', () => {
    const dir = project()
    for (const symbol of [undefined, '', '   ', 'two words', 'a'.repeat(300)]) {
      expect(
        checkCitation(dir, { path: 'src/a.ts', start: 2, end: 3, symbol }),
      ).toEqual({
        verdict: 'unchecked',
        reason: 'no-symbol',
      })
    }
  })

  it('is unchecked for an invalid span', () => {
    const dir = project()
    for (const [start, end] of [
      [0, 3],
      [3, 2],
      [-1, 2],
      [1.5, 2],
      [Number.NaN, 2],
    ] as const) {
      expect(
        checkCitation(dir, {
          path: 'src/a.ts',
          start,
          end,
          symbol: 'targetThing',
        }),
      ).toEqual({ verdict: 'unchecked', reason: 'invalid-span' })
    }
  })

  it('is unchecked with a containment reason for an escaping, absolute or symlinked path', () => {
    const dir = project()
    fs.symlinkSync(path.join(dir, 'src'), path.join(dir, 'linked'))
    const symbol = 'targetThing'
    expect(
      checkCitation(dir, { path: '../../outside', start: 1, end: 2, symbol }),
    ).toEqual({
      verdict: 'unchecked',
      reason: 'outside-root',
    })
    expect(
      checkCitation(dir, { path: '/etc/hosts', start: 1, end: 2, symbol }),
    ).toEqual({
      verdict: 'unchecked',
      reason: 'outside-root',
    })
    expect(
      checkCitation(dir, { path: 'linked/a.ts', start: 1, end: 2, symbol }),
    ).toEqual({
      verdict: 'unchecked',
      reason: 'symlink',
    })
  })
})

describe('extractCitations', () => {
  it('takes the path, span and the identifier the citing sentence names', () => {
    const found = extractCitations(
      'The guard lives in `src/lib/a.ts:10-20`, where `parseThing` checks input.\n',
    )
    expect(found).toEqual([
      {
        path: 'src/lib/a.ts',
        start: 10,
        end: 20,
        symbol: 'parseThing',
        line: 1,
      },
    ])
  })

  it('reads a single line and leaves the symbol out when the sentence names none', () => {
    expect(extractCitations('See src/a.ts:7 for the rule.\n')).toEqual([
      { path: 'src/a.ts', start: 7, end: 7, line: 1 },
    ])
  })

  it('uses a symbol from the same sentence only', () => {
    const found = extractCitations(
      'The first one is `OTHER_NAME` here. See src/a.ts:7 now.\n',
    )
    expect(found).toEqual([{ path: 'src/a.ts', start: 7, end: 7, line: 1 }])
  })

  it('follows a sentence across wrapped lines and reports the citation line', () => {
    const found = extractCitations(
      'Intro line.\nThe check in `loadSettings`\nis at src/a.ts:42.\n',
    )
    expect(found).toEqual([
      { path: 'src/a.ts', start: 42, end: 42, symbol: 'loadSettings', line: 3 },
    ])
  })

  it('ignores URLs, stack frames, parent paths, absolute paths and fenced blocks', () => {
    const text = [
      'See https://example.com/a.ts:10 for details.',
      'The trace is src/a.ts:10:5 here.',
      'Do not follow ../x.ts:3 or /etc/passwd.txt:4.',
      '```',
      'src/fenced.ts:1',
      '```',
      '',
    ].join('\n')
    expect(extractCitations(text)).toEqual([])
  })

  it('ignores a sentence boundary inside backticks', () => {
    const found = extractCitations('Use `a_b.c_d` at src/a.ts:3.\n')
    expect(found).toEqual([
      { path: 'src/a.ts', start: 3, end: 3, symbol: 'a_b.c_d', line: 1 },
    ])
  })
})

describe('reportProjectCitations', () => {
  function project(): string {
    const dir = makeDir('connect-report-')
    fs.mkdirSync(path.join(dir, 'src'))
    fs.writeFileSync(
      path.join(dir, 'src/a.ts'),
      'line\nexport function targetThing() {}\nline\n',
    )
    return dir
  }

  it('checks every citation in the documents and names the document and line', () => {
    const dir = project()
    const report = reportProjectCitations(dir, [
      {
        path: 'docs/solutions/a.md',
        text: 'Held in `targetThing`, src/a.ts:2.\n',
      },
      {
        path: 'docs/solutions/b.md',
        text: 'Moved: `targetThing` at src/a.ts:1.\n',
      },
      { path: 'docs/solutions/c.md', text: 'No symbol at src/a.ts:3.\n' },
    ])
    expect(report.unsupported).toBe(false)
    expect(report.truncated).toBe(false)
    expect(
      report.citations.map((item) => [item.document, item.line, item.result]),
    ).toEqual([
      ['docs/solutions/a.md', 1, { verdict: 'passed' }],
      [
        'docs/solutions/b.md',
        1,
        { verdict: 'not-in-span', foundElsewhere: true },
      ],
      ['docs/solutions/c.md', 1, { verdict: 'unchecked', reason: 'no-symbol' }],
    ])
  })

  it('flags a project with no path-and-line citations as unsupported', () => {
    const dir = project()
    const report = reportProjectCitations(dir, [
      { path: 'docs/solutions/a.md', text: 'Prose with no citation at all.\n' },
    ])
    expect(report).toEqual({
      unsupported: true,
      citations: [],
      truncated: false,
    })
    expect(reportProjectCitations(dir, [])).toEqual({
      unsupported: true,
      citations: [],
      truncated: false,
    })
  })

  it('stops at the citation cap and flags truncation', () => {
    const dir = project()
    const text = Array.from(
      { length: 5 },
      () => 'Held in `targetThing`, src/a.ts:2.',
    ).join('\n')
    const report = reportProjectCitations(
      dir,
      [{ path: 'docs/solutions/a.md', text }],
      {
        bounds: { maxCitationsPerProject: 3 },
      },
    )
    expect(report.citations).toHaveLength(3)
    expect(report.truncated).toBe(true)
  })
})
