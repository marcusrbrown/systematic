import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'
import type { PluginInput } from '@opencode-ai/plugin'
import {
  CHILD_CANCEL_TOOL,
  CHILD_CONTROL_REFUSAL,
  CHILD_MESSAGE_TOOL,
  CHILD_STATUS_TOOL,
  installChildControl,
} from '../../src/lib/child-control.js'
import { createOpenCodeV1Hooks } from '../../src/lib/opencode-v1.js'
import {
  createSafeGuard,
  setupOpenCodeV2,
  type V2Installer,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'

const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')
const TOOLS = [CHILD_CANCEL_TOOL, CHILD_MESSAGE_TOOL, CHILD_STATUS_TOOL].sort()
const CALLER = 'ses_caller0000000000000001'
const CHILD = 'ses_child00000000000000001'

let tempRoot: string
let projectDir: string
let homeDir: string
const ORIGINAL_CONFIG_DIR = process.env.OPENCODE_CONFIG_DIR
const ORIGINAL_HOME = os.homedir

beforeEach(() => {
  tempRoot = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'child-control-reg-'),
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
  os.homedir = ORIGINAL_HOME
  if (ORIGINAL_CONFIG_DIR === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = ORIGINAL_CONFIG_DIR
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function writeConfig(value: Record<string, unknown>): void {
  fs.writeFileSync(
    path.join(process.env.OPENCODE_CONFIG_DIR as string, 'systematic.json'),
    JSON.stringify(value),
  )
}

/** A v1 client that answers only what the tools below ask: the session record and its status map. */
function v1Client(parentOf: Record<string, string>) {
  const calls: string[] = []
  const client = {
    app: { log: async () => undefined },
    session: {
      get: async ({ path: { id } }: { path: { id: string } }) => {
        calls.push(`get:${id}`)
        return Object.hasOwn(parentOf, id)
          ? { data: { id, parentID: parentOf[id] } }
          : { error: {}, response: { status: 404 } }
      },
      status: async () => ({ data: { [CHILD]: { type: 'busy' } } }),
    },
  }
  return { client, calls }
}

async function v1Hooks(parentOf: Record<string, string> = { [CHILD]: CALLER }) {
  const { client, calls } = v1Client(parentOf)
  const hooks = await createOpenCodeV1Hooks(
    { client, directory: projectDir } as unknown as PluginInput,
    { packageRoot: PACKAGE_ROOT },
  )
  return { hooks: hooks as Record<string, unknown>, calls }
}

describe('OpenCode v1 registration', () => {
  test.each([
    ['absent', {}],
    ['enabled: false', { orchestration: { enabled: false } }],
  ])(
    'with the key %s the five hooks and the two tools are exactly as before',
    async (_name, config) => {
      writeConfig(config)
      const { hooks } = await v1Hooks()
      expect(Object.keys(hooks).sort()).toEqual([
        'config',
        'experimental.chat.messages.transform',
        'experimental.chat.system.transform',
        'tool',
        'tool.execute.after',
      ])
      expect(Object.keys(hooks.tool as object).sort()).toEqual([
        'systematic_search',
        'systematic_skill',
      ])
    },
  )

  test('with the key on the resume hook and the three tools are added, and nothing else changes', async () => {
    writeConfig({ orchestration: { enabled: true } })
    const { hooks } = await v1Hooks()
    expect(Object.keys(hooks).sort()).toEqual([
      'config',
      'experimental.chat.messages.transform',
      'experimental.chat.system.transform',
      'tool',
      'tool.execute.after',
      'tool.execute.before',
    ])
    expect(Object.keys(hooks.tool as object).sort()).toEqual(
      ['systematic_search', 'systematic_skill', ...TOOLS].sort(),
    )
  })

  test('the registered resume hook refuses a foreign task_id and lets an own child and a new dispatch through', async () => {
    writeConfig({ orchestration: { enabled: true } })
    const { hooks } = await v1Hooks({
      [CHILD]: CALLER,
      ses_foreign000000000001: 'ses_x0000000000000000001',
    })
    const before = hooks['tool.execute.before'] as (
      input: unknown,
      output: unknown,
    ) => Promise<void>
    const input = { tool: 'task', sessionID: CALLER, callID: 'c1' }
    await before(input, { args: {} })
    await before(input, { args: { task_id: CHILD } })
    await expect(
      before(input, { args: { task_id: 'ses_foreign000000000001' } }),
    ).rejects.toThrow(CHILD_CONTROL_REFUSAL)
  })

  test('a registered tool takes the caller from the tool context, not from its arguments', async () => {
    writeConfig({ orchestration: { enabled: true } })
    const { hooks } = await v1Hooks()
    const tools = hooks.tool as Record<
      string,
      { execute(args: unknown, context: unknown): Promise<string> }
    >
    const status = tools[CHILD_STATUS_TOOL]
    expect(
      await status?.execute({ task_id: CHILD }, { sessionID: CALLER }),
    ).toBe('Status: busy.')
    expect(
      await status?.execute(
        { task_id: CHILD, sessionID: CALLER },
        { sessionID: 'ses_stranger00000000001' },
      ),
    ).toBe(CHILD_CONTROL_REFUSAL)
  })

  describe('one orchestration snapshot, taken at init, serves the tools, the hook and the agents', () => {
    const ORCHESTRATION_AGENTS = [
      'orchestrator',
      'explorer',
      'oracle',
      'designer',
      'fixer',
      'councillor',
    ]

    async function configuredAgents(hooks: Record<string, unknown>) {
      const config: { agent?: Record<string, unknown> } = {}
      await (hooks.config as (config: unknown) => Promise<void>)(config)
      return Object.keys(config.agent ?? {})
    }

    test('a profile turned off after init still gets its agents beside the tools it registered', async () => {
      writeConfig({ orchestration: { enabled: true } })
      const { hooks } = await v1Hooks()
      writeConfig({ orchestration: { enabled: false } })

      const agents = await configuredAgents(hooks)
      for (const name of ORCHESTRATION_AGENTS) expect(agents).toContain(name)
      expect(Object.keys(hooks.tool as object)).toContain(CHILD_STATUS_TOOL)
    })

    test('a profile turned on after init gets no agents, matching the tools it never registered', async () => {
      writeConfig({})
      const { hooks } = await v1Hooks()
      writeConfig({ orchestration: { enabled: true } })

      const agents = await configuredAgents(hooks)
      for (const name of ORCHESTRATION_AGENTS) {
        expect(agents).not.toContain(name)
      }
      expect(Object.keys(hooks.tool as object)).not.toContain(CHILD_STATUS_TOOL)
      expect(Object.keys(hooks)).not.toContain('tool.execute.before')
    })

    test('seats changed after init do not reach the plan', async () => {
      writeConfig({
        orchestration: {
          enabled: true,
          seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
        },
      })
      const { hooks } = await v1Hooks()
      writeConfig({
        orchestration: {
          enabled: true,
          seats: { 'seat-b': { model: 'openai/gpt-6-astra' } },
        },
      })

      const agents = await configuredAgents(hooks)
      expect(agents).toContain('seat-a')
      expect(agents).not.toContain('seat-b')
    })
  })

  test('a project config that sets the key is ignored: the tools stay off', async () => {
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, '.opencode/systematic.json'),
      JSON.stringify({ orchestration: { enabled: true } }),
    )
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { hooks } = await v1Hooks()
      expect(Object.keys(hooks)).not.toContain('tool.execute.before')
      expect(Object.keys(hooks.tool as object)).not.toContain(CHILD_STATUS_TOOL)
    } finally {
      warn.mockRestore()
    }
  })
})

// ── v2 ───────────────────────────────────────────────────────────────────────

interface Recorded {
  added: { name: string }[]
  transforms: number
}

function v2Context(): {
  ctx: Plugin.Context
  recorded: Recorded
  replay: () => void
} {
  const recorded: Recorded = { added: [], transforms: 0 }
  const callbacks: ((editor: unknown) => void)[] = []
  const ctx = {
    session: {},
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        recorded.transforms += 1
        callbacks.push(callback)
      },
    },
  } as unknown as Plugin.Context
  return {
    ctx,
    recorded,
    replay: () => {
      const names = new Set<string>()
      for (const callback of callbacks) {
        callback({
          get: (id: string) => (names.has(id) ? {} : undefined),
          add: (tool: { name: string }) => {
            names.add(tool.name)
            recorded.added.push(tool)
          },
        })
      }
    },
  }
}

function snapshotWith(orchestration: unknown): V2Snapshot {
  return { config: { orchestration } } as unknown as V2Snapshot
}

async function runInstaller(
  orchestration: unknown,
): Promise<{ recorded: Recorded; reports: string[] }> {
  const { ctx, recorded, replay } = v2Context()
  const reports: string[] = []
  await installChildControl({
    ctx,
    snapshot: snapshotWith(orchestration),
    guard: createSafeGuard(),
    report: (message) => reports.push(message),
  })
  replay()
  return { recorded, reports }
}

describe('OpenCode v2 registration', () => {
  test.each([
    ['absent', undefined],
    ['enabled: false', { enabled: false }],
    ['no enabled', {}],
  ])(
    'with the key %s no tool is registered and no transform is installed',
    async (_name, orchestration) => {
      const { recorded } = await runInstaller(orchestration)
      expect(recorded.transforms).toBe(0)
      expect(recorded.added).toEqual([])
    },
  )

  test('with the key on the three tools are added through the tool transform', async () => {
    const { recorded } = await runInstaller({ enabled: true })
    expect(recorded.transforms).toBe(1)
    expect(recorded.added.map((tool) => tool.name).sort()).toEqual(TOOLS)
  })

  test('a name another plugin already holds is left alone and reported once', async () => {
    const { ctx } = v2Context()
    const callbacks: ((editor: unknown) => void)[] = []
    ;(ctx as unknown as { tool: { transform: unknown } }).tool.transform =
      async (callback: (editor: unknown) => void) => {
        callbacks.push(callback)
      }
    const reports: string[] = []
    await installChildControl({
      ctx,
      snapshot: snapshotWith({ enabled: true }),
      guard: createSafeGuard(),
      report: (message) => reports.push(message),
    })
    const added: string[] = []
    const editor = {
      get: (id: string) => (id === CHILD_STATUS_TOOL ? {} : undefined),
      add: (tool: { name: string }) => added.push(tool.name),
    }
    callbacks[0]?.(editor)
    callbacks[0]?.(editor)
    expect(added.sort()).toEqual(
      [
        CHILD_CANCEL_TOOL,
        CHILD_MESSAGE_TOOL,
        CHILD_CANCEL_TOOL,
        CHILD_MESSAGE_TOOL,
      ].sort(),
    )
    expect(
      reports.filter((line) => line.includes(CHILD_STATUS_TOOL)),
    ).toHaveLength(1)
  })

  test('the installer runs after the tool guard and the search installer, before commands', async () => {
    const order: string[] = []
    const record =
      (name: string): V2Installer =>
      () => {
        order.push(name)
      }
    const { ctx } = v2Context()
    const located = {
      ...(ctx as object),
      location: { directory: projectDir },
    } as unknown as Plugin.Context
    const error = spyOn(console, 'error').mockImplementation(() => {})
    try {
      await setupOpenCodeV2(located, {
        packageRoot: PACKAGE_ROOT,
        homeDir,
        opencodeConfigDir: path.join(homeDir, '.config/opencode'),
        installers: {
          toolGuard: record('toolGuard'),
          agents: record('agents'),
          skills: record('skills'),
          search: record('search'),
          childControl: record('childControl'),
          commands: record('commands'),
          bootstrap: record('bootstrap'),
        },
      })
    } finally {
      error.mockRestore()
    }
    expect(order).toEqual([
      'toolGuard',
      'agents',
      'skills',
      'search',
      'childControl',
      'commands',
      'bootstrap',
    ])
  })
})
