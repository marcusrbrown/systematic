import {
  afterEach,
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
import type { Plugin } from '@opencode/plugin'

import type { SketcherTools } from '../../src/lib/config-schema.js'
import {
  createSafeGuard,
  setupOpenCodeV2,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'
import { BOOTSTRAP_ENTRY_KEY } from '../../src/lib/opencode-v2-bootstrap.js'
import {
  CODEMODE_INSTRUCTION_KEY,
  cutInstructionEntries,
  decideSketcherRequest,
  installSketcher,
  SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
} from '../../src/lib/opencode-v2-sketcher.js'

const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')
const COMPOSED = 'SKETCHER-COMPOSED-PROMPT\n\nTool: shell.'
const BOOTSTRAP_TEXT =
  '<SYSTEMATIC_WORKFLOWS>load skills first</SYSTEMATIC_WORKFLOWS>'
const CODEMODE_TEXT = '# Code Mode\nexecute runs scripts.'
const OTHER_TEXT = 'Another plugin says:  keep   this\tbyte for byte.\n'
const DATE_TEXT = 'Today is a day.'

interface Part {
  type: 'text'
  text: string
  metadata?: unknown
}

/** The instruction part as the host builds it: one text, a `{key, text}` list. */
function instructionPart(
  entries: readonly { key: string; text: string }[],
): Part {
  return {
    type: 'text',
    text: entries.map((entry) => entry.text).join('\n\n'),
    metadata: { experimental: { instructions: entries } },
  }
}

function standardSystem(): Part[] {
  return [
    { type: 'text', text: COMPOSED },
    instructionPart([
      { key: CODEMODE_INSTRUCTION_KEY, text: CODEMODE_TEXT },
      { key: 'core/date', text: DATE_TEXT },
      { key: 'api/other-plugin.entry', text: OTHER_TEXT },
      { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text: BOOTSTRAP_TEXT },
    ]),
  ]
}

const systemTexts = (system: readonly Part[]): string[] =>
  system.map((part) => part.text)

function decide(
  tools: SketcherTools,
  toolKeys: readonly string[],
  overrides: { agent?: string; system?: readonly Part[] } = {},
) {
  return decideSketcherRequest({
    agent: overrides.agent ?? 'sketcher',
    systemTexts: systemTexts(overrides.system ?? standardSystem()),
    toolKeys,
    tools,
    composed: COMPOSED,
  })
}

describe('SKETCHER_BOOTSTRAP_INSTRUCTION_KEY', () => {
  test('is the host-prefixed key of the bootstrap entry', () => {
    expect(SKETCHER_BOOTSTRAP_INSTRUCTION_KEY).toBe(
      `api/${BOOTSTRAP_ENTRY_KEY}`,
    )
  })
})

describe('decideSketcherRequest: who owns the request', () => {
  test('leaves a request for any other agent alone', () => {
    expect(
      decide('shell', ['shell'], { agent: 'orchestrator' }),
    ).toBeUndefined()
  })

  test('leaves a sketcher request whose system text is not the composed text alone', () => {
    const system: Part[] = [
      { type: 'text', text: 'The user wrote their own sketcher.' },
      ...standardSystem().slice(1),
    ]
    expect(decide('shell', ['shell', 'read'], { system })).toBeUndefined()
  })

  test('leaves a request with no system text alone', () => {
    expect(decide('shell', ['shell'], { system: [] })).toBeUndefined()
  })

  test('takes the bundled text whatever else surrounds it in the system parts', () => {
    const system: Part[] = [
      { type: 'text', text: `${COMPOSED}\n` },
      ...standardSystem().slice(1),
    ]
    expect(decide('shell', ['shell'], { system })).toBeDefined()
  })
})

describe('decideSketcherRequest: the tools a setting keeps', () => {
  const HOST_TOOLS = ['shell', 'execute', 'read', 'subagent', 'skill']

  test('shell keeps only the shell key', () => {
    const decision = decide('shell', HOST_TOOLS)
    expect(decision?.keep).toEqual(['shell'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('execute keeps only execute', () => {
    const decision = decide('execute', HOST_TOOLS)
    expect(decision?.keep).toEqual(['execute'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('both keeps both', () => {
    const decision = decide('both', HOST_TOOLS)
    expect([...(decision?.keep ?? [])].sort()).toEqual(['execute', 'shell'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('shell with no direct shell keeps nothing and says so, with no substitute', () => {
    const decision = decide('shell', ['execute', 'read'])
    expect(decision?.keep).toEqual([])
    expect(decision?.diagnostic).toContain('shell')
  })

  test('both with the shell inside execute keeps execute alone and says nothing', () => {
    const decision = decide('both', ['execute', 'read', 'subagent'])
    expect(decision?.keep).toEqual(['execute'])
    expect(decision?.diagnostic).toBeUndefined()
  })

  test('execute with no execute tool keeps nothing and says so', () => {
    const decision = decide('execute', ['shell', 'read'])
    expect(decision?.keep).toEqual([])
    expect(decision?.diagnostic).toContain('execute')
  })

  test('both with no execute tool still offers the shell and says so', () => {
    const decision = decide('both', ['shell', 'read'])
    expect(decision?.keep).toEqual(['shell'])
    expect(decision?.diagnostic).toContain('execute')
  })

  test('both with neither tool keeps nothing and says so', () => {
    const decision = decide('both', ['read'])
    expect(decision?.keep).toEqual([])
    expect(decision?.diagnostic).toBeDefined()
  })
})

describe('decideSketcherRequest: the instruction entries cut', () => {
  test('always cuts the bootstrap entry', () => {
    for (const tools of ['shell', 'execute', 'both'] as const) {
      expect(decide(tools, ['shell', 'execute'])?.cutKeys).toContain(
        SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
      )
    }
  })

  test('cuts the Code Mode catalog with shell and keeps it with execute or both', () => {
    expect(decide('shell', ['shell'])?.cutKeys).toContain(
      CODEMODE_INSTRUCTION_KEY,
    )
    expect(decide('execute', ['execute'])?.cutKeys).not.toContain(
      CODEMODE_INSTRUCTION_KEY,
    )
    expect(decide('both', ['shell', 'execute'])?.cutKeys).not.toContain(
      CODEMODE_INSTRUCTION_KEY,
    )
  })
})

describe('cutInstructionEntries', () => {
  test('removes the named entry text and keeps every other entry byte for byte', () => {
    const system = standardSystem()
    const before = system[1]?.text ?? ''
    cutInstructionEntries(system, [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    const after = system[1]?.text ?? ''
    expect(after).not.toContain('<SYSTEMATIC_WORKFLOWS>')
    expect(after).toBe(before.replace(BOOTSTRAP_TEXT, ''))
    expect(after).toContain(OTHER_TEXT)
    expect(after).toContain(DATE_TEXT)
    expect(after).toContain(CODEMODE_TEXT)
    expect(system[0]?.text).toBe(COMPOSED)
  })

  test('cuts several keys and leaves a key that is absent alone', () => {
    const system = standardSystem()
    cutInstructionEntries(system, [
      SKETCHER_BOOTSTRAP_INSTRUCTION_KEY,
      CODEMODE_INSTRUCTION_KEY,
      'api/not-there',
    ])
    const after = system[1]?.text ?? ''
    expect(after).not.toContain('Code Mode')
    expect(after).not.toContain('SYSTEMATIC_WORKFLOWS')
    expect(after).toContain(OTHER_TEXT)
  })

  test('treats replacement patterns in the entry text as text', () => {
    const text = 'cost $& and $1 stay literal'
    const system: Part[] = [
      instructionPart([
        { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text },
        { key: 'core/date', text: DATE_TEXT },
      ]),
    ]
    cutInstructionEntries(system, [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    expect(system[0]?.text).not.toContain('$&')
    expect(system[0]?.text).toContain(DATE_TEXT)
  })

  test('leaves a part with no instruction listing alone, and tolerates odd input', () => {
    const plain: Part = { type: 'text', text: BOOTSTRAP_TEXT }
    const system: unknown[] = [plain, null, 'text', { text: 5 }]
    cutInstructionEntries(system, [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    expect(plain.text).toBe(BOOTSTRAP_TEXT)
    expect(() => cutInstructionEntries(undefined, ['x'])).not.toThrow()
  })

  test('does not cut an entry whose text is not in the part', () => {
    const part = instructionPart([
      { key: SKETCHER_BOOTSTRAP_INSTRUCTION_KEY, text: BOOTSTRAP_TEXT },
    ])
    part.text = 'someone else rewrote this part'
    cutInstructionEntries([part], [SKETCHER_BOOTSTRAP_INSTRUCTION_KEY])
    expect(part.text).toBe('someone else rewrote this part')
  })
})

// --- The installer and its hook -------------------------------------------------

type ContextHook = (event: unknown) => unknown

function snapshotWith(tools: SketcherTools, withAgent = true): V2Snapshot {
  return {
    config: { sketcher: { enabled: true, tools, project_skills: false } },
    plan: {
      agents: withAgent
        ? { sketcher: { name: 'sketcher', config: { prompt: COMPOSED } } }
        : {},
    },
  } as unknown as V2Snapshot
}

function createHost(refuse = false) {
  const hooks: { name: string; callback: ContextHook }[] = []
  const ctx = {
    session: {
      async hook(name: string, callback: ContextHook) {
        if (refuse) throw new Error('hook registry unavailable')
        hooks.push({ name, callback })
      },
    },
  } as unknown as Plugin.Context
  return { ctx, hooks }
}

function toolMap(keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries(keys.map((key) => [key, { name: key }]))
}

let errorSpy: Mock<typeof console.error>
let messages: string[]

beforeEach(() => {
  errorSpy = spyOn(console, 'error').mockImplementation(() => {})
  messages = []
})

afterEach(() => {
  errorSpy.mockRestore()
})

async function install(tools: SketcherTools, withAgent = true) {
  const host = createHost()
  await installSketcher({
    ctx: host.ctx,
    snapshot: snapshotWith(tools, withAgent),
    guard: createSafeGuard(),
    report: (message) => messages.push(message),
  })
  return host
}

function request(
  overrides: {
    agent?: string
    sessionID?: string
    tools?: readonly string[]
    system?: Part[]
  } = {},
) {
  return {
    agent: overrides.agent ?? 'sketcher',
    sessionID: overrides.sessionID ?? 'ses_1',
    tools: toolMap(overrides.tools ?? ['shell', 'execute', 'read']),
    system: overrides.system ?? standardSystem(),
    messages: [],
  }
}

describe('installSketcher', () => {
  test('registers nothing when the plan has no sketcher agent', async () => {
    const host = await install('shell', false)
    expect(host.hooks).toEqual([])
  })

  test('registers one context hook', async () => {
    const host = await install('shell')
    expect(host.hooks.map((hook) => hook.name)).toEqual(['context'])
  })

  test('lets a failed registration reject, so the caller can withhold the agent', async () => {
    const host = createHost(true)
    await expect(
      installSketcher({
        ctx: host.ctx,
        snapshot: snapshotWith('shell'),
        guard: createSafeGuard(),
        report: (message) => messages.push(message),
      }),
    ).rejects.toThrow('hook registry unavailable')
  })

  test('the hook leaves a request for another agent untouched', async () => {
    const host = await install('shell')
    const event = request({ agent: 'orchestrator' })
    const system = structuredClone(event.system)
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell', 'execute', 'read'])
    expect(event.system).toEqual(system)
    expect(messages).toEqual([])
  })

  test('the hook leaves a user agent named sketcher untouched', async () => {
    const host = await install('shell')
    const event = request({
      system: [
        { type: 'text', text: 'My own sketcher prompt.' },
        ...standardSystem().slice(1),
      ],
    })
    const system = structuredClone(event.system)
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell', 'execute', 'read'])
    expect(event.system).toEqual(system)
  })

  test('the hook prunes tools, cuts the bootstrap and the catalog for shell', async () => {
    const host = await install('shell')
    const event = request()
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['shell'])
    const text = event.system[1]?.text ?? ''
    expect(text).not.toContain('SYSTEMATIC_WORKFLOWS')
    expect(text).not.toContain('Code Mode')
    expect(text).toContain(OTHER_TEXT)
    expect(event.system[0]?.text).toBe(COMPOSED)
  })

  test('the hook keeps the catalog for execute and both', async () => {
    for (const tools of ['execute', 'both'] as const) {
      const host = await install(tools)
      const event = request()
      await host.hooks[0]?.callback(event)
      expect(event.system[1]?.text).toContain('Code Mode')
      expect(event.system[1]?.text).not.toContain('SYSTEMATIC_WORKFLOWS')
    }
  })

  test('the hook offers execute alone for execute, and both tools for both', async () => {
    const executeHost = await install('execute')
    const executeEvent = request()
    await executeHost.hooks[0]?.callback(executeEvent)
    expect(Object.keys(executeEvent.tools)).toEqual(['execute'])

    const bothHost = await install('both')
    const bothEvent = request()
    await bothHost.hooks[0]?.callback(bothEvent)
    expect(Object.keys(bothEvent.tools).sort()).toEqual(['execute', 'shell'])
  })

  test('shell with no direct shell reports once per session and substitutes nothing', async () => {
    const host = await install('shell')
    const first = request({ tools: ['execute', 'read'] })
    await host.hooks[0]?.callback(first)
    await host.hooks[0]?.callback(request({ tools: ['execute', 'read'] }))
    await host.hooks[0]?.callback(request({ tools: ['execute', 'read'] }))
    expect(Object.keys(first.tools)).toEqual([])
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('shell')

    await host.hooks[0]?.callback(
      request({ sessionID: 'ses_2', tools: ['execute'] }),
    )
    expect(messages).toHaveLength(2)
  })

  test('both with the shell inside execute offers execute alone and reports nothing', async () => {
    const host = await install('both')
    const event = request({ tools: ['execute', 'read', 'subagent'] })
    await host.hooks[0]?.callback(event)
    expect(Object.keys(event.tools)).toEqual(['execute'])
    expect(messages).toEqual([])
  })

  test('execute or both with no execute tool reports, and both still offers the shell', async () => {
    const executeHost = await install('execute')
    const executeEvent = request({ tools: ['shell', 'read'] })
    await executeHost.hooks[0]?.callback(executeEvent)
    expect(Object.keys(executeEvent.tools)).toEqual([])
    expect(messages).toHaveLength(1)

    messages.length = 0
    const bothHost = await install('both')
    const bothEvent = request({ tools: ['shell', 'read'] })
    await bothHost.hooks[0]?.callback(bothEvent)
    expect(Object.keys(bothEvent.tools)).toEqual(['shell'])
    expect(messages).toHaveLength(1)
  })

  test('the hook never throws on an event it does not understand', async () => {
    const host = await install('shell')
    for (const event of [undefined, null, 'x', {}, { agent: 'sketcher' }]) {
      expect(() => host.hooks[0]?.callback(event)).not.toThrow()
    }
  })
})

// --- Publish only after the hook registered -------------------------------------

describe('setupOpenCodeV2 and the sketcher hook', () => {
  let tempRoot: string
  let homeDir: string

  beforeEach(() => {
    tempRoot = fs.mkdtempSync(
      path.join(fs.realpathSync(os.tmpdir()), 'oc-v2-sketcher-'),
    )
    homeDir = path.join(tempRoot, 'home')
    const configDir = path.join(homeDir, '.config/opencode')
    fs.mkdirSync(configDir, { recursive: true })
    fs.mkdirSync(path.join(tempRoot, 'project'), { recursive: true })
    fs.writeFileSync(
      path.join(configDir, 'systematic.json'),
      JSON.stringify({ sketcher: { enabled: true, tools: 'both' } }),
    )
  })

  afterEach(() => {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  })

  function hostWith(hookRefused: boolean) {
    const base = createHost(hookRefused)
    const ctx = {
      location: { directory: path.join(tempRoot, 'project') },
      session: (base.ctx as unknown as { session: unknown }).session,
      skill: { async transform() {} },
      command: {
        async list() {
          return { data: [] }
        },
        async transform() {},
      },
      tool: { async transform() {}, async hook() {} },
      agent: { transform() {} },
    } as unknown as Plugin.Context
    return { ctx, hooks: base.hooks }
  }

  async function plannedAgents(hookRefused: boolean) {
    const host = hostWith(hookRefused)
    const seen: string[][] = []
    await setupOpenCodeV2(host.ctx, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      installers: {
        // Only the sketcher slot runs for real: the rest would need a full host.
        toolGuard: () => {},
        skills: () => {},
        search: () => {},
        childControl: () => {},
        commands: () => {},
        bootstrap: () => {},
        agents: ({ snapshot }) => {
          seen.push(Object.keys(snapshot.plan.agents))
        },
      },
    })
    return { seen, host }
  }

  test('publishes sketcher after its hook registered', async () => {
    const { seen, host } = await plannedAgents(false)
    expect(host.hooks.map((hook) => hook.name)).toEqual(['context'])
    expect(seen[0]).toContain('sketcher')
  })

  test('registers the hook before the agents installer runs', async () => {
    const order: string[] = []
    const host = hostWith(false)
    await setupOpenCodeV2(host.ctx, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      installers: {
        toolGuard: () => {},
        skills: () => {},
        search: () => {},
        childControl: () => {},
        commands: () => {},
        bootstrap: () => {},
        sketcher: () => {
          order.push('sketcher')
        },
        agents: () => {
          order.push('agents')
        },
      },
    })
    expect(order).toEqual(['sketcher', 'agents'])
  })

  test('does not publish sketcher when the hook fails to register, and says why', async () => {
    const { seen } = await plannedAgents(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain('sketcher')
    expect(seen[0]?.length).toBeGreaterThan(0)
    const reported = errorSpy.mock.calls.map((call) => String(call[0]))
    const line = reported.find((message) => message.includes('sketcher'))
    expect(line).toContain('systematic:')
    expect(line).toContain('hook registry unavailable')
    expect(line).toContain('not installed')
  })

  test('a sketcher installer that throws also withholds the agent', async () => {
    const host = hostWith(false)
    const seen: string[][] = []
    await setupOpenCodeV2(host.ctx, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      installers: {
        toolGuard: () => {},
        skills: () => {},
        search: () => {},
        childControl: () => {},
        commands: () => {},
        bootstrap: () => {},
        sketcher: () => {
          throw new Error('refused')
        },
        agents: ({ snapshot }) => {
          seen.push(Object.keys(snapshot.plan.agents))
        },
      },
    })
    expect(seen[0]).not.toContain('sketcher')
  })
})
