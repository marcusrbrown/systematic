import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { applyBootstrapContent } from '../../src/lib/bootstrap.js'

const SRC_DIR = path.resolve(import.meta.dirname, '../../src')
const ROOT_DIR = path.resolve(import.meta.dirname, '../..')

/** Narrows an optional `Hooks` member (e.g. `tool`) that the plugin always registers. */
function expectDefined<T>(value: T | undefined, message: string): T {
  if (value === undefined) {
    throw new Error(message)
  }
  return value
}

describe('plugin loading', () => {
  test('plugin file exists at src/index.ts', () => {
    const pluginPath = path.join(SRC_DIR, 'index.ts')
    expect(fs.existsSync(pluginPath)).toBe(true)
  })

  test('cli file exists at src/cli.ts', () => {
    const cliPath = path.join(SRC_DIR, 'cli.ts')
    expect(fs.existsSync(cliPath)).toBe(true)
  })

  test('plugin module loads', async () => {
    const pluginPath = path.join(SRC_DIR, 'index.ts')
    const pluginModule = await import(pathToFileURL(pluginPath).href)
    expect(pluginModule.default).toBeDefined()
    expect(pluginModule.SystematicPlugin).toBeUndefined()
  })

  test('the default export is a plugin object with an id, setup and server', async () => {
    const pluginPath = path.join(SRC_DIR, 'index.ts')
    const pluginModule = (await import(
      pathToFileURL(pluginPath).href
    )) as Record<string, unknown>
    expect(Object.keys(pluginModule)).toEqual(['default'])
    const plugin = pluginModule.default as Record<string, unknown>
    expect(typeof plugin).toBe('object')
    expect(plugin.id).toBe('systematic')
    expect(typeof plugin.setup).toBe('function')
    expect(typeof plugin.server).toBe('function')
  })

  test('setup returns without touching the context a v1 host passes it', async () => {
    const pluginPath = path.join(SRC_DIR, 'index.ts')
    const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
      default: { setup: (ctx: object) => unknown }
    }
    const touched: string[] = []
    const domain = (name: string) =>
      new Proxy(
        {},
        {
          get(_target, property) {
            touched.push(`${name}.${String(property)}`)
            return undefined
          },
        },
      )
    // The reduced bridge a v1 host hands to `setup`: no `location`, no `session`.
    const v1Bridge = Object.fromEntries(
      [
        'options',
        'agent',
        'aisdk',
        'catalog',
        'command',
        'integration',
        'plugin',
        'reference',
        'skill',
      ].map((name) => [name, domain(name)]),
    )
    const keysBefore = Object.keys(v1Bridge)

    const result = await pluginModule.default.setup(v1Bridge)

    expect(result).toBeUndefined()
    expect(touched).toEqual([])
    expect(Object.keys(v1Bridge)).toEqual(keysBefore)
  })

  test('plugin snapshots bootstrap content at init instead of re-reading files per transform', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-plugin-'))
    const opencodeDir = path.join(tempDir, '.opencode')
    const bootstrapPath = path.join(tempDir, 'bootstrap.md')
    const configPath = path.join(opencodeDir, 'systematic.json')

    fs.mkdirSync(opencodeDir, { recursive: true })
    fs.writeFileSync(bootstrapPath, 'INITIAL bootstrap content')
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        bootstrap: {
          enabled: true,
          file: bootstrapPath,
        },
      }),
    )

    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: {
            client: { app: { log: (entry: unknown) => Promise<void> } }
            directory: string
          }) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }

      const plugin = await pluginModule.default.server({
        client: {
          app: {
            log: async () => {},
          },
        },
        directory: tempDir,
      })

      fs.writeFileSync(bootstrapPath, 'UPDATED bootstrap content')

      const output = { system: ['Existing system prompt'] }
      await plugin['experimental.chat.system.transform']({}, output)

      expect(output.system).toEqual([
        'Existing system prompt\n\nINITIAL bootstrap content',
      ])
      expect(output.system[0]).not.toContain('UPDATED bootstrap content')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('loads bootstrap config from systematic.jsonc with comments', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-plugin-'))
    const opencodeDir = path.join(tempDir, '.opencode')
    const bootstrapPath = path.join(tempDir, 'bootstrap.md')
    const configPath = path.join(opencodeDir, 'systematic.jsonc')

    fs.mkdirSync(opencodeDir, { recursive: true })
    fs.writeFileSync(bootstrapPath, 'JSONC bootstrap content')
    fs.writeFileSync(
      configPath,
      '{\n  // Bootstrap via JSONC\n  "bootstrap": {\n    "enabled": true,\n    "file": "' +
        bootstrapPath.replace(/\\/g, '\\\\') +
        '"\n  }\n}\n',
    )

    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: {
            client: { app: { log: (entry: unknown) => Promise<void> } }
            directory: string
          }) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }

      const plugin = await pluginModule.default.server({
        client: {
          app: {
            log: async () => {},
          },
        },
        directory: tempDir,
      })

      const output = { system: ['Existing system prompt'] }
      await plugin['experimental.chat.system.transform']({}, output)

      expect(output.system).toEqual([
        'Existing system prompt\n\nJSONC bootstrap content',
      ])
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('CI smoke test validates the workflow plugin export contract', () => {
    const workflowPath = path.join(ROOT_DIR, '.github/workflows/main.yaml')
    const workflow = fs.readFileSync(workflowPath, 'utf8')

    expect(workflow).toContain('const systematicPlugin = m.default;')
    expect(workflow).toContain("typeof systematicPlugin.id !== 'string'")
    expect(workflow).toContain("typeof systematicPlugin.setup !== 'function'")
    expect(workflow).toContain('await systematicPlugin.server({')
    expect(workflow).not.toContain('pluginFactory')
    expect(workflow).not.toContain('m.SystematicPlugin')
  })

  test('package exposes distinct registry validation and drift commands', () => {
    const packageJsonPath = path.join(ROOT_DIR, 'package.json')
    const packageJson = JSON.parse(
      fs.readFileSync(packageJsonPath, 'utf8'),
    ) as {
      scripts?: Record<string, string>
    }

    expect(packageJson.scripts?.['registry:validate']).toBe(
      'bun scripts/build-registry.ts --validate-only',
    )
    expect(packageJson.scripts?.['registry:drift']).toBe(
      'bun scripts/generate-registry.ts --check',
    )
  })

  test('cli runs under Bun', async () => {
    const cliPath = path.join(SRC_DIR, 'cli.ts')
    const result = Bun.spawnSync(['bun', cliPath, '--help'])
    expect(result.exitCode).toBe(0)
  })

  test('duplicate factory invocations return real hooks without warnings', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-singleton-'),
    )
    const opencodeDir = path.join(tempDir, '.opencode')
    fs.mkdirSync(opencodeDir, { recursive: true })

    const warnings: string[] = []
    const originalWarn = console.warn
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(' '))
    }

    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: {
            client: { app: { log: (entry: unknown) => Promise<void> } }
            directory: string
          }) => Promise<Record<string, unknown>>
        }
      }

      const input = {
        client: {
          app: {
            log: async () => {},
          },
        },
        directory: tempDir,
      }

      const hooks1 = await pluginModule.default.server(input)
      const hooks2 = await pluginModule.default.server(input)
      const hooks3 = await pluginModule.default.server(input)

      // All invocations — including duplicates — get the real hook surface
      // (config + tool + transform). The singleton returns cached real hooks
      // instead of an empty object, so the OpenCode host never sees a stale
      // registration surface from duplicate config sources.
      for (const hooks of [hooks1, hooks2, hooks3]) {
        expect(hooks.tool).toBeDefined()
        expect(hooks.config).toBeDefined()
        expect(hooks['experimental.chat.system.transform']).toBeDefined()
      }

      // No duplicate warnings are emitted.
      const duplicateWarnings = warnings.filter((w) =>
        w.includes('duplicate factory invocation'),
      )
      expect(duplicateWarnings.length).toBe(0)
    } finally {
      console.warn = originalWarn
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('registered plugin surface', () => {
  async function loadSurface(): Promise<Record<string, unknown>> {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-surface-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: { server: (args: object) => Promise<Record<string, unknown>> }
      }
      const hooks = await pluginModule.default.server({
        client: { app: { log: async () => {} } },
        directory: tempDir,
      })
      // The child-control tools and the resume hook join the surface when the
      // host's config callback has run and the plan emitted the orchestrator.
      await (hooks.config as (config: unknown) => Promise<void>)({})
      return hooks
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }

  test('the plugin registers exactly the skill, search and child-control tools', async () => {
    const hooks = await loadSurface()

    expect(Object.keys(hooks.tool as Record<string, unknown>)).toEqual([
      'systematic_skill',
      'systematic_search',
      'systematic_task_message',
      'systematic_task_status',
      'systematic_task_cancel',
    ])
  })

  test('the plugin registers exactly the config, tool, before, after, messages transform and system transform hooks', async () => {
    const hooks = await loadSurface()

    // Written out because the plugin entry keeps its hook inventory private;
    // the content-integrity gate keeps that inventory and the docs in step.
    expect(Object.keys(hooks).sort()).toEqual([
      'config',
      'experimental.chat.messages.transform',
      'experimental.chat.system.transform',
      'tool',
      'tool.execute.after',
      'tool.execute.before',
    ])
  })
})

describe('bundled content', () => {
  test('skills directory exists at top level', () => {
    expect(fs.existsSync(path.join(ROOT_DIR, 'skills'))).toBe(true)
  })

  test('agents directory exists at top level', () => {
    expect(fs.existsSync(path.join(ROOT_DIR, 'agents'))).toBe(true)
  })

  test('commands directory removed (commands converted to skills)', () => {
    expect(fs.existsSync(path.join(ROOT_DIR, 'commands'))).toBe(false)
  })

  test('bundled skills have valid structure', () => {
    const skillsDir = path.join(ROOT_DIR, 'skills')
    const skillDirs = fs.readdirSync(skillsDir).filter((f) => {
      const fullPath = path.join(skillsDir, f)
      return (
        fs.statSync(fullPath).isDirectory() &&
        fs.existsSync(path.join(fullPath, 'SKILL.md'))
      )
    })

    expect(skillDirs.length).toBeGreaterThan(0)

    for (const skillName of skillDirs) {
      const skillPath = path.join(skillsDir, skillName, 'SKILL.md')
      expect(fs.existsSync(skillPath)).toBe(true)
    }
  })

  test('bundled agents have valid structure', () => {
    const agentsDir = path.join(ROOT_DIR, 'agents')
    const reviewDir = path.join(agentsDir, 'review')
    const agentFiles = fs
      .readdirSync(reviewDir)
      .filter((f) => f.endsWith('.md'))

    expect(agentFiles.length).toBeGreaterThan(0)
  })

  test('bundled skills cover former commands', () => {
    const skillsDir = path.join(ROOT_DIR, 'skills')
    const skillDirs = fs.readdirSync(skillsDir).filter((f) => {
      const stat = fs.statSync(path.join(skillsDir, f))
      return stat.isDirectory()
    })
    expect(skillDirs.length).toBeGreaterThan(0)
    expect(skillDirs).toContain('ce-brainstorm')
    expect(skillDirs).toContain('ce-plan')
    expect(skillDirs).toContain('ce-review')
    expect(skillDirs).toContain('ce-work')
    expect(skillDirs).toContain('ce-compound')
  })
})

describe('CLI functionality', () => {
  const CLI_PATH = path.join(SRC_DIR, 'cli.ts')

  test('cli --help returns usage info', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, '--help'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('systematic')
    expect(output).toContain('list')
    expect(output).toContain('config')
  })

  test('cli convert falls through to unknown-command handling', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'convert', 'agent', 'x'])
    const stderr = result.stderr.toString()
    expect(result.exitCode).toBe(1)
    expect(stderr).toContain('Unknown command: convert')
  })

  test('cli --version returns version', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, '--version'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toMatch(/systematic v\d+\.\d+\.\d+/)
  })

  test('cli list skills shows bundled skills', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'list', 'skills'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('ce:brainstorm')
  })

  test('cli list agents shows bundled agents', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'list', 'agents'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('architecture-strategist')
  })

  test('cli list commands exits successfully with empty result', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'list', 'commands'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('No commands found')
  })

  test('cli config path shows paths', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'config', 'path'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('User:')
    expect(output).toContain('Project:')
  })
})

describe('per-invocation plugin registration', () => {
  const makeInput = (
    tempDir: string,
    logSpy?: (entry: unknown) => Promise<void>,
  ) => ({
    client: {
      app: {
        log: logSpy ?? (async () => {}),
      },
    },
    directory: tempDir,
  })

  test('each SystematicPlugin call returns a distinct hooks object', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-per-init-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (
            args: ReturnType<typeof makeInput>,
          ) => Promise<Record<string, unknown>>
        }
      }
      const input = makeInput(tempDir)
      const result1 = await pluginModule.default.server(input)
      const result2 = await pluginModule.default.server(input)
      expect(result1).not.toBe(result2)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('each invocation returns distinct function references for every registered hook surface', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-per-init-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (
            args: ReturnType<typeof makeInput>,
          ) => Promise<
            Awaited<
              ReturnType<
                typeof import('../../src/lib/opencode-v1.js').createOpenCodeV1Hooks
              >
            >
          >
        }
      }
      const input = makeInput(tempDir)
      const result1 = await pluginModule.default.server(input)
      const result2 = await pluginModule.default.server(input)
      const tool1 = expectDefined(
        result1.tool,
        'Expected result1.tool to be defined',
      )
      const tool2 = expectDefined(
        result2.tool,
        'Expected result2.tool to be defined',
      )
      expect(tool1.systematic_skill).not.toBe(tool2.systematic_skill)
      expect(result1['tool.execute.after']).not.toBe(
        result2['tool.execute.after'],
      )
      expect(result1.config).not.toBe(result2.config)
      expect(result1['experimental.chat.system.transform']).not.toBe(
        result2['experimental.chat.system.transform'],
      )
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('two independent registrations leave exactly one bootstrap block in the system array', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-per-init-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: ReturnType<typeof makeInput>) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }
      const input = makeInput(tempDir)
      const plugin1 = await pluginModule.default.server(input)
      const plugin2 = await pluginModule.default.server(input)

      const output = { system: ['base system prompt'] }
      await plugin1['experimental.chat.system.transform'](
        { sessionID: 'plugin-session' },
        output,
      )
      await plugin2['experimental.chat.system.transform'](
        { sessionID: 'plugin-session' },
        output,
      )

      const joined = output.system.join('\n')
      expect((joined.match(/<SYSTEMATIC_WORKFLOWS>/g) ?? []).length).toBe(1)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('the default OpenCode system prompt names no workflow tool and carries no guard marker', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-no-guard-text-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: ReturnType<typeof makeInput>) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }
      const plugin = await pluginModule.default.server(makeInput(tempDir))

      const output = { system: ['base system prompt'] }
      await plugin['experimental.chat.system.transform'](
        { sessionID: 'no-guard-text-session' },
        output,
      )

      const joined = output.system.join('\n')
      // Control: the bootstrap is there, so the absence below is not vacuous.
      expect((joined.match(/<SYSTEMATIC_WORKFLOWS>/g) ?? []).length).toBe(1)
      expect(joined).not.toContain('systematic_workflow_')
      expect(joined).not.toContain('SYSTEMATIC_WORKFLOW_GUARD')
      expect(joined).not.toMatch(/workflow guard/i)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('each independent registration logs its own init message', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-per-init-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: ReturnType<typeof makeInput>) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }

      const logCalls: unknown[] = []
      const logSpy = async (entry: unknown) => {
        logCalls.push(entry)
      }

      const input = makeInput(tempDir, logSpy)
      const plugin1 = await pluginModule.default.server(input)
      const plugin2 = await pluginModule.default.server(input)

      const output1 = { system: ['base'] }
      const output2 = { system: ['base'] }
      await plugin1['experimental.chat.system.transform']({}, output1)
      await plugin2['experimental.chat.system.transform']({}, output2)

      const initLogs = logCalls.filter(
        (entry) =>
          typeof entry === 'object' &&
          entry !== null &&
          'body' in entry &&
          typeof (entry as { body: unknown }).body === 'object' &&
          (entry as { body: { message?: unknown } }).body !== null &&
          (entry as { body: { message?: unknown } }).body.message ===
            'Systematic plugin initialized',
      )
      expect(initLogs).toHaveLength(2)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('invoking one registration transform twice produces exactly one marker block per turn', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-per-init-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const pluginPath = path.join(SRC_DIR, 'index.ts')
      const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
        default: {
          server: (args: ReturnType<typeof makeInput>) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }
      const input = makeInput(tempDir)
      const plugin = await pluginModule.default.server(input)

      const output1 = { system: ['turn one base'] }
      await plugin['experimental.chat.system.transform']({}, output1)
      const count1 = (
        output1.system.join('\n').match(/<SYSTEMATIC_WORKFLOWS>/g) ?? []
      ).length
      expect(count1).toBe(1)

      const output2 = { system: ['turn two base'] }
      await plugin['experimental.chat.system.transform']({}, output2)
      const count2 = (
        output2.system.join('\n').match(/<SYSTEMATIC_WORKFLOWS>/g) ?? []
      ).length
      expect(count2).toBe(1)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('applyBootstrapContent marker-based idempotency', () => {
  const MARKER_OPEN = '<SYSTEMATIC_WORKFLOWS>'
  const MARKER_CLOSE = '</SYSTEMATIC_WORKFLOWS>'
  const wrap = (body: string) => `${MARKER_OPEN}${body}${MARKER_CLOSE}`

  test('pushes content as sole entry when system array is empty', () => {
    const output = { system: [] as string[] }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(1)
    expect(output.system[0]).toBe(wrap('NEW CONTENT'))
  })

  test('appends content to system[0] when no prior marker block exists', () => {
    const output = { system: ['existing system prompt'] }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(1)
    expect(output.system[0]).toBe(
      `existing system prompt\n\n${wrap('NEW CONTENT')}`,
    )
  })

  test('two system entries with no marker: bootstrap appended to system[0], system[1] unchanged', () => {
    const output = { system: ['slot 0 content', 'slot 1 content'] }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(2)
    expect(output.system[0]).toBe(`slot 0 content\n\n${wrap('NEW CONTENT')}`)
    expect(output.system[1]).toBe('slot 1 content')
  })

  /**
   * Regression pin for the `noUncheckedIndexedAccess` narrowing: an
   * `output.system` array that is non-empty but whose first entry is a
   * leading empty string must go through the "replace" branch (`first.length
   * > 0` is false), not the "array is empty" branch. These are genuinely
   * different code paths in `applyBootstrapContent` — `output.system.length
   * === 0` (push a new entry) vs. `first.length > 0` (join-vs-replace an
   * existing entry) — that a careless collapse of the two undefined/empty
   * checks into one could conflate. A leading blank entry must be replaced
   * outright, not joined with `\n\n`, which would leave a stray leading
   * blank line in the rendered system prompt.
   */
  test('replaces (not joins) a leading empty-string system[0] entry, and leaves system.length at 1', () => {
    const output = { system: [''] }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(1)
    expect(output.system[0]).toBe(wrap('NEW CONTENT'))
    expect(output.system[0]).not.toBe(`\n\n${wrap('NEW CONTENT')}`)
  })

  /**
   * `applyBootstrapContent` receives `output` from OpenCode's
   * `experimental.chat.system.transform` hook. If this function ever
   * reassigns `output.system` to a new array instead of mutating the
   * existing one in place, a caller holding the original reference (the
   * host) would silently stop seeing the injected bootstrap content — no
   * error, just missing `<SYSTEMATIC_WORKFLOWS>` content. Array identity is
   * part of this function's real contract with its caller, not an
   * implementation detail.
   */
  test('mutates output.system in place rather than replacing the array reference', () => {
    const output = { system: ['existing system prompt'] }
    const originalRef = output.system
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toBe(originalRef)
  })

  test('removes existing marker block from system[0] then appends current content', () => {
    const output = {
      system: [`existing prompt with ${wrap('OLD CONTENT')} embedded`],
    }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(1)
    const [result = ''] = output.system
    const openTagCount = (result.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    expect(openTagCount).toBe(1)
    expect(result).toContain('NEW CONTENT')
    expect(result).not.toContain('OLD CONTENT')
  })

  test('removes complete marker block from a non-first slot and appends current content to system[0]', () => {
    const output = {
      system: ['slot 0', `slot 1 with ${wrap('OLD CONTENT')}`, 'slot 2'],
    }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(3)
    // Block removed from slot 1
    expect(output.system[1]).not.toContain('OLD CONTENT')
    expect(output.system[1]).not.toContain(MARKER_OPEN)
    // Current content appended to slot 0
    expect(output.system[0]).toContain('NEW CONTENT')
    expect(output.system[0]).toContain(MARKER_OPEN)
    // slot 2 unchanged
    expect(output.system[2]).toBe('slot 2')
  })

  test('removes all complete blocks across all entries then appends one current block to system[0]', () => {
    const twoBlocks = `${wrap('A')}B${wrap('C')}`
    const output = { system: [twoBlocks, wrap('D')] }
    applyBootstrapContent(output, wrap('X'))
    // Both complete blocks in system[0] removed, block in system[1] removed
    const openTagCount = (
      output.system.join('\n').match(new RegExp(MARKER_OPEN, 'g')) ?? []
    ).length
    expect(openTagCount).toBe(1)
    expect(output.system[0]).toContain('X')
    expect(output.system[0]).not.toContain(wrap('A'))
    expect(output.system[0]).not.toContain(wrap('C'))
    expect(output.system[1]).not.toContain(wrap('D'))
    expect(output.system[1]).not.toContain(MARKER_OPEN)
  })

  test('fully replaces an entry that is only the marker block', () => {
    const output = { system: [wrap('A')] }
    applyBootstrapContent(output, wrap('B'))
    expect(output.system).toHaveLength(1)
    expect(output.system[0]).toBe(wrap('B'))
  })

  test('two sequential transform invocations leave exactly one marker block with content from the second call', () => {
    const output = { system: ['base system prompt'] }
    applyBootstrapContent(output, wrap('FIRST REGISTRATION'))
    applyBootstrapContent(output, wrap('SECOND REGISTRATION'))
    const joined = output.system.join('\n')
    const openTagCount = (joined.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    expect(openTagCount).toBe(1)
    expect(joined).toContain('SECOND REGISTRATION')
    expect(joined).not.toContain('FIRST REGISTRATION')
  })

  test('malformed open-only marker fragment is left untouched while current block is appended to system[0]', () => {
    const malformed = `${MARKER_OPEN} trailing content with no close`
    const output = { system: [malformed] }
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    // No complete block matched, so the fragment remains and content is appended
    expect(output.system).toHaveLength(1)
    expect(output.system[0]).toContain(MARKER_OPEN)
    expect(output.system[0]).toContain('trailing content with no close')
    expect(output.system[0]).toContain('NEW CONTENT')
    // Exactly one complete block (the appended one)
    const [slot0 = ''] = output.system
    const openTagCount = (slot0.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    const closeTagCount = (slot0.match(new RegExp(MARKER_CLOSE, 'g')) ?? [])
      .length
    expect(closeTagCount).toBe(1)
    // Two open tags: one from the malformed fragment, one from the appended block
    expect(openTagCount).toBe(2)
  })

  test('malformed open-only marker fragment survives sequential transforms', () => {
    const malformed = `${MARKER_OPEN} USER FRAGMENT KEEP`
    const output = { system: [malformed] }

    applyBootstrapContent(output, wrap('FIRST REGISTRATION'))
    applyBootstrapContent(output, wrap('SECOND REGISTRATION'))

    const [result = ''] = output.system
    expect(result).toContain(malformed)
    expect(result).toContain('SECOND REGISTRATION')
    expect(result).not.toContain('FIRST REGISTRATION')
    const closeTagCount = (result.match(new RegExp(MARKER_CLOSE, 'g')) ?? [])
      .length
    expect(closeTagCount).toBe(1)
  })

  test('removes nested complete blocks in a single call', () => {
    const nested = `${MARKER_OPEN}outer ${wrap('inner')} tail${MARKER_CLOSE}`
    const output = { system: [nested] }
    applyBootstrapContent(output, wrap('NEW'))

    const joined = output.system.join('\n')
    const openTagCount = (joined.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    expect(openTagCount).toBe(1)
    // Only the appended block remains
    expect(output.system[0]).toBe(wrap('NEW'))
  })

  test('nested block with surrounding content converges in one call', () => {
    const nested = `intro ${MARKER_OPEN}outer ${wrap('inner')} tail${MARKER_CLOSE} more`
    const output = { system: [nested] }
    applyBootstrapContent(output, wrap('NEW'))

    const joined = output.system.join('\n')
    const openTagCount = (joined.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    expect(openTagCount).toBe(1)
    // User text outside the outermost block survives
    expect(output.system[0]).toContain('intro')
    expect(output.system[0]).toContain('more')
    // Text inside the outermost block is removed with it
    expect(output.system[0]).not.toContain('outer')
    expect(output.system[0]).not.toContain('tail')
  })

  test('two levels of nesting converge in one call', () => {
    const nested = `${MARKER_OPEN}${MARKER_OPEN}${wrap('deep')}${MARKER_CLOSE}${MARKER_CLOSE}`
    const output = { system: [nested] }
    applyBootstrapContent(output, wrap('NEW'))

    const joined = output.system.join('\n')
    const openTagCount = (joined.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    expect(openTagCount).toBe(1)
    expect(output.system[0]).toBe(wrap('NEW'))
  })

  test('malformed open-only fragment survives even when nesting is also present', () => {
    // No outer close tag — the outer open is an orphan fragment that should
    // survive, while the complete inner block is removed.
    const mixed = `${MARKER_OPEN}keep me ${wrap('inner')}`
    const output = { system: [mixed] }
    applyBootstrapContent(output, wrap('NEW'))

    // The fragment open tag survives (no matching close for outermost)
    expect(output.system[0]).toContain(MARKER_OPEN)
    expect(output.system[0]).toContain('keep me')
    // The appended block exists
    expect(output.system[0]).toContain('NEW')
    // The inner block is removed — only fragment + appended block remain
    const [slot0 = ''] = output.system
    const openTagCount = (slot0.match(new RegExp(MARKER_OPEN, 'g')) ?? [])
      .length
    expect(openTagCount).toBe(2)
    const closeTagCount = (slot0.match(new RegExp(MARKER_CLOSE, 'g')) ?? [])
      .length
    expect(closeTagCount).toBe(1)
  })

  test('malformed open-only fragment survives sequential transforms when nesting preceeded it', () => {
    // No outer close tag — the outer open is an orphan that should survive
    // across sequential transforms.
    const mixed = `${MARKER_OPEN}keep me ${wrap('first')}`
    const output = { system: [mixed] }

    applyBootstrapContent(output, wrap('FIRST'))
    applyBootstrapContent(output, wrap('SECOND'))

    // Fragment still survives after second transform
    expect(output.system[0]).toContain('keep me')
    expect(output.system[0]).toContain('SECOND')
    expect(output.system[0]).not.toContain('FIRST')
    // One complete block (the appended second one)
    const [slot0 = ''] = output.system
    const closeTagCount = (slot0.match(new RegExp(MARKER_CLOSE, 'g')) ?? [])
      .length
    expect(closeTagCount).toBe(1)
  })

  test('scales linearly on malicious input with many opening markers and no closing tag', () => {
    // Regression: the prior regex (/<SYSTEMATIC_WORKFLOWS>[\s\S]*?<\/SYSTEMATIC_WORKFLOWS>/)
    // was quadratic on inputs that repeat the opening marker with no closing
    // tag. The linear-scan helper is not.
    //
    // The guard compares the helper against its own run at two input sizes, so
    // it carries no absolute time bound. An 8x larger input costs at most ~8x
    // for a linear helper and ~64x for a quadratic one; the 20x ceiling sits
    // between them. Best-of-N timings drop scheduler and GC spikes.
    //
    // Measured on Apple M1 Pro, bun 1.4.5 (applyBootstrapContent, best of 3):
    //   n=1000 -> 0.09 ms, n=8000 -> 0.10 ms   (ratio ~1.2)
    // Pre-fix regex on the same inputs:
    //   n=1000 -> 8.8 ms,  n=8000 -> 543 ms     (ratio ~62)
    // At n=20000 the fixed helper takes 0.14 ms and the pre-fix regex 3373 ms
    // (~24000x). Sizes stay small so a regression fails fast instead of hanging.
    const SMALL = 1000
    const LARGE = 8000
    const REPS = 3
    const MAX_RATIO = 20

    const buildOutput = (openingCount: number) => ({
      system: [
        `${MARKER_OPEN.repeat(openingCount)} trailing content with no close`,
      ],
    })
    const bestOfMs = (openingCount: number): number => {
      let best = Number.POSITIVE_INFINITY
      for (let i = 0; i < REPS; i++) {
        const output = buildOutput(openingCount)
        const startedAt = performance.now()
        applyBootstrapContent(output, wrap('NEW CONTENT'))
        best = Math.min(best, performance.now() - startedAt)
      }
      return best
    }

    const smallMs = bestOfMs(SMALL)
    const largeMs = bestOfMs(LARGE)
    // Clamp the denominator so a sub-timer-resolution small run cannot turn
    // the ratio into a division by (near) zero.
    expect(largeMs / Math.max(smallMs, 0.01)).toBeLessThan(MAX_RATIO)

    // No marker block matched (no closing tag), so content is appended.
    const output = buildOutput(LARGE)
    applyBootstrapContent(output, wrap('NEW CONTENT'))
    expect(output.system).toHaveLength(1)
    expect(output.system[0]).toContain('NEW CONTENT')
    expect(output.system[0]).toContain(MARKER_OPEN.repeat(LARGE))
  })
})

describe('skill tool output restoration wiring', () => {
  interface SkillExecuteContext {
    sessionID: string
    callID: string
    ask: (input: unknown) => Promise<void>
    metadata: (input: unknown) => void
  }

  interface RestorationTestHooks {
    tool: {
      systematic_skill: {
        execute: (
          args: { name: string; arguments?: string },
          context: SkillExecuteContext,
        ) => Promise<unknown>
      }
    }
    config: (input: unknown) => Promise<void>
    'tool.execute.after': (input: unknown, output: unknown) => Promise<void>
  }

  const makeInput = (tempDir: string) => ({
    client: {
      app: {
        log: async () => {},
      },
    },
    directory: tempDir,
  })

  async function loadHooks(tempDir: string): Promise<RestorationTestHooks> {
    const pluginPath = path.join(SRC_DIR, 'index.ts')
    const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
      default: {
        server: (
          args: ReturnType<typeof makeInput>,
        ) => Promise<RestorationTestHooks>
      }
    }
    return pluginModule.default.server(makeInput(tempDir))
  }

  function asString(result: unknown): string {
    if (typeof result !== 'string') {
      throw new Error('Expected the skill tool to return a string result')
    }
    return result
  }

  test('tool.execute.after restores the full skill output for a truncated result', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-restore-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const hooks = await loadHooks(tempDir)

      const context: SkillExecuteContext = {
        sessionID: 'restore-session',
        callID: 'restore-call',
        ask: async () => {},
        metadata: () => {},
      }

      const fullResult = asString(
        await hooks.tool.systematic_skill.execute({ name: 'ce:work' }, context),
      )

      const preview = fullResult.slice(0, 200)
      const output = {
        output: `${preview}\n\n...123 bytes truncated...\n\nRe-run with a narrower scope.`,
        metadata: { truncated: true, outputPath: '/tmp/x' },
      }

      await hooks['tool.execute.after'](
        {
          tool: 'systematic_skill',
          sessionID: 'restore-session',
          callID: 'restore-call',
          args: { name: 'ce:work' },
        },
        output,
      )

      expect(output.output).toBe(fullResult)
      expect(output.metadata.truncated).toBe(false)
      expect(output.metadata).not.toHaveProperty('outputPath')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('a user-set tool_output.max_bytes config suppresses restoration', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-restore-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const hooks = await loadHooks(tempDir)
      await hooks.config({ tool_output: { max_bytes: 1000 } })

      const context: SkillExecuteContext = {
        sessionID: 's',
        callID: 'c',
        ask: async () => {},
        metadata: () => {},
      }
      const fullResult = asString(
        await hooks.tool.systematic_skill.execute({ name: 'ce:work' }, context),
      )
      const output = {
        output: `${fullResult.slice(0, 50)}\n\n...5 bytes truncated...\n\nhint`,
        metadata: { truncated: true, outputPath: '/tmp/x' },
      }

      await hooks['tool.execute.after'](
        {
          tool: 'systematic_skill',
          sessionID: 's',
          callID: 'c',
          args: { name: 'ce:work' },
        },
        output,
      )

      expect(output.output).not.toBe(fullResult)
      expect(output.metadata.truncated).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('a later config call without an output limit re-enables restoration', async () => {
    // userOutputLimitSet must be recomputed on every config call, not just
    // ever flipped on: a subsequent reload without tool_output limits must
    // restore truncated output again.
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-restore-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const hooks = await loadHooks(tempDir)
      await hooks.config({ tool_output: { max_bytes: 1000 } })
      await hooks.config({})

      const context: SkillExecuteContext = {
        sessionID: 's',
        callID: 'c',
        ask: async () => {},
        metadata: () => {},
      }
      const fullResult = asString(
        await hooks.tool.systematic_skill.execute({ name: 'ce:work' }, context),
      )
      const output = {
        output: `${fullResult.slice(0, 50)}\n\n...5 bytes truncated...\n\nhint`,
        metadata: { truncated: true, outputPath: '/tmp/x' },
      }

      await hooks['tool.execute.after'](
        {
          tool: 'systematic_skill',
          sessionID: 's',
          callID: 'c',
          args: { name: 'ce:work' },
        },
        output,
      )

      expect(output.output).toBe(fullResult)
      expect(output.metadata.truncated).toBe(false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('a user-set tool_output.max_lines config suppresses restoration', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-restore-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const hooks = await loadHooks(tempDir)
      await hooks.config({ tool_output: { max_lines: 10 } })

      const context: SkillExecuteContext = {
        sessionID: 's',
        callID: 'c',
        ask: async () => {},
        metadata: () => {},
      }
      const fullResult = asString(
        await hooks.tool.systematic_skill.execute({ name: 'ce:work' }, context),
      )
      const output = {
        output: `${fullResult.slice(0, 50)}\n\n...5 lines truncated...\n\nhint`,
        metadata: { truncated: true, outputPath: '/tmp/x' },
      }

      await hooks['tool.execute.after'](
        {
          tool: 'systematic_skill',
          sessionID: 's',
          callID: 'c',
          args: { name: 'ce:work' },
        },
        output,
      )

      expect(output.output).not.toBe(fullResult)
      expect(output.metadata.truncated).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('an empty tool_output config object still allows restoration', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-restore-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const hooks = await loadHooks(tempDir)
      await hooks.config({ tool_output: {} })

      const context: SkillExecuteContext = {
        sessionID: 's',
        callID: 'c',
        ask: async () => {},
        metadata: () => {},
      }
      const fullResult = asString(
        await hooks.tool.systematic_skill.execute({ name: 'ce:work' }, context),
      )
      const output = {
        output: `${fullResult.slice(0, 50)}\n\n...5 bytes truncated...\n\nhint`,
        metadata: { truncated: true, outputPath: '/tmp/x' },
      }

      await hooks['tool.execute.after'](
        {
          tool: 'systematic_skill',
          sessionID: 's',
          callID: 'c',
          args: { name: 'ce:work' },
        },
        output,
      )

      expect(output.output).toBe(fullResult)
      expect(output.metadata.truncated).toBe(false)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('the wrapped config hook still applies the real bundled agent and command mutations', async () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-restore-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      const hooks = await loadHooks(tempDir)
      const config: Record<string, unknown> = {}
      await hooks.config(config)

      const agent = config.agent
      const command = config.command
      expect(
        Object.keys(agent && typeof agent === 'object' ? agent : {}).length,
      ).toBeGreaterThan(0)
      expect(
        Object.keys(command && typeof command === 'object' ? command : {})
          .length,
      ).toBeGreaterThan(0)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

// Fixture git commands run with no inherited `GIT_*` variables, so a hook or
// runner that sets GIT_DIR or GIT_WORK_TREE cannot point them at another
// repository, and with no global or system config. The identity comes from
// `-c`, so nothing is written to any config file.
describe('fixture git isolation', () => {
  const FIXTURE_SETUP_DIR_ENV = 'SYSTEMATIC_TEST_FIXTURE_SETUP_DIR'
  const FIXTURE_SETUP_TEST = 'fixture git setup in a subprocess'

  /** The environment a git command sees with every `GIT_*` variable removed. */
  function withoutGitEnv(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          !entry[0].startsWith('GIT_') && entry[1] !== undefined,
      ),
    )
  }

  function run(cwd: string, args: readonly string[]): void {
    const result = Bun.spawnSync(
      [
        'git',
        '-c',
        'user.name=Guard Off',
        '-c',
        'user.email=guard-off@example.invalid',
        ...args,
      ],
      {
        cwd,
        env: {
          ...withoutGitEnv(),
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
    )
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed`)
  }

  /** Initializes a repository with one commit. */
  function initFixtureRepo(project: string): void {
    run(project, ['init', '--quiet'])
    run(project, ['commit', '--quiet', '--allow-empty', '-m', 'initial'])
  }

  // Runs only in the subprocess the test below starts, with GIT_DIR and
  // GIT_WORK_TREE in its starting environment. Skipped in a normal run.
  test.skipIf(process.env[FIXTURE_SETUP_DIR_ENV] === undefined)(
    FIXTURE_SETUP_TEST,
    () => {
      const project = process.env[FIXTURE_SETUP_DIR_ENV]
      if (!project) throw new Error(`${FIXTURE_SETUP_DIR_ENV} is not set`)
      initFixtureRepo(project)
    },
  )

  test('fixture git setup leaves a repository named by GIT_DIR and GIT_WORK_TREE untouched', () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-git-isolation-'),
    )
    try {
      const sentinel = path.join(tempDir, 'sentinel')
      const project = path.join(tempDir, 'project-under-test')
      fs.mkdirSync(sentinel)
      fs.mkdirSync(project)
      const sentinelGit = (...args: string[]): string => {
        const result = Bun.spawnSync(
          [
            'git',
            '-c',
            'user.name=Sentinel',
            '-c',
            'user.email=sentinel@example.invalid',
            ...args,
          ],
          {
            cwd: sentinel,
            env: {
              ...withoutGitEnv(),
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
            },
          },
        )
        if (result.exitCode !== 0) throw new Error(`sentinel ${args[0]} failed`)
        return result.stdout.toString().trim()
      }
      sentinelGit('init', '--quiet')
      sentinelGit('commit', '--quiet', '--allow-empty', '-m', 'sentinel')
      const gitDir = path.join(sentinel, '.git')
      const snapshot = () => ({
        head: fs.readFileSync(path.join(gitDir, 'HEAD')),
        config: fs.readFileSync(path.join(gitDir, 'config')),
        commit: sentinelGit('rev-parse', 'HEAD'),
      })
      const before = snapshot()

      // A hook or another runner starts the test process with GIT_DIR and
      // GIT_WORK_TREE already set. Bun hands a child only the environment the
      // process started with, so the setup runs in a process that starts that way.
      const child = Bun.spawnSync(
        [process.execPath, 'test', import.meta.path, '-t', FIXTURE_SETUP_TEST],
        {
          cwd: ROOT_DIR,
          env: {
            ...withoutGitEnv(),
            GIT_DIR: gitDir,
            GIT_WORK_TREE: sentinel,
            [FIXTURE_SETUP_DIR_ENV]: project,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )

      expect(child.exitCode).toBe(0)
      const after = snapshot()
      expect(after.head.equals(before.head)).toBe(true)
      expect(after.config.equals(before.config)).toBe(true)
      expect(after.commit).toBe(before.commit)
      // The fixture repository itself was set up.
      expect(fs.existsSync(path.join(project, '.git', 'HEAD'))).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})

describe('the messages transform', () => {
  type MessagesTransform = (input: unknown, output: unknown) => Promise<void>

  async function registerPlugin(
    tempDir: string,
  ): Promise<{ transform: MessagesTransform }> {
    const pluginPath = path.join(SRC_DIR, 'index.ts')
    const pluginModule = (await import(pathToFileURL(pluginPath).href)) as {
      default: { server: (args: object) => Promise<Record<string, unknown>> }
    }
    const hooks = await pluginModule.default.server({
      client: { app: { log: async () => {} } },
      directory: tempDir,
    })
    const transform = hooks['experimental.chat.messages.transform']
    if (typeof transform !== 'function') {
      throw new Error('the messages transform is not registered')
    }
    return { transform: transform as MessagesTransform }
  }

  function compactedPart(tool: string) {
    return {
      type: 'tool',
      tool,
      state: {
        status: 'completed',
        output: `${tool} body`,
        time: { start: 1, end: 2, compacted: 3 } as Record<string, number>,
      },
    }
  }

  async function withPluginDir<T>(
    run: (tempDir: string) => Promise<T>,
  ): Promise<T> {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-messages-transform-'),
    )
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    try {
      return await run(tempDir)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }

  test('clears the compacted flag of a systematic_skill result and keeps other pruned results', async () => {
    await withPluginDir(async (tempDir) => {
      const { transform } = await registerPlugin(tempDir)
      const skill = compactedPart('systematic_skill')
      const read = compactedPart('read')

      await transform({}, { messages: [{ info: {}, parts: [read, skill] }] })

      expect(skill.state.time).toEqual({ start: 1, end: 2 })
      expect(read.state.time).toEqual({ start: 1, end: 2, compacted: 3 })
    })
  })

  test('two plugin instances run in sequence give the same result as one', async () => {
    await withPluginDir(async (tempDir) => {
      const first = await registerPlugin(tempDir)
      const second = await registerPlugin(tempDir)
      const request = () => ({
        messages: [
          {
            parts: [compactedPart('systematic_skill'), compactedPart('read')],
          },
        ],
      })
      const single = request()
      const double = request()

      await first.transform({}, single)
      await first.transform({}, double)
      await second.transform({}, double)

      expect(double).toEqual(single)
    })
  })

  test('a throwing messages getter resolves without rejecting', async () => {
    await withPluginDir(async (tempDir) => {
      const { transform } = await registerPlugin(tempDir)
      const output = {
        get messages(): unknown {
          throw new Error('host handed over a broken request')
        },
      }

      await expect(transform({}, output)).resolves.toBeUndefined()
    })
  })

  test.each([undefined, null, 'text', {}, { messages: 'nope' }])(
    'resolves for malformed output %p',
    async (output) => {
      await withPluginDir(async (tempDir) => {
        const { transform } = await registerPlugin(tempDir)

        await expect(transform({}, output)).resolves.toBeUndefined()
      })
    },
  )
})

// Worktree placement rule. Drives the real
// plugin init (src/index.ts) with real config loading. `loadConfig` reads
// `os.homedir()`, and Bun ignores in-process HOME changes, so swap it.
describe('worktree placement rule in the OpenCode bootstrap', () => {
  // The exact rule text, pinned against the rule file in tests/unit/bootstrap.test.ts.
  const RULE_TEXT =
    "When work needs a git worktree, create it at `.worktrees/<branch>` under the main repository root with the `git-worktree` skill's script. Never use raw `git worktree add`, a sibling directory, `/tmp`, or a path inside another worktree. If the user or a project instruction names a different location or tool, follow that instead."
  const realHomedir = os.homedir
  const realConfigDir = process.env.OPENCODE_CONFIG_DIR
  let isolatedHome: string

  beforeAll(() => {
    isolatedHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-plugin-rule-home-'),
    )
    os.homedir = () => isolatedHome
    delete process.env.OPENCODE_CONFIG_DIR
  })

  afterAll(() => {
    os.homedir = realHomedir
    if (realConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = realConfigDir
    fs.rmSync(isolatedHome, { recursive: true, force: true })
  })

  /** Runs the real init in a temp project and returns the injected system text. */
  async function injectedSystem(config: unknown): Promise<string> {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-rule-'))
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
    if (config !== undefined) {
      fs.writeFileSync(
        path.join(tempDir, '.opencode/systematic.json'),
        JSON.stringify(config),
      )
    }
    try {
      const pluginModule = (await import(
        pathToFileURL(path.join(SRC_DIR, 'index.ts')).href
      )) as {
        default: {
          server: (args: {
            client: { app: { log: (entry: unknown) => Promise<void> } }
            directory: string
          }) => Promise<{
            'experimental.chat.system.transform': (
              input: unknown,
              output: { system: string[] },
            ) => Promise<void>
          }>
        }
      }
      const plugin = await pluginModule.default.server({
        client: { app: { log: async () => {} } },
        directory: tempDir,
      })
      const output = { system: ['base system prompt'] }
      await plugin['experimental.chat.system.transform'](
        { sessionID: 'rule-session' },
        output,
      )
      return output.system.join('\n')
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  }

  const countOf = (haystack: string, needle: string): number =>
    haystack.split(needle).length - 1

  test('the real plugin init injects the rule exactly once, before the OpenCode profile', async () => {
    const system = await injectedSystem(undefined)

    expect(countOf(system, '<SYSTEMATIC_WORKFLOWS>')).toBe(1)
    expect(countOf(system, RULE_TEXT)).toBe(1)
    expect(system.indexOf(RULE_TEXT)).toBeLessThan(
      system.indexOf('# OpenCode Capability Profile'),
    )
  })

  test('the real plugin init omits the rule when git-worktree is in disabled_skills', async () => {
    const system = await injectedSystem({ disabled_skills: ['git-worktree'] })

    // Control: the bootstrap is there, so the absence below is not vacuous.
    expect(countOf(system, '<SYSTEMATIC_WORKFLOWS>')).toBe(1)
    expect(system).not.toContain(RULE_TEXT)
  })

  test('the real plugin init keeps the rule when a different skill is disabled', async () => {
    const system = await injectedSystem({ disabled_skills: ['ce:plan'] })

    expect(countOf(system, RULE_TEXT)).toBe(1)
  })

  test('the real plugin init still injects the bootstrap, without the rule and after one logged error, when the rule file cannot be read', async () => {
    const originalReadFileSync = fs.readFileSync
    const readSpy = spyOn(fs, 'readFileSync').mockImplementation(((
      file: fs.PathOrFileDescriptor,
      options?: Parameters<typeof fs.readFileSync>[1],
    ) => {
      if (
        String(file).endsWith(
          'using-systematic/references/worktree-placement.md',
        )
      ) {
        throw new Error('rule file unreadable')
      }
      return originalReadFileSync(file, options as never)
    }) as unknown as typeof fs.readFileSync)
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      const system = await injectedSystem(undefined)

      expect(countOf(system, '<SYSTEMATIC_WORKFLOWS>')).toBe(1)
      expect(system).toContain('# OpenCode Capability Profile')
      expect(system).not.toContain(RULE_TEXT)
      expect(system).not.toContain('.worktrees/<branch>')
      const logged = errorSpy.mock.calls.filter((call) =>
        String(call[0]).includes('worktree placement rule'),
      )
      expect(logged).toHaveLength(1)
    } finally {
      readSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  test('the real plugin init gives a user-supplied bootstrap file no rule', async () => {
    const customFile = path.join(isolatedHome, 'custom-bootstrap.md')
    fs.writeFileSync(customFile, 'CUSTOM OPENCODE BOOTSTRAP')
    const system = await injectedSystem({
      bootstrap: { enabled: true, file: customFile },
    })

    expect(system).toBe('base system prompt\n\nCUSTOM OPENCODE BOOTSTRAP')
    expect(system).not.toContain(RULE_TEXT)
  })
})

describe('v1 bootstrap skips child sessions', () => {
  type SystemTransform = (
    input: { sessionID?: string },
    output: { system: string[] },
  ) => Promise<void>

  type SessionGet = (args: {
    path: { id: string }
    signal?: AbortSignal
  }) => Promise<unknown>

  const MARKER = '<SYSTEMATIC_WORKFLOWS>'
  let tempDir: string

  beforeAll(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-v1-child-'))
    fs.mkdirSync(path.join(tempDir, '.opencode'), { recursive: true })
  })

  afterAll(() => {
    fs.rmSync(tempDir, { recursive: true, force: true })
  })

  async function loadTransform(get: SessionGet): Promise<SystemTransform> {
    const pluginModule = (await import(
      pathToFileURL(path.join(SRC_DIR, 'index.ts')).href
    )) as {
      default: {
        server: (args: unknown) => Promise<{
          'experimental.chat.system.transform': SystemTransform
        }>
      }
    }
    const hooks = await pluginModule.default.server({
      client: { app: { log: async () => {} }, session: { get } },
      directory: tempDir,
    })
    return hooks['experimental.chat.system.transform']
  }

  async function run(
    transform: SystemTransform,
    input: { sessionID?: string },
    system = 'base system prompt',
  ): Promise<string[]> {
    const output = { system: [system] }
    await transform(input, output)
    return output.system
  }

  const countMarker = (system: string[]) =>
    system.join('\n').split(MARKER).length - 1

  test('a primary session gets the bootstrap, and a second call does not look it up again', async () => {
    const lookups: string[] = []
    const transform = await loadTransform(async ({ path: { id } }) => {
      lookups.push(id)
      return { data: { id } }
    })

    expect(countMarker(await run(transform, { sessionID: 'primary' }))).toBe(1)
    expect(countMarker(await run(transform, { sessionID: 'primary' }))).toBe(1)
    expect(lookups).toEqual(['primary'])
  })

  test('a child session leaves the system array unchanged, and a second call does not look it up again', async () => {
    const lookups: string[] = []
    const transform = await loadTransform(async ({ path: { id } }) => {
      lookups.push(id)
      return { data: { id, parentID: 'parent' } }
    })

    expect(await run(transform, { sessionID: 'child' })).toEqual([
      'base system prompt',
    ])
    expect(await run(transform, { sessionID: 'child' })).toEqual([
      'base system prompt',
    ])
    expect(lookups).toEqual(['child'])
  })

  test('each session is decided on its own parent', async () => {
    const transform = await loadTransform(async ({ path: { id } }) => ({
      data: id === 'child' ? { id, parentID: 'primary' } : { id },
    }))

    expect(countMarker(await run(transform, { sessionID: 'primary' }))).toBe(1)
    expect(countMarker(await run(transform, { sessionID: 'child' }))).toBe(0)
  })

  test('a call with no sessionID gets the bootstrap and makes no lookup', async () => {
    let lookups = 0
    const transform = await loadTransform(async () => {
      lookups += 1
      return { data: { parentID: 'parent' } }
    })

    expect(countMarker(await run(transform, {}))).toBe(1)
    expect(lookups).toBe(0)
  })

  test.each([
    [
      'rejects',
      async (): Promise<unknown> => Promise.reject(new Error('lookup failed')),
    ],
    [
      'returns an error result',
      async (): Promise<unknown> => ({
        data: undefined,
        error: { name: 'NotFoundError' },
      }),
    ],
    ['returns nothing', async (): Promise<unknown> => undefined],
    [
      'returns data that is not a session',
      async (): Promise<unknown> => ({ data: 'not a session' }),
    ],
  ] as const)(
    'a lookup that %s gets the bootstrap, does not throw, and is tried again on the next call',
    async (_label, get) => {
      let lookups = 0
      const transform = await loadTransform(async () => {
        lookups += 1
        return get()
      })

      expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
      expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
      expect(lookups).toBe(2)
    },
  )

  test('a failed lookup that succeeds later is then decided and remembered', async () => {
    let lookups = 0
    const transform = await loadTransform(async ({ path: { id } }) => {
      lookups += 1
      if (lookups === 1) throw new Error('not ready')
      return { data: { id, parentID: 'parent' } }
    })

    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(0)
    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(0)
    expect(lookups).toBe(2)
  })

  test('an empty successful payload is a failed lookup, so a later child record is still honoured', async () => {
    let lookups = 0
    const transform = await loadTransform(async ({ path: { id } }) => {
      lookups += 1
      return lookups === 1 ? { data: {} } : { data: { id, parentID: 'parent' } }
    })

    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(0)
    expect(lookups).toBe(2)
  })

  test('a record for a different session is a failed lookup even with a parentID', async () => {
    let lookups = 0
    const transform = await loadTransform(async () => {
      lookups += 1
      return { data: { id: 'other', parentID: 'parent' } }
    })

    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    expect(lookups).toBe(2)
  })

  test('a client with no session domain gets the bootstrap and does not throw', async () => {
    const pluginModule = (await import(
      pathToFileURL(path.join(SRC_DIR, 'index.ts')).href
    )) as {
      default: {
        server: (args: unknown) => Promise<{
          'experimental.chat.system.transform': SystemTransform
        }>
      }
    }
    const hooks = await pluginModule.default.server({
      client: { app: { log: async () => {} } },
      directory: tempDir,
    })

    expect(
      countMarker(
        await run(hooks['experimental.chat.system.transform'], {
          sessionID: 's',
        }),
      ),
    ).toBe(1)
  })

  // Builds the v1 hooks directly so a test can shorten the lookup deadline and
  // choose the project config.
  async function loadTransformWith(
    get: SessionGet,
    options: { config?: unknown; lookupDeadlineMs?: number },
  ): Promise<SystemTransform> {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-v1-deadline-'),
    )
    fs.mkdirSync(path.join(dir, '.opencode'), { recursive: true })
    if (options.config !== undefined) {
      fs.writeFileSync(
        path.join(dir, '.opencode/systematic.json'),
        JSON.stringify(options.config),
      )
    }
    const { createOpenCodeV1Hooks } = (await import(
      pathToFileURL(path.join(SRC_DIR, 'lib/opencode-v1.ts')).href
    )) as {
      createOpenCodeV1Hooks: (
        input: unknown,
        deps: { packageRoot: string; lookupDeadlineMs?: number },
      ) => Promise<{ 'experimental.chat.system.transform': SystemTransform }>
    }
    const hooks = await createOpenCodeV1Hooks(
      {
        client: { app: { log: async () => {} }, session: { get } },
        directory: dir,
      },
      { packageRoot: ROOT_DIR, lookupDeadlineMs: options.lookupDeadlineMs },
    )
    return hooks['experimental.chat.system.transform']
  }

  test('with no bootstrap content the hook makes no session lookup', async () => {
    let lookups = 0
    const transform = await loadTransformWith(
      async () => {
        lookups += 1
        return { data: { id: 's', parentID: 'parent' } }
      },
      { config: { bootstrap: { enabled: false } } },
    )

    expect(await run(transform, { sessionID: 's' })).toEqual([
      'base system prompt',
    ])
    expect(lookups).toBe(0)
  })

  test('a lookup that never settles is aborted at the deadline, keeps the bootstrap, caches nothing, and is tried again', async () => {
    const signals: (AbortSignal | undefined)[] = []
    const transform = await loadTransformWith(
      (options) => {
        signals.push(options.signal)
        if (signals.length === 1) return new Promise<unknown>(() => {})
        return Promise.resolve({ data: { id: 's', parentID: 'parent' } })
      },
      { lookupDeadlineMs: 20 },
    )

    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(true)
    expect(await run(transform, { sessionID: 's' })).toEqual([
      'base system prompt',
    ])
    expect(signals).toHaveLength(2)
    expect(signals[1]?.aborted).toBe(false)
  }, 2000)

  test('a lookup that settles after the deadline does not populate the cache', async () => {
    let lookups = 0
    let settleLate: (value: unknown) => void = () => {}
    const transform = await loadTransformWith(
      ({ path: { id } }) => {
        lookups += 1
        if (lookups === 1) {
          return new Promise<unknown>((resolve) => {
            settleLate = resolve
          })
        }
        return Promise.resolve({ data: { id } })
      },
      { lookupDeadlineMs: 20 },
    )

    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    settleLate({ data: { id: 's', parentID: 'parent' } })
    await new Promise((resolve) => setTimeout(resolve, 10))

    expect(countMarker(await run(transform, { sessionID: 's' }))).toBe(1)
    expect(lookups).toBe(2)
  }, 2000)

  test('a title request for a primary session still carries no bootstrap', async () => {
    const transform = await loadTransform(async ({ path: { id } }) => ({
      data: { id },
    }))

    const system = await run(
      transform,
      { sessionID: 'primary' },
      'You are a title generator. Generate a short title.',
    )

    expect(countMarker(system)).toBe(0)
  })
})
