import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CANDIDATE_RELATIVE_PATH,
  type GhRunner,
  MAX_CANDIDATE_CHARS,
  NARRATIVE_MARKER,
  readCandidateBytes,
  runCli,
  STAGED_FILE_NAME,
  type StageRule,
  stageCandidate,
  type ValidateRule,
  validateCandidateFile,
  validateCandidateText,
} from '../../scripts/release-notes-candidate.ts'

const SECRET_BODY = 'SECRET-CANDIDATE-BODY-MARKER'

let root: string
let workspace: string
let outDir: string

beforeEach(() => {
  // realpath: macOS temp dirs sit behind a symlink (/var -> /private/var).
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-candidate-')),
  )
  workspace = path.join(root, 'workspace')
  outDir = path.join(root, 'runner-temp')
  fs.mkdirSync(workspace)
  fs.mkdirSync(outDir)
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function candidatePath(): string {
  return path.join(workspace, CANDIDATE_RELATIVE_PATH)
}

function writeCandidate(content: string): void {
  fs.mkdirSync(path.dirname(candidatePath()), { recursive: true })
  fs.writeFileSync(candidatePath(), content)
}

function stagedPath(): string {
  return path.join(outDir, STAGED_FILE_NAME)
}

async function expectRejected(rule: StageRule): Promise<void> {
  const result = await stageCandidate({ workspace, outDir })
  expect(result).toEqual({ exists: false, rule })
  expect(fs.existsSync(stagedPath())).toBe(false)
}

describe('shared constants', () => {
  it('pins the size cap at 20,000 characters and the candidate path', () => {
    expect(MAX_CANDIDATE_CHARS).toBe(20_000)
    expect(CANDIDATE_RELATIVE_PATH).toBe('.context/release-notes/candidate.md')
    expect(STAGED_FILE_NAME).toBe('release-notes-candidate.md')
  })
})

describe('stageCandidate', () => {
  it('copies a regular file into the output directory', async () => {
    writeCandidate(`<!-- marker -->\n${SECRET_BODY}\n`)

    const result = await stageCandidate({ workspace, outDir })

    expect(result).toEqual({ exists: true, path: stagedPath() })
    expect(fs.readFileSync(stagedPath(), 'utf8')).toBe(
      `<!-- marker -->\n${SECRET_BODY}\n`,
    )
  })

  it('creates the output directory when it is missing', async () => {
    writeCandidate('body\n')
    const nested = path.join(root, 'does', 'not', 'exist')

    const result = await stageCandidate({ workspace, outDir: nested })

    expect(result).toEqual({
      exists: true,
      path: path.join(nested, STAGED_FILE_NAME),
    })
  })

  it('accepts a file of exactly the cap', async () => {
    writeCandidate('a'.repeat(MAX_CANDIDATE_CHARS))

    const result = await stageCandidate({ workspace, outDir })

    expect(result.exists).toBe(true)
    expect(fs.readFileSync(stagedPath(), 'utf8')).toHaveLength(
      MAX_CANDIDATE_CHARS,
    )
  })

  it('counts characters, not bytes, against the cap', async () => {
    // 3 bytes per character: well over the cap in bytes, exactly at it in characters.
    writeCandidate('€'.repeat(MAX_CANDIDATE_CHARS))

    const result = await stageCandidate({ workspace, outDir })

    expect(result.exists).toBe(true)
  })

  it('reports an absent candidate without a rule', async () => {
    const result = await stageCandidate({ workspace, outDir })

    expect(result).toEqual({ exists: false, rule: 'absent' })
    expect(fs.existsSync(stagedPath())).toBe(false)
  })

  it('treats a missing parent directory as absent', async () => {
    fs.mkdirSync(path.join(workspace, '.context'))

    await expectRejected('absent')
  })

  it('removes a stale staged copy when the candidate is rejected', async () => {
    fs.writeFileSync(stagedPath(), 'stale')

    const result = await stageCandidate({ workspace, outDir })

    expect(result.exists).toBe(false)
    expect(fs.existsSync(stagedPath())).toBe(false)
  })

  it('rejects an empty file', async () => {
    writeCandidate('')

    await expectRejected('empty')
  })

  it('rejects a file one character over the cap', async () => {
    writeCandidate('a'.repeat(MAX_CANDIDATE_CHARS + 1))

    await expectRejected('oversize')
  })

  it('rejects a directory at the candidate path', async () => {
    fs.mkdirSync(candidatePath(), { recursive: true })

    await expectRejected('not-a-regular-file')
  })

  it('rejects a symlinked candidate file', async () => {
    const target = path.join(root, 'elsewhere.md')
    fs.writeFileSync(target, SECRET_BODY)
    fs.mkdirSync(path.dirname(candidatePath()), { recursive: true })
    fs.symlinkSync(target, candidatePath())

    await expectRejected('symlink')
  })

  it('rejects a symlinked release-notes directory', async () => {
    const realDir = path.join(root, 'real-release-notes')
    fs.mkdirSync(realDir)
    fs.writeFileSync(path.join(realDir, 'candidate.md'), SECRET_BODY)
    fs.mkdirSync(path.join(workspace, '.context'))
    fs.symlinkSync(realDir, path.join(workspace, '.context', 'release-notes'))

    await expectRejected('symlink')
  })

  it('rejects a symlinked .context directory', async () => {
    const realContext = path.join(root, 'real-context')
    fs.mkdirSync(path.join(realContext, 'release-notes'), { recursive: true })
    fs.writeFileSync(
      path.join(realContext, 'release-notes', 'candidate.md'),
      SECRET_BODY,
    )
    fs.symlinkSync(realContext, path.join(workspace, '.context'))

    await expectRejected('symlink')
  })

  it('rejects a symlinked path that escapes the workspace', async () => {
    const outside = path.join(root, 'outside')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'candidate.md'), SECRET_BODY)
    fs.mkdirSync(path.join(workspace, '.context'))
    fs.symlinkSync(outside, path.join(workspace, '.context', 'release-notes'))

    const result = await stageCandidate({ workspace, outDir })

    expect(result.exists).toBe(false)
    expect(fs.existsSync(stagedPath())).toBe(false)
  })

  it('rejects a parent that is a regular file', async () => {
    fs.mkdirSync(path.join(workspace, '.context'))
    fs.writeFileSync(path.join(workspace, '.context', 'release-notes'), 'x')

    await expectRejected('not-a-regular-file')
  })

  it('still works when the workspace root itself is reached through a symlink', async () => {
    writeCandidate('body\n')
    const alias = path.join(root, 'workspace-alias')
    fs.symlinkSync(workspace, alias)

    const result = await stageCandidate({ workspace: alias, outDir })

    expect(result.exists).toBe(true)
  })
})

describe('runCli stage', () => {
  function env(extra: Record<string, string> = {}): Record<string, string> {
    return { ...extra }
  }

  it('stages a candidate and writes exists and path to GITHUB_OUTPUT', async () => {
    writeCandidate(`${SECRET_BODY}\n`)
    const githubOutput = path.join(root, 'github-output')

    const result = await runCli(
      ['stage', '--workspace', workspace, '--out', outDir],
      env({ GITHUB_OUTPUT: githubOutput }),
    )

    expect(result.exitCode).toBe(0)
    expect(fs.readFileSync(githubOutput, 'utf8')).toBe(
      `exists=true\npath=${stagedPath()}\n`,
    )
    expect(result.stdout + result.stderr).not.toContain(SECRET_BODY)
  })

  it('exits 0 with exists=false for an absent candidate', async () => {
    const githubOutput = path.join(root, 'github-output')

    const result = await runCli(
      ['stage', '--workspace', workspace, '--out', outDir],
      env({ GITHUB_OUTPUT: githubOutput }),
    )

    expect(result.exitCode).toBe(0)
    expect(fs.readFileSync(githubOutput, 'utf8')).toBe(
      'exists=false\nreason=absent\n',
    )
    expect(result.stdout + result.stderr).not.toContain('::warning::')
  })

  it.each([
    ['empty', () => writeCandidate(''), 'empty'],
    [
      'oversize',
      () => writeCandidate(`${SECRET_BODY}${'a'.repeat(MAX_CANDIDATE_CHARS)}`),
      'oversize',
    ],
    [
      'symlink',
      () => {
        const target = path.join(root, 'elsewhere.md')
        fs.writeFileSync(target, SECRET_BODY)
        fs.mkdirSync(path.dirname(candidatePath()), { recursive: true })
        fs.symlinkSync(target, candidatePath())
      },
      'symlink',
    ],
  ])(
    'exits 0 with a content-free warning naming the rule for %s',
    async (_label, arrange, rule) => {
      arrange()
      const githubOutput = path.join(root, 'github-output')

      const result = await runCli(
        ['stage', '--workspace', workspace, '--out', outDir],
        env({ GITHUB_OUTPUT: githubOutput }),
      )

      expect(result.exitCode).toBe(0)
      expect(fs.readFileSync(githubOutput, 'utf8')).toBe(
        `exists=false\nreason=${rule}\n`,
      )
      const log = result.stdout + result.stderr
      expect(log).toContain('::warning::')
      expect(log).toContain(rule)
      expect(log).not.toContain(SECRET_BODY)
      expect(fs.existsSync(stagedPath())).toBe(false)
    },
  )

  it('runs without GITHUB_OUTPUT', async () => {
    writeCandidate('body\n')

    const result = await runCli(
      ['stage', '--workspace', workspace, '--out', outDir],
      env(),
    )

    expect(result.exitCode).toBe(0)
    expect(fs.existsSync(stagedPath())).toBe(true)
  })

  it.each([
    [[]],
    [['bogus']],
    [['validate']],
    [['stage']],
    [['stage', '--workspace', 'only']],
    [['stage', '--out', 'only']],
    [['stage', '--workspace', 'a', '--out', 'b', '--extra']],
  ])('exits non-zero with usage for %j', async (argv) => {
    const result = await runCli(argv, env())

    expect(result.exitCode).not.toBe(0)
    expect(result.stderr).toContain('Usage:')
    expect(result.stderr).toContain('stage')
  })
})

const REPO = 'marcusrbrown/systematic'
const TAG = 'v1.2.3'
const COMPARE_LINK =
  '[v1.2.2...v1.2.3](https://github.com/marcusrbrown/systematic/compare/v1.2.2...v1.2.3)'

/** The skill's render contract: a bucket, the tail section, and the Compare link. */
function body(...parts: string[]): string {
  return `${parts.join('\n\n')}\n`
}

const VALID = body(
  "## What's new",
  '### Bug Fixes',
  'The config command now refuses a symlinked file. ([#1](https://github.com/marcusrbrown/systematic/pull/1))',
  '### Also in this release',
  '- **deps:** Updated `@biomejs/biome` to v2.6.9.',
  '### Compare',
  COMPARE_LINK,
)

function ruleOf(text: string, tag: string | undefined = TAG): string {
  const result = validateCandidateText(text, { repo: REPO, tag })
  return result.ok ? 'ok' : result.rule
}

describe('NARRATIVE_MARKER', () => {
  it('matches the marker the dispatcher and the docs generator check', () => {
    const quoted = `"${NARRATIVE_MARKER}"`
    expect(NARRATIVE_MARKER).toBe("## What's new")
    expect(
      fs.readFileSync(
        path.resolve(process.cwd(), 'scripts/dispatch-release-notes.sh'),
        'utf8',
      ),
    ).toContain(`NARRATIVE_MARKER=${quoted}`)
    expect(
      fs.readFileSync(
        path.resolve(process.cwd(), 'docs/scripts/generate-release-notes.ts'),
        'utf8',
      ),
    ).toContain(`NARRATIVE_MARKER = ${quoted}`)
  })
})

describe('validateCandidateText: accepted shapes', () => {
  it('accepts the full render contract', () => {
    expect(validateCandidateText(VALID, { repo: REPO, tag: TAG })).toEqual({
      ok: true,
    })
  })

  it('accepts the contract without a tag to pin the Compare link to', () => {
    expect(ruleOf(VALID, undefined)).toBe('ok')
  })

  it('accepts the zero-commit shape: a note, then Compare', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          'No commits were found in this range.',
          '### Compare',
          COMPARE_LINK,
        ),
      ),
    ).toBe('ok')
  })

  it('accepts the dependency-only shape: the tail section plus Compare', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          '### Also in this release',
          '- **deps:** Renovate bumps and minor dependency updates.',
          '### Compare',
          COMPARE_LINK,
        ),
      ),
    ).toBe('ok')
  })

  it('accepts every heading in the skill bucket map', () => {
    for (const heading of [
      'Features',
      'Bug Fixes',
      'Build System',
      'Documentation',
      'Tests',
      'Continuous Integration',
      'Styles',
      'Code Refactoring',
      'Performance Improvements',
      'Reverts',
      'Miscellaneous Chores',
    ]) {
      expect(
        ruleOf(
          body(
            "## What's new",
            `### ${heading}`,
            'Something changed.',
            '### Compare',
            COMPARE_LINK,
          ),
        ),
      ).toBe('ok')
    }
  })

  it('accepts the skill special sections next to a bucket', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          '### Breaking Changes',
          'Something changed.',
          '### Features',
          'Added.',
          '### Also in this release',
          '- **deps:** bump.',
          '### Compare',
          COMPARE_LINK,
        ),
      ),
    ).toBe('ok')
  })

  it('accepts the tail section after Compare, as the v2.21.0 anchor has it', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          '### Bug Fixes',
          'Fixed.',
          '### Compare',
          COMPARE_LINK,
          '---',
          '### Also in this release',
          '- **deps:** bump.',
        ),
      ),
    ).toBe('ok')
  })

  it('accepts CRLF line endings, including around fences', () => {
    const text = body(
      "## What's new",
      '### Bug Fixes',
      'Run:\n```bash\nbun test\n```',
      '### Compare',
      COMPARE_LINK,
    ).replaceAll('\n', '\r\n')
    expect(ruleOf(text)).toBe('ok')
  })

  it('accepts scoped npm package names in code spans, mail addresses and profile URLs', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          '### Continuous Integration',
          '- **dev:** update dependency `@types/node` to v24.19.3 and `@biomejs/biome` to 2.6.9.\n- Write to me@example.com or see [a profile](https://medium.com/@someone).',
          '### Compare',
          COMPARE_LINK,
        ),
      ),
    ).toBe('ok')
  })

  it('accepts a fence indented by three spaces', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          '### Bug Fixes',
          'Run:\n   ```bash\n   bun test\n   ```',
          '### Compare',
          COMPARE_LINK,
        ),
      ),
    ).toBe('ok')
  })

  it('accepts a body of exactly the cap', () => {
    const filler = 'a'.repeat(MAX_CANDIDATE_CHARS - VALID.length - 1)
    const text = VALID.replace('The config', `${filler} The config`)
    expect(text).toHaveLength(MAX_CANDIDATE_CHARS)
    expect(ruleOf(text)).toBe('ok')
  })

  it('keeps a real code span after an escaped backslash', () => {
    // `\\` is an escaped backslash, so the backtick after it still opens a span.
    expect(
      ruleOf(
        VALID.replace(
          'The config',
          String.raw`C:\\` + '`@types/node` The config',
        ),
      ),
    ).toBe('ok')
  })

  it('does not count a heading, tag or mention inside code', () => {
    expect(
      ruleOf(
        body(
          "## What's new",
          '### Bug Fixes',
          'The validator rejects `<details>` and `@someone`, and a `### Compare` heading in code.\n\n```html\n<div>@octocat</div>\n### Empty\n```',
          '### Compare',
          COMPARE_LINK,
        ),
      ),
    ).toBe('ok')
  })
})

describe('validateCandidateText: rejected shapes', () => {
  const cases: ReadonlyArray<readonly [ValidateRule, string, string]> = [
    ['empty', 'only whitespace', '  \n\n\t\n'],
    [
      'oversize',
      'one character over the cap',
      VALID.replace(
        'The config',
        `${'a'.repeat(MAX_CANDIDATE_CHARS)} The config`,
      ),
    ],
    [
      'marker-not-first',
      'a heading before the marker',
      `# Release\n\n${VALID}`,
    ],
    ['marker-not-first', 'a leading blank line', `\n${VALID}`],
    [
      'marker-not-first',
      'a marker that is not the whole line',
      VALID.replace("## What's new", "## What's new!"),
    ],
    [
      'marker-not-first',
      'the marker only inside a fence',
      `\`\`\`\n${VALID}\`\`\`\n`,
    ],
    [
      'no-bucket',
      'no heading but Compare and no note',
      body("## What's new", '### Compare', COMPARE_LINK),
    ],
    [
      'no-bucket',
      'a bucket heading that only appears in code',
      body(
        "## What's new",
        '### Compare',
        `${COMPARE_LINK}\n\n\`\`\`md\n### Bug Fixes\nx\n\`\`\``,
      ),
    ],
    [
      'no-bucket',
      'an arbitrary intro with no bucket and no zero-commit note',
      body(
        "## What's new",
        'This release is great and you should read it.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'no-bucket',
      'a Breaking Changes section without a bucket',
      body(
        "## What's new",
        '### Breaking Changes',
        'Something changed.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'unknown-heading',
      'an unrelated level-three heading instead of a bucket',
      body(
        "## What's new",
        '### Random',
        'Some text.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'unknown-heading',
      'an unrelated level-three heading next to a real bucket',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Random',
        'Some text.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'unknown-heading',
      'a bucket heading with different case',
      body(
        "## What's new",
        '### bug fixes',
        'Fixed.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'unknown-heading',
      'an unrelated level-three heading after Compare',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Compare',
        COMPARE_LINK,
        '### Random',
        'Some text.',
      ),
    ],
    [
      'unknown-heading',
      'an unrelated heading beside the zero-commit note',
      body(
        "## What's new",
        'No commits were found in this range.',
        '### Random',
        'Some text.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'compare-missing',
      'no Compare heading',
      body("## What's new", '### Bug Fixes', 'Fixed.'),
    ],
    [
      'compare-missing',
      'a Compare heading without a link',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Compare',
        'See the diff.',
      ),
    ],
    [
      'compare-missing',
      'a compare link to another repository',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Compare',
        '[v1.2.2...v1.2.3](https://github.com/someone-else/systematic/compare/v1.2.2...v1.2.3)',
      ),
    ],
    [
      'compare-missing',
      'a link that is not a compare URL',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Compare',
        '[v1.2.3](https://github.com/marcusrbrown/systematic/releases/tag/v1.2.3)',
      ),
    ],
    [
      'compare-missing',
      'a compare link for another tag',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Compare',
        '[v1.2.1...v1.2.2](https://github.com/marcusrbrown/systematic/compare/v1.2.1...v1.2.2)',
      ),
    ],
    [
      'compare-missing',
      'a Compare heading that only appears in code',
      body(
        "## What's new",
        '### Bug Fixes',
        `Fixed.\n\n\`\`\`md\n### Compare\n${COMPARE_LINK}\n\`\`\``,
      ),
    ],
    [
      'compare-missing',
      'a compare link outside the Compare section',
      body(
        "## What's new",
        '### Bug Fixes',
        `Fixed. ${COMPARE_LINK}`,
        '### Compare',
        'No link here.',
      ),
    ],
    [
      'unbalanced-fence',
      'a fence that never closes',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.\n\n```ts\nconst a = 1',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'unbalanced-fence',
      'a tilde fence that never closes',
      body("## What's new", '### Bug Fixes', 'Fixed.\n\n~~~\ncode') +
        `\n### Compare\n\n${COMPARE_LINK}\n`,
    ],
    [
      'empty-heading',
      'a bucket heading with nothing below it',
      body(
        "## What's new",
        '### Bug Fixes',
        '### Features',
        'Added.',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'empty-heading',
      'a bare hash heading',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '###',
        '### Compare',
        COMPARE_LINK,
      ),
    ],
    [
      'empty-heading',
      'a last heading with nothing below it',
      body(
        "## What's new",
        '### Bug Fixes',
        'Fixed.',
        '### Compare',
        COMPARE_LINK,
        '### Tail',
      ),
    ],
    [
      'raw-html',
      'a details block',
      VALID.replace(
        'The config',
        '<details><summary>x</summary>y</details> The config',
      ),
    ],
    [
      'raw-html',
      'a closing tag',
      VALID.replace('The config', 'x</b> The config'),
    ],
    [
      'raw-html',
      'an HTML comment',
      VALID.replace('The config', '<!-- hi --> The config'),
    ],
    [
      'raw-html',
      'a tag with attributes',
      VALID.replace('The config', '<img src=x onerror=y> The config'),
    ],
    [
      'mention',
      'a user mention',
      VALID.replace('The config', '@octocat The config'),
    ],
    [
      'mention',
      'a mention after punctuation',
      VALID.replace('The config', 'Thanks (@octocat). The config'),
    ],
    [
      'mention',
      'a mention in link text',
      VALID.replace('The config', '[@octocat](https://example.com) The config'),
    ],
    [
      'mention',
      'a team mention in the repository owner organization',
      VALID.replace('The config', '@marcusrbrown/maintainers The config'),
    ],
    [
      'mention',
      'an unquoted scoped package name outside code',
      VALID.replace('The config', 'bump @types/node The config'),
    ],
    [
      'mention',
      'a team mention in another organization',
      VALID.replace('The config', '@other-org/team The config'),
    ],
    [
      'raw-html',
      'raw HTML after a four-space-indented fence opener',
      VALID.replace(
        'The config',
        'Look:\n\n    ```\n<img src=x>\n    ```\nThe config',
      ),
    ],
    [
      'mention',
      'a mention after a four-space-indented fence opener',
      VALID.replace(
        'The config',
        'Look:\n\n    ```\n@someone\n    ```\nThe config',
      ),
    ],
    [
      'raw-html',
      'an escaped backtick pair around a tag',
      VALID.replace('The config', String.raw`\`<img src=x>\`` + ' The config'),
    ],
    [
      'mention',
      'an escaped backtick pair around a mention',
      VALID.replace('The config', String.raw`\`@someone\`` + ' The config'),
    ],
    [
      'mention',
      'an escaped opening backtick before a real closing one',
      VALID.replace('The config', String.raw`\`@someone` + '` The config'),
    ],
    [
      'control-characters',
      'a bell character',
      VALID.replace('The config', 'The\u0007 config'),
    ],
    [
      'control-characters',
      'an ANSI escape',
      VALID.replace('The config', '\u001b[31mThe config'),
    ],
    [
      'control-characters',
      'a NUL',
      VALID.replace('The config', 'The\u0000 config'),
    ],
    [
      'control-characters',
      'a bidi override',
      VALID.replace('The config', '\u202eThe config'),
    ],
    [
      'control-characters',
      'a bidi isolate',
      VALID.replace('The config', '\u2066The config'),
    ],
    [
      'control-characters',
      'a zero-width space',
      VALID.replace('The config', 'The\u200b config'),
    ],
    [
      'control-characters',
      'a byte-order mark',
      VALID.replace('The config', 'The\ufeff config'),
    ],
    [
      'control-characters',
      'a control character inside code',
      VALID.replace('`@biomejs/biome`', '`@biomejs/\u0001biome`'),
    ],
  ]

  it.each(cases)('rejects with %s: %s', (rule, _label, text) => {
    expect(ruleOf(text)).toBe(rule)
  })
})

const BOM = Buffer.from([0xef, 0xbb, 0xbf])

describe('validateCandidateFile: byte-order mark', () => {
  function candidateFile(content: Buffer): string {
    const dir = path.join(root, 'bom-dir')
    fs.mkdirSync(dir)
    const file = path.join(dir, STAGED_FILE_NAME)
    fs.writeFileSync(file, content)
    return file
  }

  it('rejects a BOM-prefixed candidate instead of stripping it', () => {
    const file = candidateFile(Buffer.concat([BOM, Buffer.from(VALID)]))

    expect(validateCandidateFile(file, { repo: REPO, tag: TAG })).toEqual({
      ok: false,
      rule: 'control-characters',
    })
  })

  it('accepts the same text without the BOM', () => {
    const file = candidateFile(Buffer.from(VALID))

    expect(validateCandidateFile(file, { repo: REPO, tag: TAG })).toEqual({
      ok: true,
    })
  })
})

describe('readCandidateBytes', () => {
  const cap = MAX_CANDIDATE_CHARS * 4

  function readFile(content: Buffer): Buffer {
    const file = path.join(root, 'bounded.bin')
    fs.writeFileSync(file, content)
    const fd = fs.openSync(file, fs.constants.O_RDONLY)
    try {
      return readCandidateBytes(fd)
    } finally {
      fs.closeSync(fd)
    }
  }

  it('returns a small file whole', () => {
    expect(readFile(Buffer.from('hello'))).toEqual(Buffer.from('hello'))
  })

  it('returns a file of exactly the cap whole', () => {
    expect(readFile(Buffer.alloc(cap, 0x61))).toHaveLength(cap)
  })

  it('stops one byte past the cap however large the file is', () => {
    // The size check is bypassed here: the descriptor is read directly, as if
    // the file had grown after fstat. Oversize must still show.
    expect(readFile(Buffer.alloc(cap * 3, 0x61))).toHaveLength(cap + 1)
  })
})

describe('runCli validate', () => {
  const env = {}
  let file: string

  beforeEach(() => {
    const dir = path.join(root, 'candidate-dir')
    fs.mkdirSync(dir)
    file = path.join(dir, STAGED_FILE_NAME)
  })

  function validateArgs(extra: readonly string[] = []): string[] {
    return ['validate', '--candidate', file, '--repo', REPO, ...extra]
  }

  it('exits 0 for a valid candidate, with or without a tag', async () => {
    fs.writeFileSync(file, VALID)

    for (const extra of [[], ['--tag', TAG]]) {
      const result = await runCli(validateArgs(extra), env)
      expect(result.exitCode).toBe(0)
      expect(result.stdout + result.stderr).not.toContain('candidate-invalid')
    }
  })

  it('exits non-zero naming only the rule, never the content', async () => {
    fs.writeFileSync(file, VALID.replace('The config', `@${SECRET_BODY} The`))

    const result = await runCli(validateArgs(['--tag', TAG]), env)

    expect(result.exitCode).toBe(1)
    const log = result.stdout + result.stderr
    expect(log).toContain('candidate-invalid: mention')
    expect(log).not.toContain(SECRET_BODY)
  })

  it('pins the Compare link to the tag when one is given', async () => {
    fs.writeFileSync(file, VALID)

    const result = await runCli(validateArgs(['--tag', 'v9.9.9']), env)

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: compare-missing',
    )
  })

  it('rejects an absent file', async () => {
    const result = await runCli(validateArgs(), env)

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: unreadable',
    )
  })

  it('rejects a symlinked candidate', async () => {
    const target = path.join(root, 'elsewhere.md')
    fs.writeFileSync(target, VALID)
    fs.symlinkSync(target, file)

    const result = await runCli(validateArgs(), env)

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: symlink',
    )
  })

  it('rejects a candidate that is not a regular file', async () => {
    fs.mkdirSync(file)

    const result = await runCli(validateArgs(), env)

    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: not-a-regular-file',
    )
  })

  it('rejects a download directory that holds anything besides the candidate', async () => {
    fs.writeFileSync(file, VALID)
    fs.writeFileSync(path.join(path.dirname(file), 'other.txt'), 'x')

    const result = await runCli(validateArgs(), env)

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: unexpected-files',
    )
  })

  it('rejects a file too large to hold the cap without reading it', async () => {
    fs.writeFileSync(file, 'a'.repeat(MAX_CANDIDATE_CHARS * 4 + 1))

    const result = await runCli(validateArgs(), env)

    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: oversize',
    )
  })

  it('rejects a FIFO as not a regular file without blocking on it', async () => {
    execFileSync('mkfifo', [file])

    const result = await runCli(validateArgs(), env)

    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: not-a-regular-file',
    )
  })

  it('rejects bytes that are not UTF-8', async () => {
    fs.writeFileSync(file, Buffer.from([0xff, 0xfe, 0xfd]))

    const result = await runCli(validateArgs(), env)

    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: invalid-utf8',
    )
  })

  it.each([
    [['validate']],
    [['validate', '--repo', REPO]],
    [['validate', '--candidate', 'x']],
    [['validate', '--candidate', 'x', '--repo', 'not-a-repo']],
    [['validate', '--candidate', 'x', '--repo', REPO, '--tag', '1.2.3']],
    [['validate', '--candidate', 'x', '--repo', REPO, '--extra']],
    [['validate', '--candidate', 'x', '--candidate', 'y', '--repo', REPO]],
  ])('exits 2 with usage for %j', async (argv) => {
    const result = await runCli(argv, env)

    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('Usage:')
  })
})

interface GhCall {
  readonly args: readonly string[]
  readonly token: string | undefined
  /** The `--notes-file` path of an edit call, and its content when `gh` ran. */
  readonly notesFile?: { readonly path: string; readonly content: string }
}

/**
 * A scripted `gh`: each call pops the next answer for its subcommand. Anything
 * else fails the test, so an unexpected second edit cannot go unnoticed.
 */
function fakeGh(answers: {
  readonly edit?: { status: number; stdout?: string; stderr?: string }
  readonly view?: ReadonlyArray<{
    status: number
    stdout?: string
    stderr?: string
  }>
}): { gh: GhRunner; calls: GhCall[] } {
  const calls: GhCall[] = []
  const views = [...(answers.view ?? [])]
  const gh: GhRunner = (args, env) => {
    const notesPath = args[args.indexOf('--notes-file') + 1]
    calls.push({
      args,
      token: env.GH_TOKEN,
      ...(args.includes('--notes-file') && notesPath !== undefined
        ? {
            notesFile: {
              path: notesPath,
              content: fs.readFileSync(notesPath, 'utf8'),
            },
          }
        : {}),
    })
    if (args[0] === 'release' && args[1] === 'edit') {
      return {
        status: answers.edit?.status ?? 0,
        stdout: answers.edit?.stdout ?? '',
        stderr: answers.edit?.stderr ?? '',
      }
    }
    if (args[0] === 'release' && args[1] === 'view') {
      const next = views.shift()
      if (!next) throw new Error('unexpected extra gh release view')
      return {
        status: next.status,
        stdout: next.stdout ?? '',
        stderr: next.stderr ?? '',
      }
    }
    throw new Error(`unexpected gh call: ${args.join(' ')}`)
  }
  return { gh, calls }
}

function editCalls(calls: readonly GhCall[]): GhCall[] {
  return calls.filter((call) => call.args[1] === 'edit')
}

describe('runCli apply', () => {
  let file: string
  const env = { GH_TOKEN: 'pat-token' }

  beforeEach(() => {
    const dir = path.join(root, 'candidate-dir')
    fs.mkdirSync(dir)
    file = path.join(dir, STAGED_FILE_NAME)
  })

  function applyArgs(): string[] {
    return ['apply', '--candidate', file, '--tag', TAG, '--repo', REPO]
  }

  it('edits once with the validated text, re-reads, and exits 0 on an exact match', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({ view: [{ status: 0, stdout: VALID }] })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(0)
    const notes = calls[0]?.notesFile
    expect(notes).toBeDefined()
    expect(calls[0]?.args.slice(0, 6)).toEqual([
      'release',
      'edit',
      TAG,
      '-R',
      REPO,
      '--notes-file',
    ])
    expect(calls[0]?.args[6]).toBe(notes?.path)
    expect(calls.map((call) => call.args.slice(0, 2))).toEqual([
      ['release', 'edit'],
      ['release', 'view'],
    ])
    // The text that was validated is the text that was sent, byte for byte.
    expect(notes?.content).toBe(VALID)
    expect(calls.every((call) => call.token === 'pat-token')).toBe(true)
  })

  it('sends gh a private copy of the validated text, not the candidate path, and removes it', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({ view: [{ status: 0, stdout: VALID }] })

    await runCli(applyArgs(), env, { gh })

    const sent = calls[0]?.notesFile?.path
    expect(sent).toBeDefined()
    expect(sent).not.toBe(file)
    expect(fs.existsSync(sent ?? file)).toBe(false)
  })

  it('rejects a byte-order mark before any edit, so the published bytes are the validated ones', async () => {
    fs.writeFileSync(file, Buffer.concat([BOM, Buffer.from(VALID)]))
    const { gh, calls } = fakeGh({})

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: control-characters',
    )
    expect(editCalls(calls)).toHaveLength(0)
    expect(calls).toHaveLength(0)
  })

  it('passes verify when the re-read differs only in line endings and trailing whitespace', async () => {
    fs.writeFileSync(file, VALID)
    const reread = `${VALID.replaceAll('\n', '  \r\n')}\n\n\n`
    const { gh, calls } = fakeGh({ view: [{ status: 0, stdout: reread }] })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(0)
    expect(editCalls(calls)).toHaveLength(1)
  })

  it('still compares leading whitespace and inner whitespace', async () => {
    fs.writeFileSync(file, VALID)
    const { gh } = fakeGh({
      view: [{ status: 0, stdout: VALID.replace('The config', 'The  config') }],
    })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain('verify-mismatch')
  })

  it('fails with verify-mismatch, makes no second edit and echoes no body text', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({
      view: [{ status: 0, stdout: `${NARRATIVE_MARKER}\n\n${SECRET_BODY}\n` }],
    })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    const log = result.stdout + result.stderr
    expect(log).toContain('verify-mismatch')
    expect(log).not.toContain(SECRET_BODY)
    expect(log).not.toContain('The config')
    expect(editCalls(calls)).toHaveLength(1)
    expect(calls).toHaveLength(2)
  })

  it('fails with verify-failed when the re-read fails', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({ view: [{ status: 1 }] })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain('verify-failed')
    expect(editCalls(calls)).toHaveLength(1)
  })

  it('fails with edit-failed and never re-reads when the edit fails', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({ edit: { status: 1, stdout: SECRET_BODY } })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    const log = result.stdout + result.stderr
    expect(log).toContain('edit-failed')
    expect(log).not.toContain(SECRET_BODY)
    expect(calls).toHaveLength(1)
  })

  it.each([
    'gh: HTTP 401: Bad credentials (https://api.github.com/graphql)',
    'HTTP 403: Resource not accessible by personal access token',
    'HTTP 403: Forbidden',
    'Bad credentials',
    'Resource not accessible by integration',
  ])(
    'fails with auth-failed, not edit-failed, for the edit error %j',
    async (stderr) => {
      fs.writeFileSync(file, VALID)
      const hostile = `${stderr}\n::set-output name=x::${SECRET_BODY}\n::error::forged`
      const { gh, calls } = fakeGh({
        edit: { status: 1, stdout: SECRET_BODY, stderr: hostile },
      })

      const result = await runCli(applyArgs(), env, { gh })

      expect(result.exitCode).toBe(1)
      expect(result.stdout).toBe('::error::auth-failed\n')
      expect(result.stderr).toBe('')
      expect(calls).toHaveLength(1)
    },
  )

  it('fails with auth-failed when the re-read hits an authentication failure', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({
      view: [{ status: 1, stderr: 'HTTP 401: Bad credentials' }],
    })

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('::error::auth-failed\n')
    expect(editCalls(calls)).toHaveLength(1)
  })

  it('keeps edit-failed and verify-failed for failures that are not authentication', async () => {
    fs.writeFileSync(file, VALID)
    const edit = fakeGh({
      edit: { status: 1, stderr: 'HTTP 500: Internal Server Error' },
    })
    const view = fakeGh({
      view: [{ status: 1, stderr: 'HTTP 502: Bad Gateway' }],
    })

    const editResult = await runCli(applyArgs(), env, { gh: edit.gh })
    const viewResult = await runCli(applyArgs(), env, { gh: view.gh })

    expect(editResult.stdout).toBe('::error::edit-failed\n')
    expect(viewResult.stdout).toBe('::error::verify-failed\n')
  })

  it('classifies the stderr of the real gh process without echoing it', async () => {
    fs.writeFileSync(file, VALID)
    const bin = path.join(root, 'fake-gh-401.sh')
    fs.writeFileSync(
      bin,
      [
        '#!/bin/sh',
        `echo 'gh: HTTP 401: Bad credentials ${SECRET_BODY}' >&2`,
        'exit 1',
        '',
      ].join('\n'),
      { mode: 0o755 },
    )

    const result = await runCli(applyArgs(), { ...env, GH_BIN: bin })

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('::error::auth-failed\n')
    expect(result.stderr).toBe('')
  })

  it('never calls gh for an invalid candidate', async () => {
    fs.writeFileSync(file, VALID.replace('The config', '@octocat The config'))
    const { gh, calls } = fakeGh({})

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: mention',
    )
    expect(calls).toEqual([])
  })

  it('never calls gh when the candidate is absent', async () => {
    const { gh, calls } = fakeGh({})

    const result = await runCli(applyArgs(), env, { gh })

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: unreadable',
    )
    expect(calls).toEqual([])
  })

  it('holds the candidate to the same tag as the Compare link', async () => {
    fs.writeFileSync(file, VALID)
    const { gh, calls } = fakeGh({})

    const result = await runCli(
      ['apply', '--candidate', file, '--tag', 'v9.9.9', '--repo', REPO],
      env,
      { gh },
    )

    expect(result.exitCode).toBe(1)
    expect(calls).toEqual([])
  })

  it.each([
    [['apply']],
    [['apply', '--candidate', 'x', '--repo', REPO]],
    [['apply', '--candidate', 'x', '--tag', TAG]],
    [['apply', '--candidate', 'x', '--tag', 'nope', '--repo', REPO]],
    [['apply', '--tag', TAG, '--repo', REPO]],
  ])('exits 2 with usage for %j', async (argv) => {
    const { gh, calls } = fakeGh({})

    const result = await runCli(argv, env, { gh })

    expect(result.exitCode).toBe(2)
    expect(result.stderr).toContain('Usage:')
    expect(calls).toEqual([])
  })

  it('runs the program named by GH_BIN when no runner is injected', async () => {
    fs.writeFileSync(file, VALID)
    const log = path.join(root, 'gh-log')
    const sent = path.join(root, 'gh-notes-copy')
    const bin = path.join(root, 'fake-gh.sh')
    fs.writeFileSync(
      bin,
      [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> '${log}'`,
        `if [ "$2" = view ]; then cat '${file}'; fi`,
        `if [ "$2" = edit ]; then cp "$7" '${sent}'; fi`,
        '',
      ].join('\n'),
      { mode: 0o755 },
    )

    const result = await runCli(applyArgs(), { ...env, GH_BIN: bin })

    expect(result.exitCode).toBe(0)
    const lines = fs.readFileSync(log, 'utf8').trim().split('\n')
    expect(lines[0]).toStartWith(`release edit ${TAG} -R ${REPO} --notes-file `)
    expect(lines[0]).not.toEndWith(file)
    expect(lines[1]).toBe(`release view ${TAG} -R ${REPO} --json body -q .body`)
    expect(lines).toHaveLength(2)
    expect(fs.readFileSync(sent, 'utf8')).toBe(VALID)
  })
})

describe('runCli narrated', () => {
  const env = { GH_TOKEN: 'github-token' }
  const args = ['narrated', '--tag', TAG, '--repo', REPO]

  function outputFile(): string {
    return path.join(root, 'github-output')
  }

  it('writes narrated=true when the body starts with the marker', async () => {
    const { gh, calls } = fakeGh({
      view: [{ status: 0, stdout: `${NARRATIVE_MARKER}\n\nText\n` }],
    })

    const result = await runCli(
      args,
      { ...env, GITHUB_OUTPUT: outputFile() },
      { gh },
    )

    expect(result.exitCode).toBe(0)
    expect(fs.readFileSync(outputFile(), 'utf8')).toBe('narrated=true\n')
    expect(calls.map((call) => call.args)).toEqual([
      ['release', 'view', TAG, '-R', REPO, '--json', 'body', '-q', '.body'],
    ])
  })

  it.each([
    ['a raw CHANGELOG entry', '## [1.2.3](https://example.com) (2026-01-01)\n'],
    ['an empty body', '\n'],
    ['a marker that is not first', `intro\n${NARRATIVE_MARKER}\n`],
  ])('writes narrated=false for %s', async (_label, stdout) => {
    const { gh } = fakeGh({ view: [{ status: 0, stdout }] })

    const result = await runCli(
      args,
      { ...env, GITHUB_OUTPUT: outputFile() },
      { gh },
    )

    expect(result.exitCode).toBe(0)
    expect(fs.readFileSync(outputFile(), 'utf8')).toBe('narrated=false\n')
    expect(result.stdout + result.stderr).not.toContain('CHANGELOG')
  })

  it('fails without writing an output when the read fails', async () => {
    const { gh } = fakeGh({ view: [{ status: 1 }] })

    const result = await runCli(
      args,
      { ...env, GITHUB_OUTPUT: outputFile() },
      { gh },
    )

    expect(result.exitCode).toBe(1)
    expect(result.stdout + result.stderr).toContain('narrated-check-failed')
    expect(fs.existsSync(outputFile())).toBe(false)
  })

  it('fails with auth-failed when the read hits an authentication failure', async () => {
    const { gh } = fakeGh({
      view: [{ status: 1, stderr: 'HTTP 403: Resource not accessible' }],
    })

    const result = await runCli(
      args,
      { ...env, GITHUB_OUTPUT: outputFile() },
      { gh },
    )

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe('::error::auth-failed\n')
    expect(fs.existsSync(outputFile())).toBe(false)
  })

  it.each([
    [['narrated']],
    [['narrated', '--tag', TAG]],
    [['narrated', '--tag', 'x', '--repo', REPO]],
  ])('exits 2 with usage for %j', async (argv) => {
    const { gh, calls } = fakeGh({})

    const result = await runCli(argv, env, { gh })

    expect(result.exitCode).toBe(2)
    expect(calls).toEqual([])
  })
})
