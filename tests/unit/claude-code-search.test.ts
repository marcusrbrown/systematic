import { afterEach, describe, expect, it } from 'bun:test'

import fs from 'node:fs'

import path from 'node:path'
import { buildSearchBundle } from '../../scripts/build-claude-code-plugin.js'
import { runClaudeCodeSearch } from '../../src/claude-code-search.js'
import { SEARCH_CLI_DISABLED_NOTICE } from '../../src/lib/search-cli.js'

import {
  allowProject,
  coreText,
  createClaudeCodeSearchFixtures,
  externalCoreText,
  proposeDecisions,
  ROOT_DIR,
  type UserDirs,
} from '../helpers/claude-code-search-shared.js'

const { makeProject, makeUserDirs, temp } = createClaudeCodeSearchFixtures()

afterEach(() => temp.cleanup())

async function runInProcess(
  root: string,
  dirs: UserDirs,
  argv: string[],
  withCustom = false,
) {
  const stdout: string[] = []
  const stderr: string[] = []
  const status = await runClaudeCodeSearch({
    argv,
    cwd: root,
    userLevel: {
      homeDir: dirs.home,
      customConfigDir: withCustom ? dirs.customDir : null,
    },
    outputSink: (message) => stdout.push(message),
    errorSink: (message) => stderr.push(message),
  })
  return { status, stdout, stderr }
}

describe('runClaudeCodeSearch --kind external (in process)', () => {
  function setup() {
    const root = makeProject()
    proposeDecisions(root)
    const dirs = makeUserDirs()
    return { root, dirs }
  }

  it('hands userLevel to the external reader, not only to the settings loader', async () => {
    const { root, dirs } = setup()
    allowProject(dirs.userConfigDir, root)
    const expected = await externalCoreText(root, 'zebra', {
      homeDir: dirs.home,
      customConfigDir: null,
    })
    expect(expected).toContain('decisions (project)')

    const result = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])

    expect(result.status).toBe(0)
    expect(result.stderr).toEqual([])
    expect(result.stdout).toEqual([expected])
  })

  it('reads the allow list from the custom config directory it was given', async () => {
    const { root, dirs } = setup()
    allowProject(dirs.customDir, root)
    const result = await runInProcess(
      root,
      dirs,
      ['zebra', '--kind', 'external'],
      true,
    )
    expect(result.stdout[0]).toContain('decisions (project)')

    const without = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])
    expect(without.stdout[0]).toContain('search.allow_project_sources')
    expect(without.stdout[0]).not.toContain('decisions (project)')
  })

  it('uses the start directory it is given to find the project file', async () => {
    const { root, dirs } = setup()
    allowProject(dirs.userConfigDir, root)
    const sub = path.join(root, 'docs')
    const result = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
      '--dir',
      sub,
    ])
    expect(result.stdout[0]).toContain('decisions (project)')
  })

  it('prints one stderr warning and the aggregate line for a structurally broken project file, for external only', async () => {
    const root = makeProject()
    fs.mkdirSync(path.join(root, '.opencode'))
    fs.writeFileSync(
      path.join(root, '.opencode/systematic.json'),
      '{ "search": { "sources": "SECRET-VALUE-not-an-array" } }',
    )
    const dirs = makeUserDirs()

    const external = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])
    expect(external.status).toBe(0)
    expect(external.stderr).toHaveLength(1)
    expect(external.stderr[0]).not.toContain('SECRET-VALUE')
    expect(external.stdout[0]).toContain(
      'Project sources: the project config could not be read, so it proposes none.',
    )
    expect(external.stdout[0]).not.toContain('SECRET-VALUE')

    const builtin = await runInProcess(root, dirs, ['zebra'])
    expect(builtin.stderr).toEqual([])
    expect(builtin.stdout).toEqual([await coreText(root, 'zebra')])
  })

  it('prints no stderr line for an invalid entry next to a valid one: the entry warning rides in the reply', async () => {
    const { root, dirs } = setup()
    fs.writeFileSync(
      path.join(root, '.opencode/systematic.json'),
      JSON.stringify({
        search: {
          sources: [
            {
              name: 'decisions',
              format: 'markdown',
              roots: ['docs/decisions'],
            },
            { name: 'bad', format: 'markdown', roots: ['.'] },
          ],
        },
      }),
    )
    allowProject(dirs.userConfigDir, root)
    const result = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])
    expect(result.stderr).toEqual([])
    expect(result.stdout[0]).toContain('decisions (project)')
    expect(result.stdout[0]).toContain('Warnings:')
  })

  it('reads a JSONC project file with comments, and prefers it over the .json beside it', async () => {
    const { root, dirs } = setup()
    fs.writeFileSync(
      path.join(root, '.opencode/systematic.json'),
      JSON.stringify({ search: { sources: [] } }),
    )
    proposeDecisions(root, 'systematic.jsonc')
    allowProject(dirs.userConfigDir, root)
    const result = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])
    expect(result.stdout[0]).toContain('decisions (project)')
  })

  it('search.enabled false in the user config suppresses external too', async () => {
    const { root, dirs } = setup()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.json'),
      JSON.stringify({
        search: { enabled: false, allow_project_sources: [root] },
      }),
    )
    const result = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])
    expect(result.stdout).toEqual([SEARCH_CLI_DISABLED_NOTICE])
  })

  it('a project file cannot switch search off or allow itself', async () => {
    const { root, dirs } = setup()
    fs.writeFileSync(
      path.join(root, '.opencode/systematic.json'),
      JSON.stringify({
        search: {
          enabled: false,
          allow_project_sources: [root],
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
    const result = await runInProcess(root, dirs, [
      'zebra',
      '--kind',
      'external',
    ])
    expect(result.stdout[0]).toContain('search.allow_project_sources')
    expect(result.stdout[0]).not.toContain('decisions (project)')
  })
})

describe('runClaudeCodeSearch (in process)', () => {
  it('prints the core text and exits 0 with no config at all', async () => {
    const root = makeProject()
    const result = await runInProcess(root, makeUserDirs(), ['zebra', 'flake'])
    expect(result.status).toBe(0)
    expect(result.stderr).toEqual([])
    expect(result.stdout).toEqual([await coreText(root, 'zebra flake')])
  })

  it('exits 2 for a usage error, like the CLI', async () => {
    const result = await runInProcess(makeProject(), makeUserDirs(), [
      'zebra',
      '--limit',
      '99',
    ])
    expect(result.status).toBe(2)
    expect(result.stdout).toEqual([])
    expect(result.stderr).toHaveLength(1)
  })

  it('names its own command in --help and in a usage error', async () => {
    const help = await runInProcess(makeProject(), makeUserDirs(), ['--help'])
    expect(help.status).toBe(0)
    expect(help.stdout[0]).toContain('Usage: systematic-search <query...>')
    expect(help.stdout[0]).not.toContain('systematic search')
    const bad = await runInProcess(makeProject(), makeUserDirs(), [
      'zebra',
      '--bogus',
    ])
    expect(bad.status).toBe(2)
    expect(bad.stderr[0]).toContain('Usage: systematic-search <query...>')
    expect(bad.stderr[0]).not.toContain('systematic search')
  })

  it('prints disabled and exits 0 when the user config switches search off', async () => {
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.json'),
      JSON.stringify({ search: { enabled: false } }),
    )
    const result = await runInProcess(makeProject(), dirs, ['zebra'])
    expect(result.status).toBe(0)
    expect(result.stdout).toEqual([SEARCH_CLI_DISABLED_NOTICE])
    expect(result.stderr).toEqual([])
  })

  it('lets the OPENCODE_CONFIG_DIR file override the user file', async () => {
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.json'),
      JSON.stringify({ search: { enabled: false } }),
    )
    fs.writeFileSync(
      path.join(dirs.customDir, 'systematic.json'),
      JSON.stringify({ search: { enabled: true } }),
    )
    const root = makeProject()
    const result = await runInProcess(root, dirs, ['zebra'], true)
    expect(result.stdout).toEqual([await coreText(root, 'zebra')])
  })

  it('reads a JSONC file with comments', async () => {
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.jsonc'),
      '// my settings\n{\n  /* search */\n  "search": {\n    "enabled": false // off for now\n  }\n}\n',
    )
    const result = await runInProcess(makeProject(), dirs, ['zebra'])
    expect(result.stdout).toEqual([SEARCH_CLI_DISABLED_NOTICE])
    expect(result.stderr).toEqual([])
  })

  it('reads only sources from project config: a project file that switches search off changes nothing', async () => {
    const root = makeProject()
    fs.mkdirSync(path.join(root, '.opencode'))
    fs.writeFileSync(
      path.join(root, '.opencode/systematic.json'),
      JSON.stringify({
        search: { enabled: false },
      }),
    )
    const result = await runInProcess(root, makeUserDirs(), ['zebra'])
    expect(result.status).toBe(0)
    expect(result.stderr).toEqual([])
    expect(result.stdout).toEqual([await coreText(root, 'zebra')])
  })

  it('reads a config file with trailing commas like any other', async () => {
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.jsonc'),
      '{ "search": { "enabled": false, },\n}\n',
    )
    const result = await runInProcess(makeProject(), dirs, ['zebra'])
    expect(result.status).toBe(0)
    expect(result.stdout).toEqual([SEARCH_CLI_DISABLED_NOTICE])
    expect(result.stderr).toEqual([])
  })

  it('gives results with a config unreadable note for an unparseable file', async () => {
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.jsonc'),
      '{ "search": { "enabled": false \n',
    )
    const root = makeProject()
    const result = await runInProcess(root, dirs, ['zebra'])
    expect(result.status).toBe(0)
    expect(result.stdout[0]).toContain('Notes: config unreadable')
    expect(result.stdout[0]).toContain('zebra-flake.md')
    expect(result.stderr).toHaveLength(1)
    expect(result.stderr[0]).toContain('could not be read')
    expect(result.stderr[0]).not.toContain('enabled')
  })

  it('drops an invalid search block alone: a warning naming the field, results, exit 0', async () => {
    const dirs = makeUserDirs()
    fs.writeFileSync(
      path.join(dirs.userConfigDir, 'systematic.json'),
      JSON.stringify({ search: { enabled: 'SECRET-VALUE-no' } }),
    )
    const result = await runInProcess(makeProject(), dirs, ['zebra'])
    expect(result.status).toBe(0)
    expect(result.stdout[0]).toContain('Notes: config unreadable')
    expect(result.stdout[0]).toContain('zebra-flake.md')
    expect(result.stderr).toHaveLength(1)
    expect(result.stderr[0]).toContain('search.enabled')
    expect(result.stderr[0]).not.toContain('SECRET-VALUE')
  })
})

/**
 * The bin's module graph holds the readers it needs and neither config
 * module. The metafile comes from the same build the bin ships, so this cannot
 * pass on a graph the bin does not use.
 */
describe('built systematic-search bin: module graph', () => {
  it('bundles the external readers and contains neither config.ts nor config-schema.ts', async () => {
    const { bundle, metafile } = await buildSearchBundle(ROOT_DIR)
    const modules = Object.keys(metafile.inputs).map((input) =>
      path.basename(input),
    )

    // Matching is the bundled matcher, never `path.matchesGlob` (Node 22+).
    expect(bundle.toString('utf8')).not.toContain('matchesGlob')
    for (const required of [
      'claude-code-search.ts',
      'search-cli.ts',
      'search-core.ts',
      'search-exclude.ts',
      'search-external.ts',
      'search-external-sources.ts',
      'search-project-identity.ts',
      'search-user-config.ts',
    ]) {
      expect(modules).toContain(required)
    }
    expect(modules).not.toContain('config.ts')
    expect(modules).not.toContain('config-schema.ts')
  }, 60_000)
})
