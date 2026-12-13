import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  runCli,
  STAGED_FILE_NAME,
} from '../../scripts/release-notes-candidate.ts'
import {
  REPO,
  SECRET_BODY,
  TAG,
  VALID,
} from '../helpers/release-notes-candidate-shared.js'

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

  it('rejects a FIFO as not a regular file without blocking on it', async () => {
    execFileSync('mkfifo', [file])

    const result = await runCli(validateArgs(), env)

    expect(result.stdout + result.stderr).toContain(
      'candidate-invalid: not-a-regular-file',
    )
  })
})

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
