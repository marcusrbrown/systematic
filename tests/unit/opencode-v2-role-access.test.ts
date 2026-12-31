/**
 * The host API refusal: a permission `evaluate` hook that turns a script's
 * `opencode_api` request into a deny for every bundled agent barred from
 * dispatch, unless the agent's Systematic rules name `opencode_api` and allow
 * the request.
 *
 * The hook is driven through `setupOpenCodeV2` with the real bundled agents and
 * a user-level `systematic.json`, so the overlays are merged as they are in a
 * session.
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'
import {
  createSafeGuard,
  setupOpenCodeV2,
  type V2Installers,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'
import {
  allowsHostApiRequest,
  installRoleAccess,
} from '../../src/lib/opencode-v2-role-access.js'
import { createTempDirTracker } from '../helpers/temp-dirs.js'

const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')
const SESSION_ROUTE = 'POST /api/session'
const READ_ROUTE = 'GET /api/info'

interface Evaluation {
  action: string
  agent?: string
  resources: string[]
  effect: 'allow' | 'ask' | 'deny'
  message?: string
}

type Evaluate = (request: Evaluation) => unknown

const tempDirs = createTempDirTracker()

let homeDir: string
let projectDir: string
let configDir: string
let originalConfigDirEnv: string | undefined
let errorSpy: ReturnType<typeof spyOn<Console, 'error'>>
let warnSpy: ReturnType<typeof spyOn<Console, 'warn'>>

beforeEach(() => {
  const root = tempDirs.track(
    fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'role-access-')),
  )
  homeDir = path.join(root, 'home')
  projectDir = path.join(root, 'project')
  configDir = path.join(root, 'config')
  for (const dir of [homeDir, projectDir, configDir]) {
    fs.mkdirSync(dir, { recursive: true })
  }
  originalConfigDirEnv = process.env.OPENCODE_CONFIG_DIR
  delete process.env.OPENCODE_CONFIG_DIR
  errorSpy = spyOn(console, 'error').mockImplementation(() => {})
  warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
  warnSpy.mockRestore()
  if (originalConfigDirEnv === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = originalConfigDirEnv
  tempDirs.cleanup()
})

const skip = () => {}

/** Every installer but the one under test, replaced by nothing. */
const ONLY_ROLE_ACCESS: Partial<V2Installers> = {
  toolGuard: skip,
  skills: skip,
  skillAccess: skip,
  search: skip,
  childControl: skip,
  sketcher: skip,
  agents: skip,
  commands: skip,
  bootstrap: skip,
}

interface Host {
  snapshot: V2Snapshot | undefined
  hooks: { name: string; callback: Evaluate }[]
  /** The effect the hook leaves on a request the host would have allowed. */
  ask(
    agent: string | undefined,
    resource: string,
    effect?: Evaluation['effect'],
    action?: string,
  ): Evaluation
}

async function setup(
  systematicConfig: Record<string, unknown> = {},
  options: {
    location?: Record<string, unknown>
    held?: readonly string[]
    permission?: unknown
  } = {},
): Promise<Host> {
  fs.writeFileSync(
    path.join(configDir, 'systematic.json'),
    JSON.stringify(systematicConfig),
  )
  const hooks: Host['hooks'] = []
  let snapshot: V2Snapshot | undefined
  const ctx = {
    location: { directory: projectDir, ...options.location },
    permission:
      'permission' in options
        ? options.permission
        : {
            async hook(name: string, callback: Evaluate) {
              hooks.push({ name, callback })
            },
          },
  }
  await setupOpenCodeV2(ctx as unknown as Plugin.Context, {
    packageRoot: PACKAGE_ROOT,
    homeDir,
    opencodeConfigDir: configDir,
    installers: {
      ...ONLY_ROLE_ACCESS,
      agents: (input) => {
        snapshot = input.snapshot
        for (const name of options.held ?? []) {
          input.snapshot.heldAgentNames?.add(name)
        }
      },
    },
  })
  return {
    snapshot,
    hooks,
    ask(agent, resource, effect = 'allow', action = 'opencode_api') {
      const request: Evaluation = {
        action,
        ...(agent !== undefined && { agent }),
        resources: [resource],
        effect,
      }
      for (const hook of hooks) hook.callback(request)
      return request
    },
  }
}

describe('the host API refusal', () => {
  test('registers one evaluate hook', async () => {
    const host = await setup()
    expect(host.hooks.map((hook) => hook.name)).toEqual(['evaluate'])
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test.each([
    'oracle',
    'explorer',
    'designer',
    'fixer',
    'correctness-reviewer',
    'councillor',
    'connections-researcher',
  ])('refuses %s the session route and a read route', async (agent) => {
    const host = await setup()
    for (const resource of [SESSION_ROUTE, READ_ROUTE]) {
      const request = host.ask(agent, resource)
      expect(request.effect).toBe('deny')
      expect(request.message).toContain(resource)
      expect(request.message).toContain(agent)
    }
  })

  test('refuses a council seat', async () => {
    const host = await setup({
      council_seats: { 'seat-probe': { model: 'provider/model' } },
    })
    expect(host.ask('seat-probe', SESSION_ROUTE).effect).toBe('deny')
  })

  test('refuses a request the host would ask a person about', async () => {
    const host = await setup()
    expect(host.ask('oracle', SESSION_ROUTE, 'ask').effect).toBe('deny')
  })

  test.each([
    'orchestrator',
    'best-practices-researcher',
    'build',
    'a-user-agent',
  ])('leaves %s, which is not barred from dispatch, alone', async (agent) => {
    const host = await setup()
    const request = host.ask(agent, SESSION_ROUTE)
    expect(request.effect).toBe('allow')
    expect(request.message).toBeUndefined()
  })

  test('leaves a request with no agent alone', async () => {
    const host = await setup()
    expect(host.ask(undefined, SESSION_ROUTE).effect).toBe('allow')
  })

  test.each(['shell', 'webfetch', 'external_directory', 'execute'])(
    'leaves a %s request of a barred agent alone',
    async (action) => {
      const host = await setup()
      expect(
        host.ask('oracle', 'opencode api post /api/session', 'allow', action)
          .effect,
      ).toBe('allow')
    },
  )

  test('leaves an agent another plugin defined under a bundled name alone', async () => {
    const host = await setup({}, { held: ['oracle'] })
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('allow')
    expect(host.ask('explorer', SESSION_ROUTE).effect).toBe('deny')
  })

  test('is registered for a workspace location too', async () => {
    const host = await setup({}, { location: { workspaceID: 'wrk_probe' } })
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
  })

  test('an overlay allowing GET on one path passes that request and refuses a POST to the session route', async () => {
    const host = await setup({
      agents: {
        oracle: {
          permission: { opencode_api: { 'GET /api/info': 'allow' } },
        },
      },
    })
    const read = host.ask('oracle', READ_ROUTE)
    expect(read.effect).toBe('allow')
    expect(read.message).toBeUndefined()
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
    expect(host.ask('oracle', 'GET /api/session').effect).toBe('deny')
    expect(host.ask('explorer', READ_ROUTE).effect).toBe('deny')
  })

  test('an overlay allow leaves the host rules to decide, an ask included', async () => {
    const host = await setup({
      agents: { oracle: { permission: { opencode_api: 'allow' } } },
    })
    expect(host.ask('oracle', SESSION_ROUTE, 'ask').effect).toBe('ask')
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('allow')
  })

  test('a wildcard that names opencode_api is a rule that names it', async () => {
    const host = await setup({
      agents: { oracle: { permission: { 'opencode_*': 'allow' } } },
    })
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('allow')
  })

  test('a category overlay allow applies to its agents, and an agent overlay after it wins', async () => {
    const host = await setup({
      categories: { review: { permission: { opencode_api: 'allow' } } },
      agents: { oracle: { permission: { opencode_api: 'deny' } } },
    })
    expect(host.ask('correctness-reviewer', SESSION_ROUTE).effect).toBe('allow')
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
    // Another category is not touched.
    expect(host.ask('explorer', SESSION_ROUTE).effect).toBe('deny')
  })

  test.each([
    ['an agent', { agents: { oracle: { permission: { '*': 'allow' } } } }],
    [
      'a category',
      { categories: { review: { permission: { '*': 'allow' } } } },
    ],
  ])(
    'a blanket allow on %s does not lift the refusal',
    async (_name, config) => {
      const host = await setup(config)
      expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
    },
  )

  test.each(['**', '***'])(
    'a %s allow is a blanket too, so it does not lift the refusal',
    async (blanket) => {
      const host = await setup({
        agents: { oracle: { permission: { [blanket]: 'allow' } } },
        categories: { review: { permission: { [blanket]: 'allow' } } },
      })
      expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
      expect(host.ask('correctness-reviewer', SESSION_ROUTE).effect).toBe(
        'deny',
      )
    },
  )

  test.each(['**', '***'])(
    'a later %s deny takes back an overlay allow',
    async (blanket) => {
      const host = await setup({
        agents: {
          oracle: { permission: { opencode_api: 'allow', [blanket]: 'deny' } },
        },
      })
      expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
    },
  )

  test.each(['deny', 'ask'])(
    'a later blanket %s takes back an overlay allow',
    async (setting) => {
      const host = await setup({
        agents: {
          oracle: { permission: { opencode_api: 'allow', '*': setting } },
        },
      })
      expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
    },
  )

  test('an overlay that re-allows dispatch does not open the route', async () => {
    const host = await setup({
      agents: { oracle: { permission: { task: 'allow' } } },
    })
    expect(host.ask('oracle', SESSION_ROUTE).effect).toBe('deny')
  })
})

describe('allowsHostApiRequest', () => {
  const allow = (pattern: string) => [
    { permission: 'opencode_api', pattern, setting: 'allow' as const },
  ]

  test.each([
    ['*', 'POST /api/session', true],
    ['POST /api/session*', 'POST /api/session/ses_1/prompt', true],
    ['POST /api/session', 'POST /api/session/ses_1/prompt', false],
    ['GET *', 'GET /api/info', true],
    ['GET *', 'POST /api/info', false],
    ['/api/info', 'GET /api/info', false],
    ['GET /api/inf?', 'GET /api/info', true],
    ['GET /api/in.o', 'GET /api/info', false],
    // The host makes a trailing space-star optional.
    ['POST /api/session *', 'POST /api/session', true],
  ])('a rule for %p over %p is %p', (pattern, resource, expected) => {
    expect(allowsHostApiRequest(allow(pattern), resource)).toBe(expected)
  })

  test.each([
    ['opencode_api *', true],
    ['* *', false],
  ])('an allow for the action %p is a grant: %p', (permission, expected) => {
    const rules = [{ permission, pattern: '*', setting: 'allow' as const }]
    expect(allowsHostApiRequest(rules, SESSION_ROUTE)).toBe(expected)
  })

  test('no rule is no allow', () => {
    expect(allowsHostApiRequest([], SESSION_ROUTE)).toBe(false)
  })
})

describe('installRoleAccess', () => {
  const barred = {
    name: 'oracle',
    config: {},
    permission: { kind: 'managed', rules: [] },
    deniesDispatch: true,
  }

  function input(ctx: object, agents: object = { oracle: barred }) {
    const reports: { line: string; noticeClass: string; kind: string }[] = []
    return {
      reports,
      input: {
        ctx: ctx as unknown as Plugin.Context,
        snapshot: { plan: { agents } } as unknown as V2Snapshot,
        guard: createSafeGuard(),
        report: (
          line: string,
          notice: { noticeClass: string; identity: { kind: string } },
        ) =>
          reports.push({
            line,
            noticeClass: notice.noticeClass,
            kind: notice.identity.kind,
          }),
      },
    }
  }

  async function registered(agents?: object): Promise<Evaluate> {
    let evaluate: Evaluate | undefined
    const made = input(
      {
        permission: {
          async hook(_name: string, callback: Evaluate) {
            evaluate = callback
          },
        },
      },
      agents,
    )
    await installRoleAccess(made.input)
    if (evaluate === undefined) throw new Error('no hook was registered')
    return evaluate
  }

  test('a fault while deciding a barred agent request refuses it and does not throw', async () => {
    const evaluate = await registered()
    const request = {
      action: 'opencode_api',
      agent: 'oracle',
      effect: 'allow',
      get resources(): string[] {
        throw new Error('unreadable')
      },
    } as Evaluation
    expect(() => evaluate(request)).not.toThrow()
    expect(request.effect).toBe('deny')
  })

  test('refuses a request with no resource', async () => {
    const evaluate = await registered()
    const request: Evaluation = {
      action: 'opencode_api',
      agent: 'oracle',
      resources: [],
      effect: 'allow',
    }
    evaluate(request)
    expect(request.effect).toBe('deny')
  })

  test('refuses a request unless every resource is allowed', async () => {
    const evaluate = await registered({
      oracle: {
        ...barred,
        permission: {
          kind: 'managed',
          rules: [
            {
              permission: 'opencode_api',
              pattern: READ_ROUTE,
              setting: 'allow',
            },
          ],
        },
      },
    })
    const request: Evaluation = {
      action: 'opencode_api',
      agent: 'oracle',
      resources: [READ_ROUTE, SESSION_ROUTE],
      effect: 'allow',
    }
    evaluate(request)
    expect(request.effect).toBe('deny')
  })

  // A host with no hook API predates the permission the refusal is about, so
  // there is nothing to tell the user.
  test.each([
    ['no permission domain', {}],
    ['a permission domain with no hook', { permission: {} }],
  ])('a host with %s is left alone, with no diagnostic', async (_name, ctx) => {
    const made = input(ctx)
    await installRoleAccess(made.input)
    expect(made.reports).toEqual([])
  })

  test('a hook that does not register gets one diagnostic', async () => {
    const made = input({
      permission: {
        hook: async () => {
          throw new Error('hook registry unavailable')
        },
      },
    })
    await expect(
      Promise.resolve(installRoleAccess(made.input)),
    ).resolves.toBeUndefined()
    expect(made.reports).toHaveLength(1)
    expect(made.reports[0]?.noticeClass).toBe('degraded')
    expect(made.reports[0]?.kind).toBe('host-api-refusal-unavailable')
    expect(made.reports[0]?.line).toContain('host API')
  })

  test('registers nothing when no planned agent is barred from dispatch', async () => {
    const made = input({}, { build: { name: 'build', config: {} } })
    await installRoleAccess(made.input)
    expect(made.reports).toEqual([])
  })

  test('the emitted deny is still planned when the hook does not register', async () => {
    const host = await setup(
      {},
      {
        permission: {
          hook: async () => {
            throw new Error('hook registry unavailable')
          },
        },
      },
    )
    const oracle = host.snapshot?.plan.agents.oracle
    expect(oracle?.config.permission).toMatchObject({ opencode_api: 'deny' })
    expect(
      errorSpy.mock.calls.filter((call) =>
        String(call[0]).includes('host API'),
      ),
    ).toHaveLength(1)
  })
})
