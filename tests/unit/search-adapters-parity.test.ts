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

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  CreateAgentSessionOptions,
  CreateAgentSessionResult,
  ExtensionAPI,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'

import type { PluginInput } from '@opencode-ai/plugin'
import { Type } from 'typebox'

import { runClaudeCodeSearch } from '../../src/claude-code-search.js'
import { loadSearchSettingsForCli, searchCliInputs } from '../../src/cli.js'
import { createOpenCodeV1Hooks } from '../../src/lib/opencode-v1.js'

import { REAL_PI_DELEGATE_SESSION_RUNTIME } from '../../src/lib/pi-delegate-session.js'
import {
  runSearchCli,
  SEARCH_CLI_DISABLED_NOTICE,
} from '../../src/lib/search-cli.js'
import {
  MAX_LIMIT,
  runSearch,
  SEARCH_ERRORS,
  SEARCH_NOTICES,
} from '../../src/lib/search-core.js'
import {
  createPiSearchTool,
  createSearchTool,
} from '../../src/lib/search-tool.js'
import type { UserLevelConfigDirOptions } from '../../src/lib/search-user-config.js'
import piExtension from '../../src/pi.js'

import {
  allSurfaces,
  builtBinHome,
  createBinSurface,
  createCliSurface,
  createPiSurface,
  createV1Surface,
  createV2Host,
  createV2Surface,
  EXTERNAL_QUERY,
  everySurface,
  expectIdentical,
  externalTexts,
  inDirectory,
  initPi,
  isolatedHome,
  type LocationsFixture,
  makeExternalProject,
  makeLocationsFixture,
  makeMixedProject,
  makeProject,
  PACKAGE_ROOT,
  piCall,
  QUERY,
  realConfigDir,
  realHomedir,
  temp,
  toolContext,
  withCustomDir,
  writeDoc,
  writeJson,
  writeProjectSearch,
  writeUserConfig,
} from '../helpers/search-adapters-parity-shared.js'

const NO_PROJECT_NOTE_PATTERN = /no project directory/i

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

/** The `Notes:` lines of a reply. */
function noteLines(text: string | undefined): string[] {
  return (text ?? '').split('\n').filter((line) => line.startsWith('Notes:'))
}

describe('search adapters parity (AE5: v1, v2, Pi, CLI, bin)', () => {
  test('the same query over one corpus yields byte-identical text on every surface', async () => {
    const root = makeProject()
    const surfaces = await everySurface(root)
    const texts = await Promise.all(
      surfaces.map((surface) => surface.search(root, { query: QUERY })),
    )

    expect(texts[0]).toContain('docs/solutions/parity-a.md')
    expect(texts[0]).toContain('Zebra crossing flake')
    for (const text of texts) expect(text).toBe(texts[0] as string)
  })

  test('kind and limit pass through every surface to the same result', async () => {
    const root = makeProject()
    const surfaces = await everySurface(root)
    const texts = await Promise.all(
      surfaces.map((surface) =>
        surface.search(root, { query: QUERY, kind: 'solution', limit: 1 }),
      ),
    )
    for (const text of texts) expect(text).toBe(texts[0] as string)
    expect(texts[0]).toContain('parity-a.md')
    expect(texts[0]).not.toContain('parity-b.md')
  })

  test('limit 0 and limit 21 get the core fixed error on every surface', async () => {
    const root = makeProject()
    for (const surface of await everySurface(root)) {
      for (const limit of [0, MAX_LIMIT + 1, 2.5, 'x']) {
        const text = await surface.search(root, { query: QUERY, limit })
        expect(text).toBe(SEARCH_ERRORS.limitInvalid)
      }
    }
  })

  test('an empty query and an unknown kind get the core fixed errors', async () => {
    const root = makeProject()
    for (const surface of await everySurface(root)) {
      expect(await surface.search(root, { query: '   ' })).toBe(
        SEARCH_ERRORS.queryEmpty,
      )
      for (const kind of ['bogus', 'ALL', 'all ', '']) {
        expect(await surface.search(root, { query: 'a', kind })).toBe(
          SEARCH_ERRORS.kindUnknown,
        )
      }
    }
  })

  test('a doc written between two calls appears in the second on every surface', async () => {
    const root = makeProject()
    const surfaces = await everySurface(root)
    for (const surface of surfaces) {
      expect(await surface.search(root, { query: 'quokkaword' })).not.toContain(
        'quokka-note.md',
      )
    }
    writeDoc(root, 'quokka-note.md', '---\ntitle: Quokkaword\n---\n\nbody\n')
    for (const surface of surfaces) {
      expect(await surface.search(root, { query: 'quokkaword' })).toContain(
        'quokka-note.md',
      )
    }
  })

  test('every adapter makes no permission request', async () => {
    // The stub contexts throw from `ask` and `permission.assert`, so a
    // prompt would surface as a failure text instead of results.
    const root = makeProject()
    for (const surface of await allSurfaces(root)) {
      const text = await surface.search(root, { query: QUERY })
      expect(text).toContain('parity-a.md')
    }
  })
})

describe('search adapters parity: unreadable config', () => {
  test('an invalid user search block gives identical text, with the config unreadable note, on all five surfaces', async () => {
    writeUserConfig({ search: { enabled: 'SECRET-VALUE-no' } })
    // The loaders warn once per load; this test is about the result text.
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const root = makeProject()
      const surfaces = await everySurface(root)
      const texts = await Promise.all(
        surfaces.map((surface) => surface.search(root, { query: QUERY })),
      )

      expect(texts[0]).toContain('Notes: config unreadable')
      expect(texts[0]).toContain('docs/solutions/parity-a.md')
      expect(texts[0]).not.toContain('Lanes')
      surfaces.forEach((surface, index) => {
        expect([surface.name, texts[index]]).toEqual([
          surface.name,
          texts[0] as string,
        ])
      })
      expect(texts.join('\n')).not.toContain('SECRET-VALUE')
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('a readable config adds no note on any surface', async () => {
    writeUserConfig({ search: { enabled: true } })
    const root = makeProject()
    for (const surface of await everySurface(root)) {
      expect(await surface.search(root, { query: QUERY })).not.toContain(
        'config unreadable',
      )
    }
  })
})

describe('search adapters: start directory', () => {
  test('v1 searches context.directory, not the init directory', async () => {
    const root = makeProject()
    const v1 = await createV1Surface()
    expect(await v1.search(root, { query: QUERY })).toContain('parity-a.md')
  })

  test('v1 with a context that carries no directory returns the no-project note and does not search the init directory', async () => {
    const initDir = makeProject()
    const hooks = await createOpenCodeV1Hooks(
      {
        client: { app: { log: async () => {} } },
        directory: initDir,
      } as unknown as PluginInput,
      { packageRoot: PACKAGE_ROOT },
    )
    const tool = hooks.tool?.systematic_search
    if (tool === undefined) throw new Error('v1 did not register the tool')
    const { directory: _omitted, ...withoutDirectory } = toolContext(initDir)
    const result = await tool.execute(
      { query: QUERY } as never,
      withoutDirectory as never,
    )
    const text = typeof result === 'string' ? result : result.output
    expect(text).toMatch(NO_PROJECT_NOTE_PATTERN)
    expect(text).not.toContain('parity-a.md')
  })

  test('two Pi calls with different cwd search their own projects', async () => {
    const first = makeProject()
    const second = temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'search-pi-b-'))),
    )
    fs.mkdirSync(path.join(second, '.git'))
    writeDoc(second, 'other.md', '---\ntitle: Quokka only here\n---\n\nbody\n')
    const pi = await createPiSurface()

    expect(await pi.search(first, { query: 'zebra' })).toContain('parity-a.md')
    const secondText = await pi.search(second, { query: 'quokka' })
    expect(secondText).toContain('other.md')
    expect(secondText).not.toContain('parity-a.md')
  })

  test('v2 with no location directory returns a no-project note and does not throw', async () => {
    const host = await createV2Host(undefined)
    const tool = host.tool
    if (tool === undefined) throw new Error('v2 did not register the tool')
    const result = await tool.execute(
      { query: QUERY },
      {
        sessionID: 's',
        agent: 'a',
        messageID: 'm',
        id: 'c',
        progress: async () => {},
      },
    )
    expect(result.content).toMatch(NO_PROJECT_NOTE_PATTERN)
    expect(result.content).not.toContain('parity-a.md')
  })
})

describe('search adapters: registration', () => {
  test('v1 keys the tool map with the skill, search and child-control tools and adds only the resume hook', async () => {
    const hooks = await createOpenCodeV1Hooks(
      {
        client: { app: { log: async () => {} } },
        directory: makeProject(),
      } as unknown as PluginInput,
      { packageRoot: PACKAGE_ROOT },
    )
    await (hooks.config as (config: unknown) => Promise<void>)({})
    expect(Object.keys(hooks.tool ?? {}).sort()).toEqual([
      'systematic_search',
      'systematic_skill',
      'systematic_task_cancel',
      'systematic_task_message',
      'systematic_task_status',
    ])
    expect(Object.keys(hooks).sort()).toEqual([
      'config',
      'experimental.chat.messages.transform',
      'experimental.chat.system.transform',
      'tool',
      'tool.execute.after',
      'tool.execute.before',
    ])
  })

  test('v2 registers the tool with codemode off and a plain-integer limit', async () => {
    const host = await createV2Host(makeProject())
    const tool = host.tool
    if (tool === undefined) throw new Error('v2 did not register the tool')
    expect(tool.options).toEqual({ codemode: false })
    const properties = tool.input.properties as Record<
      string,
      Record<string, unknown>
    >
    expect(properties.limit?.type).toBe('integer')
    expect(properties.limit).not.toHaveProperty('minimum')
    expect(properties.limit).not.toHaveProperty('maximum')
    expect(String(properties.limit?.description)).toContain('1 to 20')
    expect(tool.input.required).toEqual(['query'])
  })

  test('Pi registers search with a plain-integer limit', async () => {
    const host = await initPi()
    const tool = host.tool
    if (tool === undefined) throw new Error('Pi did not register the tool')
    const schema = tool.parameters as unknown as {
      properties: Record<string, Record<string, unknown>>
      required?: string[]
    }
    expect(schema.properties.limit?.type).toBe('integer')
    expect(schema.properties.limit).not.toHaveProperty('minimum')
    expect(schema.properties.limit).not.toHaveProperty('maximum')
    expect(String(schema.properties.limit?.description)).toContain('1 to 20')
    expect(schema.required).toEqual(['query'])
  })

  test('v2 with a pre-existing systematic_search reports a diagnostic and adds no duplicate', async () => {
    const host = await createV2Host(makeProject())
    const added = await host.preexisting(['systematic_search'])
    expect(added).not.toContain('systematic_search')
    expect(
      errorSpy.mock.calls.some((call) =>
        String(call[0]).includes('systematic_search'),
      ),
    ).toBe(true)
  })

  test('search.enabled false removes the tool from v1, v2 and Pi', async () => {
    writeUserConfig({ search: { enabled: false } })
    const hooks = await createOpenCodeV1Hooks(
      {
        client: { app: { log: async () => {} } },
        directory: makeProject(),
      } as unknown as PluginInput,
      { packageRoot: PACKAGE_ROOT },
    )
    await (hooks.config as (config: unknown) => Promise<void>)({})
    // The child-control tools follow the orchestrator, not search.
    expect(Object.keys(hooks.tool ?? {}).sort()).toEqual([
      'systematic_skill',
      'systematic_task_cancel',
      'systematic_task_message',
      'systematic_task_status',
    ])

    const v2 = await createV2Host(makeProject(), isolatedHome)
    expect(v2.tool).toBeUndefined()
    expect(v2.added).not.toContain('systematic_search')

    const pi = await initPi()
    expect(pi.tool).toBeUndefined()
    expect(pi.tools.map((t) => t.name)).not.toContain('systematic_search')
  })
})

describe('search adapters: tool text names every kind', () => {
  const WORDS = [
    'solution',
    'plan',
    'brainstorm',
    'ideation',
    'all',
    'external',
  ]

  function expectKindText(text: string): void {
    for (const word of WORDS) expect(text).toContain(`"${word}"`)
    expect(text).not.toContain('exists today')
  }

  test('v1 describes the tool and its kind argument', async () => {
    const hooks = await createOpenCodeV1Hooks(
      {
        client: { app: { log: async () => {} } },
        directory: makeProject(),
      } as unknown as PluginInput,
      { packageRoot: PACKAGE_ROOT },
    )
    const tool = hooks.tool?.systematic_search
    if (tool === undefined) throw new Error('v1 did not register the tool')
    const kind = (
      tool.args as unknown as Record<string, { description?: string }>
    ).kind
    expectKindText(kind?.description ?? '')
    expect(tool.description).toContain('docs/plans')
  })

  test('v2 describes the tool and its kind argument', async () => {
    const host = await createV2Host(makeProject())
    const tool = host.tool
    if (tool === undefined) throw new Error('v2 did not register the tool')
    const properties = tool.input.properties as Record<
      string,
      Record<string, unknown>
    >
    expectKindText(String(properties.kind?.description))
  })

  test('Pi describes the tool and its kind argument', async () => {
    const host = await initPi()
    const tool = host.tool
    if (tool === undefined) throw new Error('Pi did not register the tool')
    const schema = tool.parameters as unknown as {
      properties: Record<string, Record<string, unknown>>
    }
    expectKindText(String(schema.properties.kind?.description))
    expect(tool.description).toContain('docs/brainstorms')
    expect(tool.promptSnippet).toContain('docs/plans')
    expect(tool.promptSnippet).toContain('all')
    expect(tool.promptSnippet).toContain('"external"')
  })
})

describe('search adapters: failure mapping', () => {
  test('a core failure becomes one fixed line on every host and never throws', async () => {
    const root = makeProject()
    // A start directory that does not exist makes the walk-up fall back to a
    // path with no corpus; force a real throw by handing the adapters a
    // non-string query through a hostile getter instead.
    const hostile = {
      get query(): string {
        throw new Error('secret-detail-from-host')
      },
    }
    for (const surface of await allSurfaces(root)) {
      const text = await surface.search(root, hostile)
      expect(text.split('\n')).toHaveLength(1)
      expect(text).not.toContain('secret-detail-from-host')
      expect(text).toStartWith('Error:')
    }
  })
})

describe('search adapters: Pi delegates', () => {
  /**
   * Runs the real extension's `systematic_delegate`, with the SDK's session
   * construction replaced by a recorder, and returns what the child session
   * would have been built with.
   */
  async function dispatchDelegate(persona: string, cwd: string) {
    const api = {
      tools: [] as ToolDefinition[],
      registerTool(tool: ToolDefinition) {
        this.tools.push(tool)
      },
      on() {},
    }
    await piExtension(api as unknown as ExtensionAPI)
    const delegate = api.tools.find((t) => t.name === 'systematic_delegate')
    if (delegate === undefined) throw new Error('no delegate tool')

    const runtime = REAL_PI_DELEGATE_SESSION_RUNTIME
    const original = { ...runtime }
    let sessionOptions: CreateAgentSessionOptions | undefined
    runtime.createResourceLoader = () =>
      ({ reload: async () => {} }) as unknown as ReturnType<
        typeof original.createResourceLoader
      >
    runtime.createAgentSession = async (options) => {
      sessionOptions = options
      return {
        session: {
          subscribe: () => () => {},
          prompt: async () => {},
          abort: async () => {},
          dispose: () => {},
          getLastAssistantText: () => 'done',
        },
      } as unknown as CreateAgentSessionResult
    }
    try {
      await delegate.execute(
        'call-1',
        { agent: persona, task: 'find a learning' } as never,
        undefined,
        undefined,
        {
          cwd,
          model: { provider: 'p', id: 'm' },
          modelRegistry: { find: () => undefined },
        } as never,
      )
    } finally {
      Object.assign(runtime, original)
    }
    return sessionOptions
  }

  test('a persona with no tools line gets search allowed and the one shared definition, and it returns the parent text', async () => {
    const root = makeProject()
    const options = await dispatchDelegate('git-history-analyzer', root)

    expect(options?.tools).toContain('systematic_search')
    expect(options?.customTools?.map((tool) => tool.name)).toEqual([
      'systematic_search',
    ])
    const child = options?.customTools?.[0]
    if (child === undefined) throw new Error('no custom tool')
    const childResult = await piCall(child, root, { query: QUERY })
    const first = childResult.content[0]
    if (first?.type !== 'text') throw new Error('no text')
    const parent = await (await createPiSurface()).search(root, {
      query: QUERY,
    })
    expect(first.text).toBe(parent)
  })

  test('search.enabled false gives a delegate no custom tool', async () => {
    writeUserConfig({ search: { enabled: false } })
    const options = await dispatchDelegate(
      'git-history-analyzer',
      makeProject(),
    )
    expect(options?.customTools).toEqual([])
  })
})

describe('search adapters parity: kind external', () => {
  test('with sources active, every built-in selector is byte-identical to its output with none', async () => {
    const root = makeMixedProject()
    const surfaces = await everySurface(root)
    const kinds = [
      undefined,
      'solution',
      'plan',
      'brainstorm',
      'ideation',
      'all',
    ]
    const before = new Map<string, string>()
    for (const surface of surfaces) {
      for (const kind of kinds) {
        before.set(
          `${surface.name}/${kind}`,
          await surface.search(root, { query: QUERY, kind }),
        )
      }
    }

    // Sources become active: a project proposal, an allow entry and a user wiki.
    const wiki = temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'search-wiki-'))),
    )
    fs.writeFileSync(
      path.join(wiki, 'z.md'),
      '# Zebra flake\n\nzebra flake retry\n',
    )
    writeProjectSearch(root, {
      sources: [
        { name: 'decisions', format: 'markdown', roots: ['docs/plans'] },
      ],
    })
    writeUserConfig({
      search: {
        allow_project_sources: [root],
        sources: [
          { name: 'wiki', format: 'markdown', roots: [wiki], projects: [root] },
        ],
      },
    })
    const external = await surfaces[0]?.search(root, {
      query: QUERY,
      kind: 'external',
    })
    expect(external).toContain('wiki (user)')

    for (const surface of surfaces) {
      for (const kind of kinds) {
        const after = await surface.search(root, { query: QUERY, kind })
        expect([surface.name, kind, after]).toEqual([
          surface.name,
          kind,
          before.get(`${surface.name}/${kind}`) as string,
        ])
        expect(after).not.toContain('External sources')
        expect(after).not.toContain('wiki (user)')
      }
    }
  }, 120_000)

  test('editing the allow list between two calls changes the second call on every surface, with nothing restarted', async () => {
    const { root } = makeExternalProject({ allow: false, userSource: false })
    const surfaces = await everySurface(root)
    for (const surface of surfaces) {
      expect(
        await surface.search(root, { query: EXTERNAL_QUERY, kind: 'external' }),
      ).toContain('not in search.allow_project_sources')
    }
    writeUserConfig({ search: { allow_project_sources: [root] } })
    for (const surface of surfaces) {
      expect([
        surface.name,
        await surface.search(root, { query: EXTERNAL_QUERY, kind: 'external' }),
      ]).toEqual([surface.name, expect.stringContaining('decisions (project)')])
    }
  })

  test('an invalid enabled beside valid sources gives one note and the same sections on all surfaces: no fixed failure line anywhere', async () => {
    const { root, wiki } = makeExternalProject()
    writeUserConfig({
      search: {
        enabled: 'SECRET-VALUE-no',
        allow_project_sources: [root],
        sources: [
          { name: 'wiki', format: 'markdown', roots: [wiki], projects: [root] },
        ],
      },
    })
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const surfaces = await everySurface(root)
      const texts = await externalTexts(surfaces, root)
      // The note is the `Notes:` line. A warning may mention the same words, and
      // whether the 200-character cap cuts it short depends on the path length.
      expect(noteLines(texts[0])).toEqual(['Notes: config unreadable'])
      expect(texts[0]).toContain('wiki (user)')
      expect(texts[0]).toContain('decisions (project)')
      expect(texts[0]).not.toContain(SEARCH_NOTICES.failed)
      expect(texts.join('\n')).not.toContain('SECRET-VALUE')
      expectIdentical(surfaces, texts)
    } finally {
      warnSpy.mockRestore()
    }
  })

  test('search.enabled false: the CLI and the bin print the disabled notice for external, and no tool registers', async () => {
    const { root } = makeExternalProject()
    writeUserConfig({
      search: { enabled: false, allow_project_sources: [root] },
    })
    for (const surface of [createCliSurface(), createBinSurface()]) {
      expect(
        await surface.search(root, { query: EXTERNAL_QUERY, kind: 'external' }),
      ).toBe(SEARCH_CLI_DISABLED_NOTICE)
    }
    expect((await createV2Host(root, isolatedHome)).tool).toBeUndefined()
    expect((await initPi()).tool).toBeUndefined()
  })

  test('a Pi call whose cwd has no .git ancestor gets the core no-project reply; a v2 call with no host directory gets the adapter line', async () => {
    makeExternalProject()
    const bare = temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'search-bare-'))),
    )
    const pi = await createPiSurface()
    const text = await pi.search(bare, {
      query: EXTERNAL_QUERY,
      kind: 'external',
    })
    expect(text).toStartWith(
      `External sources for "${EXTERNAL_QUERY}": no project`,
    )
    expect(text).toBe(
      (
        await runSearch(
          { query: EXTERNAL_QUERY, kind: 'external' },
          { startDir: bare },
        )
      ).text,
    )

    const host = await createV2Host(undefined)
    const result = await host.tool?.execute(
      { query: EXTERNAL_QUERY, kind: 'external' },
      {
        sessionID: 's',
        agent: 'a',
        messageID: 'm',
        id: 'c',
        progress: async () => {},
      },
    )
    expect(result?.content).toBe(SEARCH_NOTICES.noProject)
  })

  test('a v2 project file with a valid shape but a bad sources entry leaves setup intact: built-in search works and external warns', async () => {
    const root = makeProject()
    writeProjectSearch(root, {
      sources: [
        { name: 'decisions', format: 'markdown', roots: ['docs/decisions'] },
        { name: 'bad', format: 'markdown', roots: ['.'] },
      ],
    })
    fs.mkdirSync(path.join(root, 'docs/decisions'), { recursive: true })
    fs.writeFileSync(
      path.join(root, 'docs/decisions/zebra-rollback.md'),
      '---\ntitle: Zebra rollback decision\n---\n\nzebra\n',
    )
    writeUserConfig({ search: { allow_project_sources: [root] } })

    // The config loader warns once per load; this test is about the replies.
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const v2 = await createV2Surface(root)
      expect(await v2.search(root, { query: QUERY })).toContain('parity-a.md')
      const external = await v2.search(root, {
        query: EXTERNAL_QUERY,
        kind: 'external',
      })
      expect(external).toContain('decisions (project)')
      expect(external).toContain('Warnings:')
      expect(external).toContain('bad')
    } finally {
      warnSpy.mockRestore()
    }
  })
})

describe('search adapters: config-dir option and note merge', () => {
  function altConfig(root: string, wiki: string): UserLevelConfigDirOptions {
    const home = temp.track(
      fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'search-alt-home-')),
      ),
    )
    const dir = path.join(home, '.config/opencode')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'systematic.json'),
      JSON.stringify({
        search: {
          sources: [
            {
              name: 'altwiki',
              format: 'markdown',
              roots: [wiki],
              projects: [root],
            },
          ],
        },
      }),
    )
    return { homeDir: home, customConfigDir: null }
  }

  async function callV1(
    tool: ReturnType<typeof createSearchTool>,
    root: string,
  ): Promise<string> {
    const result = await tool.execute(
      { query: EXTERNAL_QUERY, kind: 'external' } as never,
      toolContext(root) as never,
    )
    return typeof result === 'string' ? result : result.output
  }

  test('v1 and Pi hand their config-dir option to the external reader and select the allow list it names', async () => {
    const { root, wiki } = makeExternalProject({
      allow: false,
      userSource: false,
    })
    const configOptions = altConfig(root, wiki)

    const v1 = createSearchTool({ settings: undefined, configOptions })
    const v1Text = await callV1(v1, root)
    expect(v1Text).toContain('altwiki (user)')

    const pi = createPiSearchTool({ settings: undefined, configOptions, Type })
    const piText = await piCall(pi, root, {
      query: EXTERNAL_QUERY,
      kind: 'external',
    })
    const first = piText.content[0]
    expect(first?.type === 'text' ? first.text : '').toBe(v1Text)

    // Without the option the adapter reads the isolated default home: no wiki.
    const plain = createSearchTool({ settings: undefined })
    expect(await callV1(plain, root)).not.toContain('altwiki')
  })

  test('a registration-time note and a per-call failure print one note; a repair clears the note from the next external call but not from built-in calls', async () => {
    const { root, wiki } = makeExternalProject({
      allow: false,
      userSource: false,
    })
    const configOptions = altConfig(root, wiki)
    const configFile = path.join(
      configOptions.homeDir as string,
      '.config/opencode/systematic.json',
    )
    const good = fs.readFileSync(configFile, 'utf8')
    const count = (text: string) =>
      noteLines(text).filter((line) => line.includes('config unreadable'))
        .length

    const unflagged = createSearchTool({ settings: undefined, configOptions })
    const flagged = createSearchTool({
      settings: undefined,
      unreadable: true,
      configOptions,
    })

    fs.writeFileSync(configFile, '{ broken')
    expect(count(await callV1(unflagged, root))).toBe(1)
    expect(count(await callV1(flagged, root))).toBe(1)

    fs.writeFileSync(configFile, good)
    expect(count(await callV1(unflagged, root))).toBe(0)
    expect(count(await callV1(flagged, root))).toBe(0)

    // Built-in calls keep the init-time note: they read no per-call config.
    const builtIn = async (tool: ReturnType<typeof createSearchTool>) => {
      const result = await tool.execute(
        { query: EXTERNAL_QUERY } as never,
        toolContext(root) as never,
      )
      return typeof result === 'string' ? result : result.output
    }
    expect(count(await builtIn(flagged))).toBe(1)
    expect(count(await builtIn(unflagged))).toBe(0)
  })
})

/** The messages `console.warn` received while `body` ran. */
async function captureWarnings<T>(
  body: () => Promise<T>,
): Promise<{ value: T; warnings: string[] }> {
  const spy = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const value = await body()
    return { value, warnings: spy.mock.calls.map((call) => String(call[0])) }
  } finally {
    spy.mockRestore()
  }
}

describe('search adapters parity: repo-root project file, local overlays and excludes', () => {
  test('the four full-loader surfaces warn with the same set: the project strip warnings and the shadowed-file warning', async () => {
    const fixture = makeLocationsFixture()
    const { start, customDir, root, rootFile, shadowedFile } = fixture

    const v1 = await withCustomDir(customDir, () =>
      captureWarnings(() => createV1Surface(start)),
    )
    const v2 = await withCustomDir(customDir, () =>
      captureWarnings(() => createV2Surface(start)),
    )
    const pi = await withCustomDir(customDir, () =>
      captureWarnings(() => inDirectory(start, createPiSurface)),
    )
    const cli = loadSearchSettingsForCli(start, {
      homeDir: isolatedHome,
      userConfigDir: path.join(isolatedHome, '.config/opencode'),
      customConfigDir: customDir,
    })

    const relevant = (messages: readonly string[]) =>
      [...new Set(messages.filter((message) => message.includes(root)))].sort()
    const expected = relevant(v1.warnings)
    expect(expected.length).toBeGreaterThanOrEqual(3)
    expect(expected.join('\n')).toContain(rootFile)
    expect(expected.join('\n')).toContain(shadowedFile)
    expect(expected.join('\n')).toContain('search.enabled')
    expect(expected.join('\n')).toContain('search.allow_project_sources')
    expect(relevant(v2.warnings)).toEqual(expected)
    expect(relevant(pi.warnings)).toEqual(expected)
    expect(relevant(cli.warnings)).toEqual(expected)
  }, 60_000)

  test('a project file below the repository root is not read, and the warning names it and the root file', async () => {
    const fixture = makeLocationsFixture()
    const { start, customDir, rootFile } = fixture
    const nested = path.join(start, '.opencode/systematic.json')
    writeJson(nested, {
      search: {
        sources: [{ name: 'nested', format: 'markdown', roots: ['docs'] }],
      },
    })

    const v1 = await withCustomDir(customDir, () =>
      captureWarnings(() => createV1Surface(start)),
    )
    expect(
      v1.warnings.some(
        (message) => message.includes(nested) && message.includes(rootFile),
      ),
    ).toBe(true)
    const text = await v1.value.search(start, {
      query: 'zebra',
      kind: 'external',
    })
    expect(text).not.toContain('nested')
  })
})

describe('search adapters parity: an invalid local file', () => {
  function breakUserLocal(fixture: LocationsFixture): string {
    const file = path.join(fixture.userDir, 'systematic.local.json')
    fs.writeFileSync(file, '{ "search": { "sources": [ ')
    return file
  }

  test('v1 and Pi throw at init naming the local file; v2 setup rejects naming it', async () => {
    const fixture = makeLocationsFixture()
    const file = breakUserLocal(fixture)

    await withCustomDir(fixture.customDir, async () => {
      await expect(createV1Surface(fixture.start)).rejects.toThrow(file)
      await expect(inDirectory(fixture.start, createPiSurface)).rejects.toThrow(
        file,
      )
      await expect(createV2Surface(fixture.start)).rejects.toThrow(file)
    })
  })

  test('a project file over 1 MB is skipped on v1, v2 and Pi with one warning for the process, and the CLI and the bin carry on', async () => {
    const fixture = makeLocationsFixture()
    // The oversized file is the root file the fixture already wrote.
    fs.writeFileSync(
      fixture.rootFile,
      `{"disabled_skills":[],"pad":"${'a'.repeat(1024 * 1024)}"}`,
    )

    const { warnings } = await captureWarnings(() =>
      withCustomDir(fixture.customDir, async () => {
        await createV1Surface(fixture.start)
        await inDirectory(fixture.start, createPiSurface)
        await createV2Surface(fixture.start)
      }),
    )
    expect(
      warnings.filter(
        (message) =>
          message.includes(fixture.rootFile) && message.includes('was skipped'),
      ),
    ).toHaveLength(1)

    const stdout: string[] = []
    const stderr: string[] = []
    const status = await runClaudeCodeSearch({
      argv: ['zebra', '--kind', 'external'],
      cwd: fixture.start,
      userLevel: { homeDir: isolatedHome, customConfigDir: fixture.customDir },
      outputSink: (message) => stdout.push(message),
      errorSink: (message) => stderr.push(message),
    })
    expect(status).toBe(0)
    // The oversized file proposes nothing; the user-level sources still answer.
    expect(stdout.join('\n')).toContain('team (user)')
    expect(stdout.join('\n')).not.toContain('decisions (project)')
  })

  test('the CLI and the bin warn naming the file, add the config unreadable note, and still search with the valid files', async () => {
    const fixture = makeLocationsFixture()
    const file = breakUserLocal(fixture)
    const stderr: string[] = []
    const stdout: string[] = []

    const cliStatus = await runSearchCli({
      argv: ['zebra', '--kind', 'external'],
      cwd: fixture.start,
      usageName: 'systematic search',
      ...searchCliInputs({
        homeDir: isolatedHome,
        userConfigDir: fixture.userDir,
        customConfigDir: fixture.customDir,
      }),
      outputSink: (message) => stdout.push(message),
      errorSink: (message) => stderr.push(message),
    })
    expect(cliStatus).toBe(0)
    expect(stderr.filter((line) => line.includes(file))).toHaveLength(1)
    expect(stdout.join('\n')).toContain('Notes: config unreadable')
    expect(stdout.join('\n')).toContain('team (user)')

    const binStderr: string[] = []
    const binStdout: string[] = []
    const binStatus = await runClaudeCodeSearch({
      argv: ['zebra', '--kind', 'external'],
      cwd: fixture.start,
      userLevel: { homeDir: isolatedHome, customConfigDir: fixture.customDir },
      outputSink: (message) => binStdout.push(message),
      errorSink: (message) => binStderr.push(message),
    })
    expect(binStatus).toBe(0)
    expect(binStderr.filter((line) => line.includes(file))).toHaveLength(1)
    expect(binStdout.join('\n')).toContain('Notes: config unreadable')
    expect(binStdout.join('\n')).toContain('team (user)')
  })
})
