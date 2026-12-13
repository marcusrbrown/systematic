import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { runSearch } from '../../src/lib/search-core.js'
import type { UserLevelConfigDirOptions } from '../../src/lib/search-user-config.js'

import { createTempDirTracker } from './temp-dirs.js'

export const ROOT_DIR = path.resolve(import.meta.dirname, '../..')

export interface UserDirs {
  readonly home: string
  readonly userConfigDir: string
  readonly customDir: string
}

export async function coreText(root: string, query: string): Promise<string> {
  return (await runSearch({ query }, { startDir: root })).text
}

/** The `external` text the core gives for `root`, reading the user config the bin is pointed at. */
export async function externalCoreText(
  root: string,
  query: string,
  configOptions: UserLevelConfigDirOptions,
): Promise<string> {
  return (
    await runSearch(
      { query, kind: 'external' },
      { startDir: root, configOptions },
    )
  ).text
}

/** `docs/decisions/` holds a zebra decision; a project config proposes it as the `decisions` source. */
export function proposeDecisions(
  root: string,
  projectFile = 'systematic.json',
): void {
  const decisions = path.join(root, 'docs/decisions')
  fs.mkdirSync(decisions, { recursive: true })
  fs.writeFileSync(
    path.join(decisions, 'zebra-rollback.md'),
    '---\ntitle: Zebra rollback decision\nstatus: accepted\n---\n\nWe roll the zebra flake fix back when retries overlap.\n',
  )
  fs.mkdirSync(path.join(root, '.opencode'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.opencode', projectFile),
    projectFile.endsWith('.jsonc')
      ? '// the sources this project proposes\n{ "search": { "sources": [ /* one */ { "name": "decisions", "format": "markdown", "roots": ["docs/decisions"] } ] } }\n'
      : JSON.stringify({
          search: {
            sources: [
              {
                name: 'decisions',
                format: 'markdown',
                roots: ['docs/decisions'],
              },
            ],
          },
        }),
  )
}

/** Allow `root` in the user config of `dirs`, in the file chosen by `file`. */
export function allowProject(
  directory: string,
  root: string,
  file = 'systematic.json',
): void {
  fs.writeFileSync(
    path.join(directory, file),
    JSON.stringify({ search: { allow_project_sources: [root] } }),
  )
}

/** One instance per test file: state held here must not be shared by the unit and process halves. */
export function createClaudeCodeSearchFixtures() {
  const temp = createTempDirTracker()

  function makeDir(prefix: string): string {
    return temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))),
    )
  }

  function makeProject(): string {
    const root = makeDir('claude-code-search-')
    fs.mkdirSync(path.join(root, '.git'))
    const docs = path.join(root, 'docs/solutions')
    fs.mkdirSync(docs, { recursive: true })
    fs.writeFileSync(
      path.join(docs, 'zebra-flake.md'),
      '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\ntags:\n  - zebra\n---\n\nThe zebra flake appears when retries overlap.\n',
    )
    return root
  }

  function makeUserDirs(): UserDirs {
    const home = makeDir('claude-code-search-home-')
    const userConfigDir = path.join(home, '.config/opencode')
    fs.mkdirSync(userConfigDir, { recursive: true })
    return {
      home,
      userConfigDir,
      customDir: makeDir('claude-code-search-cfg-'),
    }
  }

  return { temp, makeDir, makeProject, makeUserDirs }
}
