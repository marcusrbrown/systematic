import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import { resolveExternalSources } from '../../src/lib/search-external-sources.js'
import {
  makeEnv,
  names,
  projectSource,
  userSource,
  writeProject,
  writeUser,
} from '../helpers/search-external-sources-shared.js'
import {
  cleanupTempDirs,
  createRepo,
  git,
  makeDir,
} from '../unit/git-worktree-fixtures'

afterEach(cleanupTempDirs)

describe('resolveExternalSources: worktrees', () => {
  function worktreeOf(main: string): string {
    const target = path.join(makeDir('extsrc-wt-'), 'wt')
    git(main, ['worktree', 'add', '-q', '-b', 'feature', target])
    return fs.realpathSync(target)
  }

  test('a user source mapped to the main root resolves at the repo root and at a real worktree, not at an unrelated repo', () => {
    const repo = createRepo()
    const unrelated = createRepo()
    const wt = worktreeOf(repo.work)
    const env = makeEnv()
    writeUser(env, { sources: [userSource('agent-wiki', [repo.work])] })
    const at = (startDir: string) =>
      resolveExternalSources({ startDir, configOptions: env.configOptions })

    expect(names(at(repo.work).sources)).toEqual(['agent-wiki'])
    expect(names(at(wt).sources)).toEqual(['agent-wiki'])
    expect(at(unrelated.work).sources).toEqual([])
  })

  test('a worktree matches its main root allow entry but reads its own project config copy', () => {
    const repo = createRepo()
    const wt = worktreeOf(repo.work)
    const env = makeEnv()
    writeUser(env, { allow_project_sources: [repo.work] })
    writeProject(repo.work, { sources: [projectSource('main-copy')] })
    writeProject(wt, { sources: [projectSource('worktree-copy')] })

    const atWorktree = resolveExternalSources({
      startDir: wt,
      configOptions: env.configOptions,
    })
    expect(names(atWorktree.sources)).toEqual(['worktree-copy'])
    expect(atWorktree.sources[0]?.roots).toEqual([
      path.join(wt, 'docs/worktree-copy'),
    ])

    const atMain = resolveExternalSources({
      startDir: repo.work,
      configOptions: env.configOptions,
    })
    expect(names(atMain.sources)).toEqual(['main-copy'])
  })

  test('a worktree falls back to .json when .jsonc is absent and prefers .jsonc', () => {
    const repo = createRepo()
    const wt = worktreeOf(repo.work)
    const env = makeEnv()
    writeUser(env, { allow_project_sources: [repo.work] })
    const at = () =>
      names(
        resolveExternalSources({
          startDir: wt,
          configOptions: env.configOptions,
        }).sources,
      )

    writeProject(wt, { sources: [projectSource('json-copy')] })
    expect(at()).toEqual(['json-copy'])
    writeProject(
      wt,
      { sources: [projectSource('jsonc-copy')] },
      'systematic.jsonc',
    )
    expect(at()).toEqual(['jsonc-copy'])
  })
})
