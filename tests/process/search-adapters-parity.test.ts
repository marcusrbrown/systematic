/**
 * Parity across the search tool adapters. Each adapter's real entry runs over
 * one fixture corpus and the rendered text is compared byte for byte (AE5 for
 * v1, v2 and Pi). A shared-core test would not prove this: the adapters pick
 * their own start directory and map their own errors.
 *
 * The corpus is the committed lifecycle fixture plus documents written here at
 * run time, because a file name carrying an ESC byte cannot live in git. The
 * CLI (`systematic search`), the in-process `systematic-search` bin entry and
 * the built bin run under real Node join the three hosts here (AE5 in full).
 * Later units add the hybrid cases to this same file.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  type Mock,
  spyOn,
  test,
} from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  buildSearchBundle,
  CLAUDE_CODE_SEARCH_BIN,
  generatePluginFiles,
  writePluginFiles,
} from '../../scripts/build-claude-code-plugin.js'
import { runClaudeCodeSearch } from '../../src/claude-code-search.js'
import { searchCliInputs } from '../../src/cli.js'

import { runSearchCli } from '../../src/lib/search-cli.js'

import { NODE_BIN } from '../helpers/real-node.js'

import {
  BEL,
  cliOutput,
  createParityFixtures,
  createPiSurface,
  ESC,
  EXTERNAL_QUERY,
  expectIdentical,
  externalTexts,
  inDirectory,
  PACKAGE_ROOT,
  QUERY,
  realConfigDir,
  realHomedir,
  type Surface,
  toArgv,
  withCustomDir,
  writeJson,
} from '../helpers/search-adapters-parity-shared.js'

const {
  createBinSurface,
  createCliSurface,
  createV1Surface,
  createV2Surface,
  everySurface,
  isolatedHome,
  makeExternalProject,
  makeLocationsFixture,
  makeMixedProject,
  makeProject,
  temp,
} = createParityFixtures()

let errorSpy: Mock<typeof console.error>

beforeAll(() => {
  os.homedir = () => isolatedHome
  delete process.env.OPENCODE_CONFIG_DIR
})

afterAll(() => {
  os.homedir = realHomedir
  if (realConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = realConfigDir
  fs.rmSync(isolatedHome, { recursive: true, force: true })
  fs.rmSync(builtBinHome, { recursive: true, force: true })
})

beforeEach(() => {
  errorSpy = spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
  temp.cleanup()
  fs.rmSync(path.join(isolatedHome, '.config'), {
    recursive: true,
    force: true,
  })
})

/** Kept for the whole file (the per-test cleanup would remove it), removed in `afterAll`. */
const builtBinHome = fs.realpathSync(
  fs.mkdtempSync(path.join(os.tmpdir(), 'search-bin-')),
)

let builtBinPath: Promise<string> | undefined

/** The production-built bin, written once per file the way the plugin build writes it. */
function installBuiltBin(): Promise<string> {
  builtBinPath ??= (async () => {
    const outDir = path.join(builtBinHome, 'plugin')
    const files = generatePluginFiles(
      PACKAGE_ROOT,
      Buffer.from('placeholder validator bundle'),
      (await buildSearchBundle(PACKAGE_ROOT)).bundle,
    )
    writePluginFiles(
      new Map(
        [...files].filter(([rel]) => rel === `bin/${CLAUDE_CODE_SEARCH_BIN}`),
      ),
      outDir,
    )
    return path.join(outDir, 'bin', CLAUDE_CODE_SEARCH_BIN)
  })()
  return builtBinPath
}

/**
 * The built bin run under real Node from the project directory, which holds no
 * `node_modules`, with stdin closed and a timeout.
 */
async function createBuiltBinSurface(
  customConfigDir?: string,
): Promise<Surface> {
  const bin = await installBuiltBin()
  return {
    name: 'built bin (node)',
    async search(root, args) {
      const env: Record<string, string | undefined> = {
        ...process.env,
        HOME: isolatedHome,
        USERPROFILE: isolatedHome,
      }
      delete env.OPENCODE_CONFIG_DIR
      delete env.XDG_CONFIG_HOME
      if (customConfigDir !== undefined) {
        env.OPENCODE_CONFIG_DIR = customConfigDir
      }
      const result = spawnSync(NODE_BIN, [bin, ...toArgv(args)], {
        cwd: root,
        env,
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      expect(result.error).toBeUndefined()
      const out = (result.stdout ?? '').replace(/\n$/, '')
      const err = (result.stderr ?? '').replace(/\n$/, '')
      return cliOutput(
        result.status ?? -1,
        out === '' ? [] : [out],
        err === '' ? [] : [err],
      )
    },
  }
}

describe('search adapters parity (AE5: v1, v2, Pi, CLI, bin)', () => {
  test('kind all and kind plan give byte-identical text on every surface, built bin included', async () => {
    const root = makeMixedProject()
    const surfaces = [
      ...(await everySurface(root)),
      await createBuiltBinSurface(),
    ]
    for (const kind of ['all', 'plan', 'brainstorm', 'ideation']) {
      const texts = await Promise.all(
        surfaces.map((surface) => surface.search(root, { query: QUERY, kind })),
      )
      for (const text of texts) expect(text).toBe(texts[0] as string)
    }
    const all = await surfaces[0]?.search(root, { query: QUERY, kind: 'all' })
    expect(all).toContain('Corpus: solution ')
    for (const kind of ['solution', 'plan', 'brainstorm', 'ideation']) {
      expect(all).toContain(`Kind: ${kind}`)
    }
    expect(all).toContain('docs/brainstorms/2026-10-02-zebra-requirements.md')
    expect(all).toContain('Status: abandoned')
    expect(all).toContain('Title: feat: Zebra flake rollout')
  }, 60_000)

  test('the built bin, run under real node from a directory with no node_modules, prints the same text as every other surface', async () => {
    const root = makeProject()
    const built = await createBuiltBinSurface()
    const reference = await (await createV1Surface()).search(root, {
      query: QUERY,
    })
    expect(await built.search(root, { query: QUERY })).toBe(reference)
    expect(
      await built.search(root, { query: QUERY, kind: 'solution', limit: 1 }),
    ).toBe(
      await (await createCliSurface()).search(root, {
        query: QUERY,
        kind: 'solution',
        limit: 1,
      }),
    )
    for (const surface of await everySurface(root)) {
      expect(await surface.search(root, { query: QUERY })).toBe(reference)
    }
  }, 60_000)

  test('no ESC, BEL or OSC 52 payload reaches any surface output', async () => {
    const root = makeProject()
    const surfaces = [
      ...(await everySurface(root)),
      await createBuiltBinSurface(),
    ]
    for (const surface of surfaces) {
      const text = await surface.search(root, {
        query: `zebra evil ${ESC}[31mquery`,
      })
      expect(text).toContain('zebra')
      expect(text).not.toContain(ESC)
      expect(text).not.toContain(BEL)
      expect(text).not.toContain('QUJD')
      expect(text).not.toContain('WFla')
      expect(text).not.toContain('SGVsbG8')
    }
  })
})

/** Every surface, built bin included. */
async function externalSurfaces(root: string): Promise<Surface[]> {
  return [...(await everySurface(root)), await createBuiltBinSurface()]
}

describe('search adapters parity: kind external', () => {
  test('the same fixture gives byte-identical external text on every surface, built bin included, and the symlink plant stays out', async () => {
    const { root } = makeExternalProject()
    const surfaces = await externalSurfaces(root)
    const texts = await externalTexts(surfaces, root)

    expect(texts[0]).toStartWith(`External sources for "${EXTERNAL_QUERY}":`)
    expect(texts[0]).toContain('decisions (project)')
    expect(texts[0]).toContain('wiki (user)')
    expect(texts[0]).toContain('decisions/zebra-rollback.md')
    expect(texts[0]).not.toContain('leak.md')
    expect(texts[0]).not.toContain('OUTSIDE-SECRET')
    expectIdentical(surfaces, texts)
  }, 120_000)

  test('with the allow entry removed every surface gives the identical not-allowed text and reads nothing from the project', async () => {
    const { root } = makeExternalProject({ allow: false })
    const surfaces = await externalSurfaces(root)
    const texts = await externalTexts(surfaces, root)

    expect(texts[0]).toContain('wiki (user)')
    expect(texts[0]).toContain('Project sources: 1 proposed source not read')
    expect(texts[0]).toContain(root)
    expect(texts[0]).not.toContain('decisions (project)')
    expect(texts[0]).not.toContain('zebra-rollback.md')
    expectIdentical(surfaces, texts)
  }, 120_000)

  test('with no user source either, every surface returns the identical fixed not-allowed reply', async () => {
    const { root } = makeExternalProject({ allow: false, userSource: false })
    const surfaces = await externalSurfaces(root)
    const texts = await externalTexts(surfaces, root)

    expect(texts[0]).toContain('but it is not in search.allow_project_sources')
    expect(texts[0]).toContain(`add "${root}"`)
    expect(texts[0]).not.toContain('decisions')
    expectIdentical(surfaces, texts)
  }, 120_000)
})

describe('search adapters parity: repo-root project file, local overlays and excludes', () => {
  test('one fixture, started in a subfolder, gives byte-identical external text on v1, v2, Pi, CLI, bin and the built bin, with every layer and the excludes applied', async () => {
    const fixture = makeLocationsFixture()
    const { start, customDir } = fixture

    const surfaces = await withCustomDir(customDir, async () => [
      await createV1Surface(start),
      await createV2Surface(start),
      await inDirectory(start, createPiSurface),
      createCliSurface(customDir),
      createBinSurface(customDir),
      await createBuiltBinSurface(customDir),
    ])
    const texts: string[] = []
    // One at a time: the built bin and the hosts share the isolated home.
    for (const surface of surfaces) {
      texts.push(
        await withCustomDir(customDir, () =>
          surface.search(start, { query: 'zebra', kind: 'external' }),
        ),
      )
    }

    const text = texts[0] as string
    expect(text).toStartWith('External sources for "zebra":')
    expect(text).toContain('decisions (project)')
    expect(text).toContain('decisions/zebra-rollback.md')
    expect(text).not.toContain('decisions/log.md')
    expect(text).toContain('wiki (user)')
    expect(text).toContain('zebra-wiki.md')
    expect(text).not.toContain('activity-log.md')
    expect(text).toContain('team (user)')
    expect(text).toContain('scratch (user)')
    expect(text).not.toContain('shadowed')
    expectIdentical(surfaces, texts)
  }, 120_000)

  test('every surface warns in its reply about an ignored file below the repository root, and the CLI prints it once on each stream', async () => {
    const fixture = makeLocationsFixture()
    const { start, customDir } = fixture
    const nested = path.join(start, '.opencode/systematic.json')
    writeJson(nested, {
      search: {
        sources: [{ name: 'nested', format: 'markdown', roots: ['docs'] }],
      },
    })
    const marker = `project config (${nested}) is below the repository root`
    const occurrences = (text: string) => text.split(marker).length - 1

    const surfaces = await withCustomDir(customDir, async () => [
      await createV1Surface(start),
      await createV2Surface(start),
      await inDirectory(start, createPiSurface),
      createCliSurface(customDir),
      createBinSurface(customDir),
      await createBuiltBinSurface(customDir),
    ])
    const texts: string[] = []
    for (const surface of surfaces) {
      texts.push(
        await withCustomDir(customDir, () =>
          surface.search(start, { query: 'zebra', kind: 'external' }),
        ),
      )
    }
    for (const [index, text] of texts.entries()) {
      expect([surfaces[index]?.name, occurrences(text)]).toEqual([
        surfaces[index]?.name,
        1,
      ])
      expect(text).not.toContain('nested')
    }
    expectIdentical(surfaces, texts)

    const stdout: string[] = []
    const stderr: string[] = []
    const status = await runSearchCli({
      argv: ['zebra', '--kind', 'external'],
      cwd: start,
      usageName: 'systematic search',
      ...searchCliInputs({
        homeDir: isolatedHome,
        userConfigDir: fixture.userDir,
        customConfigDir: customDir,
      }),
      outputSink: (message) => stdout.push(message),
      errorSink: (message) => stderr.push(message),
    })
    expect(status).toBe(0)
    expect(occurrences(stdout.join('\n'))).toBe(1)
    expect(occurrences(stderr.join('\n'))).toBe(1)

    const binStderr: string[] = []
    await runClaudeCodeSearch({
      argv: ['zebra', '--kind', 'external'],
      cwd: start,
      userLevel: { homeDir: isolatedHome, customConfigDir: customDir },
      outputSink: () => {},
      errorSink: (message) => binStderr.push(message),
    })
    expect(occurrences(binStderr.join('\n'))).toBe(0)
  }, 120_000)
})
