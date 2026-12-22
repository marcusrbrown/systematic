import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { PluginInput } from '@opencode-ai/plugin'
import { createOpenCodeV1Hooks } from '../../src/lib/opencode-v1.js'
import {
  createSlimPreflight,
  findSlimDeclaration,
  formatSlimWarning,
  SLIM_PACKAGE_NAME,
} from '../../src/lib/slim-preflight.js'
import {
  ORIGINAL_CONFIG_DIR,
  ORIGINAL_HOMEDIR,
  PACKAGE_ROOT,
} from '../helpers/slim-preflight-shared.js'

let tempRoot: string
let projectDir: string
let homeDir: string

beforeEach(() => {
  tempRoot = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'slim-preflight-'),
  )
  projectDir = path.join(tempRoot, 'project')
  homeDir = path.join(tempRoot, 'home')
  fs.mkdirSync(projectDir, { recursive: true })
  fs.mkdirSync(path.join(homeDir, '.config/opencode'), { recursive: true })
  process.env.OPENCODE_CONFIG_DIR = path.join(tempRoot, 'config')
  fs.mkdirSync(process.env.OPENCODE_CONFIG_DIR, { recursive: true })
  os.homedir = () => homeDir
})

afterEach(() => {
  os.homedir = ORIGINAL_HOMEDIR
  if (ORIGINAL_CONFIG_DIR === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = ORIGINAL_CONFIG_DIR
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function find(plugins: unknown): string | undefined {
  return findSlimDeclaration(plugins, { directory: projectDir, homeDir })
}

/** A plugin directory on disk, with an optional package.json name. */
function makePluginDir(
  relative: string,
  packageName?: string,
  files: string[] = [],
): string {
  const dir = path.join(tempRoot, relative)
  fs.mkdirSync(dir, { recursive: true })
  if (packageName !== undefined) {
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: packageName }),
    )
  }
  for (const file of files) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), '')
  }
  return dir
}

describe('findSlimDeclaration: package names', () => {
  test.each([
    'oh-my-opencode-slim',
    'oh-my-opencode-slim@latest',
    'oh-my-opencode-slim@3.0.7',
    'oh-my-opencode-slim@^3.0.0',
    'oh-my-opencode-slim@beta',
    'oh-my-opencode-slim@>=3',
  ])('%s is Slim', (entry) => {
    expect(find([entry])).toBe(entry)
  })

  test('the name is exact: a longer or prefixed name is not Slim', () => {
    for (const entry of [
      'oh-my-opencode-slim-extras',
      'oh-my-opencode-slim-extras@1.0.0',
      'my-oh-my-opencode-slim',
      'oh-my-opencode',
      'oh-my-opencode-slimmer',
      '@scope/oh-my-opencode-slim',
      '@scope/oh-my-opencode-slim@1.0.0',
      '@fro.bot/systematic',
      '@fro.bot/systematic@3.40.0',
      'oh-my-opencode-slim.js',
      '',
      '@',
    ]) {
      expect(find([entry]), entry).toBeUndefined()
    }
  })

  test('a plugin entry written as a name and options is read by its name, and the options are not printed', () => {
    const entry = ['oh-my-opencode-slim@3.0.7', { apiKey: 'sk-secret-value' }]
    expect(find([entry])).toBe('oh-my-opencode-slim@3.0.7')
    const text = formatSlimWarning(find([entry]) as string)
    expect(text).not.toContain('sk-secret-value')
  })

  test('the first Slim entry is the one named', () => {
    expect(
      find([
        '@fro.bot/systematic',
        'oh-my-opencode-slim@1',
        'oh-my-opencode-slim@2',
      ]),
    ).toBe('oh-my-opencode-slim@1')
  })

  test.each([
    ['not a list', 'oh-my-opencode-slim'],
    ['a record', { 'oh-my-opencode-slim': true }],
    ['null', null],
    ['undefined', undefined],
    ['a number', 7],
    ['an empty list', []],
    ['a list of non-entries', [1, null, {}, [], [7], true]],
  ])('%s declares nothing', (_name, plugins) => {
    expect(find(plugins)).toBeUndefined()
  })

  test('is decided by the declaration alone, never by the package cache', () => {
    // A Slim install sitting in the cache and node_modules is not a declaration.
    makePluginDir(
      'home/.cache/opencode/packages/oh-my-opencode-slim@3.0.7',
      'oh-my-opencode-slim',
    )
    makePluginDir(
      'project/node_modules/oh-my-opencode-slim',
      'oh-my-opencode-slim',
    )
    expect(find(['@fro.bot/systematic'])).toBeUndefined()
  })
})

describe('findSlimDeclaration: local paths', () => {
  test('a directory named for Slim is Slim, as a path, a relative path and a file URL', () => {
    const dir = makePluginDir('checkouts/oh-my-opencode-slim')
    expect(find([dir])).toBe(dir)
    expect(find([`${dir}/`])).toBe(`${dir}/`)
    const relative = path.relative(projectDir, dir)
    expect(find([`./${relative}`])).toBe(`./${relative}`)
    expect(find([`../checkouts/oh-my-opencode-slim`])).toBe(
      '../checkouts/oh-my-opencode-slim',
    )
    const url = pathToFileURL(dir).href
    expect(find([url])).toBe(url)
  })

  test('a path that does not exist but is named for Slim is still Slim', () => {
    const missing = path.join(tempRoot, 'gone/oh-my-opencode-slim')
    expect(find([missing])).toBe(missing)
  })

  test('a directory whose package.json names Slim is Slim, whatever the directory is called', () => {
    const dir = makePluginDir('checkouts/my-fork', 'oh-my-opencode-slim')
    expect(find([dir])).toBe(dir)
  })

  test('an entry file inside a Slim package is Slim', () => {
    const dir = makePluginDir('checkouts/some-fork', 'oh-my-opencode-slim', [
      'dist/index.js',
    ])
    const entry = path.join(dir, 'dist/index.js')
    expect(find([entry])).toBe(entry)
    const nested = path.join(dir, 'src/deep/x.ts')
    fs.mkdirSync(path.dirname(nested), { recursive: true })
    fs.writeFileSync(nested, '')
    expect(find([nested])).toBe(nested)
  })

  test('a file URL to an entry file of a Slim package is Slim', () => {
    const dir = makePluginDir('checkouts/other-fork', 'oh-my-opencode-slim', [
      'index.js',
    ])
    const url = pathToFileURL(path.join(dir, 'index.js')).href
    expect(find([url])).toBe(url)
  })

  test('a ~ path resolves against the home directory', () => {
    makePluginDir('home/dev/renamed', 'oh-my-opencode-slim')
    expect(find(['~/dev/renamed'])).toBe('~/dev/renamed')
  })

  test('a Slim-named directory does not make Systematic look like Slim, and a package named otherwise is not Slim', () => {
    const systematic = makePluginDir(
      'checkouts/systematic',
      '@fro.bot/systematic',
      ['src/index.ts'],
    )
    expect(find([systematic])).toBeUndefined()
    expect(find([path.join(systematic, 'src/index.ts')])).toBeUndefined()
    const lookalike = makePluginDir(
      'checkouts/oh-my-opencode-slim-extras',
      'oh-my-opencode-slim-extras',
    )
    expect(find([lookalike])).toBeUndefined()
  })

  test('an unreadable or malformed package.json is not Slim and never throws', () => {
    const dir = makePluginDir('checkouts/broken')
    fs.writeFileSync(path.join(dir, 'package.json'), '{ not json')
    const empty = makePluginDir('checkouts/empty')
    fs.writeFileSync(path.join(empty, 'package.json'), '[]')
    const numeric = makePluginDir('checkouts/numeric')
    fs.writeFileSync(
      path.join(numeric, 'package.json'),
      JSON.stringify({ name: 7 }),
    )
    for (const entry of [dir, empty, numeric]) {
      expect(find([entry])).toBeUndefined()
    }
  })

  test('the walk up for a package.json is bounded and stops at the first one it finds', () => {
    // A Slim package.json far above, with a different package between: not Slim.
    const top = makePluginDir('outer', 'oh-my-opencode-slim')
    const inner = path.join(top, 'a/b/c/d/e/f')
    fs.mkdirSync(inner, { recursive: true })
    expect(find([inner])).toBeUndefined()
    const middle = makePluginDir('outer2/pkg', 'unrelated')
    fs.writeFileSync(
      path.join(tempRoot, 'outer2/package.json'),
      JSON.stringify({ name: 'oh-my-opencode-slim' }),
    )
    expect(find([path.join(middle, 'x')])).toBeUndefined()
  })

  test('a malformed file URL or path never throws', () => {
    for (const entry of [
      'file://%zz',
      'file:///',
      '/',
      '~',
      '.',
      '..',
      'C:\\\\',
    ]) {
      expect(() => find([entry])).not.toThrow()
    }
  })
})

describe('formatSlimWarning', () => {
  const text = formatSlimWarning('oh-my-opencode-slim@3.0.7')

  test('names the declaration, the conflict and both fixes', () => {
    expect(text).toStartWith('[systematic] ')
    expect(text).toContain('"oh-my-opencode-slim@3.0.7"')
    for (const agent of [
      'explorer',
      'oracle',
      'designer',
      'fixer',
      'orchestrator',
    ]) {
      expect(text).toContain(agent)
    }
    expect(text).toMatch(/remove oh-my-opencode-slim from the `plugin` list/i)
    expect(text).toContain('disabled_agents')
    expect(text).toMatch(/restart OpenCode/i)
    expect(text).toMatch(/Systematic continues to load/)
  })

  test('is one line, so one warning is one log entry', () => {
    expect(text).not.toContain('\n')
  })

  test('cannot be made to carry control characters or a long line by a hostile entry', () => {
    const hostile = formatSlimWarning(
      `oh-my-opencode-slim\n\u001b[31mINJECT\u0007${'x'.repeat(500)}`,
    )
    const codes = Array.from(hostile, (char) => char.codePointAt(0) ?? 0)
    expect(codes.some((code) => code < 0x20 || code === 0x7f)).toBe(false)
    // The declaration is cut to 200 characters, so the line grows by no more.
    expect(hostile.length).toBeLessThan(formatSlimWarning('x').length + 250)
  })

  test('the package name constant is the one the matcher uses', () => {
    expect(SLIM_PACKAGE_NAME).toBe('oh-my-opencode-slim')
    expect(find([SLIM_PACKAGE_NAME])).toBe(SLIM_PACKAGE_NAME)
  })
})

describe('the local package.json read is bounded', () => {
  test('a package.json larger than the cap is read as no match, even when it names Slim first', () => {
    const dir = path.join(tempRoot, 'big-plugin')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({
        name: SLIM_PACKAGE_NAME,
        pad: 'x'.repeat(256 * 1024),
      }),
    )
    expect(find([dir])).toBeUndefined()
  })

  test('a package.json that is a directory or is unreadable is no match and never throws', () => {
    const asDir = path.join(tempRoot, 'dir-plugin')
    fs.mkdirSync(path.join(asDir, 'package.json'), { recursive: true })
    expect(() => find([asDir])).not.toThrow()
    expect(find([asDir])).toBeUndefined()
  })

  test('a normal package.json that names Slim still matches', () => {
    const dir = makePluginDir('ok-plugin', SLIM_PACKAGE_NAME)
    expect(find([dir])).toBe(dir)
  })
})

describe('createSlimPreflight', () => {
  let warn: ReturnType<typeof spyOn<Console, 'warn'>>

  beforeEach(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  function preflight(emitted: boolean) {
    const run = createSlimPreflight({ directory: projectDir, homeDir })
    return (hostConfig: unknown) => run(hostConfig, emitted)
  }

  test('with the orchestrator emitted and Slim declared it warns once, naming the declaration', () => {
    preflight(true)({
      plugin: ['@fro.bot/systematic', 'oh-my-opencode-slim@3.0.7'],
    })
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toBe(
      formatSlimWarning('oh-my-opencode-slim@3.0.7'),
    )
  })

  test('with the orchestrator not emitted it reads nothing and says nothing', () => {
    const config = {
      get plugin(): unknown {
        throw new Error(
          'read the plugin list with the orchestrator not emitted',
        )
      },
    }
    expect(() => preflight(false)(config)).not.toThrow()
    expect(warn).not.toHaveBeenCalled()
  })

  test('a clean plugin list is silent', () => {
    preflight(true)({ plugin: ['@fro.bot/systematic'] })
    preflight(true)({})
    preflight(true)({ plugin: [] })
    expect(warn).not.toHaveBeenCalled()
  })

  test('it warns once per init however many times the config hook runs', () => {
    const run = preflight(true)
    const config = { plugin: ['oh-my-opencode-slim'] }
    run(config)
    run(config)
    run({ plugin: ['oh-my-opencode-slim@2'] })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('a Slim that appears only on a later run is still warned about, once', () => {
    const run = preflight(true)
    run({ plugin: ['@fro.bot/systematic'] })
    expect(warn).not.toHaveBeenCalled()
    run({ plugin: ['@fro.bot/systematic', 'oh-my-opencode-slim'] })
    run({ plugin: ['@fro.bot/systematic', 'oh-my-opencode-slim'] })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('two inits each warn once', () => {
    preflight(true)({ plugin: ['oh-my-opencode-slim'] })
    preflight(true)({ plugin: ['oh-my-opencode-slim'] })
    expect(warn).toHaveBeenCalledTimes(2)
  })

  test('it never throws, whatever the host hands it', () => {
    const run = preflight(true)
    for (const value of [
      undefined,
      null,
      5,
      'x',
      [],
      { plugin: 5 },
      { plugin: [Symbol('s')] },
    ]) {
      expect(() => run(value)).not.toThrow()
    }
    expect(warn).not.toHaveBeenCalled()
  })

  test('a failing log channel does not escape', () => {
    warn.mockImplementation(() => {
      throw new Error('stderr closed')
    })
    expect(() =>
      preflight(true)({ plugin: ['oh-my-opencode-slim'] }),
    ).not.toThrow()
  })
})

// ── The v1 adapter ───────────────────────────────────────────────────────────

function writeConfig(value: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(process.env.OPENCODE_CONFIG_DIR as string, 'systematic.json'),
    JSON.stringify(value),
  )
}

async function v1Hooks() {
  const client = { app: { log: async () => undefined } }
  const hooks = await createOpenCodeV1Hooks(
    { client, directory: projectDir } as unknown as PluginInput,
    { packageRoot: PACKAGE_ROOT },
  )
  return hooks as unknown as {
    config(config: Record<string, unknown>): Promise<void>
  }
}

describe('OpenCode v1 config hook', () => {
  let warn: ReturnType<typeof spyOn<Console, 'warn'>>

  beforeEach(() => {
    warn = spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warn.mockRestore()
  })

  function slimWarnings(): string[] {
    return warn.mock.calls
      .map((call) => String(call[0]))
      .filter((line) => line.includes('oh-my-opencode-slim'))
  }

  test.each([
    ['Slim first', ['oh-my-opencode-slim@3.0.7', '@fro.bot/systematic']],
    ['Slim last', ['@fro.bot/systematic', 'oh-my-opencode-slim@3.0.7']],
    ['Slim alone', ['oh-my-opencode-slim']],
  ])(
    'with %s in the merged plugin list, one warning names it and the fix',
    async (_name, plugin) => {
      writeConfig({})
      const hooks = await v1Hooks()
      await hooks.config({ plugin })
      const found = slimWarnings()
      expect(found).toHaveLength(1)
      expect(found[0]).toContain(
        plugin.find((entry) =>
          entry.startsWith('oh-my-opencode-slim'),
        ) as string,
      )
      expect(found[0]).toMatch(
        /remove oh-my-opencode-slim from the `plugin` list/i,
      )
      expect(found[0]).toContain('disabled_agents')
      expect(found[0]).toMatch(/restart OpenCode/i)
    },
  )

  test('the warning is once per init across repeated config hooks', async () => {
    writeConfig({})
    const hooks = await v1Hooks()
    await hooks.config({ plugin: ['oh-my-opencode-slim'] })
    await hooks.config({ plugin: ['oh-my-opencode-slim'] })
    expect(slimWarnings()).toHaveLength(1)
  })

  test('with the warning shown the orchestrator and roles are still emitted, and nothing is blocked', async () => {
    writeConfig({})
    const hooks = await v1Hooks()
    const config: Record<string, unknown> = { plugin: ['oh-my-opencode-slim'] }
    await hooks.config(config)
    expect(slimWarnings()).toHaveLength(1)
    const agents = config.agent as Record<string, { mode?: string }>
    for (const name of [
      'orchestrator',
      'explorer',
      'oracle',
      'designer',
      'fixer',
      'councillor',
    ]) {
      expect(agents[name], name).toBeDefined()
    }
    expect(agents.orchestrator?.mode).toBe('primary')
    expect(config.default_agent).toBe('orchestrator')
  })

  test.each([
    [
      'disabled_agents lists the orchestrator',
      { disabled_agents: ['orchestrator'] },
    ],
    [
      'an overlay disables the orchestrator',
      { agents: { orchestrator: { disable: true } } },
    ],
  ])(
    'with the orchestrator disabled (%s) and Slim declared there is no warning',
    async (_label, config) => {
      writeConfig(config)
      const hooks = await v1Hooks()
      await hooks.config({ plugin: ['oh-my-opencode-slim'] })
      expect(slimWarnings()).toEqual([])
    },
  )

  test('disabling only a role does not silence the warning', async () => {
    writeConfig({ disabled_agents: ['explorer'] })
    const hooks = await v1Hooks()
    await hooks.config({ plugin: ['oh-my-opencode-slim'] })
    expect(slimWarnings()).toHaveLength(1)
  })

  test('a clean plugin list loads with no warning', async () => {
    writeConfig({})
    const hooks = await v1Hooks()
    await hooks.config({ plugin: ['@fro.bot/systematic'] })
    expect(
      warn.mock.calls
        .map((call) => String(call[0]))
        .filter((line) => /slim/i.test(line)),
    ).toEqual([])
  })

  test('a host config without a plugin list is fine', async () => {
    writeConfig({})
    const hooks = await v1Hooks()
    await hooks.config({})
    expect(slimWarnings()).toEqual([])
  })

  test('a Slim local path declaration warns', async () => {
    writeConfig({})
    const dir = makePluginDir('checkouts/oh-my-opencode-slim')
    const hooks = await v1Hooks()
    await hooks.config({ plugin: [dir] })
    expect(slimWarnings()).toHaveLength(1)
    expect(slimWarnings()[0]).toContain(dir)
  })
})

describe('the Slim warning diagnostic', () => {
  test('is printed once, as one argument', () => {
    const run = createSlimPreflight({ directory: projectDir, homeDir })
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      run({ plugin: [`${SLIM_PACKAGE_NAME}@1.0.0`] }, true)
      run({ plugin: [`${SLIM_PACKAGE_NAME}@1.0.0`] }, true)
      expect(warnSpy.mock.calls as unknown[][]).toEqual([
        [formatSlimWarning(`${SLIM_PACKAGE_NAME}@1.0.0`)],
      ])
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('goes to a reporter as something the person can fix', () => {
    const reported: unknown[][] = []
    const run = createSlimPreflight(
      { directory: projectDir, homeDir },
      (...args) => reported.push(args),
    )
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      run({ plugin: [SLIM_PACKAGE_NAME] }, true)
      expect(warnSpy.mock.calls).toEqual([])
    } finally {
      warnSpy.mockRestore()
    }

    expect(reported).toEqual([
      [
        formatSlimWarning(SLIM_PACKAGE_NAME),
        {
          noticeClass: 'fixable',
          identity: { kind: 'slim-declared', subject: SLIM_PACKAGE_NAME },
          toast: `${SLIM_PACKAGE_NAME} registers the same agents as Systematic. Remove it from the \`plugin\` list, or set \`disabled_agents\` in systematic.json, then restart OpenCode.`,
        },
      ],
    ])
  })

  test('does not reach the host when the reporter throws', () => {
    const run = createSlimPreflight({ directory: projectDir, homeDir }, () => {
      throw new Error('sink broke')
    })

    expect(() => run({ plugin: [SLIM_PACKAGE_NAME] }, true)).not.toThrow()
  })
})
