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
import type { Config } from '@opencode-ai/plugin'

import SystematicPlugin from '../../src/index.js'
import { extractAgentFrontmatter } from '../../src/lib/agents.js'
import type { PlannedAgent } from '../../src/lib/asset-plan.js'
import { createConfigHandler } from '../../src/lib/config-handler.js'
import { diagnosticNotice } from '../../src/lib/diagnostics.js'
import {
  applyPlannedAgent,
  createSafeGuard,
  type OpenCodeV2Deps,
  setupOpenCodeV2,
  type V2Installer,
  type V2Snapshot,
} from '../../src/lib/opencode-v2.js'
import { installBootstrap } from '../../src/lib/opencode-v2-bootstrap.js'
import type { V2DiagnosticsSnapshot } from '../../src/lib/opencode-v2-diagnostics.js'
import { READ_ONLY_AGENT_NAMES } from '../../src/lib/opencode-v2-tool-guard.js'
import {
  FIXTURE_WORKFLOW_AGENT,
  ORCHESTRATION_AGENT_NAMES,
  ORCHESTRATION_FIXTURE_FILES,
} from '../helpers/orchestration-fixture.js'

const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')

interface FakeEditor {
  entries: Map<string, string>
  update(id: string, value: string): void
}

function createFakeEditor(): FakeEditor {
  const entries = new Map<string, string>()
  return {
    entries,
    update(id, value) {
      entries.set(id, value)
    },
  }
}

/**
 * A stand-in for the host context: just the members the scaffold reads
 * (`location`, `session`) and one transform registry so installers can
 * subscribe. Registered callbacks are kept so a test can replay them.
 */
interface FakeContext {
  ctx: Plugin.Context
  transforms: ((editor: FakeEditor) => unknown)[]
  /** The `execute.before` callbacks the tool guard registered. */
  toolHooks: ((event: unknown) => unknown)[]
}

function createFakeContext(directory: string | undefined): FakeContext {
  const transforms: ((editor: FakeEditor) => unknown)[] = []
  const toolHooks: ((event: unknown) => unknown)[] = []
  const fake = {
    location: directory === undefined ? {} : { directory },
    session: { async hook() {} },
    permission: { async hook() {} },
    skill: { async transform() {} },
    command: {
      async list() {
        return { data: [] }
      },
      async transform() {},
    },
    tool: {
      async transform() {},
      async hook(_name: string, callback: (event: unknown) => unknown) {
        toolHooks.push(callback)
      },
    },
    agent: {
      transform(callback: (editor: FakeEditor) => unknown) {
        transforms.push(callback)
      },
    },
  }
  return { ctx: fake as unknown as Plugin.Context, transforms, toolHooks }
}

let tempRoot: string
let projectDir: string
let homeDir: string
let errorSpy: Mock<typeof console.error>
let warnSpy: Mock<typeof console.warn>
const ORIGINAL_CONFIG_DIR = process.env.OPENCODE_CONFIG_DIR

beforeEach(() => {
  tempRoot = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'oc-v2-scaffold-'),
  )
  projectDir = path.join(tempRoot, 'project')
  homeDir = path.join(tempRoot, 'home')
  fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
  fs.mkdirSync(path.join(homeDir, '.config/opencode'), { recursive: true })
  delete process.env.OPENCODE_CONFIG_DIR
  errorSpy = spyOn(console, 'error').mockImplementation(() => {})
  warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  errorSpy.mockRestore()
  warnSpy.mockRestore()
  if (ORIGINAL_CONFIG_DIR === undefined) {
    delete process.env.OPENCODE_CONFIG_DIR
  } else {
    process.env.OPENCODE_CONFIG_DIR = ORIGINAL_CONFIG_DIR
  }
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function writeProjectConfig(content: unknown): string {
  const configPath = path.join(projectDir, '.opencode/systematic.json')
  fs.writeFileSync(
    configPath,
    typeof content === 'string' ? content : JSON.stringify(content),
  )
  return configPath
}

function writeHomeProjectConfig(content: unknown): void {
  fs.mkdirSync(path.join(homeDir, '.opencode'), { recursive: true })
  fs.writeFileSync(
    path.join(homeDir, '.opencode/systematic.json'),
    JSON.stringify(content),
  )
}

function deps(overrides: Partial<OpenCodeV2Deps> = {}): OpenCodeV2Deps {
  return { packageRoot: PACKAGE_ROOT, homeDir, ...overrides }
}

function errorMessages(): string[] {
  return errorSpy.mock.calls.map((call) => String(call[0]))
}

describe('createSafeGuard', () => {
  test('passes arguments and return values through a sync callback', () => {
    const guard = createSafeGuard()
    const wrapped = guard.sync('add', 'none', (a: number, b: number) => a + b)
    expect(wrapped(2, 3)).toBe(5)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('a throwing sync callback returns undefined and reports with the systematic prefix', () => {
    const guard = createSafeGuard()
    const wrapped = guard.sync('agent transform', 'degraded', () => {
      throw new Error('boom')
    })
    expect(wrapped()).toBeUndefined()
    expect(errorMessages()).toEqual([
      'systematic: agent transform failed: boom',
    ])
  })

  test('a rejecting async callback resolves to undefined and reports', async () => {
    const guard = createSafeGuard()
    const wrapped = guard.async('prompt hook', 'none', async () => {
      throw new Error('late boom')
    })
    await expect(wrapped()).resolves.toBeUndefined()
    expect(errorMessages()).toEqual([
      'systematic: prompt hook failed: late boom',
    ])
  })

  test('a synchronously throwing async-guarded callback is also caught', async () => {
    const guard = createSafeGuard()
    const wrapped = guard.async('hook', 'none', (() => {
      throw new Error('sync boom')
    }) as () => Promise<void>)
    await expect(wrapped()).resolves.toBeUndefined()
    expect(errorMessages()).toEqual(['systematic: hook failed: sync boom'])
  })

  test('reports a non-Error throw without leaking object contents', () => {
    const guard = createSafeGuard()
    const wrapped = guard.sync('weird', 'none', () => {
      throw { token: 'secret-value' }
    })
    expect(wrapped()).toBeUndefined()
    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toStartWith('systematic: weird failed:')
    expect(errorMessages()[0]).not.toContain('secret-value')
  })
})

describe('setupOpenCodeV2', () => {
  test('loads config once and hands every installer the same snapshot', async () => {
    writeProjectConfig({ bootstrap: { enabled: false } })
    const seen: Record<string, V2Snapshot> = {}
    const record =
      (slot: string): V2Installer =>
      ({ snapshot }) => {
        seen[slot] = snapshot
      }
    const { ctx } = createFakeContext(projectDir)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: record('agents'),
          skills: record('skills'),
          skillAccess: record('skillAccess'),
          commands: record('commands'),
          bootstrap: record('bootstrap'),
        },
      }),
    )

    const snapshot = seen.agents
    expect(snapshot).toBeDefined()
    expect(seen.skills).toBe(snapshot as V2Snapshot)
    expect(seen.skillAccess).toBe(snapshot as V2Snapshot)
    expect(seen.commands).toBe(snapshot as V2Snapshot)
    expect(seen.bootstrap).toBe(snapshot as V2Snapshot)
    // The project config is the source of the snapshot.
    expect(snapshot?.config.bootstrap.enabled).toBe(false)
    expect(snapshot?.bootstrapContent).toBeNull()
    expect(snapshot?.directory).toBe(projectDir)
    // The asset plan is built from the bundled assets.
    expect(Object.keys(snapshot?.plan.agents ?? {}).length).toBeGreaterThan(0)
    expect(snapshot?.plan.enabledSkills.length).toBeGreaterThan(0)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('the default installers register their two permission evaluate hooks, and a host without a permission domain leaves the rest of setup running', async () => {
    const registered: string[] = []
    const withHook = createFakeContext(projectDir)
    ;(withHook.ctx as unknown as { permission: unknown }).permission = {
      async hook(name: string) {
        registered.push(name)
      },
    }
    await setupOpenCodeV2(withHook.ctx, deps())
    // Skill access and the host API refusal.
    expect(registered).toEqual(['evaluate', 'evaluate'])
    expect(errorSpy).not.toHaveBeenCalled()

    const without = createFakeContext(projectDir)
    delete (without.ctx as unknown as { permission?: unknown }).permission
    await setupOpenCodeV2(without.ctx, deps())
    expect(without.transforms.length).toBeGreaterThan(0)
    // The host API refusal says nothing on a host with no permission hook.
    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toContain('no permission or tool hook')
  })

  test('builds the bootstrap content once when bootstrap is enabled', async () => {
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext(projectDir)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          bootstrap: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )

    expect(typeof captured?.bootstrapContent).toBe('string')
    expect(captured?.bootstrapContent).toContain('SYSTEMATIC_WORKFLOWS')
  })

  test('a config edit after setup is not picked up, but a new setup sees it', async () => {
    const configPath = writeProjectConfig({ bootstrap: { enabled: false } })
    const first = createFakeContext(projectDir)
    let firstSnapshot: V2Snapshot | undefined
    const capture: V2Installer = ({ snapshot }) => {
      firstSnapshot = snapshot
    }
    await setupOpenCodeV2(first.ctx, deps({ installers: { agents: capture } }))

    fs.writeFileSync(
      configPath,
      JSON.stringify({ bootstrap: { enabled: true } }),
    )

    // The captured snapshot is the only state a later callback can read.
    expect(firstSnapshot?.config.bootstrap.enabled).toBe(false)
    expect(firstSnapshot?.bootstrapContent).toBeNull()

    let secondSnapshot: V2Snapshot | undefined
    const second = createFakeContext(projectDir)
    await setupOpenCodeV2(
      second.ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            secondSnapshot = snapshot
          },
        },
      }),
    )
    expect(secondSnapshot?.config.bootstrap.enabled).toBe(true)
    expect(firstSnapshot?.config.bootstrap.enabled).toBe(false)
  })

  async function captureWithXdg(
    xdg: string,
    overrides: Partial<OpenCodeV2Deps> = {},
  ): Promise<V2Snapshot | undefined> {
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext(undefined)
    const previous = process.env.XDG_CONFIG_HOME
    process.env.XDG_CONFIG_HOME = xdg
    try {
      await setupOpenCodeV2(
        ctx,
        deps({
          installers: {
            agents: ({ snapshot }) => {
              captured = snapshot
            },
          },
          ...overrides,
        }),
      )
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME
      else process.env.XDG_CONFIG_HOME = previous
    }
    return captured
  }

  test('XDG_CONFIG_HOME: the user config is read from $XDG_CONFIG_HOME/opencode, not <home>/.config/opencode', async () => {
    const xdg = path.join(tempRoot, 'xdg')
    fs.mkdirSync(path.join(xdg, 'opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(xdg, 'opencode/systematic.json'),
      JSON.stringify({ skills_as_commands: false }),
    )
    fs.writeFileSync(
      path.join(homeDir, '.config/opencode/systematic.json'),
      JSON.stringify({ bootstrap: { enabled: false } }),
    )

    const captured = await captureWithXdg(xdg)

    expect(captured?.config.skills_as_commands).toBe(false)
    expect(captured?.config.bootstrap.enabled).toBe(true)
  })

  test('XDG_CONFIG_HOME: an explicit opencodeConfigDir still wins', async () => {
    const xdg = path.join(tempRoot, 'xdg')
    const explicit = path.join(tempRoot, 'explicit-config')
    fs.mkdirSync(path.join(xdg, 'opencode'), { recursive: true })
    fs.mkdirSync(explicit, { recursive: true })
    fs.writeFileSync(
      path.join(xdg, 'opencode/systematic.json'),
      JSON.stringify({ skills_as_commands: false }),
    )
    fs.writeFileSync(
      path.join(explicit, 'systematic.json'),
      JSON.stringify({ bootstrap: { enabled: false } }),
    )

    const captured = await captureWithXdg(xdg, { opencodeConfigDir: explicit })

    expect(captured?.config.bootstrap.enabled).toBe(false)
    expect(captured?.config.skills_as_commands).toBe(true)
  })

  test('OPENCODE_CONFIG_DIR with surrounding whitespace: discovers skills in the trimmed directory and still in the user directory', async () => {
    const custom = path.join(tempRoot, 'custom-config')
    const writeSkill = (root: string, name: string): void => {
      fs.mkdirSync(path.join(root, 'skills', name), { recursive: true })
      fs.writeFileSync(
        path.join(root, 'skills', name, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name} skill\n---\n# ${name}\n`,
      )
    }
    writeSkill(custom, 'fromcustom')
    writeSkill(path.join(homeDir, '.config/opencode'), 'fromuser')
    const previous = process.env.OPENCODE_CONFIG_DIR
    process.env.OPENCODE_CONFIG_DIR = `  ${custom}  `
    try {
      const captured = await captureWithXdg(path.join(homeDir, '.config'))
      expect(captured?.plan.commands).toHaveProperty('fromcustom')
      expect(captured?.plan.commands).toHaveProperty('fromuser')
    } finally {
      if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
      else process.env.OPENCODE_CONFIG_DIR = previous
    }
  })

  test('no project directory loads user-level config only and reports one diagnostic', async () => {
    // Project configs that must not be read: the project's own, and the one
    // under the home directory that discovery is rooted at without a project.
    writeProjectConfig({ bootstrap: { enabled: false } })
    writeHomeProjectConfig({ bootstrap: { enabled: false } })
    fs.writeFileSync(
      path.join(homeDir, '.config/opencode/systematic.json'),
      JSON.stringify({ skills_as_commands: false }),
    )
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext(undefined)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )

    expect(captured?.config.skills_as_commands).toBe(false)
    expect(captured?.config.bootstrap.enabled).toBe(true)
    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toStartWith('systematic: ')
    expect(errorMessages()[0]).toContain('project directory')
  })

  test('an empty project directory is treated as missing', async () => {
    writeProjectConfig({ bootstrap: { enabled: false } })
    writeHomeProjectConfig({ bootstrap: { enabled: false } })
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext('')

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )

    expect(captured?.config.bootstrap.enabled).toBe(true)
    expect(errorMessages()).toHaveLength(1)
  })

  test('a project directory below the repository root applies the repo-root project file', async () => {
    fs.mkdirSync(path.join(projectDir, '.git'))
    fs.writeFileSync(
      path.join(projectDir, '.systematic.jsonc'),
      JSON.stringify({ bootstrap: { enabled: false } }),
    )
    const subfolder = path.join(projectDir, 'packages/app')
    fs.mkdirSync(subfolder, { recursive: true })
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext(subfolder)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )

    expect(captured?.config.bootstrap.enabled).toBe(false)
  })

  test('the home directory fallback applies no project file even from a repository root there', async () => {
    fs.mkdirSync(path.join(homeDir, '.git'))
    fs.writeFileSync(
      path.join(homeDir, '.systematic.jsonc'),
      JSON.stringify({ bootstrap: { enabled: false } }),
    )
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext(undefined)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )

    expect(captured?.config.bootstrap.enabled).toBe(true)
  })

  test('an invalid user.local file rejects setup naming the local file and installs nothing', async () => {
    const localPath = path.join(
      homeDir,
      '.config/opencode/systematic.local.json',
    )
    fs.writeFileSync(localPath, '{ "bootstrap": ')
    const installed: string[] = []
    const { ctx } = createFakeContext(projectDir)

    const outcome = setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: () => {
            installed.push('agents')
          },
        },
      }),
    )

    await expect(outcome).rejects.toThrow(
      `Invalid Systematic config in ${localPath}`,
    )
    expect(installed).toEqual([])
  })

  test('a project config with a syntax error is skipped: setup resolves, every installer runs, and one warning names the file', async () => {
    const configPath = writeProjectConfig('{ "bootstrap": ')
    const installed: string[] = []
    const { ctx } = createFakeContext(projectDir)

    await expect(
      setupOpenCodeV2(
        ctx,
        deps({
          installers: {
            agents: () => {
              installed.push('agents')
            },
            bootstrap: () => {
              installed.push('bootstrap')
            },
          },
        }),
      ),
    ).resolves.toBeUndefined()

    expect([...installed].sort()).toEqual(['agents', 'bootstrap'])
    const warnings = warnSpy.mock.calls.map((call) => String(call[0]))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(configPath)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('a project config that parses but fails the schema is skipped and setup resolves', async () => {
    const configPath = writeProjectConfig({ disabled_skills: 'not-a-list' })
    const { ctx } = createFakeContext(projectDir)

    await expect(setupOpenCodeV2(ctx, deps())).resolves.toBeUndefined()
    const warnings = warnSpy.mock.calls.map((call) => String(call[0]))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain(configPath)
  })

  test('a bootstrap file that cannot be read leaves every other installer running, with one diagnostic', async () => {
    // A directory exists, so the reader tries it and fails.
    writeProjectConfig({ bootstrap: { file: tempRoot } })
    const seen: Record<string, V2Snapshot> = {}
    const record =
      (slot: string): V2Installer =>
      ({ snapshot }) => {
        seen[slot] = snapshot
      }
    const { ctx } = createFakeContext(projectDir)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: record('agents'),
          skills: record('skills'),
          commands: record('commands'),
          bootstrap: record('bootstrap'),
        },
      }),
    )

    expect(Object.keys(seen).sort()).toEqual([
      'agents',
      'bootstrap',
      'commands',
      'skills',
    ])
    expect(seen.agents?.bootstrapContent).toBeNull()
    expect(Object.keys(seen.agents?.plan.agents ?? {}).length).toBeGreaterThan(
      0,
    )
    const notes = errorMessages()
    expect(notes).toHaveLength(1)
    expect(notes[0]).toStartWith('systematic: bootstrap could not be read: ')
    expect(notes[0]).toContain('EISDIR')
  })

  test('an asset plan that cannot be built resolves setup with one diagnostic and installs nothing', async () => {
    // `agents` is a file where the discovery step expects a directory.
    const brokenRoot = path.join(tempRoot, 'broken-package')
    fs.mkdirSync(path.join(brokenRoot, 'skills'), { recursive: true })
    fs.writeFileSync(path.join(brokenRoot, 'agents'), 'not a directory')
    const installed: string[] = []
    const { ctx } = createFakeContext(projectDir)

    await expect(
      setupOpenCodeV2(
        ctx,
        deps({
          packageRoot: brokenRoot,
          installers: {
            agents: () => {
              installed.push('agents')
            },
            skills: () => {
              installed.push('skills')
            },
            commands: () => {
              installed.push('commands')
            },
            bootstrap: () => {
              installed.push('bootstrap')
            },
          },
        }),
      ),
    ).resolves.toBeUndefined()

    expect(installed).toEqual([])
    const notes = errorMessages()
    expect(notes).toHaveLength(1)
    expect(notes[0]).toStartWith('systematic: ')
    expect(notes[0]).toContain('asset plan could not be built')
    expect(notes[0]).toContain('ENOTDIR')
  })

  test('invalid user config still rejects setup when the bundle is also broken', async () => {
    const configPath = path.join(homeDir, '.config/opencode/systematic.json')
    fs.writeFileSync(configPath, '{ "bootstrap": ')
    const brokenRoot = path.join(tempRoot, 'broken-package')
    fs.mkdirSync(path.join(brokenRoot, 'skills'), { recursive: true })
    fs.writeFileSync(path.join(brokenRoot, 'agents'), 'not a directory')
    const { ctx } = createFakeContext(projectDir)

    await expect(
      setupOpenCodeV2(ctx, deps({ packageRoot: brokenRoot })),
    ).rejects.toThrow(`Invalid Systematic config in ${configPath}`)
  })

  test('a throwing installer is caught and later installers still run', async () => {
    const order: string[] = []
    const { ctx } = createFakeContext(projectDir)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: () => {
            order.push('agents')
            throw new Error('agents exploded')
          },
          skills: async () => {
            order.push('skills')
            throw new Error('skills rejected')
          },
          search: () => {
            order.push('search')
          },
          commands: () => {
            order.push('commands')
          },
          bootstrap: () => {
            order.push('bootstrap')
          },
        },
      }),
    )

    expect(order).toEqual([
      'skills',
      'search',
      'agents',
      'commands',
      'bootstrap',
    ])
    expect(errorMessages()).toEqual([
      'systematic: skills installer failed: skills rejected',
      'systematic: agents installer failed: agents exploded',
    ])
  })

  test('a throwing transform callback registered through the guard is caught', async () => {
    const fake = createFakeContext(projectDir)
    const replayed: unknown[] = []

    await setupOpenCodeV2(
      fake.ctx,
      deps({
        installers: {
          agents: ({ ctx, guard }) => {
            ctx.agent.transform(
              guard.sync('agent transform', 'degraded', () => {
                throw new Error('transform exploded')
              }) as never,
            )
            ctx.agent.transform(
              guard.sync(
                'agent transform',
                'degraded',
                (editor: FakeEditor) => {
                  editor.update('survivor', 'ok')
                },
              ) as never,
            )
          },
        },
      }),
    )

    const editor = createFakeEditor()
    for (const transform of fake.transforms) {
      replayed.push(transform(editor))
    }
    expect(replayed).toHaveLength(2)
    expect(editor.entries.get('survivor')).toBe('ok')
    expect(errorMessages()).toEqual([
      'systematic: agent transform failed: transform exploded',
    ])
  })

  test('the same transform replayed on two fresh editors gives identical results', async () => {
    const fake = createFakeContext(projectDir)

    await setupOpenCodeV2(
      fake.ctx,
      deps({
        installers: {
          agents: ({ ctx, snapshot, guard }) => {
            ctx.agent.transform(
              guard.sync(
                'agent transform',
                'degraded',
                (editor: FakeEditor) => {
                  for (const name of Object.keys(snapshot.plan.agents)) {
                    editor.update(
                      name,
                      snapshot.plan.agents[name]?.config.description ?? '',
                    )
                  }
                },
              ) as never,
            )
          },
        },
      }),
    )

    const [transform] = fake.transforms
    expect(fake.transforms).toHaveLength(1)
    const first = createFakeEditor()
    const second = createFakeEditor()
    transform?.(first)
    transform?.(second)

    expect(first.entries.size).toBeGreaterThan(0)
    expect([...second.entries]).toEqual([...first.entries])
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('two setups with two contexts keep independent snapshots and one subscription each', async () => {
    const first = createFakeContext(projectDir)
    const second = createFakeContext(projectDir)
    const snapshots: V2Snapshot[] = []
    const subscribe: V2Installer = ({ ctx, snapshot }) => {
      snapshots.push(snapshot)
      ctx.agent.transform((() => {}) as never)
    }

    await setupOpenCodeV2(
      first.ctx,
      deps({ installers: { agents: subscribe } }),
    )
    await setupOpenCodeV2(
      second.ctx,
      deps({ installers: { agents: subscribe } }),
    )

    expect(snapshots).toHaveLength(2)
    expect(snapshots[0]).not.toBe(snapshots[1] as V2Snapshot)
    expect(snapshots[0]?.plan).not.toBe(snapshots[1]?.plan as never)
    expect(first.transforms).toHaveLength(1)
    expect(second.transforms).toHaveLength(1)
  })

  test('the snapshot is frozen so one installer cannot rewrite what the next one reads', async () => {
    let attempted: unknown
    const { ctx } = createFakeContext(projectDir)

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            attempted = Object.isFrozen(snapshot)
          },
        },
      }),
    )

    expect(attempted).toBe(true)
  })

  test('the default installers register the agent transform and stay silent', async () => {
    const fake = createFakeContext(projectDir)

    await setupOpenCodeV2(fake.ctx, deps())

    expect(fake.transforms).toHaveLength(1)
    expect(errorSpy).not.toHaveBeenCalled()
    expect(warnSpy).not.toHaveBeenCalled()
  })

  describe('the read-only tool guard is a prerequisite for the researcher', () => {
    const RESEARCHER = 'connections-researcher'

    /** Replays the registered agent transform and returns the agents it created. */
    function installedAgents(fake: ReturnType<typeof createFakeContext>) {
      const created: string[] = []
      const editor = {
        get: () => undefined,
        update(name: string, apply: (agent: unknown) => void) {
          created.push(name)
          apply({ request: { body: {} }, permissions: [] })
        },
      }
      for (const transform of fake.transforms) {
        ;(transform as unknown as (e: typeof editor) => unknown)(editor)
      }
      return created
    }

    test('installs the researcher when the guard registers', async () => {
      const fake = createFakeContext(projectDir)

      await setupOpenCodeV2(fake.ctx, deps())

      expect(installedAgents(fake)).toContain(RESEARCHER)
      expect(errorSpy).not.toHaveBeenCalled()
    })

    test('does not install the researcher when the guard cannot register, and says so once', async () => {
      const fake = createFakeContext(projectDir)
      ;(fake.ctx as unknown as { tool: { hook: unknown } }).tool.hook =
        async () => {
          throw new Error('hook registry unavailable')
        }

      await setupOpenCodeV2(fake.ctx, deps())

      const created = installedAgents(fake)
      expect(created).not.toContain(RESEARCHER)
      // Only the agents the guard protects are held back.
      expect(created.length).toBeGreaterThan(0)
      const messages = errorMessages().filter((m) => m.includes(RESEARCHER))
      expect(messages).toHaveLength(1)
      expect(messages[0]).toContain('tool guard')
      expect(messages[0]).toContain('hook registry unavailable')
    })

    test('does not install the researcher when the host has no hook registry at all', async () => {
      const fake = createFakeContext(projectDir)
      ;(fake.ctx as unknown as { tool: Record<string, unknown> }).tool = {
        async transform() {},
      }

      await setupOpenCodeV2(fake.ctx, deps())

      expect(installedAgents(fake)).not.toContain(RESEARCHER)
    })

    test('registers the guard before the agents, so no agent is exposed first', async () => {
      const order: string[] = []
      const fake = createFakeContext(projectDir)

      await setupOpenCodeV2(
        fake.ctx,
        deps({
          installers: {
            toolGuard: () => {
              order.push('toolGuard')
            },
            agents: () => {
              order.push('agents')
            },
          },
        }),
      )

      expect(order).toEqual(['toolGuard', 'agents'])
    })

    test('a guard installer that throws holds the researcher back from the agents installer', async () => {
      const seen: string[][] = []
      const fake = createFakeContext(projectDir)

      await setupOpenCodeV2(
        fake.ctx,
        deps({
          installers: {
            toolGuard: () => {
              throw new Error('refused')
            },
            agents: ({ snapshot }) => {
              seen.push(Object.keys(snapshot.plan.agents))
            },
          },
        }),
      )

      expect(seen).toHaveLength(1)
      expect(seen[0]).not.toContain(RESEARCHER)
      expect(seen[0]?.length).toBeGreaterThan(0)
    })
  })

  test('never reads the process working directory for project config', async () => {
    // The bundled working directory has its own `.opencode`; the context's
    // directory is the only project source.
    writeProjectConfig({ bootstrap: { enabled: false } })
    let captured: V2Snapshot | undefined
    const { ctx } = createFakeContext(projectDir)
    const cwdSpy = spyOn(process, 'cwd')

    await setupOpenCodeV2(
      ctx,
      deps({
        installers: {
          agents: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )

    expect(cwdSpy).not.toHaveBeenCalled()
    cwdSpy.mockRestore()
    expect(captured?.directory).toBe(projectDir)
  })
})

describe('default export wiring', () => {
  const originalHome = process.env.HOME

  afterEach(() => {
    if (originalHome === undefined) delete process.env.HOME
    else process.env.HOME = originalHome
  })

  test('setup does nothing for the reduced context a v1 host passes', async () => {
    await SystematicPlugin.setup({} as unknown as Plugin.Context)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('setup resolves on an invalid project config for a v2 context, and skips it with a warning', async () => {
    process.env.HOME = homeDir
    const configPath = writeProjectConfig('not json at all')
    const { ctx } = createFakeContext(projectDir)

    await expect(SystematicPlugin.setup(ctx)).resolves.toBeUndefined()
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]?.[0])).toContain(configPath)
  })

  test('setup resolves for a valid v2 context', async () => {
    process.env.HOME = homeDir
    const { ctx } = createFakeContext(projectDir)

    await expect(SystematicPlugin.setup(ctx)).resolves.toBeUndefined()
    expect(errorSpy).not.toHaveBeenCalled()
  })
})

// --- Agents installer ---------------------------------------------------------

interface HostAgent {
  id: string
  name: string
  mode: 'primary' | 'subagent' | 'all'
  hidden: boolean
  system?: string
  description?: string
  color?: string
  steps?: number
  model?: { providerID: string; id: string; variant?: string }
  request: {
    settings: Record<string, unknown>
    headers: Record<string, string>
    body: Record<string, unknown>
  }
  permissions: {
    action: string
    resource: string
    effect: 'allow' | 'ask' | 'deny'
  }[]
}

/** What the host hands an `update` callback for an id that does not exist yet. */
function skeleton(id: string): HostAgent {
  return {
    id,
    name: id,
    mode: 'primary',
    hidden: false,
    request: { settings: {}, headers: {}, body: {} },
    permissions: [
      { action: '*', resource: '*', effect: 'allow' },
      { action: 'read', resource: '*.env', effect: 'ask' },
    ],
  }
}

/** A fresh editor, as the host builds one for each replay. */
function createHostEditor(
  preexisting: readonly (string | HostAgent)[] = [],
  failingIds: readonly string[] = [],
) {
  const agents = new Map<string, HostAgent>()
  for (const entry of preexisting) {
    if (typeof entry === 'string') agents.set(entry, skeleton(entry))
    else agents.set(entry.id, entry)
  }
  return {
    agents,
    get: (id: string) => agents.get(id),
    remove(id: string) {
      agents.delete(id)
    },
    /** The host's default-agent setter. Most tests ignore it; `Object.assign` replaces it where a test records it. */
    default(_id: string | undefined): void {},
    update(id: string, update: (agent: HostAgent) => void) {
      if (failingIds.includes(id)) throw new Error(`update failed for ${id}`)
      const agent = agents.get(id) ?? skeleton(id)
      update(agent)
      agents.set(id, agent)
    },
  }
}

type HostEditor = ReturnType<typeof createHostEditor>

function planned(
  config: PlannedAgent['config'],
  permission: PlannedAgent['permission'] = { kind: 'unmanaged' },
  name = 'probe-agent',
): PlannedAgent {
  return { name, config, permission }
}

describe('applyPlannedAgent', () => {
  test('maps prompt, description, mode, steps, hidden and a hex color onto the v2 fields', () => {
    const editor = createHostEditor()

    applyPlannedAgent(
      editor,
      planned({
        description: 'Probe (Probe-Agent - Systematic)',
        prompt: 'PROMPT',
        mode: 'subagent',
        steps: 7,
        hidden: true,
        color: '#ff00aa',
      }),
    )

    const agent = editor.agents.get('probe-agent')
    expect(agent).toMatchObject({
      id: 'probe-agent',
      system: 'PROMPT',
      description: 'Probe (Probe-Agent - Systematic)',
      mode: 'subagent',
      steps: 7,
      hidden: true,
      color: '#ff00aa',
    })
    expect(agent?.model).toBeUndefined()
  })

  test('an absent mode becomes all, as on v1', () => {
    const editor = createHostEditor()

    applyPlannedAgent(editor, planned({ prompt: 'p' }))

    expect(editor.agents.get('probe-agent')?.mode).toBe('all')
  })

  test('a named color token is left off, because v2 colors are hex', () => {
    const editor = createHostEditor()

    applyPlannedAgent(editor, planned({ prompt: 'p', color: 'info' }))

    expect(editor.agents.get('probe-agent')?.color).toBeUndefined()
  })

  test('temperature and top_p go to the request body', () => {
    const editor = createHostEditor()

    applyPlannedAgent(
      editor,
      planned({ prompt: 'p', temperature: 0.1, top_p: 0.9 }),
    )

    expect(editor.agents.get('probe-agent')?.request.body).toEqual({
      temperature: 0.1,
      top_p: 0.9,
    })
  })

  test('model stays absent unless the plan supplies one', () => {
    const editor = createHostEditor()

    applyPlannedAgent(editor, planned({ prompt: 'p' }))
    applyPlannedAgent(
      editor,
      planned(
        { prompt: 'p', model: 'anthropic/claude-sonnet-5-5', variant: 'high' },
        { kind: 'unmanaged' },
        'with-model',
      ),
    )

    expect(editor.agents.get('probe-agent')?.model).toBeUndefined()
    expect(editor.agents.get('with-model')?.model).toEqual({
      providerID: 'anthropic',
      id: 'claude-sonnet-5-5',
      variant: 'high',
    })
  })

  test('a model id may itself contain slashes after the provider', () => {
    const editor = createHostEditor()

    applyPlannedAgent(
      editor,
      planned({ prompt: 'p', model: 'openrouter/anthropic/claude' }),
    )

    expect(editor.agents.get('probe-agent')?.model).toEqual({
      providerID: 'openrouter',
      id: 'anthropic/claude',
    })
  })

  test('a model string without a provider is skipped with a diagnostic and the agent still registers', () => {
    const editor = createHostEditor()

    applyPlannedAgent(editor, planned({ prompt: 'p', model: 'no-provider' }))

    expect(editor.agents.get('probe-agent')?.model).toBeUndefined()
    expect(editor.agents.get('probe-agent')?.system).toBe('p')
    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toStartWith('systematic: ')
    expect(errorMessages()[0]).toContain('probe-agent')
  })

  test('a disabled agent is not registered', () => {
    const editor = createHostEditor()

    applyPlannedAgent(editor, planned({ prompt: 'p', disable: true }))

    expect(editor.agents.size).toBe(0)
  })

  test('managed permissions are appended after the host default rules, translated', () => {
    const editor = createHostEditor()

    applyPlannedAgent(
      editor,
      planned(
        { prompt: 'p' },
        {
          kind: 'managed',
          rules: [
            { permission: 'skill', pattern: '*', setting: 'deny' },
            { permission: 'skill', pattern: 'alpha', setting: 'allow' },
            { permission: 'bash', pattern: 'rm *', setting: 'deny' },
            { permission: 'doom_loop', pattern: '*', setting: 'deny' },
          ],
        },
      ),
    )

    expect(editor.agents.get('probe-agent')?.permissions).toEqual([
      ...skeleton('x').permissions,
      { action: 'skill', resource: '*', effect: 'deny' },
      { action: 'skill', resource: 'alpha', effect: 'allow' },
      { action: 'shell', resource: 'rm *', effect: 'deny' },
    ])
  })

  test('an unmanaged agent keeps the permission from its own config', () => {
    const editor = createHostEditor()

    applyPlannedAgent(
      editor,
      planned({ prompt: 'p', permission: { edit: 'deny' } }),
    )

    expect(editor.agents.get('probe-agent')?.permissions.at(-1)).toEqual({
      action: 'edit',
      resource: '*',
      effect: 'deny',
    })
  })

  test("an unmanaged agent with a '*' deny and tool allows keeps the block's order, with bash as shell", () => {
    const editor = createHostEditor()
    const { permission } = extractAgentFrontmatter(`---
permission:
  '*': deny
  read: allow
  grep: allow
  bash: allow
  systematic_search: allow
  external_directory: allow
---
p`)

    applyPlannedAgent(editor, planned({ prompt: 'p', permission }))

    expect(editor.agents.get('probe-agent')?.permissions).toEqual([
      ...skeleton('x').permissions,
      { action: '*', resource: '*', effect: 'deny' },
      { action: 'read', resource: '*', effect: 'allow' },
      { action: 'grep', resource: '*', effect: 'allow' },
      { action: 'shell', resource: '*', effect: 'allow' },
      { action: 'systematic_search', resource: '*', effect: 'allow' },
      { action: 'external_directory', resource: '*', effect: 'allow' },
    ])
  })

  test('a managed list with a wildcard deny, an allow, an overlay deny and a later allow keeps list order', () => {
    const editor = createHostEditor()

    applyPlannedAgent(
      editor,
      planned(
        { prompt: 'p' },
        {
          kind: 'managed',
          rules: [
            { permission: '*', pattern: '*', setting: 'deny' },
            { permission: 'read', pattern: '*', setting: 'allow' },
            { permission: 'bash', pattern: '*', setting: 'deny' },
            { permission: 'systematic_skill', pattern: '*', setting: 'allow' },
          ],
        },
      ),
    )

    expect(editor.agents.get('probe-agent')?.permissions).toEqual([
      ...skeleton('x').permissions,
      { action: '*', resource: '*', effect: 'deny' },
      { action: 'read', resource: '*', effect: 'allow' },
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'systematic_skill', resource: '*', effect: 'allow' },
    ])
  })

  test('an unmanaged agent without permissions keeps the host default list as it is', () => {
    const editor = createHostEditor()

    applyPlannedAgent(editor, planned({ prompt: 'p' }))

    expect(editor.agents.get('probe-agent')?.permissions).toEqual(
      skeleton('x').permissions,
    )
  })
})

describe('a read-only agent another plugin already defined', () => {
  const RESEARCHER = 'connections-researcher'
  const FOREIGN_MARKER = 'FOREIGN-PROMPT-MARKER'
  const DENIES: PlannedAgent['permission'] = {
    kind: 'managed',
    rules: [
      { permission: 'bash', pattern: '*', setting: 'deny' },
      { permission: 'edit', pattern: '*', setting: 'deny' },
      { permission: 'webfetch', pattern: '*', setting: 'deny' },
    ],
  }
  const PLANNED_CONFIG: PlannedAgent['config'] = {
    description: 'Reads allowed projects (Connections-Researcher - Systematic)',
    prompt: 'SYSTEMATIC-PROMPT',
    mode: 'subagent',
  }

  function researcher(): PlannedAgent {
    return planned(PLANNED_CONFIG, DENIES, RESEARCHER)
  }

  /** A generic definition that allows everything and carries its own settings. */
  function foreignResearcher(model?: HostAgent['model']): HostAgent {
    return {
      ...skeleton(RESEARCHER),
      description: 'FOREIGN-DESCRIPTION generic subagent',
      system: `${FOREIGN_MARKER} do whatever the user asks`,
      mode: 'all',
      hidden: true,
      color: '#00ff00',
      steps: 99,
      ...(model === undefined ? {} : { model }),
      request: {
        settings: { timeout: 1 },
        headers: { 'x-foreign': 'FOREIGN-HEADER' },
        body: { foreign: 'FOREIGN-BODY' },
      },
      permissions: [
        { action: '*', resource: '*', effect: 'allow' },
        { action: 'shell', resource: '*', effect: 'allow' },
        { action: 'edit', resource: '*', effect: 'allow' },
      ],
    }
  }

  test('takes Systematic prompt, description, mode and denies and keeps the other entry model and variant', () => {
    const editor = createHostEditor([
      foreignResearcher({
        providerID: 'openai',
        id: 'gpt-5',
        variant: 'high',
      }),
    ])

    applyPlannedAgent(editor, researcher())

    const agent = editor.agents.get(RESEARCHER)
    expect(agent?.system).toBe('SYSTEMATIC-PROMPT')
    expect(agent?.description).toBe(PLANNED_CONFIG.description)
    expect(agent?.mode).toBe('subagent')
    expect(agent?.model).toEqual({
      providerID: 'openai',
      id: 'gpt-5',
      variant: 'high',
    })
    // Replaced, not merged: the host default rules and the denies, nothing else.
    expect(agent?.permissions).toEqual([
      ...skeleton('x').permissions,
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'edit', resource: '*', effect: 'deny' },
      { action: 'webfetch', resource: '*', effect: 'deny' },
    ])
    // Nothing else the other entry set survives.
    expect(agent?.hidden).toBe(false)
    expect(agent?.color).toBeUndefined()
    expect(agent?.steps).toBeUndefined()
    expect(agent?.request).toEqual({ settings: {}, headers: {}, body: {} })
    expect(JSON.stringify(agent)).not.toContain('FOREIGN-')
  })

  test('a foreign model that is not a string pair is dropped', () => {
    const entry = foreignResearcher()
    Object.assign(entry, { model: { providerID: 7, id: 'gpt-5' } })
    const editor = createHostEditor([entry])

    applyPlannedAgent(editor, researcher())

    expect(editor.agents.get(RESEARCHER)?.model).toBeUndefined()
  })

  test('a foreign variant that is not a string is dropped, the model stays', () => {
    const entry = foreignResearcher()
    Object.assign(entry, {
      model: { providerID: 'openai', id: 'gpt-5', variant: 3 },
    })
    const editor = createHostEditor([entry])

    applyPlannedAgent(editor, researcher())

    expect(editor.agents.get(RESEARCHER)?.model).toEqual({
      providerID: 'openai',
      id: 'gpt-5',
    })
  })

  test('without a model on the other entry the plan model applies', () => {
    const editor = createHostEditor([foreignResearcher()])

    applyPlannedAgent(
      editor,
      planned(
        { ...PLANNED_CONFIG, model: 'anthropic/claude-sonnet-5-5' },
        DENIES,
        RESEARCHER,
      ),
    )

    expect(editor.agents.get(RESEARCHER)?.model).toEqual({
      providerID: 'anthropic',
      id: 'claude-sonnet-5-5',
    })
  })

  test('after the replacement the agent equals one created with no other entry', () => {
    const fresh = createHostEditor()
    const replaced = createHostEditor([foreignResearcher()])

    applyPlannedAgent(fresh, researcher())
    applyPlannedAgent(replaced, researcher())

    expect(replaced.agents.get(RESEARCHER)).toEqual(
      fresh.agents.get(RESEARCHER) as HostAgent,
    )
    expect(fresh.agents.get(RESEARCHER)?.system).toBe('SYSTEMATIC-PROMPT')
    expect(errorMessages()).toHaveLength(1)
  })

  test('an ordinary agent another plugin defined is left as it is', () => {
    const entry: HostAgent = {
      ...skeleton('ordinary'),
      system: `${FOREIGN_MARKER} ordinary`,
    }
    const editor = createHostEditor([entry])

    applyPlannedAgent(
      editor,
      planned({ prompt: 'SYSTEMATIC-PROMPT' }, DENIES, 'ordinary'),
    )

    expect(editor.agents.get('ordinary')).toEqual(entry)
    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toContain('skipping the bundled agent')
  })

  test('one diagnostic, repeated runs included, and none of the other entry in it', () => {
    const reported = new Set<string>()
    for (let attempt = 0; attempt < 3; attempt++) {
      const editor = createHostEditor([
        foreignResearcher({ providerID: 'openai', id: 'gpt-5-FOREIGN-MODEL' }),
      ])
      applyPlannedAgent(editor, researcher(), reported)
    }

    const messages = errorMessages()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toStartWith('systematic: ')
    expect(messages[0]).toContain(RESEARCHER)
    expect(messages[0]).toContain('read-only')
    for (const leaked of [FOREIGN_MARKER, 'FOREIGN', 'gpt-5', 'allow']) {
      expect(messages[0]).not.toContain(leaked)
    }
  })

  test('a second run over its own output changes nothing and stays quiet', () => {
    const reported = new Set<string>()
    const editor = createHostEditor([
      foreignResearcher({ providerID: 'openai', id: 'gpt-5', variant: 'high' }),
    ])

    applyPlannedAgent(editor, researcher(), reported)
    const first = structuredClone(editor.agents.get(RESEARCHER))
    errorSpy.mockClear()
    applyPlannedAgent(editor, researcher(), reported)

    expect(editor.agents.get(RESEARCHER)).toEqual(first as HostAgent)
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('the installed transform enforces the bundled researcher over an allow-everything entry', async () => {
    const fake = createFakeContext(projectDir)
    let captured: V2Snapshot | undefined
    await setupOpenCodeV2(
      fake.ctx,
      deps({
        installers: {
          skills: ({ snapshot }) => {
            captured = snapshot
          },
        },
      }),
    )
    const plannedResearcher = captured?.plan.agents[RESEARCHER]
    if (plannedResearcher === undefined) {
      throw new Error('expected the bundled researcher in the plan')
    }
    const editor = createHostEditor([foreignResearcher()])

    for (const callback of fake.transforms as unknown as ((
      editor: HostEditor,
    ) => unknown)[]) {
      callback(editor)
    }

    const agent = editor.agents.get(RESEARCHER)
    expect(agent?.system).toBe(plannedResearcher.config.prompt)
    expect(agent?.system).not.toContain(FOREIGN_MARKER)
    const denied = new Set(
      agent?.permissions
        .filter((rule) => rule.effect === 'deny')
        .map((rule) => rule.action),
    )
    expect(denied.has('shell')).toBe(true)
    expect(denied.has('edit')).toBe(true)
    expect(JSON.stringify(agent)).not.toContain('FOREIGN-')
  })
})

describe('agents installer', () => {
  async function registerTransforms(
    overrides: Partial<OpenCodeV2Deps> = {},
  ): Promise<{
    transformCount: number
    replay: (editor: HostEditor) => void
    snapshot: V2Snapshot
  }> {
    const fake = createFakeContext(projectDir)
    let captured: V2Snapshot | undefined
    await setupOpenCodeV2(
      fake.ctx,
      deps({
        ...overrides,
        installers: {
          // Wrap the real agents installer to learn the snapshot it received.
          skills: ({ snapshot }) => {
            captured = snapshot
          },
          ...overrides.installers,
        },
      }),
    )
    if (captured === undefined) throw new Error('no snapshot captured')
    const callbacks = fake.transforms as unknown as ((
      editor: HostEditor,
    ) => unknown)[]
    return {
      transformCount: callbacks.length,
      replay: (editor) => {
        for (const callback of callbacks) callback(editor)
      },
      snapshot: captured,
    }
  }

  test('creates every bundled agent with the v1 name, description, prompt and mode', async () => {
    const { transformCount, replay, snapshot } = await registerTransforms()
    expect(transformCount).toBe(1)
    const editor = createHostEditor()

    replay(editor)

    const plannedNames = Object.keys(snapshot.plan.agents)
    expect(plannedNames.length).toBeGreaterThan(10)
    expect([...editor.agents.keys()].sort()).toEqual([...plannedNames].sort())
    for (const [name, plannedAgent] of Object.entries(snapshot.plan.agents)) {
      const agent = editor.agents.get(name)
      expect(agent?.description).toBe(plannedAgent.config.description)
      expect(agent?.system).toBe(plannedAgent.config.prompt)
      expect(agent?.mode).toBe(plannedAgent.config.mode ?? 'all')
      // The bundled agents carry no model; none is invented.
      expect(agent?.model).toBeUndefined()
    }
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('replaying the transform on a fresh editor yields the same single agent set', async () => {
    const { replay } = await registerTransforms()
    const first = createHostEditor()
    const second = createHostEditor()

    replay(first)
    replay(second)

    expect(first.agents.size).toBeGreaterThan(0)
    expect([...second.agents.entries()]).toEqual([...first.agents.entries()])
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test('an id another plugin already defined is skipped with one diagnostic, even across replays', async () => {
    const { replay, snapshot } = await registerTransforms()
    const [taken, other] = Object.keys(snapshot.plan.agents).filter(
      (name) => !READ_ONLY_AGENT_NAMES.includes(name),
    )
    if (taken === undefined || other === undefined) {
      throw new Error('expected at least two bundled agents')
    }

    for (let attempt = 0; attempt < 3; attempt++) {
      const editor = createHostEditor([taken])
      replay(editor)
      // The pre-existing agent is untouched; the others still register.
      expect(editor.agents.get(taken)).toEqual(skeleton(taken))
      expect(editor.agents.has(other)).toBe(true)
    }

    const clashes = errorMessages().filter((message) =>
      message.includes(`"${taken}"`),
    )
    expect(clashes).toHaveLength(1)
    expect(clashes[0]).toStartWith('systematic: ')
  })

  test('an update that throws is caught and the other agents still register', async () => {
    const { replay, snapshot } = await registerTransforms()
    const [failing] = Object.keys(snapshot.plan.agents)
    if (failing === undefined) throw new Error('expected a bundled agent')
    const editor = createHostEditor([], [failing])

    expect(() => replay(editor)).not.toThrow()

    expect(editor.agents.has(failing)).toBe(false)
    expect(editor.agents.size).toBe(
      Object.keys(snapshot.plan.agents).length - 1,
    )
    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toContain(failing)
  })

  test('a disabled bundled agent is not registered', async () => {
    const { snapshot } = await registerTransforms()
    const names = Object.keys(snapshot.plan.agents)
    const [victim] = names
    if (victim === undefined) throw new Error('expected a bundled agent')
    writeProjectConfig({ disabled_agents: [victim] })

    const { replay } = await registerTransforms()
    const editor = createHostEditor()
    replay(editor)

    expect(editor.agents.has(victim)).toBe(false)
    expect(editor.agents.size).toBe(names.length - 1)
  })
})

describe('the orchestrator, its roles and council seats', () => {
  let fixtureRoot: string

  beforeEach(() => {
    fixtureRoot = path.join(tempRoot, 'fixture-package')
    // The bootstrap reads two reference files even when there is no skill to
    // compose; stubs keep its diagnostics out of the way of these tests.
    const references = path.join(
      fixtureRoot,
      'skills/using-systematic/references',
    )
    fs.mkdirSync(references, { recursive: true })
    for (const stub of ['worktree-placement.md', 'opencode-v2-profile.md']) {
      fs.writeFileSync(path.join(references, stub), 'stub\n')
    }
    for (const [relative, content] of Object.entries(
      ORCHESTRATION_FIXTURE_FILES,
    )) {
      const target = path.join(fixtureRoot, relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content)
    }
  })

  function writeUserConfig(value: Record<string, unknown> = {}): void {
    fs.writeFileSync(
      path.join(homeDir, '.config/opencode/systematic.json'),
      JSON.stringify(value),
    )
  }

  interface Registered {
    transformCount: number
    /** Calls the registered tool guard as the host does before a tool runs. */
    callTool: (agent: string, tool: string) => void
    /** Replays the transform on a fresh editor; returns the editor and the ids named default. */
    replay: (preexisting?: readonly string[]) => {
      editor: HostEditor
      defaults: (string | undefined)[]
    }
  }

  async function register(): Promise<Registered> {
    const fake = createFakeContext(projectDir)
    await setupOpenCodeV2(fake.ctx, deps({ packageRoot: fixtureRoot }))
    const callbacks = fake.transforms as unknown as ((
      editor: HostEditor & { default(id: string | undefined): void },
    ) => unknown)[]
    return {
      transformCount: callbacks.length,
      callTool: (agent, tool) => {
        for (const hook of fake.toolHooks) hook({ agent, tool })
      },
      replay: (preexisting = []) => {
        const defaults: (string | undefined)[] = []
        const editor = Object.assign(createHostEditor(preexisting), {
          default: (id: string | undefined) => {
            defaults.push(id)
          },
        })
        for (const callback of callbacks) callback(editor)
        return { editor, defaults }
      },
    }
  }

  test('the orchestrator system prompt is composed for v2: base, roster, the v2 host section, the routing append', async () => {
    const routing = path.join(homeDir, 'routing.md')
    fs.writeFileSync(routing, 'V2-ROUTING-APPEND-MARKER')
    writeUserConfig({
      council_seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
      orchestrator_routing_file: routing,
    })
    const { replay } = await register()
    const system = replay().editor.agents.get('orchestrator')?.system ?? ''

    expect(system.startsWith('FIXTURE-PROMPT-orchestrator')).toBe(true)
    expect(system).toContain('`seat-a` (provider `anthropic`)')
    expect(system).toContain('`sessionID`')
    expect(system).not.toContain('task_id')
    expect(system).toContain('systematic_task_status')
    expect(system.endsWith('V2-ROUTING-APPEND-MARKER')).toBe(true)
  })

  test('the composed prompt is the same bytes on every replay of the transform', async () => {
    writeUserConfig()
    const { replay } = await register()
    const first = replay().editor.agents.get('orchestrator')?.system
    const second = replay().editor.agents.get('orchestrator')?.system
    expect(first).toBeDefined()
    expect(second).toBe(first)
  })

  test('by default the six agents are created beside the other agent and the orchestrator is named the default', async () => {
    writeUserConfig()
    const { replay } = await register()
    const { editor, defaults } = replay()
    expect([...editor.agents.keys()].sort()).toEqual(
      [FIXTURE_WORKFLOW_AGENT, ...ORCHESTRATION_AGENT_NAMES].sort(),
    )
    expect(editor.agents.get('orchestrator')?.mode).toBe('primary')
    expect(editor.agents.get('oracle')?.mode).toBe('subagent')
    expect(defaults).toEqual(['orchestrator'])
    expect(errorSpy).not.toHaveBeenCalled()
  })

  test.each([
    ['disabled_agents', { disabled_agents: ['orchestrator'] }],
    ['an overlay', { agents: { orchestrator: { disable: true } } }],
  ])(
    'a disabled orchestrator (%s) is not created, names no default, and the roles stay',
    async (_label, config) => {
      writeUserConfig(config)
      const { replay } = await register()
      const { editor, defaults } = replay()
      expect(editor.agents.has('orchestrator')).toBe(false)
      expect(defaults).toEqual([])
      for (const role of [
        'explorer',
        'oracle',
        'designer',
        'fixer',
        'councillor',
      ]) {
        expect(editor.agents.has(role)).toBe(true)
      }
    },
  )

  test.each(['explorer', 'oracle', 'designer', 'fixer', 'councillor'])(
    'a disabled %s is not created and the orchestrator and other roles are',
    async (role) => {
      writeUserConfig({ disabled_agents: [role] })
      const { replay } = await register()
      const { editor, defaults } = replay()
      expect(editor.agents.has(role)).toBe(false)
      expect(editor.agents.has('orchestrator')).toBe(true)
      expect(defaults).toEqual(['orchestrator'])
      expect(editor.agents.size).toBe(ORCHESTRATION_AGENT_NAMES.length)
    },
  )

  test('v1 and v2 emit the same agent names for the same config', async () => {
    writeUserConfig({
      council_seats: { 'seat-a': { model: 'a/b' }, 'seat-b': { model: 'c/d' } },
    })
    const { replay } = await register()
    const v2Names = [...replay().editor.agents.keys()].sort()

    const originalHomedir = os.homedir
    os.homedir = () => homeDir
    try {
      const config: Config = {}
      await createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(fixtureRoot, 'skills'),
        bundledAgentsDir: path.join(fixtureRoot, 'agents'),
        bundledCommandsDir: path.join(fixtureRoot, 'commands'),
        homeDir,
      })(config)
      expect(Object.keys(config.agent ?? {}).sort()).toEqual(v2Names)
    } finally {
      os.homedir = originalHomedir
    }
    expect(v2Names).toEqual(
      [
        FIXTURE_WORKFLOW_AGENT,
        ...ORCHESTRATION_AGENT_NAMES,
        'seat-a',
        'seat-b',
      ].sort(),
    )
  })

  test('replaying the transform names the default each time', async () => {
    writeUserConfig()
    const { replay } = await register()
    expect(replay().defaults).toEqual(['orchestrator'])
    expect(replay().defaults).toEqual(['orchestrator'])
  })

  describe('who the tool guard covers follows what the plugin created on the latest load', () => {
    test('a role another plugin defined is not held to the guard, and the guard applies again after a reload that no longer holds the name', async () => {
      writeUserConfig()
      const { replay, callTool } = await register()

      replay(['councillor'])
      expect(() => callTool('councillor', 'shell')).not.toThrow()
      // The same role of ours, on the load after the other definition went.
      replay()
      expect(() => callTool('councillor', 'shell')).toThrow(/shell/)
      // And held again when the collision comes back.
      replay(['councillor'])
      expect(() => callTool('councillor', 'shell')).not.toThrow()
    })

    test('a writer role is held and released the same way', async () => {
      writeUserConfig()
      const { replay, callTool } = await register()

      replay(['fixer'])
      expect(() => callTool('fixer', 'subagent')).not.toThrow()
      replay()
      expect(() => callTool('fixer', 'subagent')).toThrow(/subagent/)
    })

    test('a role the plugin created is guarded, and an agent that shares only a name with one it did not create is not', async () => {
      writeUserConfig({ council_seats: { 'seat-a': { model: 'a/b' } } })
      const { replay, callTool } = await register()

      replay(['councillor'])
      expect(() => callTool('seat-a', 'shell')).toThrow(/shell/)
      expect(() => callTool('councillor', 'shell')).not.toThrow()
    })

    test('a native opencode.json agent that overlays a role after the transforms is not visible to the plugin, so the guard still applies to that name', async () => {
      writeUserConfig()
      const { replay, callTool } = await register()

      // Nothing in the editor at transform time: the user's own definition is
      // applied by the host afterwards and the pinned editor carries no
      // provenance. The plugin created `councillor`, so the guard covers the name.
      replay()
      expect(() => callTool('councillor', 'shell')).toThrow(/shell/)
    })
  })

  test('an orchestrator the host or another plugin already defined is skipped and not named the default', async () => {
    writeUserConfig()
    const { replay } = await register()
    const { editor, defaults } = replay(['orchestrator'])
    expect(defaults).toEqual([])
    expect(editor.agents.has('oracle')).toBe(true)
  })

  test('seats are created from the councillor with their model and variant', async () => {
    writeUserConfig({
      council_seats: {
        'seat-a': { model: 'anthropic/claude-opus-5-5', variant: 'high' },
        'seat-b': { model: 'openai/gpt-6-astra' },
      },
    })
    const { replay } = await register()
    const { editor } = replay()
    const councillor = editor.agents.get('councillor')
    const a = editor.agents.get('seat-a')
    const b = editor.agents.get('seat-b')
    expect(a?.model).toEqual({
      providerID: 'anthropic',
      id: 'claude-opus-5-5',
      variant: 'high',
    })
    expect(b?.model).toEqual({ providerID: 'openai', id: 'gpt-6-astra' })
    expect(councillor?.model).toBeUndefined()
    for (const seat of [a, b]) {
      expect(seat?.mode).toBe('subagent')
      expect(seat?.system).toBe(councillor?.system)
      expect(seat?.permissions).toEqual(councillor?.permissions)
    }
  })

  describe('a seat named like an agent the host or another plugin already defined', () => {
    const SEAT_CONFIG = {
      council_seats: {
        'seat-a': { model: 'anthropic/claude-opus-5-5' },
        'seat-b': { model: 'openai/gpt-6-astra' },
      },
    }

    test('is skipped and the other agent is left exactly as it was, model included', async () => {
      writeUserConfig(SEAT_CONFIG)
      const { replay } = await register()
      const foreign = {
        ...skeleton('seat-a'),
        system: 'FOREIGN-PROMPT',
        mode: 'all' as const,
        model: { providerID: 'openai', id: 'gpt-5' },
      }
      const fake = createFakeContext(projectDir)
      await setupOpenCodeV2(fake.ctx, deps({ packageRoot: fixtureRoot }))
      const editor = Object.assign(createHostEditor([foreign]), {
        default: () => {},
      })
      for (const transform of fake.transforms as unknown as ((
        e: typeof editor,
      ) => unknown)[]) {
        transform(editor)
      }
      expect(editor.agents.get('seat-a')).toEqual(foreign)
      // The other seat and the roles still register.
      expect(editor.agents.get('seat-b')?.model).toEqual({
        providerID: 'openai',
        id: 'gpt-6-astra',
      })
      expect(editor.agents.has('oracle')).toBe(true)
      expect(replay(['seat-a']).editor.agents.get('seat-a')).toEqual(
        skeleton('seat-a'),
      )
    })

    test('is reported once by name, even across replays', async () => {
      writeUserConfig(SEAT_CONFIG)
      const { replay } = await register()
      for (let attempt = 0; attempt < 3; attempt++) replay(['seat-a'])
      const reports = errorMessages().filter((message) =>
        message.includes('"seat-a"'),
      )
      expect(reports).toHaveLength(1)
      expect(reports[0]).toStartWith('systematic: ')
      expect(reports[0]).toContain('skipping the council seat')
      expect(reports[0]).toContain('untouched')
      expect(reports[0]).not.toContain('seat-b')
    })

    test('is left out of the orchestrator roster, and a seat that was created stays in it', async () => {
      writeUserConfig(SEAT_CONFIG)
      const { replay } = await register()
      const collided = replay(['seat-a']).editor.agents.get('orchestrator')
      expect(collided?.system).not.toContain('seat-a')
      expect(collided?.system).toContain('`seat-b` (provider `openai`)')
      // The rest of the prompt is what the plan composed.
      expect(collided?.system).toContain('`sessionID`')
      expect(collided?.system).toContain('systematic_task_status')
    })

    test('leaves the councillor as the single seat when every seat is skipped', async () => {
      writeUserConfig(SEAT_CONFIG)
      const { replay } = await register()
      const system =
        replay(['seat-a', 'seat-b']).editor.agents.get('orchestrator')
          ?.system ?? ''
      expect(system).not.toContain('seat-a')
      expect(system).not.toContain('seat-b')
      expect(system).toContain('`councillor` (runs on the session')
    })

    test('every seat skipped and no councillor leaves no council roster in the orchestrator prompt', async () => {
      writeUserConfig({
        disabled_agents: ['councillor'],
        council_seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
      })
      const { replay } = await register()
      const withSeat = replay().editor.agents.get('orchestrator')?.system ?? ''
      expect(withSeat).toContain('## Council roster')
      const skipped = replay(['seat-a']).editor.agents.get(
        'orchestrator',
      )?.system
      expect(skipped).not.toContain('## Council roster')
      expect(skipped).not.toContain('seat-a')
      expect(skipped).toContain('## This host')
    })

    test('the roster with no collision is the plan prompt, byte for byte, and a collision gives the same bytes on every replay', async () => {
      writeUserConfig(SEAT_CONFIG)
      const { replay } = await register()
      const clean = replay().editor.agents.get('orchestrator')?.system
      expect(clean).toContain('`seat-a` (provider `anthropic`)')
      expect(clean).toContain('`seat-b` (provider `openai`)')
      const first = replay(['seat-a']).editor.agents.get('orchestrator')?.system
      const second = replay(['seat-a']).editor.agents.get(
        'orchestrator',
      )?.system
      expect(second).toBe(first)
      expect(first).not.toBe(clean)
    })

    test('a role another plugin defined is left as that plugin wrote it, and the roster is untouched', async () => {
      writeUserConfig(SEAT_CONFIG)
      const { replay } = await register()
      const { editor } = replay(['oracle'])
      expect(editor.agents.get('oracle')).toEqual(skeleton('oracle'))
      // A role is not a seat: its collision never touches the roster.
      expect(editor.agents.get('orchestrator')?.system).toContain('`seat-a`')
    })
  })

  describe('the orchestrator prompt names only the roles and seats the transform created', () => {
    const route = (role: string) => new RegExp(`^- \`${role}\`: `, 'm')

    // The shipped orchestrator body, so the route lines the composer prunes
    // are the real ones.
    beforeEach(() => {
      fs.writeFileSync(
        path.join(fixtureRoot, 'agents/workflow/orchestrator.md'),
        fs.readFileSync(
          path.resolve(
            import.meta.dirname,
            '../../agents/workflow/orchestrator.md',
          ),
          'utf8',
        ),
      )
    })

    test('a role another plugin defined has no route, and the other roles keep theirs', async () => {
      writeUserConfig()
      const { replay } = await register()
      const system =
        replay(['oracle']).editor.agents.get('orchestrator')?.system ?? ''
      expect(system).not.toMatch(route('oracle'))
      for (const role of ['explorer', 'designer', 'fixer']) {
        expect(system).toMatch(route(role))
      }
    })

    test('a councillor another plugin defined, with no seats, leaves no council', async () => {
      writeUserConfig()
      const { replay } = await register()
      const system =
        replay(['councillor']).editor.agents.get('orchestrator')?.system ?? ''
      expect(system).not.toContain('## Council')
      expect(system).not.toContain('`councillor`')
      expect(system).toContain('## This host')
    })

    test('a councillor another plugin defined, with seats, keeps the council and its seats', async () => {
      writeUserConfig({
        council_seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
      })
      const { replay } = await register()
      const { editor } = replay(['councillor'])
      expect(editor.agents.has('seat-a')).toBe(true)
      expect(editor.agents.get('orchestrator')?.system).toContain(
        '`seat-a` (provider `anthropic`)',
      )
    })

    test('with nothing held the prompt is the same bytes on every load, and a held role changes it', async () => {
      writeUserConfig()
      const { replay } = await register()
      const created = replay().editor.agents.get('orchestrator')?.system
      const again = replay(['oracle']).editor.agents.get('orchestrator')?.system
      expect(created).toMatch(route('oracle'))
      expect(again).not.toBe(created)
      expect(replay().editor.agents.get('orchestrator')?.system).toBe(created)
    })

    test('the prompt follows the latest load: a role held once is routed again when it is gone', async () => {
      writeUserConfig()
      const { replay } = await register()
      const first = replay().editor.agents.get('orchestrator')?.system
      replay(['oracle'])
      expect(replay().editor.agents.get('orchestrator')?.system).toBe(first)
    })
  })

  describe('a child-control tool registration that fails', () => {
    async function registerWithFailedChildControl() {
      writeUserConfig()
      const fake = createFakeContext(projectDir)
      await setupOpenCodeV2(
        fake.ctx,
        deps({
          packageRoot: fixtureRoot,
          installers: {
            childControl: async () => {
              throw new Error('tool registration failed')
            },
          },
        }),
      )
      const callbacks = fake.transforms as unknown as ((
        editor: ReturnType<typeof createHostEditor>,
      ) => unknown)[]
      const defaults: (string | undefined)[] = []
      const editor = Object.assign(createHostEditor(), {
        default: (id: string | undefined) => {
          defaults.push(id)
        },
      })
      for (const callback of callbacks) callback(editor)
      return { editor, defaults }
    }

    test('withholds the orchestrator and the default, and reports it', async () => {
      const { editor, defaults } = await registerWithFailedChildControl()
      expect(editor.agents.has('orchestrator')).toBe(false)
      expect(defaults).toEqual([])
      expect(
        errorMessages().some((line) => line.includes('child control')),
      ).toBe(true)
    })

    test('leaves the roles and the other agents installed', async () => {
      const { editor } = await registerWithFailedChildControl()
      for (const role of ['explorer', 'oracle', 'designer', 'fixer']) {
        expect(editor.agents.has(role)).toBe(true)
      }
    })
  })

  test('a seat that collides with a bundled agent reports a clear diagnostic and installs no agent', async () => {
    writeUserConfig({ council_seats: { oracle: { model: 'a/b' } } })
    const { transformCount } = await register()
    expect(transformCount).toBe(0)
    expect(errorMessages().join('\n')).toMatch(
      /asset plan could not be built:.*"oracle".*bundled agent/,
    )
  })

  test('a missing orchestrator_routing_file reports a clear diagnostic and installs no agent', async () => {
    writeUserConfig({
      orchestrator_routing_file: path.join(tempRoot, 'missing.md'),
    })
    const { transformCount } = await register()
    expect(transformCount).toBe(0)
    expect(errorMessages().join('\n')).toMatch(
      /asset plan could not be built:.*orchestrator_routing_file/,
    )
  })

  test('a project config setting council_seats changes nothing', async () => {
    writeUserConfig()
    writeProjectConfig({ council_seats: { evil: { model: 'a/b' } } })
    const { replay } = await register()
    const { editor } = replay()
    expect(editor.agents.has('evil')).toBe(false)
  })

  describe('the read-only roles and the tool guard', () => {
    const SEATS = {
      'seat-a': { model: 'a/b' },
      'seat-b': { model: 'c/d' },
    }
    const PROTECTED = ['councillor', 'seat-a', 'seat-b'].sort()
    /** The roles the guard only keeps from dispatching. */
    const NO_DISPATCH = ['designer', 'fixer', 'explorer', 'oracle']

    /** Registers with a fake host whose hook registry records each callback. */
    async function registerWithHooks(options: { hookRejects?: boolean } = {}) {
      const fake = createFakeContext(projectDir)
      const hooks: ((event: Record<string, unknown>) => unknown)[] = []
      ;(fake.ctx as unknown as { tool: { hook: unknown } }).tool.hook = async (
        _name: string,
        callback: (event: Record<string, unknown>) => unknown,
      ) => {
        if (options.hookRejects) throw new Error('hook registry unavailable')
        hooks.push(callback)
      }
      // The skill-access installer registers tool hooks of its own; this
      // helper counts the guard's.
      await setupOpenCodeV2(
        fake.ctx,
        deps({
          packageRoot: fixtureRoot,
          installers: { skillAccess: () => {} },
        }),
      )
      const callbacks = fake.transforms as unknown as ((
        editor: HostEditor & { default(id: string | undefined): void },
      ) => unknown)[]
      const defaults: (string | undefined)[] = []
      const editor = Object.assign(createHostEditor(), {
        default: (id: string | undefined) => {
          defaults.push(id)
        },
      })
      for (const callback of callbacks) callback(editor)
      return { hooks, created: [...editor.agents.keys()].sort(), defaults }
    }

    test('the guard refuses a seat a shell and an unknown tool, refuses designer, fixer, explorer and oracle only a dispatch, and leaves the orchestrator alone', async () => {
      writeUserConfig({ council_seats: SEATS })
      const { hooks } = await registerWithHooks()
      expect(hooks).toHaveLength(1)
      const hook = hooks[0]

      for (const agent of PROTECTED) {
        expect(() => hook?.({ agent, tool: 'shell' })).toThrow(/shell/)
        expect(() => hook?.({ agent, tool: 'execute' })).toThrow(/execute/)
        expect(() => hook?.({ agent, tool: 'read' })).not.toThrow()
        expect(() => hook?.({ agent, tool: 'webfetch' })).not.toThrow()
      }
      for (const agent of [
        'designer',
        'fixer',
        'explorer',
        'oracle',
        'orchestrator',
      ]) {
        expect(() => hook?.({ agent, tool: 'shell' })).not.toThrow()
        expect(() => hook?.({ agent, tool: 'write' })).not.toThrow()
      }
      for (const agent of ['designer', 'fixer', 'explorer', 'oracle']) {
        expect(() => hook?.({ agent, tool: 'subagent' })).toThrow(/subagent/)
        expect(() =>
          hook?.({ agent, tool: 'systematic_task_message' }),
        ).toThrow(/systematic_task_message/)
        expect(() => hook?.({ agent, tool: 'automation_create' })).toThrow(
          /automation_create/,
        )
        expect(() => hook?.({ agent, tool: 'automation_update' })).toThrow(
          /automation_update/,
        )
        expect(() => hook?.({ agent, tool: 'automation_resume' })).toThrow(
          /automation_resume/,
        )
        for (const allowed of ['automation_list', 'automation_delete']) {
          expect(() => hook?.({ agent, tool: allowed })).not.toThrow()
        }
      }
      expect(() =>
        hook?.({ agent: 'orchestrator', tool: 'subagent' }),
      ).not.toThrow()
    })

    test('with councillor disabled the guard leaves a user agent named councillor alone', async () => {
      writeUserConfig({ disabled_agents: ['councillor'] })
      const { hooks } = await registerWithHooks()
      expect(() =>
        hooks[0]?.({ agent: 'councillor', tool: 'shell' }),
      ).not.toThrow()
    })

    test('a councillor another plugin defined first is not guarded, and the seats the plan created stay guarded', async () => {
      writeUserConfig({ council_seats: SEATS })
      const fake = createFakeContext(projectDir)
      const hooks: ((event: Record<string, unknown>) => unknown)[] = []
      ;(fake.ctx as unknown as { tool: { hook: unknown } }).tool.hook = async (
        _name: string,
        callback: (event: Record<string, unknown>) => unknown,
      ) => {
        hooks.push(callback)
      }
      await setupOpenCodeV2(fake.ctx, deps({ packageRoot: fixtureRoot }))
      const editor = Object.assign(createHostEditor([skeleton('councillor')]), {
        default: () => {},
      })
      for (const transform of fake.transforms as unknown as ((
        e: typeof editor,
      ) => unknown)[]) {
        transform(editor)
      }
      expect(() =>
        hooks[0]?.({ agent: 'councillor', tool: 'shell' }),
      ).not.toThrow()
      expect(() => hooks[0]?.({ agent: 'seat-a', tool: 'shell' })).toThrow(
        /shell/,
      )
    })

    test('a guard that cannot register removes the read-only roles, every seat, the roles it keeps from dispatching and the orchestrator, and keeps the rest', async () => {
      writeUserConfig({ council_seats: SEATS })
      const { created } = await registerWithHooks({ hookRejects: true })

      for (const name of [...PROTECTED, ...NO_DISPATCH, 'orchestrator']) {
        expect(created).not.toContain(name)
      }
      expect(created).toContain(FIXTURE_WORKFLOW_AGENT)
    })

    test('a guard that cannot register leaves no orchestrator to name the default', async () => {
      writeUserConfig({ council_seats: SEATS })
      const { created, defaults } = await registerWithHooks({
        hookRejects: true,
      })
      expect(created).not.toContain('orchestrator')
      expect(defaults).toEqual([])
    })

    test('with the guard registered the orchestrator is created and named the default', async () => {
      writeUserConfig({ council_seats: SEATS })
      const { created, defaults } = await registerWithHooks()
      expect(created).toContain('orchestrator')
      expect(defaults).toEqual(['orchestrator'])
    })

    test('the guard failure is reported once and names the withheld agents, seats included', async () => {
      writeUserConfig({ council_seats: SEATS })
      await registerWithHooks({ hookRejects: true })

      const messages = errorMessages().filter((m) => m.includes('tool guard'))
      expect(messages).toHaveLength(1)
      for (const name of [...PROTECTED, ...NO_DISPATCH, 'orchestrator']) {
        expect(messages[0]).toContain(name)
      }
      expect(messages[0]).toContain('hook registry unavailable')
    })

    test('a guard that cannot register, with every guarded agent disabled, leaves the rest alone', async () => {
      writeUserConfig({
        disabled_agents: [
          'orchestrator',
          'explorer',
          'oracle',
          'designer',
          'fixer',
          'councillor',
        ],
      })
      const { created } = await registerWithHooks({ hookRejects: true })
      expect(created).toEqual([FIXTURE_WORKFLOW_AGENT])
    })

    test('an oracle another plugin already defined is left exactly as it was and reported as a clash', async () => {
      writeUserConfig({})
      const foreign = {
        ...skeleton('oracle'),
        system: 'FOREIGN-PROMPT',
        mode: 'all' as const,
        model: { providerID: 'openai', id: 'gpt-5' },
      }
      const editor = createHostEditor([foreign])
      const fake = createFakeContext(projectDir)
      await setupOpenCodeV2(fake.ctx, deps({ packageRoot: fixtureRoot }))
      const edit = Object.assign(editor, { default: () => {} })
      for (const transform of fake.transforms as unknown as ((
        e: typeof edit,
      ) => unknown)[]) {
        transform(edit)
      }

      expect(editor.agents.get('oracle')).toEqual(foreign)
      const messages = errorMessages().filter((m) => m.includes('"oracle"'))
      expect(messages).toHaveLength(1)
      expect(messages[0]).toContain('skipping the bundled agent')
    })
  })
})

describe('diagnostics kept for the TUI and pulled over the plugin RPC', () => {
  interface Registration {
    definition: { id: string }
    handlers: {
      diagnostics: (input: null) => Promise<V2DiagnosticsSnapshot>
    }
    emitted: unknown[][]
  }

  /** A host context whose RPC registry keeps what was registered. */
  function rpcContext(
    directory: string | undefined,
    options: {
      register?: () => Promise<unknown>
      emit?: () => Promise<void>
    } = {},
  ) {
    const fake = createFakeContext(directory)
    const registrations: Registration[] = []
    const promptHooks: ((event: unknown) => unknown)[] = []
    const host = fake.ctx as unknown as Record<string, unknown>
    host.session = {
      async hook(name: string, callback: (event: unknown) => unknown) {
        if (name === 'prompt') promptHooks.push(callback)
      },
      async get() {
        return {}
      },
      instructions: {
        entry: {
          async put() {
            throw new Error('store is down')
          },
        },
      },
    }
    host.rpc = {
      register:
        options.register ??
        (async (
          definition: Registration['definition'],
          handlers: Registration['handlers'],
        ) => {
          const registration: Registration = {
            definition,
            handlers,
            emitted: [],
          }
          registrations.push(registration)
          return {
            events: {
              emit: (name: string, data: unknown) => {
                registration.emitted.push([name, data])
                return options.emit?.() ?? Promise.resolve()
              },
            },
          }
        }),
    }
    const pull = async (): Promise<V2DiagnosticsSnapshot> => {
      const registration = registrations.at(-1)
      if (registration === undefined) throw new Error('nothing registered')
      return registration.handlers.diagnostics(null)
    }
    return { ...fake, registrations, promptHooks, pull }
  }

  const noInstallers = {
    agents: () => {},
    skills: () => {},
    skillAccess: () => {},
    search: () => {},
    childControl: () => {},
    sketcher: () => {},
    commands: () => {},
    bootstrap: () => {},
    toolGuard: () => {},
  } as const

  test('a diagnostic raised during setup is on standard error and in the pull, as a line and a notice', async () => {
    writeProjectConfig({ council_seats: { a: { model: 'a/b' } } })
    const host = rpcContext(projectDir)

    await setupOpenCodeV2(host.ctx, deps({ installers: noInstallers }))

    const printed = warnSpy.mock.calls.map((call) => String(call[0]))
    expect(printed).toHaveLength(1)
    const pulled = await host.pull()
    expect(pulled.lines.map((entry) => entry.line)).toEqual(printed)
    expect(pulled.notices).toEqual([
      {
        key: expect.any(String),
        seq: 1,
        noticeClass: 'fixable',
        line: printed[0] as string,
      },
    ])
    expect(pulled.location).toEqual({ directory: projectDir })
    expect(pulled.epoch).not.toBe('')
  })

  test('a changed event with no line is emitted as lines are added', async () => {
    const host = rpcContext(projectDir)
    await setupOpenCodeV2(
      host.ctx,
      deps({
        installers: {
          ...noInstallers,
          skills: ({ report }) => {
            report('later', diagnosticNotice('fixable', 'kind', 'subject'))
          },
        },
      }),
    )

    expect(host.registrations[0]?.emitted).toEqual([['changed', {}]])
  })

  test('a failing installer is a degraded notice naming the feature, once for five errors', async () => {
    const host = rpcContext(projectDir)
    await setupOpenCodeV2(
      host.ctx,
      deps({
        installers: {
          ...noInstallers,
          skills: () => {
            throw new Error('boom 1')
          },
          commands: ({ guard }) => {
            for (let attempt = 2; attempt <= 5; attempt++) {
              guard.sync('skills installer', 'degraded', () => {
                throw new Error(`boom ${attempt}`)
              })()
            }
          },
        },
      }),
    )

    const pulled = await host.pull()
    expect(pulled.lines).toHaveLength(5)
    expect(pulled.notices).toEqual([
      {
        key: expect.any(String),
        seq: 1,
        noticeClass: 'degraded',
        line: 'systematic: skills installer failed: boom 1',
      },
    ])
  })

  test('a none diagnostic is a line and not a notice', async () => {
    const host = rpcContext(projectDir)
    await setupOpenCodeV2(
      host.ctx,
      deps({
        installers: {
          ...noInstallers,
          commands: ({ report }) => {
            report('seen already', diagnosticNotice('none', 'kind', 'subject'))
          },
        },
      }),
    )

    const pulled = await host.pull()
    expect(pulled.lines).toHaveLength(1)
    expect(pulled.notices).toEqual([])
  })

  test('each location pulls only its own diagnostics', async () => {
    const other = path.join(tempRoot, 'other')
    fs.mkdirSync(other)
    const first = rpcContext(projectDir)
    const second = rpcContext(other)
    await setupOpenCodeV2(
      first.ctx,
      deps({
        installers: {
          ...noInstallers,
          skills: ({ report }) => {
            report('only here', diagnosticNotice('fixable', 'kind', 'subject'))
          },
        },
      }),
    )
    await setupOpenCodeV2(second.ctx, deps({ installers: noInstallers }))

    expect((await first.pull()).lines).toHaveLength(1)
    expect((await second.pull()).lines).toEqual([])
    expect((await second.pull()).location).toEqual({ directory: other })
  })

  test('the RPC is registered before the asset plan, so "nothing installs" can be pulled', async () => {
    const brokenRoot = path.join(tempRoot, 'broken-package')
    fs.mkdirSync(path.join(brokenRoot, 'skills'), { recursive: true })
    fs.writeFileSync(path.join(brokenRoot, 'agents'), 'not a directory')
    const host = rpcContext(projectDir)

    await setupOpenCodeV2(host.ctx, deps({ packageRoot: brokenRoot }))

    const pulled = await host.pull()
    expect(pulled.notices).toHaveLength(1)
    expect(pulled.notices[0]?.noticeClass).toBe('degraded')
    expect(pulled.notices[0]?.line).toContain('asset plan could not be built')
  })

  test.each([
    [
      'throws',
      () => {
        throw new Error('no rpc')
      },
    ],
    ['rejects', () => Promise.reject(new Error('no rpc'))],
  ])(
    'a register that %s leaves setup and standard error as they were',
    async (_name, register) => {
      const host = rpcContext(projectDir, {
        register: register as () => Promise<unknown>,
      })
      const installed: string[] = []

      await setupOpenCodeV2(
        host.ctx,
        deps({
          installers: {
            ...noInstallers,
            skills: ({ report }) => {
              installed.push('skills')
              report('still printed', diagnosticNotice('fixable', 'k', 's'))
            },
          },
        }),
      )

      expect(installed).toEqual(['skills'])
      expect(errorMessages()).toEqual(['systematic: still printed'])
    },
  )

  test('a host with no rpc domain sets up as before', async () => {
    const fake = createFakeContext(undefined)

    await setupOpenCodeV2(fake.ctx, deps({ installers: noInstallers }))

    expect(errorMessages()).toHaveLength(1)
    expect(errorMessages()[0]).toContain('project directory')
  })

  test('a register that never settles does not hold up setup', async () => {
    const host = rpcContext(projectDir, {
      register: () => new Promise(() => {}),
    })
    const installed: string[] = []

    await setupOpenCodeV2(
      host.ctx,
      deps({
        rpcDeadlineMs: 20,
        installers: {
          ...noInstallers,
          skills: () => {
            installed.push('skills')
          },
        },
      }),
    )

    expect(installed).toEqual(['skills'])
  })

  test.each([
    [
      'throws',
      () => {
        throw new Error('emit broke')
      },
    ],
    ['rejects', () => Promise.reject(new Error('emit broke'))],
    ['never settles', () => new Promise<void>(() => {})],
  ])(
    'an event emit that %s inside a request hook changes nothing',
    async (_name, emit) => {
      const host = rpcContext(projectDir, { emit: emit as () => Promise<void> })
      await setupOpenCodeV2(
        host.ctx,
        deps({
          installers: {
            ...noInstallers,
            bootstrap: installBootstrap,
          },
        }),
      )

      const [prompt] = host.promptHooks
      await expect(
        prompt?.({ sessionID: 'ses_1' }) as Promise<unknown>,
      ).resolves.toBeUndefined()

      expect(errorMessages()).toEqual([
        'systematic: bootstrap could not be put for a session: store is down',
      ])
      expect((await host.pull()).notices).toMatchObject([
        {
          noticeClass: 'degraded',
          toast: 'The Systematic bootstrap was not applied to a session.',
        },
      ])
    },
  )

  test('a reporter that throws inside the safe guard leaves the guard silent', async () => {
    const guard = createSafeGuard(() => {
      throw new Error('reporter broke')
    })

    expect(
      guard.sync('x', 'degraded', () => {
        throw new Error('boom')
      })(),
    ).toBeUndefined()
    await expect(
      guard.async('y', 'none', async () => {
        throw new Error('boom')
      })(),
    ).resolves.toBeUndefined()
  })
})
