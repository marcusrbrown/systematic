/**
 * `systematic validate-review <phase>` as the published bin runs it.
 *
 * The bin is the fallback for a mistyped `SKILL_DIR`, so it must work from any
 * working directory with only its own install: `node dist/cli.js`, the shim at
 * `skills/ce-review/scripts/validate-review.mjs` beside `dist/`. These tests
 * build the CLI with the package's own build flags into a temp package layout
 * and run it with Node from an unrelated directory.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildScreenReturn } from './review-run-fixtures.js'

const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const SHIM_RELATIVE = 'skills/ce-review/scripts/validate-review.mjs'

let root: string
let packageRoot: string
let cwd: string

function runBin(args: string[], input = '') {
  const result = spawnSync(
    'node',
    [path.join(packageRoot, 'dist/cli.js'), 'validate-review', ...args],
    { cwd, encoding: 'utf8', input, timeout: 30_000 },
  )
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

const SCREEN = ['screen', '--reviewer', 'correctness', '--harness', 'opencode']

beforeAll(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'validate-review-bin-'))
  packageRoot = path.join(root, 'package')
  cwd = path.join(root, 'unrelated-cwd')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(path.join(packageRoot, 'skills/ce-review/scripts'), {
    recursive: true,
  })
  fs.copyFileSync(
    path.join(REPO_ROOT, 'package.json'),
    path.join(packageRoot, 'package.json'),
  )
  fs.copyFileSync(
    path.join(REPO_ROOT, SHIM_RELATIVE),
    path.join(packageRoot, SHIM_RELATIVE),
  )
  fs.symlinkSync(
    path.join(REPO_ROOT, 'node_modules'),
    path.join(packageRoot, 'node_modules'),
  )

  // The flags of the `build` script in package.json, for the CLI entry only.
  const build = spawnSync(
    'bun',
    [
      'build',
      path.join(REPO_ROOT, 'src/cli.ts'),
      '--outdir',
      path.join(packageRoot, 'dist'),
      '--target',
      'bun',
      '--splitting',
      '--external',
      '@opencode-ai/plugin',
      '--external',
      '@opencode/plugin',
      '--external',
      'js-yaml',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 120_000 },
  )
  if (build.status !== 0) {
    throw new Error(`bun build failed: ${build.stderr || build.stdout}`)
  }
}, 150_000)

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

describe('built cli: validate-review', () => {
  test('the built CLI still runs its other commands (the shim does not run itself on import)', () => {
    const result = spawnSync(
      'node',
      [path.join(packageRoot, 'dist/cli.js'), 'version'],
      { cwd, encoding: 'utf8' },
    )
    expect(result.status).toBe(0)
    expect(result.stdout).toMatch(/^systematic v/)
  })

  test('a valid payload is admitted with exit 0', () => {
    const payload = buildScreenReturn({
      reviewer: 'correctness',
      findings: [{ file: 'src/a.ts' }],
    })
    const result = runBin(SCREEN, JSON.stringify(payload))
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      dispatch_outcome: 'findings',
    })
  })

  test('a malformed payload exits 1 with the rejection JSON on stdout', () => {
    const result = runBin(SCREEN, '{not json')
    expect(result.status).toBe(1)
    const output = JSON.parse(result.stdout) as Record<string, unknown>
    expect(output).toHaveProperty('rejection')
    expect(output).toHaveProperty('screen')
  })

  test('a missing shim exits 2 with a launch diagnostic and no rejection JSON', () => {
    const shim = path.join(packageRoot, SHIM_RELATIVE)
    const moved = `${shim}.moved`
    fs.renameSync(shim, moved)
    try {
      const result = runBin(SCREEN, '{}')
      expect(result.status).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain(
        'the validator helper is missing or unreadable',
      )
    } finally {
      fs.renameSync(moved, shim)
    }
  })

  test('a directory in place of the shim exits 2 as well', () => {
    const shim = path.join(packageRoot, SHIM_RELATIVE)
    const moved = `${shim}.moved`
    fs.renameSync(shim, moved)
    fs.mkdirSync(shim)
    try {
      expect(runBin(SCREEN, '{}').status).toBe(2)
    } finally {
      fs.rmdirSync(shim)
      fs.renameSync(moved, shim)
    }
  })
})
