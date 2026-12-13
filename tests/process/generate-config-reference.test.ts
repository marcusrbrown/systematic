import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveVersion } from '../../scripts/generate-config-schema.js'

const TEMP_ROOTS: string[] = []

afterAll(() => {
  for (const root of TEMP_ROOTS) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// ═════════════════════════════════════════════════════════════════
// checkConfigReference — write-free drift check (U2)
// ═════════════════════════════════════════════════════════════════

describe('checkConfigReference', () => {
  const START = '{/* SYSTEMATIC:FIELD-REFERENCE:START */}'
  const END = '{/* SYSTEMATIC:FIELD-REFERENCE:END */}'
  const REAL_MDX_PATH = path.resolve(
    import.meta.dir,
    '../../docs/src/content/docs/reference/configuration.mdx',
  )

  type Mod = typeof import('../../docs/scripts/generate-config-reference.js')
  let mod: Mod
  let tmpDir: string
  let errors: string[]
  let originalError: typeof console.error
  let realMdxBefore: Buffer

  beforeAll(async () => {
    mod = await import('../../docs/scripts/generate-config-reference.js')
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-config-ref-'))
    TEMP_ROOTS.push(tmpDir)
    realMdxBefore = fs.readFileSync(REAL_MDX_PATH)
    originalError = console.error
  })

  beforeEach(() => {
    errors = []
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '))
    }
  })

  afterEach(() => {
    console.error = originalError
  })

  afterAll(() => {
    // No test may write the committed file.
    expect(fs.readFileSync(REAL_MDX_PATH).equals(realMdxBefore)).toBe(true)
  })

  /** Temp mdx whose marker region is freshly generated at 2.11.0. */
  async function freshMdx(name: string, content?: string): Promise<string> {
    const p = path.join(tmpDir, name)
    fs.writeFileSync(
      p,
      content ?? `prose before\n${START}\nstale\n${END}\nprose after\n`,
      'utf-8',
    )
    expect(await mod.execMain('2.11.0', p)).toBe(0)
    return p
  }

  /** Snapshot content + mtime so we can prove a path did not write. */
  function snapshot(p: string): { content: string; mtimeMs: number } {
    return {
      content: fs.readFileSync(p, 'utf-8'),
      mtimeMs: fs.statSync(p).mtimeMs,
    }
  }

  function expectUntouched(p: string, before: ReturnType<typeof snapshot>) {
    const after = snapshot(p)
    expect(after.content).toBe(before.content)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  }

  test('unresolved version fails with its own message and writes nothing', async () => {
    const p = await freshMdx('no-version.mdx')
    const before = snapshot(p)
    // A directory with no git history and no package.json resolves nothing.
    const emptyRoot = fs.mkdtempSync(path.join(tmpDir, 'empty-root-'))
    const unresolved = (): string => {
      resolveVersion(null, emptyRoot)
      return ''
    }
    expect(mod.checkConfigReference(undefined, p, unresolved)).toBe(1)
    const msg = errors.join('\n')
    expect(msg).toContain('version unresolved')
    expect(msg).toContain('No resolvable version')
    expect(msg).not.toContain('drift')
    expectUntouched(p, before)
  })

  test('the real CLI in --check mode exits 0 against the repo and writes nothing', () => {
    // The generator uses only the major version (the schema URL). Pass the
    // major the committed file already carries, so the test does not depend on
    // git tags, which CI's Test job does not fetch.
    const major = /schemas\/v(\d+)\/systematic-config\.schema\.json/.exec(
      realMdxBefore.toString('utf8'),
    )?.[1]
    if (major === undefined) {
      throw new Error(`no schema URL with a major version in ${REAL_MDX_PATH}`)
    }
    const result = spawnSync(
      process.execPath,
      [
        'docs/scripts/generate-config-reference.ts',
        '--check',
        '--version',
        `${major}.0.0`,
      ],
      { cwd: path.resolve(import.meta.dir, '../..'), encoding: 'utf8' },
    )
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('is up to date')
    expect(fs.readFileSync(REAL_MDX_PATH).equals(realMdxBefore)).toBe(true)
  })
})
