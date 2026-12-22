import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Host } from '@opencode/plugin/host'
import { readOpencodeHostPins } from '../../scripts/lib/opencode-pin.ts'
import { generateAll } from '../../src/lib/pi-subagents-personas.js'
import { createTempDirTracker } from '../helpers/temp-dirs.js'

const ROOT_DIR = path.resolve(import.meta.dirname, '../..')
const tempDirs = createTempDirTracker()
const SRC_DIR = path.join(ROOT_DIR, 'src')
const DIST_DIR = path.join(ROOT_DIR, 'dist')
const DIST_INDEX = path.join(DIST_DIR, 'index.js')
const DIST_PI = path.join(DIST_DIR, 'pi.js')
const DIST_CLI = path.join(DIST_DIR, 'cli.js')
const DIST_TUI = path.join(DIST_DIR, 'tui.js')
const PACKAGED_AGENTS_PATH = 'dist/pi-subagents/agents'
const PERSONA_FIXTURE_DIR = path.join(
  ROOT_DIR,
  'tests',
  'fixtures',
  'pi-subagents-personas',
)

/** The persona files the default render writes: what the package must ship. */
function expectedPackagedPersonas(): string[] {
  return generateAll(ROOT_DIR)
    .filter((entry) => entry.status !== 'excluded-critical' && entry.content)
    .map((entry) => entry.filename)
    .sort()
}
const OPTIONAL_PEERS = [
  '@opencode-ai/plugin',
  '@opencode/plugin',
  '@earendil-works/pi-coding-agent',
  'typebox',
] as const

/**
 * Problems with a loaded OpenCode entry module: it must export only `default`,
 * and that default must be a plain object with a string `id` and function
 * `setup` and `server` members. Empty means the shape is right.
 */
function entryShapeProblems(mod: Record<string, unknown>): string[] {
  const problems: string[] = []
  const keys = Object.keys(mod).sort()
  if (keys.join(',') !== 'default') {
    problems.push(`exports must be exactly [default], got [${keys.join(', ')}]`)
  }
  const plugin = mod.default
  if (typeof plugin !== 'object' || plugin === null) {
    problems.push(`default must be an object, got ${typeof plugin}`)
    return problems
  }
  const members = plugin as Record<string, unknown>
  if (typeof members.id !== 'string')
    problems.push('default.id must be a string')
  if (typeof members.setup !== 'function') {
    problems.push('default.setup must be a function')
  }
  if (typeof members.server !== 'function') {
    problems.push('default.server must be a function')
  }
  return problems
}

const OPENCODE_SPECIFIER = '@opencode(?:-ai)?/[^\'"`\\s]+'
const RUNTIME_IMPORT_PATTERNS = [
  // `import x from '...'`, `export { x } from '...'`, `import '...'`. A
  // type-only form is erased by the build, so it is skipped.
  new RegExp(
    `(?:^|[;\\n}])\\s*(?:import(?!\\s+type\\b)|export(?!\\s+type\\b))[^;'"\`]*?['"](${OPENCODE_SPECIFIER})['"]`,
    'g',
  ),
  new RegExp(`\\bimport\\(\\s*['"](${OPENCODE_SPECIFIER})['"]`, 'g'),
  new RegExp(`\\brequire\\(\\s*['"](${OPENCODE_SPECIFIER})['"]`, 'g'),
]

/**
 * Problems with a loaded TUI entry module: it must export only `default`, a
 * plain object with a string `id`, the v1 `tui` function and the v2 `setup`
 * function, and no `server`, which the v1 loader refuses beside `tui`.
 */
function tuiEntryShapeProblems(mod: Record<string, unknown>): string[] {
  const exported = Object.keys(mod).sort().join(',')
  if (exported !== 'default') {
    return [`exports must be exactly [default], got [${exported}]`]
  }
  const plugin = mod.default as Record<string, unknown>
  const problems: string[] = []
  if (typeof plugin.id !== 'string') problems.push('default.id')
  if (typeof plugin.tui !== 'function') problems.push('default.tui')
  if (typeof plugin.setup !== 'function') problems.push('default.setup')
  if ('server' in plugin) problems.push('default.server must be absent')
  return problems
}

/** Specifiers of the other built files a built file imports. */
function relativeImports(source: string): string[] {
  return [
    ...source.matchAll(
      /(?:\bfrom|\bimport\(|\bimport)\s*['"](\.{1,2}\/[^'"]+)['"]/g,
    ),
  ].map((match) => match[1] as string)
}

/** Runtime import specifiers of either OpenCode package scope found in emitted JavaScript. */
function runtimeOpenCodeImports(source: string): string[] {
  return RUNTIME_IMPORT_PATTERNS.flatMap((pattern) =>
    [...source.matchAll(pattern)].map((match) => match[1] as string),
  )
}

function listJavaScriptFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) return listJavaScriptFiles(entryPath)
    return entry.name.endsWith('.js') ? [entryPath] : []
  })
}

interface PackageJson {
  main?: string
  exports?: Record<string, unknown>
  files?: string[]
  keywords?: string[]
  pi?: {
    extensions?: string[]
    skills?: string[]
    subagents?: { agents?: string[] }
  }
  peerDependencies?: Record<string, string>
  peerDependenciesMeta?: Record<string, { optional?: boolean }>
}

function readPackageJson(): PackageJson {
  return JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'),
  ) as PackageJson
}

describe('package.json Pi manifest', () => {
  test('declares pi.extensions pointing at dist/pi.js', () => {
    const pkg = readPackageJson()
    expect(pkg.pi?.extensions).toEqual(['./dist/pi.js'])
  })

  test('declares pi.skills pointing at ./skills', () => {
    const pkg = readPackageJson()
    expect(pkg.pi?.skills).toEqual(['./skills'])
  })

  test('declares pi.subagents.agents pointing at the generated personas directory', () => {
    const pkg = readPackageJson()
    expect(pkg.pi?.subagents).toEqual({ agents: [`./${PACKAGED_AGENTS_PATH}`] })
  })

  test('lists the pi-package gallery keyword', () => {
    const pkg = readPackageJson()
    expect(pkg.keywords).toContain('pi-package')
  })

  test('main and root export stay pointed at dist/index.js (no ./pi export)', () => {
    const pkg = readPackageJson()
    expect(pkg.main).toBe('./dist/index.js')
    expect(Object.keys(pkg.exports ?? {})).toEqual(['.', './tui'])
    const dotExport = (pkg.exports as Record<string, { import?: string }>)['.']
    expect(dotExport?.import).toBe('./dist/index.js')
  })

  test('exports ./tui as the built TUI entry with its types', () => {
    const pkg = readPackageJson()
    expect(pkg.exports?.['./tui']).toEqual({
      import: './dist/tui.js',
      types: './dist/tui.d.ts',
    })
  })

  test('keeps skills and agents in files for packaging', () => {
    const pkg = readPackageJson()
    expect(pkg.files).toContain('skills')
    expect(pkg.files).toContain('agents')
    expect(pkg.files).toContain('dist')
    expect(pkg.files).toContain('HARNESSES.md')
  })

  test('declares @earendil-works/pi-coding-agent and typebox as optional peer deps', () => {
    const pkg = readPackageJson()
    expect(
      pkg.peerDependencies?.['@earendil-works/pi-coding-agent'],
    ).toBeDefined()
    expect(pkg.peerDependencies?.typebox).toBeDefined()
    expect(
      pkg.peerDependenciesMeta?.['@earendil-works/pi-coding-agent']?.optional,
    ).toBe(true)
    expect(pkg.peerDependenciesMeta?.typebox?.optional).toBe(true)
  })

  test('declares both OpenCode plugin packages as optional peers from their floors', () => {
    const pkg = readPackageJson()
    const pins = readOpencodeHostPins()
    // Each range starts exactly at its line's floor, and the current pin of
    // each line must satisfy it.
    expect(pkg.peerDependencies?.['@opencode-ai/plugin']).toBe(
      `>=${pins.v1Floor}`,
    )
    const v2Range = pkg.peerDependencies?.['@opencode/plugin']
    expect(v2Range).toBe(`>=${pins.v2Floor}`)
    expect(Bun.semver.satisfies(pins.v2, v2Range ?? '')).toBe(true)
    expect(pkg.peerDependenciesMeta?.['@opencode-ai/plugin']?.optional).toBe(
      true,
    )
    expect(pkg.peerDependenciesMeta?.['@opencode/plugin']?.optional).toBe(true)
  })
})

describe('entry shape and runtime-import checks', () => {
  const goodEntry = {
    default: { id: 'systematic', setup: () => {}, server: async () => ({}) },
  }

  test('accepts an object default with a string id and function setup and server', () => {
    expect(entryShapeProblems(goodEntry)).toEqual([])
  })

  test('rejects a planted named export', () => {
    expect(entryShapeProblems({ ...goodEntry, helper: () => {} })).toEqual([
      'exports must be exactly [default], got [default, helper]',
    ])
  })

  test('rejects a planted function default', () => {
    const problems = entryShapeProblems({ default: async () => ({}) })
    expect(problems).toEqual(['default must be an object, got function'])
  })

  test('rejects an object default that lacks a member', () => {
    const problems = entryShapeProblems({
      default: { id: 'systematic', server: async () => ({}) },
    })
    expect(problems).toEqual(['default.setup must be a function'])
  })

  test('flags a planted runtime import from either OpenCode scope', () => {
    expect(
      runtimeOpenCodeImports("import { define } from '@opencode/plugin';"),
    ).toEqual(['@opencode/plugin'])
    expect(
      runtimeOpenCodeImports('const m = await import("@opencode-ai/plugin")'),
    ).toEqual(['@opencode-ai/plugin'])
    expect(
      runtimeOpenCodeImports("var x = require('@opencode/client/promise');"),
    ).toEqual(['@opencode/client/promise'])
    expect(
      runtimeOpenCodeImports("var a = 1;\nexport { z } from '@opencode/sdk';"),
    ).toEqual(['@opencode/sdk'])
  })

  test('ignores type-only imports and unrelated packages', () => {
    expect(
      runtimeOpenCodeImports(
        "import type { Plugin } from '@opencode/plugin';\nimport type { Hooks } from '@opencode-ai/plugin';\nexport type { X } from '@opencode/sdk';",
      ),
    ).toEqual([])
    expect(
      runtimeOpenCodeImports("import yaml from 'js-yaml';\nimport 'node:fs';"),
    ).toEqual([])
  })
})

describe('src/pi.ts entry', () => {
  test('exists', () => {
    expect(fs.existsSync(path.join(SRC_DIR, 'pi.ts'))).toBe(true)
  })

  test('default export is a function and module exports no other names', async () => {
    const piPath = path.join(SRC_DIR, 'pi.ts')
    const piModule = (await import(pathToFileURL(piPath).href)) as Record<
      string,
      unknown
    >
    expect(typeof piModule.default).toBe('function')
    expect(Object.keys(piModule).sort()).toEqual(['default'])
  })

  test('does not statically import OpenCode plugin SDK', () => {
    const source = fs.readFileSync(path.join(SRC_DIR, 'pi.ts'), 'utf8')
    expect(source).not.toContain('@opencode-ai/plugin')
    expect(source).not.toContain('@opencode/')
  })
})

describe('build output and packaging', () => {
  let packedTarballPath: string
  let packTempDir: string | undefined

  beforeAll(() => {
    const build = Bun.spawnSync(['bun', 'run', 'build'], {
      cwd: ROOT_DIR,
      timeout: 120_000,
    })
    if (build.exitCode !== 0) {
      throw new Error(
        `bun run build failed (exit ${build.exitCode})\n${build.stderr.toString()}`,
      )
    }

    packTempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-pack-exports-'),
    )
    const pack = Bun.spawnSync(
      ['npm', 'pack', '--pack-destination', packTempDir, '--silent'],
      { cwd: ROOT_DIR, timeout: 60_000 },
    )
    if (pack.exitCode !== 0) {
      fs.rmSync(packTempDir, { recursive: true, force: true })
      throw new Error(
        `npm pack failed (exit ${pack.exitCode})\n${pack.stderr.toString()}`,
      )
    }
    const tarballName = pack.stdout.toString().trim().split('\n').at(-1)
    if (!tarballName) {
      fs.rmSync(packTempDir, { recursive: true, force: true })
      throw new Error('npm pack produced no tarball filename')
    }
    packedTarballPath = path.join(packTempDir, tarballName)
  }, 200_000)

  afterAll(() => {
    tempDirs.cleanup()
    if (packTempDir) {
      fs.rmSync(packTempDir, { recursive: true, force: true })
    }
  })

  test('dist/index.js exports exactly [default], an object with an id, setup and server', async () => {
    const mod = (await import(pathToFileURL(DIST_INDEX).href)) as Record<
      string,
      unknown
    >
    expect(entryShapeProblems(mod)).toEqual([])
  })

  test('dist/tui.js exports exactly [default], with an id, a tui and a setup', async () => {
    const mod = (await import(pathToFileURL(DIST_TUI).href)) as Record<
      string,
      unknown
    >
    expect(tuiEntryShapeProblems(mod)).toEqual([])
  })

  test('dist/tui.js imports no other built file, so it shares no chunk with the server', () => {
    expect(relativeImports(fs.readFileSync(DIST_TUI, 'utf8'))).toEqual([])
    // The check sees the chunks the server entry does import.
    expect(
      relativeImports(fs.readFileSync(DIST_INDEX, 'utf8')).length,
    ).toBeGreaterThan(0)
  })

  test('the tarball ships the built TUI entry and its types, naming neither plugin package', () => {
    const listing = Bun.spawnSync(['tar', 'tzf', packedTarballPath], {
      timeout: 30_000,
    })
    const entries = listing.stdout.toString().split('\n')

    expect(entries).toContain('package/dist/tui.js')
    expect(entries).toContain('package/dist/tui.d.ts')
    expect(
      fs.readFileSync(path.join(DIST_DIR, 'tui.d.ts'), 'utf8'),
    ).not.toContain('@opencode')
  })

  test('dist/index.d.ts names neither OpenCode plugin package', () => {
    const declaration = fs.readFileSync(
      path.join(DIST_DIR, 'index.d.ts'),
      'utf8',
    )

    expect(declaration).not.toContain('@opencode')
    expect(declaration).toContain('export default')
  })

  describe.each([
    ['only the v1 plugin package installed', '@opencode-ai/plugin'],
    ['only the v2 plugin package installed', '@opencode/plugin'],
    ['neither plugin package installed', undefined],
  ] as const)('a consumer with %s', (_label, installedPeer) => {
    test('type-checks the entry declaration with skipLibCheck off', () => {
      const project = tempDirs.track(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-dts-consumer-')),
      )
      const modules = path.join(project, 'node_modules')
      fs.mkdirSync(modules, { recursive: true })
      // The installed package is the packed tarball, so only what ships counts.
      const extract = Bun.spawnSync(
        ['tar', 'xzf', packedTarballPath, '-C', project],
        { timeout: 30_000 },
      )
      expect(extract.exitCode).toBe(0)
      fs.mkdirSync(path.join(modules, '@fro.bot'), { recursive: true })
      fs.renameSync(
        path.join(project, 'package'),
        path.join(modules, '@fro.bot/systematic'),
      )
      if (installedPeer !== undefined) {
        // A stand-in for the one peer: enough to resolve, nothing more.
        const peerDir = path.join(modules, installedPeer)
        fs.mkdirSync(peerDir, { recursive: true })
        fs.writeFileSync(
          path.join(peerDir, 'package.json'),
          JSON.stringify({
            name: installedPeer,
            version: '0.0.0',
            types: 'index.d.ts',
          }),
        )
        fs.writeFileSync(path.join(peerDir, 'index.d.ts'), 'export {}\n')
      }
      fs.writeFileSync(
        path.join(project, 'consumer.ts'),
        [
          "import plugin from '@fro.bot/systematic'",
          "import tui from '@fro.bot/systematic/tui'",
          'export const tuiId: string = tui.id',
          'export const tuiSetup: (ctx: unknown) => unknown = tui.setup',
          'export const id: string = plugin.id',
          'export const setup: (ctx: unknown) => Promise<void> = plugin.setup',
          'export const server: (input: unknown) => Promise<unknown> = plugin.server',
          '',
        ].join('\n'),
      )
      fs.writeFileSync(
        path.join(project, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            target: 'ESNext',
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: true,
            skipLibCheck: false,
            noEmit: true,
            types: [],
          },
          include: ['consumer.ts'],
        }),
      )

      const tsc = spawnSync(
        path.join(ROOT_DIR, 'node_modules/.bin/tsc'),
        ['-p', project],
        { encoding: 'utf8', timeout: 120_000 },
      )

      expect(`${tsc.stdout}${tsc.stderr}`).toBe('')
      expect(tsc.status).toBe(0)
    })
  })

  test('emitted JavaScript contains no OpenCode runtime imports', () => {
    for (const filePath of listJavaScriptFiles(DIST_DIR)) {
      expect(
        runtimeOpenCodeImports(fs.readFileSync(filePath, 'utf8')),
        filePath,
      ).toEqual([])
    }
  })

  test('loads from an isolated npm install without optional peer dependencies', () => {
    const projectDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-opencode-load-'),
    )
    try {
      fs.writeFileSync(
        path.join(projectDir, 'package.json'),
        JSON.stringify({ type: 'module' }),
      )

      const install = spawnSync(
        'npm',
        [
          'install',
          '--omit=dev',
          '--ignore-scripts',
          '--no-audit',
          '--no-fund',
          '--package-lock=false',
          packedTarballPath,
        ],
        {
          cwd: projectDir,
          encoding: 'utf8',
          env: { ...process.env, npm_config_workspaces: 'false' },
          timeout: 120_000,
        },
      )
      expect(
        install.status,
        `npm install failed (exit ${install.status})\n--- stdout ---\n${install.stdout}\n--- stderr ---\n${install.stderr}`,
      ).toBe(0)
      for (const peer of OPTIONAL_PEERS) {
        expect(
          fs.existsSync(path.join(projectDir, 'node_modules', peer)),
          `${peer} should remain an optional peer in the isolated install`,
        ).toBe(false)
      }

      const load = spawnSync(
        'node',
        [
          '--input-type=module',
          '-e',
          "const m = await import('@fro.bot/systematic'); if (Object.keys(m).join(',') !== 'default') process.exit(2); const p = m.default; if (typeof p !== 'object' || p === null || typeof p.id !== 'string' || typeof p.setup !== 'function' || typeof p.server !== 'function') process.exit(1)",
        ],
        { cwd: projectDir, encoding: 'utf8', timeout: 30_000 },
      )
      expect(
        load.status,
        `bare node import failed (exit ${load.status})\n--- stdout ---\n${load.stdout}\n--- stderr ---\n${load.stderr}`,
      ).toBe(0)

      const loadTui = spawnSync(
        'node',
        [
          '--input-type=module',
          '-e',
          "const m = await import('@fro.bot/systematic/tui'); if (Object.keys(m).join(',') !== 'default') process.exit(2); const p = m.default; if (typeof p.id !== 'string' || typeof p.tui !== 'function' || typeof p.setup !== 'function') process.exit(1)",
        ],
        { cwd: projectDir, encoding: 'utf8', timeout: 30_000 },
      )
      expect(
        loadTui.status,
        `bare node import of ./tui failed (exit ${loadTui.status})\n--- stderr ---\n${loadTui.stderr}`,
      ).toBe(0)

      // The host's own resolver, as a v2 TUI uses it for an installed package.
      const installed = path.join(
        projectDir,
        'node_modules/@fro.bot/systematic',
      )
      const entrypoints = Host.resolve({ directory: installed })
      expect(entrypoints.tui).toBeDefined()
      expect(fs.realpathSync(fileUrlOrPath(entrypoints.tui))).toBe(
        fs.realpathSync(path.join(installed, 'dist/tui.js')),
      )
      expect(fs.realpathSync(fileUrlOrPath(entrypoints.server))).toBe(
        fs.realpathSync(path.join(installed, 'dist/index.js')),
      )

      for (const filePath of listJavaScriptFiles(
        path.join(projectDir, 'node_modules/@fro.bot/systematic/dist'),
      )) {
        expect(
          runtimeOpenCodeImports(fs.readFileSync(filePath, 'utf8')),
          filePath,
        ).toEqual([])
      }
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true })
    }
  }, 180_000)

  test('dist/pi.js default export is a function importable without OpenCode runtime values', async () => {
    const mod = (await import(pathToFileURL(DIST_PI).href)) as Record<
      string,
      unknown
    >
    expect(typeof mod.default).toBe('function')
    expect(Object.keys(mod).sort()).toEqual(['default'])
  })

  test('tarball contains dist/pi.js, dist/index.js, skills/**, agents/**', () => {
    const listing = Bun.spawnSync(['tar', 'tzf', packedTarballPath], {
      timeout: 30_000,
    })
    const entries = listing.stdout.toString().split('\n')

    expect(entries.some((e) => e === 'package/dist/index.js')).toBe(true)
    expect(entries.some((e) => e === 'package/dist/pi.js')).toBe(true)
    expect(entries.some((e) => e.startsWith('package/skills/'))).toBe(true)
    expect(entries.some((e) => e.startsWith('package/agents/'))).toBe(true)
  })

  test('tarball ships exactly the default persona files under dist/pi-subagents/agents, byte-equal to the fixtures', () => {
    const extractDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-pack-personas-'),
    )
    try {
      const extract = Bun.spawnSync(
        ['tar', 'xzf', packedTarballPath, '-C', extractDir],
        { timeout: 30_000 },
      )
      if (extract.exitCode !== 0) {
        throw new Error(`tar extraction failed: ${extract.stderr.toString()}`)
      }
      const packagedDir = path.join(extractDir, 'package', PACKAGED_AGENTS_PATH)
      const expected = expectedPackagedPersonas()

      expect(expected.length).toBeGreaterThan(0)
      expect(fs.readdirSync(packagedDir).sort()).toEqual(expected)
      for (const name of expected) {
        const packaged = fs.readFileSync(path.join(packagedDir, name))
        const fixture = fs.readFileSync(path.join(PERSONA_FIXTURE_DIR, name))
        expect(packaged.equals(fixture)).toBe(true)
      }
    } finally {
      fs.rmSync(extractDir, { recursive: true, force: true })
    }
  })

  test('every pi.subagents.agents path resolves inside the tarball', () => {
    const extractDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-pack-agents-path-'),
    )
    try {
      const extract = Bun.spawnSync(
        ['tar', 'xzf', packedTarballPath, '-C', extractDir],
        { timeout: 30_000 },
      )
      if (extract.exitCode !== 0) {
        throw new Error(`tar extraction failed: ${extract.stderr.toString()}`)
      }
      const extractedPkg = JSON.parse(
        fs.readFileSync(path.join(extractDir, 'package/package.json'), 'utf8'),
      ) as PackageJson
      const declared = extractedPkg.pi?.subagents?.agents ?? []

      expect(declared.length).toBeGreaterThan(0)
      for (const agentsDir of declared) {
        const resolved = path.join(extractDir, 'package', agentsDir)
        expect(fs.statSync(resolved).isDirectory()).toBe(true)
        expect(fs.readdirSync(resolved).some((f) => f.endsWith('.md'))).toBe(
          true,
        )
      }
    } finally {
      fs.rmSync(extractDir, { recursive: true, force: true })
    }
  })

  test('pi.extensions/pi.skills manifest paths resolve inside the tarball', () => {
    const extractDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-pack-extract-'),
    )
    try {
      const extract = Bun.spawnSync(
        ['tar', 'xzf', packedTarballPath, '-C', extractDir],
        { timeout: 30_000 },
      )
      if (extract.exitCode !== 0) {
        throw new Error(`tar extraction failed: ${extract.stderr.toString()}`)
      }
      const extractedPkg = JSON.parse(
        fs.readFileSync(path.join(extractDir, 'package/package.json'), 'utf8'),
      ) as PackageJson
      for (const ext of extractedPkg.pi?.extensions ?? []) {
        expect(fs.existsSync(path.join(extractDir, 'package', ext))).toBe(true)
      }
      for (const skillDir of extractedPkg.pi?.skills ?? []) {
        expect(fs.existsSync(path.join(extractDir, 'package', skillDir))).toBe(
          true,
        )
      }
    } finally {
      fs.rmSync(extractDir, { recursive: true, force: true })
    }
  })

  test('built dist/cli.js setup --harness pi configures a project-local .pi/settings.json', () => {
    const cwd = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-dist-cli-setup-'),
    )
    try {
      const result = Bun.spawnSync(
        ['bun', DIST_CLI, 'setup', '--harness', 'pi'],
        { cwd, timeout: 15_000 },
      )
      expect(result.exitCode).toBe(0)
      const written = JSON.parse(
        fs.readFileSync(path.join(cwd, '.pi/settings.json'), 'utf8'),
      ) as { packages?: unknown[] }
      expect(written.packages).toEqual(['npm:@fro.bot/systematic'])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })
})

/** The host's resolver may answer with a path or a `file:` URL. */
function fileUrlOrPath(entrypoint: string | undefined): string {
  if (entrypoint === undefined) throw new Error('no entrypoint')
  return entrypoint.startsWith('file:') ? fileURLToPath(entrypoint) : entrypoint
}

interface ProcessResult {
  stdout: string
  stderr: string
  exitCode: number
}

interface IsolatedFixture {
  tempRoot: string
  projectDir: string
  homeDir: string
  xdgConfigHome: string
  xdgDataHome: string
  xdgCacheHome: string
  xdgStateHome: string
}

function createIsolatedFixture(): IsolatedFixture {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-pi-'))
  const projectDir = path.join(tempRoot, 'project')
  const homeDir = path.join(tempRoot, 'home')
  const xdgConfigHome = path.join(tempRoot, 'xdg-config')
  const xdgDataHome = path.join(tempRoot, 'xdg-data')
  const xdgCacheHome = path.join(tempRoot, 'xdg-cache')
  const xdgStateHome = path.join(tempRoot, 'xdg-state')

  for (const dir of [
    projectDir,
    homeDir,
    xdgConfigHome,
    xdgDataHome,
    xdgCacheHome,
    xdgStateHome,
  ]) {
    fs.mkdirSync(dir, { recursive: true })
  }

  fs.writeFileSync(
    path.join(projectDir, 'package.json'),
    JSON.stringify(
      {
        name: 'systematic-pi-smoke-fixture',
        private: true,
        type: 'module',
      },
      null,
      2,
    ),
  )

  return {
    tempRoot,
    projectDir,
    homeDir,
    xdgConfigHome,
    xdgDataHome,
    xdgCacheHome,
    xdgStateHome,
  }
}

function runPiCommand(
  projectDir: string,
  homeDir: string,
  xdgConfigHome: string,
  xdgDataHome: string,
  xdgCacheHome: string,
  xdgStateHome: string,
  args: string[],
  input?: string,
): ProcessResult {
  const piCliPath = path.join(
    ROOT_DIR,
    'node_modules',
    '@earendil-works',
    'pi-coding-agent',
    'dist',
    'cli.js',
  )
  const result = spawnSync('node', [piCliPath, ...args], {
    cwd: projectDir,
    env: {
      ...process.env,
      HOME: homeDir,
      XDG_CONFIG_HOME: xdgConfigHome,
      XDG_DATA_HOME: xdgDataHome,
      XDG_CACHE_HOME: xdgCacheHome,
      XDG_STATE_HOME: xdgStateHome,
      npm_config_cache: path.join(homeDir, '.npm-cache'),
      npm_config_prefix: path.join(homeDir, '.npm-prefix'),
    },
    input,
    encoding: 'utf8',
    timeout: 120_000,
  })

  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    exitCode: result.status ?? -1,
  }
}

function createSmokeControlPackage(tempRoot: string): {
  tarballPath: string
  commandName: string
} {
  const packageDir = fs.mkdtempSync(path.join(tempRoot, 'pi-control-'))
  const distDir = path.join(packageDir, 'dist')
  const commandName = `pi-loader-smoke-${createHash('sha256')
    .update(packageDir)
    .digest('hex')
    .slice(0, 12)}`

  fs.mkdirSync(distDir, { recursive: true })
  fs.writeFileSync(
    path.join(packageDir, 'package.json'),
    JSON.stringify(
      {
        name: '@fro.bot/systematic-loader-smoke',
        version: '0.0.0',
        type: 'module',
        pi: {
          extensions: ['./dist/pi.js'],
        },
        files: ['dist'],
      },
      null,
      2,
    ),
  )
  fs.writeFileSync(
    path.join(distDir, 'pi.js'),
    `export default async function registerSmokeExtension(pi) {
  pi.registerCommand(${JSON.stringify(commandName)}, {
    description: 'Test-only Pi loader smoke command',
    handler: async () => {},
  })
}
`,
  )

  const packDir = fs.mkdtempSync(path.join(tempRoot, 'pi-control-pack-'))
  const pack = spawnSync(
    'npm',
    ['pack', '--pack-destination', packDir, '--silent'],
    {
      cwd: packageDir,
      encoding: 'utf8',
      timeout: 60_000,
    },
  )
  if (pack.status !== 0) {
    throw new Error(
      `npm pack failed for smoke control package (exit ${pack.status})\n--- stdout ---\n${pack.stdout}\n--- stderr ---\n${pack.stderr}`,
    )
  }

  const tarballName = pack.stdout.trim().split('\n').at(-1)
  if (!tarballName) {
    throw new Error('smoke control package pack produced no tarball filename')
  }

  return {
    tarballPath: path.join(packDir, tarballName),
    commandName,
  }
}

describe('Pi managed-install package-loader smoke', () => {
  let packedTarballPath: string
  let packTempDir: string | undefined

  beforeAll(() => {
    const build = spawnSync('bun', ['run', 'build'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      timeout: 120_000,
    })
    if (build.status !== 0) {
      throw new Error(
        `bun run build failed (exit ${build.status})\n--- stdout ---\n${build.stdout}\n--- stderr ---\n${build.stderr}`,
      )
    }

    packTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-pack-'))
    const pack = spawnSync(
      'npm',
      ['pack', '--pack-destination', packTempDir, '--silent'],
      {
        cwd: ROOT_DIR,
        encoding: 'utf8',
        timeout: 60_000,
      },
    )
    if (pack.status !== 0) {
      if (packTempDir) {
        fs.rmSync(packTempDir, { recursive: true, force: true })
      }
      throw new Error(
        `npm pack failed (exit ${pack.status})\n--- stdout ---\n${pack.stdout}\n--- stderr ---\n${pack.stderr}`,
      )
    }

    const tarballName = pack.stdout.trim().split('\n').at(-1)
    if (!tarballName) {
      if (packTempDir) {
        fs.rmSync(packTempDir, { recursive: true, force: true })
      }
      throw new Error('npm pack produced no tarball filename')
    }

    packedTarballPath = path.join(packTempDir, tarballName)
  }, 200_000)

  afterAll(() => {
    if (packTempDir) {
      fs.rmSync(packTempDir, { recursive: true, force: true })
    }
  })

  test('raw tarball loads fail while npm:file installs expose the smoke command', () => {
    if (!packedTarballPath) {
      throw new Error('packTarballOnce() has not run')
    }

    const rawFixture = createIsolatedFixture()
    const managedFixture = createIsolatedFixture()
    const smokeControlRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-pi-control-'),
    )
    const smokeControl = createSmokeControlPackage(smokeControlRoot)
    try {
      const rawInstall = runPiCommand(
        rawFixture.projectDir,
        rawFixture.homeDir,
        rawFixture.xdgConfigHome,
        rawFixture.xdgDataHome,
        rawFixture.xdgCacheHome,
        rawFixture.xdgStateHome,
        ['install', packedTarballPath, '-l', '--approve'],
      )
      expect(rawInstall.exitCode).toBe(0)

      const rawRpc = runPiCommand(
        rawFixture.projectDir,
        rawFixture.homeDir,
        rawFixture.xdgConfigHome,
        rawFixture.xdgDataHome,
        rawFixture.xdgCacheHome,
        rawFixture.xdgStateHome,
        ['--mode', 'rpc', '--no-session', '--approve'],
        '{"type":"get_commands"}\n',
      )
      expect(rawRpc.exitCode).toBe(1)
      expect(rawRpc.stderr).toContain('Failed to load extension')
      expect(rawRpc.stderr).toContain(packedTarballPath)

      const installSpec = `npm:@fro.bot/systematic@file:${packedTarballPath}`

      const managedInstall = runPiCommand(
        managedFixture.projectDir,
        managedFixture.homeDir,
        managedFixture.xdgConfigHome,
        managedFixture.xdgDataHome,
        managedFixture.xdgCacheHome,
        managedFixture.xdgStateHome,
        ['install', installSpec, '-l', '--approve'],
      )
      expect(managedInstall.exitCode).toBe(0)

      const controlInstall = runPiCommand(
        managedFixture.projectDir,
        managedFixture.homeDir,
        managedFixture.xdgConfigHome,
        managedFixture.xdgDataHome,
        managedFixture.xdgCacheHome,
        managedFixture.xdgStateHome,
        [
          'install',
          `npm:@fro.bot/systematic-loader-smoke@file:${smokeControl.tarballPath}`,
          '-l',
          '--approve',
        ],
      )
      expect(controlInstall.exitCode).toBe(0)

      const rpc = runPiCommand(
        managedFixture.projectDir,
        managedFixture.homeDir,
        managedFixture.xdgConfigHome,
        managedFixture.xdgDataHome,
        managedFixture.xdgCacheHome,
        managedFixture.xdgStateHome,
        ['--mode', 'rpc', '--no-session', '--approve'],
        '{"type":"get_commands"}\n',
      )
      expect(rpc.exitCode).toBe(0)

      const responseLine = rpc.stdout
        .trim()
        .split('\n')
        .find((line) => line.includes('"command":"get_commands"'))
      expect(responseLine).toBeDefined()

      const response = JSON.parse(responseLine ?? '{}') as {
        success?: boolean
        data?: { commands?: Array<{ name?: string; source?: string }> }
      }
      expect(response.success).toBe(true)

      const command = response.data?.commands?.find(
        (entry) => entry.name === smokeControl.commandName,
      )
      expect(command).toMatchObject({
        name: smokeControl.commandName,
        source: 'extension',
      })
    } finally {
      fs.rmSync(rawFixture.tempRoot, { recursive: true, force: true })
      fs.rmSync(managedFixture.tempRoot, { recursive: true, force: true })
      fs.rmSync(smokeControlRoot, { recursive: true, force: true })
    }
  }, 30_000)

  test('bundled skills are discoverable via pi.skills, including sub-file references', () => {
    if (!packedTarballPath) {
      throw new Error('packTarballOnce() has not run')
    }

    const fixture = createIsolatedFixture()
    try {
      const installSpec = `npm:@fro.bot/systematic@file:${packedTarballPath}`
      const install = runPiCommand(
        fixture.projectDir,
        fixture.homeDir,
        fixture.xdgConfigHome,
        fixture.xdgDataHome,
        fixture.xdgCacheHome,
        fixture.xdgStateHome,
        ['install', installSpec, '-l', '--approve'],
      )
      expect(install.exitCode).toBe(0)

      const rpc = runPiCommand(
        fixture.projectDir,
        fixture.homeDir,
        fixture.xdgConfigHome,
        fixture.xdgDataHome,
        fixture.xdgCacheHome,
        fixture.xdgStateHome,
        ['--mode', 'rpc', '--no-session', '--approve'],
        '{"type":"get_commands"}\n',
      )
      expect(rpc.exitCode).toBe(0)

      const responseLine = rpc.stdout
        .trim()
        .split('\n')
        .find((line) => line.includes('"command":"get_commands"'))
      expect(responseLine).toBeDefined()

      const response = JSON.parse(responseLine ?? '{}') as {
        success?: boolean
        data?: {
          commands?: Array<{
            name?: string
            source?: string
            sourceInfo?: { path?: string; baseDir?: string }
          }>
        }
      }
      expect(response.success).toBe(true)

      const cePlanCommand = response.data?.commands?.find(
        (entry) => entry.name === 'skill:ce:plan',
      )
      expect(cePlanCommand).toMatchObject({
        name: 'skill:ce:plan',
        source: 'skill',
      })

      const skillMdPath = cePlanCommand?.sourceInfo?.path
      const packageBaseDir = cePlanCommand?.sourceInfo?.baseDir
      expect(typeof skillMdPath).toBe('string')
      expect(typeof packageBaseDir).toBe('string')
      if (typeof packageBaseDir === 'string') {
        expect(fs.existsSync(path.join(packageBaseDir, 'package.json'))).toBe(
          true,
        )
      }

      if (typeof skillMdPath !== 'string') {
        throw new Error('ce:plan sourceInfo.path missing')
      }
      expect(fs.existsSync(skillMdPath)).toBe(true)

      const skillMdBody = fs.readFileSync(skillMdPath, 'utf8')
      expect(skillMdBody).toContain('references/universal-planning.md')

      const skillDir = path.dirname(skillMdPath)
      const referencePath = path.resolve(
        skillDir,
        'references/universal-planning.md',
      )
      expect(referencePath.startsWith(`${skillDir}${path.sep}`)).toBe(true)
      expect(fs.existsSync(referencePath)).toBe(true)

      const referenceBody = fs.readFileSync(referencePath, 'utf8')
      expect(referenceBody).toContain('# Universal Planning Workflow')
    } finally {
      fs.rmSync(fixture.tempRoot, { recursive: true, force: true })
    }
  }, 30_000)
})
