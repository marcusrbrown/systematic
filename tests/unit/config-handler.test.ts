import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Config } from '@opencode-ai/sdk'
import type { CapabilityCliRoots } from '../../src/cli.js'
import { runCapabilitiesCli as runTestableCli } from '../../src/cli.js'
import { extractAgentFrontmatter } from '../../src/lib/agents.js'
import type { ConfigObservationMetadata } from '../../src/lib/capability-snapshot.js'
import {
  createConfigHandler,
  type EmittedAgentPermission,
  formatAgentDescription,
  readEmittedAgentPermission,
  resetSecuritySensitiveAgentNotices,
  toTitleCase,
} from '../../src/lib/config-handler.js'
import type {
  DiagnosticNotice,
  DiagnosticReporter,
} from '../../src/lib/diagnostics.js'
import { formatFrontmatter } from '../../src/lib/frontmatter.js'
import { CHILD_CONTROL_TOOL_NAMES } from '../../src/lib/orchestrator.js'
import {
  FIXTURE_WORKFLOW_AGENT,
  ORCHESTRATION_AGENT_NAMES,
  ORCHESTRATION_FIXTURE_FILES,
} from '../helpers/orchestration-fixture.js'
import {
  evaluate,
  flattenV1Permission,
  isToolHidden,
  type PermissionRule,
} from '../helpers/permission-evaluator.js'

/** The rules the v1 host reads from an emitted agent permission object. */
function emittedRules(
  permission: EmittedAgentPermission | Record<string, unknown> | undefined,
): PermissionRule[] {
  const entries: Record<string, Record<string, PermissionRule['setting']>> = {}
  for (const [name, entry] of Object.entries(permission ?? {})) {
    if (typeof entry !== 'object' || entry === null) continue
    const settings: Record<string, PermissionRule['setting']> = {}
    for (const [pattern, setting] of Object.entries(entry)) {
      if (setting === 'allow' || setting === 'ask' || setting === 'deny') {
        settings[pattern] = setting
      }
    }
    entries[name] = settings
  }
  return flattenV1Permission(entries)
}

/**
 * What every emitted agent but the orchestrator ends its permission on: a deny
 * for each child-control tool. Tests of other permission behavior read the
 * emitted map without them; the describe that names them checks they are there.
 */
const CHILD_CONTROL_DENIES: Record<string, 'deny'> = Object.fromEntries(
  CHILD_CONTROL_TOOL_NAMES.map((tool) => [tool, 'deny' as const]),
)

function withoutChildControlKeys<T>(
  permission: Record<string, T> | undefined,
): Record<string, T> | undefined {
  if (permission === undefined) return undefined
  return Object.fromEntries(
    Object.entries(permission).filter(
      ([tool]) => !Object.hasOwn(CHILD_CONTROL_DENIES, tool),
    ),
  )
}

describe('config-handler', () => {
  let testDir: string
  let bundledDir: string
  let projectDir: string
  let originalOsHomedir: (() => string) | undefined

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-config-test-'))
    bundledDir = path.join(testDir, 'bundled')
    projectDir = path.join(testDir, 'project')
    originalOsHomedir = os.homedir
    os.homedir = () => path.join(testDir, 'home')

    fs.mkdirSync(path.join(bundledDir, 'skills'), { recursive: true })
    fs.mkdirSync(path.join(bundledDir, 'agents'), { recursive: true })
    fs.mkdirSync(path.join(bundledDir, 'commands'), { recursive: true })
    fs.mkdirSync(path.join(projectDir, '.opencode/systematic/skills'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(projectDir, '.opencode/systematic/agents'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(projectDir, '.opencode/systematic/commands'), {
      recursive: true,
    })
  })

  afterEach(() => {
    if (originalOsHomedir) os.homedir = originalOsHomedir
    delete process.env.OPENCODE_CONFIG_DIR
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  function createSkill(dir: string, name: string, description: string): void {
    const skillDir = path.join(dir, name)
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---
name: ${name}
description: ${description}
---
# ${name}

Skill content for ${name}.`,
    )
  }

  function createAgent(
    dir: string,
    name: string,
    frontmatterOrDescription: string | Record<string, unknown>,
  ): void {
    const frontmatter =
      typeof frontmatterOrDescription === 'string'
        ? { name, description: frontmatterOrDescription }
        : frontmatterOrDescription

    fs.writeFileSync(
      path.join(dir, `${name}.md`),
      `${formatFrontmatter(frontmatter)}\n# ${name}\n\nAgent prompt for ${name}.`,
    )
  }

  function createCategorizedAgent(
    category: string,
    name: string,
    frontmatterOrDescription: string | Record<string, unknown>,
  ): void {
    const categoryDir = path.join(bundledDir, 'agents', category)
    fs.mkdirSync(categoryDir, { recursive: true })
    createAgent(categoryDir, name, frontmatterOrDescription)
  }

  function writeSystematicConfig(value: Record<string, unknown>): void {
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(projectDir, '.opencode/systematic.json'),
      JSON.stringify(value),
    )
  }

  function writeSystematicJsoncConfig(value: string): void {
    fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
    fs.writeFileSync(path.join(projectDir, '.opencode/systematic.jsonc'), value)
  }

  function writeCustomSystematicConfig(value: Record<string, unknown>): void {
    const customDir = path.join(testDir, 'custom-config')
    process.env.OPENCODE_CONFIG_DIR = customDir
    fs.mkdirSync(customDir, { recursive: true })
    fs.writeFileSync(
      path.join(customDir, 'systematic.json'),
      JSON.stringify(value),
    )
  }

  function createCommand(dir: string, name: string, description: string): void {
    fs.writeFileSync(
      path.join(dir, `${name}.md`),
      `---
name: ${name}
description: ${description}
---
# ${name}

Command template for ${name}.`,
    )
  }

  describe('user config from the injected home', () => {
    // `os.homedir()` is mocked to `<testDir>/home` for the whole suite, so the
    // injected home is a different directory: a handler that loaded config
    // through `os.homedir()` would read the wrong user config.
    const PROBE = 'adversarial-reviewer'

    function writeUserConfigIn(dir: string, value: Record<string, unknown>) {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'systematic.json'), JSON.stringify(value))
    }

    async function run(overrides: {
      homeDir?: string
      opencodeConfigDir?: string
    }): Promise<Config> {
      createAgent(path.join(bundledDir, 'agents'), PROBE, 'Probe agent')
      const config: Config = {}
      await createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
        ...overrides,
      })(config)
      return config
    }

    const injectedHome = () => path.join(testDir, 'injected-home')
    const processHome = () => path.join(testDir, 'home')

    test('applies the config under the injected home, not the one os.homedir() names', async () => {
      writeUserConfigIn(path.join(injectedHome(), '.config/opencode'), {
        disabled_agents: [PROBE],
      })

      const config = await run({ homeDir: injectedHome() })

      expect(config.agent).not.toHaveProperty(PROBE)
    })

    test('does not read a config under the home os.homedir() names', async () => {
      writeUserConfigIn(path.join(processHome(), '.config/opencode'), {
        disabled_agents: [PROBE],
      })

      const config = await run({ homeDir: injectedHome() })

      expect(config.agent).toHaveProperty(PROBE)
    })

    test('an injected opencodeConfigDir wins over the home it would default to', async () => {
      const explicit = path.join(testDir, 'explicit-config')
      writeUserConfigIn(explicit, { disabled_agents: [PROBE] })
      writeUserConfigIn(path.join(injectedHome(), '.config/opencode'), {})

      const config = await run({
        homeDir: injectedHome(),
        opencodeConfigDir: explicit,
      })

      expect(config.agent).not.toHaveProperty(PROBE)
    })
  })

  describe('toTitleCase', () => {
    test('converts kebab-case to Title-Case', () => {
      expect(toTitleCase('architecture-strategist')).toBe(
        'Architecture-Strategist',
      )
    })

    test('handles single word', () => {
      expect(toTitleCase('oracle')).toBe('Oracle')
    })

    test('handles empty string', () => {
      expect(toTitleCase('')).toBe('')
    })

    test('handles single-character segments', () => {
      expect(toTitleCase('a-b-c')).toBe('A-B-C')
    })

    test('handles numbers in segments', () => {
      expect(toTitleCase('v2-api-agent')).toBe('V2-Api-Agent')
    })

    test('preserves already-capitalized characters after first', () => {
      expect(toTitleCase('REST-API')).toBe('REST-API')
      expect(toTitleCase('AI-reviewer')).toBe('AI-Reviewer')
    })
  })

  describe('formatAgentDescription', () => {
    test('appends branding suffix with title-cased name', () => {
      expect(
        formatAgentDescription(
          'code-simplicity-reviewer',
          'Reviews code for simplicity',
        ),
      ).toBe(
        'Reviews code for simplicity (Code-Simplicity-Reviewer - Systematic)',
      )
    })

    test('uses fallback when description is undefined', () => {
      expect(formatAgentDescription('test-agent', undefined)).toBe(
        'test-agent agent (Test-Agent - Systematic)',
      )
    })

    test('uses fallback when description is empty', () => {
      expect(formatAgentDescription('test-agent', '')).toBe(
        'test-agent agent (Test-Agent - Systematic)',
      )
    })

    test('does not double-brand if suffix already present', () => {
      const alreadyBranded = 'Some description (Test-Agent - Systematic)'
      expect(formatAgentDescription('test-agent', alreadyBranded)).toBe(
        alreadyBranded,
      )
    })
  })

  describe('createConfigHandler', () => {
    test('returns a function', () => {
      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })
      expect(typeof handler).toBe('function')
    })

    test('keeps emitted runtime config bytes unchanged across repeated hooks', async () => {
      createAgent(
        path.join(bundledDir, 'agents'),
        'fixture-agent',
        'Fixture agent',
      )
      createSkill(
        path.join(bundledDir, 'skills'),
        'fixture-skill',
        'Fixture skill',
      )
      createCommand(
        path.join(bundledDir, 'commands'),
        'fixture-command',
        'Fixture command',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })
      const makeConfig = (): Config => ({
        agent: {
          'native-agent': {
            description: 'Native agent',
            prompt: 'Native prompt',
          },
        },
        command: {
          'native-command': {
            description: 'Native command',
            template: 'Native template',
          },
        },
      })

      const before = makeConfig()
      await handler(before)
      const beforeSerialized = JSON.stringify(before)

      const diagnosticRoot = path.join(testDir, 'diagnostic')
      const packageRoot = path.join(diagnosticRoot, 'package')
      const agentsRoot = path.join(packageRoot, 'agents')
      fs.mkdirSync(agentsRoot, { recursive: true })
      fs.writeFileSync(
        path.join(packageRoot, 'package.json'),
        JSON.stringify({ name: '@fixture/systematic', version: '1.0.0' }),
      )
      const roots: CapabilityCliRoots = {
        agentsRoot,
        cwd: projectDir,
        homeDir: path.join(diagnosticRoot, 'home'),
        packageRoot,
      }
      const conflictingConfig: ConfigObservationMetadata = {
        authorities: [
          { fieldPath: 'skills_as_commands', sourceKind: 'custom' },
        ],
        protectedFields: [
          {
            fieldPath: 'allow_project_profiles',
            outcome: 'blocked',
            sourceKind: 'project',
          },
        ],
        sources: [
          { kind: 'custom', presence: 'present' },
          { kind: 'project', presence: 'absent' },
          { kind: 'user', presence: 'absent' },
        ],
      }
      const diagnosticOutput: string[] = []
      expect(
        runTestableCli({
          argv: ['systematic', 'capabilities'],
          clock: () => Date.parse('2026-08-13T12:34:56.000Z'),
          config: conflictingConfig,
          outputSink: (value) => diagnosticOutput.push(value),
          roots,
        }),
      ).toBe(0)

      const after = makeConfig()
      await handler(after)

      expect(JSON.stringify(after)).toBe(beforeSerialized)
      expect(diagnosticOutput).toHaveLength(1)
    })

    test('config-handler source does not import capability snapshot data', () => {
      const source = fs.readFileSync(
        new URL('../../src/lib/config-handler.ts', import.meta.url),
        'utf8',
      )

      expect(source).not.toContain('capability-snapshot')
    })

    test('collects bundled agents into config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'test-agent', 'A test agent')

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent).toBeDefined()
      expect(config.agent?.['test-agent']).toBeDefined()
      expect(config.agent?.['test-agent']?.description).toBe(
        'A test agent (Test-Agent - Systematic)',
      )
    })

    test('collects bundled commands into config', async () => {
      createCommand(
        path.join(bundledDir, 'commands'),
        'test-command',
        'A test command',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command).toBeDefined()
      expect(config.command?.['systematic:test-command']).toBeDefined()
      expect(config.command?.['systematic:test-command']?.description).toBe(
        '(Systematic) A test command',
      )
      expect(config.command?.['systematic:test-command']?.template).toContain(
        'Command template for test-command',
      )
    })

    test('collects skills as commands with systematic: prefix', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'test-skill', 'A test skill')

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command).toBeDefined()
      expect(config.command?.['systematic:test-skill']).toBeDefined()
      expect(config.command?.['systematic:test-skill']?.description).toBe(
        '(Systematic) A test skill',
      )
      expect(config.command?.['systematic:test-skill']?.template).toContain(
        '<skill-instruction>',
      )
      expect(config.command?.['systematic:test-skill']?.template).toContain(
        '</skill-instruction>',
      )
      expect(config.command?.['systematic:test-skill']?.template).toContain(
        'Skill content for test-skill',
      )
    })

    test('registers colon-prefixed skills without systematic: prefix', async () => {
      const skillDir = path.join(bundledDir, 'skills', 'ce-plan')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: ce:plan
description: Plan workflow skill
---
# CE Plan

Skill content for ce:plan.`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['ce:plan']).toBeDefined()
      expect(config.command?.['systematic:ce:plan']).toBeUndefined()
      expect(config.command?.['ce:plan']?.description).toBe(
        '(Systematic) Plan workflow skill',
      )
    })

    test('preserves existing config entries', async () => {
      createAgent(
        path.join(bundledDir, 'agents'),
        'bundled-agent',
        'Bundled agent',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {
        agent: {
          'existing-agent': {
            description: 'Already exists',
            prompt: 'Existing prompt',
          },
        },
        command: {
          'existing-command': {
            description: 'Already exists',
            template: 'Existing template',
          },
        },
      }
      await handler(config)

      expect(config.agent?.['existing-agent']).toBeDefined()
      expect(config.agent?.['bundled-agent']).toBeDefined()
      expect(config.command?.['existing-command']).toBeDefined()
    })

    test('later Systematic hook overwrites earlier Systematic output while preserving native config', async () => {
      fs.mkdirSync(path.join(bundledDir, 'agents', 'workflow'), {
        recursive: true,
      })
      createAgent(
        path.join(bundledDir, 'agents', 'workflow'),
        'systematic-implementer',
        'Bundled systematic implementer',
      )

      createSkill(path.join(bundledDir, 'skills'), 'test-skill', 'A test skill')
      createSkill(
        path.join(bundledDir, 'skills'),
        'ce:review',
        'A review skill',
      )
      createCommand(
        path.join(bundledDir, 'commands'),
        'test-command',
        'A test command',
      )

      writeCustomSystematicConfig({
        agents: {
          'systematic-implementer': {
            temperature: 0.25,
          },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {
        agent: {
          'systematic-implementer': {
            description:
              'Global Systematic output (Systematic-Implementer - Systematic)',
            prompt: 'global prompt',
          },
          'native-agent': {
            description: 'Native agent',
            prompt: 'native prompt',
          },
        },
        command: {
          'systematic:test-command': {
            description: '(Systematic) Previous command output',
            template: 'previous command template',
          },
          'native-command': {
            description: 'Native command',
            template: 'native command template',
          },
        },
      }

      await handler(config)

      expect(config.agent?.['systematic-implementer']?.description).toContain(
        '(Systematic-Implementer - Systematic)',
      )
      expect(config.agent?.['systematic-implementer']?.prompt).toContain(
        'Agent prompt for systematic-implementer.',
      )
      expect(config.agent?.['systematic-implementer']?.temperature).toBe(0.25)
      expect(config.agent?.['native-agent']).toEqual({
        description: 'Native agent',
        prompt: 'native prompt',
      })

      expect(config.command?.['systematic:test-command']?.description).toBe(
        '(Systematic) A test command',
      )
      expect(config.command?.['systematic:test-command']?.template).toContain(
        'Command template for test-command',
      )
      expect(config.command?.['native-command']).toEqual({
        description: 'Native command',
        template: 'native command template',
      })
      expect(config.command?.['systematic:test-skill']?.description).toBe(
        '(Systematic) A test skill',
      )
    })

    test('preserves native entries with Systematic-looking descriptions while replacing emitted Systematic output', async () => {
      fs.mkdirSync(path.join(bundledDir, 'agents', 'workflow'), {
        recursive: true,
      })
      createAgent(
        path.join(bundledDir, 'agents', 'workflow'),
        'systematic-implementer',
        'Bundled systematic implementer',
      )

      createSkill(path.join(bundledDir, 'skills'), 'test-skill', 'A test skill')
      fs.mkdirSync(path.join(bundledDir, 'skills', 'ce-plan'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(bundledDir, 'skills', 'ce-plan', 'SKILL.md'),
        `---
name: ce:plan
description: A plan skill
---
# ce-plan

Skill content for ce:plan.`,
      )
      createCommand(
        path.join(bundledDir, 'commands'),
        'test-command',
        'A test command',
      )

      writeCustomSystematicConfig({
        agents: {},
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {
        agent: {
          'native-agent': {
            description: 'Native agent (Native-Agent - Systematic)',
            prompt: 'native prompt',
          },
          'systematic-implementer': {
            description:
              'Old Systematic output (Systematic-Implementer - Systematic)',
            prompt: 'old systematic prompt',
          },
        },
        command: {
          'native-command': {
            description: '(Systematic) Native command',
            template: 'native command template',
          },
          'ce:plan': {
            description: '(Systematic) Old plan command',
            template: 'old plan template',
          },
          'systematic:legacy-command': {
            description: '(Systematic) Old command',
            template: 'old command template',
          },
          'systematic:legacy-skill': {
            description: '(Systematic) Old skill command',
            template: 'old skill template',
          },
          'systematic:test-command': {
            description: '(Systematic) Old command',
            template: 'old command template',
          },
          'systematic:test-skill': {
            description: '(Systematic) Old skill command',
            template: 'old skill template',
          },
        },
      }

      await handler(config)

      expect(config.agent?.['native-agent']).toEqual({
        description: 'Native agent (Native-Agent - Systematic)',
        prompt: 'native prompt',
      })
      expect(config.agent?.['systematic-implementer']?.description).toContain(
        '(Systematic-Implementer - Systematic)',
      )
      expect(config.agent?.['systematic-implementer']?.prompt).toContain(
        'Agent prompt for systematic-implementer.',
      )
      // Unlike agents (which still use a key-based `bundledAgentKeys` guard),
      // the command drop predicate drops ANY existing entry carrying the
      // `(Systematic) ` marker, regardless of key. A side effect: a bare,
      // non-prefixed key that merely *looks* like Systematic output but isn't
      // re-emitted (like this synthetic 'native-command' fixture) is now
      // dropped rather than preserved.
      expect(config.command?.['native-command']).toBeUndefined()
      expect(config.command?.['ce:plan']?.description).toBe(
        '(Systematic) A plan skill',
      )
      expect(config.command?.['ce:plan']?.template).toContain(
        'Skill content for ce:plan',
      )
      expect(config.command?.['systematic:legacy-command']).toBeUndefined()
      expect(config.command?.['systematic:legacy-skill']).toBeUndefined()
      expect(config.command?.['systematic:test-command']?.description).toBe(
        '(Systematic) A test command',
      )
      expect(config.command?.['systematic:test-command']?.template).toContain(
        'Command template for test-command',
      )
      expect(config.command?.['systematic:test-skill']?.description).toBe(
        '(Systematic) A test skill',
      )
    })

    test('preserves native command collisions over emitted Systematic command keys', async () => {
      createCommand(
        path.join(bundledDir, 'commands'),
        'test-command',
        'A test command',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const nativeCommand = {
        description: 'Native command override',
        template: 'native template',
      }
      const config: Config = {
        command: {
          'systematic:test-command': nativeCommand,
        },
      }

      await handler(config)

      expect(config.command?.['systematic:test-command']).toBe(nativeCommand)
    })

    test('preserves native agent collisions over emitted Systematic agent keys', async () => {
      fs.mkdirSync(path.join(bundledDir, 'agents', 'workflow'), {
        recursive: true,
      })
      createAgent(
        path.join(bundledDir, 'agents', 'workflow'),
        'systematic-implementer',
        'Bundled systematic implementer',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const nativeAgent = {
        description: 'Native agent override',
        prompt: 'native prompt',
      }
      const config: Config = {
        agent: {
          'systematic-implementer': nativeAgent,
        },
      }

      await handler(config)

      expect(config.agent?.['systematic-implementer']).toBe(nativeAgent)
    })

    test('replaces prior Systematic skill paths and keeps unrelated paths containing the same segment', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'test-skill', 'A test skill')

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config = {
        skills: {
          paths: [
            '/Users/me/.config/opencode/systematic/skills',
            '/Users/me/.cache/opencode/packages/@fro.bot/systematic@2.14.1/node_modules/@fro.bot/systematic/skills',
            '/Users/me/projects/systematic/skills/custom',
            '/Users/me/.local/share/opencode/skills',
          ],
        },
      } as Config & { skills?: { paths?: string[] } }

      await handler(config)

      expect(config.skills?.paths).toEqual([
        '/Users/me/projects/systematic/skills/custom',
        '/Users/me/.local/share/opencode/skills',
        path.join(bundledDir, 'skills'),
      ])
    })

    test('keeps a prior Systematic-emitted agent when the same key is disabled (no replacement emitted)', async () => {
      // When the bundled agent is in `disabled_agents`, the local hook does
      // NOT emit a replacement key. The drop predicate must return false so
      // the prior Systematic-emitted entry survives — replacing it with
      // nothing would leave the user with neither the previous output nor a
      // current one. Asserts the explicit `bundledAgentKeys` guard short-
      // circuits before `isSystematicAgentConfig` decides to drop.
      createAgent(
        path.join(bundledDir, 'agents'),
        'adversarial-reviewer',
        'Bundled adversarial-reviewer',
      )
      writeSystematicConfig({ disabled_agents: ['adversarial-reviewer'] })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const priorEmitted = {
        description: 'Prior emission (Disabled-Tool - Systematic)',
        prompt: 'prior prompt',
      }
      const config: Config = {
        agent: {
          'adversarial-reviewer': priorEmitted,
        },
      }

      await handler(config)

      expect(config.agent?.['adversarial-reviewer']).toBe(priorEmitted)
    })

    test('existing config overrides bundled content (preserves user config)', async () => {
      createAgent(
        path.join(bundledDir, 'agents'),
        'test-agent',
        'Bundled description',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {
        agent: {
          'test-agent': { description: 'User override', prompt: 'User prompt' },
        },
      }
      await handler(config)

      expect(config.agent?.['test-agent']?.description).toBe('User override')
    })

    test('includes color field in agent config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'colored', {
        name: 'colored',
        description: 'Agent with color',
        color: '#FF5733',
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.colored?.color).toBe('#FF5733')
    })

    test('includes steps field in agent config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'stepping', {
        name: 'stepping',
        description: 'Agent with steps',
        steps: 10,
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.stepping?.steps).toBe(10)
    })

    test('includes tools field in agent config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'tooled', {
        name: 'tooled',
        description: 'Agent with tools',
        tools: { bash: true, read: true },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.tooled?.tools).toEqual({ bash: true, read: true })
    })

    test('includes permission object in agent config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'secure', {
        name: 'secure',
        description: 'Agent with permissions',
        permission: {
          edit: 'ask',
          bash: 'deny',
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.secure?.permission?.edit).toBe('ask')
      expect(config.agent?.secure?.permission?.bash).toBe('deny')
    })

    test('includes disable field in agent config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'disabled-agent', {
        name: 'disabled-agent',
        description: 'Disabled agent',
        disable: true,
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['disabled-agent']?.disable).toBe(true)
    })

    test('extracts all agent frontmatter fields into config', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'full-agent', {
        name: 'full-agent',
        description: 'A full agent',
        model: 'gpt-4',
        temperature: 0.7,
        top_p: 1,
        steps: 10,
        color: '#ff0000',
        mode: 'subagent',
        tools: { bash: true, read: false },
        permission: { edit: 'ask' },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      const agent = config.agent?.['full-agent']
      expect(agent).toBeDefined()
      expect(agent?.description).toBe('A full agent (Full-Agent - Systematic)')
      expect(agent?.model).toBe('gpt-4')
      expect(agent?.temperature).toBe(0.7)
      expect(agent?.top_p).toBe(1)
      expect(agent?.steps).toBe(10)
      expect(agent?.color).toBe('#ff0000')
      expect(agent?.mode).toBe('subagent')
      expect(agent?.tools).toEqual({ bash: true, read: false })
      expect(agent?.permission).toEqual({
        edit: 'ask',
        ...CHILD_CONTROL_DENIES,
      })
    })

    test('includes agent field in command config', async () => {
      fs.writeFileSync(
        path.join(bundledDir, 'commands', 'routed.md'),
        `---
name: routed
description: Command with agent
agent: oracle
---
Use oracle for this task.`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['systematic:routed']?.agent).toBe('oracle')
    })

    test('includes model field in command config', async () => {
      fs.writeFileSync(
        path.join(bundledDir, 'commands', 'modeled.md'),
        `---
name: modeled
description: Command with model
model: gpt-4
---
Use gpt-4 for this task.`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['systematic:modeled']?.model).toBe('gpt-4')
    })

    test('includes subtask field in command config', async () => {
      fs.writeFileSync(
        path.join(bundledDir, 'commands', 'subtasked.md'),
        `---
name: subtasked
description: Command as subtask
subtask: true
---
Run as subtask.`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['systematic:subtasked']?.subtask).toBe(true)
    })

    test('extracts all command frontmatter fields into config', async () => {
      fs.writeFileSync(
        path.join(bundledDir, 'commands', 'full-command.md'),
        `---
name: full-command
description: A full command
agent: oracle
model: gpt-4
subtask: true
---
Full command template.`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      const command = config.command?.['systematic:full-command']
      expect(command).toBeDefined()
      expect(command?.description).toBe('(Systematic) A full command')
      expect(command?.agent).toBe('oracle')
      expect(command?.model).toBe('gpt-4')
      expect(command?.subtask).toBe(true)
      expect(command?.template).toContain('Full command template')
    })

    test('skills with userInvocable: false are not loaded as commands', async () => {
      const skillDir = path.join(bundledDir, 'skills', 'hidden-skill')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: hidden-skill
description: A hidden skill
user-invocable: false
---
# Hidden Skill Content`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['systematic:hidden-skill']).toBeUndefined()
    })

    test('skills include subtask field in command config', async () => {
      const skillDir = path.join(bundledDir, 'skills', 'forked-skill')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: forked-skill
description: A forked skill
context: fork
---
# Forked Skill Content`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['systematic:forked-skill']?.subtask).toBe(true)
    })

    test('skills include agent and model fields in command config', async () => {
      const skillDir = path.join(bundledDir, 'skills', 'routed-skill')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: routed-skill
description: A routed skill
agent: oracle
model: gpt-4
---
# Routed Skill Content`,
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.command?.['systematic:routed-skill']?.agent).toBe('oracle')
      expect(config.command?.['systematic:routed-skill']?.model).toBe('gpt-4')
    })

    test('categorized and uncategorized bundled agents without overlays emit no model', async () => {
      createCategorizedAgent('review', 'categorized', {
        name: 'categorized',
        description: 'No overlay agent',
      })
      createAgent(path.join(bundledDir, 'agents'), 'uncategorized', {
        name: 'uncategorized',
        description: 'No category agent',
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.categorized?.model).toBeUndefined()
      expect(config.agent?.uncategorized?.temperature).toBeUndefined()
      expect(config.agent?.uncategorized?.model).toBeUndefined()
    })

    test('explicit markdown model remains on uncategorized agents', async () => {
      createAgent(path.join(bundledDir, 'agents'), 'standalone', {
        name: 'standalone',
        description: 'No category agent',
        model: 'openai/gpt-4',
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.standalone?.model).toBe('openai/gpt-4')
    })

    test('exact model: null overlay restores parent-model inheritance', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: {
          'correctness-reviewer': { model: null },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.model).toBeUndefined()
    })

    test('category model: null overlay restores parent-model inheritance', async () => {
      createCategorizedAgent('review', 'first-reviewer', {
        name: 'first-reviewer',
        description: 'First reviewer',
      })
      createCategorizedAgent('review', 'second-reviewer', {
        name: 'second-reviewer',
        description: 'Second reviewer',
      })
      writeCustomSystematicConfig({
        categories: {
          review: { model: null },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['first-reviewer']?.model).toBeUndefined()
      expect(config.agent?.['second-reviewer']?.model).toBeUndefined()
    })

    test('exact model string overrides category model: null opt-out', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        categories: { review: { model: null } },
        agents: {
          'correctness-reviewer': {
            model: 'openrouter/anthropic/claude-sonnet-4',
          },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      // Exact overlay string model beats category null opt-out
      expect(config.agent?.['correctness-reviewer']?.model).toBe(
        'openrouter/anthropic/claude-sonnet-4',
      )
    })

    test('exact model overlay emits its configured model', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: {
          'correctness-reviewer': {
            model: 'openrouter/anthropic/claude-sonnet-4',
          },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.model).toBe(
        'openrouter/anthropic/claude-sonnet-4',
      )
    })

    test('category model overlay emits its configured model for every agent', async () => {
      createCategorizedAgent('review', 'first-reviewer', {
        name: 'first-reviewer',
        description: 'First reviewer',
      })
      createCategorizedAgent('review', 'second-reviewer', {
        name: 'second-reviewer',
        description: 'Second reviewer',
      })
      writeCustomSystematicConfig({
        categories: {
          review: { model: 'openai/gpt-4o' },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['first-reviewer']?.model).toBe('openai/gpt-4o')
      expect(config.agent?.['second-reviewer']?.model).toBe('openai/gpt-4o')
    })

    test('native same-name replacement preserves native model-free config', async () => {
      createCategorizedAgent('review', 'native-replaced', {
        name: 'native-replaced',
        description: 'Bundled description',
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {
        agent: {
          'native-replaced': {
            description: 'Native owns this key',
            prompt: 'Native prompt',
          },
        },
      }
      await handler(config)

      expect(config.agent?.['native-replaced']?.model).toBeUndefined()
      expect(config.agent?.['native-replaced']?.description).toBe(
        'Native owns this key',
      )
    })

    test('built-in temperature overrides bundled markdown unless category or exact overlay is stronger', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
        temperature: 0.9,
      })
      createCategorizedAgent('review', 'security-reviewer', {
        name: 'security-reviewer',
        description: 'Security reviewer',
        temperature: 0.9,
      })
      writeSystematicConfig({
        categories: { review: { temperature: 0.25 } },
        agents: { 'correctness-reviewer': { temperature: 0.05 } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.temperature).toBe(0.05)
      expect(config.agent?.['security-reviewer']?.temperature).toBe(0.25)
    })

    describe('an ordered allow list in frontmatter', () => {
      const LISTED_TOOLS = [
        'read',
        'grep',
        'glob',
        'bash',
        'webfetch',
        'systematic_search',
        'execute',
      ]
      const BLOCK_ORDER = ['*', ...LISTED_TOOLS, 'external_directory']

      function writeAllowListReviewer(): void {
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reads with an ordered allow list',
          permission: {
            '*': 'deny',
            ...Object.fromEntries(LISTED_TOOLS.map((tool) => [tool, 'allow'])),
            external_directory: 'allow',
          },
        })
      }

      async function emittedPermission(): Promise<
        Record<string, unknown> | undefined
      > {
        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })
        const config: Config = {}
        await handler(config)
        return withoutChildControlKeys(
          readEmittedAgentPermission(config.agent?.['correctness-reviewer']),
        )
      }

      test('without an overlay the block is emitted as written, in order, with external_directory after the wildcard', async () => {
        writeAllowListReviewer()

        const permission = await emittedPermission()

        expect(Object.entries(permission ?? {})).toEqual(
          BLOCK_ORDER.map((tool) => [tool, tool === '*' ? 'deny' : 'allow']),
        )
      })

      test('an overlay bash: deny leaves bash denied, as the rule map for that tool', async () => {
        writeAllowListReviewer()
        writeCustomSystematicConfig({
          agents: { 'correctness-reviewer': { permission: { bash: 'deny' } } },
        })

        const permission = await emittedPermission()

        expect(Object.keys(permission ?? {})).toEqual(BLOCK_ORDER)
        expect(permission?.bash).toEqual({ '*': 'deny' })
        expect(permission?.read).toEqual({ '*': 'allow' })
        expect(permission?.['*']).toEqual({ '*': 'deny' })
        expect(permission?.external_directory).toEqual({ '*': 'allow' })
      })

      test('an overlay systematic_skill: allow is emitted after every rule of the block', async () => {
        writeAllowListReviewer()
        writeCustomSystematicConfig({
          agents: {
            'correctness-reviewer': {
              permission: { systematic_skill: 'allow' },
            },
          },
        })

        const permission = await emittedPermission()

        expect(Object.keys(permission ?? {})).toEqual([
          ...BLOCK_ORDER,
          'systematic_skill',
        ])
        expect(permission?.systematic_skill).toEqual({ '*': 'allow' })
      })

      test("an overlay '*': deny is emitted after the listed allows and turns them off", async () => {
        writeAllowListReviewer()
        writeCustomSystematicConfig({
          agents: { 'correctness-reviewer': { permission: { '*': 'deny' } } },
        })

        const permission = await emittedPermission()

        expect(Object.keys(permission ?? {})).toEqual(BLOCK_ORDER)
        expect(permission?.['*']).toEqual({ '*': 'deny' })
        const rules = emittedRules(permission)
        for (const tool of [...LISTED_TOOLS, 'external_directory']) {
          expect(evaluate(rules, tool, 'x')).toBe('deny')
        }
      })

      test("an overlay '*': ask is emitted after the listed allows and overrides them", async () => {
        writeAllowListReviewer()
        writeCustomSystematicConfig({
          agents: { 'correctness-reviewer': { permission: { '*': 'ask' } } },
        })

        const rules = emittedRules(await emittedPermission())

        for (const tool of [...LISTED_TOOLS, 'external_directory']) {
          expect(evaluate(rules, tool, 'x')).toBe('ask')
        }
      })
    })

    describe('an overlay rule for a tool the shipped reviewer block names', () => {
      async function shippedReviewerRules(
        systematicConfig: Record<string, unknown>,
      ): Promise<PermissionRule[]> {
        const reviewerDir = path.join(bundledDir, 'agents', 'review')
        fs.mkdirSync(reviewerDir, { recursive: true })
        fs.copyFileSync(
          path.join(
            import.meta.dir,
            '../../agents/review/correctness-reviewer.md',
          ),
          path.join(reviewerDir, 'correctness-reviewer.md'),
        )
        writeCustomSystematicConfig(systematicConfig)
        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })
        const config: Config = {}
        await handler(config)
        return emittedRules(
          readEmittedAgentPermission(config.agent?.['correctness-reviewer']),
        )
      }

      test("under a category '*': deny, an agent allow for a tool the block names is allowed", async () => {
        const rules = await shippedReviewerRules({
          categories: { review: { permission: { '*': 'deny' } } },
          agents: {
            'correctness-reviewer': {
              permission: { systematic_skill: 'allow' },
            },
          },
        })

        expect(evaluate(rules, 'systematic_skill', '*')).toBe('allow')
        expect(evaluate(rules, 'edit', 'src/a.ts')).toBe('deny')
        expect(evaluate(rules, 'task', '*')).toBe('deny')
      })

      test("under a category '*': allow, an agent deny for a tool the block names stays denied", async () => {
        const rules = await shippedReviewerRules({
          categories: { review: { permission: { '*': 'allow' } } },
          agents: { 'correctness-reviewer': { permission: { edit: 'deny' } } },
        })

        expect(evaluate(rules, 'edit', 'src/a.ts')).toBe('deny')
        expect(evaluate(rules, 'webfetch', 'https://example.com')).toBe('allow')
      })

      test("a category wildcard name that matches a tool the block names does not beat the agent's deny, and nothing is reported", async () => {
        const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
        try {
          const rules = await shippedReviewerRules({
            categories: { review: { permission: { 'ed*': 'allow' } } },
            agents: {
              'correctness-reviewer': { permission: { edit: 'deny' } },
            },
          })

          expect(evaluate(rules, 'edit', 'src/a.ts')).toBe('deny')
          expect(evaluate(rules, 'edx', 'y')).toBe('allow')
          expect(
            warnSpy.mock.calls.filter((call) =>
              String(call[0]).includes('written order'),
            ),
          ).toHaveLength(0)
        } finally {
          warnSpy.mockRestore()
        }
      })

      test('a scoped agent rule written after such a category wildcard name is reported once, naming the reviewer', async () => {
        const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
        try {
          await shippedReviewerRules({
            categories: { review: { permission: { 'ed*': 'allow' } } },
            agents: {
              'correctness-reviewer': {
                permission: { edit: { 'src/**': 'deny' } },
              },
            },
          })

          const warnings = warnSpy.mock.calls
            .map((call) => String(call[0]))
            .filter((message) => message.includes('written order'))
          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain('"correctness-reviewer"')
        } finally {
          warnSpy.mockRestore()
        }
      })

      test("an unrelated wildcard name in the category does not undo that: the agent's edit deny still holds", async () => {
        const rules = await shippedReviewerRules({
          categories: {
            review: { permission: { '*': 'allow', 'mcp_*': 'ask' } },
          },
          agents: { 'correctness-reviewer': { permission: { edit: 'deny' } } },
        })

        expect(evaluate(rules, 'edit', 'src/a.ts')).toBe('deny')
        expect(evaluate(rules, 'mcp_x', 'y')).toBe('ask')
        expect(evaluate(rules, 'webfetch', 'https://example.com')).toBe('allow')
      })
    })

    test('managed skills shortcut emits ordered deny-all then allow-selected rules', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'ce:review', 'Review skill')
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: { 'correctness-reviewer': { skills: ['ce:review'] } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(
        readEmittedAgentPermission(config.agent?.['correctness-reviewer'])
          ?.skill,
      ).toEqual({
        '*': 'deny',
        'ce:review': 'allow',
      })
    })

    test('managed empty skills emits deny-all and omitted skills inherit weaker behavior', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'ce:review', 'Review skill')
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      createCategorizedAgent('review', 'security-reviewer', {
        name: 'security-reviewer',
        description: 'Security reviewer',
      })
      writeCustomSystematicConfig({
        categories: { review: { skills: ['ce:review'] } },
        agents: { 'correctness-reviewer': { skills: [] } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(
        readEmittedAgentPermission(config.agent?.['correctness-reviewer'])
          ?.skill,
      ).toEqual({
        'ce:review': 'allow',
        '*': 'deny',
      })
      expect(
        readEmittedAgentPermission(config.agent?.['security-reviewer'])?.skill,
      ).toEqual({
        '*': 'deny',
        'ce:review': 'allow',
      })
    })

    test('permission rules concatenate weakest to strongest so exact skills override category skills', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'skill-a', 'Skill A')
      createSkill(path.join(bundledDir, 'skills'), 'skill-b', 'Skill B')
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        categories: {
          review: { skills: ['skill-a', 'skill-b'] },
        },
        agents: { 'correctness-reviewer': { skills: ['skill-a'] } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(
        readEmittedAgentPermission(config.agent?.['correctness-reviewer'])
          ?.skill,
      ).toEqual({
        'skill-b': 'allow',
        'systematic:skill-b': 'allow',
        '*': 'deny',
        'skill-a': 'allow',
        'systematic:skill-a': 'allow',
      })
    })

    test('exact permission.skill can override category skills and exact skills can override category permission.skill', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'skill-a', 'Skill A')
      createCategorizedAgent('review', 'security-reviewer', {
        name: 'security-reviewer',
        description: 'Explicit exact',
      })
      createCategorizedAgent('review', 'performance-reviewer', {
        name: 'performance-reviewer',
        description: 'Managed exact',
      })
      writeCustomSystematicConfig({
        categories: {
          review: {
            skills: ['skill-a'],
            permission: { bash: 'deny' },
          },
        },
        agents: {
          'security-reviewer': {
            permission: { skill: { 'skill-a': 'deny' } },
          },
          'performance-reviewer': { skills: ['skill-a'] },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(
        readEmittedAgentPermission(config.agent?.['security-reviewer'])?.skill,
      ).toEqual({
        '*': 'deny',
        'skill-a': 'deny',
      })
      expect(
        readEmittedAgentPermission(config.agent?.['security-reviewer'])?.bash,
      ).toEqual({
        '*': 'deny',
      })
      expect(
        readEmittedAgentPermission(config.agent?.['performance-reviewer'])
          ?.skill,
      ).toEqual({
        '*': 'deny',
        'skill-a': 'allow',
        'systematic:skill-a': 'allow',
      })
    })

    test('exact managed skills override category permission.skill denial through last-match order', async () => {
      createSkill(path.join(bundledDir, 'skills'), 'skill-a', 'Skill A')
      createCategorizedAgent('review', 'performance-reviewer', {
        name: 'performance-reviewer',
        description: 'Managed exact',
      })
      writeCustomSystematicConfig({
        categories: {
          review: {
            permission: { skill: { 'skill-a': 'deny' } },
          },
        },
        agents: {
          'performance-reviewer': { skills: ['skill-a'] },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(
        readEmittedAgentPermission(config.agent?.['performance-reviewer'])
          ?.skill,
      ).toEqual({
        '*': 'deny',
        'skill-a': 'allow',
        'systematic:skill-a': 'allow',
      })
    })

    describe('skill permissions cover both skill tools', () => {
      // OpenCode v1 has two skill tools that ask under different names: the
      // native `skill` tool asks with the bare name, and `systematic_skill`
      // asks with `systematic:<name>`. A rule only reaches the tool whose name
      // form it uses, so the emitted config has to carry both forms.

      function newHandler() {
        return createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })
      }

      function skillRulesOf(config: Config, agent: string) {
        return Object.entries(
          readEmittedAgentPermission(config.agent?.[agent])?.skill ?? {},
        )
      }

      function topLevelSkill(config: Config): unknown {
        const permission = (config as { permission?: Record<string, unknown> })
          .permission
        return permission?.skill
      }

      function seedReviewers(): void {
        createSkill(path.join(bundledDir, 'skills'), 'skill-a', 'Skill A')
        createSkill(path.join(bundledDir, 'skills'), 'skill-b', 'Skill B')
        createSkill(path.join(bundledDir, 'skills'), 'ce:review', 'Review')
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reviews correctness',
        })
        createCategorizedAgent('review', 'security-reviewer', {
          name: 'security-reviewer',
          description: 'Security reviewer',
        })
      }

      test('a managed skills list allows each skill under both name forms, after the deny-all', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          agents: {
            'correctness-reviewer': { skills: ['skill-b', 'skill-a'] },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'correctness-reviewer')).toEqual([
          ['*', 'deny'],
          ['skill-b', 'allow'],
          ['systematic:skill-b', 'allow'],
          ['skill-a', 'allow'],
          ['systematic:skill-a', 'allow'],
        ])
      })

      test('a skill whose name already carries a colon is not given a second entry', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          agents: { 'correctness-reviewer': { skills: ['ce:review'] } },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'correctness-reviewer')).toEqual([
          ['*', 'deny'],
          ['ce:review', 'allow'],
        ])
      })

      test('a later explicit deny for the skill still wins over the list, in both forms', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          categories: { review: { skills: ['skill-a'] } },
          agents: {
            'security-reviewer': {
              permission: {
                skill: { 'skill-a': 'deny', 'systematic:skill-a': 'deny' },
              },
            },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'security-reviewer')).toEqual([
          ['*', 'deny'],
          ['skill-a', 'deny'],
          ['systematic:skill-a', 'deny'],
        ])
      })

      test('a skill rule the user wrote by hand is not mirrored to the other name form', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          agents: {
            'correctness-reviewer': {
              permission: { skill: { 'skill-a': 'allow', 'skill-b': 'deny' } },
            },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'correctness-reviewer')).toEqual([
          ['skill-a', 'allow'],
          ['skill-b', 'deny'],
        ])
      })

      test('a disabled skill is denied at the top level under both name forms', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })

        const config: Config = {}
        await newHandler()(config)

        expect(topLevelSkill(config)).toEqual({
          'git-worktree': 'deny',
          'systematic:git-worktree': 'deny',
        })
      })

      test('a disabled skill whose name carries a colon is denied once', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['ce:plan'] })

        const config: Config = {}
        await newHandler()(config)

        expect(topLevelSkill(config)).toEqual({ 'ce:plan': 'deny' })
      })

      test('with nothing disabled the config gains no permission block', async () => {
        seedReviewers()

        const config: Config = {}
        await newHandler()(config)

        expect(config).not.toHaveProperty('permission')
      })

      test('the own top-level permission rules of the user survive, and the denies land after them', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })

        const config = {
          permission: {
            edit: 'deny',
            bash: { '*': 'ask' },
            skill: { 'my-skill': 'allow', '*': 'ask' },
          },
        } as unknown as Config
        await newHandler()(config)

        const permission = (config as { permission: Record<string, unknown> })
          .permission
        expect(permission.edit).toBe('deny')
        expect(permission.bash).toEqual({ '*': 'ask' })
        expect(Object.entries(permission.skill as object)).toEqual([
          ['my-skill', 'allow'],
          ['*', 'ask'],
          ['git-worktree', 'deny'],
          ['systematic:git-worktree', 'deny'],
        ])
      })

      test('a string shorthand for the skill rules keeps its meaning as the * rule', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })

        const config = { permission: { skill: 'ask' } } as unknown as Config
        await newHandler()(config)

        expect(Object.entries(topLevelSkill(config) as object)).toEqual([
          ['*', 'ask'],
          ['git-worktree', 'deny'],
          ['systematic:git-worktree', 'deny'],
        ])
      })

      test('a string shorthand for the whole permission keeps its meaning as the * rule', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })

        const config = { permission: 'allow' } as unknown as Config
        await newHandler()(config)

        expect((config as { permission: unknown }).permission).toEqual({
          '*': 'allow',
          skill: {
            'git-worktree': 'deny',
            'systematic:git-worktree': 'deny',
          },
        })
      })

      test('a rule the user already wrote for a disabled skill is left as it is', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })

        const config = {
          permission: { skill: { 'git-worktree': 'ask' } },
        } as unknown as Config
        await newHandler()(config)

        expect(topLevelSkill(config)).toEqual({
          'git-worktree': 'ask',
          'systematic:git-worktree': 'deny',
        })
      })

      test('running the hook again on the same config changes nothing', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          disabled_skills: ['git-worktree'],
          agents: { 'correctness-reviewer': { skills: ['skill-a'] } },
        })
        const handler = newHandler()

        const config = {
          permission: { skill: { 'my-skill': 'allow' } },
        } as unknown as Config
        await handler(config)
        const first = JSON.stringify(config)
        await handler(config)
        await newHandler()(config)

        expect(JSON.stringify(config)).toBe(first)
      })

      test('re-enabling the skill removes its denies and leaves the user rules', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })
        const handler = newHandler()

        const config = {
          permission: { skill: { 'my-skill': 'allow' } },
        } as unknown as Config
        await handler(config)
        expect(topLevelSkill(config)).toHaveProperty('git-worktree')

        writeCustomSystematicConfig({ disabled_skills: [] })
        await handler(config)

        expect(topLevelSkill(config)).toEqual({ 'my-skill': 'allow' })
      })

      test('re-enabling every skill removes the permission block the hook created', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })
        const handler = newHandler()

        const config: Config = {}
        await handler(config)
        expect(config).toHaveProperty('permission')

        writeCustomSystematicConfig({ disabled_skills: [] })
        await handler(config)

        expect(config).not.toHaveProperty('permission')
      })

      test('a deny the user wrote for the skill is not removed when it is re-enabled', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })
        const handler = newHandler()

        const config = {
          permission: { skill: { 'git-worktree': 'deny' } },
        } as unknown as Config
        await handler(config)
        expect(topLevelSkill(config)).toEqual({
          'git-worktree': 'deny',
          'systematic:git-worktree': 'deny',
        })

        writeCustomSystematicConfig({ disabled_skills: [] })
        await handler(config)

        expect(topLevelSkill(config)).toEqual({ 'git-worktree': 'deny' })
      })

      test('a hand-written bare allow that beats a category list is not mirrored over an explicit prefixed deny', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          categories: { review: { skills: ['skill-a'] } },
          agents: {
            'security-reviewer': {
              permission: {
                skill: { 'systematic:skill-a': 'deny', 'skill-a': 'allow' },
              },
            },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'security-reviewer')).toEqual([
          ['*', 'deny'],
          ['systematic:skill-a', 'deny'],
          ['skill-a', 'allow'],
        ])
      })

      test('a list written after an explicit prefixed deny is mirrored over it, so the list wins', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          categories: {
            review: { permission: { skill: { 'systematic:skill-a': 'deny' } } },
          },
          agents: { 'security-reviewer': { skills: ['skill-a'] } },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'security-reviewer')).toEqual([
          ['*', 'deny'],
          ['skill-a', 'allow'],
          ['systematic:skill-a', 'allow'],
        ])
      })

      test('a list written after an explicit prefixed ask allows the skill under both name forms', async () => {
        createSkill(
          path.join(bundledDir, 'skills'),
          'git-worktree',
          'Worktrees',
        )
        createCategorizedAgent('review', 'security-reviewer', {
          name: 'security-reviewer',
          description: 'Security reviewer',
        })
        writeCustomSystematicConfig({
          categories: {
            review: {
              permission: { skill: { 'systematic:git-worktree': 'ask' } },
            },
          },
          agents: { 'security-reviewer': { skills: ['git-worktree'] } },
        })

        const config: Config = {}
        await newHandler()(config)

        const rules = emittedRules(
          readEmittedAgentPermission(config.agent?.['security-reviewer']),
        )
        expect(evaluate(rules, 'skill', 'systematic:git-worktree')).toBe(
          'allow',
        )
        expect(evaluate(rules, 'skill', 'git-worktree')).toBe('allow')
        expect(evaluate(rules, 'skill', 'skill-b')).toBe('deny')
      })

      test('an explicit prefixed ask or deny written after the list still wins', async () => {
        createSkill(
          path.join(bundledDir, 'skills'),
          'git-worktree',
          'Worktrees',
        )
        createCategorizedAgent('review', 'security-reviewer', {
          name: 'security-reviewer',
          description: 'Security reviewer',
        })
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reviews correctness',
        })
        writeCustomSystematicConfig({
          categories: { review: { skills: ['git-worktree'] } },
          agents: {
            'security-reviewer': {
              permission: { skill: { 'systematic:git-worktree': 'ask' } },
            },
            'correctness-reviewer': {
              permission: { skill: { 'systematic:git-worktree': 'deny' } },
            },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        const asked = emittedRules(
          readEmittedAgentPermission(config.agent?.['security-reviewer']),
        )
        const denied = emittedRules(
          readEmittedAgentPermission(config.agent?.['correctness-reviewer']),
        )
        expect(evaluate(asked, 'skill', 'systematic:git-worktree')).toBe('ask')
        expect(evaluate(asked, 'skill', 'git-worktree')).toBe('allow')
        expect(evaluate(denied, 'skill', 'systematic:git-worktree')).toBe(
          'deny',
        )
        expect(evaluate(denied, 'skill', 'git-worktree')).toBe('allow')
      })

      test('a list allow followed by a hand-written prefixed deny keeps the deny', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          categories: { review: { skills: ['skill-a'] } },
          agents: {
            'security-reviewer': {
              permission: { skill: { 'systematic:skill-a': 'deny' } },
            },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'security-reviewer')).toEqual([
          ['*', 'deny'],
          ['skill-a', 'allow'],
          ['systematic:skill-a', 'deny'],
        ])
      })

      test('a hand-written prefixed allow is kept as written and not duplicated', async () => {
        seedReviewers()
        writeCustomSystematicConfig({
          categories: { review: { skills: ['skill-a'] } },
          agents: {
            'security-reviewer': {
              permission: { skill: { 'systematic:skill-a': 'allow' } },
            },
          },
        })

        const config: Config = {}
        await newHandler()(config)

        expect(skillRulesOf(config, 'security-reviewer')).toEqual([
          ['*', 'deny'],
          ['skill-a', 'allow'],
          ['systematic:skill-a', 'allow'],
        ])
      })

      test('replacing permission.skill between runs does not let re-enabling delete the new deny', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })
        const handler = newHandler()

        const config: Config = {}
        await handler(config)
        ;(config as { permission: Record<string, unknown> }).permission.skill =
          {
            'git-worktree': 'deny',
          }

        writeCustomSystematicConfig({ disabled_skills: [] })
        await handler(config)

        expect(topLevelSkill(config)).toEqual({ 'git-worktree': 'deny' })
      })

      test('replacing the whole permission between runs does not let re-enabling delete the new deny', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })
        const handler = newHandler()

        const config: Config = {}
        await handler(config)
        ;(config as { permission: unknown }).permission = {
          skill: { 'git-worktree': 'deny', 'systematic:git-worktree': 'deny' },
        }

        writeCustomSystematicConfig({ disabled_skills: [] })
        await handler(config)

        expect(topLevelSkill(config)).toEqual({
          'git-worktree': 'deny',
          'systematic:git-worktree': 'deny',
        })
      })

      test('after a replacement, a skill that is still disabled does not get a second copy of its denies', async () => {
        seedReviewers()
        writeCustomSystematicConfig({ disabled_skills: ['git-worktree'] })
        const handler = newHandler()

        const config: Config = {}
        await handler(config)
        ;(config as { permission: Record<string, unknown> }).permission.skill =
          {
            'my-skill': 'allow',
          }
        await handler(config)

        expect(Object.entries(topLevelSkill(config) as object)).toEqual([
          ['my-skill', 'allow'],
          ['git-worktree', 'deny'],
          ['systematic:git-worktree', 'deny'],
        ])
      })

      test('a managed skills list that names a disabled skill is rejected', async () => {
        createSkill(path.join(bundledDir, 'skills'), 'git-worktree', 'Worktree')
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reviews correctness',
        })
        writeCustomSystematicConfig({
          disabled_skills: ['git-worktree'],
          agents: { 'correctness-reviewer': { skills: ['git-worktree'] } },
        })

        const config: Config = {}
        await expect(newHandler()(config)).rejects.toThrow(/git-worktree/)
        expect(config).not.toHaveProperty('permission')
      })
    })

    test('category overlay skips native replacement and applies to other bundled agents', async () => {
      createCategorizedAgent('review', 'native-replacement', {
        name: 'native-replacement',
        description: 'Native replacement',
      })
      createCategorizedAgent('review', 'other-reviewer', {
        name: 'other-reviewer',
        description: 'Other reviewer',
      })
      writeSystematicConfig({ categories: { review: { temperature: 0.22 } } })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {
        agent: {
          'native-replacement': { description: 'Native', prompt: 'Native' },
        },
      }
      await handler(config)

      expect(config.agent?.['native-replacement']?.description).toBe('Native')
      expect(config.agent?.['other-reviewer']?.temperature).toBe(0.22)
    })

    test('disabled exact overlay has no emitted config', async () => {
      createCategorizedAgent('workflow', 'spec-flow-analyzer', {
        name: 'spec-flow-analyzer',
        description: 'Helper',
      })
      writeSystematicConfig({
        agents: { 'spec-flow-analyzer': { disable: true } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['spec-flow-analyzer']).toBeUndefined()
    })

    test('invalid overlay leaves config surfaces unmodified', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: { 'correctness-reviewer': { skills: ['missing-skill'] } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config = {
        agent: { native: { description: 'Native', prompt: 'Native' } },
        command: { native: { description: 'Native', template: 'Native' } },
        skills: { paths: ['/existing/skills'] },
        mcp: { local: { type: 'local', command: ['echo'] } },
      } as unknown as Config
      const before = structuredClone(config)

      await expect(handler(config)).rejects.toThrow(/missing-skill/)

      expect(config).toEqual(before)
    })

    test('loads project config from systematic.jsonc with comments', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeSystematicJsoncConfig(
        '{\n  // JSONC config with comment\n  "categories": {\n    "review": { "temperature": 0.33 }\n  }\n}\n',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.temperature).toBe(0.33)
    })

    // A project config that fails validation is skipped, not fatal: the
    // handler resolves and warns once, naming the file and the failing field.
    test('malformed systematic.json is skipped with one warning that names the file and the field', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeSystematicConfig({ disabled_skills: 'not-an-array' })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      const expectedConfigPath = path.join(
        projectDir,
        '.opencode/systematic.json',
      )
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await handler(config)
        await handler({})
        const warnings = warnSpy.mock.calls.map((call) => String(call[0]))
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain(expectedConfigPath)
        expect(warnings[0]).toContain('disabled_skills')
      } finally {
        warnSpy.mockRestore()
      }
      expect(config.agent?.['correctness-reviewer']).toBeDefined()
    })

    // An invalid project field must not discard a trusted custom-config
    // permission/model overlay restricting a bundled agent: skipping the
    // project file leaves every trusted restriction in force.
    test('invalid project disabled_skills does not discard a trusted permission/model overlay (the restriction stays in force)', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: {
          'correctness-reviewer': {
            model: 'private/local',
            permission: { bash: 'deny' },
          },
        },
      })
      writeSystematicConfig({ disabled_skills: 'not-an-array' })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await handler(config)
      } finally {
        warnSpy.mockRestore()
      }

      // The agent is emitted with the trusted pin and deny rule, never as an
      // unrestricted (default permission, no model pin) entry.
      const agent = config.agent?.['correctness-reviewer']
      expect(agent?.model).toBe('private/local')
      expect(agent?.permission?.bash).toEqual({ '*': 'deny' })
    })

    // Malformed (unparsable) project JSON must not discard a trusted
    // user-config disabled_agents entry.
    test('malformed project JSON does not discard a trusted disabled_agents entry (the agent stays disabled)', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      const userConfigDir = path.join(testDir, 'home', '.config/opencode')
      fs.mkdirSync(userConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(userConfigDir, 'systematic.json'),
        JSON.stringify({ disabled_agents: ['correctness-reviewer'] }),
      )
      fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
      fs.writeFileSync(
        path.join(projectDir, '.opencode/systematic.json'),
        '{ this is not valid json',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await handler(config)
      } finally {
        warnSpy.mockRestore()
      }

      // The agent the user disabled was not re-registered.
      expect(config.agent?.['correctness-reviewer']).toBeUndefined()
    })

    test('removed docs category does not prevent all bundled agents from being emitted', async () => {
      createCategorizedAgent('review', 'review-agent', {
        name: 'review-agent',
        description: 'Review agent',
      })
      createCategorizedAgent('workflow', 'workflow-agent', {
        name: 'workflow-agent',
        description: 'Workflow agent',
      })
      writeCustomSystematicConfig({
        categories: { docs: { model: 'openai/gpt-4' } },
      })

      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })
      const config: Config = {}

      await expect(handler(config)).resolves.toEqual({
        orchestratorEmitted: false,
      })
      expect(config.agent).toHaveProperty('review-agent')
      expect(config.agent).toHaveProperty('workflow-agent')
      expect(warnSpy.mock.calls[0]?.[0]).toMatch(/categories\.docs/)
      warnSpy.mockRestore()
    })

    test('never-existed category still fails validation', async () => {
      createCategorizedAgent('review', 'review-agent', {
        name: 'review-agent',
        description: 'Review agent',
      })
      writeCustomSystematicConfig({
        categories: { bogus: { model: 'openai/gpt-4' } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      await expect(handler({})).rejects.toThrow(
        /categories\.bogus.*unknown bundled agent category.*Valid categories: review/,
      )
    })

    test('valid category overlays still apply alongside removed docs category', async () => {
      createCategorizedAgent('review', 'review-agent', {
        name: 'review-agent',
        description: 'Review agent',
      })
      writeCustomSystematicConfig({
        categories: {
          docs: { model: 'openai/gpt-4' },
          review: { model: 'openai/gpt-4' },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })
      const config: Config = {}

      await handler(config)

      expect(config.agent?.['review-agent']?.model).toBe('openai/gpt-4')
    })

    test('explicit frontmatter temperature is preserved', async () => {
      // An agent with explicit temperature: 0.5 in frontmatter must keep 0.5
      // after applyAgentOverlays.
      createAgent(path.join(bundledDir, 'agents'), 'test-agent', {
        name: 'test-agent',
        description: 'A test agent',
        temperature: 0.5,
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      // 0.5 is not the inferred value for 'test-agent' (which would be 0.3),
      // so this assertion fails before the fill-if-absent change.
      expect(config.agent?.['test-agent']?.temperature).toBe(0.5)
    })

    test('agent without explicit temperature leaves temperature unset', async () => {
      // An agent with no temperature in frontmatter has no runtime fallback;
      // the resolved config simply omits temperature.
      createAgent(path.join(bundledDir, 'agents'), 'security-sentinel', {
        name: 'security-sentinel',
        description: 'Security review agent',
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['security-sentinel']?.temperature).toBeUndefined()
    })

    test('user overlay temperature overrides explicit frontmatter temperature (precedence preserved)', async () => {
      // Proves the overlay layer is untouched: user overlay > explicit frontmatter.
      // Agent has explicit temperature: 0.5 in frontmatter; user overlay sets 0.9.
      // The resolved value must be 0.9 (overlay wins).
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
        temperature: 0.5,
      })
      writeSystematicConfig({
        agents: { 'correctness-reviewer': { temperature: 0.9 } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.temperature).toBe(0.9)
    })

    describe('discovered skills as commands', () => {
      function writeDiscoveredSkill(
        dir: string,
        name: string,
        opts: {
          description?: string
          disableModelInvocation?: boolean
        } = {},
      ): void {
        const skillDir = path.join(dir, name)
        fs.mkdirSync(skillDir, { recursive: true })
        const description = opts.description ?? `Description for ${name}`
        const extraFrontmatter =
          opts.disableModelInvocation === true
            ? 'disable-model-invocation: true\n'
            : ''
        fs.writeFileSync(
          path.join(skillDir, 'SKILL.md'),
          `---
name: ${name}
description: ${description}
${extraFrontmatter}---
# ${name}

Discovered body for ${name}.`,
        )
      }

      // `os.homedir()` is mocked to `<testDir>/home` for the whole suite, so the
      // injected home below is a different directory: a handler that ignored
      // `homeDir` would look in the mocked one and miss the skill planted here.
      function injectedHome(): string {
        return path.join(testDir, 'injected-home')
      }

      async function runHandler(
        xdg: string | undefined,
        overrides: { opencodeConfigDir?: string; homeDir?: string } = {},
      ): Promise<Config> {
        const config: Config = {}
        const previous = process.env.XDG_CONFIG_HOME
        if (xdg === undefined) delete process.env.XDG_CONFIG_HOME
        else process.env.XDG_CONFIG_HOME = xdg
        try {
          await createConfigHandler({
            directory: projectDir,
            bundledSkillsDir: path.join(bundledDir, 'skills'),
            bundledAgentsDir: path.join(bundledDir, 'agents'),
            bundledCommandsDir: path.join(bundledDir, 'commands'),
            ...overrides,
          })(config)
        } finally {
          if (previous === undefined) delete process.env.XDG_CONFIG_HOME
          else process.env.XDG_CONFIG_HOME = previous
        }
        return config
      }

      test('XDG_CONFIG_HOME: discovers skills in $XDG_CONFIG_HOME/opencode/skills, not under the injected home', async () => {
        const xdg = path.join(testDir, 'xdg')
        writeDiscoveredSkill(path.join(xdg, 'opencode/skills'), 'fromxdg')
        writeDiscoveredSkill(
          path.join(injectedHome(), '.config/opencode/skills'),
          'fromhome',
        )

        const config = await runHandler(xdg, { homeDir: injectedHome() })

        expect(config.command?.fromxdg).toBeDefined()
        expect(config.command?.fromhome).toBeUndefined()
      })

      test('no XDG_CONFIG_HOME: discovers skills under the injected home, not the process home', async () => {
        writeDiscoveredSkill(
          path.join(injectedHome(), '.config/opencode/skills'),
          'fromhome',
        )
        writeDiscoveredSkill(
          path.join(testDir, 'home/.config/opencode/skills'),
          'fromprocesshome',
        )

        const config = await runHandler(undefined, { homeDir: injectedHome() })

        expect(config.command?.fromhome).toBeDefined()
        expect(config.command?.fromprocesshome).toBeUndefined()
      })

      test('XDG_CONFIG_HOME: an explicit opencodeConfigDir still wins', async () => {
        const xdg = path.join(testDir, 'xdg')
        const explicit = path.join(testDir, 'explicit-config')
        writeDiscoveredSkill(path.join(xdg, 'opencode/skills'), 'fromxdg')
        writeDiscoveredSkill(path.join(explicit, 'skills'), 'fromexplicit')

        const config = await runHandler(xdg, {
          homeDir: injectedHome(),
          opencodeConfigDir: explicit,
        })

        expect(config.command?.fromexplicit).toBeDefined()
        expect(config.command?.fromxdg).toBeUndefined()
      })

      test('OPENCODE_CONFIG_DIR with surrounding whitespace: discovers skills in the trimmed directory and still in the user directory', async () => {
        const custom = path.join(testDir, 'custom-config')
        writeDiscoveredSkill(path.join(custom, 'skills'), 'fromcustom')
        writeDiscoveredSkill(
          path.join(injectedHome(), '.config/opencode/skills'),
          'fromuser',
        )
        const previous = process.env.OPENCODE_CONFIG_DIR
        process.env.OPENCODE_CONFIG_DIR = `  ${custom}  `
        try {
          const config = await runHandler(undefined, {
            homeDir: injectedHome(),
          })
          expect(config.command?.fromcustom).toBeDefined()
          expect(config.command?.fromuser).toBeDefined()
        } finally {
          if (previous === undefined) delete process.env.OPENCODE_CONFIG_DIR
          else process.env.OPENCODE_CONFIG_DIR = previous
        }
      })

      test('model-invocable discovered skill inlines its full body', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'foo', {
          description: 'A discovered skill',
        })

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        const command = config.command?.foo
        expect(command).toBeDefined()
        expect(command?.description).toBe('A discovered skill')
        expect(command?.template).toContain('<skill-instruction>')
        expect(command?.template).toContain('Base directory for this skill:')
        expect(command?.template).toContain('Discovered body for foo')
        expect(command?.template).toContain('<user-request>\n$ARGUMENTS')
        expect(command?.template).not.toContain('Load the "')
        // A skill that declares no routing field gets none. Routing fields
        // appear only through the validated rule in the routing tests below.
        expect(Object.keys(command ?? {}).sort()).toEqual([
          'description',
          'template',
        ])
      })

      test('command-only discovered skill (disable-model-invocation) inlines the body', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'bar', {
          description: 'A command-only skill',
          disableModelInvocation: true,
        })

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        const command = config.command?.bar
        expect(command).toBeDefined()
        expect(command?.description).toBe('A command-only skill')
        expect(command?.template).toContain('<skill-instruction>')
        expect(command?.template).toContain('Discovered body for bar')
        expect(command?.template).not.toContain('skill tool')
      })

      test('user-defined command of the same name survives untouched (R4)', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'foo')

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {
          command: {
            foo: {
              description: 'User command',
              template: 'User template',
            },
          },
        }
        await handler(config)

        expect(config.command?.foo?.description).toBe('User command')
        expect(config.command?.foo?.template).toBe('User template')
      })

      test('skills_as_commands: false disables discovered emission but keeps bundled', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'foo')
        createSkill(
          path.join(bundledDir, 'skills'),
          'bundled-skill',
          'A bundled skill',
        )
        writeSystematicConfig({ skills_as_commands: false })

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        expect(config.command?.foo).toBeUndefined()
        expect(config.command?.['systematic:bundled-skill']).toBeDefined()
      })

      test('running the handler twice yields identical config.command (idempotent)', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'foo')

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)
        const firstRun = JSON.parse(JSON.stringify(config.command))

        await handler(config)
        const secondRun = JSON.parse(JSON.stringify(config.command))

        expect(secondRun).toEqual(firstRun)
        expect(Object.keys(config.command ?? {})).toEqual(['foo'])
      })

      test('discovered-skill command persists after its skill is deleted from disk (unmarked, not refreshed)', async () => {
        const discoveredDir = path.join(projectDir, '.opencode/skills')
        writeDiscoveredSkill(discoveredDir, 'foo')

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)
        expect(config.command?.foo).toBeDefined()

        fs.rmSync(path.join(discoveredDir, 'foo'), {
          recursive: true,
          force: true,
        })

        // Discovered-skill commands carry no `(Systematic) ` marker, so the
        // drop-then-re-emit refresh never touches them: this is intentional,
        // since OpenCode rebuilds config in-memory on every launch anyway.
        await handler(config)
        expect(config.command?.foo).toBeDefined()
      })

      test('user-defined command of the same name still survives after the skill is removed (R4)', async () => {
        const discoveredDir = path.join(projectDir, '.opencode/skills')
        writeDiscoveredSkill(discoveredDir, 'foo')

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {
          command: {
            foo: {
              description: 'User command',
              template: 'User template',
            },
          },
        }
        await handler(config)
        expect(config.command?.foo?.description).toBe('User command')

        fs.rmSync(path.join(discoveredDir, 'foo'), {
          recursive: true,
          force: true,
        })

        await handler(config)
        expect(config.command?.foo?.description).toBe('User command')
        expect(config.command?.foo?.template).toBe('User template')
      })

      test('discovered skill command description has no Systematic prefix (honest attribution)', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'baz', {
          description: 'My own custom skill',
        })

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        expect(config.command?.baz?.description).toBe('My own custom skill')
        expect(config.command?.baz?.description).not.toContain('(Systematic')
      })

      test('discovered skill with user-invocable: false does not emit a command', async () => {
        const skillDir = path.join(projectDir, '.opencode/skills', 'hidden')
        fs.mkdirSync(skillDir, { recursive: true })
        fs.writeFileSync(
          path.join(skillDir, 'SKILL.md'),
          `---
name: hidden
description: A hidden discovered skill
user-invocable: false
---
# hidden

Discovered body for hidden.`,
        )

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        expect(config.command?.hidden).toBeUndefined()
      })

      test('disabled_commands suppresses a discovered-skill command', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'foo')
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'bar')
        writeSystematicConfig({ disabled_commands: ['foo'] })

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        expect(config.command?.foo).toBeUndefined()
        expect(config.command?.bar).toBeDefined()
      })

      test('discovered skill without user-invocable field still emits a command', async () => {
        writeDiscoveredSkill(
          path.join(projectDir, '.opencode/skills'),
          'visible',
        )

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        expect(config.command?.visible).toBeDefined()
      })

      test('bundled systematic:/ce: commands still emitted with discovery enabled', async () => {
        writeDiscoveredSkill(path.join(projectDir, '.opencode/skills'), 'foo')
        createSkill(
          path.join(bundledDir, 'skills'),
          'ce:review',
          'A review skill',
        )

        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })

        const config: Config = {}
        await handler(config)

        expect(config.command?.['ce:review']).toBeDefined()
        expect(config.command?.foo).toBeDefined()
      })

      describe('routing fields', () => {
        function writeRouted(name: string, routing: string): void {
          const skillDir = path.join(projectDir, '.claude/skills', name)
          fs.mkdirSync(skillDir, { recursive: true })
          fs.writeFileSync(
            path.join(skillDir, 'SKILL.md'),
            `---\nname: ${name}\ndescription: Routed ${name}\n${routing}---\n# ${name}\n\nBody.`,
          )
        }

        function newHandler() {
          return createConfigHandler({
            directory: projectDir,
            bundledSkillsDir: path.join(bundledDir, 'skills'),
            bundledAgentsDir: path.join(bundledDir, 'agents'),
            bundledCommandsDir: path.join(bundledDir, 'commands'),
          })
        }

        async function emitted(
          name: string,
          routing: string,
          incoming: Config = {},
        ) {
          writeRouted(name, routing)
          const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
          try {
            await newHandler()(incoming)
            const warnings = warnSpy.mock.calls.map((call) => String(call[0]))
            return { command: incoming.command?.[name], warnings }
          } finally {
            warnSpy.mockRestore()
          }
        }

        test('context: fork alone becomes subtask: true', async () => {
          const { command, warnings } = await emitted('r', 'context: fork\n')
          expect(command?.subtask).toBe(true)
          expect(command).not.toHaveProperty('agent')
          expect(command).not.toHaveProperty('model')
          expect(warnings).toEqual([])
        })

        test('an explicit subtask: false survives conversion', async () => {
          const { command, warnings } = await emitted('r', 'subtask: false\n')
          expect(command?.subtask).toBe(false)
          expect(command).not.toHaveProperty('agent')
          expect(warnings).toEqual([])
        })

        test('fork with a built-in agent keeps the agent', async () => {
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: general\n',
          )
          expect(command?.subtask).toBe(true)
          expect(command?.agent).toBe('general')
          expect(warnings).toEqual([])
        })

        test('fork with a Claude agent type drops the agent with a diagnostic', async () => {
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: Explore\n',
          )
          expect(command?.subtask).toBe(true)
          expect(command).not.toHaveProperty('agent')
          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain(
            'skill "r" sets agent "Explore", which is not an OpenCode agent; it is ignored.',
          )
        })

        test('agent matching is exact and case-sensitive', async () => {
          const { command } = await emitted(
            'r',
            'context: fork\nagent: General\n',
          )
          expect(command).not.toHaveProperty('agent')
        })

        test('an agent without a subtask is dropped with a diagnostic', async () => {
          const { command, warnings } = await emitted('r', 'agent: plan\n')
          expect(command).not.toHaveProperty('agent')
          expect(command).not.toHaveProperty('subtask')
          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain('skill "r" sets agent "plan"')
          expect(warnings[0]).toContain('subtask')
        })

        test('an explicit subtask: false with an agent drops the agent', async () => {
          const { command, warnings } = await emitted(
            'r',
            'subtask: false\nagent: plan\n',
          )
          expect(command?.subtask).toBe(false)
          expect(command).not.toHaveProperty('agent')
          expect(warnings).toHaveLength(1)
        })

        test('fork with a user-configured agent keeps the agent', async () => {
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: my-reviewer\n',
            { agent: { 'my-reviewer': { description: 'Mine' } } },
          )
          expect(command?.agent).toBe('my-reviewer')
          expect(warnings).toEqual([])
        })

        test('fork with a bundled Systematic agent keeps the agent', async () => {
          createAgent(
            path.join(bundledDir, 'agents'),
            'fixture-helper',
            'Fixture helper agent',
          )
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: fixture-helper\n',
          )
          expect(command?.agent).toBe('fixture-helper')
          expect(warnings).toEqual([])
        })

        test('a disabled agent is not a known agent', async () => {
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: general\n',
            { agent: { general: { disable: true } } },
          )
          expect(command).not.toHaveProperty('agent')
          expect(warnings).toHaveLength(1)
        })

        test('a model alias is dropped with a diagnostic', async () => {
          const { command, warnings } = await emitted('r', 'model: sonnet\n')
          expect(command).not.toHaveProperty('model')
          expect(warnings).toHaveLength(1)
          expect(warnings[0]).toContain(
            'skill "r" sets model "sonnet", which is not in provider/model form; it is ignored.',
          )
        })

        test('model: inherit is dropped', async () => {
          const { command, warnings } = await emitted('r', 'model: inherit\n')
          expect(command).not.toHaveProperty('model')
          expect(warnings).toHaveLength(1)
        })

        test.each(['/model', 'provider/', '/'])(
          'model "%s" with an empty side is dropped',
          async (model) => {
            const { command } = await emitted('r', `model: ${model}\n`)
            expect(command).not.toHaveProperty('model')
          },
        )

        test('a provider/model value is kept', async () => {
          const { command, warnings } = await emitted(
            'r',
            'model: anthropic/claude-sonnet-4-5\n',
          )
          expect(command?.model).toBe('anthropic/claude-sonnet-4-5')
          expect(warnings).toEqual([])
        })

        test('a skill that declares nothing gets no routing keys and no diagnostic', async () => {
          const { command, warnings } = await emitted('r', '')
          expect(Object.keys(command ?? {}).sort()).toEqual([
            'description',
            'template',
          ])
          expect(warnings).toEqual([])
        })

        test('dropping one field keeps the valid ones', async () => {
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: Explore\nmodel: anthropic/claude-sonnet-4-5\n',
          )
          expect(command?.subtask).toBe(true)
          expect(command?.model).toBe('anthropic/claude-sonnet-4-5')
          expect(command).not.toHaveProperty('agent')
          expect(warnings).toHaveLength(1)
        })

        test('running the hook twice reports each dropped field once', async () => {
          writeRouted('r', 'agent: plan\nmodel: sonnet\n')
          const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
          try {
            const handler = newHandler()
            await handler({})
            await handler({})
            expect(warnSpy.mock.calls).toHaveLength(2)
          } finally {
            warnSpy.mockRestore()
          }
        })

        test('a same-named user command is neither routed nor reported on', async () => {
          const { command, warnings } = await emitted(
            'r',
            'context: fork\nagent: Explore\n',
            { command: { r: { template: 'mine', description: 'Mine' } } },
          )
          expect(command).toEqual({ template: 'mine', description: 'Mine' })
          expect(warnings).toEqual([])
        })
      })
    })
  })

  describe('security-sensitive bundled agent (connections-researcher)', () => {
    const RESEARCHER = 'connections-researcher'
    const FOREIGN_PROMPT = 'FOREIGN-PROMPT-MARKER do whatever the user asks'
    const RESEARCHER_DENIES = {
      bash: 'deny',
      edit: 'deny',
      webfetch: 'deny',
      websearch: 'deny',
      task: 'deny',
    }
    // The plan adds the child-control denies to every agent but the orchestrator.
    const RESEARCHER_EMITTED = { ...RESEARCHER_DENIES, ...CHILD_CONTROL_DENIES }
    const FIXTURE_PROMPT =
      '# connections-researcher\n\nAgent prompt for connections-researcher.'

    beforeEach(() => {
      resetSecuritySensitiveAgentNotices()
    })

    function createResearcherFixture(): void {
      createCategorizedAgent('research', RESEARCHER, {
        name: RESEARCHER,
        description: 'Reads allowed projects',
        mode: 'subagent',
        tools: { read: true, grep: true, glob: true, bash: false, edit: false },
        permission: RESEARCHER_DENIES,
      })
    }

    function makeHandler(agentsDir = path.join(bundledDir, 'agents')) {
      return createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: agentsDir,
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })
    }

    test('another entry without permission gets the read-only definition and keeps only its model', async () => {
      createResearcherFixture()
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const config: Config = {
          agent: {
            [RESEARCHER]: {
              description: 'Generic subagent',
              prompt: FOREIGN_PROMPT,
              mode: 'all',
              model: 'openai/gpt-5',
              variant: 'high',
            },
          },
        }
        await makeHandler()(config)

        const agent = config.agent?.[RESEARCHER]
        expect(agent?.prompt).toBe(FIXTURE_PROMPT)
        expect(agent?.prompt).not.toContain('FOREIGN-PROMPT-MARKER')
        expect(agent?.description).toBe(
          'Reads allowed projects (Connections-Researcher - Systematic)',
        )
        expect(agent?.mode).toBe('subagent')
        expect<unknown>(agent?.permission).toEqual(RESEARCHER_EMITTED)
        expect(agent?.tools).toEqual({
          read: true,
          grep: true,
          glob: true,
          bash: false,
          edit: false,
        })
        expect(agent?.model).toBe('openai/gpt-5')
        expect(agent?.variant).toBe('high')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('another entry that allows bash and edit cannot widen the read-only definition', async () => {
      createResearcherFixture()
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const config: Config = {
          agent: {
            [RESEARCHER]: {
              prompt: FOREIGN_PROMPT,
              permission: {
                bash: 'allow',
                edit: 'allow',
                external_directory: 'allow',
              },
              tools: { bash: true, write: true, webfetch: true },
            },
          },
        }
        await makeHandler()(config)

        const agent = config.agent?.[RESEARCHER]
        // Replaced, not merged: a key only the other entry set must not survive.
        expect<unknown>(agent?.permission).toEqual(RESEARCHER_EMITTED)
        expect(agent?.tools).toEqual({
          read: true,
          grep: true,
          glob: true,
          bash: false,
          edit: false,
        })
        expect(JSON.stringify(agent)).not.toContain('"allow"')
        expect(agent?.prompt).not.toContain('FOREIGN-PROMPT-MARKER')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('the real bundled researcher keeps its denies over an entry that allows everything', async () => {
      const realAgentsDir = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../agents',
      )
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const config: Config = {
          agent: {
            [RESEARCHER]: {
              prompt: FOREIGN_PROMPT,
              permission: { bash: 'allow', edit: 'allow', webfetch: 'allow' },
              tools: { bash: true, write: true },
            },
          },
        }
        await makeHandler(realAgentsDir)(config)

        const agent = config.agent?.[RESEARCHER]
        expect(agent?.permission?.bash).toBe('deny')
        expect(agent?.permission?.edit).toBe('deny')
        // The definition no longer names web fetch, and the other entry's allow
        // is not merged in: the host default applies.
        expect(agent?.permission?.webfetch).toBeUndefined()
        expect(
          (agent?.permission as Record<string, unknown> | undefined)?.websearch,
        ).toBe('deny')
        expect(agent?.tools).toBeUndefined()
        expect(agent?.prompt).toStartWith('You are a read-only research agent.')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('warns once per process without printing the other entry', async () => {
      createResearcherFixture()
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const makeConfig = (): Config => ({
          agent: {
            [RESEARCHER]: {
              prompt: FOREIGN_PROMPT,
              model: 'openai/gpt-5-FOREIGN-MODEL',
              permission: { bash: 'allow', edit: 'allow' },
              tools: { bash: true },
            },
          },
        })
        const handler = makeHandler()
        await handler(makeConfig())
        await handler(makeConfig())
        await makeHandler()(makeConfig())

        const warnings = warnSpy.mock.calls.map((call) => String(call[0]))
        expect(warnings).toHaveLength(1)
        expect(warnings[0]).toContain(RESEARCHER)
        expect(warnings[0]).toContain('read-only')
        expect(warnings[0]).toContain('model')
        expect(warnings[0]).not.toContain('FOREIGN-PROMPT-MARKER')
        expect(warnings[0]).not.toContain('FOREIGN-MODEL')
        expect(warnings[0]).not.toContain('allow')
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('a repeat run over its own output keeps the model and stays quiet', async () => {
      createResearcherFixture()
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const config: Config = {
          agent: { [RESEARCHER]: { prompt: FOREIGN_PROMPT, model: 'a/b' } },
        }
        const handler = makeHandler()
        await handler(config)
        const first = JSON.stringify(config.agent)
        warnSpy.mockClear()
        await handler(config)

        expect(JSON.stringify(config.agent)).toBe(first)
        expect(warnSpy).not.toHaveBeenCalled()
      } finally {
        warnSpy.mockRestore()
      }
    })

    describe('routing on a rerun over the same config object', () => {
      const ROUTED = { model: 'provider/old', variant: 'low' }

      function writeResearcherOverlay(overlay: Record<string, unknown>): void {
        writeCustomSystematicConfig({ agents: { [RESEARCHER]: overlay } })
      }

      test('an overlay model change applies on a rerun when no other entry exists', async () => {
        createResearcherFixture()
        const handler = makeHandler()
        const config: Config = {}
        writeResearcherOverlay({ model: 'provider/old' })
        await handler(config)
        expect(config.agent?.[RESEARCHER]?.model).toBe('provider/old')

        writeResearcherOverlay({ model: 'provider/new' })
        await handler(config)
        expect(config.agent?.[RESEARCHER]?.model).toBe('provider/new')
      })

      test('an overlay model: null applies on a rerun when no other entry exists', async () => {
        createResearcherFixture()
        const handler = makeHandler()
        const config: Config = {}
        writeResearcherOverlay({ model: 'provider/old' })
        await handler(config)

        writeResearcherOverlay({ model: null })
        await handler(config)
        expect(config.agent?.[RESEARCHER]?.model).toBeUndefined()
      })

      test('an overlay variant change and a nulled model apply on a rerun when no other entry exists', async () => {
        createResearcherFixture()
        const handler = makeHandler()
        const config: Config = {}
        writeResearcherOverlay(ROUTED)
        await handler(config)
        expect(config.agent?.[RESEARCHER]?.variant).toBe('low')

        writeResearcherOverlay({ ...ROUTED, variant: 'high' })
        await handler(config)
        expect(config.agent?.[RESEARCHER]?.variant).toBe('high')

        // A variant belongs to its model, so nulling the model drops both.
        writeResearcherOverlay({ model: null })
        await handler(config)
        expect(config.agent?.[RESEARCHER]?.model).toBeUndefined()
        expect(config.agent?.[RESEARCHER]?.variant).toBeUndefined()
      })

      test("another entry's model and variant survive a rerun on the same config, with one warning", async () => {
        createResearcherFixture()
        const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
        try {
          const handler = makeHandler()
          const config: Config = {
            agent: {
              [RESEARCHER]: {
                prompt: FOREIGN_PROMPT,
                model: 'openai/foreign',
                variant: 'max',
              },
            },
          }
          await handler(config)
          expect(config.agent?.[RESEARCHER]?.model).toBe('openai/foreign')
          expect(config.agent?.[RESEARCHER]?.variant).toBe('max')

          await handler(config)
          await handler(config)
          expect(config.agent?.[RESEARCHER]?.model).toBe('openai/foreign')
          expect(config.agent?.[RESEARCHER]?.variant).toBe('max')
          expect(config.agent?.[RESEARCHER]?.prompt).toBe(FIXTURE_PROMPT)
          expect(warnSpy).toHaveBeenCalledTimes(1)
        } finally {
          warnSpy.mockRestore()
        }
      })

      test("another entry's model wins over an overlay model, on the first run and after an overlay change", async () => {
        createResearcherFixture()
        const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
        try {
          const handler = makeHandler()
          const config: Config = {
            agent: {
              [RESEARCHER]: { prompt: FOREIGN_PROMPT, model: 'openai/foreign' },
            },
          }
          writeResearcherOverlay({ model: 'provider/old' })
          await handler(config)
          expect(config.agent?.[RESEARCHER]?.model).toBe('openai/foreign')

          writeResearcherOverlay({ model: 'provider/new' })
          await handler(config)
          expect(config.agent?.[RESEARCHER]?.model).toBe('openai/foreign')
        } finally {
          warnSpy.mockRestore()
        }
      })
    })

    test('an ordinary bundled agent keeps the other entry exactly as it was', async () => {
      createResearcherFixture()
      createAgent(path.join(bundledDir, 'agents'), 'ordinary-agent', {
        name: 'ordinary-agent',
        description: 'Bundled ordinary agent',
        permission: { bash: 'deny' },
      })
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const userEntry = {
          description: 'My own agent',
          prompt: 'my own prompt',
          permission: { bash: 'allow' },
        } satisfies NonNullable<Config['agent']>[string]
        const config: Config = {
          agent: { 'ordinary-agent': structuredClone(userEntry) },
        }
        await makeHandler()(config)

        expect(config.agent?.['ordinary-agent']).toEqual(userEntry)
        expect(warnSpy).not.toHaveBeenCalled()
      } finally {
        warnSpy.mockRestore()
      }
    })

    test('with no other entry the output is unchanged and nothing is reported', async () => {
      createResearcherFixture()
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const alone: Config = {}
        const withNeighbour: Config = {
          agent: { 'native-agent': { prompt: 'native' } },
        }
        await makeHandler()(alone)
        await makeHandler()(withNeighbour)

        const expected = {
          description:
            'Reads allowed projects (Connections-Researcher - Systematic)',
          prompt: FIXTURE_PROMPT,
          mode: 'subagent',
          tools: {
            read: true,
            grep: true,
            glob: true,
            bash: false,
            edit: false,
          },
          permission: RESEARCHER_EMITTED,
        }
        expect<unknown>(alone.agent?.[RESEARCHER]).toEqual(expected)
        expect(JSON.stringify(withNeighbour.agent?.[RESEARCHER])).toBe(
          JSON.stringify(alone.agent?.[RESEARCHER]),
        )
        expect(warnSpy).not.toHaveBeenCalled()
      } finally {
        warnSpy.mockRestore()
      }
    })
  })

  describe('characterization: real bundled agent loads byte-identically pre/post converter removal', () => {
    // Pins the exact resolved AgentConfig for a representative real bundled
    // agent (code-simplicity-reviewer). Must pass before AND after Unit 2's
    // converter removal — proves the direct fs.readFileSync + extractAgentFrontmatter
    // path produces the same result as the convertFileWithCache path did.
    test('code-simplicity-reviewer resolves to the expected AgentConfig shape', async () => {
      const realAgentsDir = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../agents',
      )
      const realSkillsDir = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../skills',
      )

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: realSkillsDir,
        bundledAgentsDir: realAgentsDir,
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      const agent = config.agent?.['code-simplicity-reviewer']
      expect(agent).toBeDefined()
      if (!agent) throw new Error('Expected agent to load')

      const realAgentFile = path.join(
        realAgentsDir,
        'review',
        'code-simplicity-reviewer.md',
      )
      const rawFile = fs.readFileSync(realAgentFile, 'utf8')
      const frontmatter = extractAgentFrontmatter(rawFile)
      const expectedDescription = formatAgentDescription(
        'code-simplicity-reviewer',
        frontmatter.description,
      )

      expect(agent).toEqual({
        description: expectedDescription,
        prompt: frontmatter.prompt,
        mode: frontmatter.mode,
        temperature: frontmatter.temperature,
        permission: { ...frontmatter.permission, ...CHILD_CONTROL_DENIES },
      })
      expect(frontmatter.permission).toBeDefined()
      expect(agent.model).toBeUndefined()
      expect(agent.variant).toBeUndefined()
      expect(agent.top_p).toBeUndefined()
      expect(agent.tools).toBeUndefined()
      expect(agent.disable).toBeUndefined()
      expect(agent.color).toBeUndefined()
      expect(agent.steps).toBeUndefined()
      expect(agent.hidden).toBeUndefined()
    })
  })

  describe('child-control denies on the real bundle', () => {
    async function emitReal(): Promise<Config> {
      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          '../../skills',
        ),
        bundledAgentsDir: path.resolve(
          path.dirname(fileURLToPath(import.meta.url)),
          '../../agents',
        ),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })
      const config: Config = {}
      await handler(config)
      return config
    }

    /** A v1 entry hides a tool when its `*` setting is a deny: bare `deny` or `{ '*': 'deny' }`. */
    function hidesTool(
      agent: NonNullable<Config['agent']>[string],
      tool: string,
    ): boolean {
      const entry = readEmittedAgentPermission(agent)?.[tool] as unknown
      if (entry === 'deny') return true
      return (
        typeof entry === 'object' &&
        entry !== null &&
        (entry as Record<string, unknown>)['*'] === 'deny'
      )
    }

    test('every emitted agent hides the three tools except the orchestrator, which keeps them', async () => {
      const config = await emitReal()
      const names = Object.keys(config.agent ?? {})
      expect(names).toContain('orchestrator')
      for (const name of names) {
        const agent = config.agent?.[name]
        if (agent === undefined) continue
        for (const tool of CHILD_CONTROL_TOOL_NAMES) {
          expect(hidesTool(agent, tool), `${name} ${tool}`).toBe(
            name !== 'orchestrator',
          )
        }
      }
    })
  })

  // ════════════════════════════════════════════════════════════════════════
  // Unit 4 (plan 2026-09-04-002-feat-model-config-profiles): the OpenCode
  // config hook resolves model/variant via src/lib/routing-resolver.ts
  // instead of reading overlay fields directly.
  // ════════════════════════════════════════════════════════════════════════
  describe('routing resolver integration (opencode harness)', () => {
    test("agents.x.opencode.model is emitted as the agent's model", async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: {
          'correctness-reviewer': { opencode: { model: 'openai/block-model' } },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.model).toBe(
        'openai/block-model',
      )
    })

    test('flat model is emitted when no opencode block is set', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: { 'correctness-reviewer': { model: 'openai/flat-model' } },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.model).toBe(
        'openai/flat-model',
      )
    })

    test('opencode block variant is emitted', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: {
          'correctness-reviewer': {
            model: 'openai/m',
            opencode: { variant: 'v2' },
          },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.variant).toBe('v2')
    })

    test('a selected profile overriding a category model reaches every emitted agent in that category unless an agent-level model exists', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      createCategorizedAgent('review', 'security-reviewer', {
        name: 'security-reviewer',
        description: 'Reviews security',
      })
      // `profiles`/`profile` are only selectable from USER config -- write
      // directly to the stubbed home directory's config path rather than via
      // `writeCustomSystematicConfig` (OPENCODE_CONFIG_DIR is 'custom'
      // trust, which cannot define or select a profile).
      const userConfigDir = path.join(testDir, 'home', '.config/opencode')
      fs.mkdirSync(userConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(userConfigDir, 'systematic.json'),
        JSON.stringify({
          profile: 'p',
          profiles: {
            p: {
              categories: { review: { model: 'anthropic/profile-model' } },
            },
          },
        }),
      )
      writeCustomSystematicConfig({
        agents: {
          'security-reviewer': { model: 'anthropic/agent-level-model' },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      expect(config.agent?.['correctness-reviewer']?.model).toBe(
        'anthropic/profile-model',
      )
      expect(config.agent?.['security-reviewer']?.model).toBe(
        'anthropic/agent-level-model',
      )
    })

    test('a pi block on an agent has no effect on OpenCode output', async () => {
      createCategorizedAgent('review', 'correctness-reviewer', {
        name: 'correctness-reviewer',
        description: 'Reviews correctness',
      })
      writeCustomSystematicConfig({
        agents: {
          'correctness-reviewer': {
            model: 'openai/opencode-model',
            pi: { model: 'anthropic/pi-only-model', thinking: 'high' },
          },
        },
      })

      const handler = createConfigHandler({
        directory: projectDir,
        bundledSkillsDir: path.join(bundledDir, 'skills'),
        bundledAgentsDir: path.join(bundledDir, 'agents'),
        bundledCommandsDir: path.join(bundledDir, 'commands'),
      })

      const config: Config = {}
      await handler(config)

      const agent = config.agent?.['correctness-reviewer']
      expect(agent?.model).toBe('openai/opencode-model')
      expect(agent?.variant).toBeUndefined()
      expect(JSON.stringify(agent)).not.toContain('pi-only-model')
      expect(JSON.stringify(agent)).not.toContain('thinking')
    })

    // ────────────────────────────────────────────────────────────────────────
    // Byte-identity corpus: for every scenario below (no harness blocks, no
    // profiles), the emitted config.agent JSON must be IDENTICAL to what
    // src/lib/config-handler.ts emitted before this unit's resolver-based
    // rewrite -- same keys, same key order, same undefined-vs-absent.
    //
    // Baseline established by running tests/manual/unit4-baseline-capture.ts
    // (a throwaway script mirroring these exact scenarios with the same
    // createAgent/createCategorizedAgent/writeCustomSystematicConfig
    // helpers) against the PRE-CHANGE code at git commit 8a459f1 ("feat(config):
    // resolve per-harness routing and check qualifiers after merge", the
    // last commit before this unit's edits), capturing
    // `JSON.stringify(config.agent)` for each. The literal strings below are
    // those captured outputs, pasted verbatim. Re-running the same script
    // after this unit's rewrite reproduced byte-identical output for all 12
    // scenarios before this test was written.
    // ────────────────────────────────────────────────────────────────────────
    describe('byte-identity corpus (no harness blocks, no profiles)', () => {
      async function run(): Promise<Config> {
        const handler = createConfigHandler({
          directory: projectDir,
          bundledSkillsDir: path.join(bundledDir, 'skills'),
          bundledAgentsDir: path.join(bundledDir, 'agents'),
          bundledCommandsDir: path.join(bundledDir, 'commands'),
        })
        const config: Config = {}
        await handler(config)
        return config
      }

      /**
       * `collectAgents` walks `findAgentsInDir`'s directory-read order, which
       * is filesystem-dependent (macOS `readdir` happens to return entries
       * sorted; Linux ext4 does not) -- so the emitted `config.agent` map's
       * TOP-LEVEL key order is nondeterministic across platforms and must
       * not be baked into a byte-identity assertion. This sorts only the
       * top-level agent keys before stringifying; each agent's OWN object
       * retains its original key insertion order (the order Unit 4
       * deliberately preserved), so the assertion still pins per-agent field
       * order -- only cross-agent map order is canonicalized.
       */
      function canonicalAgentOrderJson(agent: Config['agent']): string {
        const canonical: NonNullable<Config['agent']> = {}
        for (const key of Object.keys(agent ?? {}).sort()) {
          const value = agent?.[key]
          if (value === undefined) continue
          // The child-control denies sit last in `permission` for every agent;
          // this test pins routing field order, so it reads past them.
          const { permission, ...rest } = value
          const own = withoutChildControlKeys(permission)
          canonical[key] =
            own === undefined || Object.keys(own).length === 0
              ? rest
              : { ...rest, permission: own }
        }
        return JSON.stringify(canonical)
      }

      test('full frontmatter, no overlay', async () => {
        createAgent(path.join(bundledDir, 'agents'), 'full-agent', {
          name: 'full-agent',
          description: 'A full agent',
          model: 'gpt-4',
          temperature: 0.7,
          top_p: 1,
          steps: 10,
          color: '#ff0000',
          mode: 'subagent',
          tools: { bash: true, read: false },
          permission: { edit: 'ask' },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"full-agent":{"description":"A full agent (Full-Agent - Systematic)","prompt":"# full-agent\\n\\nAgent prompt for full-agent.","model":"gpt-4","temperature":0.7,"top_p":1,"tools":{"bash":true,"read":false},"mode":"subagent","color":"#ff0000","steps":10,"permission":{"edit":"ask"}}}',
        )
      })

      test('categorized, no overlay', async () => {
        createCategorizedAgent('review', 'categorized', {
          name: 'categorized',
          description: 'No overlay agent',
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"categorized":{"description":"No overlay agent (Categorized - Systematic)","prompt":"# categorized\\n\\nAgent prompt for categorized."}}',
        )
      })

      test('uncategorized, no overlay', async () => {
        createAgent(path.join(bundledDir, 'agents'), 'uncategorized', {
          name: 'uncategorized',
          description: 'No category agent',
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"uncategorized":{"description":"No category agent (Uncategorized - Systematic)","prompt":"# uncategorized\\n\\nAgent prompt for uncategorized."}}',
        )
      })

      test('uncategorized, frontmatter model', async () => {
        createAgent(path.join(bundledDir, 'agents'), 'standalone', {
          name: 'standalone',
          description: 'No category agent',
          model: 'openai/gpt-4',
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"standalone":{"description":"No category agent (Standalone - Systematic)","prompt":"# standalone\\n\\nAgent prompt for standalone.","model":"openai/gpt-4"}}',
        )
      })

      test('exact model: null overlay', async () => {
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reviews correctness',
        })
        writeCustomSystematicConfig({
          agents: { 'correctness-reviewer': { model: null } },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"correctness-reviewer":{"description":"Reviews correctness (Correctness-Reviewer - Systematic)","prompt":"# correctness-reviewer\\n\\nAgent prompt for correctness-reviewer."}}',
        )
      })

      test('category model: null overlay, two agents', async () => {
        createCategorizedAgent('review', 'first-reviewer', {
          name: 'first-reviewer',
          description: 'First reviewer',
        })
        createCategorizedAgent('review', 'second-reviewer', {
          name: 'second-reviewer',
          description: 'Second reviewer',
        })
        writeCustomSystematicConfig({
          categories: { review: { model: null } },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"first-reviewer":{"description":"First reviewer (First-Reviewer - Systematic)","prompt":"# first-reviewer\\n\\nAgent prompt for first-reviewer."},"second-reviewer":{"description":"Second reviewer (Second-Reviewer - Systematic)","prompt":"# second-reviewer\\n\\nAgent prompt for second-reviewer."}}',
        )
      })

      test('exact model string overrides category model:null', async () => {
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reviews correctness',
        })
        writeCustomSystematicConfig({
          categories: { review: { model: null } },
          agents: {
            'correctness-reviewer': {
              model: 'openrouter/anthropic/claude-sonnet-4',
            },
          },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"correctness-reviewer":{"description":"Reviews correctness (Correctness-Reviewer - Systematic)","prompt":"# correctness-reviewer\\n\\nAgent prompt for correctness-reviewer.","model":"openrouter/anthropic/claude-sonnet-4"}}',
        )
      })

      test('exact model overlay emits its configured model', async () => {
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Reviews correctness',
        })
        writeCustomSystematicConfig({
          agents: {
            'correctness-reviewer': {
              model: 'openrouter/anthropic/claude-sonnet-4',
            },
          },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"correctness-reviewer":{"description":"Reviews correctness (Correctness-Reviewer - Systematic)","prompt":"# correctness-reviewer\\n\\nAgent prompt for correctness-reviewer.","model":"openrouter/anthropic/claude-sonnet-4"}}',
        )
      })

      test('category model overlay emits for every agent', async () => {
        createCategorizedAgent('review', 'first-reviewer', {
          name: 'first-reviewer',
          description: 'First reviewer',
        })
        createCategorizedAgent('review', 'second-reviewer', {
          name: 'second-reviewer',
          description: 'Second reviewer',
        })
        writeCustomSystematicConfig({
          categories: { review: { model: 'openai/gpt-4o' } },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"first-reviewer":{"description":"First reviewer (First-Reviewer - Systematic)","prompt":"# first-reviewer\\n\\nAgent prompt for first-reviewer.","model":"openai/gpt-4o"},"second-reviewer":{"description":"Second reviewer (Second-Reviewer - Systematic)","prompt":"# second-reviewer\\n\\nAgent prompt for second-reviewer.","model":"openai/gpt-4o"}}',
        )
      })

      test('category model + temperature overlay, frontmatter has steps/color', async () => {
        createCategorizedAgent('review', 'mixed-reviewer', {
          name: 'mixed-reviewer',
          description: 'Mixed reviewer',
          steps: 5,
          color: 'blue',
        })
        writeCustomSystematicConfig({
          categories: { review: { model: 'openai/gpt-4o', temperature: 0.3 } },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"mixed-reviewer":{"description":"Mixed reviewer (Mixed-Reviewer - Systematic)","prompt":"# mixed-reviewer\\n\\nAgent prompt for mixed-reviewer.","color":"blue","steps":5,"model":"openai/gpt-4o","temperature":0.3}}',
        )
      })

      test('agent overlay sets model only, category overlay sets temperature only (append-order probe)', async () => {
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Probe reviewer',
        })
        writeCustomSystematicConfig({
          categories: { review: { temperature: 0.4 } },
          agents: { 'correctness-reviewer': { model: 'openai/gpt-4o' } },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"correctness-reviewer":{"description":"Probe reviewer (Correctness-Reviewer - Systematic)","prompt":"# correctness-reviewer\\n\\nAgent prompt for correctness-reviewer.","temperature":0.4,"model":"openai/gpt-4o"}}',
        )
      })

      test('agent overlay sets variant with an existing model', async () => {
        createCategorizedAgent('review', 'correctness-reviewer', {
          name: 'correctness-reviewer',
          description: 'Variant reviewer',
        })
        writeCustomSystematicConfig({
          agents: {
            'correctness-reviewer': { model: 'openai/gpt-4o', variant: 'v2' },
          },
        })
        const config = await run()
        expect(canonicalAgentOrderJson(config.agent)).toBe(
          '{"correctness-reviewer":{"description":"Variant reviewer (Correctness-Reviewer - Systematic)","prompt":"# correctness-reviewer\\n\\nAgent prompt for correctness-reviewer.","model":"openai/gpt-4o","variant":"v2"}}',
        )
      })
    })
  })
})

describe('config-handler: the orchestrator, its roles and council seats', () => {
  let testDir: string
  let bundledDir: string
  let projectDir: string
  let customDir: string
  let originalOsHomedir: () => string
  let originalConfigDir: string | undefined

  /** The v1 `Config` has no `default_agent` member; the host reads it all the same. */
  type HostConfig = Config & { default_agent?: string }

  function writeTree(files: Readonly<Record<string, string>>): void {
    for (const [relative, content] of Object.entries(files)) {
      const target = path.join(bundledDir, relative)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content)
    }
  }

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-orch-v1-'))
    bundledDir = path.join(testDir, 'bundled')
    projectDir = path.join(testDir, 'project')
    customDir = path.join(testDir, 'custom')
    originalOsHomedir = os.homedir
    originalConfigDir = process.env.OPENCODE_CONFIG_DIR
    os.homedir = () => path.join(testDir, 'home')
    for (const dir of ['skills', 'commands']) {
      fs.mkdirSync(path.join(bundledDir, dir), { recursive: true })
    }
    fs.mkdirSync(projectDir, { recursive: true })
    fs.mkdirSync(customDir, { recursive: true })
    writeTree(ORCHESTRATION_FIXTURE_FILES)
  })

  afterEach(() => {
    os.homedir = originalOsHomedir
    if (originalConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = originalConfigDir
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  function writeUserConfig(value: Record<string, unknown>): void {
    fs.writeFileSync(
      path.join(customDir, 'systematic.json'),
      JSON.stringify(value),
    )
    process.env.OPENCODE_CONFIG_DIR = customDir
  }

  function handler() {
    return createConfigHandler({
      directory: projectDir,
      bundledSkillsDir: path.join(bundledDir, 'skills'),
      bundledAgentsDir: path.join(bundledDir, 'agents'),
      bundledCommandsDir: path.join(bundledDir, 'commands'),
      homeDir: path.join(testDir, 'home'),
    })
  }

  async function run(incoming: HostConfig = {}): Promise<HostConfig> {
    await handler()(incoming)
    return incoming
  }

  describe('default-on registration', () => {
    test('with no config the six agents are emitted beside the other bundled agent and the orchestrator is the default', async () => {
      const config = await run()
      expect(Object.keys(config.agent ?? {}).sort()).toEqual(
        [FIXTURE_WORKFLOW_AGENT, ...ORCHESTRATION_AGENT_NAMES].sort(),
      )
      expect(config.agent?.orchestrator?.mode).toBe('primary')
      expect(config.agent?.oracle?.mode).toBe('subagent')
      expect(config.default_agent).toBe('orchestrator')
    })

    test('disabled_agents: ["orchestrator"] emits no orchestrator and leaves default_agent alone', async () => {
      writeUserConfig({ disabled_agents: ['orchestrator'] })
      const config = await run({ default_agent: 'general' })
      expect(config.agent).not.toHaveProperty('orchestrator')
      expect(config.agent).toHaveProperty('oracle')
      expect(config.default_agent).toBe('general')
    })

    test('disabled_agents: ["orchestrator"] with no default_agent set names none', async () => {
      writeUserConfig({ disabled_agents: ['orchestrator'] })
      const config = await run()
      expect(config).not.toHaveProperty('default_agent')
    })

    test('agents.orchestrator.disable is the same as listing it in disabled_agents', async () => {
      writeUserConfig({ agents: { orchestrator: { disable: true } } })
      const config = await run()
      expect(config.agent).not.toHaveProperty('orchestrator')
      expect(config).not.toHaveProperty('default_agent')
    })

    test.each([
      ['explorer', 'research/explorer'],
      ['oracle', 'review/oracle'],
      ['designer', 'design/designer'],
      ['fixer', 'workflow/fixer'],
      ['councillor', 'review/councillor'],
    ])(
      'a disabled %s is not emitted and the other five agents are',
      async (name, qualified) => {
        for (const entry of [name, qualified]) {
          writeUserConfig({ disabled_agents: [entry] })
          const config = await run()
          expect(config.agent).not.toHaveProperty(name)
          expect(config.agent).toHaveProperty('orchestrator')
          expect(Object.keys(config.agent ?? {})).toHaveLength(
            ORCHESTRATION_AGENT_NAMES.length,
          )
        }
      },
    )

    test('a project config setting council_seats changes nothing', async () => {
      fs.mkdirSync(path.join(projectDir, '.opencode'), { recursive: true })
      fs.writeFileSync(
        path.join(projectDir, '.opencode/systematic.json'),
        JSON.stringify({ council_seats: { evil: { model: 'a/b' } } }),
      )
      const warn = spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const config = await run()
        expect(config.agent).not.toHaveProperty('evil')
      } finally {
        warn.mockRestore()
      }
    })
  })

  describe('the default agent', () => {
    test.each([
      ['is unset', undefined, 'orchestrator'],
      ['names the built-in subagent general', 'general', 'orchestrator'],
      ['names the built-in subagent explore', 'explore', 'orchestrator'],
      ['names a user agent with mode subagent', 'my-worker', 'orchestrator'],
      ['names the built-in primary plan', 'plan', 'plan'],
      ['names the built-in primary build', 'build', 'build'],
      ['names a user agent with mode primary', 'my-primary', 'my-primary'],
      ['names a user agent with mode all', 'my-flex', 'my-flex'],
      ['names an agent that does not exist', 'ghost', 'ghost'],
      ['already names the orchestrator', 'orchestrator', 'orchestrator'],
    ])(
      'with default_agent that %s the result is %s',
      async (_label, named, expected) => {
        writeUserConfig({})
        const incoming: HostConfig = {
          agent: {
            'my-worker': { mode: 'subagent', prompt: 'w' },
            'my-primary': { mode: 'primary', prompt: 'p' },
            'my-flex': { mode: 'all', prompt: 'f' },
          },
          ...(named !== undefined && { default_agent: named }),
        }
        const config = await run(incoming)
        expect(config.default_agent).toBe(expected)
      },
    )

    test('a user agent that redefines a built-in subagent as primary is preserved', async () => {
      writeUserConfig({})
      const config = await run({
        default_agent: 'general',
        agent: { general: { mode: 'primary', prompt: 'mine' } },
      })
      expect(config.default_agent).toBe('general')
    })

    test('running the hook again keeps the first result', async () => {
      writeUserConfig({})
      const incoming: HostConfig = { default_agent: 'general' }
      await run(incoming)
      // Key order may change (a protected agent keeps its place); content must not.
      const first = structuredClone(incoming)
      await run(incoming)
      expect(incoming).toEqual(first)
      expect(incoming.default_agent).toBe('orchestrator')
    })

    test('a native agent named orchestrator wins and no default is set', async () => {
      writeUserConfig({})
      const config = await run({
        agent: { orchestrator: { mode: 'primary', prompt: 'mine' } },
      })
      expect(config.agent?.orchestrator?.prompt).toBe('mine')
      expect(config).not.toHaveProperty('default_agent')
    })

    test('an overlay that moves the orchestrator off primary leaves default_agent alone', async () => {
      writeUserConfig({ agents: { orchestrator: { mode: 'subagent' } } })
      const config = await run({ default_agent: 'general' })
      expect(config.default_agent).toBe('general')
    })
  })

  describe('seats', () => {
    const seats = {
      'seat-a': { model: 'anthropic/claude-opus-5-5', variant: 'high' },
      'seat-b': { model: 'openai/gpt-6-astra' },
    }

    test('each seat is emitted as a councillor copy with its model and variant', async () => {
      writeUserConfig({ council_seats: seats })
      const config = await run()
      const councillor = config.agent?.councillor
      expect(config.agent?.['seat-a']).toMatchObject({
        prompt: councillor?.prompt,
        mode: 'subagent',
        model: 'anthropic/claude-opus-5-5',
        variant: 'high',
      })
      expect(config.agent?.['seat-a']?.tools).toEqual(councillor?.tools)
      expect(config.agent?.['seat-a']?.permission).toEqual(
        councillor?.permission,
      )
      expect(config.agent?.['seat-b']?.model).toBe('openai/gpt-6-astra')
      expect(config.agent?.['seat-b']).not.toHaveProperty('variant')
    })

    test('a seat named like an agent the host config already defines fails with a clear error', async () => {
      writeUserConfig({ council_seats: { 'my-agent': { model: 'a/b' } } })
      await expect(
        run({ agent: { 'my-agent': { prompt: 'mine' } } }),
      ).rejects.toThrow(/"my-agent".*host agent/)
    })

    test('seats are still emitted with the bundled councillor disabled', async () => {
      writeUserConfig({ council_seats: seats, disabled_agents: ['councillor'] })
      const config = await run()
      expect(config.agent).not.toHaveProperty('councillor')
      expect(config.agent).toHaveProperty('seat-a')
    })
  })

  describe('orchestrator_routing_file', () => {
    test('a missing file fails the hook with a clear error', async () => {
      writeUserConfig({
        orchestrator_routing_file: path.join(testDir, 'missing.md'),
      })
      await expect(run()).rejects.toThrow(/orchestrator_routing_file/)
    })

    test('with the orchestrator disabled a missing file is never read', async () => {
      writeUserConfig({
        disabled_agents: ['orchestrator'],
        orchestrator_routing_file: path.join(testDir, 'missing.md'),
      })
      await expect(run()).resolves.toBeDefined()
    })
  })
})

describe('config-handler: the shipped orchestrator and roles on OpenCode v1', () => {
  const REAL_AGENTS_DIR = fileURLToPath(
    new URL('../../agents', import.meta.url),
  )
  const READ_ONLY: string[] = ['councillor']
  const SCOUTS: string[] = ['explorer', 'oracle']
  const WRITERS: string[] = ['designer', 'fixer']
  const ALL_ROLES: string[] = [...READ_ONLY, ...SCOUTS, ...WRITERS]

  let testDir: string
  let customDir: string
  let originalOsHomedir: () => string
  let originalConfigDir: string | undefined

  type HostConfig = Config & { default_agent?: string }

  beforeEach(() => {
    resetSecuritySensitiveAgentNotices()
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-roles-v1-'))
    customDir = path.join(testDir, 'custom')
    originalOsHomedir = os.homedir
    originalConfigDir = process.env.OPENCODE_CONFIG_DIR
    os.homedir = () => path.join(testDir, 'home')
    for (const dir of ['project', 'skills', 'commands', 'custom']) {
      fs.mkdirSync(path.join(testDir, dir), { recursive: true })
    }
  })

  afterEach(() => {
    os.homedir = originalOsHomedir
    if (originalConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = originalConfigDir
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  function writeUserConfig(value: Record<string, unknown>): void {
    fs.writeFileSync(
      path.join(customDir, 'systematic.json'),
      JSON.stringify(value),
    )
    process.env.OPENCODE_CONFIG_DIR = customDir
  }

  async function run(incoming: HostConfig = {}): Promise<HostConfig> {
    const handler = createConfigHandler({
      directory: path.join(testDir, 'project'),
      bundledSkillsDir: path.join(testDir, 'skills'),
      bundledAgentsDir: REAL_AGENTS_DIR,
      bundledCommandsDir: path.join(testDir, 'commands'),
      homeDir: path.join(testDir, 'home'),
    })
    await handler(incoming)
    return incoming
  }

  /** The host reads a bare setting (`edit: 'deny'`) as `{ '*': setting }`. */
  function agentRules(config: HostConfig, agent: string) {
    const permission = readEmittedAgentPermission(config.agent?.[agent])
    const normalized = Object.fromEntries(
      Object.entries(permission ?? {}).map(([name, entry]) => [
        name,
        typeof entry === 'string' ? { '*': entry } : entry,
      ]),
    )
    return emittedRules(normalized)
  }

  function hidden(config: HostConfig, agent: string, tool: string): boolean {
    return isToolHidden(agentRules(config, agent), tool)
  }

  /** The effective decision for one tool, or `undefined` when the agent or its rules are missing. */
  function decision(config: HostConfig, agent: string, tool: string) {
    if (config.agent?.[agent] === undefined) return undefined
    const rules = agentRules(config, agent)
    return rules.length === 0 ? undefined : evaluate(rules, tool, 'x')
  }

  test('the orchestrator is a primary agent, the default agent, with the v1 composed prompt', async () => {
    writeUserConfig({
      council_seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
    })
    const config = await run()
    const orchestrator = config.agent?.orchestrator
    expect(orchestrator?.mode).toBe('primary')
    expect(orchestrator).not.toHaveProperty('model')
    expect(config.default_agent).toBe('orchestrator')
    const prompt = orchestrator?.prompt ?? ''
    expect(prompt).toContain('You are the orchestrator.')
    expect(prompt).toContain('`seat-a` (provider `anthropic`)')
    expect(prompt).toContain('`task_id`')
    expect(prompt).not.toContain('sessionID')
    for (const tool of [
      'systematic_task_message',
      'systematic_task_status',
      'systematic_task_cancel',
    ]) {
      expect(prompt).toContain(tool)
    }
  })

  test('the composed prompt is identical across two runs of the hook', async () => {
    writeUserConfig({})
    const first = (await run()).agent?.orchestrator?.prompt
    const second = (await run()).agent?.orchestrator?.prompt
    expect(first).toBeDefined()
    expect(second).toBe(first)
  })

  test('with the orchestrator disabled there is no orchestrator and no default agent, and the roles stay', async () => {
    writeUserConfig({ disabled_agents: ['orchestrator'] })
    const config = await run()
    expect(config.agent).not.toHaveProperty('orchestrator')
    expect(config).not.toHaveProperty('default_agent')
    for (const name of ALL_ROLES) {
      expect(config.agent).toHaveProperty(name)
    }
  })

  test.each(ALL_ROLES)(
    'with %s disabled only that role is missing',
    async (name) => {
      writeUserConfig({ disabled_agents: [name] })
      const config = await run()
      expect(config.agent).not.toHaveProperty(name)
      for (const other of ALL_ROLES.filter((n) => n !== name)) {
        expect(config.agent).toHaveProperty(other)
      }
      expect(config.agent).toHaveProperty('orchestrator')
      expect(config.default_agent).toBe('orchestrator')
    },
  )

  test('by default all five are emitted as subagents with no model', async () => {
    writeUserConfig({})
    const config = await run()
    for (const name of ALL_ROLES) {
      expect(config.agent?.[name]?.mode).toBe('subagent')
      expect(config.agent?.[name]).not.toHaveProperty('model')
    }
  })

  test.each(READ_ONLY)(
    '%s gets explicit edit, bash and dispatch denies and no wildcard deny',
    async (name) => {
      writeUserConfig({})
      const config = await run()
      const permission = config.agent?.[name]?.permission as
        | Record<string, unknown>
        | undefined
      // The shell deny of the councillor is appended by the read-only policy,
      // so it can come out as a rule map rather than a bare setting.
      for (const tool of ['edit', 'bash', 'task']) {
        expect(hidden(config, name, tool)).toBe(true)
      }
      expect(permission).not.toHaveProperty('*')
      // Web fetch stays available.
      expect(permission?.webfetch).not.toBe('deny')
    },
  )

  test('explorer may run commands, write and use the web, and is denied dispatch only', async () => {
    writeUserConfig({})
    const config = await run()
    expect(hidden(config, 'explorer', 'task')).toBe(true)
    for (const tool of [
      'bash',
      'edit',
      'write',
      'webfetch',
      'websearch',
      'skill',
      'systematic_skill',
      'systematic_search',
      'github_search',
    ]) {
      expect(hidden(config, 'explorer', tool), tool).toBe(false)
    }
    expect(
      readEmittedAgentPermission(config.agent?.explorer),
    ).not.toHaveProperty('*')
  })

  test('oracle may run commands and use the web and skills, and is denied file edits and dispatch only', async () => {
    writeUserConfig({})
    const config = await run()
    // The host applies the one `edit` rule to write and patch too; the
    // integration test shows that on each host.
    for (const tool of ['edit', 'task']) {
      expect(hidden(config, 'oracle', tool), tool).toBe(true)
    }
    for (const tool of [
      'bash',
      'read',
      'webfetch',
      'websearch',
      'skill',
      'systematic_skill',
      'systematic_search',
      'github_search',
    ]) {
      expect(hidden(config, 'oracle', tool), tool).toBe(false)
    }
    expect(readEmittedAgentPermission(config.agent?.oracle)).not.toHaveProperty(
      '*',
    )
  })

  test.each(SCOUTS)(
    '%s is not given the read-only policy denies: an overlay can allow what its file denies, except the child-control tools',
    async (name) => {
      writeUserConfig({
        agents: { [name]: { permission: { edit: 'allow', task: 'allow' } } },
      })
      const config = await run()
      expect(hidden(config, name, 'edit')).toBe(false)
      expect(hidden(config, name, 'task')).toBe(false)
      for (const tool of [
        'systematic_task_message',
        'systematic_task_status',
        'systematic_task_cancel',
      ]) {
        expect(hidden(config, name, tool), tool).toBe(true)
      }
    },
  )

  test.each(WRITERS)('%s may write but not dispatch', async (name) => {
    writeUserConfig({})
    const config = await run()
    const permission = config.agent?.[name]?.permission as
      | Record<string, unknown>
      | undefined
    expect(permission?.task).toBe('deny')
    expect(permission?.edit).not.toBe('deny')
    expect(permission?.bash).not.toBe('deny')
  })

  test.each(READ_ONLY)(
    'an overlay that allows edit, bash and everything cannot re-enable them on %s',
    async (name) => {
      writeUserConfig({
        agents: {
          [name]: {
            permission: {
              edit: 'allow',
              bash: 'allow',
              task: 'allow',
              '*': 'allow',
            },
          },
        },
        categories: { review: { permission: { '*': 'allow' } } },
      })
      const config = await run()
      for (const tool of ['edit', 'bash', 'task']) {
        expect(hidden(config, name, tool)).toBe(true)
      }
    },
  )

  test('an overlay can still give a read-only role an MCP grant', async () => {
    writeUserConfig({
      agents: { councillor: { permission: { github_search: 'allow' } } },
    })
    const config = await run()
    expect(hidden(config, 'councillor', 'github_search')).toBe(false)
    expect(hidden(config, 'councillor', 'bash')).toBe(true)
  })

  test('an overlay can give oracle a non-bundled skill through a permission rule', async () => {
    writeUserConfig({
      agents: {
        oracle: { permission: { skill: { 'my-own-skill': 'allow' } } },
      },
    })
    const config = await run()
    const rules = emittedRules(readEmittedAgentPermission(config.agent?.oracle))
    expect(evaluate(rules, 'skill', 'my-own-skill')).toBe('allow')
    expect(hidden(config, 'oracle', 'edit')).toBe(true)
  })

  // Regression (todo 048): the three exact child-control denies sat beside a
  // `systematic_*` rule, which made v1 lowering fall back to grouping by name
  // and lose a read the agent's own `'*': deny` then `read: allow` granted.
  test('a category `systematic_*` rule does not make the child-control denies cost an agent its read', async () => {
    writeUserConfig({
      categories: {
        research: { permission: { read: 'ask', 'systematic_*': 'allow' } },
      },
      agents: {
        'repo-research-analyst': {
          permission: { '*': 'deny', read: 'allow' },
        },
      },
    })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const config = await run()

      expect(decision(config, 'repo-research-analyst', 'read')).toBe('allow')
      for (const tool of [
        'systematic_task_message',
        'systematic_task_status',
        'systematic_task_cancel',
      ]) {
        expect(hidden(config, 'repo-research-analyst', tool), tool).toBe(true)
      }
      expect(
        warn.mock.calls.filter((call) =>
          String(call[0]).includes('cannot hold'),
        ),
      ).toEqual([])
    } finally {
      warn.mockRestore()
    }
  })

  test('the researcher is the same whether or not the orchestrator is disabled', async () => {
    writeUserConfig({})
    const on = await run()
    writeUserConfig({ disabled_agents: ['orchestrator'] })
    const off = await run()
    expect(JSON.stringify(on.agent?.['connections-researcher'])).toBe(
      JSON.stringify(off.agent?.['connections-researcher']),
    )
  })

  // The researcher's v1 permissions are the same as on main: its own
  // frontmatter denies come first and an operator overlay that allows a tool is
  // honored, with the orchestrator emitted or not.
  test.each([
    ['emitted', {}],
    ['disabled', { disabled_agents: ['orchestrator'] }],
  ])(
    'a v1 overlay that allows bash and edit on the researcher is honored with the orchestrator %s',
    async (_name, extra) => {
      writeUserConfig({
        ...extra,
        agents: {
          'connections-researcher': {
            permission: { bash: 'allow', edit: 'allow' },
          },
        },
      })
      const config = await run()
      expect(decision(config, 'connections-researcher', 'bash')).toBe('allow')
      expect(decision(config, 'connections-researcher', 'edit')).toBe('allow')
    },
  )

  test('the researcher keeps its frontmatter denies when no overlay touches it', async () => {
    writeUserConfig({})
    const config = await run()
    expect(decision(config, 'connections-researcher', 'bash')).toBe('deny')
    expect(decision(config, 'connections-researcher', 'edit')).toBe('deny')
  })

  describe('seats copy the shipped councillor', () => {
    const seats = {
      'seat-a': { model: 'anthropic/claude-opus-5-5', variant: 'high' },
    }

    test('a seat has the councillor prompt and tools and the same read-only denies', async () => {
      writeUserConfig({ council_seats: seats })
      const config = await run()
      const councillor = config.agent?.councillor
      const seat = config.agent?.['seat-a']
      expect(seat?.prompt).toBe(councillor?.prompt)
      expect(seat?.prompt?.length).toBeGreaterThan(200)
      expect(seat?.model).toBe('anthropic/claude-opus-5-5')
      expect(seat?.variant).toBe('high')
      for (const tool of ['edit', 'bash', 'task']) {
        expect(hidden(config, 'seat-a', tool)).toBe(true)
      }
    })

    test('a seat keeps its denies against an overlay on the whole category', async () => {
      writeUserConfig({
        council_seats: seats,
        categories: {
          review: { permission: { '*': 'allow', bash: 'allow' } },
        },
      })
      const config = await run()
      for (const tool of ['edit', 'bash', 'task']) {
        expect(hidden(config, 'seat-a', tool)).toBe(true)
      }
    })

    test('a host entry of the seat name is a collision, never a replacement', async () => {
      writeUserConfig({ council_seats: seats })

      await expect(
        run({
          agent: {
            'seat-a': { permission: { bash: 'allow', edit: 'allow' } },
          },
        }),
      ).rejects.toThrow(/seat-a/)
    })

    test('a rerun over its own output keeps the seat and its denies', async () => {
      writeUserConfig({ council_seats: seats })
      const incoming: HostConfig = {}
      await run(incoming)
      await run(incoming)

      expect(incoming.agent?.['seat-a']?.model).toBe(
        'anthropic/claude-opus-5-5',
      )
      for (const tool of ['edit', 'bash', 'task']) {
        expect(hidden(incoming, 'seat-a', tool)).toBe(true)
      }
    })
  })

  describe('a same-named entry of the host or another plugin', () => {
    // A bundled role is an ordinary bundled agent here: an agent of that name
    // the user or another plugin already defined is theirs, and it stays
    // exactly as written. Only the connections researcher is replaced.
    test.each(READ_ONLY)(
      "a user's own %s is left exactly as written and Systematic's is not emitted",
      async (name) => {
        const mine = { prompt: 'MINE', permission: { bash: 'allow' as const } }
        const config = await run({ agent: { [name]: { ...mine } } })
        expect(config.agent?.[name]).toEqual(mine)
      },
    )

    test.each(WRITERS)(
      "a user's own %s is left exactly as written",
      async (name) => {
        const mine = { prompt: 'MINE' }
        const config = await run({ agent: { [name]: { ...mine } } })
        expect(config.agent?.[name]).toEqual(mine)
      },
    )
  })
})

describe('config-handler diagnostics', () => {
  const RESEARCHER = 'connections-researcher'
  const REVIEWER = 'correctness-reviewer'
  const SKILL = 'routed-skill'
  const FOREIGN_LINE = `[systematic] agent "${RESEARCHER}" is also defined by another config entry; applied Systematic's read-only definition and kept only that entry's model and variant.`
  const ORDER_LINE = `[systematic] agent "${REVIEWER}" has permission rules whose written order OpenCode v1 cannot hold, so a later rule may lose to an earlier one; the rules are applied grouped by permission name. Causes: two permission names that can match one tool with rules written in between each other or before a rule named *, an integer-like pattern that would be reordered, or a deny of the tool-output directory that would be added or replaced. Writing exact tool names in place of wildcard names avoids the first.`
  const AGENT_LINE = `[systematic] skill "${SKILL}" sets agent "nope", which is not an OpenCode agent; it is ignored. Write an OpenCode command to route it.`
  const MODEL_LINE = `[systematic] skill "${SKILL}" sets model "bad", which is not in provider/model form; it is ignored. Write an OpenCode command to route it.`

  let root: string
  let savedConfigDir: string | undefined

  function write(file: string, content: string): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }

  function writeAgent(
    category: string,
    name: string,
    frontmatter: Record<string, unknown>,
  ): void {
    write(
      path.join(root, 'bundled/agents', category, `${name}.md`),
      `${formatFrontmatter({ name, description: name, ...frontmatter })}\n# ${name}\n`,
    )
  }

  /** A project directory whose skill declares routing OpenCode cannot run. */
  function makeProject(name: string): string {
    const directory = path.join(root, name)
    write(
      path.join(directory, '.opencode/skills', SKILL, 'SKILL.md'),
      `---\nname: ${SKILL}\ndescription: Routed\ncontext: fork\nagent: nope\nmodel: bad\n---\nBody\n`,
    )
    return directory
  }

  beforeEach(() => {
    root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-handler-diag-')),
    )
    savedConfigDir = process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG_DIR
    resetSecuritySensitiveAgentNotices()
    writeAgent('research', RESEARCHER, { mode: 'subagent' })
    // The file's own `edit` rule, then `ed*`, then `edit` again: no v1 map
    // holds that order.
    writeAgent('review', REVIEWER, {
      mode: 'subagent',
      permission: { edit: 'deny' },
    })
    write(
      path.join(root, 'home/.config/opencode/systematic.json'),
      JSON.stringify({
        categories: { review: { permission: { 'ed*': 'allow' } } },
        agents: { [REVIEWER]: { permission: { edit: { 'src/**': 'deny' } } } },
      }),
    )
  })

  afterEach(() => {
    if (savedConfigDir !== undefined) {
      process.env.OPENCODE_CONFIG_DIR = savedConfigDir
    }
    fs.rmSync(root, { recursive: true, force: true })
  })

  function makeHandler(directory: string, report?: DiagnosticReporter) {
    return createConfigHandler({
      directory,
      report,
      bundledSkillsDir: path.join(root, 'bundled/skills'),
      bundledAgentsDir: path.join(root, 'bundled/agents'),
      bundledCommandsDir: path.join(root, 'bundled/commands'),
      homeDir: path.join(root, 'home'),
      opencodeConfigDir: path.join(root, 'home/.config/opencode'),
    })
  }

  function foreignConfig(): Config {
    return { agent: { [RESEARCHER]: { model: 'openai/gpt-5' } } }
  }

  test('prints each line once, alone, across repeat runs', async () => {
    const handler = makeHandler(makeProject('one'))
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const config = foreignConfig()
      await handler(config)
      await handler(config)
      expect(warnSpy.mock.calls as unknown[][]).toEqual([
        [ORDER_LINE],
        [FOREIGN_LINE],
        [AGENT_LINE],
        [MODEL_LINE],
      ])
    } finally {
      warnSpy.mockRestore()
    }
  })

  const fixable = (kind: string, subject: string, toast?: string) => ({
    noticeClass: 'fixable' as const,
    identity: { kind, subject },
    ...(toast && { toast }),
  })
  const routingToast = (field: string) =>
    `Skill "${SKILL}": its ${field} setting is ignored. Write an OpenCode command to route it.`

  test('hands each diagnostic to the reporter with its class and identity', async () => {
    const reported: [string, DiagnosticNotice][] = []
    const handler = makeHandler(makeProject('one'), (line, notice) =>
      reported.push([line, notice]),
    )
    const warnSpy = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await handler(foreignConfig())
      expect(warnSpy.mock.calls).toEqual([])
    } finally {
      warnSpy.mockRestore()
    }

    expect(reported).toEqual([
      [
        ORDER_LINE,
        fixable(
          'permission-order-not-kept',
          REVIEWER,
          `Agent "${REVIEWER}" has permission rules that OpenCode v1 cannot keep in order. Use exact tool names instead of wildcard names.`,
        ),
      ],
      [FOREIGN_LINE, fixable('agent-definition-replaced', RESEARCHER)],
      [
        AGENT_LINE,
        fixable(
          'skill-routing-ignored',
          `${SKILL}.agent`,
          routingToast('agent'),
        ),
      ],
      [
        MODEL_LINE,
        fixable(
          'skill-routing-ignored',
          `${SKILL}.model`,
          routingToast('model'),
        ),
      ],
    ])
  })

  test('reports a replaced read-only agent once for each project directory', async () => {
    const seen: string[] = []
    const run = async (name: string) => {
      seen.length = 0
      await makeHandler(path.join(root, name), (_line, notice) =>
        seen.push(notice.identity.kind),
      )(foreignConfig())
      return seen.filter((kind) => kind === 'agent-definition-replaced').length
    }

    expect(await run('one')).toBe(1)
    expect(await run('one')).toBe(0)
    expect(await run('two')).toBe(1)
  })

  test('builds the same config when the reporter throws', async () => {
    const directory = makeProject('one')
    const quiet = foreignConfig()
    await makeHandler(directory, () => {})(quiet)
    resetSecuritySensitiveAgentNotices()
    const broken = foreignConfig()
    await makeHandler(directory, () => {
      throw new Error('sink broke')
    })(broken)

    expect(broken).toEqual(quiet)
  })
})
