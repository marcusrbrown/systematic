import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'

import {
  type AssetPlan,
  buildAssetPlan,
  type PlannedAgent,
} from '../../src/lib/asset-plan.js'
import {
  DEFAULT_CONFIG,
  loadConfigWithSources,
  type SystematicConfig,
} from '../../src/lib/config.js'
import { createSafeGuard, type V2Snapshot } from '../../src/lib/opencode-v2.js'
import {
  buildGuardTable,
  decideToolCall,
  installToolGuard,
  READ_ONLY_AGENT_NAMES,
  READ_ONLY_TOOL_ALLOWLIST,
} from '../../src/lib/opencode-v2-tool-guard.js'

interface RecordedHook {
  name: string
  callback: (event: Record<string, unknown>) => unknown
}

function createFakeContext(options: { hookRejects?: boolean } = {}): {
  ctx: Plugin.Context
  hooks: RecordedHook[]
} {
  const hooks: RecordedHook[] = []
  const ctx = {
    tool: {
      async hook(name: string, callback: RecordedHook['callback']) {
        if (options.hookRejects) throw new Error('hook registry unavailable')
        hooks.push({ name, callback })
        return { dispose: async () => {} }
      },
    },
  } as unknown as Plugin.Context
  return { ctx, hooks }
}

function planned(
  name: string,
  permission: PlannedAgent['permission'] = { kind: 'unmanaged' },
  configPermission?: PlannedAgent['config']['permission'],
): PlannedAgent {
  return {
    name,
    config: {
      description: name,
      prompt: name,
      ...(configPermission !== undefined && { permission: configPermission }),
    },
    permission,
  }
}

function snapshotOf(
  config: Partial<SystematicConfig>,
  agents: PlannedAgent[],
): V2Snapshot {
  return {
    config: { ...DEFAULT_CONFIG, ...config },
    plan: {
      agents: Object.fromEntries(agents.map((agent) => [agent.name, agent])),
    } as unknown as AssetPlan,
    bootstrapContent: null,
    directory: '/tmp/project',
    packageRoot: '/tmp/package',
  }
}

async function install(
  ctx: Plugin.Context,
  report = (_message: string) => {},
  snapshot: V2Snapshot = snapshotOf({}, []),
) {
  await installToolGuard({
    ctx,
    snapshot,
    guard: createSafeGuard(),
    report,
  })
}

const RESEARCHER = 'connections-researcher'

describe('the allowlist', () => {
  test('is exactly read, search, skill and the two Systematic tools', () => {
    expect([...READ_ONLY_TOOL_ALLOWLIST].sort()).toEqual([
      'glob',
      'grep',
      'read',
      'skill',
      'systematic_search',
      'systematic_skill',
    ])
  })

  test('names the connections researcher', () => {
    expect(READ_ONLY_AGENT_NAMES).toContain(RESEARCHER)
  })
})

describe('decideToolCall', () => {
  test.each([...READ_ONLY_TOOL_ALLOWLIST])(
    'lets the researcher call %s',
    (tool) => {
      expect(decideToolCall(RESEARCHER, tool)).toEqual({ allowed: true })
    },
  )

  test.each([
    'shell',
    'edit',
    'write',
    'websearch',
    'subagent',
    'question',
    'execute',
    'opencode_worktree_create',
    'opencode_session_move',
    'opencode_models',
    'some_mcp_server_tool',
  ])('refuses the researcher %s, naming the tool and the reason', (tool) => {
    const verdict = decideToolCall(RESEARCHER, tool)

    expect(verdict.allowed).toBe(false)
    if (!verdict.allowed) {
      expect(verdict.message).toContain(tool)
      expect(verdict.message).toContain('read-only')
    }
  })

  test('lets the researcher fetch with webfetch', () => {
    expect(decideToolCall(RESEARCHER, 'webfetch')).toEqual({ allowed: true })
  })

  test('matches tool names exactly, not by prefix or case', () => {
    for (const tool of [
      'read_file',
      'Read',
      'readx',
      'systematic_search2',
      '',
    ]) {
      expect(decideToolCall(RESEARCHER, tool).allowed).toBe(false)
    }
  })

  test('leaves every other agent alone', () => {
    for (const agent of [
      'build',
      'plan',
      'general',
      'unguarded-researcher',
      '',
    ]) {
      expect(decideToolCall(agent, 'shell')).toEqual({ allowed: true })
      expect(decideToolCall(agent, 'execute')).toEqual({ allowed: true })
    }
  })

  test('matches the agent name exactly', () => {
    for (const agent of ['Connections-Researcher', 'connections-researcher2']) {
      expect(decideToolCall(agent, 'shell')).toEqual({ allowed: true })
    }
  })

  test('refuses a researcher call whose tool name is not a string', () => {
    expect(decideToolCall(RESEARCHER, undefined).allowed).toBe(false)
    expect(decideToolCall(RESEARCHER, 42).allowed).toBe(false)
  })
})

describe('installToolGuard', () => {
  test('registers one execute.before hook', async () => {
    const { ctx, hooks } = createFakeContext()

    await install(ctx)

    expect(hooks.map((hook) => hook.name)).toEqual(['execute.before'])
  })

  test('the hook throws for a refused call, so the host fails that call alone', async () => {
    const { ctx, hooks } = createFakeContext()
    await install(ctx)
    const hook = hooks[0]?.callback

    expect(() =>
      hook?.({ agent: RESEARCHER, tool: 'opencode_worktree_create' }),
    ).toThrow(/opencode_worktree_create/)
    expect(() => hook?.({ agent: RESEARCHER, tool: 'execute' })).toThrow(
      /execute/,
    )
  })

  test('the hook returns quietly for an allowed call and for another agent', async () => {
    const { ctx, hooks } = createFakeContext()
    await install(ctx)
    const hook = hooks[0]?.callback

    expect(() => hook?.({ agent: RESEARCHER, tool: 'read' })).not.toThrow()
    expect(() => hook?.({ agent: 'build', tool: 'shell' })).not.toThrow()
  })

  test('the hook does not touch the event, so another plugin sees the call as it was', async () => {
    const { ctx, hooks } = createFakeContext()
    await install(ctx)
    const event = { agent: RESEARCHER, tool: 'read', input: { path: 'x' } }

    hooks[0]?.callback(event)

    expect(event).toEqual({
      agent: RESEARCHER,
      tool: 'read',
      input: { path: 'x' },
    })
  })

  test('a hook registration that fails rejects, so setup can keep the guarded agents out', async () => {
    const { ctx } = createFakeContext({ hookRejects: true })

    await expect(install(ctx)).rejects.toThrow('hook registry unavailable')
  })
})

describe('a Systematic webfetch deny at the hook', () => {
  const managed = (
    name: string,
    ...rules: [string, string, 'allow' | 'ask' | 'deny'][]
  ) =>
    planned(name, {
      kind: 'managed',
      rules: rules.map(([permission, pattern, setting]) => ({
        permission,
        pattern,
        setting,
      })),
    })

  async function hookFor(...agents: PlannedAgent[]) {
    const { ctx, hooks } = createFakeContext()
    await install(ctx, undefined, snapshotOf({}, agents))
    return (agent: string, tool: string, url: string) => () =>
      hooks[0]?.callback({ agent, tool, input: { url } })
  }

  test('refuses webfetch for a role whose own definition or overlay denies it', async () => {
    const tool = 'webfetch'
    const call = await hookFor(
      planned(RESEARCHER, { kind: 'unmanaged' }, {
        webfetch: 'deny',
      } as never),
      managed('councillor', ['webfetch', '*', 'deny']),
    )

    for (const agent of [RESEARCHER, 'councillor']) {
      expect(call(agent, tool, 'https://docs.example/')).toThrow(
        `web fetch is denied for the ${agent} agent`,
      )
    }
  })

  test('reads the URL from the call, and leaves an ask to the host', async () => {
    const call = await hookFor(
      managed(RESEARCHER, [
        'webfetch',
        'https://docs.example/private*',
        'deny',
      ]),
      managed(
        'councillor',
        ['webfetch', '*', 'deny'],
        ['webfetch', '*', 'ask'],
      ),
    )

    expect(
      call(RESEARCHER, 'webfetch', 'https://docs.example/private'),
    ).toThrow('web fetch is denied')
    expect(
      call(RESEARCHER, 'webfetch', 'https://docs.example/open'),
    ).not.toThrow()
    expect(
      call('councillor', 'webfetch', 'https://docs.example/'),
    ).not.toThrow()
  })

  test('leaves an agent that is not a read-only role alone', async () => {
    const call = await hookFor(managed('explorer', ['webfetch', '*', 'deny']))

    expect(call('explorer', 'webfetch', 'https://docs.example/')).not.toThrow()
  })
})

describe('the guard table', () => {
  const ON: Partial<SystematicConfig> = {
    council_seats: { 'seat-a': { model: 'a/b' } },
  }
  const AGENTS = [
    planned('oracle'),
    planned('explorer'),
    planned('councillor'),
    planned('seat-a'),
    planned('designer'),
    planned('fixer'),
    planned(RESEARCHER),
  ]

  test('guards the researcher and every emitted role and seat, and the roles that only may not dispatch', () => {
    const table = buildGuardTable(snapshotOf(ON, AGENTS))
    expect([...table.keys()].sort()).toEqual([
      RESEARCHER,
      'councillor',
      'designer',
      'explorer',
      'fixer',
      'oracle',
      'seat-a',
    ])
  })

  test('explorer and oracle are guarded for dispatch only, not as read-only roles', () => {
    const table = buildGuardTable(snapshotOf(ON, AGENTS))
    for (const name of ['explorer', 'oracle']) {
      expect(table.get(name), name).toEqual({ kind: 'no-dispatch' })
    }
    expect(table.get('councillor')?.kind).toBe('read-only')
  })

  test.each(['designer', 'fixer', 'explorer', 'oracle'])(
    'guards %s only when the plan emits it',
    (name) => {
      const table = buildGuardTable(snapshotOf(ON, [planned(name)]))
      expect([...table.keys()].sort()).toEqual([RESEARCHER, name].sort())
    },
  )

  test('guards no seat when none is configured, whatever the plan holds', () => {
    const table = buildGuardTable(snapshotOf({}, AGENTS))
    expect([...table.keys()].sort()).toEqual([
      RESEARCHER,
      'councillor',
      'designer',
      'explorer',
      'fixer',
      'oracle',
    ])
  })

  test('guards only the researcher when the plan emits no role', () => {
    const table = buildGuardTable(snapshotOf(ON, [planned(RESEARCHER)]))
    expect([...table.keys()]).toEqual([RESEARCHER])
  })

  test('guards a role only when the plan emits it', () => {
    const table = buildGuardTable(snapshotOf(ON, [planned('councillor')]))
    expect([...table.keys()].sort()).toEqual([RESEARCHER, 'councillor'])
  })

  test('a seat configured but missing from the plan is not guarded by name', () => {
    const table = buildGuardTable(snapshotOf(ON, []))
    expect(table.has('seat-a')).toBe(false)
  })

  test('the default table, with no snapshot, names the researcher alone', () => {
    expect(decideToolCall('councillor', 'shell')).toEqual({ allowed: true })
    expect(decideToolCall(RESEARCHER, 'shell').allowed).toBe(false)
  })

  describe('decideToolCall with a table', () => {
    const table = buildGuardTable(snapshotOf(ON, AGENTS))

    test.each(['councillor', 'seat-a'])(
      'lets %s read, search and fetch a web page',
      (agent) => {
        for (const tool of [...READ_ONLY_TOOL_ALLOWLIST, 'webfetch']) {
          expect(decideToolCall(agent, tool, { table })).toEqual({
            allowed: true,
          })
        }
      },
    )

    test.each(['councillor', 'seat-a'])(
      'refuses %s a write, a shell, a dispatch and Code Mode',
      (agent) => {
        for (const tool of [
          'shell',
          'edit',
          'write',
          'apply_patch',
          'subagent',
          'execute',
          'opencode_worktree_create',
          'websearch',
          'never_heard_of_it',
        ]) {
          const verdict = decideToolCall(agent, tool, { table })
          expect(verdict.allowed).toBe(false)
          if (!verdict.allowed) expect(verdict.message).toContain(agent)
        }
      },
    )

    test('the researcher fetches, and gets no passthrough and no Code Mode', () => {
      expect(decideToolCall(RESEARCHER, 'webfetch', { table }).allowed).toBe(
        true,
      )
      expect(decideToolCall(RESEARCHER, 'execute', { table }).allowed).toBe(
        false,
      )
      expect(
        decideToolCall(RESEARCHER, 'github_search', {
          table,
          namespace: 'github',
        }).allowed,
      ).toBe(false)
    })

    test.each(['designer', 'fixer', 'explorer', 'oracle'])(
      '%s keeps its write tools: shell, edit, write and reads stay allowed',
      (agent) => {
        for (const tool of [
          'shell',
          'edit',
          'write',
          'apply_patch',
          'read',
          'grep',
          'webfetch',
          'execute',
          'automation_list',
          'automation_pause',
          'automation_delete',
          'opencode_session_move',
          'opencode_session_rename',
        ]) {
          expect(decideToolCall(agent, tool, { table })).toEqual({
            allowed: true,
          })
        }
      },
    )

    test.each(['designer', 'fixer', 'explorer', 'oracle'])(
      '%s is refused the dispatch tool, the three child-control tools, automation_create, automation_update, automation_resume and the host session tools that create, prompt or interrupt, naming the tool and the agent',
      (agent) => {
        for (const tool of [
          'subagent',
          'systematic_task_message',
          'systematic_task_status',
          'systematic_task_cancel',
          'automation_create',
          'automation_update',
          'automation_resume',
          'opencode_session_create',
          'opencode_session_prompt',
          'opencode_session_interrupt',
        ]) {
          const verdict = decideToolCall(agent, tool, { table })
          expect(verdict.allowed, `${agent} ${tool}`).toBe(false)
          if (!verdict.allowed) {
            expect(verdict.message).toContain(tool)
            expect(verdict.message).toContain(agent)
            expect(verdict.message).not.toContain('read-only')
          }
        }
      },
    )

    test('the orchestrator and an unlisted agent still dispatch', () => {
      for (const agent of ['orchestrator', 'build']) {
        expect(decideToolCall(agent, 'subagent', { table })).toEqual({
          allowed: true,
        })
      }
    })

    test('a writer role is not guarded when the plan does not emit it', () => {
      const unemitted = buildGuardTable(snapshotOf(ON, [planned('councillor')]))
      expect(decideToolCall('fixer', 'subagent', { table: unemitted })).toEqual(
        { allowed: true },
      )
    })

    test('a refusal message lists the tools this agent may call', () => {
      const verdict = decideToolCall('councillor', 'shell', { table })
      expect(verdict.allowed).toBe(false)
      if (!verdict.allowed) {
        expect(verdict.message).toContain('systematic_skill, webfetch')
      }
      const researcher = decideToolCall(RESEARCHER, 'shell', { table })
      expect(researcher.allowed).toBe(false)
      if (!researcher.allowed) {
        expect(researcher.message).toContain('systematic_skill, webfetch')
        expect(researcher.message).not.toContain('MCP')
      }
    })
  })

  describe('MCP passthrough', () => {
    const grantRules = [
      { permission: 'github_search', pattern: '*', setting: 'allow' as const },
    ]

    test('lets an operator-granted namespaced tool through, from managed rules', () => {
      const table = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', { kind: 'managed', rules: grantRules }),
        ]),
      )
      expect(
        decideToolCall('councillor', 'github_search', {
          table,
          namespace: 'github',
        }),
      ).toEqual({ allowed: true })
    })

    test('lets it through from an unmanaged permission map', () => {
      const table = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', { kind: 'unmanaged' }, {
            github_search: 'allow',
          } as unknown as PlannedAgent['config']['permission']),
        ]),
      )
      expect(
        decideToolCall('councillor', 'github_search', {
          table,
          namespace: 'github',
        }),
      ).toEqual({ allowed: true })
    })

    test('refuses a granted tool once a later blanket deny revokes it, whatever the session allows', () => {
      // The guard reads only the agent's planned rules, so a permissive
      // session rule that lifts the host's own deny cannot reopen the tool.
      const table = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', {
            kind: 'managed',
            rules: [
              ...grantRules,
              { permission: '*', pattern: '*', setting: 'deny' },
            ],
          }),
        ]),
      )
      expect(
        decideToolCall('councillor', 'github_search', {
          table,
          namespace: 'github',
        }).allowed,
      ).toBe(false)
    })

    // The v2 adapter drops an earlier rule that a later one repeats with the
    // same written name and pattern, so the host never sees the dead rule. The
    // guard reads the rules the host keeps, not the raw history.
    describe('rules the adapter drops as repeated', () => {
      const rule = (
        permission: string,
        setting: 'allow' | 'deny',
        pattern = '*',
      ) => ({ permission, pattern, setting })
      const verdictFor = (rules: ReturnType<typeof rule>[]) =>
        decideToolCall('councillor', 'github_search', {
          table: buildGuardTable(
            snapshotOf(ON, [planned('councillor', { kind: 'managed', rules })]),
          ),
          namespace: 'github',
        }).allowed

      test('a grant a later same-name deny superseded is not the tool-specific grant a later blanket allow needs', () => {
        // Category allow, agent deny, then a blanket allow: the host keeps
        // [deny, blanket allow], so nothing grants the tool.
        expect(
          verdictFor([
            rule('github_search', 'allow'),
            rule('github_search', 'deny'),
            rule('*', 'allow'),
          ]),
        ).toBe(false)
      })

      test('an exact grant that survives, followed by a blanket allow, still passes', () => {
        expect(
          verdictFor([rule('github_search', 'allow'), rule('*', 'allow')]),
        ).toBe(true)
      })

      test('an exact deny followed by a fresh exact allow passes', () => {
        expect(
          verdictFor([
            rule('github_search', 'deny'),
            rule('github_search', 'allow'),
          ]),
        ).toBe(true)
      })

      test('a grant for another resource pattern is not superseded by a deny of this one', () => {
        // Different patterns are different rules, so the adapter keeps both and
        // the deny on `repo/*` still ends the list for the tool.
        expect(
          verdictFor([
            rule('github_search', 'allow'),
            rule('github_search', 'deny', 'repo/*'),
          ]),
        ).toBe(false)
      })
    })

    test('a specific grant alone passes, and a blanket allow alone does not', () => {
      const granted = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', { kind: 'managed', rules: grantRules }),
        ]),
      )
      expect(
        decideToolCall('councillor', 'github_search', {
          table: granted,
          namespace: 'github',
        }),
      ).toEqual({ allowed: true })
      const blanket = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', {
            kind: 'managed',
            rules: [{ permission: '*', pattern: '*', setting: 'allow' }],
          }),
        ]),
      )
      expect(
        decideToolCall('councillor', 'github_search', {
          table: blanket,
          namespace: 'github',
        }).allowed,
      ).toBe(false)
    })

    test('refuses a namespaced tool nobody granted', () => {
      const table = buildGuardTable(snapshotOf(ON, [planned('councillor')]))
      expect(
        decideToolCall('councillor', 'github_search', {
          table,
          namespace: 'github',
        }).allowed,
      ).toBe(false)
    })

    test('a grant for one agent does not carry to another', () => {
      const table = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', { kind: 'managed', rules: grantRules }),
          planned('seat-a'),
        ]),
      )
      expect(
        decideToolCall('seat-a', 'github_search', {
          table,
          namespace: 'github',
        }).allowed,
      ).toBe(false)
    })

    test('a seat inherits the councillor grants through its copied rules', () => {
      const table = buildGuardTable(
        snapshotOf(ON, [
          planned('seat-a', { kind: 'managed', rules: grantRules }),
        ]),
      )
      expect(
        decideToolCall('seat-a', 'github_search', {
          table,
          namespace: 'github',
        }),
      ).toEqual({ allowed: true })
    })

    test('an allow for a core tool never lets it through, on a direct call too', () => {
      const table = buildGuardTable(
        snapshotOf(ON, [
          planned('councillor', {
            kind: 'managed',
            rules: ['bash', 'shell', 'edit', 'write', 'execute', '*'].map(
              (permission) => ({
                permission,
                pattern: '*',
                setting: 'allow' as const,
              }),
            ),
          }),
        ]),
      )
      for (const tool of ['shell', 'edit', 'write', 'execute']) {
        expect(
          decideToolCall('councillor', tool, {
            table,
            hasInfo: true,
            codemode: false,
          }).allowed,
        ).toBe(false)
      }
    })
  })

  describe('the hook', () => {
    test('guards a seat by its name and reads the namespace, registration info and Code Mode marker from the event', async () => {
      const { ctx, hooks } = createFakeContext()
      await install(
        ctx,
        undefined,
        snapshotOf(ON, [
          planned('seat-a', {
            kind: 'managed',
            rules: [
              {
                permission: 'github_search',
                pattern: '*',
                setting: 'allow',
              },
            ],
          }),
        ]),
      )
      const hook = hooks[0]?.callback

      expect(() => hook?.({ agent: 'seat-a', tool: 'shell' })).toThrow(/shell/)
      expect(() => hook?.({ agent: 'seat-a', tool: 'read' })).not.toThrow()
      expect(() =>
        hook?.({
          agent: 'seat-a',
          tool: 'github_search',
          info: { options: { namespace: 'github' } },
        }),
      ).not.toThrow()
      // With no namespace, a granted tool and an AFT read tool need a direct
      // call: registration info, and a Code Mode marker that says false.
      for (const tool of ['github_search', 'aft_outline']) {
        const call = { agent: 'seat-a', tool }
        for (const direct of [
          { info: {}, codemode: false },
          { info: { options: {} }, codemode: false },
        ]) {
          expect(() => hook?.({ ...call, ...direct })).not.toThrow()
        }
        for (const other of [
          {},
          { codemode: false },
          { info: 'info', codemode: false },
          { info: null, codemode: false },
          { info: {} },
          { info: {}, codemode: true },
          { info: {}, codemode: 0 },
        ]) {
          expect(() => hook?.({ ...call, ...other })).toThrow(tool)
        }
      }
    })

    test('refuses a writer role, the explorer and the oracle a dispatch under a permissive session, and lets their write tools run', async () => {
      const { ctx, hooks } = createFakeContext()
      await install(
        ctx,
        undefined,
        snapshotOf(ON, [
          planned('designer'),
          planned('fixer'),
          planned('explorer'),
          planned('oracle'),
        ]),
      )
      const hook = hooks[0]?.callback

      for (const agent of ['designer', 'fixer', 'explorer', 'oracle']) {
        expect(() => hook?.({ agent, tool: 'subagent' })).toThrow(/subagent/)
        expect(() => hook?.({ agent, tool: 'systematic_task_cancel' })).toThrow(
          /systematic_task_cancel/,
        )
        expect(() => hook?.({ agent, tool: 'write' })).not.toThrow()
        expect(() => hook?.({ agent, tool: 'shell' })).not.toThrow()
      }
    })

    test('leaves an agent that shares a role name alone when the plan does not emit it', async () => {
      const { ctx, hooks } = createFakeContext()
      await install(ctx, undefined, snapshotOf(ON, []))

      expect(() =>
        hooks[0]?.callback({ agent: 'councillor', tool: 'shell' }),
      ).not.toThrow()
    })

    test('leaves an agent another plugin defined first alone, however the plan names it', async () => {
      const { ctx, hooks } = createFakeContext()
      const snapshot = {
        ...snapshotOf(ON, [planned('councillor'), planned('seat-a')]),
        heldAgentNames: new Set(['councillor']),
      }
      await install(ctx, undefined, snapshot)

      expect(() =>
        hooks[0]?.callback({ agent: 'councillor', tool: 'shell' }),
      ).not.toThrow()
      expect(() =>
        hooks[0]?.callback({ agent: 'seat-a', tool: 'shell' }),
      ).toThrow(/shell/)
    })
  })
})

describe('the guard over a plan built from the bundled agents', () => {
  const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')
  const SEAT = 'seat-a'
  const roots: string[] = []
  const originalHomedir = os.homedir
  const originalConfigDir = process.env.OPENCODE_CONFIG_DIR

  afterEach(() => {
    os.homedir = originalHomedir
    if (originalConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = originalConfigDir
    for (const root of roots.splice(0)) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  /** Whether the councillor and the seat may each make a direct call to `tool`. */
  function verdicts(overlay: Record<string, unknown>) {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'tool-guard-plan-')),
    )
    roots.push(root)
    const project = path.join(root, 'project')
    const home = path.join(root, 'home')
    const configDir = path.join(root, 'config')
    for (const dir of [project, home, configDir]) fs.mkdirSync(dir)
    fs.writeFileSync(
      path.join(configDir, 'systematic.json'),
      JSON.stringify({
        council_seats: { [SEAT]: { model: 'a/b' } },
        ...overlay,
      }),
    )
    os.homedir = () => home
    process.env.OPENCODE_CONFIG_DIR = configDir

    const { config, overlays } = loadConfigWithSources(project)
    const plan = buildAssetPlan({
      config,
      overlays,
      nativeAgentNames: [],
      directory: project,
      homeDir: home,
      opencodeConfigDir: path.join(home, '.config/opencode'),
      opencodeConfigDirOverride: configDir,
      bundledSkillsDir: path.join(PACKAGE_ROOT, 'skills'),
      bundledAgentsDir: path.join(PACKAGE_ROOT, 'agents'),
      bundledCommandsDir: path.join(PACKAGE_ROOT, 'commands'),
    })
    const table = buildGuardTable({
      ...snapshotOf({}, []),
      config,
      plan,
    })
    return (tool: string) =>
      ['councillor', SEAT].map(
        (agent) =>
          decideToolCall(agent, tool, {
            table,
            hasInfo: true,
            codemode: false,
          }).allowed,
      )
  }

  test('the bundled rules refuse skill and systematic_skill, and keep the other built-ins', () => {
    const allowed = verdicts({})

    expect(allowed('skill')).toEqual([false, false])
    expect(allowed('systematic_skill')).toEqual([false, false])
    for (const tool of [
      'read',
      'grep',
      'glob',
      'systematic_search',
      'aft_outline',
      'aft_zoom',
      'aft_search',
      'ast_grep_search',
    ]) {
      expect(allowed(tool), tool).toEqual([true, true])
    }
  })

  test('a councillor with a skills list keeps skill, and its seat follows', () => {
    const allowed = verdicts({
      agents: { councillor: { skills: ['ce:review'] } },
    })

    expect(allowed('skill')).toEqual([true, true])
    expect(allowed('systematic_skill')).toEqual([false, false])
  })

  test('an exact allow on the category or the councillor grants the tool to both', () => {
    expect(verdicts({})('ctx_search')).toEqual([false, false])
    for (const overlay of [
      { categories: { review: { permission: { ctx_search: 'allow' } } } },
      { agents: { councillor: { permission: { ctx_search: 'allow' } } } },
    ]) {
      expect(verdicts(overlay)('ctx_search')).toEqual([true, true])
    }
  })

  test('a category exact allow is not lifted by a councillor allow limited to some resources', () => {
    const allowed = verdicts({
      categories: { review: { permission: { ctx_search: 'allow' } } },
      agents: {
        councillor: { permission: { ctx_search: { 'repo/*': 'allow' } } },
      },
    })

    expect(allowed('ctx_search')).toEqual([true, true])
  })

  test.each(['deny', 'ask'])(
    'a councillor %s takes back a category exact allow from both',
    (setting) => {
      const allowed = verdicts({
        categories: { review: { permission: { ctx_search: 'allow' } } },
        agents: { councillor: { permission: { ctx_search: setting } } },
      })

      expect(allowed('ctx_search')).toEqual([false, false])
    },
  )

  test('a category-level shell allow grants nothing', () => {
    const allowed = verdicts({
      categories: { review: { permission: { shell: 'allow' } } },
    })

    expect(allowed('shell')).toEqual([false, false])
  })
})
