import { expect } from 'bun:test'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type {
  ExtensionAPI,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent'
import type { Plugin } from '@opencode/plugin'
import type { PluginInput } from '@opencode-ai/plugin'

import { runClaudeCodeSearch } from '../../src/claude-code-search.js'
import { searchCliInputs } from '../../src/cli.js'
import { createOpenCodeV1Hooks } from '../../src/lib/opencode-v1.js'
import { setupOpenCodeV2 } from '../../src/lib/opencode-v2.js'

import { runSearchCli } from '../../src/lib/search-cli.js'

import piExtension from '../../src/pi.js'

import { createTempDirTracker } from './temp-dirs.js'

export const PACKAGE_ROOT = path.resolve(import.meta.dirname, '../..')

export const LIFECYCLE_FIXTURE = path.join(
  PACKAGE_ROOT,
  'tests/fixtures/search-corpus/lifecycle',
)

export const ESC = String.fromCharCode(0x1b)

export const BEL = String.fromCharCode(0x07)

export const realHomedir = os.homedir

export const realConfigDir = process.env.OPENCODE_CONFIG_DIR

export function writeDoc(root: string, name: string, content: string): void {
  const dir = path.join(root, 'docs/solutions')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), content)
}

export const QUERY = 'zebra flake retry'

export interface Surface {
  readonly name: string
  search(root: string, args: Record<string, unknown>): Promise<string>
}

export function toolContext(root: string) {
  return {
    sessionID: 's',
    messageID: 'm',
    agent: 'a',
    directory: root,
    worktree: root,
    abort: new AbortController().signal,
    ask: async () => {
      throw new Error('search must not ask for permission')
    },
    metadata: () => {},
  }
}

export interface V2ToolStub {
  name: string
  input: Record<string, unknown>
  options?: { codemode?: boolean }
  execute(
    input: unknown,
    context: Record<string, unknown>,
  ): Promise<{ content: string }>
}

export interface PiHost {
  tool: ToolDefinition | undefined
  tools: ToolDefinition[]
}

export async function initPi(): Promise<PiHost> {
  const tools: ToolDefinition[] = []
  const api = {
    registerTool(tool: ToolDefinition) {
      tools.push(tool)
    },
    on() {},
  } as unknown as ExtensionAPI
  await piExtension(api)
  return { tool: tools.find((t) => t.name === 'systematic_search'), tools }
}

export function piCall(tool: ToolDefinition, root: string, args: unknown) {
  return tool.execute('call-1', args as never, undefined, undefined, {
    cwd: root,
  } as never)
}

export async function createPiSurface(): Promise<Surface> {
  const host = await initPi()
  const tool = host.tool
  if (tool === undefined) throw new Error('Pi did not register the tool')
  return {
    name: 'pi',
    async search(root, args) {
      const result = await piCall(tool, root, args)
      const first = result.content[0]
      if (first?.type !== 'text') throw new Error('Pi returned no text')
      return first.text
    },
  }
}

/** Turn a tool-style args record into the argv `systematic search` takes. */
export function toArgv(args: Record<string, unknown>): string[] {
  const argv = [String(args.query)]
  if (args.kind !== undefined) argv.push('--kind', String(args.kind))
  if (args.limit !== undefined) argv.push('--limit', String(args.limit))
  return argv
}

/** What a user sees from a CLI run: stdout on success, the stderr message on a usage error. */
export function cliOutput(
  status: number,
  stdout: string[],
  stderr: string[],
): string {
  if (status === 0) return stdout.join('\n')
  // A usage error prints one fixed message and nothing on stdout.
  expect(stdout).toEqual([])
  return stderr.join('\n')
}

// --- kind: "external" ---------------------------------------------------------

export const EXTERNAL_QUERY = 'zebra'

export interface ExternalFixture {
  readonly root: string
  readonly wiki: string
}

export function writeProjectSearch(root: string, search: unknown): void {
  fs.mkdirSync(path.join(root, '.opencode'), { recursive: true })
  fs.writeFileSync(
    path.join(root, '.opencode/systematic.json'),
    JSON.stringify({ search }),
  )
}

export async function externalTexts(
  surfaces: readonly Surface[],
  root: string,
  args: Record<string, unknown> = { query: EXTERNAL_QUERY, kind: 'external' },
): Promise<string[]> {
  const texts: string[] = []
  // One at a time: the built bin and the hosts share the isolated home.
  for (const surface of surfaces) texts.push(await surface.search(root, args))
  return texts
}

export function expectIdentical(
  surfaces: readonly Surface[],
  texts: readonly string[],
): void {
  surfaces.forEach((surface, index) => {
    expect([surface.name, texts[index]]).toEqual([
      surface.name,
      texts[0] as string,
    ])
  })
}

// --- config locations, local overlays and excludes ----------------------------

export interface LocationsFixture {
  readonly root: string
  /** The directory every surface starts from: a subfolder of the repository. */
  readonly start: string
  readonly customDir: string
  readonly userDir: string
  readonly rootFile: string
  readonly shadowedFile: string
}

export const markdownDoc = (title: string) =>
  `---\ntitle: ${title}\n---\n\nzebra ${title}\n`

export function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

export function writeJson(file: string, value: unknown): void {
  writeFile(file, JSON.stringify(value))
}

/** Run `body` with `OPENCODE_CONFIG_DIR` set, the way a host launches the plugins. */
export async function withCustomDir<T>(
  customDir: string,
  body: () => Promise<T>,
): Promise<T> {
  const previous = process.env.OPENCODE_CONFIG_DIR
  process.env.OPENCODE_CONFIG_DIR = customDir
  try {
    return await body()
  } finally {
    if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = previous
  }
}

/** Run `body` with the process working directory at `dir`, the way Pi reads its startup config. */
export async function inDirectory<T>(
  dir: string,
  body: () => Promise<T>,
): Promise<T> {
  const previous = process.cwd()
  process.chdir(dir)
  try {
    return await body()
  } finally {
    process.chdir(previous)
  }
}

/** One instance per test file: state held here must not be shared by the unit and process halves. */
export function createParityFixtures() {
  const temp = createTempDirTracker()

  // The adapters read user config at init. Point the home at an empty one so a
  // developer's own `search` block cannot change what a test sees.
  const isolatedHome = fs.mkdtempSync(
    path.join(os.tmpdir(), 'search-parity-home-'),
  )

  function writeUserConfig(config: unknown): void {
    const dir = path.join(isolatedHome, '.config/opencode')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'systematic.json'), JSON.stringify(config))
  }

  /** The lifecycle fixture plus a few ranked docs and the hostile pair, under a `.git` marker. */
  function makeProject(): string {
    const root = temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'search-parity-'))),
    )
    fs.mkdirSync(path.join(root, '.git'))
    fs.cpSync(LIFECYCLE_FIXTURE, root, { recursive: true })
    writeDoc(
      root,
      'parity-a.md',
      '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\ntags:\n  - zebra\n---\n\nThe zebra flake appears when retries overlap.\n',
    )
    writeDoc(
      root,
      'parity-b.md',
      '---\ntitle: Retry overlap\nmodule: retries\n---\n\nA second note that mentions the zebra once.\n',
    )
    writeDoc(
      root,
      `evil${ESC}[31m-name${ESC}]52;c;QUJD${BEL}.md`,
      `---\ntitle: Evil ${ESC}[1mzebra title\ntags:\n  - "t${ESC}]52;c;WFla${BEL}ag"\n---\n\nzebra line ${ESC}]52;c;SGVsbG8=${BEL} zebra after osc\n`,
    )
    return root
  }

  /** `makeProject()` plus a plan, a brainstorm and an ideation doc that all mention the zebra. */
  function makeMixedProject(): string {
    const root = makeProject()
    const write = (relative: string, content: string) => {
      const target = path.join(root, relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content)
    }
    write(
      'docs/plans/2026-10-01-001-feat-zebra-plan.md',
      '---\ntitle: "feat: Zebra flake rollout"\nstatus: completed\n---\n\nPlan for the zebra flake retry change.\n',
    )
    write(
      'docs/brainstorms/2026-10-02-zebra-requirements.md',
      '---\ntopic: Zebra flake ideas\nstatus: abandoned\n---\n\nWe rejected a zebra flake retry rewrite.\n',
    )
    write(
      'docs/ideation/2026-10-03-zebra-ideation.md',
      '---\ntopic: Zebra survey\n---\n\nIdeas about zebra flake retries.\n',
    )
    return root
  }

  async function createV1Surface(startDir?: string): Promise<Surface> {
    const initDir =
      startDir ??
      temp.track(
        fs.realpathSync(
          fs.mkdtempSync(path.join(os.tmpdir(), 'search-v1-init-')),
        ),
      )
    const input = {
      client: { app: { log: async () => {} } },
      directory: initDir,
    } as unknown as PluginInput
    const hooks = await createOpenCodeV1Hooks(input, {
      packageRoot: PACKAGE_ROOT,
    })
    const tool = hooks.tool?.systematic_search
    if (tool === undefined) throw new Error('v1 did not register the tool')
    return {
      name: 'v1',
      async search(root, args) {
        const result = await tool.execute(
          args as never,
          toolContext(root) as never,
        )
        return typeof result === 'string' ? result : result.output
      },
    }
  }

  /** Runs the real v2 setup against a fake host and replays its tool transforms. */
  async function createV2Host(
    directory: string | undefined,
    homeDir?: string,
  ): Promise<{
    tool: V2ToolStub | undefined
    added: string[]
    preexisting: (names: string[]) => Promise<string[]>
  }> {
    const transforms: ((editor: unknown) => void)[] = []
    const ctx = {
      location: directory === undefined ? {} : { directory },
      session: { async hook() {} },
      agent: { async transform() {} },
      skill: { async transform() {} },
      command: {
        async list() {
          return { data: [] }
        },
        async transform() {},
      },
      tool: {
        async hook() {},
        async transform(callback: (editor: unknown) => void) {
          transforms.push(callback)
        },
      },
      permission: {
        async hook() {},
        async assert() {
          throw new Error('search must not assert a permission')
        },
      },
    } as unknown as Plugin.Context
    const home =
      homeDir ??
      temp.track(fs.mkdtempSync(path.join(os.tmpdir(), 'search-v2-home-')))
    await setupOpenCodeV2(ctx, { packageRoot: PACKAGE_ROOT, homeDir: home })
    const replay = (existing: string[]) => {
      const tools = new Map<string, V2ToolStub>()
      for (const name of existing) {
        tools.set(name, {
          name,
          input: {},
          execute: async () => ({ content: '' }),
        })
      }
      const added: string[] = []
      const editor = {
        get: (id: string) => tools.get(id),
        add(tool: V2ToolStub) {
          added.push(tool.name)
          tools.set(tool.name, tool)
        },
      }
      for (const transform of transforms) transform(editor)
      return { tools, added }
    }
    const first = replay([])
    return {
      tool: first.tools.get('systematic_search'),
      added: first.added,
      preexisting: async (names) => replay(names).added,
    }
  }

  async function createV2Surface(directory: string): Promise<Surface> {
    // The isolated home, so a test's user config reaches v2 like the other surfaces.
    const host = await createV2Host(directory, isolatedHome)
    const tool = host.tool
    if (tool === undefined) throw new Error('v2 did not register the tool')
    return {
      name: 'v2',
      async search(_root, args) {
        const result = await tool.execute(args, {
          sessionID: 's',
          agent: 'a',
          messageID: 'm',
          id: 'c',
          progress: async () => {},
        })
        return result.content
      },
    }
  }

  /** The three host tools. Tests that poke a tool's own failure mapping use these. */
  async function allSurfaces(root: string): Promise<Surface[]> {
    return [
      await createV1Surface(),
      await createV2Surface(root),
      await createPiSurface(),
    ]
  }

  /** `systematic search`: the real runner with the real `cli.ts` settings adapter. */
  function createCliSurface(customConfigDir: string | null = null): Surface {
    return {
      name: 'cli',
      async search(root, args) {
        const stdout: string[] = []
        const stderr: string[] = []
        const status = await runSearchCli({
          argv: toArgv(args),
          cwd: root,
          usageName: 'systematic search',
          ...searchCliInputs({
            homeDir: isolatedHome,
            userConfigDir: path.join(isolatedHome, '.config/opencode'),
            customConfigDir,
          }),
          outputSink: (message) => stdout.push(message),
          errorSink: (message) => stderr.push(message),
        })
        return cliOutput(status, stdout, stderr)
      },
    }
  }

  /** The `systematic-search` bin entry, in process, reading the user-level files. */
  function createBinSurface(customConfigDir: string | null = null): Surface {
    return {
      name: 'bin',
      async search(root, args) {
        const stdout: string[] = []
        const stderr: string[] = []
        const status = await runClaudeCodeSearch({
          argv: toArgv(args),
          cwd: root,
          userLevel: { homeDir: isolatedHome, customConfigDir },
          outputSink: (message) => stdout.push(message),
          errorSink: (message) => stderr.push(message),
        })
        return cliOutput(status, stdout, stderr)
      },
    }
  }

  /** The three hosts plus the CLI and the in-process bin entry. */
  async function everySurface(root: string): Promise<Surface[]> {
    return [
      ...(await allSurfaces(root)),
      createCliSurface(),
      createBinSurface(),
    ]
  }

  /**
   * A project that proposes `decisions` (with a committed symlink plant inside
   * it), a user wiki mapped to the project, and a user config that allows the
   * project's main root. The home and every root sit in temp directories.
   */
  function makeExternalProject(
    options: { allow?: boolean; userSource?: boolean } = {},
  ): ExternalFixture {
    const { allow = true, userSource = true } = options
    const root = makeProject()
    const outside = temp.track(
      fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'search-outside-')),
      ),
    )
    fs.writeFileSync(
      path.join(outside, 'secret.md'),
      '---\ntitle: Outside secret\n---\n\nzebra OUTSIDE-SECRET-BODY\n',
    )
    const decisions = path.join(root, 'docs/decisions')
    fs.mkdirSync(decisions, { recursive: true })
    fs.writeFileSync(
      path.join(decisions, 'zebra-rollback.md'),
      '---\ntitle: Zebra rollback decision\nstatus: accepted\n---\n\nWe roll the zebra flake fix back when retries overlap.\n',
    )
    fs.symlinkSync(
      path.join(outside, 'secret.md'),
      path.join(decisions, 'leak.md'),
    )
    writeProjectSearch(root, {
      sources: [
        { name: 'decisions', format: 'markdown', roots: ['docs/decisions'] },
      ],
    })

    const wiki = temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'search-wiki-'))),
    )
    fs.writeFileSync(
      path.join(wiki, 'zebra-wiki.md'),
      '# Zebra wiki page\n\nThe zebra flake is documented here.\n',
    )
    writeUserConfig({
      search: {
        ...(allow && { allow_project_sources: [root] }),
        ...(userSource && {
          sources: [
            {
              name: 'wiki',
              format: 'markdown',
              roots: [wiki],
              projects: [root],
            },
          ],
        }),
      },
    })
    return { root, wiki }
  }

  /**
   * A repository with a `.git` marker, a repo-root `.systematic.jsonc` that
   * proposes `decisions` with an exclude and also tries to switch search off, a
   * shadowed `.opencode/` file, and all four user-level files. Each layer
   * defines something the output must show.
   */
  function makeLocationsFixture(): LocationsFixture {
    const root = makeProject()
    const start = path.join(root, 'packages/app')
    fs.mkdirSync(start, { recursive: true })
    const dir = (prefix: string) =>
      temp.track(
        fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))),
      )

    writeFile(
      path.join(root, 'docs/decisions/zebra-rollback.md'),
      markdownDoc('Zebra rollback decision'),
    )
    writeFile(
      path.join(root, 'docs/decisions/log.md'),
      markdownDoc('Decisions activity log'),
    )
    const rootFile = path.join(root, '.systematic.jsonc')
    writeFile(
      rootFile,
      `// repo-root project config\n${JSON.stringify({
        search: {
          enabled: false,
          allow_project_sources: ['/somewhere/else'],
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
    const shadowedFile = path.join(root, '.opencode/systematic.json')
    writeJson(shadowedFile, {
      search: {
        sources: [
          { name: 'shadowed', format: 'markdown', roots: ['docs/decisions'] },
        ],
      },
    })

    const wiki = dir('search-loc-wiki-')
    writeFile(path.join(wiki, 'zebra-wiki.md'), markdownDoc('Zebra wiki page'))
    writeFile(
      path.join(wiki, 'activity-log.md'),
      markdownDoc('Wiki activity log'),
    )
    const team = dir('search-loc-team-')
    writeFile(path.join(team, 'zebra-team.md'), markdownDoc('Zebra team note'))
    const scratch = dir('search-loc-scratch-')
    writeFile(
      path.join(scratch, 'zebra-scratch.md'),
      markdownDoc('Zebra scratch note'),
    )

    const userDir = path.join(isolatedHome, '.config/opencode')
    const customDir = dir('search-loc-custom-')
    const mapped = (name: string, source: string, extra = {}) => ({
      name,
      format: 'markdown',
      roots: [source],
      projects: [root],
      ...extra,
    })
    writeJson(path.join(userDir, 'systematic.json'), {
      search: {
        allow_project_sources: [root],
        sources: [mapped('wiki', wiki)],
      },
    })
    writeJson(path.join(userDir, 'systematic.local.json'), {
      search: {
        sources: [mapped('wiki', wiki, { exclude: ['activity-log.md'] })],
      },
    })
    writeJson(path.join(customDir, 'systematic.json'), {
      search: { sources: [mapped('team', team)] },
    })
    writeJson(path.join(customDir, 'systematic.local.jsonc'), {
      search: { sources: [mapped('scratch', scratch)] },
    })
    return { root, start, customDir, userDir, rootFile, shadowedFile }
  }

  return {
    temp,
    isolatedHome,
    writeUserConfig,
    makeProject,
    makeMixedProject,
    createV1Surface,
    createV2Host,
    createV2Surface,
    allSurfaces,
    createCliSurface,
    createBinSurface,
    everySurface,
    makeExternalProject,
    makeLocationsFixture,
  }
}
