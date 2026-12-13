import { afterEach, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { buildGatedReleaseConfig } from '../../scripts/release/gated-config.ts'
import { dryRunRelease } from '../../scripts/release/preview.ts'
import {
  RELEASERC,
  REPO_ROOT,
  releasercYaml,
} from '../helpers/release-gated-config-shared.js'

const GATED_CONFIG_SCRIPT = path.join(
  REPO_ROOT,
  'scripts/release/gated-config.ts',
)
const TEST_TIMEOUT_MS = 30_000

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
    },
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout.trim()
}

/** Throwaway repo: initial commit tagged v1.0.0, then one fix commit. */
function createFixture(): string {
  const dir = makeTempDir('gated-config-fixture-')
  git(dir, 'init', '-b', 'main')
  git(dir, 'config', 'user.name', 'Fixture')
  git(dir, 'config', 'user.email', 'fixture@example.com')
  git(dir, 'config', 'commit.gpgsign', 'false')
  git(dir, 'commit', '--allow-empty', '-m', 'chore: initial commit')
  git(dir, 'tag', 'v1.0.0')
  git(dir, 'commit', '--allow-empty', '-m', 'fix: repair the thing')
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('gated config with real semantic-release core', () => {
  const NOTES =
    '## 1.0.1 (2026-01-01)\n\n### Bug Fixes\n\n* approved notes body\n'

  function gatedOptions(
    notesPath: string,
    version: string,
  ): Record<string, unknown> {
    const config = buildGatedReleaseConfig({
      releasercYaml,
      notesPath,
      version,
    }) as Record<string, unknown> & { plugins: unknown[] }
    // npm and github need credentials; keep only analyzer + exec.
    return { ...config, plugins: config.plugins.slice(0, 2) }
  }

  test(
    'exec generateNotesCmd output is used verbatim as the release notes',
    async () => {
      const dir = createFixture()
      const notesPath = path.join(makeTempDir('gated-config-notes-'), 'n.md')
      fs.writeFileSync(notesPath, NOTES)

      const result = await dryRunRelease({
        cwd: dir,
        targetSha: 'HEAD',
        options: gatedOptions(notesPath, '1.0.1'),
      })

      expect(result).not.toBe(false)
      if (!result) return
      expect(result.nextRelease.version).toBe('1.0.1')
      expect(result.nextRelease.notes?.trim()).toBe(NOTES.trim())
    },
    TEST_TIMEOUT_MS,
  )

  test(
    'verifyReleaseCmd fails the run when the computed version differs',
    async () => {
      const dir = createFixture()
      const notesPath = path.join(makeTempDir('gated-config-notes-'), 'n.md')
      fs.writeFileSync(notesPath, NOTES)

      const error = await dryRunRelease({
        cwd: dir,
        targetSha: 'HEAD',
        options: gatedOptions(notesPath, '1.0.2'),
      }).then(
        () => null,
        (caught: unknown) => caught,
      )

      expect(error).not.toBeNull()
      const codes = ((error as { errors?: unknown[] }).errors ?? []).map(
        (e) => (e as { code?: unknown }).code,
      )
      expect(codes).toContain('EVERIFYRELEASE')
    },
    TEST_TIMEOUT_MS,
  )
})

describe('gated-config CLI', () => {
  test('writes JSON that round-trips to the same object', () => {
    const outDir = makeTempDir('gated-config-cli-')
    const out = path.join(outDir, 'nested', '.releaserc.json')

    const result = spawnSync(
      'bun',
      [
        GATED_CONFIG_SCRIPT,
        '--releaserc',
        RELEASERC,
        '--notes',
        'release-notes/notes.md',
        '--version',
        '3.22.0',
        '--out',
        out,
      ],
      { encoding: 'utf8' },
    )

    expect(result.status).toBe(0)
    const written = fs.readFileSync(out, 'utf8')
    expect(written.endsWith('\n')).toBe(true)
    expect(JSON.parse(written)).toEqual(
      buildGatedReleaseConfig({
        releasercYaml,
        notesPath: 'release-notes/notes.md',
        version: '3.22.0',
      }),
    )
  })

  test('exits non-zero on an unsafe version', () => {
    const out = path.join(makeTempDir('gated-config-cli-'), 'out.json')
    const result = spawnSync(
      'bun',
      [
        GATED_CONFIG_SCRIPT,
        '--releaserc',
        RELEASERC,
        '--notes',
        'n.md',
        '--version',
        '3.22.0; rm -rf /',
        '--out',
        out,
      ],
      { encoding: 'utf8' },
    )

    expect(result.status).not.toBe(0)
    expect(fs.existsSync(out)).toBe(false)
  })
})
