import { afterEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  containerRefusal,
  loadConnectAllowList,
  resolveAllowEntry,
  resolveAllowList,
} from '../../src/lib/connect-config.js'
import {
  optionsFor,
  pin,
  setupDirs,
  writeConfig,
} from '../helpers/connect-config-shared.js'
import {
  cleanupTempDirs,
  createRepo,
  git,
  makeDir,
} from '../unit/git-worktree-fixtures'

afterEach(cleanupTempDirs)

function addWorktree(from: string, branch: string): string {
  const target = path.join(makeDir('connect-wt-'), 'wt')
  git(from, ['worktree', 'add', '-q', '-b', branch, target])
  return target
}

describe('loadConnectAllowList: reading', () => {
  it('never reads project config: a project file with a connect block adds nothing', () => {
    const dirs = setupDirs()
    const repo = createRepo()
    writeConfig(repo.work, '.systematic.json', {
      connect: { allow_projects: ['/work/evil'] },
    })
    writeConfig(path.join(repo.work, '.opencode'), 'systematic.json', {
      connect: { allow_projects: ['/work/evil'] },
    })
    const previous = process.cwd()
    process.chdir(repo.work)
    try {
      const load = loadConnectAllowList(optionsFor(dirs))
      expect(load.allowProjects).toEqual([])
    } finally {
      process.chdir(previous)
    }
  })
})

describe('loadConnectAllowList: groups', () => {
  it('never reads groups from a project file', () => {
    const dirs = setupDirs()
    const repo = createRepo()
    writeConfig(path.join(repo.work, '.opencode'), 'systematic.json', {
      connect: { groups: { evil: ['/work/evil'] } },
    })
    const previous = process.cwd()
    process.chdir(repo.work)
    try {
      expect(loadConnectAllowList(optionsFor(dirs)).groups).toEqual({})
    } finally {
      process.chdir(previous)
    }
  })
})

describe('loadConnectAllowList: pins', () => {
  const pinsOf = (pins: unknown, allow: string[] = ['/work/app']) => ({
    connect: { allow_projects: allow, pins },
  })

  it('the pins of a refused custom directory are not read', () => {
    const dirs = setupDirs()
    const repo = createRepo()
    const customDir = path.join(repo.work, '.config-here')
    writeConfig(customDir, 'systematic.json', pinsOf([pin({ key: 'custom' })]))
    writeConfig(dirs.userDir, 'systematic.json', pinsOf([pin({ key: 'user' })]))
    const load = loadConnectAllowList(optionsFor(dirs, customDir))
    expect(load.customDirRefused).toBe('checkout')
    expect(load.pins.map((entry) => entry.key)).toEqual(['user'])
  })
})

describe('loadConnectAllowList: custom config directory containment', () => {
  it('refuses a custom directory inside a checkout and ignores everything it holds', () => {
    const dirs = setupDirs()
    const repo = createRepo()
    const customDir = path.join(repo.work, '.config-here')
    writeConfig(customDir, 'systematic.json', {
      connect: { allow_projects: ['/work/from-custom'] },
    })
    writeConfig(dirs.userDir, 'systematic.json', {
      connect: { allow_projects: ['/work/user'] },
    })
    const load = loadConnectAllowList(optionsFor(dirs, customDir))
    expect(load.allowProjects).toEqual(['/work/user'])
    expect(load.customDirRefused).toBe('checkout')
    expect(load.warnings).toHaveLength(1)
    expect(load.warnings[0]).toContain('OPENCODE_CONFIG_DIR')
  })
})

describe('containerRefusal', () => {
  it('names a checkout among the ancestors, the directory itself included', () => {
    const repo = createRepo()
    expect(containerRefusal(path.join(repo.work, 'a/b'), [])).toBe('checkout')
    expect(containerRefusal(repo.work, [])).toBe('checkout')
  })
})

describe('containerRefusal: which .git entries make a checkout', () => {
  it('still refuses when a real repository encloses a directory with an empty .git', () => {
    const repo = createRepo()
    const inner = path.join(repo.work, 'ws')
    fs.mkdirSync(path.join(inner, '.git'), { recursive: true })
    expect(containerRefusal(path.join(inner, 'state'), [])).toBe('checkout')
  })
})

describe('resolveAllowEntry', () => {
  it('resolves a repository root to its verified main root', () => {
    const repo = createRepo()
    const resolution = resolveAllowEntry(repo.work, {})
    expect(resolution).toEqual({
      status: 'resolved',
      entry: repo.work,
      mainRoot: repo.work,
    })
  })

  it('expands ~ against the home directory', () => {
    const home = makeDir('connect-home-')
    const repo = path.join(home, 'src/app')
    fs.mkdirSync(repo, { recursive: true })
    git(repo, ['init', '-q', '-b', 'main'])
    expect(resolveAllowEntry('~/src/app', { homeDir: home })).toEqual({
      status: 'resolved',
      entry: '~/src/app',
      mainRoot: fs.realpathSync(repo),
    })
  })

  it('resolves through a symlinked spelling of the root', () => {
    const repo = createRepo()
    const link = path.join(makeDir('connect-link-'), 'link')
    fs.symlinkSync(repo.work, link)
    const resolution = resolveAllowEntry(link, {})
    expect(resolution.status).toBe('resolved')
    if (resolution.status === 'resolved') {
      expect(resolution.mainRoot).toBe(repo.work)
    }
  })

  it('returns not-main-root for a subdirectory of a repository', () => {
    const repo = createRepo()
    const sub = path.join(repo.work, 'packages/inner')
    fs.mkdirSync(sub, { recursive: true })
    expect(resolveAllowEntry(sub, {})).toEqual({
      status: 'unmatched',
      entry: sub,
      reason: 'not-main-root',
    })
  })

  it('a linked worktree path is not the main root', () => {
    const repo = createRepo()
    const worktree = addWorktree(repo.work, 'feature-x')
    expect(resolveAllowEntry(worktree, {})).toEqual({
      status: 'unmatched',
      entry: worktree,
      reason: 'not-main-root',
    })
    expect(resolveAllowEntry(repo.work, {})).toMatchObject({
      status: 'resolved',
      mainRoot: repo.work,
    })
  })

  it('a subdirectory of a linked worktree is not the main root', () => {
    const repo = createRepo()
    const worktree = addWorktree(repo.work, 'feature-y')
    const sub = path.join(worktree, 'deep')
    fs.mkdirSync(sub)
    expect(resolveAllowEntry(sub, {})).toMatchObject({
      reason: 'not-main-root',
    })
  })
})

describe('resolveAllowList', () => {
  it('splits resolved from unmatched entries and keeps the unmatched reason', () => {
    const repo = createRepo()
    const stale = path.join(makeDir('connect-missing-'), 'gone')
    const result = resolveAllowList([repo.work, stale], {})
    expect(result.resolved).toEqual([{ entry: repo.work, mainRoot: repo.work }])
    expect(result.unmatched).toEqual([{ entry: stale, reason: 'stale' }])
  })

  it('collapses two spellings of one project into the first', () => {
    const home = makeDir('connect-home-')
    const repo = path.join(home, 'app')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'])
    const result = resolveAllowList(['~/app', repo, '~/app'], { homeDir: home })
    expect(result.resolved).toHaveLength(1)
    expect(result.resolved[0]?.entry).toBe('~/app')
    expect(result.unmatched).toEqual([])
  })

  it('carries each later spelling of a project as an alias of the kept entry, once', () => {
    const home = makeDir('connect-home-')
    const repo = path.join(home, 'app')
    fs.mkdirSync(repo)
    git(repo, ['init', '-q', '-b', 'main'])
    const other = createRepo()
    const result = resolveAllowList(
      ['~/app', repo, '~/app', other.work, `${home}/./app`],
      { homeDir: home },
    )
    expect(result.resolved).toEqual([
      {
        entry: '~/app',
        mainRoot: fs.realpathSync(repo),
        aliases: [repo, `${home}/./app`],
      },
      { entry: other.work, mainRoot: other.work },
    ])
  })
})
