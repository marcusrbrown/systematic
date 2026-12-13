/**
 * Tests for scripts/generate-pi-subagents-personas.ts (Unit 1).
 *
 * Test-first: this file was written BEFORE the implementation. These tests
 * define the contract; the implementation must satisfy them.
 *
 * Coverage:
 *   - Happy path (golden fixture): representative self-contained persona
 *   - Byte-stable no-op: persona with no incompatible constructs
 *   - False-positive prose: "task" / "delegate" in prose is NOT stripped
 *   - Critical exclusion: orchestration-assumption persona is excluded
 *   - Unsafe name sanitization (including empty-result guard)
 *   - Fold collision refusal
 *   - Missing / empty frontmatter name
 *   - Manifest status / reasons / hashes
 *   - Drift check (unit-level): matching → ok; perturbed → stale named; new critical → not ok
 *   - CLI --check integration: matching fixture → exit 0; stale → exit 1 naming file; new critical → exit 1
 *   - Import side-effect guard: importing the module writes nothing
 */

import { afterAll, describe, expect, test } from 'bun:test'

import * as fs from 'node:fs'

import * as path from 'node:path'

import { REPO_ROOT } from '../helpers/generate-pi-subagents-personas-shared.js'

// ---------------------------------------------------------------------------
// Temp dir helpers
// ---------------------------------------------------------------------------

const TEMP_ROOTS: string[] = []

afterAll(() => {
  for (const root of TEMP_ROOTS) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// ---------------------------------------------------------------------------
// CLI --check integration (subprocess, committed fixtures)
//
// The generator uses tests/fixtures/pi-subagents-personas/ as its committed
// fixture directory (source-side drift gate, analogous to registry --check).
// Running `bun scripts/generate-pi-subagents-personas.ts` (no flags) writes
// the fixture dir. `--check` regenerates in-memory and compares against it.
// ---------------------------------------------------------------------------

describe('CLI --check integration', () => {
  const GENERATOR = path.join(
    REPO_ROOT,
    'scripts',
    'generate-pi-subagents-personas.ts',
  )
  const FIXTURE_DIR = path.join(
    REPO_ROOT,
    'tests',
    'fixtures',
    'pi-subagents-personas',
  )

  test('--check exits 0 when committed fixtures match generated output', () => {
    // The committed fixture directory must exist and contain up-to-date files.
    // This is the source-side drift gate equivalent to registry --check.
    expect(fs.existsSync(FIXTURE_DIR)).toBe(true)

    const result = Bun.spawnSync(['bun', GENERATOR, '--check'], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const stderr = result.stderr.toString()
    if (result.exitCode !== 0) {
      throw new Error(
        `--check failed unexpectedly.\nstdout: ${result.stdout.toString()}\nstderr: ${stderr}`,
      )
    }
    expect(result.exitCode).toBe(0)
    expect(stderr).toBe('')
  })

  test('--check exits 1 naming the stale file when a fixture file is perturbed', () => {
    expect(fs.existsSync(FIXTURE_DIR)).toBe(true)

    const files = fs.readdirSync(FIXTURE_DIR).filter((f) => f.endsWith('.md'))
    expect(files.length).toBeGreaterThan(0)

    // Perturb the first file in the real fixture dir, run --check, then restore.
    const firstFile = files[0]
    if (firstFile === undefined) throw new Error('No fixture .md files found')
    const target = path.join(FIXTURE_DIR, firstFile)
    const original = fs.readFileSync(target, 'utf-8')
    try {
      fs.writeFileSync(target, `${original}\n<!-- perturbed -->`, 'utf-8')

      const result = Bun.spawnSync(['bun', GENERATOR, '--check'], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(result.exitCode).toBe(1)
      // stderr must name the stale file
      const stderr = result.stderr.toString()
      expect(stderr).toContain(firstFile)
    } finally {
      fs.writeFileSync(target, original, 'utf-8')
    }
  })
})
