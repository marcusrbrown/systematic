import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { Plugin } from '@opencode/plugin'

import type { PermissionRuleTriple } from '../../src/lib/asset-plan.js'
import { setupOpenCodeV2 } from '../../src/lib/opencode-v2.js'
import {
  dropRepeatedRules,
  permissionMapToTriples,
  translatePermissionRules,
  type V2PermissionRule,
} from '../../src/lib/opencode-v2-permissions.js'
import { CHILD_CONTROL_TOOL_NAMES } from '../../src/lib/orchestrator.js'
import { isRecord } from '../../src/lib/validation.js'
import { GOLDEN_ASSET_FILES } from '../fixtures/opencode-v1-goldens/assets.js'
import { ORCHESTRATION_FIXTURE_FILES } from '../helpers/orchestration-fixture.js'
import { createTempDirTracker } from '../helpers/temp-dirs.js'

type Effect = 'allow' | 'ask' | 'deny'

const triple = (
  permission: string,
  pattern: string,
  setting: Effect,
): PermissionRuleTriple => ({ permission, pattern, setting })

/** Whole-value wildcard match: `*` is any run, `?` is one character. */
function wildcardMatches(pattern: string, value: string): boolean {
  const escaped = pattern.replaceAll(/[.+^${}()|[\]\\]/g, '\\$&')
  const source = escaped.replaceAll('*', '.*').replaceAll('?', '.')
  return new RegExp(`^${source}$`, 's').test(value)
}

/** The v2 rule: last matching rule wins; nothing matching asks. */
function evaluateV2(
  rules: readonly V2PermissionRule[],
  action: string,
  resource: string,
): Effect {
  let outcome: Effect = 'ask'
  for (const rule of rules) {
    if (
      wildcardMatches(rule.action, action) &&
      wildcardMatches(rule.resource, resource)
    ) {
      outcome = rule.effect
    }
  }
  return outcome
}

describe('translatePermissionRules', () => {
  test('keeps the list order and renames bash to shell and task to subagent', () => {
    const rules = translatePermissionRules([
      triple('bash', '*', 'ask'),
      triple('bash', 'git status *', 'allow'),
      triple('task', 'reviewer', 'deny'),
      triple('edit', 'src/**', 'allow'),
    ])

    expect(rules).toEqual([
      { action: 'shell', resource: '*', effect: 'ask' },
      { action: 'shell', resource: 'git status *', effect: 'allow' },
      { action: 'subagent', resource: 'reviewer', effect: 'deny' },
      { action: 'edit', resource: 'src/**', effect: 'allow' },
    ])
  })

  test('drops doom_loop and lsp without error', () => {
    const rules = translatePermissionRules([
      triple('doom_loop', '*', 'deny'),
      triple('lsp', '*', 'allow'),
      triple('webfetch', '*', 'deny'),
    ])

    expect(rules).toEqual([
      { action: 'webfetch', resource: '*', effect: 'deny' },
    ])
  })

  test('an empty list yields no rules', () => {
    expect(translatePermissionRules([])).toEqual([])
  })

  test('a managed skills list is deny * then one allow per skill, with the skill id as the resource', () => {
    const rules = translatePermissionRules([
      triple('skill', '*', 'deny'),
      triple('skill', 'alpha', 'allow'),
      triple('skill', 'beta', 'allow'),
    ])

    expect(rules).toEqual([
      { action: 'skill', resource: '*', effect: 'deny' },
      { action: 'skill', resource: 'alpha', effect: 'allow' },
      { action: 'skill', resource: 'beta', effect: 'allow' },
    ])
    expect(evaluateV2(rules, 'skill', 'alpha')).toBe('allow')
    expect(evaluateV2(rules, 'skill', 'gamma')).toBe('deny')
  })

  test('integer-like skill ids keep list order, so a later allow beats the earlier deny', () => {
    const rules = translatePermissionRules([
      triple('skill', '*', 'deny'),
      triple('skill', '10', 'allow'),
      triple('skill', 'alpha', 'allow'),
      triple('skill', '2', 'allow'),
    ])

    expect(rules.map((rule) => rule.resource)).toEqual([
      '*',
      '10',
      'alpha',
      '2',
    ])
    for (const id of ['10', 'alpha', '2']) {
      expect(evaluateV2(rules, 'skill', id)).toBe('allow')
    }
    expect(evaluateV2(rules, 'skill', '1')).toBe('deny')
  })

  test('allow then deny * denies, because the last match wins', () => {
    const rules = translatePermissionRules([
      triple('skill', 'alpha', 'allow'),
      triple('skill', '*', 'deny'),
    ])

    expect(evaluateV2(rules, 'skill', 'alpha')).toBe('deny')
  })

  test('a skill rule keyed with the systematic: prefix becomes a bare-id rule, in the same place', () => {
    const rules = translatePermissionRules([
      triple('skill', '*', 'allow'),
      triple('skill', 'systematic:alpha', 'deny'),
      triple('skill', 'beta', 'deny'),
    ])

    expect(rules).toEqual([
      { action: 'skill', resource: '*', effect: 'allow' },
      { action: 'skill', resource: 'alpha', effect: 'deny' },
      { action: 'skill', resource: 'beta', effect: 'deny' },
    ])
    // The tool asserts the bare id, so both key forms refuse it.
    expect(evaluateV2(rules, 'skill', 'alpha')).toBe('deny')
    expect(evaluateV2(rules, 'skill', 'beta')).toBe('deny')
    expect(evaluateV2(rules, 'skill', 'gamma')).toBe('allow')
  })

  test('a managed list that mixes prefixed and bare allows allows each skill and denies the rest', () => {
    const rules = translatePermissionRules([
      triple('skill', '*', 'deny'),
      triple('skill', 'systematic:alpha', 'allow'),
      triple('skill', 'beta', 'allow'),
      triple('skill', 'systematic:ce:review', 'allow'),
    ])

    expect(rules.map((rule) => rule.resource)).toEqual([
      '*',
      'alpha',
      'beta',
      'ce:review',
    ])
    for (const id of ['alpha', 'beta', 'ce:review']) {
      expect(evaluateV2(rules, 'skill', id)).toBe('allow')
    }
    expect(evaluateV2(rules, 'skill', 'gamma')).toBe('deny')
  })

  test('only a skill rule loses the prefix, and only a leading one', () => {
    const rules = translatePermissionRules([
      triple('edit', 'systematic:notes.md', 'deny'),
      triple('skill', 'alpha-systematic:beta', 'deny'),
    ])

    expect(rules.map((rule) => rule.resource)).toEqual([
      'systematic:notes.md',
      'alpha-systematic:beta',
    ])
  })

  test('translating does not mutate the input list', () => {
    const input = [triple('bash', '*', 'deny')]
    const snapshot = structuredClone(input)

    translatePermissionRules(input)

    expect(input).toEqual(snapshot)
  })
})

describe('permissionMapToTriples', () => {
  test('a scalar setting becomes a * rule and a pattern map keeps its key order', () => {
    expect(
      permissionMapToTriples({
        webfetch: 'deny',
        bash: { '*': 'ask', 'git *': 'allow' },
      }),
    ).toEqual([
      triple('webfetch', '*', 'deny'),
      triple('bash', '*', 'ask'),
      triple('bash', 'git *', 'allow'),
    ])
  })

  test('ignores values that are not permission settings', () => {
    expect(
      permissionMapToTriples({
        edit: 'maybe',
        bash: { '*': 'ask', x: 3 },
        task: null,
      }),
    ).toEqual([triple('bash', '*', 'ask')])
  })

  test('returns nothing for a non-object', () => {
    expect(permissionMapToTriples(undefined)).toEqual([])
    expect(permissionMapToTriples('allow')).toEqual([])
    expect(permissionMapToTriples(['allow'])).toEqual([])
  })
})

// --- Corpus: the v1 goldens' permission outcomes, replayed through v2 ----------

const tempDirs = createTempDirTracker()
const GOLDEN_CONFIG_DIR = path.resolve(
  import.meta.dirname,
  '../fixtures/opencode-v1-goldens/expected/config-hook',
)

interface GoldenAgent {
  permission?: Record<string, unknown>
}

interface GoldenScenario {
  scenario: string
  systematicConfig: unknown
  outcome: string
  config: { agent: Record<string, GoldenAgent> }
}

function readGolden(name: string): GoldenScenario {
  return JSON.parse(
    fs.readFileSync(path.join(GOLDEN_CONFIG_DIR, `${name}.json`), 'utf8'),
  ) as GoldenScenario
}

/**
 * v1 evaluation of an emitted permission map, in the map's own key order:
 * the last matching pattern wins. Nothing matching leaves the host default,
 * which allows.
 */
function evaluateV1(
  permission: Record<string, unknown> | undefined,
  tool: string,
  resource: string,
): Effect {
  const rules = permission?.[tool]
  if (rules === 'allow' || rules === 'ask' || rules === 'deny') return rules
  if (!isRecord(rules)) return 'allow'
  let outcome: Effect = 'allow'
  for (const [pattern, setting] of Object.entries(rules)) {
    if (
      wildcardMatches(pattern, resource) &&
      (setting === 'allow' || setting === 'ask' || setting === 'deny')
    ) {
      outcome = setting
    }
  }
  return outcome
}

/**
 * The resources to compare. v1 emits a `systematic:<id>` entry next to each
 * managed skill allow, for the `systematic_skill` tool that asks under that
 * name. v2 asks with the bare id and strips the prefix from rules, so a prefixed
 * resource is never a v2 query; the bare id is already probed.
 */
function probeResources(permission: Record<string, unknown>): string[] {
  const resources = new Set<string>(['unmatched-resource'])
  for (const rules of Object.values(permission)) {
    if (!isRecord(rules)) continue
    for (const pattern of Object.keys(rules)) {
      if (pattern.startsWith('systematic:')) continue
      resources.add(pattern)
      resources.add(pattern.replaceAll('*', 'x').replaceAll('?', 'y'))
    }
  }
  return [...resources]
}

function writeTree(root: string, files: Readonly<Record<string, string>>) {
  for (const [relative, content] of Object.entries(files)) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, content)
  }
}

interface FakeAgent {
  permissions: V2PermissionRule[]
  request: { settings: object; headers: object; body: object }
}

/** The agents `setup` registers, keyed by id, over a skeleton like the host's default. */
async function registeredAgents(
  systematicConfig: unknown,
  extraFiles: Readonly<Record<string, string>> = {},
): Promise<Record<string, FakeAgent>> {
  const root = tempDirs.track(
    fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'oc-v2-corpus-')),
  )
  const packageRoot = path.join(root, 'pkg')
  const homeDir = path.join(root, 'home')
  const projectDir = path.join(root, 'project')
  writeTree(packageRoot, { ...GOLDEN_ASSET_FILES, ...extraFiles })
  fs.mkdirSync(path.join(homeDir, '.config/opencode'), { recursive: true })
  fs.mkdirSync(projectDir, { recursive: true })
  // Overlay fields that grant or restrict tools are user-level only.
  fs.writeFileSync(
    path.join(homeDir, '.config/opencode/systematic.json'),
    JSON.stringify(systematicConfig ?? {}),
  )

  const transforms: ((editor: unknown) => void)[] = []
  const ctx = {
    location: { directory: projectDir },
    session: { async hook() {} },
    skill: { async transform() {} },
    command: {
      async list() {
        return { data: [] }
      },
      async transform() {},
    },
    tool: { async transform() {}, async hook() {} },
    permission: { async hook() {} },
    agent: {
      async transform(callback: (editor: unknown) => void) {
        transforms.push(callback)
      },
    },
  } as unknown as Plugin.Context
  await setupOpenCodeV2(ctx, { packageRoot, homeDir })

  const agents: Record<string, FakeAgent> = {}
  const editor = {
    get: () => undefined,
    update(id: string, update: (agent: FakeAgent) => void) {
      const agent: FakeAgent = {
        permissions: [],
        request: { settings: {}, headers: {}, body: {} },
      }
      update(agent)
      agents[id] = agent
    },
  }
  for (const transform of transforms) transform(editor)
  return agents
}

/** Every action the v1 agent has rules for gets the same outcome on every probed resource. */
function expectSameOutcomes(
  agentName: string,
  v1Agent: GoldenAgent,
  v2Agent: FakeAgent | undefined,
): number {
  const permission = v1Agent.permission
  if (v2Agent === undefined || permission === undefined) return 0
  let compared = 0
  // The host's own default is allow, which the appended rules refine.
  const rules: V2PermissionRule[] = [
    { action: '*', resource: '*', effect: 'allow' },
    ...v2Agent.permissions,
  ]
  for (const tool of Object.keys(permission)) {
    const action = translatePermissionRules([triple(tool, '*', 'ask')])[0]
      ?.action
    if (action === undefined) continue
    for (const resource of probeResources(permission)) {
      compared += 1
      expect({
        agent: agentName,
        action,
        resource,
        effect: evaluateV2(rules, action, resource),
      }).toEqual({
        agent: agentName,
        action,
        resource,
        effect: evaluateV1(permission, tool, resource),
      })
    }
  }
  return compared
}

const savedConfigDir = process.env.OPENCODE_CONFIG_DIR

beforeEach(() => {
  delete process.env.OPENCODE_CONFIG_DIR
})

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = savedConfigDir
  tempDirs.cleanup()
})

describe('v1 golden corpus replayed on v2', () => {
  const SCENARIOS = [
    'none',
    'category-permission',
    'exact-skills',
    'disabled',
    'skills-as-commands-off',
  ] as const

  for (const name of SCENARIOS) {
    test(`${name}: every agent gets the same allow, ask and deny outcome as v1`, async () => {
      const golden = readGolden(name)
      expect(golden.outcome).toBe('ok')
      const agents = await registeredAgents(golden.systematicConfig)

      // v1 emits these agents; the user's native `security-reviewer` replaces
      // the bundled one there, so v1 and v2 differ on that name only.
      const v1Agents = Object.entries(golden.config.agent).filter(
        ([agentName]) => agentName !== 'security-reviewer',
      )
      for (const [agentName] of v1Agents) {
        expect(Object.keys(agents)).toContain(agentName)
      }
      let compared = 0
      for (const [agentName, v1Agent] of v1Agents) {
        compared += expectSameOutcomes(agentName, v1Agent, agents[agentName])
      }
      // Scenarios that carry permission rules must actually compare something.
      if (name === 'category-permission' || name === 'exact-skills') {
        expect(compared).toBeGreaterThan(5)
      }
    })
  }

  test('integer-skills: v2 keeps list order, so the integer-like ids stay allowed where v1 hoists them behind deny *', async () => {
    const golden = readGolden('integer-skills')
    const v1Permission = golden.config.agent['correctness-reviewer']?.permission
    const agents = await registeredAgents(golden.systematicConfig)
    const rules = agents['correctness-reviewer']?.permissions ?? []

    // v1 folds the list into an object, which hoists '2' and '10' ahead of '*',
    // so `deny *` then wins over them. The pinned v1 output shows it.
    expect(evaluateV1(v1Permission, 'skill', '2')).toBe('deny')
    expect(evaluateV1(v1Permission, 'skill', '10')).toBe('deny')
    expect(evaluateV1(v1Permission, 'skill', 'fixture-alpha')).toBe('allow')

    // v2 translates the list directly, in its true order.
    expect(evaluateV2(rules, 'skill', '10')).toBe('allow')
    expect(evaluateV2(rules, 'skill', 'fixture-alpha')).toBe('allow')
    expect(evaluateV2(rules, 'skill', '2')).toBe('allow')
    expect(evaluateV2(rules, 'skill', 'fixture-beta')).toBe('deny')
    // The edit overlay still denies.
    expect(evaluateV2(rules, 'edit', 'anything')).toBe('deny')
  })
})

// --- Written order: a later layer wins ----------------------------------------

/**
 * Every agent but the orchestrator ends its rules on a deny for each
 * child-control tool. The tests of rule order read the rules without them; the
 * describe on the denies reads them whole.
 */
function withoutChildControl(
  rules: readonly V2PermissionRule[],
): V2PermissionRule[] {
  const names: readonly string[] = CHILD_CONTROL_TOOL_NAMES
  return rules.filter((rule) => !names.includes(rule.action))
}

/** The v2 rules `setup` registers for `correctness-reviewer`, whose frontmatter denies `edit`. */
async function reviewerRules(
  systematicConfig: unknown,
): Promise<V2PermissionRule[]> {
  const agents = await registeredAgents(systematicConfig)
  return withoutChildControl(agents['correctness-reviewer']?.permissions ?? [])
}

describe('v2 child-control denies', () => {
  const DENIES: V2PermissionRule[] = CHILD_CONTROL_TOOL_NAMES.map((action) => ({
    action,
    resource: '*',
    effect: 'deny',
  }))

  test('a role, a seat and a workflow agent end their rules on a deny for each tool; the orchestrator has none', async () => {
    const agents = await registeredAgents(
      {
        council_seats: { 'seat-a': { model: 'openai/gpt-6-astra' } },
        agents: { explorer: { permission: { '*': 'allow' } } },
      },
      ORCHESTRATION_FIXTURE_FILES,
    )

    for (const name of [
      'explorer',
      'oracle',
      'seat-a',
      'correctness-reviewer',
    ]) {
      const rules = agents[name]?.permissions ?? []
      expect(rules.slice(-3), name).toEqual(DENIES)
      for (const tool of CHILD_CONTROL_TOOL_NAMES) {
        expect(evaluateV2(rules, tool, '*'), `${name} ${tool}`).toBe('deny')
      }
    }
    const orchestrator = agents.orchestrator?.permissions ?? []
    expect(orchestrator.map((rule) => rule.action)).not.toContain(
      CHILD_CONTROL_TOOL_NAMES[0],
    )
    for (const tool of CHILD_CONTROL_TOOL_NAMES) {
      expect(evaluateV2(orchestrator, tool, '*')).not.toBe('deny')
    }
  })
})

describe('v2 emits the written list, so a later layer wins', () => {
  test('category * allow then agent edit deny: edit is denied', async () => {
    const rules = await reviewerRules({
      categories: { review: { permission: { '*': 'allow' } } },
      agents: { 'correctness-reviewer': { permission: { edit: 'deny' } } },
    })

    expect(evaluateV2(rules, 'edit', 'src/a.ts')).toBe('deny')
    expect(evaluateV2(rules, 'webfetch', 'https://example.com')).toBe('allow')
  })

  test('category * deny then agent edit allow: edit is allowed', async () => {
    const rules = await reviewerRules({
      categories: { review: { permission: { '*': 'deny' } } },
      agents: { 'correctness-reviewer': { permission: { edit: 'allow' } } },
    })

    expect(evaluateV2(rules, 'edit', 'src/a.ts')).toBe('allow')
    expect(evaluateV2(rules, 'webfetch', 'https://example.com')).toBe('deny')
  })

  test('a scoped allow, a star deny, then another scoped allow: each scope keeps its answer', async () => {
    const rules = await reviewerRules({
      categories: {
        review: {
          permission: { read: { 'docs/**': 'allow' }, '*': 'deny' },
        },
      },
      agents: {
        'correctness-reviewer': { permission: { read: { 'src/**': 'allow' } } },
      },
    })

    expect(evaluateV2(rules, 'read', 'src/a.ts')).toBe('allow')
    expect(evaluateV2(rules, 'read', 'docs/a.md')).toBe('deny')
    expect(evaluateV2(rules, 'read', 'other.txt')).toBe('deny')
  })

  test('category bash deny, shell allow, then agent bash {pwd: deny}: pwd is denied and other commands are allowed', async () => {
    const rules = await reviewerRules({
      categories: {
        review: { permission: { bash: 'deny', shell: 'allow' } },
      },
      agents: {
        'correctness-reviewer': { permission: { bash: { pwd: 'deny' } } },
      },
    })

    expect(evaluateV2(rules, 'shell', 'pwd')).toBe('deny')
    expect(evaluateV2(rules, 'shell', 'ls')).toBe('allow')
  })

  test('category bash deny then agent bash allow: one shell rule remains, the allow', async () => {
    const rules = await reviewerRules({
      categories: { review: { permission: { bash: 'deny' } } },
      agents: { 'correctness-reviewer': { permission: { bash: 'allow' } } },
    })

    expect(rules.filter((rule) => rule.action === 'shell')).toEqual([
      { action: 'shell', resource: '*', effect: 'allow' },
    ])
  })

  test('one layer with bash deny and shell allow emits both shell rules, deny then allow', async () => {
    const rules = await reviewerRules({
      agents: {
        'correctness-reviewer': {
          permission: { bash: 'deny', shell: 'allow' },
        },
      },
    })

    expect(rules.filter((rule) => rule.action === 'shell')).toEqual([
      { action: 'shell', resource: '*', effect: 'deny' },
      { action: 'shell', resource: '*', effect: 'allow' },
    ])
  })

  test('category bash deny, shell allow, then agent bash deny: shell is denied', async () => {
    const rules = await reviewerRules({
      categories: {
        review: { permission: { bash: 'deny', shell: 'allow' } },
      },
      agents: { 'correctness-reviewer': { permission: { bash: 'deny' } } },
    })

    expect(evaluateV2(rules, 'shell', 'ls')).toBe('deny')
  })

  test('a category skill ask for the prefixed id, then an agent skills list: the skill is allowed, as on v1', async () => {
    const rules = await reviewerRules({
      categories: {
        review: {
          permission: { skill: { 'systematic:git-worktree': 'ask' } },
        },
      },
      agents: { 'correctness-reviewer': { skills: ['git-worktree'] } },
    })

    expect(evaluateV2(rules, 'skill', 'git-worktree')).toBe('allow')
    expect(evaluateV2(rules, 'skill', 'fixture-alpha')).toBe('deny')
  })

  test('an agent skill ask or deny written after the list wins over it', async () => {
    for (const effect of ['ask', 'deny'] as const) {
      const rules = await reviewerRules({
        categories: { review: { skills: ['git-worktree'] } },
        agents: {
          'correctness-reviewer': {
            permission: { skill: { 'systematic:git-worktree': effect } },
          },
        },
      })

      expect(evaluateV2(rules, 'skill', 'git-worktree')).toBe(effect)
    }
  })

  test('an agent with a frontmatter block and no overlay keeps its own rules', async () => {
    const rules = await reviewerRules({})

    expect(rules).toEqual([{ action: 'edit', resource: '*', effect: 'deny' }])
  })
})

describe('dropRepeatedRules', () => {
  test('drops an earlier rule that a later one repeats by written name and pattern', () => {
    expect(
      dropRepeatedRules([
        triple('bash', '*', 'deny'),
        triple('shell', '*', 'allow'),
        triple('bash', '*', 'deny'),
        triple('bash', 'pwd', 'deny'),
      ]),
    ).toEqual([
      triple('shell', '*', 'allow'),
      triple('bash', '*', 'deny'),
      triple('bash', 'pwd', 'deny'),
    ])
  })

  test('keeps rules whose name or pattern differs, and does not mutate its input', () => {
    const input = [
      triple('bash', '*', 'deny'),
      triple('bash', 'pwd', 'deny'),
      triple('edit', '*', 'deny'),
    ]
    const snapshot = structuredClone(input)

    expect(dropRepeatedRules(input)).toEqual(snapshot)
    expect(input).toEqual(snapshot)
  })
})

describe('an ordered allow list in frontmatter, through setup', () => {
  const LISTED_TOOLS = [
    'read',
    'grep',
    'glob',
    'bash',
    'webfetch',
    'systematic_search',
    'execute',
  ]
  const AGENT_FILES = {
    'agents/review/correctness-reviewer.md': `---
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
`,
  }

  /** v2 names for the block, in order: bash is renamed to shell. */
  const BLOCK_RULES: V2PermissionRule[] = [
    { action: '*', resource: '*', effect: 'deny' },
    ...LISTED_TOOLS.map(
      (tool): V2PermissionRule => ({
        action: tool === 'bash' ? 'shell' : tool,
        resource: '*',
        effect: 'allow',
      }),
    ),
    { action: 'external_directory', resource: '*', effect: 'allow' },
  ]

  async function reviewerRules(
    systematicConfig: unknown,
  ): Promise<V2PermissionRule[] | undefined> {
    const agents = await registeredAgents(systematicConfig, AGENT_FILES)
    const rules = agents['correctness-reviewer']?.permissions
    return rules === undefined ? undefined : withoutChildControl(rules)
  }

  test("no overlay: the agent gets the '*' deny first, then each allow in order, with bash as shell", async () => {
    expect(await reviewerRules({})).toEqual(BLOCK_RULES)
  })

  test('an overlay bash: deny replaces the block allow and comes last, so shell is denied and the other allows hold', async () => {
    const rules = await reviewerRules({
      agents: { 'correctness-reviewer': { permission: { bash: 'deny' } } },
    })

    expect(rules).toEqual([
      ...BLOCK_RULES.filter((rule) => rule.action !== 'shell'),
      { action: 'shell', resource: '*', effect: 'deny' },
    ])
    expect(evaluateV2(rules ?? [], 'shell', 'ls')).toBe('deny')
    expect(evaluateV2(rules ?? [], 'read', 'a.ts')).toBe('allow')
  })

  test('an overlay systematic_skill: allow is last, so the tool is allowed and write stays denied', async () => {
    const rules = await reviewerRules({
      agents: {
        'correctness-reviewer': { permission: { systematic_skill: 'allow' } },
      },
    })

    expect(rules).toEqual([
      ...BLOCK_RULES,
      { action: 'systematic_skill', resource: '*', effect: 'allow' },
    ])
    expect(evaluateV2(rules ?? [], 'systematic_skill', '*')).toBe('allow')
    expect(evaluateV2(rules ?? [], 'write', 'a.ts')).toBe('deny')
  })

  test("an overlay '*': deny comes after the listed allows and turns them off", async () => {
    const rules = await reviewerRules({
      agents: { 'correctness-reviewer': { permission: { '*': 'deny' } } },
    })

    expect(rules).toEqual([
      ...BLOCK_RULES.slice(1),
      { action: '*', resource: '*', effect: 'deny' },
    ])
    for (const tool of [
      'read',
      'grep',
      'glob',
      'shell',
      'external_directory',
    ]) {
      expect(evaluateV2(rules ?? [], tool, 'x')).toBe('deny')
    }
    expect(evaluateV2(rules ?? [], 'write', 'x')).toBe('deny')
  })

  test("an overlay '*': ask comes after the listed allows and overrides them", async () => {
    const rules = await reviewerRules({
      agents: { 'correctness-reviewer': { permission: { '*': 'ask' } } },
    })

    expect(evaluateV2(rules ?? [], 'read', 'a.ts')).toBe('ask')
    expect(evaluateV2(rules ?? [], 'shell', 'ls')).toBe('ask')
  })
})

describe('an overlay rule for a tool the shipped reviewer block names, through setup', () => {
  const SHIPPED_FILES = {
    'agents/review/correctness-reviewer.md': fs.readFileSync(
      path.join(import.meta.dir, '../../agents/review/correctness-reviewer.md'),
      'utf8',
    ),
  }

  async function shippedReviewerRules(
    systematicConfig: unknown,
  ): Promise<V2PermissionRule[]> {
    const agents = await registeredAgents(systematicConfig, SHIPPED_FILES)
    return agents['correctness-reviewer']?.permissions ?? []
  }

  test("under a category '*': deny, an agent allow for a tool the block names is allowed", async () => {
    const rules = await shippedReviewerRules({
      categories: { review: { permission: { '*': 'deny' } } },
      agents: {
        'correctness-reviewer': { permission: { systematic_skill: 'allow' } },
      },
    })

    expect(evaluateV2(rules, 'systematic_skill', '*')).toBe('allow')
    expect(evaluateV2(rules, 'edit', 'src/a.ts')).toBe('deny')
    expect(evaluateV2(rules, 'task', '*')).toBe('deny')
  })

  test("under a category '*': allow, an agent deny for a tool the block names stays denied", async () => {
    const rules = await shippedReviewerRules({
      categories: { review: { permission: { '*': 'allow' } } },
      agents: { 'correctness-reviewer': { permission: { edit: 'deny' } } },
    })

    expect(evaluateV2(rules, 'edit', 'src/a.ts')).toBe('deny')
    expect(evaluateV2(rules, 'webfetch', 'https://example.com')).toBe('allow')
  })
})
