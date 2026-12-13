import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

import path from 'node:path'
import {
  buildSearchBundle,
  CLAUDE_CODE_SEARCH_BIN,
  generatePluginFiles,
  writePluginFiles,
} from '../../scripts/build-claude-code-plugin.js'

import {
  SEARCH_CLI_DISABLED_NOTICE,
  SEARCH_CLI_PROJECT_CONFIG_WARNING,
} from '../../src/lib/search-cli.js'
import {
  allowProject,
  coreText,
  createClaudeCodeSearchFixtures,
  externalCoreText,
  proposeDecisions,
  ROOT_DIR,
} from '../helpers/claude-code-search-shared.js'
import { NODE_BIN } from '../helpers/real-node.js'

const { makeDir, makeProject, makeUserDirs, temp } =
  createClaudeCodeSearchFixtures()

afterEach(() => temp.cleanup())

/**
 * The built bin, run the way Claude Code runs it: under real `node`, from a
 * directory that holds no `node_modules`, with stdin closed and a timeout. This
 * run is also the import guard. If the bin pulled in `config.ts`, its UMD
 * jsonc build would crash here.
 */
describe('built systematic-search bin (foreign directory, real node)', () => {
  const bundleCache: { build?: ReturnType<typeof buildSearchBundle> } = {}

  function build(): ReturnType<typeof buildSearchBundle> {
    bundleCache.build ??= buildSearchBundle(ROOT_DIR)
    return bundleCache.build
  }

  async function bundle(): Promise<Buffer> {
    return (await build()).bundle
  }

  /** Writes the bin the way the production build does, into a fresh dir. */
  async function installBin(): Promise<string> {
    const outDir = path.join(makeDir('claude-code-search-bin-'), 'plugin')
    const files = generatePluginFiles(
      ROOT_DIR,
      Buffer.from('placeholder validator bundle'),
      await bundle(),
    )
    const binOnly = new Map(
      [...files].filter(([rel]) => rel === `bin/${CLAUDE_CODE_SEARCH_BIN}`),
    )
    writePluginFiles(binOnly, outDir)
    return path.join(outDir, 'bin', CLAUDE_CODE_SEARCH_BIN)
  }

  function runBin(
    bin: string,
    args: string[],
    options: {
      cwd: string
      home: string
      customDir?: string
      direct?: boolean
    },
  ) {
    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: options.home,
      USERPROFILE: options.home,
    }
    delete env.OPENCODE_CONFIG_DIR
    delete env.XDG_CONFIG_HOME
    if (options.customDir !== undefined) {
      env.OPENCODE_CONFIG_DIR = options.customDir
    }
    const result = spawnSync(
      options.direct === true ? bin : NODE_BIN,
      options.direct === true ? args : [bin, ...args],
      {
        cwd: options.cwd,
        env,
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    return {
      status: result.status,
      stdout: result.stdout ?? '',
      stderr: result.stderr ?? '',
    }
  }

  it('prints the same text as the core from a foreign directory, executed through its shebang', async () => {
    const bin = await installBin()
    const root = makeProject()
    const dirs = makeUserDirs()
    const fd = fs.openSync(bin, 'r')
    try {
      expect(fs.fstatSync(fd).mode & 0o111).toBe(0o111)
      expect(
        fs.readFileSync(fd, 'utf8').startsWith('#!/usr/bin/env node\n'),
      ).toBe(true)
    } finally {
      fs.closeSync(fd)
    }
    // No node_modules anywhere above the project or the bin.
    expect(fs.existsSync(path.join(path.dirname(root), 'node_modules'))).toBe(
      false,
    )

    const result = runBin(bin, ['zebra', 'flake'], {
      cwd: root,
      home: dirs.home,
      direct: true,
    })

    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`${await coreText(root, 'zebra flake')}\n`)
  }, 60_000)

  it('reads a JSONC user config with comments and prints disabled', async () => {
    const bin = await installBin()
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.jsonc'),
      '// off\n{ /* c */ "search": { "enabled": false } }\n',
    )
    const result = runBin(bin, ['zebra'], {
      cwd: makeProject(),
      home: dirs.home,
    })
    expect(result.status).toBe(0)
    expect(result.stderr).toBe('')
    expect(result.stdout).toBe(`${SEARCH_CLI_DISABLED_NOTICE}\n`)
  }, 60_000)

  it('reads the OPENCODE_CONFIG_DIR file and lets it override the user file', async () => {
    const bin = await installBin()
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.json'),
      JSON.stringify({ search: { enabled: false } }),
    )
    fs.writeFileSync(
      path.join(dirs.customDir, 'systematic.jsonc'),
      '{ "search": { "enabled": true } } // back on\n',
    )
    const root = makeProject()
    const result = runBin(bin, ['zebra'], {
      cwd: root,
      home: dirs.home,
      customDir: dirs.customDir,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`${await coreText(root, 'zebra')}\n`)
  }, 60_000)

  it('reads a user config with trailing commas', async () => {
    const bin = await installBin()
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.jsonc'),
      '{ "search": { "enabled": false, },\n}\n',
    )
    const root = makeProject()
    const result = runBin(bin, ['zebra'], { cwd: root, home: dirs.home })
    expect(result.status).toBe(0)
    expect(result.stdout).toBe(`${SEARCH_CLI_DISABLED_NOTICE}\n`)
    expect(result.stderr).toBe('')
  }, 60_000)

  it('still returns results and exit 0 for an unparseable user config', async () => {
    const bin = await installBin()
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.jsonc'),
      '{ "search": { "enabled": false \n',
    )
    const root = makeProject()
    const result = runBin(bin, ['zebra'], { cwd: root, home: dirs.home })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('Notes: config unreadable')
    expect(result.stdout).toContain('docs/solutions/zebra-flake.md')
    expect(result.stderr).toContain('could not be read')
  }, 60_000)

  it('runs --kind external from a foreign directory: reads the user allow list and the JSONC project file at the start directory it is passed', async () => {
    const bin = await installBin()
    const root = makeProject()
    proposeDecisions(root, 'systematic.jsonc')
    const dirs = makeUserDirs()
    allowProject(dirs.userConfigDir, root, 'systematic.jsonc')
    const expected = await externalCoreText(root, 'zebra', {
      homeDir: dirs.home,
      customConfigDir: null,
    })
    expect(expected).toContain('decisions (project)')
    expect(fs.existsSync(path.join(path.dirname(root), 'node_modules'))).toBe(
      false,
    )

    const result = runBin(bin, ['zebra', '--kind', 'external'], {
      cwd: makeDir('claude-code-search-elsewhere-'),
      home: dirs.home,
    })
    // From another directory the bin finds no project at all.
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('no project')

    const here = runBin(bin, ['zebra', '--kind', 'external', '--dir', root], {
      cwd: makeDir('claude-code-search-elsewhere-'),
      home: dirs.home,
    })
    expect(here.stderr).toBe('')
    expect(here.status).toBe(0)
    expect(here.stdout).toBe(`${expected}\n`)
  }, 60_000)

  it('started in a subfolder of a repository, reads the repo-root project file, its excludes and a user.local allow entry', async () => {
    const bin = await installBin()
    const root = makeProject()
    proposeDecisions(root)
    fs.writeFileSync(
      path.join(root, 'docs/decisions/log.md'),
      '---\ntitle: Decisions activity log\n---\n\nzebra activity\n',
    )
    fs.writeFileSync(
      path.join(root, '.systematic.jsonc'),
      `// repo-root project config\n${JSON.stringify({
        search: {
          sources: [
            {
              name: 'decisions',
              format: 'markdown',
              roots: ['docs/decisions'],
              exclude: ['log.md'],
            },
          ],
        },
      })}`,
    )
    const sub = path.join(root, 'packages/app')
    fs.mkdirSync(sub, { recursive: true })
    const dirs = makeUserDirs()
    // The allow entry lives only in the local overlay.
    allowProject(dirs.userConfigDir, root, 'systematic.local.json')
    expect(fs.existsSync(path.join(path.dirname(root), 'node_modules'))).toBe(
      false,
    )
    const expected = await externalCoreText(sub, 'zebra', {
      homeDir: dirs.home,
      customConfigDir: null,
    })

    const result = runBin(bin, ['zebra', '--kind', 'external'], {
      cwd: sub,
      home: dirs.home,
    })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('decisions (project)')
    expect(result.stdout).toContain('decisions/zebra-rollback.md')
    expect(result.stdout).not.toContain('log.md')
    // The reply warns that the root file shadows the .opencode/ file (the
    // renderer cuts a long line, so only its start is stable); nothing else warns.
    expect(result.stderr).toBe('')
    expect(result.stdout).toContain(
      `project config (${path.join(root, '.systematic.jsonc')}) takes precedence over`,
    )
    expect(result.stdout).toBe(`${expected}\n`)
  }, 60_000)

  it('prints one stderr warning for a structurally broken project file, for external only', async () => {
    const bin = await installBin()
    const root = makeProject()
    fs.mkdirSync(path.join(root, '.opencode'))
    fs.writeFileSync(path.join(root, '.opencode/systematic.json'), '{ broken')
    const dirs = makeUserDirs()

    const external = runBin(bin, ['zebra', '--kind', 'external'], {
      cwd: root,
      home: dirs.home,
    })
    expect(external.status).toBe(0)
    expect(external.stderr).toBe(`${SEARCH_CLI_PROJECT_CONFIG_WARNING}\n`)
    expect(external.stdout).toContain('Project sources: the project config')

    const builtin = runBin(bin, ['zebra'], { cwd: root, home: dirs.home })
    expect(builtin.stderr).toBe('')
    expect(builtin.stdout).toBe(`${await coreText(root, 'zebra')}\n`)
  }, 60_000)

  it('exits 2 with nothing on stdout for a usage error', async () => {
    const bin = await installBin()
    const result = runBin(bin, ['zebra', '--bogus'], {
      cwd: makeProject(),
      home: makeUserDirs().home,
    })
    expect(result.status).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('Usage: systematic-search <query...>')
    expect(result.stderr).not.toContain('systematic search')
  }, 60_000)
})
