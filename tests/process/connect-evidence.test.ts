import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'

import fs from 'node:fs'
import path from 'node:path'
import {
  buildGitArgv,
  checkCitation,
  GIT_HARDENING_ARGS,
  inventoryProject,
  readContainedFile,
  runGit,
} from '../../src/lib/connect-evidence.js'
import { sha256 } from '../helpers/connect-evidence-shared.js'
import { cleanupTempDirs, git, makeDir } from '../unit/git-worktree-fixtures'

afterEach(cleanupTempDirs)

/** A repository whose files are all tracked (force-added, so ignore rules do not hide them). */
function createProject(files: Record<string, string>): string {
  const work = makeDir('connect-evidence-')
  git(work, ['init', '-q', '-b', 'main'])
  // No background maintenance: it would write into .git while a test snapshots it.
  git(work, ['config', 'gc.auto', '0'])
  git(work, ['config', 'maintenance.auto', 'false'])
  addFiles(work, files)
  git(work, ['commit', '-q', '-m', 'base', '--no-verify', '--allow-empty'])
  return work
}

function addFiles(work: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(work, rel)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
    git(work, ['add', '-f', '--', `:(literal)${rel}`])
  }
}

function listPaths(result: ReturnType<typeof inventoryProject>): string[] {
  if (result.status !== 'ok') throw new Error(`inventory ${result.status}`)
  return result.files.map((file) => file.path)
}

function snapshotTree(dir: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile())
        out[path.relative(dir, full)] = sha256(fs.readFileSync(full))
      else out[path.relative(dir, full)] = 'non-file'
    }
  }
  walk(dir)
  return out
}

describe('git boundary', () => {
  it('puts -- before path arguments, so a name that starts with - is a path', () => {
    expect(buildGitArgv('ls-files', ['-z'], ['-dash.json', 'b'])).toEqual([
      ...GIT_HARDENING_ARGS,
      'ls-files',
      '-z',
      '--',
      '-dash.json',
      'b',
    ])
    const work = createProject({
      '-dash.json': '{}\n',
      'docs/solutions/new\nline.md': '# nl\n',
      'other.json': '{}\n',
    })
    const run = runGit(work, 'ls-files', ['-z', '--cached'], {
      paths: ['-dash.json', 'docs/solutions/new\nline.md'],
    })
    if (run.status !== 'ok') throw new Error(run.status)
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString().split('\0').filter(Boolean)).toEqual([
      '-dash.json',
      'docs/solutions/new\nline.md',
    ])
  })

  it('refuses every other subcommand without spawning git', () => {
    const work = createProject({ 'a.json': '{}\n' })
    for (const subcommand of [
      'status',
      'diff',
      'log',
      'config',
      'fetch',
      '-c',
      '',
    ]) {
      const result = runGit(work, subcommand, [])
      expect(result.status).toBe('refused')
    }
  })

  it('is not redirected by GIT_DIR in the calling process', () => {
    const work = createProject({ 'a.json': '{}\n' })
    const decoy = createProject({ 'decoy.json': '{}\n' })
    const saved = process.env.GIT_DIR
    process.env.GIT_DIR = path.join(decoy, '.git')
    try {
      expect(listPaths(inventoryProject(work))).toEqual(['a.json'])
    } finally {
      if (saved === undefined) delete process.env.GIT_DIR
      else process.env.GIT_DIR = saved
    }
  })

  describe('fsmonitor hook (negative control)', () => {
    function plantHook(work: string): string {
      const dir = makeDir('connect-hook-')
      const marker = path.join(dir, 'fired')
      const hook = path.join(dir, 'hook.sh')
      fs.writeFileSync(
        hook,
        `#!/bin/sh\necho fired >> "${marker}"\nprintf '\\0'\n`,
        {
          mode: 0o755,
        },
      )
      git(work, ['config', 'core.fsmonitor', hook])
      return marker
    }

    function rawGit(work: string, args: readonly string[]): number {
      return (
        spawnSync('git', [...args], {
          cwd: work,
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '',
            HOME: makeDir('connect-hook-home-'),
            GIT_CONFIG_NOSYSTEM: '1',
          },
        }).status ?? -1
      )
    }

    it('fires under an unhardened git status, which is what the hardening prevents', () => {
      const work = createProject({ 'a.json': '{}\n' })
      const marker = plantHook(work)
      expect(rawGit(work, ['status'])).toBe(0)
      expect(fs.existsSync(marker)).toBe(true)
    })

    it('does not fire under the hardening flags, even for status', () => {
      const work = createProject({ 'a.json': '{}\n' })
      const marker = plantHook(work)
      expect(rawGit(work, [...GIT_HARDENING_ARGS, 'status'])).toBe(0)
      expect(fs.existsSync(marker)).toBe(false)
    })

    it('does not fire for the inventory or any allowed subcommand, and leaves .git unchanged', () => {
      const work = createProject({
        'docs/solutions/a.md': 'learning\n',
        'src/a.ts': 'export const a = 1\n',
      })
      const marker = plantHook(work)
      const before = snapshotTree(path.join(work, '.git'))
      expect(inventoryProject(work).status).toBe('ok')
      const listing = runGit(work, 'ls-files', ['-z', '--cached', '--stage'])
      expect(listing.status).toBe('ok')
      expect(
        runGit(work, 'check-ignore', ['-z', '--', 'src/a.ts']).status,
      ).toBe('ok')
      const sha = git(work, ['rev-parse', 'HEAD:src/a.ts'])
      expect(runGit(work, 'cat-file', ['-t', sha]).status).toBe('ok')
      expect(fs.existsSync(marker)).toBe(false)
      expect(snapshotTree(path.join(work, '.git'))).toEqual(before)
    })
  })

  it('reports git as unavailable instead of throwing', () => {
    const work = createProject({ 'a.json': '{}\n' })
    const result = inventoryProject(work, { gitBinary: '/nonexistent/git' })
    expect(result).toEqual({ status: 'failed', reason: 'git-unavailable' })
  })

  it('fails when the listing is larger than the listing cap', () => {
    const work = createProject({ 'a.json': '{}\n', 'b.json': '{}\n' })
    const result = inventoryProject(work, { bounds: { maxListingBytes: 8 } })
    expect(result).toEqual({ status: 'failed', reason: 'listing-too-large' })
  })
})

describe('inventoryProject: identity', () => {
  it('reads a main checkout and returns its realpath', () => {
    const work = createProject({ 'a.json': '{}\n' })
    const result = inventoryProject(work)
    expect(result.status).toBe('ok')
    if (result.status === 'ok')
      expect(result.mainRoot).toBe(fs.realpathSync(work))
  })

  it('refuses a subdirectory, a linked worktree and a stale path, reusing the allow-entry reasons', () => {
    const work = createProject({ 'sub/a.json': '{}\n' })
    expect(inventoryProject(path.join(work, 'sub'))).toEqual({
      status: 'unmatched',
      reason: 'not-main-root',
    })
    const linked = path.join(makeDir('connect-wt-'), 'wt')
    git(work, ['worktree', 'add', '-q', '-b', 'other', linked])
    expect(inventoryProject(linked)).toEqual({
      status: 'unmatched',
      reason: 'not-main-root',
    })
    expect(inventoryProject(path.join(work, 'missing'))).toEqual({
      status: 'unmatched',
      reason: 'stale',
    })
  })
})

describe('inventoryProject: eligibility', () => {
  it('lists tracked corpus, workflow, config and code files with role, size and hash', () => {
    const files = {
      'docs/solutions/best-practices/x.md': '# x\n',
      'docs/plans/p.md': '# p\n',
      'docs/brainstorms/b.md': '# b\n',
      '.github/workflows/ci.yml': 'name: ci\n',
      'package.json': '{"name":"x"}\n',
      'src/a.ts': 'export const a = 1\n',
    }
    const work = createProject(files)
    const result = inventoryProject(work)
    if (result.status !== 'ok') throw new Error(result.status)
    const byPath = new Map(result.files.map((file) => [file.path, file]))
    expect(byPath.get('docs/solutions/best-practices/x.md')?.role).toBe(
      'learning',
    )
    expect(byPath.get('docs/plans/p.md')?.role).toBe('plan')
    expect(byPath.get('docs/brainstorms/b.md')?.role).toBe('brainstorm')
    expect(byPath.get('.github/workflows/ci.yml')?.role).toBe('workflow')
    expect(byPath.get('package.json')?.role).toBe('config')
    expect(byPath.get('src/a.ts')?.role).toBe('code')
    for (const [rel, content] of Object.entries(files)) {
      expect(byPath.get(rel)?.sha256).toBe(sha256(content))
      expect(byPath.get(rel)?.bytes).toBe(Buffer.byteLength(content))
    }
  })

  it('orders corpus files before workflows, config and code', () => {
    const work = createProject({
      'src/a.ts': 'export const a = 1\n',
      'package.json': '{}\n',
      '.github/workflows/ci.yml': 'name: ci\n',
      'docs/solutions/x.md': '# x\n',
      'docs/plans/p.md': '# p\n',
      'docs/brainstorms/b.md': '# b\n',
    })
    expect(listPaths(inventoryProject(work))).toEqual([
      'docs/solutions/x.md',
      'docs/plans/p.md',
      'docs/brainstorms/b.md',
      '.github/workflows/ci.yml',
      'package.json',
      'src/a.ts',
    ])
  })

  it('leaves out files that are not evidence: other documents, lockfiles, vendored code, env files', () => {
    const work = createProject({
      'README.md': '# readme\n',
      'bun.lock': '{}\n',
      'package-lock.json': '{}\n',
      'node_modules/dep/index.js': 'x\n',
      '.env': 'TOKEN=1\n',
      'src/keep.ts': 'export const keep = 1\n',
    })
    expect(listPaths(inventoryProject(work))).toEqual(['src/keep.ts'])
  })

  describe('extensionless config files', () => {
    function roleOf(
      files: Record<string, string>,
    ): Map<string, string | undefined> {
      const result = inventoryProject(createProject(files))
      if (result.status !== 'ok') throw new Error(result.status)
      return new Map(result.files.map((file) => [file.path, file.role]))
    }

    it('lists a Caddyfile as config at the root and nested', () => {
      const roles = roleOf({
        Caddyfile: ':80 {\n}\n',
        'apps/dashboard/config/Caddyfile': ':80 {\n}\n',
      })
      expect(roles.get('Caddyfile')).toBe('config')
      expect(roles.get('apps/dashboard/config/Caddyfile')).toBe('config')
    })

    it('lists a Dockerfile and a Makefile as config at the root and nested', () => {
      const roles = roleOf({
        Dockerfile: 'FROM scratch\n',
        Makefile: 'all:\n',
        'services/api/Dockerfile': 'FROM scratch\n',
        'services/api/Makefile': 'all:\n',
      })
      for (const rel of [
        'Dockerfile',
        'Makefile',
        'services/api/Dockerfile',
        'services/api/Makefile',
      ]) {
        expect(roles.get(rel)).toBe('config')
      }
    })

    it('keeps Caddyfile.test.ts as code', () => {
      const roles = roleOf({ 'Caddyfile.test.ts': 'export const t = 1\n' })
      expect(roles.get('Caddyfile.test.ts')).toBe('code')
    })

    it('leaves out caddyfile, Caddyfile.bak and Caddyfile.example', () => {
      const roles = roleOf({
        caddyfile: ':80 {\n}\n',
        'Caddyfile.bak': ':80 {\n}\n',
        'Caddyfile.example': ':80 {\n}\n',
        'src/keep.ts': 'export const keep = 1\n',
      })
      expect([...roles.keys()]).toEqual(['src/keep.ts'])
    })

    it('still excludes a Caddyfile under node_modules', () => {
      const roles = roleOf({
        'node_modules/pkg/Caddyfile': ':80 {\n}\n',
        'src/keep.ts': 'export const keep = 1\n',
      })
      expect([...roles.keys()]).toEqual(['src/keep.ts'])
    })
  })

  describe('exclusions', () => {
    // Each name is paired with a sibling the exclusion must not catch. A name
    // whose extension is outside the config and code lists would be dropped
    // anyway, so the `decisive` entries carry an extension the lists accept:
    // only the exclusion rule keeps them out.
    const EXCLUDED: ReadonlyArray<{
      readonly name: string
      readonly decisive: boolean
      readonly sibling: string
    }> = [
      { name: '.env', decisive: false, sibling: 'environment.json' },
      { name: '.env.local', decisive: false, sibling: 'environment.json' },
      { name: '.env.json', decisive: true, sibling: 'environment.json' },
      {
        name: '.env.production.yml',
        decisive: true,
        sibling: 'environment.yml',
      },
      { name: 'src/.env.ts', decisive: true, sibling: 'src/environment.ts' },
      { name: 'node_modules/x.js', decisive: true, sibling: 'src/x.js' },
      {
        name: 'node_modules/pkg/config.json',
        decisive: true,
        sibling: 'pkg/config.json',
      },
      {
        name: 'package-lock.json',
        decisive: true,
        sibling: 'package-locks.json',
      },
      { name: 'pnpm-lock.yaml', decisive: true, sibling: 'pnpm-locks.yaml' },
      { name: 'bun.lockb', decisive: false, sibling: 'src/bun.ts' },
      { name: 'Cargo.lock', decisive: false, sibling: 'src/lockfile.ts' },
      { name: 'yarn.lock', decisive: false, sibling: 'src/lockfile.ts' },
      { name: 'go.sum', decisive: false, sibling: 'src/sum.go' },
      { name: 'dist/app.min.js', decisive: true, sibling: 'dist/app.js' },
      { name: 'dist/app.js.map', decisive: false, sibling: 'dist/app.js' },
    ]

    for (const { name, sibling } of EXCLUDED) {
      it(`leaves out ${name} and keeps its sibling ${sibling}`, () => {
        const work = createProject({
          [name]: '{}\n',
          [sibling]: sibling.endsWith('.go')
            ? 'package main\n'
            : 'export const sibling = 1\n',
        })
        const result = inventoryProject(work)
        expect(listPaths(result)).toEqual([sibling])
        if (result.status === 'ok') expect(result.excluded.ineligible).toBe(1)
      })
    }

    it('leaves out all of them together, counts each one, and keeps every sibling', () => {
      const files: Record<string, string> = {}
      for (const { name, sibling } of EXCLUDED) {
        files[name] = '{}\n'
        files[sibling] = sibling.endsWith('.go')
          ? 'package main\n'
          : 'export const sibling = 1\n'
      }
      const result = inventoryProject(createProject(files))
      if (result.status !== 'ok') throw new Error(result.status)
      const siblings = new Set(EXCLUDED.map((item) => item.sibling))
      expect(result.files.map((file) => file.path).sort()).toEqual(
        [...siblings].sort(),
      )
      expect(result.excluded.ineligible).toBe(EXCLUDED.length)
      expect(result.skippedCount).toBe(0)
    })

    it('matches the node_modules directory name only, not a longer name', () => {
      const work = createProject({
        'node_modules_notes/a.ts': 'export const a = 1\n',
        'src/node_modules.ts': 'export const b = 1\n',
      })
      expect(listPaths(inventoryProject(work)).sort()).toEqual([
        'node_modules_notes/a.ts',
        'src/node_modules.ts',
      ])
    })
  })

  it('excludes untracked files and untracked ignored files', () => {
    const work = createProject({ 'src/tracked.ts': 'export const t = 1\n' })
    fs.writeFileSync(
      path.join(work, 'src/untracked.ts'),
      'export const u = 1\n',
    )
    fs.writeFileSync(path.join(work, '.gitignore'), 'ignored.ts\n')
    fs.writeFileSync(path.join(work, 'ignored.ts'), 'export const i = 1\n')
    expect(listPaths(inventoryProject(work))).toEqual(['src/tracked.ts'])
  })

  it('excludes a tracked file that an ignore rule matches', () => {
    const work = createProject({
      'src/keep.ts': 'export const k = 1\n',
      'src/forced.ts': 'export const f = 1\n',
    })
    fs.writeFileSync(path.join(work, '.gitignore'), 'forced.ts\n')
    const result = inventoryProject(work)
    expect(listPaths(result)).toEqual(['src/keep.ts'])
    if (result.status === 'ok') expect(result.excluded.ignored).toBe(1)
  })

  it('drops a tracked symlink that points outside the repository', () => {
    const work = createProject({ 'src/keep.ts': 'export const k = 1\n' })
    const outside = path.join(makeDir('connect-outside-'), 'secret.md')
    fs.writeFileSync(outside, 'secret\n')
    fs.mkdirSync(path.join(work, 'docs/solutions'), { recursive: true })
    fs.symlinkSync(outside, path.join(work, 'docs/solutions/link.md'))
    git(work, ['add', '-f', '--', 'docs/solutions/link.md'])
    const result = inventoryProject(work)
    expect(listPaths(result)).toEqual(['src/keep.ts'])
    if (result.status === 'ok') expect(result.excluded.symlinks).toBe(1)
  })

  it('drops a submodule entry', () => {
    const work = createProject({ 'src/keep.ts': 'export const k = 1\n' })
    const head = git(work, ['rev-parse', 'HEAD'])
    git(work, [
      'update-index',
      '--add',
      '--cacheinfo',
      `160000,${head},vendor/sub`,
    ])
    const result = inventoryProject(work)
    expect(listPaths(result)).toEqual(['src/keep.ts'])
    if (result.status === 'ok') expect(result.excluded.submodules).toBe(1)
  })

  it('lists a name that starts with -, a name with a newline and a name that looks like pathspec magic', () => {
    const work = createProject({
      '-dash.json': '{}\n',
      'docs/solutions/new\nline.md': '# nl\n',
      ':(top)magic.json': '{}\n',
    })
    expect(listPaths(inventoryProject(work)).sort()).toEqual(
      [':(top)magic.json', '-dash.json', 'docs/solutions/new\nline.md'].sort(),
    )
  })

  it('applies the ignore filter to a name that starts with -', () => {
    const work = createProject({ '-keep.json': '{}\n', '-gone.json': '{}\n' })
    fs.writeFileSync(path.join(work, '.gitignore'), '/-gone.json\n')
    expect(listPaths(inventoryProject(work))).toEqual(['-keep.json'])
  })

  it('skips a listed file whose working copy became a symlink', () => {
    const work = createProject({ 'src/a.ts': 'export const a = 1\n' })
    fs.rmSync(path.join(work, 'src/a.ts'))
    fs.symlinkSync('/etc/hosts', path.join(work, 'src/a.ts'))
    const result = inventoryProject(work)
    if (result.status !== 'ok') throw new Error(result.status)
    expect(result.files).toEqual([])
    expect(result.skipped).toEqual([{ path: 'src/a.ts', reason: 'symlink' }])
    expect(result.skippedCount).toBe(1)
  })

  it('skips a file over the per-file cap and a file that is missing from the working tree', () => {
    const work = createProject({
      'src/big.ts': `export const big = '${'x'.repeat(200)}'\n`,
      'src/small.ts': 'export const s = 1\n',
      'src/gone.ts': 'export const g = 1\n',
    })
    fs.rmSync(path.join(work, 'src/gone.ts'))
    const result = inventoryProject(work, { bounds: { maxFileBytes: 100 } })
    if (result.status !== 'ok') throw new Error(result.status)
    expect(result.files.map((file) => file.path)).toEqual(['src/small.ts'])
    expect(result.skipped).toEqual([
      { path: 'src/big.ts', reason: 'too-large' },
      { path: 'src/gone.ts', reason: 'missing' },
    ])
    expect(result.truncated).toEqual({ files: false, hashCap: false })
  })
})

describe('inventoryProject: caps', () => {
  it('stops at the hashing cap and flags truncation', () => {
    const body = 'x'.repeat(40)
    const work = createProject({
      'src/a.ts': body,
      'src/b.ts': body,
      'src/c.ts': body,
    })
    const result = inventoryProject(work, {
      bounds: { maxHashedBytesPerProject: 90 },
    })
    if (result.status !== 'ok') throw new Error(result.status)
    expect(result.files.map((file) => file.path)).toEqual([
      'src/a.ts',
      'src/b.ts',
    ])
    expect(result.truncated.hashCap).toBe(true)
    expect(result.truncated.files).toBe(false)
  })

  it('stops at the file-count cap, keeps corpus files first and flags truncation', () => {
    const work = createProject({
      'src/a.ts': 'export const a = 1\n',
      'src/b.ts': 'export const b = 1\n',
      'docs/solutions/x.md': '# x\n',
    })
    const result = inventoryProject(work, { bounds: { maxFilesPerProject: 2 } })
    if (result.status !== 'ok') throw new Error(result.status)
    expect(result.files.map((file) => file.path)).toEqual([
      'docs/solutions/x.md',
      'src/a.ts',
    ])
    expect(result.truncated.files).toBe(true)
  })

  it.each([
    ['a single quote', "docs/solutions/it's.md"],
    ['a dollar sign', 'docs/solutions/cost$.md'],
    ['a backtick', 'docs/solutions/tick`.md'],
  ])('skips a path with %s and names the reason', (_label, rel) => {
    const work = createProject({
      'docs/solutions/fine.md': '# fine\n',
      [rel]: '# odd\n',
    })
    const result = inventoryProject(work)
    if (result.status !== 'ok') throw new Error(result.status)
    expect(result.files.map((file) => file.path)).toEqual([
      'docs/solutions/fine.md',
    ])
    expect(result.skipped).toEqual([
      { path: rel, reason: 'unsafe-path-character' },
    ])
    expect(result.skippedCount).toBe(1)
  })

  it('does not change the repository: git state and working tree are the same after', () => {
    const work = createProject({
      'docs/solutions/x.md': '# x\n',
      'src/a.ts': 'export const a = 1\n',
    })
    const before = snapshotTree(work)
    inventoryProject(work)
    expect(snapshotTree(work)).toEqual(before)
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

  it('reports a FIFO as not a regular file without blocking', () => {
    const dir = project()
    const fifo = path.join(dir, 'pipe.ts')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    expect(readContainedFile(dir, 'pipe.ts')).toEqual({
      kind: 'refused',
      reason: 'not-regular',
    })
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

  it('is unchecked with a read-failure reason for a FIFO, an oversize file and a missing file', () => {
    const dir = project()
    expect(spawnSync('mkfifo', [path.join(dir, 'pipe.ts')]).status).toBe(0)
    const symbol = 'targetThing'
    expect(
      checkCitation(dir, { path: 'pipe.ts', start: 1, end: 1, symbol }),
    ).toEqual({
      verdict: 'unchecked',
      reason: 'not-regular',
    })
    expect(
      checkCitation(
        dir,
        { path: 'src/a.ts', start: 1, end: 1, symbol },
        { maxBytes: 10 },
      ),
    ).toEqual({ verdict: 'unchecked', reason: 'too-large' })
    expect(
      checkCitation(dir, { path: 'src/none.ts', start: 1, end: 1, symbol }),
    ).toEqual({
      verdict: 'unchecked',
      reason: 'missing',
    })
  })
})
