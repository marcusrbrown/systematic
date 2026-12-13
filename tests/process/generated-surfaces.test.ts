/**
 * Tests for scripts/lib/generated-surfaces.ts (U3): the ordered list of
 * generated surfaces, the downstream closure, and the git change-set logic.
 *
 * Two kinds of tests live here:
 *   - Coverage guards against the REAL repo (R16, R17, forward-order, literal
 *     paths vs the generators' exported constants). These read git state and
 *     source files but write nothing.
 *   - Behaviour tests with fakes: temp git repos built with the shared
 *     git-worktree fixtures (which strip `GIT_*`) and fake surface lists.
 *     Nothing here writes a tracked file.
 */

import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  deriveClosureEdges,
  expandOutputs,
  findBackwardEdges,
  findDeadPaths,
  GENERATED_SURFACES,
  type GeneratedSurface,
  isChangeSetError,
  listRepoFiles,
  matchesGlob,
  resolveChangeSet,
  selectAffected,
} from '../../scripts/lib/generated-surfaces.js'
import { fake, names } from '../helpers/generated-surfaces-shared.js'
import {
  cleanupTempDirs,
  commitFiles,
  createRepo,
  git,
  makeDir,
  ROOT_DIR,
} from '../unit/git-worktree-fixtures.js'

afterEach(() => {
  cleanupTempDirs()
})

// ── R16: no dead globs, against tracked plus untracked files ───────────────

describe('R16 coverage against the real repo', () => {
  const files = listRepoFiles(ROOT_DIR)

  test('lists tracked files', () => {
    expect(files).toContain('package.json')
    expect(files.length).toBeGreaterThan(100)
  })

  test('every trigger glob, individually, matches at least one file', () => {
    const dead: string[] = []
    for (const s of GENERATED_SURFACES) {
      for (const glob of s.triggers) {
        if (!files.some((f) => matchesGlob(glob, f))) {
          dead.push(`${s.name}: ${glob}`)
        }
      }
    }
    expect(dead).toEqual([])
  })

  test('every output entry expands to at least one file', () => {
    const dead: string[] = []
    for (const s of GENERATED_SURFACES) {
      for (const output of s.outputs) {
        if (!files.some((f) => matchesGlob(output, f))) {
          dead.push(`${s.name}: ${output}`)
        }
      }
    }
    expect(dead).toEqual([])
    expect(findDeadPaths(GENERATED_SURFACES, files)).toEqual([])
  })

  test('a fake dead trigger and a fake dead output are each reported', () => {
    const surfaces = [
      fake('live', ['out/a.txt'], ['src/a.ts']),
      fake('dead-trigger', ['out/a.txt'], ['src/nope-*.ts']),
      fake('dead-output', ['out/missing.txt'], ['src/a.ts']),
    ]
    const dead = findDeadPaths(surfaces, ['src/a.ts', 'out/a.txt'])
    expect(dead).toEqual([
      { surface: 'dead-trigger', kind: 'trigger', pattern: 'src/nope-*.ts' },
      { surface: 'dead-output', kind: 'output', pattern: 'out/missing.txt' },
    ])
  })

  test('the glob-valued outputs expand to the real files', () => {
    const pi = GENERATED_SURFACES.find((s) => s.name === 'pi-personas')
    const schema = GENERATED_SURFACES.find((s) => s.name === 'schema')
    expect(pi).toBeDefined()
    expect(schema).toBeDefined()
    if (pi === undefined || schema === undefined) {
      return
    }
    expect(expandOutputs(pi, files).length).toBeGreaterThan(5)
    expect(
      expandOutputs(schema, files).some((f) =>
        /^docs\/public\/schemas\/v\d+\/systematic-config\.schema\.json$/.test(
          f,
        ),
      ),
    ).toBe(true)
  })
})

// ── Closure ─────────────────────────────────────────────────────────────────

describe('closure edges', () => {
  test('the real list derives only forward edges (reported verbatim)', () => {
    const edges = deriveClosureEdges(
      GENERATED_SURFACES,
      listRepoFiles(ROOT_DIR),
    )
    expect(findBackwardEdges(GENERATED_SURFACES, edges)).toEqual([])
    const asText = edges.map((e) => `${e.from}->${e.to}`).sort()
    // Not a pin: the rule derives the edges. These must be among them, which
    // also proves file matching is not vacuous.
    for (const expected of [
      'agent-browser->schema',
      'schema->config-reference',
    ]) {
      expect(asText).toContain(expected)
    }
  })

  test('an edit to connect-config.ts selects the schema, the config reference and the connect helper', () => {
    const picked = selectAffected(
      GENERATED_SURFACES,
      ['src/lib/connect-config.ts'],
      [...listRepoFiles(ROOT_DIR)],
    )
    expect(names(picked.direct)).toEqual(
      expect.arrayContaining(['schema', 'config-reference', 'connect-helper']),
    )
  })

  test('nothing matched selects nothing', () => {
    const picked = selectAffected(
      GENERATED_SURFACES,
      ['README.md'],
      [...listRepoFiles(ROOT_DIR)],
    )
    expect(picked.direct).toEqual([])
    expect(picked.downstream).toEqual([])
  })
})

// ── Change set (temp git repos) ─────────────────────────────────────────────

function write(work: string, rel: string, content: string) {
  const file = path.join(work, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

describe('resolveChangeSet', () => {
  test('an unchanged tree is an empty set, not an error', () => {
    const repo = createRepo()
    expect(resolveChangeSet(repo.work)).toEqual([])
  })

  test('staged, unstaged and untracked changes are all included', () => {
    const repo = createRepo({
      files: { 'a.txt': 'a\n', 'b.txt': 'b\n' },
    })
    write(repo.work, 'a.txt', 'changed\n')
    git(repo.work, ['add', 'a.txt'])
    write(repo.work, 'b.txt', 'changed\n')
    write(repo.work, 'new/untracked.txt', 'u\n')
    write(repo.work, 'staged-new.txt', 's\n')
    git(repo.work, ['add', 'staged-new.txt'])
    expect(resolveChangeSet(repo.work)).toEqual([
      'a.txt',
      'b.txt',
      'new/untracked.txt',
      'staged-new.txt',
    ])
  })

  test('commits ahead of origin/main count too', () => {
    const repo = createRepo()
    git(repo.work, ['checkout', '-q', '-b', 'feature'])
    commitFiles(repo.work, { 'feature.txt': 'f\n' }, 'feature')
    expect(resolveChangeSet(repo.work)).toEqual(['feature.txt'])
  })

  test('a deleted tracked file is in the set (no existence filter)', () => {
    const repo = createRepo({ files: { 'gone.txt': 'x\n' } })
    fs.rmSync(path.join(repo.work, 'gone.txt'))
    expect(resolveChangeSet(repo.work)).toEqual(['gone.txt'])
  })

  test('a rename shows both the old and the new path', () => {
    const repo = createRepo({ files: { 'old.txt': 'x\n' } })
    git(repo.work, ['mv', 'old.txt', 'new.txt'])
    expect(resolveChangeSet(repo.work)).toEqual(['new.txt', 'old.txt'])
  })

  test('paths with spaces and non-ASCII characters survive NUL parsing', () => {
    const repo = createRepo({ files: { 'agents/é tracked.md': 'x\n' } })
    write(repo.work, 'agents/é tracked.md', 'changed\n')
    write(repo.work, 'skills/new skill/SKILL.md', 'u\n')
    write(repo.work, 'skills/日本/SKILL.md', 'u\n')
    expect(resolveChangeSet(repo.work)).toEqual([
      'agents/é tracked.md',
      'skills/new skill/SKILL.md',
      'skills/日本/SKILL.md',
    ])
  })

  test('ignored files are not part of the set', () => {
    const repo = createRepo({ files: { '.gitignore': 'ignored.txt\n' } })
    write(repo.work, 'ignored.txt', 'x\n')
    expect(resolveChangeSet(repo.work)).toEqual([])
  })

  test('from a subdirectory it still returns repo-root-relative paths', () => {
    const repo = createRepo({ files: { 'sub/keep.txt': 'k\n' } })
    write(repo.work, 'top-level.txt', 't\n')
    write(repo.work, 'sub/inner.txt', 'i\n')
    expect(resolveChangeSet(path.join(repo.work, 'sub'))).toEqual([
      'sub/inner.txt',
      'top-level.txt',
    ])
  })

  test('ambient GIT_* variables do not redirect it', () => {
    const decoy = createRepo()
    const repo = createRepo()
    write(repo.work, 'wanted.txt', 'w\n')
    const saved = {
      GIT_DIR: process.env.GIT_DIR,
      GIT_WORK_TREE: process.env.GIT_WORK_TREE,
    }
    process.env.GIT_DIR = path.join(decoy.work, '.git')
    process.env.GIT_WORK_TREE = decoy.work
    try {
      expect(resolveChangeSet(repo.work)).toEqual(['wanted.txt'])
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) {
          delete process.env[key]
        } else {
          process.env[key] = value
        }
      }
    }
  })

  test('it writes nothing: status is identical before and after', () => {
    const repo = createRepo({ files: { 'a.txt': 'a\n' } })
    write(repo.work, 'a.txt', 'changed\n')
    write(repo.work, 'u.txt', 'u\n')
    const before = git(repo.work, ['status', '--porcelain'])
    resolveChangeSet(repo.work)
    expect(git(repo.work, ['status', '--porcelain'])).toBe(before)
  })

  test('missing origin/main throws an error that names it', () => {
    const repo = createRepo()
    git(repo.work, ['update-ref', '-d', 'refs/remotes/origin/main'])
    let caught: unknown
    try {
      resolveChangeSet(repo.work)
    } catch (error) {
      caught = error
    }
    if (!isChangeSetError(caught)) {
      throw new Error('expected a change-set error')
    }
    const error = caught
    expect(error.ref).toBe('origin/main')
    expect(error.message).toContain('origin/main')
    expect(error.shallow).toBe(false)
    expect(error.message).not.toContain('unshallow')
    // Schema and config-reference resolve their version from tags.
    expect(error.message).toContain('git fetch origin main')
    expect(error.message).toContain('git fetch --tags')
  })

  test('missing merge-base throws an error naming the ref', () => {
    const repo = createRepo()
    // An unrelated history: origin/main exists, HEAD shares no ancestor.
    git(repo.work, ['checkout', '-q', '--orphan', 'unrelated'])
    commitFiles(repo.work, { 'island.txt': 'i\n' }, 'island')
    let caught: unknown
    try {
      resolveChangeSet(repo.work)
    } catch (error) {
      caught = error
    }
    if (!isChangeSetError(caught)) {
      throw new Error('expected a change-set error')
    }
    const error = caught
    expect(error.message).toContain('merge-base')
    expect(error.message).toContain('origin/main')
    expect(error.shallow).toBe(false)
  })

  test('a shallow clone adds the unshallow hint', () => {
    const source = createRepo()
    git(source.work, ['checkout', '-q', '-b', 'feature'])
    commitFiles(source.work, { 'f.txt': 'f\n' }, 'feature')
    git(source.work, ['push', '-q', 'origin', 'feature'])
    const clone = path.join(makeDir(), 'clone')
    git(source.root, [
      'clone',
      '-q',
      '--depth',
      '1',
      '--branch',
      'feature',
      `file://${source.origin}`,
      clone,
    ])
    git(clone, [
      'fetch',
      '-q',
      '--depth',
      '1',
      'origin',
      'main:refs/remotes/origin/main',
    ])
    expect(git(clone, ['rev-parse', '--is-shallow-repository'])).toBe('true')
    let caught: unknown
    try {
      resolveChangeSet(clone)
    } catch (error) {
      caught = error
    }
    if (!isChangeSetError(caught)) {
      throw new Error('expected a change-set error')
    }
    const error = caught
    expect(error.shallow).toBe(true)
    expect(error.message).toContain('merge-base')
    expect(error.message).toContain('--unshallow')
  })

  test('a missing origin/main in a shallow clone also carries the hint', () => {
    const source = createRepo()
    const clone = path.join(makeDir(), 'clone')
    git(source.root, [
      'clone',
      '-q',
      '--depth',
      '1',
      `file://${source.origin}`,
      clone,
    ])
    git(clone, ['update-ref', '-d', 'refs/remotes/origin/main'])
    let caught: unknown
    try {
      resolveChangeSet(clone)
    } catch (error) {
      caught = error
    }
    if (!isChangeSetError(caught)) {
      throw new Error('expected a change-set error')
    }
    const error = caught
    expect(error.ref).toBe('origin/main')
    expect(error.message).toContain('--unshallow')
  })

  test('outside a git repository it throws, not an empty set', () => {
    const dir = makeDir('surfaces-nogit-')
    expect(() => resolveChangeSet(dir)).toThrow()
  })
})

// ── git launch failures keep their real cause ───────────────────────────────

describe('git launch failures', () => {
  const REAL_GIT = Bun.which('git')

  /** Runs `body` with PATH replaced, restoring it afterwards. */
  function withPath<T>(value: string, body: () => T): T {
    const saved = process.env.PATH
    process.env.PATH = value
    try {
      return body()
    } finally {
      if (saved === undefined) {
        delete process.env.PATH
      } else {
        process.env.PATH = saved
      }
    }
  }

  /**
   * A `git` that flooded stdout past `maxBuffer` for the commands matching
   * `floodWhen` (a `sh` condition on "$@") and delegates the rest to the real
   * git. spawnSync reports that as `error` (ENOBUFS), not as an exit status.
   */
  function fakeGitDir(floodWhen: string): string {
    if (REAL_GIT === null) {
      throw new Error('git is not on PATH')
    }
    const dir = makeDir('surfaces-fakegit-')
    const script = path.join(dir, 'git')
    fs.writeFileSync(
      script,
      [
        '#!/bin/sh',
        `if ${floodWhen}; then head -c 70000000 /dev/zero; exit 0; fi`,
        `exec ${JSON.stringify(REAL_GIT)} "$@"`,
        '',
      ].join('\n'),
    )
    fs.chmodSync(script, 0o755)
    return dir
  }

  test('git missing from PATH says git could not run, not "not a git repository"', () => {
    const repo = createRepo()
    const empty = makeDir('surfaces-nopath-')
    for (const call of [
      () => resolveChangeSet(repo.work),
      () => listRepoFiles(repo.work),
    ]) {
      let message = ''
      try {
        withPath(empty, call)
      } catch (error) {
        message = error instanceof Error ? error.message : String(error)
      }
      expect(message).toContain('could not run')
      expect(message).toMatch(/not found|ENOENT/i)
      expect(message).not.toContain('not inside a git repository')
    }
  })

  test('a diff that overflows the buffer names the spawn error, not an empty failure', () => {
    const repo = createRepo()
    const bin = fakeGitDir('[ "$1" = diff ]')
    let message = ''
    try {
      withPath(`${bin}:/usr/bin:/bin`, () => resolveChangeSet(repo.work))
    } catch (error) {
      message = error instanceof Error ? error.message : String(error)
    }
    expect(message).toContain('git diff')
    expect(message).toMatch(/ENOBUFS|maxBuffer/i)
  })

  test('a launch failure while resolving origin/main does not give fetch advice', () => {
    const repo = createRepo()
    const bin = fakeGitDir('[ "$1" = rev-parse ] && [ "$2" = --verify ]')
    let caught: unknown
    try {
      withPath(`${bin}:/usr/bin:/bin`, () => resolveChangeSet(repo.work))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(Error)
    expect(isChangeSetError(caught)).toBe(false)
    const message = (caught as Error).message
    expect(message).toContain('could not run')
    expect(message).toMatch(/ENOBUFS|maxBuffer/i)
    expect(message).not.toContain('git fetch')
  })

  test('a launch failure while finding the merge-base does not give fetch advice', () => {
    const repo = createRepo()
    const bin = fakeGitDir('[ "$1" = merge-base ]')
    let caught: unknown
    try {
      withPath(`${bin}:/usr/bin:/bin`, () => resolveChangeSet(repo.work))
    } catch (error) {
      caught = error
    }
    expect(isChangeSetError(caught)).toBe(false)
    const message = (caught as Error).message
    expect(message).toContain('could not run')
    expect(message).not.toContain('unshallow')
  })
})

// ── Matching against the real surface list in temp repos (AE2, AE3, AE5) ───

function seedFor(
  surfaces: readonly GeneratedSurface[],
): Record<string, string> {
  const seed: Record<string, string> = {}
  for (const s of surfaces) {
    for (const output of s.outputs) {
      const concrete = output.replace(/\*\*/g, 'a/b').replace(/\*/g, '3')
      seed[concrete] = 'x\n'
    }
  }
  return seed
}

describe('affected selection in a temp repo', () => {
  function seededRepo() {
    return createRepo({
      files: {
        ...seedFor(GENERATED_SURFACES),
        'agents/review/x.md': 'agent\n',
        'skills/existing/SKILL.md': 'skill\n',
        'package.json': '{}\n',
      },
    })
  }

  function select(work: string) {
    return selectAffected(
      GENERATED_SURFACES,
      resolveChangeSet(work),
      listRepoFiles(work),
    )
  }

  test('AE2: an uncommitted agent edit matches Pi and schema and adds the field reference', () => {
    const repo = seededRepo()
    write(repo.work, 'agents/review/x.md', 'edited\n')
    const before = git(repo.work, ['status', '--porcelain'])
    const picked = select(repo.work)
    expect(names(picked.direct)).toEqual(['schema', 'pi-personas'])
    expect(names(picked.downstream)).toEqual(['config-reference'])
    // Nothing was written by selecting.
    expect(git(repo.work, ['status', '--porcelain'])).toBe(before)
  })

  test('AE3: an untracked skill directory matches the schema surface', () => {
    const repo = seededRepo()
    write(repo.work, 'skills/new-skill/SKILL.md', 'new\n')
    const picked = select(repo.work)
    expect(names(picked.direct)).toEqual(['schema'])
    expect(names(picked.downstream)).toEqual(['config-reference'])
  })

  test('a nested skill (skills/group/new-skill/SKILL.md) selects schema and, downstream, config-reference', () => {
    // findSkillsInDir walks subdirectories, so the bundled-name list changes
    // for a skill below a group directory too.
    const repo = seededRepo()
    write(repo.work, 'skills/group/new-skill/SKILL.md', 'new\n')
    const picked = select(repo.work)
    expect(names(picked.direct)).toContain('schema')
    expect(names(picked.downstream)).toContain('config-reference')
  })

  test('a hand edit to a generated output selects the surface that writes it', () => {
    const repo = seededRepo()
    write(
      repo.work,
      'docs/src/content/docs/reference/configuration.mdx',
      'edited by hand\n',
    )
    const picked = select(repo.work)
    expect(names(picked.direct)).toContain('config-reference')
    expect(names(picked.downstream)).not.toContain('config-reference')
  })

  test('deleting a generated output selects the surface directly', () => {
    const repo = seededRepo()
    fs.rmSync(path.join(repo.work, 'skills/agent-browser/SKILL.md'))
    const picked = select(repo.work)
    expect(names(picked.direct)).toContain('agent-browser')
    expect(names(picked.downstream)).not.toContain('agent-browser')
  })

  test('AE5: a README-only change matches nothing', () => {
    const repo = seededRepo()
    write(repo.work, 'README.md', 'edited\n')
    const picked = select(repo.work)
    expect(picked.direct).toEqual([])
    expect(picked.downstream).toEqual([])
  })

  test('editing a trigger file selects exactly what the rule predicts', () => {
    const repo = seededRepo()
    write(repo.work, 'src/lib/review-artifact-schema.ts', 'x\n')
    const picked = select(repo.work)
    // review-schemas + validator read it; nothing they write is a trigger of
    // another surface.
    expect(names(picked.direct)).toEqual(['review-schemas', 'validator'])
    expect(names(picked.downstream)).toEqual([])
  })
})
