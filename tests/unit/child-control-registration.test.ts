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

const FIVE_HOOKS = [
  'config',
  'experimental.chat.messages.transform',
  'experimental.chat.system.transform',
  'tool',
  'tool.execute.after',
]

/** Runs the host's config callback, as the host does once every plugin has loaded. */
async function emit(
  hooks: Record<string, unknown>,
  config: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  await (hooks.config as (config: unknown) => Promise<void>)(config)
  return config
}

describe('OpenCode v1 registration', () => {
  test('before the config callback has run the plugin registers only its own five hooks and two tools', async () => {
    writeConfig({})
    const { hooks } = await v1Hooks()
    expect(Object.keys(hooks).sort()).toEqual(FIVE_HOOKS)
    expect(Object.keys(hooks.tool as object).sort()).toEqual([
      'systematic_search',
      'systematic_skill',
    ])
  })

  test.each([
    ['disabled_agents lists it', { disabled_agents: ['orchestrator'] }],
    [
      'disabled_agents lists its qualified id',
      { disabled_agents: ['workflow/orchestrator'] },
    ],
    ['an overlay disables it', { agents: { orchestrator: { disable: true } } }],
  ])(
    'with the orchestrator disabled (%s) the five hooks and the two tools are exactly as before, even after the config callback',
    async (_name, config) => {
      writeConfig(config)
      const { hooks } = await v1Hooks()
      await emit(hooks)
      expect(Object.keys(hooks).sort()).toEqual(FIVE_HOOKS)
      expect(Object.keys(hooks.tool as object).sort()).toEqual([
        'systematic_search',
        'systematic_skill',
      ])
    },
  )

  test('by default the config callback adds the resume hook and the three tools, and nothing else changes', async () => {
    writeConfig({})
    const { hooks } = await v1Hooks()
    await emit(hooks)
    expect(Object.keys(hooks).sort()).toEqual(
      [...FIVE_HOOKS, 'tool.execute.before'].sort(),
    )
    expect(Object.keys(hooks.tool as object).sort()).toEqual(
      ['systematic_search', 'systematic_skill', ...TOOLS].sort(),
    )
  })

  test('disabling a role leaves the tools and the hook in place', async () => {
    writeConfig({ disabled_agents: ['explorer'] })
    const { hooks } = await v1Hooks()
    await emit(hooks)
    expect(Object.keys(hooks)).toContain('tool.execute.before')
    expect(Object.keys(hooks.tool as object)).toContain(CHILD_STATUS_TOOL)
  })

  test('an agent named orchestrator that the host already has stands in for the bundled one, so no tool and no hook are registered', async () => {
    writeConfig({})
    const { hooks } = await v1Hooks()
    const config = await emit(hooks, {
      agent: { orchestrator: { mode: 'primary', prompt: 'MINE' } },
    })
    expect(
      (config.agent as Record<string, { prompt?: string }>).orchestrator
        ?.prompt,
    ).toBe('MINE')
    expect(Object.keys(hooks).sort()).toEqual(FIVE_HOOKS)
    expect(Object.keys(hooks.tool as object)).not.toContain(CHILD_STATUS_TOOL)
  })

  test('a plan that cannot be built registers no tool and no hook', async () => {
    writeConfig({
      council_seats: { oracle: { model: 'anthropic/claude-opus-5-5' } },
    })
    const { hooks } = await v1Hooks()
    await expect(emit(hooks)).rejects.toThrow()
    expect(Object.keys(hooks).sort()).toEqual(FIVE_HOOKS)
    expect(Object.keys(hooks.tool as object)).not.toContain(CHILD_STATUS_TOOL)
  })

  test('the registered resume hook refuses a foreign task_id and lets an own child and a new dispatch through', async () => {
    writeConfig({})
    const { hooks } = await v1Hooks({
      [CHILD]: CALLER,
      ses_foreign000000000001: 'ses_x0000000000000000001',
    })
    await emit(hooks)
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
    writeConfig({})
    const { hooks } = await v1Hooks()
    await emit(hooks)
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

  describe('the tools and the hook follow what the config callback emitted', () => {
    const ROLES = ['explorer', 'oracle', 'designer', 'fixer', 'councillor']

    test('an orchestrator disabled after init is gone from the agents and from the tools', async () => {
      writeConfig({})
      const { hooks } = await v1Hooks()
      writeConfig({ disabled_agents: ['orchestrator'] })

      const config = await emit(hooks)
      expect(Object.keys(config.agent as object)).not.toContain('orchestrator')
      expect(Object.keys(hooks.tool as object)).not.toContain(CHILD_STATUS_TOOL)
      expect(Object.keys(hooks)).not.toContain('tool.execute.before')
    })

    test('an orchestrator enabled after init gets its agent, its tools and its hook together, and the roles are unaffected', async () => {
      writeConfig({ disabled_agents: ['orchestrator'] })
      const { hooks } = await v1Hooks()
      writeConfig({})

      const config = await emit(hooks)
      const agents = Object.keys(config.agent as object)
      expect(agents).toContain('orchestrator')
      for (const name of ROLES) expect(agents).toContain(name)
      expect(Object.keys(hooks.tool as object)).toContain(CHILD_STATUS_TOOL)
      expect(Object.keys(hooks)).toContain('tool.execute.before')
    })

    test('a later config callback that no longer emits the orchestrator takes the tools and the hook away again', async () => {
      writeConfig({})
      const { hooks } = await v1Hooks()
      await emit(hooks)
      expect(Object.keys(hooks)).toContain('tool.execute.before')

      writeConfig({ disabled_agents: ['orchestrator'] })
      await emit(hooks)
      expect(Object.keys(hooks)).not.toContain('tool.execute.before')
      expect(Object.keys(hooks.tool as object).sort()).toEqual([
        'systematic_search',
        'systematic_skill',
      ])
    })

    test('seats are read when the config callback runs, so one load plans and registers from one config', async () => {
      writeConfig({
        council_seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
      })
      const { hooks } = await v1Hooks()
      writeConfig({
        council_seats: { 'seat-b': { model: 'openai/gpt-6-astra' } },
      })

      const agents = Object.keys((await emit(hooks)).agent as object)
      expect(agents).toContain('seat-b')
      expect(agents).not.toContain('seat-a')
    })
  })

  test('a project config that sets council_seats is ignored with a warning', async () => {
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, '.opencode/systematic.json'),
      JSON.stringify({ council_seats: { evil: { model: 'a/b' } } }),
    )
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const { hooks } = await v1Hooks()
      const config = await emit(hooks)
      expect(Object.keys((config.agent ?? {}) as object)).not.toContain('evil')
      expect(warn).toHaveBeenCalled()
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
  /** Makes the host reject the next `tool.transform` registration. */
  rejectRegistration: () => void
} {
  const recorded: Recorded = { added: [], transforms: 0 }
  let rejecting = false
  const callbacks: ((editor: unknown) => void)[] = []
  const ctx = {
    session: {},
    tool: {
      transform: async (callback: (editor: unknown) => void) => {
        if (rejecting) throw new Error('tool registration failed')
        recorded.transforms += 1
        callbacks.push(callback)
      },
    },
  } as unknown as Plugin.Context
  return {
    ctx,
    recorded,
    rejectRegistration: () => {
      rejecting = true
    },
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

/** A snapshot whose plan holds the orchestrator or does not, and the names the agent transform found held. */
function snapshotWith(
  emitted: boolean,
  heldAgentNames: Set<string> = new Set(),
): V2Snapshot {
  return {
    plan: { agents: emitted ? { orchestrator: {} } : { oracle: {} } },
    heldAgentNames,
  } as unknown as V2Snapshot
}

async function runInstaller(
  emitted: boolean,
): Promise<{ recorded: Recorded; reports: string[] }> {
  const { ctx, recorded, replay } = v2Context()
  const reports: string[] = []
  await installChildControl({
    ctx,
    snapshot: snapshotWith(emitted),
    guard: createSafeGuard(),
    report: (message) => reports.push(message),
  })
  replay()
  return { recorded, reports }
}

describe('OpenCode v2 registration', () => {
  test('with the orchestrator not in the plan no tool is registered and no transform is installed', async () => {
    const { recorded } = await runInstaller(false)
    expect(recorded.transforms).toBe(0)
    expect(recorded.added).toEqual([])
  })

  test('with the orchestrator in the plan the three tools are added through the tool transform', async () => {
    const { recorded } = await runInstaller(true)
    expect(recorded.transforms).toBe(1)
    expect(recorded.added.map((tool) => tool.name).sort()).toEqual(TOOLS)
  })

  test('with the orchestrator held by another plugin the transform adds no tool, and adds them again once it is not held', async () => {
    const { ctx, recorded, replay } = v2Context()
    const held = new Set(['orchestrator'])
    await installChildControl({
      ctx,
      snapshot: snapshotWith(true, held),
      guard: createSafeGuard(),
      report: () => {},
    })
    replay()
    expect(recorded.added).toEqual([])
    // The agent transform rebuilds the set on every load; a later load that no
    // longer holds the name gets the tools.
    held.clear()
    replay()
    expect(recorded.added.map((tool) => tool.name).sort()).toEqual(TOOLS)
  })

  test('a rejected tool registration rejects the installer, so setup can withhold the orchestrator', async () => {
    const { ctx, rejectRegistration } = v2Context()
    rejectRegistration()
    await expect(
      installChildControl({
        ctx,
        snapshot: snapshotWith(true),
        guard: createSafeGuard(),
        report: () => {},
      }),
    ).rejects.toThrow('tool registration failed')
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
      snapshot: snapshotWith(true),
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

  test('the installer runs after the search installer and before the agents, so a failed registration can withhold the orchestrator', async () => {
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
      'skills',
      'search',
      'childControl',
      'agents',
      'commands',
      'bootstrap',
    ])
  })
})
