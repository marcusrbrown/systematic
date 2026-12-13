import fs from 'node:fs'
import path from 'node:path'

import type { ActiveSource } from '../../src/lib/search-external-sources.js'

import { makeDir } from '../unit/git-worktree-fixtures'

export interface Env {
  /** The checkout root: a directory holding a `.git` directory. */
  readonly repo: string
  readonly homeDir: string
  readonly userConfigDir: string
  readonly configOptions: { homeDir: string; customConfigDir: string | null }
}

export function makeEnv(): Env {
  const root = makeDir('extsrc-')
  const repo = path.join(root, 'repo')
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true })
  const homeDir = path.join(root, 'home')
  const userConfigDir = path.join(homeDir, '.config/opencode')
  fs.mkdirSync(userConfigDir, { recursive: true })
  return {
    repo,
    homeDir,
    userConfigDir,
    configOptions: { homeDir, customConfigDir: null },
  }
}

export function writeUser(env: Env, search: unknown): void {
  fs.writeFileSync(
    path.join(env.userConfigDir, 'systematic.json'),
    JSON.stringify({ search }),
  )
}

export function writeProject(
  checkout: string,
  search: unknown,
  name = 'systematic.json',
) {
  const dir = path.join(checkout, '.opencode')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), JSON.stringify({ search }))
}

export const projectSource = (name: string, root = `docs/${name}`) => ({
  name,
  format: 'markdown' as const,
  roots: [root],
})

export const userSource = (
  name: string,
  projects?: string[],
  root = `/srv/${name}`,
) => ({
  name,
  format: 'markdown' as const,
  roots: [root],
  ...(projects !== undefined && { projects }),
})

export function names(sources: readonly ActiveSource[]): string[] {
  return sources.map((source) => source.name)
}
