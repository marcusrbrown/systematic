/**
 * Shared asset plan.
 *
 * The plan is the host-neutral half of what the v1 `config` hook used to do
 * inline: which agents, commands and enabled skills exist, and an *ordered*
 * list of permission triples per agent. The v1 adapter folds that list back
 * into today's object map. These tests pin the plan against the v1 handler
 * output (the v1 golden tests pin the bytes; this file pins the seam).
 */
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Config } from '@opencode-ai/sdk'
import {
  extractAgentFrontmatter,
  findAgentsInDir,
} from '../../src/lib/agents.js'
import {
  type AssetPlan,
  type AssetPlanInput,
  buildAssetPlan,
  type PermissionRuleTriple,
  type PlannedAgent,
  SKETCHER_DISPATCH_SKILLS,
} from '../../src/lib/asset-plan.js'
import { loadConfigWithSources } from '../../src/lib/config.js'
import {
  createConfigHandler,
  foldPermissionRulesToV1Map,
  toV1AgentConfig,
} from '../../src/lib/config-handler.js'
import { permissionMapToTriples } from '../../src/lib/opencode-v2-permissions.js'
import { CHILD_CONTROL_TOOL_NAMES } from '../../src/lib/orchestrator.js'
import { findSkillsInDir } from '../../src/lib/skills.js'
import { isRecord } from '../../src/lib/validation.js'
import {
  GOLDEN_ASSET_FILES,
  GOLDEN_DISCOVERED_SKILL_FILES,
} from '../fixtures/opencode-v1-goldens/assets.js'
import {
  FIXTURE_WORKFLOW_AGENT,
  ORCHESTRATION_AGENT_NAMES,
  ORCHESTRATION_FIXTURE_FILES,
} from '../helpers/orchestration-fixture.js'
import { createTempDirTracker } from '../helpers/temp-dirs.js'

const tempDirs = createTempDirTracker()

interface Fixture {
  root: string
  bundledRoot: string
  homeDir: string
  project: string
  customDir: string
}

let fixture: Fixture
let originalHomedir: typeof os.homedir
let originalConfigDirEnv: string | undefined

function writeTree(
  root: string,
  files: Readonly<Record<string, string>>,
): void {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(root, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, content)
  }
}

beforeEach(() => {
  originalHomedir = os.homedir
  originalConfigDirEnv = process.env.OPENCODE_CONFIG_DIR

  const root = tempDirs.track(
    fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'asset-plan-')),
  )
  fixture = {
    root,
    bundledRoot: path.join(root, 'bundled'),
    homeDir: path.join(root, 'home'),
    project: path.join(root, 'project'),
    customDir: path.join(root, 'custom'),
  }
  fs.mkdirSync(fixture.homeDir, { recursive: true })
  fs.mkdirSync(fixture.project, { recursive: true })
  writeTree(fixture.bundledRoot, GOLDEN_ASSET_FILES)
  writeTree(fixture.project, GOLDEN_DISCOVERED_SKILL_FILES)

  os.homedir = () => fixture.homeDir
  delete process.env.OPENCODE_CONFIG_DIR
})

afterEach(() => {
  os.homedir = originalHomedir
  if (originalConfigDirEnv === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = originalConfigDirEnv
  tempDirs.cleanup()
})

function writeSystematicConfig(config: Record<string, unknown>): void {
  fs.mkdirSync(fixture.customDir, { recursive: true })
  fs.writeFileSync(
    path.join(fixture.customDir, 'systematic.json'),
    JSON.stringify(config),
  )
  process.env.OPENCODE_CONFIG_DIR = fixture.customDir
}

function bundledDirs() {
  return {
    bundledSkillsDir: path.join(fixture.bundledRoot, 'skills'),
    bundledAgentsDir: path.join(fixture.bundledRoot, 'agents'),
    bundledCommandsDir: path.join(fixture.bundledRoot, 'commands'),
  }
}

function planInput(nativeAgentNames: readonly string[] = []): AssetPlanInput {
  const { config, overlays } = loadConfigWithSources(fixture.project)
  return {
    config,
    overlays,
    nativeAgentNames,
    directory: fixture.project,
    homeDir: fixture.homeDir,
    opencodeConfigDir: path.join(fixture.homeDir, '.config/opencode'),
    opencodeConfigDirOverride: process.env.OPENCODE_CONFIG_DIR,
    ...bundledDirs(),
  }
}

function planWith(
  config: Record<string, unknown> | undefined,
  nativeAgentNames: readonly string[] = [],
): AssetPlan {
  if (config !== undefined) writeSystematicConfig(config)
  return buildAssetPlan(planInput(nativeAgentNames))
}

async function runV1Handler(incoming: Config = {}): Promise<Config> {
  const handler = createConfigHandler({
    directory: fixture.project,
    homeDir: fixture.homeDir,
    ...bundledDirs(),
  })
  await handler(incoming)
  return incoming
}

function agentNamed(plan: AssetPlan, name: string): PlannedAgent {
  const agent = plan.agents[name]
  if (agent === undefined) throw new Error(`Plan has no agent ${name}`)
  return agent
}

/**
 * Every agent but the orchestrator ends its rules on a deny for each
 * child-control tool. They have their own describe below; the rule-order tests
 * read the rules without them.
 */
function withoutChildControl<T extends { permission: string }>(
  rules: readonly T[],
): T[] {
  const names: readonly string[] = CHILD_CONTROL_TOOL_NAMES
  return rules.filter((rule) => !names.includes(rule.permission))
}

/** The agent's own permission map less the child-control keys. */
function ownPermissionEntries(config: PlannedAgent['config']) {
  const names: readonly string[] = CHILD_CONTROL_TOOL_NAMES
  return Object.entries(config.permission ?? {}).filter(
    ([tool]) => !names.includes(tool),
  )
}

function rawManagedRules(
  plan: AssetPlan,
  name: string,
): readonly PermissionRuleTriple[] {
  const { permission } = agentNamed(plan, name)
  if (permission.kind !== 'managed') {
    throw new Error(`Agent ${name} has no managed permission rules`)
  }
  return permission.rules
}

function managedRules(
  plan: AssetPlan,
  name: string,
): readonly PermissionRuleTriple[] {
  return withoutChildControl(rawManagedRules(plan, name))
}

function skillTriples(
  rules: readonly PermissionRuleTriple[],
): [string, string][] {
  return rules
    .filter((rule) => rule.permission === 'skill')
    .map((rule) => [rule.pattern, rule.setting])
}

describe('buildAssetPlan: agreement with the v1 handler', () => {
  test('lists the same agents, commands and enabled skills as the folded v1 map for the golden tree', async () => {
    const plan = planWith(undefined)
    const emitted = await runV1Handler()

    expect(Object.keys(plan.agents)).toEqual(Object.keys(emitted.agent ?? {}))
    expect(Object.keys(plan.commands)).toEqual(
      Object.keys(emitted.command ?? {}),
    )
    // The two integer-like fixture skills are enabled alongside the named ones.
    expect([...plan.enabledSkills].sort()).toEqual(
      [
        '10',
        '2',
        'fixture-alpha',
        'fixture-args',
        'fixture-beta',
        'ns:fixture-gamma',
        'fixture-hidden',
        'fixture-manual',
        'fixture-routed',
        'git-worktree',
        'using-systematic',
      ].sort(),
    )
    expect(plan.skillsDir).toBe(bundledDirs().bundledSkillsDir)

    // Folding each planned agent reproduces the handler's agent bytes.
    for (const [name, planned] of Object.entries(plan.agents)) {
      const folded = toV1AgentConfig(planned)
      expect(JSON.stringify(folded)).toBe(JSON.stringify(emitted.agent?.[name]))
    }
    for (const [name, command] of Object.entries(plan.commands)) {
      expect(JSON.stringify(command)).toBe(
        JSON.stringify(emitted.command?.[name]),
      )
    }
  })

  test('folded permission output matches the handler for an overlay scenario', async () => {
    writeSystematicConfig({
      categories: {
        review: {
          permission: {
            bash: 'ask',
            edit: { '*': 'deny', 'src/**': 'allow' },
          },
        },
      },
      agents: { 'correctness-reviewer': { skills: ['fixture-beta'] } },
    })
    const plan = buildAssetPlan(planInput())
    const emitted = await runV1Handler()

    for (const [name, planned] of Object.entries(plan.agents)) {
      expect(JSON.stringify(toV1AgentConfig(planned))).toBe(
        JSON.stringify(emitted.agent?.[name]),
      )
    }
  })
})

describe('buildAssetPlan: agent set', () => {
  test('an empty nativeAgentNames keeps every bundled agent', () => {
    const plan = planWith(undefined, [])
    expect(Object.keys(plan.agents).sort()).toEqual([
      'adversarial-reviewer',
      'correctness-reviewer',
      'repo-research-analyst',
      'security-reviewer',
    ])
  })

  test('a native agent name drops the bundled agent of the same name and nothing else', () => {
    const plan = planWith(undefined, ['security-reviewer'])
    expect(Object.keys(plan.agents).sort()).toEqual([
      'adversarial-reviewer',
      'correctness-reviewer',
      'repo-research-analyst',
    ])
  })

  test('disabled skills, agents and commands are absent from the plan', () => {
    const plan = planWith({
      disabled_skills: ['git-worktree'],
      disabled_agents: ['adversarial-reviewer'],
      disabled_commands: ['fixture-command'],
    })
    expect(plan.enabledSkills).not.toContain('git-worktree')
    expect(plan.commands).not.toHaveProperty('systematic:git-worktree')
    expect(plan.commands).not.toHaveProperty('systematic:fixture-command')
    expect(plan.agents).not.toHaveProperty('adversarial-reviewer')
    expect(plan.commands).toHaveProperty('systematic:fixture-alpha')
  })

  test('skills_as_commands=false drops discovered skills but keeps bundled skill commands', () => {
    const baseline = planWith(undefined)
    expect(Object.keys(baseline.commands)).toContain('fixture-discovered')

    const off = planWith({ skills_as_commands: false })
    expect(Object.keys(off.commands)).not.toContain('fixture-discovered')
    expect(Object.keys(off.commands)).toContain('systematic:fixture-alpha')
  })
})

describe('buildAssetPlan: routing fields of discovered skills', () => {
  function writeRoutedSkill(name: string, routing: string): void {
    const dir = path.join(fixture.project, '.claude/skills', name)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      `---\nname: ${name}\ndescription: Routed ${name}\n${routing}---\n# ${name}\n\nBody.\n`,
    )
  }

  test('a discovered command never carries routing fields; the declared values are listed apart', () => {
    writeRoutedSkill('routed', 'context: fork\nagent: Explore\nmodel: sonnet\n')
    const plan = planWith(undefined)

    expect(Object.keys(plan.commands.routed ?? {}).sort()).toEqual([
      'description',
      'template',
    ])
    expect(plan.discoveredRouting).toEqual({
      routed: { agent: 'Explore', model: 'sonnet', subtask: true },
    })
  })

  test('a discovered skill that declares nothing is not listed', () => {
    const plan = planWith(undefined)

    expect(plan.commands).toHaveProperty('fixture-discovered')
    expect(plan.discoveredRouting).toEqual({})
  })

  test('a routing declaration is dropped from the list when its command is suppressed', () => {
    writeRoutedSkill('routed', 'context: fork\n')
    const plan = planWith({ disabled_commands: ['routed'] })

    expect(plan.commands).not.toHaveProperty('routed')
    expect(plan.discoveredRouting).toEqual({})
  })
})

describe('buildAssetPlan: agent overlay fields', () => {
  // The config schema rejects a wrongly-typed value for any of these fields
  // when the config loads, so a bad value never reaches the planner and there
  // is no negative case to pin here.
  test('an exact overlay setting all six fields reaches the planned agent config', () => {
    const plan = planWith({
      agents: {
        'adversarial-reviewer': {
          temperature: 0.3,
          top_p: 0.8,
          steps: 7,
          mode: 'primary',
          color: '#112233',
          hidden: true,
        },
      },
    })

    const { config } = agentNamed(plan, 'adversarial-reviewer')
    expect(config.temperature).toBe(0.3)
    expect(config.top_p).toBe(0.8)
    expect(config.steps).toBe(7)
    // The bundled agent's own frontmatter says `subagent`; the overlay wins.
    expect(config.mode).toBe('primary')
    expect(config.color).toBe('#112233')
    expect(config.hidden).toBe(true)
  })
})

describe('buildAssetPlan: ordered permission triples', () => {
  test('an agent without a permission overlay is unmanaged and keeps its own permission', () => {
    const plan = planWith(undefined)
    const agent = agentNamed(plan, 'adversarial-reviewer')
    expect(agent.permission).toEqual({ kind: 'unmanaged' })
    expect(ownPermissionEntries(agent.config)).toEqual([])

    const frontmatterOwned = agentNamed(plan, 'correctness-reviewer')
    expect(frontmatterOwned.permission).toEqual({ kind: 'unmanaged' })
    expect(
      ownPermissionEntries(frontmatterOwned.config).length,
    ).toBeGreaterThan(0)
  })

  test('a managed skills list is deny * then one allow per skill, in list order', () => {
    const plan = planWith({
      agents: {
        'correctness-reviewer': { skills: ['fixture-beta', 'fixture-alpha'] },
      },
    })
    expect(managedRules(plan, 'correctness-reviewer')).toEqual([
      { permission: 'edit', pattern: '*', setting: 'deny' },
      {
        permission: 'skill',
        pattern: '*',
        setting: 'deny',
        fromSkillsList: true,
      },
      {
        permission: 'skill',
        pattern: 'fixture-beta',
        setting: 'allow',
        fromSkillsList: true,
      },
      {
        permission: 'skill',
        pattern: 'fixture-alpha',
        setting: 'allow',
        fromSkillsList: true,
      },
    ])
  })

  test('a hand-written rule that overrides a list rule for the same skill is no longer marked as from the list', () => {
    const plan = planWith({
      categories: { review: { skills: ['fixture-alpha', 'fixture-beta'] } },
      agents: {
        'correctness-reviewer': {
          permission: { skill: { 'fixture-alpha': 'allow' } },
        },
      },
    })
    const marked = managedRules(plan, 'correctness-reviewer')
      .filter((rule) => rule.permission === 'skill')
      .map((rule) => [rule.pattern, rule.fromSkillsList === true])
    expect(marked).toEqual([
      ['*', true],
      ['fixture-alpha', true],
      ['fixture-beta', true],
      ['fixture-alpha', false],
    ])
  })

  test('an exact skills overlay over a category overlay writes * again after the category allows', () => {
    const plan = planWith({
      categories: { review: { skills: ['fixture-alpha', 'fixture-beta'] } },
      agents: {
        'correctness-reviewer': { skills: ['fixture-beta'] },
        'repo-research-analyst': { skills: [] },
      },
    })
    expect(skillTriples(managedRules(plan, 'correctness-reviewer'))).toEqual([
      ['*', 'deny'],
      ['fixture-alpha', 'allow'],
      ['fixture-beta', 'allow'],
      ['*', 'deny'],
      ['fixture-beta', 'allow'],
    ])
    // An explicitly empty managed list is deny-all with no allows.
    expect(skillTriples(managedRules(plan, 'repo-research-analyst'))).toEqual([
      ['*', 'deny'],
    ])
  })

  test('a later layer writes its rules after every earlier layer, with nothing removed or moved', () => {
    const plan = planWith({
      categories: { review: { permission: { '*': 'allow' } } },
      agents: { 'correctness-reviewer': { permission: { edit: 'deny' } } },
    })

    // The frontmatter's `edit: deny`, the category's wildcard, then the agent's `edit: deny`.
    expect(managedRules(plan, 'correctness-reviewer')).toEqual([
      { permission: 'edit', pattern: '*', setting: 'deny' },
      { permission: '*', pattern: '*', setting: 'allow' },
      { permission: 'edit', pattern: '*', setting: 'deny' },
    ])
  })

  test('within one overlay the permission rules come before the skills list rules', () => {
    const plan = planWith({
      agents: {
        'correctness-reviewer': {
          skills: ['fixture-alpha'],
          permission: { bash: 'deny', webfetch: 'ask' },
        },
      },
    })

    expect(
      managedRules(plan, 'correctness-reviewer').map(
        (rule) => `${rule.permission}:${rule.pattern}=${rule.setting}`,
      ),
    ).toEqual([
      'edit:*=deny',
      'bash:*=deny',
      'webfetch:*=ask',
      'skill:*=deny',
      'skill:fixture-alpha=allow',
    ])
  })

  test('integer-like skill names keep true insertion order in the list, and the v1 fold reproduces the hoisted map', () => {
    const plan = planWith({
      agents: {
        'correctness-reviewer': { skills: ['10', 'fixture-alpha', '2'] },
      },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    // The ordered list is NOT hoisted: * deny first, then the allows as given.
    expect(skillTriples(rules)).toEqual([
      ['*', 'deny'],
      ['10', 'allow'],
      ['fixture-alpha', 'allow'],
      ['2', 'allow'],
    ])

    // The v1 fold is a plain object, so it hoists '2' and '10' ahead of '*'.
    // This is today's v1 behavior, pinned by the v1 golden tests; it is a known
    // hazard, deliberately not fixed here.
    const folded = foldPermissionRulesToV1Map(rules)
    // The list's allows also carry the prefixed form, placed after each bare one.
    expect(Object.entries(folded?.skill ?? {})).toEqual([
      ['2', 'allow'],
      ['10', 'allow'],
      ['*', 'deny'],
      ['systematic:10', 'allow'],
      ['fixture-alpha', 'allow'],
      ['systematic:fixture-alpha', 'allow'],
      ['systematic:2', 'allow'],
    ])
  })
})

describe('foldPermissionRulesToV1Map', () => {
  test('returns undefined for an empty list', () => {
    expect(foldPermissionRulesToV1Map([])).toBeUndefined()
  })

  test('groups by permission in first-appearance order and keeps pattern order', () => {
    const folded = foldPermissionRulesToV1Map([
      { permission: 'edit', pattern: '*', setting: 'deny' },
      { permission: 'bash', pattern: '*', setting: 'ask' },
      { permission: 'edit', pattern: 'src/**', setting: 'allow' },
    ])
    expect(Object.keys(folded ?? {})).toEqual(['edit', 'bash'])
    expect(Object.entries(folded?.edit ?? {})).toEqual([
      ['*', 'deny'],
      ['src/**', 'allow'],
    ])
  })

  test('a repeated permission and pattern is last-match-wins and moves to the end', () => {
    const folded = foldPermissionRulesToV1Map([
      { permission: 'skill', pattern: '*', setting: 'deny' },
      { permission: 'skill', pattern: 'a', setting: 'allow' },
      { permission: 'skill', pattern: '*', setting: 'allow' },
    ])
    expect(Object.entries(folded?.skill ?? {})).toEqual([
      ['a', 'allow'],
      ['*', 'allow'],
    ])
  })

  test('an explicit prefixed allow set before the list still reaches systematic_skill', () => {
    const folded = foldPermissionRulesToV1Map([
      { permission: 'skill', pattern: 'systematic:a', setting: 'allow' },
      {
        permission: 'skill',
        pattern: '*',
        setting: 'deny',
        fromSkillsList: true,
      },
      {
        permission: 'skill',
        pattern: 'a',
        setting: 'allow',
        fromSkillsList: true,
      },
    ])
    expect(Object.entries(folded?.skill ?? {})).toEqual([
      ['*', 'deny'],
      ['a', 'allow'],
      ['systematic:a', 'allow'],
    ])
  })
})

describe('buildAssetPlan: invalid config', () => {
  test('the builder never reads config files; the throw stays at the v1 loader seam', async () => {
    writeSystematicConfig({ disabled_skills: ['git-worktree'] })
    const input = planInput()

    // Break the file after it was loaded. The plan is built from `input`.
    fs.writeFileSync(
      path.join(fixture.customDir, 'systematic.json'),
      '{ "disabled_skills": "not-an-array" }',
    )
    const plan = buildAssetPlan(input)
    expect(plan.enabledSkills).not.toContain('git-worktree')

    // The v1 handler re-reads config on every call and throws, exactly as before.
    await expect(runV1Handler()).rejects.toThrow('Invalid Systematic config in')
    expect(() => loadConfigWithSources(fixture.project)).toThrow(
      'Invalid Systematic config in',
    )
  })
})

describe('buildAssetPlan: purity', () => {
  test('the same input yields the same plan and the input is not mutated', () => {
    writeSystematicConfig({
      agents: { 'correctness-reviewer': { skills: ['fixture-alpha'] } },
    })
    const input = planInput(['security-reviewer'])
    const before = structuredClone({
      config: input.config,
      overlays: input.overlays,
      nativeAgentNames: input.nativeAgentNames,
    })

    const first = buildAssetPlan(input)
    const second = buildAssetPlan(input)

    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect({
      config: input.config,
      overlays: input.overlays,
      nativeAgentNames: input.nativeAgentNames,
    }).toEqual(before)
    expect(isRecord(first.agents)).toBe(true)
  })
})

describe('buildAssetPlan: an ordered allow list in frontmatter', () => {
  const LISTED_TOOLS = [
    'read',
    'grep',
    'glob',
    'bash',
    'webfetch',
    'systematic_search',
    'execute',
  ] as const

  const BLOCK_ORDER = [
    '*',
    ...LISTED_TOOLS,
    'external_directory',
  ] as const satisfies readonly string[]

  const ALLOW_LIST_AGENT = `---
name: correctness-reviewer
description: Reads with an ordered allow list
mode: subagent
permission:
  '*': deny
${LISTED_TOOLS.map((tool) => `  ${tool}: allow`).join('\n')}
  external_directory: allow
---
# Correctness Reviewer

Fixture prompt.
`

  const blockTriples: PermissionRuleTriple[] = BLOCK_ORDER.map(
    (permission) => ({
      permission,
      pattern: '*',
      setting: permission === '*' ? 'deny' : 'allow',
    }),
  )

  // Overlay targets must be bundled agent names, so the fixture reviewer's
  // file is replaced by one that carries the block.
  beforeEach(() => {
    writeTree(fixture.bundledRoot, {
      'agents/review/correctness-reviewer.md': ALLOW_LIST_AGENT,
    })
  })

  /** The last rule that matches `tool`, or nothing: last match wins. */
  function outcome(
    rules: readonly PermissionRuleTriple[],
    tool: string,
  ): PermissionRuleTriple['setting'] | undefined {
    return rules.findLast(
      (rule) => rule.permission === '*' || rule.permission === tool,
    )?.setting
  }

  test('without an overlay the agent keeps the block as written, in order', () => {
    const agent = agentNamed(planWith(undefined), 'correctness-reviewer')

    expect(agent.permission).toEqual({ kind: 'unmanaged' })
    expect(ownPermissionEntries(agent.config)).toEqual(
      blockTriples.map(({ permission, setting }) => [permission, setting]),
    )
  })

  test('without an overlay the v1 agent config carries the block in order', () => {
    const folded = toV1AgentConfig(
      agentNamed(planWith(undefined), 'correctness-reviewer'),
    )

    expect(ownPermissionEntries(folded)).toEqual(
      blockTriples.map(({ permission, setting }) => [permission, setting]),
    )
    expect(ownPermissionEntries(folded).map(([tool]) => tool)).toEqual([
      ...BLOCK_ORDER,
    ])
  })

  test('an overlay that sets another permission keeps the block first, in order, as triples', () => {
    const plan = planWith({
      agents: { 'correctness-reviewer': { permission: { edit: 'ask' } } },
    })

    expect(managedRules(plan, 'correctness-reviewer')).toEqual([
      ...blockTriples,
      { permission: 'edit', pattern: '*', setting: 'ask' },
    ])
  })

  test('an overlay bash: deny comes after the block and makes deny the last rule for bash', () => {
    const plan = planWith({
      agents: { 'correctness-reviewer': { permission: { bash: 'deny' } } },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(rules).toEqual([
      ...blockTriples,
      { permission: 'bash', pattern: '*', setting: 'deny' },
    ])
    expect(outcome(rules, 'bash')).toBe('deny')
    expect(outcome(rules, 'read')).toBe('allow')
    expect(foldPermissionRulesToV1Map(rules)?.bash).toEqual({ '*': 'deny' })
  })

  test('an overlay systematic_skill: allow comes after every rule of the block', () => {
    const plan = planWith({
      agents: {
        'correctness-reviewer': { permission: { systematic_skill: 'allow' } },
      },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(rules).toEqual([
      ...blockTriples,
      { permission: 'systematic_skill', pattern: '*', setting: 'allow' },
    ])
    expect(outcome(rules, 'systematic_skill')).toBe('allow')
    expect(outcome(rules, 'write')).toBe('deny')
  })

  test("an overlay '*': deny comes after the listed allows and turns them off", () => {
    const plan = planWith({
      agents: { 'correctness-reviewer': { permission: { '*': 'deny' } } },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(rules).toEqual([
      ...blockTriples,
      { permission: '*', pattern: '*', setting: 'deny' },
    ])
    for (const tool of [...LISTED_TOOLS, 'external_directory']) {
      expect(outcome(rules, tool)).toBe('deny')
    }
    expect(outcome(rules, 'write')).toBe('deny')
  })

  test("an overlay '*': ask comes after the listed allows and overrides them", () => {
    const plan = planWith({
      agents: { 'correctness-reviewer': { permission: { '*': 'ask' } } },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(rules).toEqual([
      ...blockTriples,
      { permission: '*', pattern: '*', setting: 'ask' },
    ])
    expect(outcome(rules, 'read')).toBe('ask')
    expect(outcome(rules, 'write')).toBe('ask')
  })

  test('external_directory: allow after the wildcard survives in order through the fold', () => {
    const plan = planWith({
      agents: { 'correctness-reviewer': { permission: { edit: 'ask' } } },
    })
    const folded = foldPermissionRulesToV1Map(
      managedRules(plan, 'correctness-reviewer'),
    )

    expect(Object.keys(folded ?? {})).toEqual([...BLOCK_ORDER, 'edit'])
    expect(folded?.['*']).toEqual({ '*': 'deny' })
    expect(folded?.external_directory).toEqual({ '*': 'allow' })
  })
})

describe('buildAssetPlan: an overlay rule for a tool the shipped reviewer block names', () => {
  /** The last whole-tool rule that matches `tool`: last match wins. */
  function outcome(
    rules: readonly PermissionRuleTriple[],
    tool: string,
  ): PermissionRuleTriple['setting'] | undefined {
    return rules.findLast(
      (rule) =>
        rule.pattern === '*' &&
        (rule.permission === '*' || rule.permission === tool),
    )?.setting
  }

  const SHIPPED_REVIEWER = fs.readFileSync(
    path.join(import.meta.dir, '../../agents/review/correctness-reviewer.md'),
    'utf8',
  )

  beforeEach(() => {
    writeTree(fixture.bundledRoot, {
      'agents/review/correctness-reviewer.md': SHIPPED_REVIEWER,
    })
  })

  test('with no wildcard overlay, an agent allow brings the tool back', () => {
    const plan = planWith({
      agents: {
        'correctness-reviewer': { permission: { systematic_skill: 'allow' } },
      },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(outcome(rules, 'systematic_skill')).toBe('allow')
    expect(outcome(rules, 'task')).toBe('deny')
  })

  // An overlay is written after the block, and a later rule wins, so an
  // agent rule overrides a category rule in either direction.
  test("under a category '*': deny, an agent allow for a tool the block names is allowed", () => {
    const plan = planWith({
      categories: { review: { permission: { '*': 'deny' } } },
      agents: {
        'correctness-reviewer': {
          permission: { systematic_skill: 'allow', read: 'allow' },
        },
      },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(outcome(rules, 'systematic_skill')).toBe('allow')
    expect(outcome(rules, 'read')).toBe('allow')
    expect(outcome(rules, 'edit')).toBe('deny')
    expect(outcome(rules, 'task')).toBe('deny')
  })

  test("under a category '*': allow, an agent deny for a tool the block names stays denied", () => {
    const plan = planWith({
      categories: { review: { permission: { '*': 'allow' } } },
      agents: { 'correctness-reviewer': { permission: { edit: 'deny' } } },
    })
    const rules = managedRules(plan, 'correctness-reviewer')

    expect(outcome(rules, 'edit')).toBe('deny')
    expect(outcome(rules, 'webfetch')).toBe('allow')
  })
})

describe('buildAssetPlan: the orchestrator and its roles', () => {
  const GOLDEN_AGENTS = [
    'adversarial-reviewer',
    'correctness-reviewer',
    'repo-research-analyst',
    'security-reviewer',
  ]
  const OTHER_AGENTS = [...GOLDEN_AGENTS, FIXTURE_WORKFLOW_AGENT].sort()

  beforeEach(() => {
    writeTree(fixture.bundledRoot, ORCHESTRATION_FIXTURE_FILES)
  })

  function names(plan: AssetPlan): string[] {
    return Object.keys(plan.agents).sort()
  }

  test('with no config at all the plan holds the six agents beside every other bundled agent', () => {
    const plan = planWith(undefined)
    expect(names(plan)).toEqual(
      [...OTHER_AGENTS, ...ORCHESTRATION_AGENT_NAMES].sort(),
    )
    expect(agentNamed(plan, 'orchestrator').config.mode).toBe('primary')
    expect(agentNamed(plan, 'oracle').config.mode).toBe('subagent')
    expect(agentNamed(plan, 'oracle').config.description).toEndWith(
      '(Oracle - Systematic)',
    )
  })

  test('the orchestrator is named the default agent', () => {
    const plan = planWith(undefined)
    expect(plan.defaultAgent).toBe('orchestrator')
  })

  test('the orchestrator in disabled_agents leaves no orchestrator, no default and no composed prompt, and keeps the roles', () => {
    writeSystematicConfig({})
    const input = planInput()
    for (const entry of ['orchestrator', 'workflow/orchestrator']) {
      const plan = buildAssetPlan({
        ...input,
        config: { ...input.config, disabled_agents: [entry] },
      })
      expect(plan.agents).not.toHaveProperty('orchestrator')
      expect(plan).not.toHaveProperty('defaultAgent')
      expect(plan).not.toHaveProperty('orchestratorBase')
      expect(names(plan)).toContain('oracle')
    }
  })

  test('a disabled role leaves no role, keeps the orchestrator and the default, and the rest of the roles', () => {
    writeSystematicConfig({})
    const input = planInput()
    for (const entry of ['explorer', 'research/explorer']) {
      const plan = buildAssetPlan({
        ...input,
        config: { ...input.config, disabled_agents: [entry] },
      })
      expect(plan.agents).not.toHaveProperty('explorer')
      expect(plan.agents).toHaveProperty('orchestrator')
      expect(plan.defaultAgent).toBe('orchestrator')
      for (const role of ['oracle', 'designer', 'fixer', 'councillor']) {
        expect(plan.agents).toHaveProperty(role)
      }
    }
  })

  test('an overlay with disable: true on a role leaves no role', () => {
    writeSystematicConfig({})
    const input = planInput()
    const plan = buildAssetPlan({
      ...input,
      overlays: {
        ...input.overlays,
        agents: {
          oracle: {
            value: { disable: true },
            sourcePath: 'test',
            keyPath: 'agents.oracle',
          },
        },
      },
    })
    expect(plan.agents).not.toHaveProperty('oracle')
    expect(plan.agents).toHaveProperty('orchestrator')
  })

  test('an overlay with disable: true on the orchestrator leaves no orchestrator and no default', () => {
    writeSystematicConfig({})
    const input = planInput()
    const plan = buildAssetPlan({
      ...input,
      overlays: {
        ...input.overlays,
        agents: {
          orchestrator: {
            value: { disable: true },
            sourcePath: 'test',
            keyPath: 'agents.orchestrator',
          },
        },
      },
    })
    expect(plan.agents).not.toHaveProperty('orchestrator')
    expect(plan).not.toHaveProperty('defaultAgent')
  })

  test('a native agent named orchestrator replaces the bundled one and no default is named', () => {
    writeSystematicConfig({})
    const plan = buildAssetPlan(planInput(['orchestrator']))
    expect(plan.agents).not.toHaveProperty('orchestrator')
    expect(plan).not.toHaveProperty('defaultAgent')
  })

  test('an orchestrator an overlay moved off primary is not named the default', () => {
    writeSystematicConfig({ agents: { orchestrator: { mode: 'subagent' } } })
    const plan = buildAssetPlan(planInput())
    expect(agentNamed(plan, 'orchestrator').config.mode).toBe('subagent')
    expect(plan).not.toHaveProperty('defaultAgent')
  })

  test.each([
    ['a category overlay', { categories: { workflow: { hidden: true } } }],
    ['an agent overlay', { agents: { orchestrator: { hidden: true } } }],
  ])('an orchestrator %s hides is not named the default', (_name, config) => {
    writeSystematicConfig(config)
    const plan = buildAssetPlan(planInput())
    expect(agentNamed(plan, 'orchestrator').config.hidden).toBe(true)
    // The v1 host rejects a hidden explicit default, so none is nominated.
    expect(plan).not.toHaveProperty('defaultAgent')
  })

  describe('the composed orchestrator prompt routes only to emitted agents', () => {
    // The shipped orchestrator body, so the route lines and the council
    // section the composer prunes are the real ones.
    beforeEach(() => {
      const shipped = fs.readFileSync(
        path.resolve(
          import.meta.dirname,
          '../../agents/workflow/orchestrator.md',
        ),
        'utf8',
      )
      fs.writeFileSync(
        path.join(fixture.bundledRoot, 'agents/workflow/orchestrator.md'),
        shipped,
      )
    })

    function promptFor(config: Record<string, unknown>): string {
      writeSystematicConfig({})
      const input = planInput()
      const plan = buildAssetPlan({
        ...input,
        config: { ...input.config, ...config },
      })
      return agentNamed(plan, 'orchestrator').config.prompt ?? ''
    }

    test('a disabled role has no route line and the others keep theirs', () => {
      const prompt = promptFor({ disabled_agents: ['oracle'] })
      expect(prompt).not.toMatch(/^- `oracle`: /m)
      expect(prompt).toMatch(/^- `explorer`: /m)
      expect(prompt).toMatch(/^- `fixer`: /m)
    })

    test('a disabled councillor with no seats leaves no council section and no roster', () => {
      const prompt = promptFor({ disabled_agents: ['councillor'] })
      expect(prompt).not.toContain('## Council')
      expect(prompt).not.toContain('`councillor`')
      expect(prompt).toContain('## This host')
    })

    test('a disabled councillor with seats keeps the council and lists the seats', () => {
      const prompt = promptFor({
        disabled_agents: ['councillor'],
        council_seats: { 'seat-a': { model: 'anthropic/claude-opus-5-5' } },
      })
      expect(prompt).toContain('## Council\n')
      expect(prompt).toContain('`seat-a` (provider `anthropic`)')
      expect(prompt).not.toContain('`councillor`')
    })

    test('an agent overlay that disables a role removes its route too', () => {
      writeSystematicConfig({})
      const input = planInput()
      const plan = buildAssetPlan({
        ...input,
        overlays: {
          ...input.overlays,
          agents: {
            designer: {
              value: { disable: true },
              sourcePath: 'test',
              keyPath: 'agents.designer',
            },
          },
        },
      })
      const prompt = agentNamed(plan, 'orchestrator').config.prompt ?? ''
      expect(prompt).not.toMatch(/^- `designer`: /m)
    })

    test('the stock config keeps every route and the roster, byte for byte stable', () => {
      const first = promptFor({})
      expect(first).toMatch(/^- `explorer`: /m)
      expect(first).toContain('## Council roster')
      expect(promptFor({})).toBe(first)
    })
  })

  describe('seats', () => {
    const SEATS = {
      'seat-b': { model: 'openai/gpt-6-astra' },
      'seat-a': { model: 'anthropic/claude-opus-5-5', variant: 'high' },
    }

    test('each seat is a copy of the bundled councillor with the seat model and variant', () => {
      const plan = planWith({ council_seats: SEATS })
      const councillor = agentNamed(plan, 'councillor')
      const a = agentNamed(plan, 'seat-a')
      const b = agentNamed(plan, 'seat-b')

      expect(a.config.model).toBe('anthropic/claude-opus-5-5')
      expect(a.config.variant).toBe('high')
      expect(b.config.model).toBe('openai/gpt-6-astra')
      expect(b.config).not.toHaveProperty('variant')
      for (const seat of [a, b]) {
        expect(seat.config.prompt).toBe(councillor.config.prompt)
        expect(seat.config.mode).toBe('subagent')
        expect(seat.config.tools).toEqual(councillor.config.tools)
        expect(seat.config.permission).toEqual(councillor.config.permission)
        expect(seat.permission).toEqual(councillor.permission)
      }
      // The bundled councillor stays model-free.
      expect(councillor.config).not.toHaveProperty('model')
    })

    test("a seat description carries its own Systematic marker, not the councillor's", () => {
      const plan = planWith({ council_seats: SEATS })
      expect(agentNamed(plan, 'seat-a').config.description).toEndWith(
        '(Seat-A - Systematic)',
      )
      expect(agentNamed(plan, 'seat-a').config.description).not.toContain(
        'Councillor - Systematic',
      )
    })

    test('seats follow the bundled agents in name order, whatever order they were written', () => {
      const plan = planWith({ council_seats: SEATS })
      const order = Object.keys(plan.agents)
      expect(order.slice(-2)).toEqual(['seat-a', 'seat-b'])
    })

    test('a seat inherits permission rules an overlay gave the category', () => {
      const plan = planWith({
        council_seats: SEATS,
        categories: { review: { permission: { webfetch: 'allow' } } },
      })
      const rules = managedRules(plan, 'seat-a')
      expect(rules).toContainEqual({
        permission: 'webfetch',
        pattern: '*',
        setting: 'allow',
      })
      expect(rules).toEqual(managedRules(plan, 'councillor'))
    })

    test('seats are still emitted when the bundled councillor is disabled', () => {
      writeSystematicConfig({ council_seats: SEATS })
      const input = planInput()
      const plan = buildAssetPlan({
        ...input,
        config: { ...input.config, disabled_agents: ['councillor'] },
      })
      expect(plan.agents).not.toHaveProperty('councillor')
      expect(plan.agents).toHaveProperty('seat-a')
      expect(plan.agents).toHaveProperty('seat-b')
    })

    test('no seats emits no seat agents', () => {
      const plan = planWith({})
      expect(names(plan)).toEqual(
        [...OTHER_AGENTS, ...ORCHESTRATION_AGENT_NAMES].sort(),
      )
    })

    test.each([
      ['a bundled role', 'oracle', /"oracle".*bundled agent/],
      ['the orchestrator', 'orchestrator', /"orchestrator".*bundled agent/],
      [
        'a bundled workflow agent',
        FIXTURE_WORKFLOW_AGENT,
        /"fixture-reviewer".*bundled agent/,
      ],
      ['a host built-in agent', 'build', /"build".*host agent/],
      ['another host built-in agent', 'explore', /"explore".*host agent/],
    ])(
      'a seat named like %s fails with a clear error',
      (_label, name, message) => {
        writeSystematicConfig({
          council_seats: { [name]: { model: 'a/b' } },
        })
        expect(() => buildAssetPlan(planInput())).toThrow(message)
      },
    )

    test('a seat named like a native agent fails with a clear error', () => {
      writeSystematicConfig({
        council_seats: { 'my-agent': { model: 'a/b' } },
      })
      expect(() => buildAssetPlan(planInput(['my-agent']))).toThrow(
        /"my-agent".*host agent/,
      )
    })

    test('a seat named like a disabled bundled agent still fails', () => {
      writeSystematicConfig({
        council_seats: { councillor: { model: 'a/b' } },
      })
      const input = planInput()
      expect(() =>
        buildAssetPlan({
          ...input,
          config: { ...input.config, disabled_agents: ['councillor'] },
        }),
      ).toThrow(/"councillor".*bundled agent/)
    })

    test('seats with no bundled councillor fail with a clear error', () => {
      fs.rmSync(path.join(fixture.bundledRoot, 'agents/review/councillor.md'))
      writeSystematicConfig({ council_seats: SEATS })
      expect(() => buildAssetPlan(planInput())).toThrow(
        /council_seats.*councillor/,
      )
    })
  })

  describe('orchestrator_routing_file', () => {
    function writeRouting(content: string | Buffer): string {
      const file = path.join(fixture.root, 'routing.md')
      fs.writeFileSync(file, content)
      return file
    }

    test('the file text is read once into the plan', () => {
      const file = writeRouting('Route design questions to the designer.\n')
      const plan = planWith({
        orchestrator_routing_file: file,
      })
      expect(plan.routingAppend).toBe(
        'Route design questions to the designer.\n',
      )
    })

    test('a home-relative path resolves against the input home directory', () => {
      fs.writeFileSync(path.join(fixture.homeDir, 'routing.md'), 'HOME-ROUTING')
      const plan = planWith({
        orchestrator_routing_file: '~/routing.md',
      })
      expect(plan.routingAppend).toBe('HOME-ROUTING')
    })

    test('the plan keeps the text it read, whatever the file does afterwards', () => {
      const file = writeRouting('FIRST')
      const plan = planWith({
        orchestrator_routing_file: file,
      })
      fs.writeFileSync(file, 'SECOND')
      expect(plan.routingAppend).toBe('FIRST')
    })

    test('no routing file leaves no routingAppend', () => {
      const plan = planWith({})
      expect(plan).not.toHaveProperty('routingAppend')
    })

    test('a disabled orchestrator reads nothing: a bad path is not looked at and no text is kept', () => {
      const plan = planWith({
        disabled_agents: ['orchestrator'],
        orchestrator_routing_file: '/no/such/file.md',
      })
      expect(plan).not.toHaveProperty('routingAppend')
      expect(plan.agents).not.toHaveProperty('orchestrator')
    })

    test('a missing file fails with a clear error naming the field and the path', () => {
      const missing = path.join(fixture.root, 'missing.md')
      writeSystematicConfig({
        orchestrator_routing_file: missing,
      })
      expect(() => buildAssetPlan(planInput())).toThrow(
        /orchestrator_routing_file/,
      )
      expect(() => buildAssetPlan(planInput())).toThrow(missing)
    })

    // The config accepts a drive-letter path on any platform. Where it is not
    // absolute, opening it would resolve against the working directory and
    // could pull an unintended local file into the prompt.
    test.skipIf(process.platform === 'win32')(
      'a drive-letter path is rejected on a platform where it is not absolute, and nothing is opened',
      () => {
        const foreign = 'C:\\x\\routing.md'
        // A relative file of that very name is the bait: opened as a relative
        // path, it would be read.
        const originalCwd = process.cwd()
        process.chdir(fixture.root)
        fs.writeFileSync(foreign, 'LOCAL-TEXT')
        try {
          writeSystematicConfig({
            orchestrator_routing_file: foreign,
          })
          expect(() => buildAssetPlan(planInput())).toThrow(
            /orchestrator_routing_file/,
          )
          expect(() => buildAssetPlan(planInput())).toThrow(
            /absolute path or a path starting with ~\//,
          )
        } finally {
          fs.rmSync(foreign, { force: true })
          process.chdir(originalCwd)
        }
      },
    )

    test('a directory fails with a clear error', () => {
      const dir = path.join(fixture.root, 'a-directory')
      fs.mkdirSync(dir)
      writeSystematicConfig({
        orchestrator_routing_file: dir,
      })
      expect(() => buildAssetPlan(planInput())).toThrow(
        /orchestrator_routing_file/,
      )
    })

    test('a file over the size cap fails with a clear error', () => {
      const file = writeRouting(Buffer.alloc(64 * 1024 + 1, 'a'))
      writeSystematicConfig({
        orchestrator_routing_file: file,
      })
      expect(() => buildAssetPlan(planInput())).toThrow(/larger than 65536/)
    })

    test('a file exactly at the size cap is read', () => {
      const file = writeRouting(Buffer.alloc(64 * 1024, 'a'))
      const plan = planWith({
        orchestrator_routing_file: file,
      })
      expect(plan.routingAppend?.length).toBe(64 * 1024)
    })
  })
})

describe('buildAssetPlan: child-control denies', () => {
  const SEATS = {
    'seat-b': { model: 'openai/gpt-6-astra' },
    'seat-a': { model: 'anthropic/claude-opus-5-5' },
  }

  beforeEach(() => {
    writeTree(fixture.bundledRoot, ORCHESTRATION_FIXTURE_FILES)
  })

  /** The last rule that names `tool` (exactly or as `*`) wins; nothing matching is nothing. */
  function outcome(
    rules: readonly PermissionRuleTriple[],
    tool: string,
  ): PermissionRuleTriple['setting'] | undefined {
    return rules.findLast(
      (rule) => rule.permission === '*' || rule.permission === tool,
    )?.setting
  }

  /** The agent's rules as a host reads them: the managed list, or its own map as triples. */
  function agentRules(
    plan: AssetPlan,
    name: string,
  ): readonly PermissionRuleTriple[] {
    const { permission, config } = agentNamed(plan, name)
    return permission.kind === 'managed'
      ? permission.rules
      : permissionMapToTriples(config.permission)
  }

  /** Every agent but the orchestrator: what a host would offer the tools to. */
  function scopedOut(plan: AssetPlan): string[] {
    return Object.keys(plan.agents).filter((name) => name !== 'orchestrator')
  }

  test('every emitted agent but the orchestrator denies each of the three tools', () => {
    const plan = planWith({ council_seats: SEATS })
    const names = scopedOut(plan)
    // The fixture bundle's roles, a workflow agent, the golden agents and the seats.
    expect(names).toEqual(
      expect.arrayContaining([
        'explorer',
        'oracle',
        'designer',
        'fixer',
        'councillor',
        'seat-a',
        'seat-b',
        FIXTURE_WORKFLOW_AGENT,
        'adversarial-reviewer',
      ]),
    )
    for (const name of names) {
      const { permission, config } = agentNamed(plan, name)
      const rules =
        permission.kind === 'managed'
          ? permission.rules
          : permissionMapToTriples(config.permission)
      for (const tool of CHILD_CONTROL_TOOL_NAMES) {
        expect(outcome(rules, tool), `${name} ${tool}`).toBe('deny')
      }
    }
  })

  test('a managed list marks its three denies as trailing, and the orchestrator marks none', () => {
    const plan = planWith({
      agents: { explorer: { permission: { read: 'allow' } } },
    })
    for (const name of scopedOut(plan)) {
      const { permission } = agentNamed(plan, name)
      if (permission.kind !== 'managed') continue
      expect(permission.trailingDenies, name).toBe(3)
      expect(
        permission.rules.slice(-3).map((rule) => rule.permission),
        name,
      ).toEqual([...CHILD_CONTROL_TOOL_NAMES])
    }
    const orchestrator = agentNamed(plan, 'orchestrator').permission
    expect(
      orchestrator.kind === 'managed' ? orchestrator.trailingDenies : undefined,
    ).toBeUndefined()
  })

  test('the orchestrator is not denied them, with or without a permission overlay', () => {
    for (const config of [
      undefined,
      { agents: { orchestrator: { permission: { question: 'allow' } } } },
    ]) {
      const planned = agentNamed(planWith(config), 'orchestrator')
      const rules =
        planned.permission.kind === 'managed'
          ? planned.permission.rules
          : permissionMapToTriples(planned.config.permission)
      for (const tool of CHILD_CONTROL_TOOL_NAMES) {
        expect(
          rules.filter((rule) => rule.permission === tool),
          `orchestrator ${tool}`,
        ).toEqual([])
        expect(outcome(rules, tool)).not.toBe('deny')
      }
    }
  })

  test('an agent without a permission overlay stays unmanaged and gains the denies after its own keys', () => {
    const plan = planWith(undefined)
    const denies = CHILD_CONTROL_TOOL_NAMES.map((tool): [string, 'deny'] => [
      tool,
      'deny',
    ])

    // No frontmatter permission: the map is the three denies.
    const bare = agentNamed(plan, 'repo-research-analyst')
    expect(bare.permission).toEqual({ kind: 'unmanaged' })
    expect(Object.entries(bare.config.permission ?? {})).toEqual(denies)

    // A frontmatter permission keeps its keys, in order, ahead of the denies.
    const owned = agentNamed(plan, 'correctness-reviewer')
    expect(owned.permission).toEqual({ kind: 'unmanaged' })
    const entries = Object.entries(owned.config.permission ?? {})
    expect(entries.slice(-3)).toEqual(denies)
    expect(entries.length).toBeGreaterThan(3)
  })

  test('an overlay that allows a tool or * cannot bring the tools back: the denies are the last rules', () => {
    for (const overlay of [
      { systematic_task_status: 'allow', systematic_task_cancel: 'allow' },
      { '*': 'allow' },
    ]) {
      const plan = planWith({
        agents: { explorer: { permission: overlay } },
        categories: { review: { permission: overlay } },
      })
      for (const name of ['explorer', 'oracle']) {
        const rules = rawManagedRules(plan, name)
        expect(rules.slice(-3)).toEqual(
          CHILD_CONTROL_TOOL_NAMES.map((permission) => ({
            permission,
            pattern: '*',
            setting: 'deny',
          })),
        )
        for (const tool of CHILD_CONTROL_TOOL_NAMES) {
          expect(outcome(rules, tool), `${name} ${tool}`).toBe('deny')
        }
        // Through the v1 fold the entries answer the same way.
        const folded = toV1AgentConfig(agentNamed(plan, name))
          .permission as Record<string, Record<string, string>>
        for (const tool of CHILD_CONTROL_TOOL_NAMES) {
          expect(folded[tool]).toEqual({ '*': 'deny' })
        }
        // Written last, after every lowered entry, whatever overlay named them.
        expect(Object.keys(folded).slice(-3)).toEqual([
          ...CHILD_CONTROL_TOOL_NAMES,
        ])
      }
    }
  })

  test('the councillor keeps its read-only denies and gains these after them', () => {
    const plan = planWith({
      agents: { councillor: { permission: { edit: 'allow' } } },
    })
    const rules = rawManagedRules(plan, 'councillor')
    const names = rules.map((rule) => rule.permission)
    expect(names.slice(-6)).toEqual([
      'bash',
      'edit',
      'task',
      ...CHILD_CONTROL_TOOL_NAMES,
    ])
    expect(outcome(rules, 'edit')).toBe('deny')
  })

  test('explorer and oracle are not read-only: an overlay can allow what their files deny, and the child-control denies still come last', () => {
    const plan = planWith({
      agents: {
        explorer: { permission: { task: 'allow' } },
        oracle: { permission: { edit: 'allow', task: 'allow' } },
      },
    })
    for (const name of ['explorer', 'oracle']) {
      const rules = rawManagedRules(plan, name)
      expect(outcome(rules, 'task'), `${name} task`).toBe('allow')
      expect(
        rules.slice(-3).map((rule) => rule.permission),
        name,
      ).toEqual([...CHILD_CONTROL_TOOL_NAMES])
    }
    expect(outcome(rawManagedRules(plan, 'oracle'), 'edit')).toBe('allow')
  })

  test('a seat is denied them like the councillor it copies', () => {
    const plan = planWith({ council_seats: SEATS })
    for (const name of ['seat-a', 'seat-b']) {
      const rules = agentRules(plan, name)
      for (const tool of CHILD_CONTROL_TOOL_NAMES) {
        expect(outcome(rules, tool), `${name} ${tool}`).toBe('deny')
      }
    }
  })

  test('the denies are the same on a plan built for either host', () => {
    const v1 = planWith(undefined)
    const v2 = buildAssetPlan({ ...planInput(), host: 'opencode-v2' })
    for (const name of scopedOut(v1)) {
      // The host API deny is a v2 rule of its own, tested further down.
      const { opencode_api: _v2Only, ...rest } = (agentNamed(v2, name).config
        .permission ?? {}) as Record<string, unknown>
      expect(rest).toEqual({ ...agentNamed(v1, name).config.permission })
    }
  })
})

describe('buildAssetPlan: the composed orchestrator prompt', () => {
  const ON = {}
  const SEATS = {
    'seat-b': { model: 'openai/gpt-6-astra' },
    'seat-a': { model: 'anthropic/claude-opus-5-5' },
  }

  beforeEach(() => {
    writeTree(fixture.bundledRoot, ORCHESTRATION_FIXTURE_FILES)
  })

  function promptOf(
    config: Record<string, unknown>,
    host?: 'opencode-v1' | 'opencode-v2',
  ): string {
    writeSystematicConfig(config)
    const plan = buildAssetPlan({
      ...planInput(),
      ...(host !== undefined && { host }),
    })
    return agentNamed(plan, 'orchestrator').config.prompt ?? ''
  }

  test('starts with the agent file body and ends with the host section', () => {
    const prompt = promptOf(ON, 'opencode-v1')
    expect(prompt.startsWith('FIXTURE-PROMPT-orchestrator')).toBe(true)
    expect(prompt).toContain('## Council roster')
    expect(prompt).toContain('## This host')
    expect(prompt).toContain('systematic_task_cancel')
  })

  test('names the host the plan was built for', () => {
    expect(promptOf(ON, 'opencode-v1')).toContain('`task_id`')
    expect(promptOf(ON, 'opencode-v2')).toContain('`sessionID`')
    expect(promptOf(ON, 'opencode-v2')).not.toContain('`task_id`')
  })

  test('the roster lists the configured seats in sorted order and the bundled councillor with none', () => {
    const withSeats = promptOf({ council_seats: SEATS })
    expect(withSeats.indexOf('`seat-a`')).toBeLessThan(
      withSeats.indexOf('`seat-b`'),
    )
    expect(promptOf(ON)).toContain("`councillor` (runs on the session's model)")
  })

  test('appends the routing file last and only the routing file', () => {
    const file = path.join(fixture.homeDir, 'routing.md')
    fs.writeFileSync(file, 'ROUTE-GUIDANCE-MARKER for fast-generic\n')
    const without = promptOf(ON, 'opencode-v1')
    const withAppend = promptOf(
      { orchestrator_routing_file: file },
      'opencode-v1',
    )
    expect(withAppend.endsWith('ROUTE-GUIDANCE-MARKER for fast-generic')).toBe(
      true,
    )
    expect(withAppend.startsWith(without)).toBe(true)
  })

  test('is built once: a second plan from the same config has the same bytes', () => {
    writeSystematicConfig({ council_seats: SEATS })
    const first = buildAssetPlan(planInput())
    const second = buildAssetPlan(planInput())
    expect(agentNamed(first, 'orchestrator').config.prompt).toBe(
      agentNamed(second, 'orchestrator').config.prompt,
    )
  })

  test('no other agent prompt is touched', () => {
    writeSystematicConfig({ council_seats: SEATS })
    const plan = buildAssetPlan(planInput())
    expect(agentNamed(plan, 'oracle').config.prompt).toBe(
      'FIXTURE-PROMPT-oracle',
    )
    expect(agentNamed(plan, 'seat-a').config.prompt).toBe(
      'FIXTURE-PROMPT-councillor',
    )
  })

  test('with the orchestrator disabled no prompt composition happens', () => {
    writeSystematicConfig({ disabled_agents: ['orchestrator'] })
    const plan = buildAssetPlan(planInput())
    expect(plan.agents).not.toHaveProperty('orchestrator')
    expect(plan).not.toHaveProperty('orchestratorBase')
  })
})

describe('buildAssetPlan: the sketcher agent', () => {
  const SKETCHER_FILE = fs.readFileSync(
    path.resolve(import.meta.dir, '../../agents/workflow/sketcher.md'),
    'utf8',
  )

  beforeEach(() => {
    writeTree(fixture.bundledRoot, {
      ...ORCHESTRATION_FIXTURE_FILES,
      'agents/workflow/sketcher.md': SKETCHER_FILE,
    })
  })

  function sketcherPlan(
    config: Record<string, unknown> | undefined,
    host?: 'opencode-v1' | 'opencode-v2',
  ): AssetPlan {
    if (config !== undefined) writeSystematicConfig(config)
    return buildAssetPlan({
      ...planInput(),
      ...(host !== undefined && { host }),
    })
  }

  const ON = { sketcher: { enabled: true } }

  function prompt(plan: AssetPlan): string {
    const text = agentNamed(plan, 'sketcher').config.prompt
    if (text === undefined) throw new Error('sketcher has no prompt')
    return text
  }

  function occurrences(text: string, part: string): number {
    return text.split(part).length - 1
  }

  describe('emission', () => {
    test('host v2 with the key on plans a primary sketcher with a step limit of 1000', () => {
      const { config } = agentNamed(sketcherPlan(ON, 'opencode-v2'), 'sketcher')
      expect(config.mode).toBe('primary')
      expect(config.steps).toBe(1000)
      expect(config).not.toHaveProperty('model')
      expect(config.temperature).toBeUndefined()
      expect(config.description).toEndWith('(Sketcher - Systematic)')
    })

    describe('a council seat named sketcher', () => {
      const SEAT = { sketcher: { model: 'a/b' } }

      test.each(['opencode-v1', 'opencode-v2'] as const)(
        'with the key off it loads as a seat that keeps the councillor prompt (host %s)',
        (host) => {
          const plan = sketcherPlan({ council_seats: SEAT }, host)
          const { config } = agentNamed(plan, 'sketcher')
          expect(config.model).toBe('a/b')
          expect(config.prompt).not.toContain('sketcher')
        },
      )

      test.each(['opencode-v1', 'opencode-v2'] as const)(
        'with the key off it still fails when the host has its own agent named sketcher (host %s)',
        (host) => {
          writeSystematicConfig({ council_seats: SEAT })
          expect(() =>
            buildAssetPlan({ ...planInput(['sketcher']), host }),
          ).toThrow(/council_seats\."sketcher".*host agent "sketcher"/)
        },
      )

      test('with the key on and host v1 it still loads, because no bundled sketcher is published', () => {
        const plan = sketcherPlan({ council_seats: SEAT, ...ON }, 'opencode-v1')
        expect(agentNamed(plan, 'sketcher').config.model).toBe('a/b')
      })

      test('with the key on and host v2 it fails naming the seat and the bundled agent', () => {
        expect(() =>
          sketcherPlan({ council_seats: SEAT, ...ON }, 'opencode-v2'),
        ).toThrow(/council_seats\."sketcher".*bundled agent "sketcher"/)
      })
    })

    test.each(['opencode-v1', 'opencode-v2'] as const)(
      'the key off plans no sketcher (host %s)',
      (host) => {
        expect(sketcherPlan(undefined, host).agents).not.toHaveProperty(
          'sketcher',
        )
      },
    )

    test('the key explicitly off plans no sketcher', () => {
      const plan = sketcherPlan({ sketcher: { enabled: false } }, 'opencode-v2')
      expect(plan.agents).not.toHaveProperty('sketcher')
    })

    test('the key on with host v1, or no host given, plans no sketcher', () => {
      expect(sketcherPlan(ON, 'opencode-v1').agents).not.toHaveProperty(
        'sketcher',
      )
      expect(sketcherPlan(ON).agents).not.toHaveProperty('sketcher')
    })

    test('the v1 handler never emits sketcher, even with the key on', async () => {
      writeSystematicConfig(ON)
      const config = await runV1Handler()
      expect(config.agent).not.toHaveProperty('sketcher')
      expect(config.agent).toHaveProperty('orchestrator')
    })

    test('disabled_agents and a native agent of the name drop it', () => {
      writeSystematicConfig({ ...ON, disabled_agents: ['sketcher'] })
      expect(
        buildAssetPlan({ ...planInput(), host: 'opencode-v2' }).agents,
      ).not.toHaveProperty('sketcher')

      writeSystematicConfig(ON)
      expect(
        buildAssetPlan({ ...planInput(['sketcher']), host: 'opencode-v2' })
          .agents,
      ).not.toHaveProperty('sketcher')
    })

    test('turning the key on changes nothing about the other agents or the default', () => {
      const off = sketcherPlan(undefined, 'opencode-v2')
      const on = sketcherPlan(ON, 'opencode-v2')
      const { sketcher: _planned, ...others } = on.agents

      expect(others).toEqual(off.agents)
      expect(agentNamed(on, 'orchestrator')).toEqual(
        agentNamed(off, 'orchestrator'),
      )
      expect(on.defaultAgent).toBe('orchestrator')
      expect(on.defaultAgent).toBe(off.defaultAgent)
      expect(on.orchestratorBase).toBe(off.orchestratorBase)
    })

    test('sketcher is never the default, even with the orchestrator disabled', () => {
      const plan = sketcherPlan(
        { ...ON, disabled_agents: ['orchestrator'] },
        'opencode-v2',
      )
      expect(plan.agents).toHaveProperty('sketcher')
      expect(plan.defaultAgent).toBeUndefined()
    })
  })

  describe('overlays', () => {
    test.each(['subagent', 'all'] as const)(
      'an agents.sketcher overlay with mode %s still plans a primary sketcher',
      (mode) => {
        const plan = sketcherPlan(
          { ...ON, agents: { sketcher: { mode } } },
          'opencode-v2',
        )
        expect(agentNamed(plan, 'sketcher').config.mode).toBe('primary')
      },
    )

    test('a categories.workflow overlay with mode subagent still plans a primary sketcher', () => {
      const plan = sketcherPlan(
        { ...ON, categories: { workflow: { mode: 'subagent' } } },
        'opencode-v2',
      )
      expect(agentNamed(plan, 'sketcher').config.mode).toBe('primary')
    })

    test('another workflow agent still takes the category mode', () => {
      const plan = sketcherPlan(
        { ...ON, categories: { workflow: { mode: 'all' } } },
        'opencode-v2',
      )
      expect(agentNamed(plan, 'fixer').config.mode).toBe('all')
      expect(agentNamed(plan, 'sketcher').config.mode).toBe('primary')
    })

    // The loader checks every bundled workflow agent, so each needs a file here.
    const OTHER_WORKFLOW_AGENTS = [
      'bug-reproduction-validator',
      'pr-comment-resolver',
      'spec-flow-analyzer',
      'systematic-implementer',
    ]

    function writeOtherWorkflowAgents(): void {
      writeTree(
        fixture.bundledRoot,
        Object.fromEntries(
          OTHER_WORKFLOW_AGENTS.map((name) => [
            `agents/workflow/${name}.md`,
            `---\nname: ${name}\ndescription: "Fixture ${name}."\nmode: subagent\n---\n\nFIXTURE-${name}\n`,
          ]),
        ),
      )
    }

    test('a workflow-wide model and variant reach other workflow agents but not sketcher', () => {
      const plan = sketcherPlan(
        {
          ...ON,
          categories: { workflow: { model: 'a/c', variant: 'high' } },
        },
        'opencode-v2',
      )
      const { config } = agentNamed(plan, 'sketcher')
      expect(config).not.toHaveProperty('model')
      expect(config).not.toHaveProperty('variant')
      expect(agentNamed(plan, 'fixer').config).toMatchObject({
        model: 'a/c',
        variant: 'high',
      })
    })

    test('a workflow-wide variant with a model on every other workflow agent loads and plans a bare sketcher', () => {
      writeOtherWorkflowAgents()
      const plan = sketcherPlan(
        {
          ...ON,
          categories: { workflow: { variant: 'high' } },
          agents: {
            'bug-reproduction-validator': { model: 'a/a' },
            fixer: { model: 'a/x' },
            orchestrator: { model: 'a/y' },
            'pr-comment-resolver': { model: 'a/b' },
            'spec-flow-analyzer': { model: 'a/c' },
            'systematic-implementer': { model: 'a/d' },
          },
        },
        'opencode-v2',
      )
      const { config } = agentNamed(plan, 'sketcher')
      expect(config).not.toHaveProperty('model')
      expect(config).not.toHaveProperty('variant')
      expect(agentNamed(plan, 'fixer').config).toMatchObject({ model: 'a/x' })
    })

    test('agents.sketcher carries its own model and variant', () => {
      writeOtherWorkflowAgents()
      const plan = sketcherPlan(
        {
          ...ON,
          categories: { workflow: { variant: 'high' } },
          agents: {
            sketcher: { model: 'a/s', variant: 'low' },
            'bug-reproduction-validator': { model: 'a/a' },
            fixer: { model: 'a/x' },
            orchestrator: { model: 'a/y' },
            'pr-comment-resolver': { model: 'a/b' },
            'spec-flow-analyzer': { model: 'a/c' },
            'systematic-implementer': { model: 'a/d' },
          },
        },
        'opencode-v2',
      )
      expect(agentNamed(plan, 'sketcher').config).toMatchObject({
        model: 'a/s',
        variant: 'low',
      })
    })
  })

  describe('permissions', () => {
    test('the planned set is the skill deny and the three child-control denies, and nothing else', () => {
      const planned = agentNamed(sketcherPlan(ON, 'opencode-v2'), 'sketcher')
      expect(planned.permission).toEqual({ kind: 'unmanaged' })
      expect(permissionMapToTriples(planned.config.permission)).toEqual([
        { permission: 'skill', pattern: '*', setting: 'deny' },
        {
          permission: 'systematic_task_message',
          pattern: '*',
          setting: 'deny',
        },
        { permission: 'systematic_task_status', pattern: '*', setting: 'deny' },
        { permission: 'systematic_task_cancel', pattern: '*', setting: 'deny' },
      ])
    })

    test('the child-control denies are the last word under a permission overlay, as for any non-orchestrator agent', () => {
      const plan = sketcherPlan(
        {
          ...ON,
          agents: { sketcher: { permission: { '*': 'allow' } } },
        },
        'opencode-v2',
      )
      const rules = rawManagedRules(plan, 'sketcher')
      expect(rules.slice(-3).map((rule) => rule.permission)).toEqual([
        ...CHILD_CONTROL_TOOL_NAMES,
      ])
      expect(rules.slice(-3).every((rule) => rule.setting === 'deny')).toBe(
        true,
      )
    })
  })

  describe('the composed text', () => {
    test.each([
      ['shell', 'Tool: shell.'],
      ['execute', 'Tool: execute.'],
      ['both', 'Tools: shell and execute.'],
    ] as const)('the %s setting names its tools', (tools, line) => {
      const text = prompt(
        sketcherPlan({ sketcher: { enabled: true, tools } }, 'opencode-v2'),
      )
      expect(text).toContain(line)
      expect(text).not.toContain('{tool_line}')
    })

    test('lists each enabled bundled skill once with its name, description and path', () => {
      const text = prompt(sketcherPlan(ON, 'opencode-v2'))
      const alpha = path.join(
        fixture.bundledRoot,
        'skills/fixture-alpha/SKILL.md',
      )
      expect(
        occurrences(text, `- fixture-alpha: Alpha fixture skill (${alpha})`),
      ).toBe(1)
      expect(occurrences(text, '- fixture-beta: Beta fixture skill (')).toBe(1)
    })

    test('leaves out a disabled skill and a skill that opts out of model invocation', () => {
      const text = prompt(
        sketcherPlan(
          { ...ON, disabled_skills: ['git-worktree'] },
          'opencode-v2',
        ),
      )
      expect(text).not.toContain('git-worktree')
      expect(text).not.toContain('fixture-manual')
      expect(text).toContain('- fixture-alpha:')
      expect(prompt(sketcherPlan(ON, 'opencode-v2'))).toContain(
        '- git-worktree: Synthetic worktree skill (',
      )
    })

    test('leaves out the bootstrap skill', () => {
      const dir = path.join(fixture.bundledRoot, 'skills/using-systematic')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        '---\nname: using-systematic\ndescription: Requires skill tool invocation\n---\n# Body\n',
      )
      const text = prompt(sketcherPlan(ON, 'opencode-v2'))
      expect(text).not.toContain('using-systematic')
      expect(text).not.toContain('skill tool')
      expect(text).toContain('- fixture-alpha:')
    })

    describe('with the real bundled skills', () => {
      const REAL_SKILLS = path.resolve(import.meta.dir, '../../skills')
      const listed = (plan: AssetPlan): string[] =>
        [...prompt(plan).matchAll(/^- (.+?): /gm)].map((m) => m[1] ?? '')

      test('every name in the dispatch set is a bundled skill', () => {
        const bundled = new Set(
          findSkillsInDir(REAL_SKILLS).map((info) => info.name),
        )
        for (const name of SKETCHER_DISPATCH_SKILLS) {
          expect(bundled.has(name)).toBe(true)
        }
      })

      test('the list leaves out the skills that need subagents and keeps the ones a shell can follow', () => {
        writeSystematicConfig(ON)
        const plan = buildAssetPlan({
          ...planInput(),
          host: 'opencode-v2',
          bundledSkillsDir: REAL_SKILLS,
        })
        const names = listed(plan)
        for (const name of SKETCHER_DISPATCH_SKILLS) {
          expect(names).not.toContain(name)
        }
        expect(names).toContain('test-driven-development')
        expect(names).toContain('git-commit')
        expect(names).toContain('ce:work')
      })

      test('a user skill of an omitted name is left out too', () => {
        const dir = path.join(fixture.homeDir, '.opencode/skills/ce-plan')
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'SKILL.md'),
          '---\nname: ce:plan\ndescription: My own plan skill\n---\n# Body\n',
        )
        writeSystematicConfig(ON)
        const plan = buildAssetPlan({
          ...planInput(),
          host: 'opencode-v2',
          bundledSkillsDir: REAL_SKILLS,
        })
        expect(listed(plan)).not.toContain('ce:plan')
        expect(prompt(plan)).not.toContain('My own plan skill')
      })
    })

    test('with project_skills off, a user skill and a project skill of one name list the user entry and nothing from the project one', () => {
      const write = (root: string, description: string): string => {
        const dir = path.join(root, '.claude/skills/shared-name')
        fs.mkdirSync(dir, { recursive: true })
        const file = path.join(dir, 'SKILL.md')
        fs.writeFileSync(
          file,
          `---\nname: shared-name\ndescription: ${description}\n---\n# Body\n`,
        )
        return file
      }
      const userFile = write(fixture.homeDir, 'User version')
      const projectFile = write(fixture.project, 'Project version')

      const off = prompt(sketcherPlan(ON, 'opencode-v2'))
      expect(off).toContain(`- shared-name: User version (${userFile})`)
      expect(off).not.toContain('Project version')
      expect(off).not.toContain(projectFile)

      const on = prompt(
        sketcherPlan(
          { sketcher: { enabled: true, project_skills: true } },
          'opencode-v2',
        ),
      )
      expect(on).toContain(`- shared-name: Project version (${projectFile})`)
      expect(on).not.toContain('User version')
    })

    test('with project_skills off a project skill is absent and a bundled skill is present', () => {
      const text = prompt(sketcherPlan(ON, 'opencode-v2'))
      expect(text).not.toContain('fixture-discovered')
      expect(text).not.toContain('Discovered fixture skill')
      expect(text).not.toContain(fixture.project)
      expect(text).toContain('- fixture-alpha:')
    })

    function writeSkillFile(root: string, name: string, content?: string) {
      const dir = path.join(root, name)
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, 'SKILL.md')
      fs.writeFileSync(
        file,
        content ??
          `---\nname: ${path.basename(dir)}\ndescription: Fixture ${name}\n---\n# Body\n`,
      )
      return file
    }

    const SKILL_PATH =
      /SKILL\.md$|[\\/]\.(?:claude|agents)[\\/]skills$|[\\/]\.opencode[\\/]skills?$/

    /** Builds the plan and returns the sketcher prompt with every skill path read or probed under `within`. */
    function planTouching(input: AssetPlanInput, within: string) {
      const touched: string[] = []
      const isTouched = (file: unknown): boolean =>
        typeof file === 'string' &&
        file.startsWith(`${within}${path.sep}`) &&
        SKILL_PATH.test(file)
      const read = fs.readFileSync.bind(fs)
      const exists = fs.existsSync.bind(fs)
      const readSpy = spyOn(fs, 'readFileSync').mockImplementation(((
        ...args: Parameters<typeof fs.readFileSync>
      ) => {
        if (isTouched(args[0])) touched.push(String(args[0]))
        return read(...args)
      }) as typeof fs.readFileSync)
      const existsSpy = spyOn(fs, 'existsSync').mockImplementation(((
        file: fs.PathLike,
      ) => {
        if (isTouched(file)) touched.push(String(file))
        return exists(file)
      }) as typeof fs.existsSync)
      try {
        return { text: prompt(buildAssetPlan(input)), touched }
      } finally {
        readSpy.mockRestore()
        existsSpy.mockRestore()
      }
    }

    test('with project_skills off no project skill file is listed or read, valid or not', () => {
      const projectFiles = [
        writeSkillFile(
          path.join(fixture.project, '.claude/skills'),
          'broken-claude',
          '---\nname: [unclosed\n---\n',
        ),
        writeSkillFile(
          path.join(fixture.project, '.agents/skills'),
          'broken-agents',
          '---\nname: [unclosed\n---\n',
        ),
        writeSkillFile(
          path.join(fixture.project, '.opencode/skills'),
          'project-opencode-skill',
        ),
      ]
      // Command discovery is a separate pass that reads project skills; only the list is under test.
      writeSystematicConfig({ ...ON, skills_as_commands: false })
      const { text, touched } = planTouching(
        { ...planInput(), host: 'opencode-v2' as const },
        fixture.project,
      )
      expect(touched).toEqual([])
      expect(text).toContain('- fixture-alpha:')
      for (const file of projectFiles) expect(text).not.toContain(file)
      expect(text).not.toContain('project-opencode-skill')
    })

    test('with project_skills off the user .opencode and OPENCODE_CONFIG_DIR skills are still listed', () => {
      const home = writeSkillFile(
        path.join(fixture.homeDir, '.opencode/skills'),
        'home-opencode-skill',
      )
      const custom = writeSkillFile(
        path.join(fixture.customDir, 'skills'),
        'custom-dir-skill',
      )
      const text = prompt(sketcherPlan(ON, 'opencode-v2'))
      expect(text).toContain(
        `- home-opencode-skill: Fixture home-opencode-skill (${home})`,
      )
      expect(text).toContain(
        `- custom-dir-skill: Fixture custom-dir-skill (${custom})`,
      )
    })

    describe('a checkout under OPENCODE_CONFIG_DIR', () => {
      function nestedCheckout() {
        const repo = path.join(fixture.customDir, 'nested-repo')
        const own = writeSkillFile(
          path.join(fixture.customDir, 'skills'),
          'config-dir-skill',
        )
        const nested = writeSkillFile(
          path.join(repo, '.opencode/skills'),
          'nested-repo-skill',
        )
        return { repo, own, nested }
      }

      test('with project_skills off its own .opencode skills are neither listed nor read, and the config directory skills are listed', () => {
        const { repo, own, nested } = nestedCheckout()
        writeSystematicConfig({ ...ON, skills_as_commands: false })
        const { text, touched } = planTouching(
          { ...planInput(), directory: repo, host: 'opencode-v2' },
          repo,
        )
        expect(touched).toEqual([])
        expect(text).not.toContain('nested-repo-skill')
        expect(text).not.toContain(nested)
        expect(text).toContain(
          `- config-dir-skill: Fixture config-dir-skill (${own})`,
        )
      })

      test('with project_skills on its skill is listed', () => {
        const { repo, nested } = nestedCheckout()
        writeSystematicConfig({
          sketcher: { enabled: true, project_skills: true },
          skills_as_commands: false,
        })
        const text = prompt(
          buildAssetPlan({
            ...planInput(),
            directory: repo,
            host: 'opencode-v2',
          }),
        )
        expect(text).toContain(
          `- nested-repo-skill: Fixture nested-repo-skill (${nested})`,
        )
      })
    })

    test('a plan built for the home directory lists its .claude skills with project_skills off', () => {
      const file = writeSkillFile(
        path.join(fixture.homeDir, '.claude/skills'),
        'home-claude-skill',
      )
      writeSystematicConfig(ON)
      const plan = buildAssetPlan({
        ...planInput(),
        directory: fixture.homeDir,
        host: 'opencode-v2',
      })
      expect(prompt(plan)).toContain(
        `- home-claude-skill: Fixture home-claude-skill (${file})`,
      )
    })

    test('a skill named using-systematic is left out whatever its source', () => {
      writeSkillFile(
        path.join(fixture.homeDir, '.claude/skills'),
        'using-systematic',
      )
      writeSkillFile(
        path.join(fixture.project, '.claude/skills'),
        'using-systematic',
      )
      for (const config of [
        ON,
        { sketcher: { enabled: true, project_skills: true } },
      ]) {
        const text = prompt(sketcherPlan(config, 'opencode-v2'))
        expect(text).not.toContain('using-systematic')
        expect(text).toContain('- fixture-alpha:')
      }
    })

    test('with project_skills on the project skill is listed with its path', () => {
      const text = prompt(
        sketcherPlan(
          { sketcher: { enabled: true, project_skills: true } },
          'opencode-v2',
        ),
      )
      expect(text).toContain(
        `- fixture-discovered: Discovered fixture skill (${path.join(
          fixture.project,
          '.claude/skills/fixture-discovered/SKILL.md',
        )})`,
      )
    })

    test('a user skill from the home directory is listed whatever project_skills says', () => {
      const dir = path.join(fixture.homeDir, '.claude/skills/my-own')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        '---\nname: my-own\ndescription: Mine\n---\n# Mine\n',
      )
      const text = prompt(sketcherPlan(ON, 'opencode-v2'))
      expect(text).toContain(`- my-own: Mine (${path.join(dir, 'SKILL.md')})`)
    })

    test('with project_skills on, a project skill the user’s rules deny is absent and a bundled skill is present', () => {
      const text = prompt(
        sketcherPlan(
          {
            sketcher: { enabled: true, project_skills: true },
            agents: {
              sketcher: {
                permission: { skill: { 'fixture-discovered': 'deny' } },
              },
            },
          },
          'opencode-v2',
        ),
      )
      expect(text).not.toContain('fixture-discovered')
      expect(text).toContain('- fixture-alpha:')
    })

    test('the plugin’s own skill deny does not empty the list', () => {
      const text = prompt(
        sketcherPlan(
          {
            ...ON,
            agents: { sketcher: { permission: { edit: 'deny' } } },
          },
          'opencode-v2',
        ),
      )
      expect(text).toContain('- fixture-alpha:')
    })

    test('a skills list on the overlay narrows the list to those skills', () => {
      const text = prompt(
        sketcherPlan(
          { ...ON, agents: { sketcher: { skills: ['fixture-alpha'] } } },
          'opencode-v2',
        ),
      )
      expect(text).toContain('- fixture-alpha:')
      expect(text).not.toContain('- fixture-beta:')
    })

    test('with no skills at all the text has no skills block', () => {
      fs.rmSync(path.join(fixture.bundledRoot, 'skills'), { recursive: true })
      fs.rmSync(path.join(fixture.project, '.claude'), { recursive: true })
      const text = prompt(
        sketcherPlan(
          { sketcher: { enabled: true, project_skills: true } },
          'opencode-v2',
        ),
      )
      expect(text).not.toContain('<skills>')
    })

    test('carries none of the bootstrap text and no mention of systematic_skill', () => {
      const text = prompt(sketcherPlan(ON, 'opencode-v2'))
      expect(text).not.toContain('Synthetic bootstrap body')
      expect(text).not.toContain('SYSTEMATIC')
      expect(text).not.toContain('systematic_skill')
    })

    test('is built once: a second plan from the same config has the same bytes', () => {
      const first = prompt(sketcherPlan(ON, 'opencode-v2'))
      const second = prompt(sketcherPlan(undefined, 'opencode-v2'))
      expect(second).toBe(first)
    })
  })
})

describe('buildAssetPlan: the host API deny for agents barred from dispatch', () => {
  const SHIPPED_AGENTS = path.resolve(import.meta.dir, '../../agents')
  const DENY: PermissionRuleTriple = {
    permission: 'opencode_api',
    pattern: '*',
    setting: 'deny',
  }

  /** A plan over the shipped agents for `host`. */
  function shippedPlan(
    config: Record<string, unknown> = {},
    host: AssetPlanInput['host'] = 'opencode-v2',
  ): AssetPlan {
    writeSystematicConfig(config)
    return buildAssetPlan({
      ...planInput(),
      bundledAgentsDir: SHIPPED_AGENTS,
      host,
    })
  }

  /** The agent's rules as a host reads them: the managed list, or its own map. */
  function rulesOf(
    plan: AssetPlan,
    name: string,
  ): readonly PermissionRuleTriple[] {
    const { permission, config } = agentNamed(plan, name)
    return permission.kind === 'managed'
      ? permission.rules
      : permissionMapToTriples(config.permission)
  }

  function withApiRule(plan: AssetPlan): string[] {
    return Object.keys(plan.agents)
      .filter((name) =>
        rulesOf(plan, name).some((rule) => rule.permission === 'opencode_api'),
      )
      .sort()
  }

  /** The shipped agents whose own frontmatter denies dispatch. */
  function deniedByFrontmatter(): string[] {
    return findAgentsInDir(SHIPPED_AGENTS)
      .filter((info) => {
        const { permission } = extractAgentFrontmatter(
          fs.readFileSync(info.file, 'utf8'),
        )
        return isRecord(permission) && permission.task === 'deny'
      })
      .map((info) => info.name)
      .sort()
  }

  test('every shipped agent that denies dispatch, and no other, is denied opencode_api', () => {
    const plan = shippedPlan()
    const expected = deniedByFrontmatter()
    expect(expected).toEqual(
      expect.arrayContaining([
        'connections-researcher',
        'correctness-reviewer',
        'councillor',
        'designer',
        'explorer',
        'fixer',
        'oracle',
      ]),
    )
    expect(expected).not.toContain('orchestrator')

    expect(withApiRule(plan)).toEqual(expected)
    for (const name of Object.keys(plan.agents)) {
      expect(agentNamed(plan, name).deniesDispatch === true).toBe(
        expected.includes(name),
      )
    }
    for (const name of expected) {
      expect(rulesOf(plan, name)).toContainEqual(DENY)
    }
  })

  test('council seats are denied it too', () => {
    const plan = shippedPlan({
      council_seats: { 'seat-probe': { model: 'openai/gpt-6-astra' } },
    })
    expect(rulesOf(plan, 'seat-probe')).toContainEqual(DENY)
    expect(agentNamed(plan, 'seat-probe').deniesDispatch).toBe(true)
  })

  test('the deny is written before every overlay, so an overlay can lift it', () => {
    const plan = shippedPlan({
      categories: {
        review: { permission: { opencode_api: { 'GET *': 'allow' } } },
      },
      agents: {
        oracle: {
          permission: { opencode_api: { 'GET /api/info': 'deny' } },
        },
      },
    })
    expect(
      rulesOf(plan, 'oracle').filter(
        (rule) => rule.permission === 'opencode_api',
      ),
    ).toEqual([
      DENY,
      { permission: 'opencode_api', pattern: 'GET *', setting: 'allow' },
      { permission: 'opencode_api', pattern: 'GET /api/info', setting: 'deny' },
    ])
  })

  test('an overlay that re-allows dispatch keeps the agent barred', () => {
    const plan = shippedPlan({
      agents: { oracle: { permission: { task: 'allow' } } },
    })
    expect(agentNamed(plan, 'oracle').deniesDispatch).toBe(true)
    expect(rulesOf(plan, 'oracle')).toContainEqual(DENY)
  })

  test('the OpenCode v1 plan carries no opencode_api rule', () => {
    const plan = shippedPlan({}, 'opencode-v1')
    expect(withApiRule(plan)).toEqual([])
    for (const planned of Object.values(plan.agents)) {
      expect(planned.deniesDispatch).toBeUndefined()
    }
  })
})
