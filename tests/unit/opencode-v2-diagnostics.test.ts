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
import type { PlannedAgent } from '../../src/lib/asset-plan.js'
import { installChildControl } from '../../src/lib/child-control.js'
import {
  type DiagnosticReporter,
  diagnosticNotice,
  MAX_CLAIMED_DIAGNOSTICS,
} from '../../src/lib/diagnostics.js'
import { toastText } from '../../src/lib/opencode-v1-diagnostics.js'
import {
  applyPlannedAgent,
  createSafeGuard,
  installAgents,
  type OpenCodeV2Deps,
  setupOpenCodeV2,
  type V2Installer,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'
import {
  BOOTSTRAP_MAX_BYTES,
  installBootstrap,
} from '../../src/lib/opencode-v2-bootstrap.js'
import { installCommands } from '../../src/lib/opencode-v2-commands.js'
import {
  createV2Diagnostics,
  DIAGNOSTICS_RPC,
  MAX_KEPT_NOTICES,
  MAX_RECENT_LINES,
  type V2DiagnosticsSnapshot,
} from '../../src/lib/opencode-v2-diagnostics.js'
import { installRoleAccess } from '../../src/lib/opencode-v2-role-access.js'
import { installSketcher } from '../../src/lib/opencode-v2-sketcher.js'
import { installSkillAccess } from '../../src/lib/opencode-v2-skill-access.js'
import {
  addBundledSkill,
  createDurableSkillOutputs,
  installSkills,
  readBundledSkills,
} from '../../src/lib/opencode-v2-skills.js'
import { installSearch } from '../../src/lib/search-tool.js'

let errorSpy: Mock<typeof console.error>
let warnSpy: Mock<typeof console.warn>

beforeEach(() => {
  errorSpy = spyOn(console, 'error').mockImplementation(() => {})
  warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
  warnSpy.mockRestore()
})

const fixable = (subject: string) =>
  diagnosticNotice('fixable', 'test-kind', subject)
const degraded = (subject: string, toast?: string) =>
  diagnosticNotice('degraded', 'test-kind', subject, undefined, toast)
const quiet = (subject: string) =>
  diagnosticNotice('none', 'test-kind', subject)

const store = (directory = '/work/app') => createV2Diagnostics({ directory })

describe('the v2 reporter', () => {
  test('writes the prefixed line to standard error and keeps it', () => {
    const diagnostics = store()

    diagnostics.report('a thing broke', fixable('a'))

    expect(errorSpy.mock.calls).toEqual([['systematic: a thing broke']])
    const pulled = diagnostics.snapshot()
    expect(pulled.lines).toEqual([
      { seq: 1, line: 'systematic: a thing broke' },
    ])
    expect(pulled.notices).toEqual([
      {
        key: expect.any(String),
        seq: 1,
        noticeClass: 'fixable',
        line: 'systematic: a thing broke',
      },
    ])
  })

  test('keeps a line as printed on either stream', () => {
    const diagnostics = store()

    diagnostics.warn('[systematic] loader warning', fixable('a'))
    diagnostics.error('Failed to read x: y', degraded('b', 'short text'))

    expect(warnSpy.mock.calls).toEqual([['[systematic] loader warning']])
    expect(errorSpy.mock.calls).toEqual([['Failed to read x: y']])
    const pulled = diagnostics.snapshot()
    expect(pulled.lines.map((entry) => entry.line)).toEqual([
      '[systematic] loader warning',
      'Failed to read x: y',
    ])
    expect(pulled.notices[1]).toMatchObject({
      noticeClass: 'degraded',
      toast: 'short text',
    })
  })

  test('a none diagnostic is in the lines and not in the notices', () => {
    const diagnostics = store()

    diagnostics.report('informational', quiet('a'))

    expect(diagnostics.snapshot().lines).toHaveLength(1)
    expect(diagnostics.snapshot().notices).toEqual([])
  })

  test('the same problem five times is five lines and one notice', () => {
    const diagnostics = store()

    for (let attempt = 0; attempt < 5; attempt++) {
      diagnostics.report(`broke: error ${attempt}`, degraded('label'))
    }

    const pulled = diagnostics.snapshot()
    expect(pulled.lines).toHaveLength(5)
    expect(pulled.notices).toHaveLength(1)
    expect(pulled.notices[0]?.line).toBe('systematic: broke: error 0')
    expect(pulled.notices[0]?.seq).toBe(1)
  })

  test('a different subject or kind is another notice', () => {
    const diagnostics = store()

    diagnostics.report('one', fixable('a'))
    diagnostics.report('two', fixable('b'))
    diagnostics.report('three', diagnosticNotice('fixable', 'other', 'a'))

    const keys = diagnostics.snapshot().notices.map((notice) => notice.key)
    expect(new Set(keys).size).toBe(3)
  })

  test('line 201 drops the oldest, counts it, and keeps its notice whole', () => {
    const diagnostics = store()

    diagnostics.report('the first problem', fixable('first'))
    for (let index = 0; index < MAX_RECENT_LINES; index++) {
      diagnostics.report(`filler ${index}`, quiet(`filler-${index}`))
    }

    const pulled = diagnostics.snapshot()
    expect(MAX_RECENT_LINES).toBe(200)
    expect(pulled.lines).toHaveLength(200)
    expect(pulled.linesDropped).toBe(1)
    expect(pulled.lines[0]?.line).toBe('systematic: filler 0')
    expect(pulled.notices[0]?.line).toBe('systematic: the first problem')
  })

  test('past the notice bound no notice is kept and the pull says how many were not', () => {
    const diagnostics = store()

    for (let index = 0; index < MAX_KEPT_NOTICES + 3; index++) {
      diagnostics.report(`problem ${index}`, fixable(`p${index}`))
    }
    // A repeat of a notice that was not kept is not counted again.
    diagnostics.report('again', fixable(`p${MAX_KEPT_NOTICES}`))

    const pulled = diagnostics.snapshot()
    expect(pulled.notices).toHaveLength(MAX_KEPT_NOTICES)
    expect(pulled.noticesNotKept).toBe(3)
  })

  test('the count of notices not kept is itself bounded', () => {
    const diagnostics = store()

    for (
      let index = 0;
      index < MAX_KEPT_NOTICES + MAX_CLAIMED_DIAGNOSTICS + 10;
      index++
    ) {
      diagnostics.report(`problem ${index}`, fixable(`p${index}`))
    }

    expect(diagnostics.snapshot().noticesNotKept).toBe(MAX_CLAIMED_DIAGNOSTICS)
  })

  test('two locations keep their own lines and share one server epoch', () => {
    const first = store('/work/one')
    const second = createV2Diagnostics({
      directory: '/work/two',
      workspaceID: 'wrk_1',
    })

    first.report('only in one', fixable('a'))

    expect(second.snapshot().lines).toEqual([])
    expect(second.snapshot().location).toEqual({
      directory: '/work/two',
      workspaceID: 'wrk_1',
    })
    expect(first.snapshot().location).toEqual({ directory: '/work/one' })
    expect(first.snapshot().epoch).toBe(second.snapshot().epoch)
    expect(first.snapshot().epoch).not.toBe('')
  })

  test('a pull is strict JSON', () => {
    const diagnostics = createV2Diagnostics({
      directory: '/work/app',
      workspaceID: undefined,
    })
    diagnostics.report('x', fixable('a'))

    const pulled = diagnostics.snapshot()

    expect(JSON.parse(JSON.stringify(pulled))).toStrictEqual(pulled)
  })

  test('a pull is a copy that later lines do not change', () => {
    const diagnostics = store()
    diagnostics.report('one', fixable('a'))
    const before = diagnostics.snapshot()

    diagnostics.report('two', fixable('b'))

    expect(before.lines).toHaveLength(1)
    expect(before.notices).toHaveLength(1)
  })
})

describe('the changed signal', () => {
  test('fires once for each line, after the line is kept', () => {
    const diagnostics = store()
    const seen: number[] = []
    diagnostics.onChange(() => seen.push(diagnostics.snapshot().lines.length))

    diagnostics.report('one', quiet('a'))
    diagnostics.report('two', quiet('b'))

    expect(seen).toEqual([1, 2])
  })

  test('a signal that throws, rejects or never settles reaches nobody', () => {
    for (const signal of [
      () => {
        throw new Error('sync')
      },
      () => Promise.reject(new Error('async')),
      () => new Promise<void>(() => {}),
    ]) {
      const diagnostics = store()
      diagnostics.onChange(signal)

      expect(() => diagnostics.report('one', fixable('a'))).not.toThrow()
      expect(diagnostics.snapshot().lines).toHaveLength(1)
    }
  })

  test('a standard error that throws still keeps the line and does not throw', () => {
    errorSpy.mockImplementation(() => {
      throw new Error('EPIPE')
    })
    const diagnostics = store()

    expect(() => diagnostics.report('one', fixable('a'))).not.toThrow()
    expect(diagnostics.snapshot().lines).toHaveLength(1)
  })
})

describe('the RPC definition', () => {
  test('is a plain object with one method and one event', () => {
    expect(DIAGNOSTICS_RPC.id).toBe('systematic')
    expect(Object.keys(DIAGNOSTICS_RPC.methods)).toEqual(['diagnostics'])
    expect(Object.keys(DIAGNOSTICS_RPC.events)).toEqual(['changed'])
    expect(DIAGNOSTICS_RPC.methods.diagnostics.input).toEqual({ type: 'null' })
    expect(JSON.parse(JSON.stringify(DIAGNOSTICS_RPC))).toStrictEqual(
      DIAGNOSTICS_RPC,
    )
  })

  test('its output schema requires every field a pull returns', () => {
    const diagnostics = store()
    diagnostics.report('x', fixable('a'))

    const required: string[] = [
      ...DIAGNOSTICS_RPC.methods.diagnostics.output.required,
    ]
    expect(required.sort()).toEqual(Object.keys(diagnostics.snapshot()).sort())
  })
})

/**
 * Each v2 template raised through its own code path: the class it carries, and
 * that a toast cut from it still names what is involved and what to do.
 */
describe('the class of every v2 diagnostic', () => {
  const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')
  let root: string
  let homeDir: string
  let projectDir: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'oc-v2-d-'))
    homeDir = path.join(root, 'home')
    projectDir = path.join(homeDir, 'src/github.com/organisation/application')
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  interface Raised {
    line: string
    noticeClass: string
    kind: string
    subject: string
    toast?: string
  }

  function recorder() {
    const raised: Raised[] = []
    const report: DiagnosticReporter = (message, notice) => {
      raised.push({
        line: `systematic: ${message}`,
        noticeClass: notice.noticeClass,
        ...notice.identity,
        ...(notice.toast !== undefined && { toast: notice.toast }),
      })
    }
    return { raised, report, guard: createSafeGuard(report) }
  }

  type Recorder = ReturnType<typeof recorder>

  const snapshot = (overrides: Record<string, unknown> = {}): V2Snapshot =>
    ({
      config: { disabled_skills: [], search: { enabled: true } },
      plan: {
        agents: {},
        commands: {},
        enabledSkills: [],
        discoveredRouting: {},
      },
      bootstrapContent: 'bootstrap',
      directory: projectDir,
      packageRoot: PACKAGE_ROOT,
      ...overrides,
    }) as unknown as V2Snapshot

  const install = async (
    installer: V2Installer,
    host: unknown,
    { report, guard }: Recorder,
    shot: V2Snapshot = snapshot(),
  ): Promise<void> => {
    await installer({
      ctx: host as Plugin.Context,
      snapshot: shot,
      guard,
      report,
    })
  }

  const agent = (name: string, config: Record<string, unknown> = {}) =>
    ({
      name,
      config: { prompt: 'p', ...config },
      permission: { kind: 'managed', rules: [] },
    }) as unknown as PlannedAgent

  const agentEditor = (existing: unknown) => ({
    get: () => existing,
    update: (_id: string, update: (record: unknown) => void) =>
      update({ request: { body: {} }, permissions: [] }),
    remove: () => {},
    default: () => {},
  })

  /** A tool editor in which the named ids are already taken. */
  const toolHost = (taken: readonly string[]) => ({
    session: { async hook() {} },
    skill: { async transform() {} },
    tool: {
      async transform(apply: (editor: unknown) => void) {
        apply({
          get: (name: string) => (taken.includes(name) ? {} : undefined),
          add: () => {},
        })
      },
    },
  })

  async function setupRaised(
    overrides: Partial<OpenCodeV2Deps>,
    directory: string | undefined = projectDir,
  ): Promise<Raised[]> {
    let pull: (() => Promise<V2DiagnosticsSnapshot>) | undefined
    const host = {
      location: directory === undefined ? {} : { directory },
      agent: { async transform() {} },
      tool: { async transform() {}, async hook() {} },
      rpc: {
        async register(
          _definition: unknown,
          handlers: { diagnostics: () => Promise<V2DiagnosticsSnapshot> },
        ) {
          pull = handlers.diagnostics
          return { events: { emit: async () => {} } }
        },
      },
    }
    const nothing = () => {}
    await setupOpenCodeV2(host as unknown as Plugin.Context, {
      packageRoot: PACKAGE_ROOT,
      homeDir,
      ...overrides,
      installers: {
        toolGuard: nothing,
        skills: nothing,
        skillAccess: nothing,
        roleAccess: nothing,
        search: nothing,
        childControl: nothing,
        sketcher: nothing,
        agents: nothing,
        commands: nothing,
        bootstrap: nothing,
        ...overrides.installers,
      },
    })
    const pulled = await pull?.()
    return (pulled?.notices ?? []).map((notice) => {
      const [kind, subject] = JSON.parse(notice.key) as string[]
      return {
        line: notice.line,
        noticeClass: notice.noticeClass,
        kind: kind as string,
        subject: subject as string,
        ...(notice.toast !== undefined && { toast: notice.toast }),
      }
    })
  }

  const throwing = (message: string) => () => {
    throw new Error(message)
  }

  const LONG_ERROR =
    'EACCES: permission denied, open /Users/someone/src/github.com/organisation/application/.opencode/a-rather-long-file-name.json while the host was reading its own state'

  const ids = { sessionID: 's', messageID: 'm', callID: 'c' }

  const storage = (overrides: Record<string, unknown> = {}) => ({
    set: async () => {},
    get: async () => undefined,
    remove: async () => {},
    scan: async () => ({ entries: [] }),
    ...overrides,
  })

  async function durable(
    host: Record<string, unknown>,
    act: (
      outputs: ReturnType<typeof createDurableSkillOutputs>,
    ) => Promise<unknown>,
    options: Record<string, unknown> = {},
  ): Promise<Raised[]> {
    const { raised, report } = recorder()
    await act(
      createDurableSkillOutputs(storage(host) as never, {
        report,
        ...options,
      }),
    )
    return raised
  }

  async function commands(
    plan: Record<string, unknown>,
    host: { builtIns?: string[]; prompt?: () => Promise<void> } = {},
    run?: string,
  ): Promise<Raised[]> {
    const record = recorder()
    const added = new Map<string, { execute: (i: unknown) => Promise<void> }>()
    await install(
      installCommands,
      {
        session: { prompt: host.prompt ?? (async () => {}) },
        command: {
          list: async () => ({
            data: (host.builtIns ?? []).map((name) => ({ name })),
          }),
          transform: async (apply: (editor: unknown) => void) =>
            apply({
              add: (definition: {
                name: string
                execute: (i: unknown) => Promise<void>
              }) => added.set(definition.name, definition),
            }),
        },
      },
      record,
      snapshot({
        plan: { commands: {}, discoveredRouting: {}, ...plan },
      }),
    )
    if (run !== undefined) {
      await added
        .get(run)
        ?.execute({ sessionID: 's', prompt: { text: '' } })
        .catch(() => {})
    }
    return record.raised
  }

  async function sketcherRequest(
    sketcher: { tools: string; extra_tools?: string[] },
    offered: string[],
    host: {
      context?: () => Promise<unknown>
      models?: () => Promise<unknown>
      registered?: unknown[]
      servers?: string[]
      system?: unknown
      agentSystem?: string
    } = {},
  ): Promise<Raised[]> {
    const record = recorder()
    const hooks = new Map<string, (event: unknown) => unknown>()
    await install(
      installSketcher,
      {
        session: {
          hook: async (name: string, hook: (event: unknown) => unknown) => {
            hooks.set(name, hook)
          },
          context: host.context ?? (async () => []),
        },
        model: { list: host.models ?? (async () => ({ data: [] })) },
        tool: { list: async () => host.registered ?? [] },
        agent: {
          get: async () => ({ data: { system: host.agentSystem } }),
        },
        mcp: {
          list: async () => ({
            data: (host.servers ?? []).map((name) => ({ name })),
          }),
        },
      },
      record,
      snapshot({
        config: {
          sketcher: { enabled: true, extra_tools: [], ...sketcher },
        },
        plan: { agents: { sketcher: { config: { prompt: 'PROMPT' } } } },
      }),
    )
    await hooks.get('context')?.({
      agent: 'sketcher',
      system: 'system' in host ? host.system : [{ text: 'PROMPT' }],
      tools: Object.fromEntries(offered.map((name) => [name, {}])),
      messages: [{ role: 'assistant', content: [] }],
      sessionID: 's',
    })
    await Bun.sleep(5)
    return record.raised
  }

  async function skillAccess(
    packageRoot: string,
    host: Record<string, unknown>,
  ): Promise<Raised[]> {
    const record = recorder()
    await install(installSkillAccess, host, record, snapshot({ packageRoot }))
    return record.raised
  }

  async function roleAccess(host: Record<string, unknown>): Promise<Raised[]> {
    const record = recorder()
    await install(
      installRoleAccess,
      host,
      record,
      snapshot({
        plan: {
          agents: { oracle: { deniesDispatch: true, ...agent('oracle') } },
        },
      }),
    )
    return record.raised
  }

  async function bootstrap(
    content: string,
    host: Record<string, unknown>,
  ): Promise<Raised[]> {
    const record = recorder()
    let prompt: ((event: unknown) => Promise<unknown>) | undefined
    await install(
      installBootstrap,
      {
        session: {
          hook: async (_name: string, hook: typeof prompt) => {
            prompt = hook
          },
          get: async () => ({}),
          ...host,
        },
      },
      record,
      snapshot({ bootstrapContent: content }),
    )
    await prompt?.({ sessionID: 's' })
    return record.raised
  }

  interface Case {
    /** The diagnostic, as the table in `src/lib/AGENTS.md` names it. */
    name: string
    raise: () => Promise<Raised[]> | Raised[]
    noticeClass: 'fixable' | 'degraded' | 'none'
    kind: string
    subject?: string
    /** What a toast of it must still show. */
    keeps: string[]
  }

  const cases: Case[] = [
    {
      name: 'a callback that failed',
      raise: () => {
        const { raised, guard } = recorder()
        guard.sync('skills installer', 'degraded', throwing(LONG_ERROR))()
        return raised
      },
      noticeClass: 'degraded',
      kind: 'callback-failed',
      subject: 'skills installer',
      keeps: ['skills installer failed'],
    },
    {
      name: 'a model that is not provider/model',
      raise: () => {
        const { raised, report } = recorder()
        applyPlannedAgent(
          agentEditor(undefined) as never,
          agent('correctness-reviewer', { model: 'no-provider' }),
          new Set(),
          [],
          report,
        )
        return raised
      },
      noticeClass: 'fixable',
      kind: 'agent-model-invalid',
      subject: 'correctness-reviewer',
      keeps: ['correctness-reviewer', 'no-provider', 'not provider/model'],
    },
    {
      name: 'a read-only agent also defined by another',
      raise: () => {
        const { raised, report } = recorder()
        applyPlannedAgent(
          agentEditor({}) as never,
          agent('connections-researcher'),
          new Set(),
          ['connections-researcher'],
          report,
        )
        return raised
      },
      noticeClass: 'fixable',
      kind: 'agent-definition-replaced',
      subject: 'connections-researcher',
      keeps: ['connections-researcher', "kept only that entry's model"],
    },
    {
      name: 'a bundled agent name already taken',
      raise: () => {
        const { raised, report } = recorder()
        applyPlannedAgent(
          agentEditor({}) as never,
          agent('adversarial-document-reviewer'),
          new Set(),
          [],
          report,
        )
        return raised
      },
      noticeClass: 'fixable',
      kind: 'agent-name-taken',
      subject: 'adversarial-document-reviewer',
      keeps: ['adversarial-document-reviewer', 'skipping the bundled agent'],
    },
    {
      name: 'a council seat name already taken',
      raise: async () => {
        const record = recorder()
        await install(
          installAgents,
          {
            agent: {
              transform: async (apply: (editor: unknown) => void) =>
                apply(agentEditor({})),
            },
          },
          record,
          snapshot({
            config: { council_seats: { 'councillor-alpha': {} } },
            plan: {
              agents: { 'councillor-alpha': agent('councillor-alpha') },
            },
          }),
        )
        return record.raised
      },
      noticeClass: 'fixable',
      kind: 'council-seat-name-taken',
      subject: 'councillor-alpha',
      keeps: ['councillor-alpha', 'skipping the council seat'],
    },
    {
      name: 'no project directory',
      raise: () => setupRaised({}, ''),
      noticeClass: 'degraded',
      kind: 'project-directory-missing',
      keeps: ['no project directory', 'user-level config only'],
    },
    {
      name: 'a bootstrap that cannot be read',
      raise: () => {
        fs.mkdirSync(path.join(homeDir, '.config/opencode'), {
          recursive: true,
        })
        const file = path.join(homeDir, 'bootstrap-directory')
        fs.mkdirSync(file)
        fs.writeFileSync(
          path.join(homeDir, '.config/opencode/systematic.json'),
          JSON.stringify({ bootstrap: { file } }),
        )
        return setupRaised({})
      },
      noticeClass: 'fixable',
      kind: 'bootstrap-unreadable',
      keeps: ['bootstrap could not be read'],
    },
    {
      name: 'an asset plan that cannot be built',
      raise: () => {
        const broken = path.join(root, 'broken-package')
        fs.mkdirSync(path.join(broken, 'skills'), { recursive: true })
        fs.writeFileSync(path.join(broken, 'agents'), 'not a directory')
        return setupRaised({ packageRoot: broken })
      },
      noticeClass: 'degraded',
      kind: 'asset-plan-failed',
      keeps: ['asset plan could not be built'],
    },
    {
      name: 'child control that did not register',
      raise: () =>
        setupRaised({
          installers: { childControl: throwing(LONG_ERROR) },
        }),
      noticeClass: 'degraded',
      kind: 'child-control-registration-failed',
      keeps: ['orchestrator is not installed'],
    },
    {
      name: 'a tool guard that did not register',
      raise: () =>
        setupRaised({ installers: { toolGuard: throwing(LONG_ERROR) } }),
      noticeClass: 'degraded',
      kind: 'tool-guard-registration-failed',
      keeps: ['tool guard did not register', 'guarded agents', 'not installed'],
    },
    {
      name: 'a sketcher that did not set up',
      raise: () =>
        setupRaised({ installers: { sketcher: throwing(LONG_ERROR) } }),
      noticeClass: 'degraded',
      kind: 'sketcher-setup-failed',
      keeps: ['sketcher agent is not installed'],
    },
    {
      name: 'a bootstrap over the entry limit',
      raise: () => bootstrap('x'.repeat(BOOTSTRAP_MAX_BYTES), {}),
      noticeClass: 'fixable',
      kind: 'bootstrap-too-large',
      keeps: ['byte limit', 'not injecting it'],
    },
    {
      name: 'a bootstrap that could not be put',
      raise: () =>
        bootstrap('b', {
          instructions: { entry: { put: throwing(LONG_ERROR) } },
        }),
      noticeClass: 'degraded',
      kind: 'bootstrap-put-failed',
      keeps: ['bootstrap was not applied'],
    },
    {
      name: 'a bundled skill that cannot be read',
      raise: () => {
        const { raised, report } = recorder()
        const skills = path.join(root, 'skills')
        const file = path.join(skills, 'compound-refresh/SKILL.md')
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, '---\nname: compound-refresh\n---\nbody\n')
        const read = fs.readFileSync
        let reads = 0
        const spy = spyOn(fs, 'readFileSync').mockImplementation(((
          target: string,
          encoding: BufferEncoding,
        ) => {
          if (target === file && ++reads > 1) throw new Error(LONG_ERROR)
          return read(target, encoding)
        }) as typeof fs.readFileSync)
        try {
          readBundledSkills(skills, ['compound-refresh'], report)
        } finally {
          spy.mockRestore()
        }
        return raised
      },
      noticeClass: 'degraded',
      kind: 'skill-unreadable',
      subject: 'compound-refresh',
      keeps: ['compound-refresh', 'could not be read'],
    },
    {
      name: 'a bundled skill id already taken',
      raise: () => {
        const { raised, report } = recorder()
        addBundledSkill(
          { get: () => ({}), add: () => {} } as never,
          { id: 'ce:compound-refresh' } as never,
          new Set(),
          report,
        )
        return raised
      },
      noticeClass: 'fixable',
      kind: 'skill-name-taken',
      subject: 'ce:compound-refresh',
      keeps: ['ce:compound-refresh', 'skipping the bundled skill'],
    },
    {
      name: 'systematic_skill already taken',
      raise: async () => {
        const record = recorder()
        await install(installSkills, toolHost(['systematic_skill']), record)
        return record.raised
      },
      noticeClass: 'fixable',
      kind: 'tool-name-taken',
      subject: 'systematic_skill',
      keeps: ['systematic_skill', 'not registering the bundled one'],
    },
    {
      name: 'a skill output id that cannot be stored',
      raise: () =>
        durable({}, (outputs) =>
          outputs.put({ ...ids, callID: '\uD800' }, 'out'),
        ),
      noticeClass: 'none',
      kind: 'skill-output-unstorable-id',
      keeps: [],
    },
    {
      name: 'a skill output over the size cap',
      raise: () =>
        durable({}, (outputs) => outputs.put(ids, 'out'), {
          maxEntryBytes: 1,
        }),
      noticeClass: 'none',
      kind: 'skill-output-too-large',
      keeps: [],
    },
    {
      name: 'a skill output write that did not finish',
      raise: () =>
        durable(
          { set: () => new Promise(() => {}) },
          (outputs) => outputs.put(ids, 'out'),
          { deadlineMs: 5 },
        ),
      noticeClass: 'none',
      kind: 'skill-output-write-timeout',
      keeps: [],
    },
    {
      name: 'a skill output that could not be kept',
      raise: () =>
        durable({ set: async () => throwing(LONG_ERROR)() }, (outputs) =>
          outputs.put(ids, 'out'),
        ),
      noticeClass: 'none',
      kind: 'skill-output-write-failed',
      keeps: [],
    },
    {
      name: 'old skill outputs that could not be removed',
      raise: () =>
        durable({ scan: async () => throwing(LONG_ERROR)() }, (outputs) =>
          outputs.put(ids, 'out'),
        ),
      noticeClass: 'none',
      kind: 'skill-output-cleanup-failed',
      keeps: [],
    },
    {
      name: 'a kept skill output that could not be read',
      raise: () =>
        durable({ get: async () => throwing(LONG_ERROR)() }, (outputs) =>
          outputs.get(ids),
        ),
      noticeClass: 'none',
      kind: 'skill-output-unreadable',
      keeps: [],
    },
    {
      name: 'a packaged skills directory that cannot be resolved',
      raise: () => {
        const linked = path.join(root, 'linked-package')
        fs.mkdirSync(linked)
        fs.symlinkSync(root, path.join(linked, 'skills'))
        return skillAccess(linked, {})
      },
      noticeClass: 'degraded',
      kind: 'skill-access-root-unresolved',
      keeps: ['skills directory', 'not allowed without asking'],
    },
    {
      name: 'a host with no permission or tool hook',
      raise: () => skillAccess(PACKAGE_ROOT, {}),
      noticeClass: 'degraded',
      kind: 'skill-access-no-hook',
      keeps: ['skills directory', 'not allowed without asking'],
    },
    {
      name: 'skill access hooks that did not register',
      raise: () =>
        skillAccess(PACKAGE_ROOT, {
          permission: { hook: async () => {} },
          tool: { hook: async () => throwing(LONG_ERROR)() },
        }),
      noticeClass: 'degraded',
      kind: 'skill-access-registration-failed',
      keeps: ['skills directory', 'not allowed without asking'],
    },
    {
      name: 'a host with no permission hook for the host API refusal',
      raise: () => roleAccess({}),
      noticeClass: 'degraded',
      kind: 'host-api-refusal-unavailable',
      keeps: ['host API', 'session allow'],
    },
    {
      name: 'a host API refusal hook that did not register',
      raise: () =>
        roleAccess({
          permission: { hook: async () => throwing(LONG_ERROR)() },
        }),
      noticeClass: 'degraded',
      kind: 'host-api-refusal-unavailable',
      keeps: ['host API', 'session allow'],
    },
    {
      name: 'systematic_search already taken',
      raise: async () => {
        const record = recorder()
        await install(installSearch, toolHost(['systematic_search']), record)
        return record.raised
      },
      noticeClass: 'fixable',
      kind: 'tool-name-taken',
      subject: 'systematic_search',
      keeps: ['systematic_search', 'not registering the bundled one'],
    },
    {
      name: 'the Code Mode copy id already taken',
      raise: async () => {
        const record = recorder()
        await install(
          installSearch,
          toolHost(['systematic_code_search']),
          record,
        )
        return record.raised
      },
      noticeClass: 'none',
      kind: 'code-tool-name-taken',
      keeps: [],
    },
    {
      name: 'a child control tool name already taken',
      raise: async () => {
        const record = recorder()
        await install(
          installChildControl,
          toolHost(['systematic_task_message']),
          record,
          snapshot({ plan: { agents: { orchestrator: {} } } }),
        )
        return record.raised
      },
      noticeClass: 'fixable',
      kind: 'tool-name-taken',
      subject: 'systematic_task_message',
      keeps: ['systematic_task_message', 'not registering the bundled one'],
    },
    {
      name: 'a command refused to whoever ran it',
      raise: () =>
        commands(
          { commands: { routed: { template: '', agent: 'a' } } },
          {},
          'routed',
        ),
      noticeClass: 'none',
      kind: 'command-routing-refused',
      keeps: [],
    },
    {
      name: 'a command that failed for whoever ran it',
      raise: () =>
        commands(
          { commands: { plain: { template: '' } } },
          { prompt: async () => throwing(LONG_ERROR)() },
          'plain',
        ),
      noticeClass: 'none',
      kind: 'command-failed',
      keeps: [],
    },
    {
      name: 'a command named like a built-in',
      raise: () =>
        commands(
          { commands: { review: { template: '' } } },
          { builtIns: ['review'] },
        ),
      noticeClass: 'fixable',
      kind: 'command-name-built-in',
      subject: 'review',
      keeps: ['review', 'built-in command'],
    },
    {
      name: 'a discovered skill whose routing is ignored',
      raise: () =>
        commands({
          commands: { 'a-discovered-skill-name': { template: '' } },
          discoveredRouting: {
            'a-discovered-skill-name': {
              agent: 'a',
              model: 'b/c',
              subtask: true,
            },
          },
        }),
      noticeClass: 'fixable',
      kind: 'skill-routing-ignored',
      subject: 'a-discovered-skill-name',
      keeps: [
        'a-discovered-skill-name',
        'Write an OpenCode command in Markdown or JSON to route it.',
      ],
    },
    {
      name: 'a sketcher.tools the host cannot offer',
      raise: () => sketcherRequest({ tools: 'both' }, []),
      noticeClass: 'fixable',
      kind: 'sketcher-tools-unavailable',
      subject: 'sketcher.tools',
      keeps: ['sketcher.tools', 'both', 'not substituted'],
    },
    {
      name: 'extra_tools the request does not offer',
      raise: () =>
        sketcherRequest(
          { tools: 'execute', extra_tools: ['github_search_issues'] },
          ['execute'],
        ),
      noticeClass: 'fixable',
      kind: 'sketcher-extra-tools-not-offered',
      keeps: ['sketcher.extra_tools', 'github_search_issues'],
    },
    {
      name: 'MCP servers whose tools were removed',
      raise: () =>
        sketcherRequest(
          { tools: 'execute' },
          ['execute', 'github_search', 'linear_issues'],
          {
            registered: ['github', 'linear'].map((namespace) => ({
              id: namespace === 'github' ? 'github_search' : 'linear_issues',
              options: { codemode: false, namespace },
            })),
            servers: ['github', 'linear'],
          },
        ),
      noticeClass: 'fixable',
      kind: 'sketcher-mcp-removed',
      keeps: ['"github"', '"linear"', 'sketcher.extra_tools'],
    },
    {
      name: 'a meter line with no window',
      raise: () =>
        sketcherRequest({ tools: 'shell' }, ['shell'], {
          context: async () => [
            {
              type: 'assistant',
              id: 'm1',
              agent: 'sketcher',
              model: { providerID: 'a', id: 'b' },
              finish: 'stop',
            },
          ],
          models: async () => throwing(LONG_ERROR)(),
        }),
      noticeClass: 'none',
      kind: 'sketcher-meter-window',
      keeps: [],
    },
    {
      name: 'meter lines not added',
      raise: () =>
        sketcherRequest({ tools: 'shell' }, ['shell'], {
          context: async () => throwing(LONG_ERROR)(),
        }),
      noticeClass: 'none',
      kind: 'sketcher-meter-failed',
      keeps: [],
    },
    {
      name: 'a sketcher prompt another plugin changed',
      raise: () =>
        sketcherRequest({ tools: 'shell' }, ['shell'], {
          system: [{ text: 'PROMP' }],
          agentSystem: 'PROMPT',
        }),
      noticeClass: 'fixable',
      kind: 'sketcher-limits-not-applied',
      subject: 'sketcher',
      keeps: ['not applied', 'List Systematic before that plugin'],
    },
    {
      name: 'sketcher limits that could not be applied',
      raise: () =>
        sketcherRequest({ tools: 'shell' }, ['shell'], {
          system: [
            {
              get text(): string {
                throw new Error(LONG_ERROR)
              },
            },
          ],
        }),
      noticeClass: 'degraded',
      kind: 'callback-failed',
      subject: 'sketcher context hook',
      keeps: ['sketcher limits were not applied'],
    },
  ]

  test.each(cases)('$name', async (scenario) => {
    const raised = await scenario.raise()

    expect(raised).toHaveLength(1)
    const [diagnostic] = raised as [Raised]
    expect(diagnostic.noticeClass).toBe(scenario.noticeClass)
    expect(diagnostic.kind).toBe(scenario.kind)
    if (scenario.subject !== undefined) {
      expect(diagnostic.subject).toBe(scenario.subject)
    }
    const shown = toastText(diagnostic.line, diagnostic.toast, {
      homeDir,
      directory: projectDir,
    })
    for (const fragment of scenario.keeps) expect(shown).toContain(fragment)
  })
})
