import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { SKILLS_DIR } from '../helpers/skill-script-invocation-shared.js'

describe('ce:review validator shim invocation', () => {
  const PIPELINE = fs
    .readFileSync(
      path.join(SKILLS_DIR, 'ce-review/references/pipeline-invocation.md'),
      'utf8',
    )
    .replace(/\r\n?/g, '\n')

  // The `systematic_skill` tool prints `Base directory for this skill:` as a
  // percent-encoded file URL, and the skill loader prints a plain path. These
  // run the prose's own check and conversion in a real shell, with a
  // decoy helper in the working directory.
  describe('SKILL_DIR recovery in a shell', () => {
    const SHIM = path.resolve(
      import.meta.dirname,
      '../../skills/ce-review/scripts/validate-review.mjs',
    )
    // The check as the pipeline reference prints it, so a change there is run.
    const PROSE_GUARD = /^\[ "\$\{SKILL_DIR#\/\}".*exit 2; \};$/m.exec(
      PIPELINE,
    )?.[0]
    const CONVERT = /^node -e '[^']+' "<the file:\/\/ value>"$/m.exec(
      PIPELINE,
    )?.[0]

    function setup() {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-dir-recovery-'))
      const skillDir = path.join(root, 'installed skills', 'ce-review')
      fs.mkdirSync(path.join(skillDir, 'scripts'), { recursive: true })
      fs.copyFileSync(SHIM, path.join(skillDir, 'scripts/validate-review.mjs'))
      const checkout = path.join(root, 'checkout')
      const decoy = path.join(checkout, 'skills/ce-review/scripts')
      fs.mkdirSync(decoy, { recursive: true })
      fs.writeFileSync(path.join(decoy, 'validate-review.mjs'), 'decoy')
      const nodeDir = path.dirname(
        spawnSync('node', ['-p', 'process.execPath'], {
          encoding: 'utf8',
        }).stdout.trim(),
      )
      const env = { PATH: `${nodeDir}:/usr/bin:/bin`, HOME: root }
      return { root, skillDir, checkout, env }
    }

    function sh(script: string, cwd: string, env: Record<string, string>) {
      const r = spawnSync('bash', ['-c', script], {
        cwd,
        env,
        encoding: 'utf8',
        timeout: 30_000,
      })
      return { status: r.status, stdout: r.stdout, stderr: r.stderr }
    }

    test('a file: URL with an encoded space converts to the installed path and the helper runs', () => {
      const { root, skillDir, checkout, env } = setup()
      try {
        const url = `${pathToFileURL(skillDir).href}/`
        expect(url).toContain('%20')

        const convert = (CONVERT ?? '').replace('<the file:// value>', url)
        const converted = sh(convert, checkout, env)
        expect(converted.stdout).toBe(`${skillDir}/`)

        // As the agent runs it: the converted path in the anchor, then the
        // check, then the helper on its own stdin.
        const script = `SKILL_DIR="${converted.stdout}";\n${PROSE_GUARD}\nnode "$SKILL_DIR/scripts/validate-review.mjs" prepare <<<'{}'`
        const run = sh(script, checkout, env)
        expect(run.stderr).toContain('prepare rejected the aggregate envelope')
        expect(run.status).toBe(1)
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    test('the loader value as printed, a file: URL, fails the check with exit 2', () => {
      const { root, skillDir, checkout, env } = setup()
      try {
        const url = `${pathToFileURL(skillDir).href}/`
        const run = sh(
          `SKILL_DIR="${url}";\n${PROSE_GUARD}\necho reached-helper`,
          checkout,
          env,
        )
        expect(run.status).toBe(2)
        expect(run.stderr).toContain(
          'ERROR: SKILL_DIR is not the skill directory',
        )
        expect(run.stdout).not.toContain('reached-helper')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    test('a relative value is rejected even when the checkout holds a helper at that path', () => {
      const { root, checkout, env } = setup()
      try {
        expect(
          fs.existsSync(
            path.join(checkout, 'skills/ce-review/scripts/validate-review.mjs'),
          ),
        ).toBe(true)
        const run = sh(
          `SKILL_DIR="skills/ce-review";\n${PROSE_GUARD}\necho reached-helper`,
          checkout,
          env,
        )
        expect(run.status).toBe(2)
        expect(run.stdout).not.toContain('reached-helper')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    test('an absolute directory with no helper in it fails the file check with exit 2', () => {
      const { root, checkout, env } = setup()
      try {
        const empty = path.join(root, 'empty skill dir')
        fs.mkdirSync(empty)
        expect(path.isAbsolute(empty)).toBe(true)
        const run = sh(
          `SKILL_DIR="${empty}";\n${PROSE_GUARD}\necho reached-helper`,
          checkout,
          env,
        )
        expect(run.status).toBe(2)
        expect(run.stderr).toContain(
          'ERROR: SKILL_DIR is not the skill directory',
        )
        expect(run.stdout).not.toContain('reached-helper')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    test('an empty value is rejected', () => {
      const { root, checkout, env } = setup()
      try {
        const run = sh(
          `SKILL_DIR="";\n${PROSE_GUARD}\necho reached-helper`,
          checkout,
          env,
        )
        expect(run.status).toBe(2)
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
  })
})
