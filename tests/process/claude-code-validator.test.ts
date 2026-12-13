import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildValidatorBundle } from '../../scripts/build-claude-code-plugin.js'
import {
  artifactPath,
  CONFORMING_FIXTURE,
  ROOT_DIR,
} from '../helpers/claude-code-validator-shared.js'
import { NODE_BIN } from '../helpers/real-node.js'

describe('Claude Code bundled validator entry', () => {
  it('the built bundle prints the same shape from a directory outside the repository', async () => {
    const bundle = await buildValidatorBundle(ROOT_DIR)
    const foreign = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'claude-code-foreign-')),
    )
    try {
      const bin = path.join(foreign, 'validator.mjs')
      fs.writeFileSync(bin, bundle)
      const target = artifactPath(foreign)
      const artifact = JSON.parse(
        fs.readFileSync(CONFORMING_FIXTURE, 'utf8'),
      ) as Record<string, unknown>
      for (const key of Object.keys(artifact).slice(0, 10)) {
        artifact[key] = { VALUE_CANARY: 'VALUE_CANARY' }
      }
      fs.writeFileSync(target, JSON.stringify(artifact))

      const result = spawnSync(
        'node',
        [bin, '.context/systematic/ce-review/review-summary.json'],
        { cwd: foreign, encoding: 'utf8', timeout: 30_000 },
      )

      expect(result.status).toBe(1)
      const lines = (result.stderr ?? '').trimEnd().split('\n')
      const count = Number(
        /^Review artifact failed schema validation: (\d+) issue\(s\)$/.exec(
          lines[0] ?? '',
        )?.[1],
      )
      const more = Number(/^… and (\d+) more$/.exec(lines[10] ?? '')?.[1])
      expect(count).toBe(8 + more)
      expect(lines.slice(2, 10)).toHaveLength(8)
      expect(lines[10]).toMatch(/^… and \d+ more$/)
      expect(result.stderr).not.toContain('CANARY')
    } finally {
      fs.rmSync(foreign, { recursive: true, force: true })
    }
  }, 60_000)
})

describe('Claude Code bundled validator entry guard', () => {
  it('runs when the built bundle is reached through a symlink or a relative path, and only then', async () => {
    const bundle = await buildValidatorBundle(ROOT_DIR)
    const foreign = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'claude-code-guard-')),
    )
    try {
      const bin = path.join(foreign, 'validator.mjs')
      fs.writeFileSync(bin, bundle)
      const link = path.join(foreign, 'linked-validator.mjs')
      fs.symlinkSync(bin, link)
      const target = artifactPath(foreign)
      fs.writeFileSync(target, JSON.stringify({ legacy: true }))
      const artifact = '.context/systematic/ce-review/review-summary.json'

      // A legacy artifact exits 3, which only the validator itself produces.
      for (const entry of [link, './validator.mjs', bin]) {
        const result = spawnSync(NODE_BIN, [entry, artifact], {
          cwd: foreign,
          encoding: 'utf8',
          timeout: 30_000,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        expect(result.status).toBe(3)
        expect(result.stderr).toBe(
          'Legacy review artifact: no schema_version field\n',
        )
      }

      // Imported rather than run, the bundle does nothing.
      const importer = path.join(foreign, 'importer.mjs')
      fs.writeFileSync(
        importer,
        `await import('./validator.mjs')\nconsole.log('imported')\n`,
      )
      const imported = spawnSync(NODE_BIN, [importer, artifact], {
        cwd: foreign,
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      expect(imported.status).toBe(0)
      expect(imported.stdout).toBe('imported\n')
      expect(imported.stderr).toBe('')
    } finally {
      fs.rmSync(foreign, { recursive: true, force: true })
    }
  }, 60_000)

  it('does not run a second validator inside the committed ce-review bundle', () => {
    // `ce-review-validator.ts` imports `runClaudeCodeValidator`, so a guard
    // inside `claude-code-validator.ts` would fire in that bundle too. With no
    // arguments the ce-review entry prints its own one-line usage; a second
    // run would add the `validate-review-artifact` usage line.
    const result = spawnSync(
      NODE_BIN,
      [path.join(ROOT_DIR, 'skills/ce-review/scripts/validate-review.mjs')],
      {
        cwd: os.tmpdir(),
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    expect(result.status).toBe(2)
    expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
    expect(result.stderr).toContain('node validate-review.mjs')
    expect(result.stderr).not.toContain('systematic validate-review-artifact')
  })
})
