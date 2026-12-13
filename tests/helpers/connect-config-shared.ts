import fs from 'node:fs'
import path from 'node:path'

import type { ConnectConfigOptions } from '../../src/lib/connect-config.js'

import { makeDir } from '../unit/git-worktree-fixtures'

export interface Dirs {
  readonly home: string
  readonly userDir: string
}

export function setupDirs(): Dirs {
  const home = makeDir('connect-home-')
  const userDir = path.join(home, '.config/opencode')
  fs.mkdirSync(userDir, { recursive: true })
  return { home, userDir }
}

export function writeConfig(
  dir: string,
  name: string,
  content: unknown,
): string {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, name)
  fs.writeFileSync(
    file,
    typeof content === 'string' ? content : JSON.stringify(content),
  )
  return file
}

export function optionsFor(dirs: Dirs, customDir: string | null = null) {
  return {
    homeDir: dirs.home,
    userConfigDir: dirs.userDir,
    customConfigDir: customDir,
  } satisfies ConnectConfigOptions
}

export const pin = (overrides: Record<string, unknown> = {}) => ({
  project: '/work/app',
  upstream: 'anomalyco/opencode',
  file: 'package.json',
  key: 'dependencies.opencode',
  ...overrides,
})
