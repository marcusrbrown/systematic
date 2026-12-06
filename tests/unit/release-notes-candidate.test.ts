import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CANDIDATE_RELATIVE_PATH,
  MAX_CANDIDATE_CHARS,
  runCli,
  STAGED_FILE_NAME,
  type StageRule,
  stageCandidate,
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
