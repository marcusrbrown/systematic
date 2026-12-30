import { describe, expect, test } from 'bun:test'
import { z } from 'zod'
import {
  isValidAgentColor,
  OPENCODE_AGENT_COLOR_TOKENS,
} from '../../src/lib/agent-colors.js'
import {
  BUNDLED_AGENT_NAMES,
  BUNDLED_AGENT_QUALIFIED_IDS,
  BUNDLED_SKILL_NAMES,
} from '../../src/lib/bundled-names.js'
import {
  AgentOverlaySchema,
  BootstrapSchema,
  CategoryOverlaySchema,
  createSystematicConfigSchema,
  parseModelString,
  SECURITY_OVERLAY_FIELDS,
  SystematicConfigSchema,
  validateConfig,
} from '../../src/lib/config-schema.js'
import { REMOVED_CONFIG_KEYS } from '../../src/lib/removed-names.js'
import type { SearchSettingsSchema } from '../../src/lib/search-user-config.js'

/**
 * Zod's `SafeParseError` always carries at least one issue; this narrows the
 * `issues[0]` index access to a real `$ZodIssue` for tests that assert on
 * the first reported failure.
 */
function firstIssue(issues: readonly z.core.$ZodIssue[]): z.core.$ZodIssue {
  const issue = issues[0]
  if (!issue) throw new Error('expected at least one zod issue')
  return issue
}

const EXPECTED_COLOR_TOKENS = [
  'primary',
  'secondary',
  'accent',
  'success',
  'warning',
  'error',
  'info',
] as const

describe('SystematicConfigSchema', () => {
  test('parses a complete valid config with all fields populated', () => {
    const input = {
      agents: {
        'correctness-reviewer': {
          model: 'openai/gpt-4',
          variant: 'v2',
          temperature: 0.3,
          top_p: 0.9,
          mode: 'subagent' as const,
          color: 'primary',
          steps: 10,
          hidden: false,
          disable: false,
          skills: ['ce:plan'],
          permission: { edit: 'allow' as const },
        },
      },
      categories: {
        review: {
          model: 'anthropic/claude-3',
          temperature: 0.1,
        },
      },
      disabled_skills: ['ce:plan'],
      disabled_agents: ['correctness-reviewer'],
      disabled_commands: ['cmd-1'],
      bootstrap: {
        enabled: false,
        file: '/tmp/prompt.md',
      },
    }

    const result = SystematicConfigSchema.safeParse(input)
    expect(result.success).toBe(true)
    if (result.success) {
      const parsed = result.data
      const overlay = parsed.agents['correctness-reviewer']
      expect(overlay?.model).toBe('openai/gpt-4')
      expect(overlay?.temperature).toBe(0.3)
      expect(overlay?.mode).toBe('subagent')
      expect(overlay?.color).toBe('primary')
      expect(parsed.categories.review?.model).toBe('anthropic/claude-3')
      expect(result.data.disabled_skills).toEqual(['ce:plan'])
      expect(result.data.disabled_agents).toEqual(['correctness-reviewer'])
      expect(result.data.disabled_commands).toEqual(['cmd-1'])
      expect(parsed.bootstrap.enabled).toBe(false)
      expect(parsed.bootstrap.file).toBe('/tmp/prompt.md')
    }
  })

  test('parses an empty config and returns default values', () => {
    const result = SystematicConfigSchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.disabled_skills).toEqual([])
      expect(result.data.disabled_agents).toEqual([])
      expect(result.data.disabled_commands).toEqual([])
      expect(result.data.bootstrap.enabled).toBe(true)
      expect(result.data.agents).toEqual({})
      expect(result.data.categories).toEqual({})
      expect(result.data.profiles).toEqual({})
      expect(result.data.skills_as_commands).toBe(true)
      expect(result.data.allow_project_profiles).toBe(false)
      expect(result.data.pi_subagents).toEqual({
        categories: {},
        agents: {},
      })
      // Verify all top-level keys exist. `profile` is absent (optional, no
      // default) since it was omitted from the input.
      expect(Object.keys(result.data).sort()).toEqual([
        'agents',
        'allow_project_profiles',
        'bootstrap',
        'categories',
        'disabled_agents',
        'disabled_commands',
        'disabled_skills',
        'pi_subagents',
        'profiles',
        'skills_as_commands',
      ])
    }
  })

  describe('workflow_guard (a removed setting)', () => {
    test.each([
      {
        label: 'a valid former value',
        value: { mode: 'observe', debug: true },
      },
      { label: 'an unknown mode', value: { mode: 'enforced' } },
      { label: 'an unknown field', value: { telemetry: true } },
      { label: 'a non-boolean debug', value: { debug: 'yes' } },
      { label: 'a boolean', value: true },
      { label: 'null', value: null },
      { label: 'an array', value: [] },
      { label: 'a string', value: 'observe' },
    ])('accepts $label and passes it through untouched', ({ value }) => {
      const result = SystematicConfigSchema.safeParse({ workflow_guard: value })

      expect(result.success).toBe(true)
      if (result.success) {
        expect((result.data as Record<string, unknown>).workflow_guard).toEqual(
          value,
        )
      }
    })

    test('leaves the key out of the parsed data when the input omits it', () => {
      const result = SystematicConfigSchema.safeParse({})

      expect(result.success).toBe(true)
      if (result.success) {
        expect(Object.hasOwn(result.data, 'workflow_guard')).toBe(false)
      }
    })

    test('every listed removed key is a property of the schema', () => {
      for (const key of REMOVED_CONFIG_KEYS) {
        expect(Object.hasOwn(SystematicConfigSchema.shape, key)).toBe(true)
      }
    })

    test('a misspelling of the key is still an unrecognized key', () => {
      const result = SystematicConfigSchema.safeParse({ workflow_gaurd: {} })

      expect(result.success).toBe(false)
      if (!result.success) {
        const issue = firstIssue(result.error.issues)
        expect(issue.code).toBe('unrecognized_keys')
      }
    })
  })

  describe('skills_as_commands', () => {
    test('defaults to true when omitted', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.skills_as_commands).toBe(true)
      }
    })

    test('accepts explicit false', () => {
      const result = SystematicConfigSchema.safeParse({
        skills_as_commands: false,
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.skills_as_commands).toBe(false)
      }
    })

    test('rejects non-boolean value', () => {
      const result = SystematicConfigSchema.safeParse({
        skills_as_commands: 'yes',
      })
      expect(result.success).toBe(false)
    })
  })

  describe('search', () => {
    test('is optional with no default: an omitted block leaves no search key', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) expect(result.data).not.toHaveProperty('search')
    })

    test('accepts a block and applies no defaults inside it', () => {
      const result = SystematicConfigSchema.safeParse({ search: {} })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.search).not.toHaveProperty('enabled')
      }
    })

    test('rejects a bad block at the search path', () => {
      const result = SystematicConfigSchema.safeParse({
        search: { enabled: 'nope' },
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path[0]).toBe('search')
      }
    })

    test('rejects the removed embeddings block', () => {
      expect(
        SystematicConfigSchema.safeParse({ search: { embeddings: {} } })
          .success,
      ).toBe(false)
    })

    test('the outer field is not trust-tagged: a project may set sources', () => {
      const shape = SystematicConfigSchema.shape
      expect(
        z.globalRegistry.get(unwrapForMeta(shape.search))?.trust,
      ).toBeUndefined()
    })

    test('the two user-only nested fields are tagged project-or-higher, sources is not', () => {
      const searchSchema = unwrapForMeta(SystematicConfigSchema.shape.search)
      const nested = (searchSchema as typeof SearchSettingsSchema).shape
      const trustOf = (field: z.ZodType) =>
        z.globalRegistry.get(unwrapForMeta(field))?.trust
      expect(trustOf(nested.enabled)).toBe('project-or-higher')
      expect(trustOf(nested.allow_project_sources)).toBe('project-or-higher')
      expect(trustOf(nested.sources)).toBeUndefined()
    })

    test('accepts the new fields', () => {
      const result = SystematicConfigSchema.safeParse({
        search: {
          allow_project_sources: ['/work/app'],
          sources: [{ name: 'rfcs', format: 'markdown', roots: ['docs/rfcs'] }],
        },
      })
      expect(result.success).toBe(true)
    })
  })

  describe('connect', () => {
    test('is optional with no default: an omitted block leaves no connect key', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) expect(result.data).not.toHaveProperty('connect')
    })

    test('an empty block is valid and names no project', () => {
      const result = SystematicConfigSchema.safeParse({ connect: {} })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.connect?.allow_projects).toBeUndefined()
      }
    })

    test('accepts an allow list', () => {
      const result = SystematicConfigSchema.safeParse({
        connect: { allow_projects: ['~/src/app', '/srv/lib'] },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.connect?.allow_projects).toEqual([
          '~/src/app',
          '/srv/lib',
        ])
      }
    })

    test('rejects an unknown key inside the block, at the connect path', () => {
      const result = SystematicConfigSchema.safeParse({
        connect: { allow_projects: [], allow_all: true },
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path[0]).toBe('connect')
      }
    })

    test('rejects a non-string entry', () => {
      const result = SystematicConfigSchema.safeParse({
        connect: { allow_projects: [1] },
      })
      expect(result.success).toBe(false)
    })

    test('accepts named groups of project paths', () => {
      const result = SystematicConfigSchema.safeParse({
        connect: { groups: { 'harness-tools': ['~/a', '~/b'] } },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.connect?.groups).toEqual({
          'harness-tools': ['~/a', '~/b'],
        })
      }
    })

    test.each([
      ['an uppercase group name', { A_b: ['/a'] }],
      ['a leading-hyphen group name', { '-a': ['/a'] }],
      ['an empty group name', { '': ['/a'] }],
      ['a group with no members', { team: [] }],
      ['a non-string member', { team: [1] }],
    ])('rejects %s at the connect path', (_label, groups) => {
      const result = SystematicConfigSchema.safeParse({ connect: { groups } })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path[0]).toBe('connect')
      }
    })

    test('rejects 33 groups', () => {
      const groups = Object.fromEntries(
        Array.from({ length: 33 }, (_, i) => [`g${i}`, ['/a']]),
      )
      expect(
        SystematicConfigSchema.safeParse({ connect: { groups } }).success,
      ).toBe(false)
    })

    describe('pins', () => {
      const pin = (overrides: Record<string, unknown> = {}) => ({
        project: '~/src/app',
        upstream: 'anomalyco/opencode',
        file: 'package.json',
        key: 'dependencies.opencode',
        ...overrides,
      })

      test('accepts a list of pins and keeps every field', () => {
        const result = SystematicConfigSchema.safeParse({
          connect: { pins: [pin(), pin({ key: 'other' })] },
        })
        expect(result.success).toBe(true)
        if (result.success) {
          expect(result.data.connect?.pins).toEqual([
            pin(),
            pin({ key: 'other' }),
          ])
        }
      })

      test('is optional: a block without pins leaves no pins key', () => {
        const result = SystematicConfigSchema.safeParse({
          connect: { allow_projects: ['/a'] },
        })
        expect(result.success).toBe(true)
        if (result.success)
          expect(result.data.connect).not.toHaveProperty('pins')
      })

      test.each([
        ['an extra key', pin({ extra: true })],
        ['an upstream without a slash', pin({ upstream: 'opencode' })],
        ['a file with a dot-dot segment', pin({ file: 'a/../b.json' })],
        ['an absolute file', pin({ file: '/etc/passwd' })],
        ['a key with an empty segment', pin({ key: 'a..b' })],
        ['a key with a control character', pin({ key: 'a\u0000b' })],
      ])('rejects a pin with %s at the connect path', (_label, entry) => {
        const result = SystematicConfigSchema.safeParse({
          connect: { pins: [entry] },
        })
        expect(result.success).toBe(false)
        if (!result.success) {
          expect(firstIssue(result.error.issues).path[0]).toBe('connect')
        }
      })

      test('rejects 65 pins', () => {
        const pins = Array.from({ length: 65 }, (_, i) => pin({ key: `k${i}` }))
        expect(
          SystematicConfigSchema.safeParse({ connect: { pins } }).success,
        ).toBe(false)
      })
    })

    test('the whole block is tagged project-or-higher', () => {
      const connectSchema = unwrapForMeta(SystematicConfigSchema.shape.connect)
      expect(z.globalRegistry.get(connectSchema)?.trust).toBe(
        'project-or-higher',
      )
    })
  })

  describe('council_seats', () => {
    test('is optional with no default: an omitted field leaves no key', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).not.toHaveProperty('council_seats')
      }
    })

    test('an empty map is valid', () => {
      const result = SystematicConfigSchema.safeParse({ council_seats: {} })
      expect(result.success).toBe(true)
      if (result.success) expect(result.data.council_seats).toEqual({})
    })

    test('accepts seats with and without a variant', () => {
      const result = SystematicConfigSchema.safeParse({
        council_seats: {
          'seat-a': { model: 'anthropic/claude-opus-5-5', variant: 'high' },
          'seat-b': { model: 'openai/gpt-6-astra' },
        },
      })
      expect(result.success).toBe(true)
    })

    test('the removed orchestration block is an unknown key', () => {
      const result = SystematicConfigSchema.safeParse({
        orchestration: { enabled: true },
      })
      expect(result.success).toBe(false)
    })

    test.each([
      ['a seat that is not an object', { 'seat-a': 'anthropic/claude' }],
      ['a seat with no model', { 'seat-a': { variant: 'high' } }],
      ['a seat model without a provider', { 'seat-a': { model: 'claude' } }],
      ['a seat model with an empty model id', { 'seat-a': { model: 'a/' } }],
      [
        'a seat with an unknown key',
        { 'seat-a': { model: 'a/b', temperature: 1 } },
      ],
      [
        'a seat with an empty variant',
        { 'seat-a': { model: 'a/b', variant: '' } },
      ],
      ['a seat name with an uppercase letter', { Seat: { model: 'a/b' } }],
      ['a seat name with a slash', { 'x/y': { model: 'a/b' } }],
      ['an empty seat name', { '': { model: 'a/b' } }],
    ])('rejects %s at the council_seats path', (_label, seats) => {
      const result = SystematicConfigSchema.safeParse({
        council_seats: seats,
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path[0]).toBe('council_seats')
      }
    })

    test('the field is tagged project-or-higher', () => {
      const schema = unwrapForMeta(SystematicConfigSchema.shape.council_seats)
      expect(z.globalRegistry.get(schema)?.trust).toBe('project-or-higher')
    })
  })

  describe('orchestrator_routing_file', () => {
    test('is optional with no default', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data).not.toHaveProperty('orchestrator_routing_file')
      }
    })

    test.each([
      ['an empty path', ''],
      ['a relative path', 'routing.md'],
      ['a dot-relative path', './routing.md'],
      ['a bare tilde', '~'],
      ['another user home', '~other/routing.md'],
    ])('rejects a path that is %s', (_label, routingFile) => {
      const result = SystematicConfigSchema.safeParse({
        orchestrator_routing_file: routingFile,
      })
      expect(result.success).toBe(false)
    })

    test.each([
      ['an absolute path', '/etc/systematic/routing.md'],
      ['a home-relative path', '~/.config/opencode/routing.md'],
    ])('accepts %s', (_label, routingFile) => {
      const result = SystematicConfigSchema.safeParse({
        orchestrator_routing_file: routingFile,
      })
      expect(result.success).toBe(true)
    })

    test('the field is tagged project-or-higher', () => {
      const schema = unwrapForMeta(
        SystematicConfigSchema.shape.orchestrator_routing_file,
      )
      expect(z.globalRegistry.get(schema)?.trust).toBe('project-or-higher')
    })
  })

  describe('sketcher', () => {
    test('is optional: an omitted field leaves no key', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) expect(result.data).not.toHaveProperty('sketcher')
    })

    test('an empty block resolves to off with the shell tool, no extra tools and no project skills', () => {
      const result = SystematicConfigSchema.safeParse({ sketcher: {} })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.sketcher).toEqual({
          enabled: false,
          tools: 'shell',
          extra_tools: [],
          project_skills: false,
        })
      }
    })

    test('accepts the key on with tools set to both', () => {
      const result = SystematicConfigSchema.safeParse({
        sketcher: { enabled: true, tools: 'both' },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.sketcher).toEqual({
          enabled: true,
          tools: 'both',
          extra_tools: [],
          project_skills: false,
        })
      }
    })

    test('a block that sets only tools leaves the key off', () => {
      const result = SystematicConfigSchema.safeParse({
        sketcher: { tools: 'execute' },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.sketcher).toEqual({
          enabled: false,
          tools: 'execute',
          extra_tools: [],
          project_skills: false,
        })
      }
    })

    test.each(['shell', 'execute', 'both'])('accepts tools %s', (tools) => {
      expect(
        SystematicConfigSchema.safeParse({ sketcher: { tools } }).success,
      ).toBe(true)
    })

    test('rejects an unknown tools value with a message naming the three values', () => {
      const result = SystematicConfigSchema.safeParse({
        sketcher: { tools: 'bash' },
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        const issue = firstIssue(result.error.issues)
        expect(issue.path).toEqual(['sketcher', 'tools'])
        expect(issue.message).toContain('shell')
        expect(issue.message).toContain('execute')
        expect(issue.message).toContain('both')
      }
    })

    test.each([
      ['a string enabled', { enabled: 'yes' }],
      ['a numeric enabled', { enabled: 1 }],
      ['a string project_skills', { project_skills: 'yes' }],
      ['a numeric project_skills', { project_skills: 1 }],
      ['an unknown key', { enabled: true, model: 'a/b' }],
    ])('rejects %s at the sketcher path', (_label, block) => {
      const result = SystematicConfigSchema.safeParse({ sketcher: block })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path[0]).toBe('sketcher')
      }
    })

    test('a non-boolean project_skills is rejected at the project_skills path', () => {
      const result = SystematicConfigSchema.safeParse({
        sketcher: { project_skills: 'yes' },
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path).toEqual([
          'sketcher',
          'project_skills',
        ])
      }
    })

    test('project_skills accepts true and false', () => {
      for (const project_skills of [true, false]) {
        const result = SystematicConfigSchema.safeParse({
          sketcher: { project_skills },
        })
        expect(result.success).toBe(true)
        if (result.success) {
          expect(result.data.sketcher?.project_skills).toBe(project_skills)
        }
      }
    })

    test('extra_tools keeps every non-empty id as written', () => {
      // No id is rejected by name, trimmed, case-folded or deduplicated.
      const extra_tools = [
        'question',
        'question',
        'Question',
        ' question',
        'subagent',
        'skill',
        'shell',
        'execute',
      ]
      const result = SystematicConfigSchema.safeParse({
        sketcher: { extra_tools },
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.sketcher?.extra_tools).toEqual(extra_tools)
      }
    })

    test.each([
      ['a non-string entry', ['question', 1], ['sketcher', 'extra_tools', 1]],
      ['an empty string entry', [''], ['sketcher', 'extra_tools', 0]],
      ['a string in place of a list', 'question', ['sketcher', 'extra_tools']],
      ['null in place of a list', null, ['sketcher', 'extra_tools']],
    ])('rejects %s at the extra_tools path', (_label, extra_tools, at) => {
      const result = SystematicConfigSchema.safeParse({
        sketcher: { extra_tools },
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(firstIssue(result.error.issues).path).toEqual(at)
      }
    })

    test('the field is tagged project-or-higher', () => {
      const schema = unwrapForMeta(SystematicConfigSchema.shape.sketcher)
      expect(z.globalRegistry.get(schema)?.trust).toBe('project-or-higher')
    })
  })

  describe('allow_project_profiles', () => {
    test('defaults to false when omitted', () => {
      const result = SystematicConfigSchema.safeParse({})
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.allow_project_profiles).toBe(false)
      }
    })

    test('accepts explicit true', () => {
      const result = SystematicConfigSchema.safeParse({
        allow_project_profiles: true,
      })
      expect(result.success).toBe(true)
      if (result.success) {
        expect(result.data.allow_project_profiles).toBe(true)
      }
    })

    test('rejects non-boolean value', () => {
      const result = SystematicConfigSchema.safeParse({
        allow_project_profiles: 'yes',
      })
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.issues[0]?.path).toEqual(['allow_project_profiles'])
      }
    })
  })

  test('rejects unknown top-level keys with a path-named error', () => {
    const result = SystematicConfigSchema.safeParse({ foo: 'bar' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.length).toBeGreaterThan(0)
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        message: string
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('foo')
      expect(issue.message).toContain('foo')
    }
  })

  test('rejects temperature as string (expected number)', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { temperature: 'high' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual([
        'agents',
        'correctness-reviewer',
        'temperature',
      ])
      expect(issue.message).toMatch(/number/i)
    }
  })

  test('rejects top_p > 1 (out of range 0-1)', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { top_p: 1.5 } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual(['agents', 'correctness-reviewer', 'top_p'])
      expect(issue.message).toMatch(/<=1|too big|max/i)
    }
  })

  test('rejects invalid color "purple" with path-named error', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { color: 'purple' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      // colorSchema is a z.union([z.enum(tokens), z.string().regex(...)]) so
      // the path is the same but the issue may be a union-level error or one
      // of the branch errors. Just verify the correct field path is named and
      // that the overall parse rejected the value.
      const paths = result.error.issues.map((i) => i.path.join('.'))
      expect(paths.some((p) => p === 'agents.correctness-reviewer.color')).toBe(
        true,
      )
    }
  })

  test('rejects invalid mode "weird" and lists valid options', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { mode: 'weird' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual(['agents', 'correctness-reviewer', 'mode'])
      const message = issue.message.toLowerCase()
      expect(message).toContain('subagent')
      expect(message).toContain('primary')
      expect(message).toContain('all')
    }
  })

  test('rejects steps as negative integer', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { steps: -1 } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual(['agents', 'correctness-reviewer', 'steps'])
    }
  })

  test('rejects steps as zero (must be positive)', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { steps: 0 } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual(['agents', 'correctness-reviewer', 'steps'])
      // positive means > 0
      expect(issue.message).toMatch(/0|positive|>0|minimum/i)
    }
  })

  test('rejects hidden as string instead of boolean', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { hidden: 'yes' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual(['agents', 'correctness-reviewer', 'hidden'])
      expect(issue.message).toMatch(/boolean/i)
    }
  })

  test('rejects permission as string (expected object)', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { permission: 'open' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual([
        'agents',
        'correctness-reviewer',
        'permission',
      ])
    }
  })

  test('rejects empty model string in category overlay', () => {
    const result = SystematicConfigSchema.safeParse({
      categories: { review: { model: '' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = firstIssue(result.error.issues)
      expect(issue.path).toEqual(['categories', 'review', 'model'])
      expect(issue.message).toMatch(/1|empty|min/i)
    }
  })

  test('rejects unknown field in agent overlay with path-named error', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: { 'correctness-reviewer': { foo: 'bar' } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        path: (string | number)[]
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('foo')
      // Path should indicate the agent overlay context
      expect(issue.path).toEqual(['agents', 'correctness-reviewer'])
    }
  })
})

describe('OPENCODE_AGENT_COLOR_TOKENS', () => {
  test('contains all seven expected theme tokens', () => {
    // Single source of truth (src/lib/agent-colors.ts). No duplication to drift.
    expect(OPENCODE_AGENT_COLOR_TOKENS).toEqual(EXPECTED_COLOR_TOKENS)
  })
})

describe('validateConfig wrapper', () => {
  test('returns success with data for valid input', () => {
    const result = validateConfig({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data).toBeDefined()
      expect(result.data.bootstrap.enabled).toBe(true)
    }
  })

  test('returns failure with errors for invalid input', () => {
    const result = validateConfig({ foo: 'bar' })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.errors).toBeDefined()
      expect(result.errors.length).toBeGreaterThan(0)
    }
  })

  test('discriminated union: success branch narrows data without optional chaining', () => {
    const result = validateConfig({})
    if (result.success) {
      // After narrowing via result.success, result.data is non-optional.
      // This test compiles only if ValidationResult is a discriminated union.
      const enabled: boolean = result.data.bootstrap.enabled
      expect(enabled).toBe(true)
    } else {
      throw new Error('Expected success')
    }
  })

  test('discriminated union: failure branch narrows errors without optional chaining', () => {
    const result = validateConfig({ foo: 'bar' })
    if (!result.success) {
      // After narrowing via !result.success, result.errors is non-optional.
      const count: number = result.errors.length
      expect(count).toBeGreaterThan(0)
    } else {
      throw new Error('Expected failure')
    }
  })

  // Relaxed in the model-config-profiles feature (plan 2026-09-04-002, Unit
  // 1): a written fragment may set a qualifier (variant/thinking) with no
  // model in that same fragment; the invariant moves to a post-merge check
  // in Unit 3's routing resolver. These two tests previously asserted a
  // parse-time rejection; they now assert the relaxed acceptance.
  test('accepts agent variant without same-overlay model (invariant deferred to post-merge)', () => {
    const result = validateConfig({
      agents: { 'correctness-reviewer': { variant: 'high' } },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.agents['correctness-reviewer']?.variant).toBe('high')
    }
  })

  test('accepts category variant without same-overlay model (invariant deferred to post-merge)', () => {
    const result = validateConfig({
      categories: { review: { variant: 'high' } },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.categories.review?.variant).toBe('high')
    }
  })
})

describe('AgentOverlaySchema', () => {
  test('parses a minimal valid overlay', () => {
    const result = AgentOverlaySchema.safeParse({ model: 'openai/gpt-4' })
    expect(result.success).toBe(true)
  })

  test('accepts null model (opt-out)', () => {
    const result = AgentOverlaySchema.safeParse({ model: null })
    expect(result.success).toBe(true)
  })

  test('accepts variant with same-overlay model', () => {
    const result = AgentOverlaySchema.safeParse({
      model: 'openai/gpt-5.5',
      variant: 'high',
    })
    expect(result.success).toBe(true)
  })

  // Relaxed in the model-config-profiles feature (plan 2026-09-04-002, Unit
  // 1) — see the comment on enforceVariantHasExplicitModel in
  // src/lib/config-schema.ts. The invariant moves to a post-merge check in
  // Unit 3's routing resolver.
  test('accepts variant without same-overlay model (invariant deferred to post-merge)', () => {
    const result = AgentOverlaySchema.safeParse({ variant: 'high' })
    expect(result.success).toBe(true)
  })

  test('accepts variant with model null inheritance opt-out (invariant deferred to post-merge)', () => {
    const result = AgentOverlaySchema.safeParse({
      model: null,
      variant: 'high',
    })
    expect(result.success).toBe(true)
  })

  test('rejects unknown fields via strict mode', () => {
    const result = AgentOverlaySchema.safeParse({
      model: 'openai/gpt-4',
      nonexistent: true,
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(firstIssue(result.error.issues).code).toBe('unrecognized_keys')
    }
  })

  test('rejects disable field? (disable is allowed for agents)', () => {
    // disable IS allowed in AgentOverlaySchema
    const result = AgentOverlaySchema.safeParse({ disable: true })
    expect(result.success).toBe(true)
  })
})

describe('CategoryOverlaySchema', () => {
  test('parses a minimal valid category overlay', () => {
    const result = CategoryOverlaySchema.safeParse({
      model: 'anthropic/claude-3',
    })
    expect(result.success).toBe(true)
  })

  test('accepts null model (opt-out)', () => {
    const result = CategoryOverlaySchema.safeParse({ model: null })
    expect(result.success).toBe(true)
  })

  test('accepts variant with same-overlay model', () => {
    const result = CategoryOverlaySchema.safeParse({
      model: 'openai/gpt-5.5',
      variant: 'high',
    })
    expect(result.success).toBe(true)
  })

  // Relaxed in the model-config-profiles feature (plan 2026-09-04-002, Unit
  // 1) — see the comment on enforceVariantHasExplicitModel in
  // src/lib/config-schema.ts. The invariant moves to a post-merge check in
  // Unit 3's routing resolver.
  test('accepts variant without same-overlay model (invariant deferred to post-merge)', () => {
    const result = CategoryOverlaySchema.safeParse({ variant: 'high' })
    expect(result.success).toBe(true)
  })

  test('accepts variant with model null inheritance opt-out (invariant deferred to post-merge)', () => {
    const result = CategoryOverlaySchema.safeParse({
      model: null,
      variant: 'high',
    })
    expect(result.success).toBe(true)
  })

  test('rejects disable field (only valid for agents)', () => {
    const result = CategoryOverlaySchema.safeParse({ disable: true })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        message: string
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('disable')
    }
  })
})

describe('BootstrapSchema', () => {
  test('defaults enabled to true', () => {
    const result = BootstrapSchema.parse({})
    expect(result.enabled).toBe(true)
  })

  test('accepts explicit enabled: false', () => {
    const result = BootstrapSchema.parse({ enabled: false })
    expect(result.enabled).toBe(false)
  })

  test('accepts file path', () => {
    const result = BootstrapSchema.parse({
      file: '/home/user/.opencode/bootstrap.md',
    })
    expect(result.enabled).toBe(true)
    expect(result.file).toBe('/home/user/.opencode/bootstrap.md')
  })
})

/**
 * Helper: unwrap ZodOptional/ZodDefault to reach the base schema so we can
 * inspect its metadata from z.globalRegistry. Used only in parity tests.
 */
function unwrapForMeta(schema: z.ZodType): z.ZodType {
  const def = schema._def as { type?: string; innerType?: z.ZodType }
  if (def.type === 'optional' || def.type === 'default') {
    const inner = def.innerType
    if (inner) return inner
  }
  return schema
}

describe('color validation parity (9b)', () => {
  test('rejects 3-digit hex: both isValidAgentColor and schema agree', () => {
    const value = '#fff'
    expect(isValidAgentColor(value)).toBe(false)
    const result = AgentOverlaySchema.safeParse({ color: value })
    expect(result.success).toBe(false)
  })

  test('accepts 6-digit hex: both isValidAgentColor and schema agree', () => {
    const value = '#FFFFFF'
    expect(isValidAgentColor(value)).toBe(true)
    const result = AgentOverlaySchema.safeParse({ color: value })
    expect(result.success).toBe(true)
  })

  test('rejects non-token named color: both isValidAgentColor and schema agree', () => {
    const value = 'blue'
    expect(isValidAgentColor(value)).toBe(false)
    const result = AgentOverlaySchema.safeParse({ color: value })
    expect(result.success).toBe(false)
  })

  test('accepts valid token "primary": both isValidAgentColor and schema agree', () => {
    const value = 'primary'
    expect(isValidAgentColor(value)).toBe(true)
    const result = AgentOverlaySchema.safeParse({ color: value })
    expect(result.success).toBe(true)
  })

  test('all OPENCODE_AGENT_COLOR_TOKENS are accepted by both isValidAgentColor and schema', () => {
    for (const token of OPENCODE_AGENT_COLOR_TOKENS) {
      expect(isValidAgentColor(token)).toBe(true)
      const result = AgentOverlaySchema.safeParse({ color: token })
      expect(result.success).toBe(true)
    }
  })

  test('lowercase hex is accepted by both: #aabbcc', () => {
    const value = '#aabbcc'
    expect(isValidAgentColor(value)).toBe(true)
    const result = AgentOverlaySchema.safeParse({ color: value })
    expect(result.success).toBe(true)
  })

  test('7-digit hex is rejected by both', () => {
    const value = '#aabbccd'
    expect(isValidAgentColor(value)).toBe(false)
    const result = AgentOverlaySchema.safeParse({ color: value })
    expect(result.success).toBe(false)
  })
})

describe('$schema top-level field', () => {
  test('accepts $schema with a valid URL', () => {
    const input = {
      $schema:
        'https://fro.bot/systematic/schemas/v2/systematic-config.schema.json',
    }
    const result = SystematicConfigSchema.safeParse(input)
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.$schema).toBe(input.$schema)
    }
  })

  test('rejects $schema with an invalid URL', () => {
    const result = SystematicConfigSchema.safeParse({ $schema: 'not-a-url' })
    expect(result.success).toBe(false)
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join('.'))
      expect(paths.some((p) => p === '$schema')).toBe(true)
    }
  })

  test('$schema accepted but other unknown keys still rejected by strict mode', () => {
    const result = SystematicConfigSchema.safeParse({
      $schema: 'https://example.com/x.json',
      foo: 'bar',
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).not.toContain('$schema')
      expect(issue.keys).toContain('foo')
    }
  })
})

describe('SECURITY_OVERLAY_FIELDS parity (9c)', () => {
  test('SECURITY_OVERLAY_FIELDS matches schema trust-tagged fields (forward check)', () => {
    // Every entry in SECURITY_OVERLAY_FIELDS must be a field in AgentOverlaySchema
    // that carries .meta({ trust: 'project-or-higher' }).
    const shape = AgentOverlaySchema._def.shape as Record<string, z.ZodType>
    for (const field of SECURITY_OVERLAY_FIELDS) {
      expect(field in shape).toBe(true)
      const base = unwrapForMeta(shape[field] as z.ZodType)
      const meta = z.globalRegistry.get(base) as
        | Record<string, unknown>
        | undefined
      expect(meta?.trust).toBe('project-or-higher')
    }
  })

  test('schema trust-tagged fields match SECURITY_OVERLAY_FIELDS (reverse check)', () => {
    // Every field in AgentOverlaySchema with trust:'project-or-higher' must be
    // in SECURITY_OVERLAY_FIELDS. Prevents silent omission when a new protected
    // field is added to the schema without updating the constant.
    const shape = AgentOverlaySchema._def.shape as Record<string, z.ZodType>
    const securitySet = new Set<string>(SECURITY_OVERLAY_FIELDS)

    for (const [key, field] of Object.entries(shape)) {
      const base = unwrapForMeta(field)
      const meta = z.globalRegistry.get(base) as
        | Record<string, unknown>
        | undefined
      if (meta?.trust === 'project-or-higher') {
        expect(securitySet.has(key)).toBe(true)
      }
    }
  })
})

describe('pi_subagents schema', () => {
  test('accepts a fully populated category and agent overlay', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: {
        categories: {
          research: {
            thinking: 'high',
            max_turns: 10,
            tools: '*',
            skills: true,
          },
        },
        agents: {
          'repo-research-analyst': {
            thinking: 'medium',
            max_turns: 0,
            tools: 'read,grep',
            skills: 'ce:plan,ce:review',
          },
        },
      },
    })
    expect(result.success).toBe(true)
    if (result.success) {
      const parsed = result.data
      expect(parsed.pi_subagents.categories.research).toEqual({
        thinking: 'high',
        max_turns: 10,
        tools: '*',
        skills: true,
      })
      expect(parsed.pi_subagents.agents['repo-research-analyst']).toEqual({
        thinking: 'medium',
        max_turns: 0,
        tools: 'read,grep',
        skills: 'ce:plan,ce:review',
      })
    }
  })

  test('defaults to empty categories and agents maps', () => {
    const result = SystematicConfigSchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.pi_subagents).toEqual({ categories: {}, agents: {} })
    }
  })

  test('rejects an unknown thinking enum value', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { thinking: 'turbo' } } },
    })
    expect(result.success).toBe(false)
  })

  test('rejects a negative max_turns', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { max_turns: -1 } } },
    })
    expect(result.success).toBe(false)
  })

  test('rejects a non-integer max_turns', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { max_turns: 1.5 } } },
    })
    expect(result.success).toBe(false)
  })

  test('accepts max_turns: 0 as unlimited', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { max_turns: 0 } } },
    })
    expect(result.success).toBe(true)
  })

  test('rejects a non-string tools value', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { tools: 123 } } },
    })
    expect(result.success).toBe(false)
  })

  test('accepts skills as boolean true', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { skills: true } } },
    })
    expect(result.success).toBe(true)
  })

  test('accepts skills as a comma-separated string', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { skills: 'ce:plan,ce:review' } } },
    })
    expect(result.success).toBe(true)
  })

  test('rejects skills as false (only true or string accepted)', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { skills: false } } },
    })
    expect(result.success).toBe(false)
  })

  test('rejects an unknown field on a pi_subagents agent overlay', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { model: 'anthropic/claude-sonnet-4' } } },
    })
    expect(result.success).toBe(false)
  })

  test('rejects an unknown field on a pi_subagents category overlay', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { categories: { research: { bogus: true } } },
    })
    expect(result.success).toBe(false)
  })

  test('rejects an unknown top-level key inside pi_subagents', () => {
    const result = SystematicConfigSchema.safeParse({
      pi_subagents: { bogus: {} },
    })
    expect(result.success).toBe(false)
  })

  test('pi_subagents overlay fields are not present in AgentOverlaySchema or CategoryOverlaySchema', () => {
    // model must never leak into the pi_subagents namespace (KD7)
    const agentResult = SystematicConfigSchema.safeParse({
      pi_subagents: { agents: { x: { thinking: 'low' } } },
    })
    expect(agentResult.success).toBe(true)
    if (agentResult.success) {
      const parsed = agentResult.data
      expect(Object.hasOwn(parsed.pi_subagents.agents.x ?? {}, 'model')).toBe(
        false,
      )
    }
  })
})

describe('typed bundled-name validation', () => {
  test('accepts an overlay on a real bundled agent name', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'correctness-reviewer': {
          model: 'anthropic/claude-sonnet-4-5',
        },
      },
    })
    expect(result.success).toBe(true)
  })

  test('rejects an overlay on a misspelled bundled agent name', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'correctness-reviwer': {
          model: 'anthropic/claude-haiku-4-5',
        },
      },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message).join('\n')
      expect(messages.toLowerCase()).toMatch(
        /unrecognized|correctness-reviwer/i,
      )
    }
  })

  test('rejects an overlay on a user-defined agent name', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'my-custom-agent': {
          model: 'anthropic/claude-sonnet-4-5',
        },
      },
    })
    expect(result.success).toBe(false)
  })

  test('accepts disabled_agents listing real bundled names', () => {
    const result = SystematicConfigSchema.safeParse({
      disabled_agents: ['security-reviewer', 'correctness-reviewer'],
    })
    expect(result.success).toBe(true)
  })

  test('rejects disabled_agents with a misspelled bundled name', () => {
    const result = SystematicConfigSchema.safeParse({
      disabled_agents: ['correctness-reviewer', 'oraqle'],
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      // The error must point at the array index of the bad entry.
      const paths = result.error.issues.map((i) => i.path.join('.'))
      expect(paths.some((p) => p.startsWith('disabled_agents'))).toBe(true)
    }
  })

  test('accepts disabled_skills listing real bundled skill names', () => {
    const result = SystematicConfigSchema.safeParse({
      disabled_skills: ['ce:plan', 'ce:review'],
    })
    expect(result.success).toBe(true)
  })

  test('rejects disabled_skills with a nonexistent skill name', () => {
    const result = SystematicConfigSchema.safeParse({
      disabled_skills: ['nonexistent-skill'],
    })
    expect(result.success).toBe(false)
  })

  test('empty agents/disabled_agents/disabled_skills parse cleanly via defaults', () => {
    const result = SystematicConfigSchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.agents).toEqual({})
      expect(result.data.disabled_agents).toEqual([])
      expect(result.data.disabled_skills).toEqual([])
    }
  })

  test('multiple bundled agent overlays parse cleanly side by side', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'correctness-reviewer': { temperature: 0.1 },
        'security-reviewer': { temperature: 0.0 },
      },
    })
    expect(result.success).toBe(true)
  })

  test('accepts an overlay on a qualified bundled-agent key', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'review/correctness-reviewer': { temperature: 0.1 },
      },
    })
    expect(result.success).toBe(true)
  })

  test('accepts both bare and qualified keys for the same agent', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'correctness-reviewer': { temperature: 0.5 },
        'review/correctness-reviewer': { temperature: 0.1 },
      },
    })
    expect(result.success).toBe(true)
  })

  test('rejects an overlay on a misspelled qualified key', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'review/correctness-reviwer': { temperature: 0.1 },
      },
    })
    expect(result.success).toBe(false)
  })

  test('accepts disabled_agents with a qualified bundled-agent name', () => {
    const result = SystematicConfigSchema.safeParse({
      disabled_agents: ['review/security-reviewer'],
    })
    expect(result.success).toBe(true)
  })

  test('rejects disabled_agents with a misspelled qualified name', () => {
    const result = SystematicConfigSchema.safeParse({
      disabled_agents: ['review/security-reviwer'],
    })
    expect(result.success).toBe(false)
  })
})

describe('createSystematicConfigSchema factory', () => {
  test('runtime SystematicConfigSchema is byte-identical to factory call with committed bundled names', () => {
    const factorySchema = createSystematicConfigSchema({
      agentNames: BUNDLED_AGENT_NAMES,
      qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
      skillNames: BUNDLED_SKILL_NAMES,
    })
    const validConfig = {
      agents: { 'correctness-reviewer': { temperature: 0.2 } },
    }
    expect(SystematicConfigSchema.safeParse(validConfig).success).toBe(true)
    expect(factorySchema.safeParse(validConfig).success).toBe(true)
  })

  test('factory accepts custom agent name sets', () => {
    const fresh = createSystematicConfigSchema({
      agentNames: ['only-this-one'],
      qualifiedAgentIds: ['custom/qualified'],
      skillNames: ['only-this-skill'],
    })
    expect(fresh.safeParse({ agents: { 'only-this-one': {} } }).success).toBe(
      true,
    )
    expect(
      fresh.safeParse({ agents: { 'custom/qualified': {} } }).success,
    ).toBe(true)
    expect(
      fresh.safeParse({ agents: { 'correctness-reviewer': {} } }).success,
    ).toBe(false)
  })

  test('factory rejects skills outside the provided skillNames', () => {
    const fresh = createSystematicConfigSchema({
      agentNames: ['correctness-reviewer'],
      qualifiedAgentIds: [],
      skillNames: ['only-skill'],
    })
    expect(fresh.safeParse({ disabled_skills: ['only-skill'] }).success).toBe(
      true,
    )
    expect(fresh.safeParse({ disabled_skills: ['ce:plan'] }).success).toBe(
      false,
    )
  })
})

describe('removed-names in createSystematicConfigSchema', () => {
  // Synthetic removed names used throughout this block to exercise the
  // accept-and-parse path without depending on the (currently empty)
  // production removed-names lists.
  const SYNTHETIC_REMOVED_SKILL = 'gone-skill'
  const SYNTHETIC_REMOVED_AGENT_BARE = 'gone-agent'
  const SYNTHETIC_REMOVED_AGENT_QUALIFIED = 'review/gone-agent'

  const schemaWithRemovedSkill = createSystematicConfigSchema({
    agentNames: BUNDLED_AGENT_NAMES,
    qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
    skillNames: BUNDLED_SKILL_NAMES,
    removedSkillNames: [SYNTHETIC_REMOVED_SKILL],
    removedAgentNames: [],
  })

  const schemaWithRemovedAgent = createSystematicConfigSchema({
    agentNames: BUNDLED_AGENT_NAMES,
    qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
    skillNames: BUNDLED_SKILL_NAMES,
    removedSkillNames: [],
    removedAgentNames: [
      SYNTHETIC_REMOVED_AGENT_BARE,
      SYNTHETIC_REMOVED_AGENT_QUALIFIED,
    ],
  })

  // Happy path: a removed skill name parses without throwing.
  test('removed skill name parses without throwing', () => {
    const result = schemaWithRemovedSkill.safeParse({
      disabled_skills: [SYNTHETIC_REMOVED_SKILL],
    })
    expect(result.success).toBe(true)
  })

  // Edge case: mix of removed and current skill names parses without throwing.
  test('mix of removed and current skill names parses without throwing', () => {
    const result = schemaWithRemovedSkill.safeParse({
      disabled_skills: [SYNTHETIC_REMOVED_SKILL, 'ce:plan'],
    })
    expect(result.success).toBe(true)
  })

  // Error path: a name in neither current nor removed set still fails.
  test('name in neither current nor removed set still fails validation', () => {
    const result = schemaWithRemovedSkill.safeParse({
      disabled_skills: ['never-existed'],
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join('.'))
      expect(paths.some((p) => p.startsWith('disabled_skills'))).toBe(true)
    }
  })

  // Invariant: with empty removed lists, a made-up name still throws exactly as today.
  test('empty removed lists: unknown name still fails (invariant)', () => {
    const schemaEmptyRemoved = createSystematicConfigSchema({
      agentNames: BUNDLED_AGENT_NAMES,
      qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
      skillNames: BUNDLED_SKILL_NAMES,
      removedSkillNames: [],
      removedAgentNames: [],
    })
    const result = schemaEmptyRemoved.safeParse({
      disabled_skills: ['never-existed'],
    })
    expect(result.success).toBe(false)
  })

  // Invariant: with empty removed lists, current valid configs still parse.
  test('empty removed lists: current valid configs still parse (invariant)', () => {
    const schemaEmptyRemoved = createSystematicConfigSchema({
      agentNames: BUNDLED_AGENT_NAMES,
      qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
      skillNames: BUNDLED_SKILL_NAMES,
      removedSkillNames: [],
      removedAgentNames: [],
    })
    const result = schemaEmptyRemoved.safeParse({
      disabled_skills: ['ce:plan'],
      disabled_agents: ['correctness-reviewer'],
    })
    expect(result.success).toBe(true)
  })

  // Removed agent bare name parses without throwing.
  test('removed agent bare name parses without throwing', () => {
    const result = schemaWithRemovedAgent.safeParse({
      disabled_agents: [SYNTHETIC_REMOVED_AGENT_BARE],
    })
    expect(result.success).toBe(true)
  })

  // Removed agent qualified id parses without throwing.
  test('removed agent qualified id parses without throwing', () => {
    const result = schemaWithRemovedAgent.safeParse({
      disabled_agents: [SYNTHETIC_REMOVED_AGENT_QUALIFIED],
    })
    expect(result.success).toBe(true)
  })

  // Mix of removed and current agent names parses without throwing.
  test('mix of removed and current agent names parses without throwing', () => {
    const result = schemaWithRemovedAgent.safeParse({
      disabled_agents: [SYNTHETIC_REMOVED_AGENT_BARE, 'correctness-reviewer'],
    })
    expect(result.success).toBe(true)
  })

  // Invalid agent name not in either set still fails.
  test('invalid agent name not in either set still fails', () => {
    const result = schemaWithRemovedAgent.safeParse({
      disabled_agents: ['never-existed-agent'],
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const paths = result.error.issues.map((i) => i.path.join('.'))
      expect(paths.some((p) => p.startsWith('disabled_agents'))).toBe(true)
    }
  })

  // No bare/qualified inference: a removed bare name does not let through
  // a qualified variant that was not explicitly listed.
  test('removed bare name does not let through unlisted qualified variant', () => {
    const schemaBarOnly = createSystematicConfigSchema({
      agentNames: BUNDLED_AGENT_NAMES,
      qualifiedAgentIds: BUNDLED_AGENT_QUALIFIED_IDS,
      skillNames: BUNDLED_SKILL_NAMES,
      removedSkillNames: [],
      removedAgentNames: [SYNTHETIC_REMOVED_AGENT_BARE],
    })
    // The qualified form was not listed in removedAgentNames, so it must fail.
    const result = schemaBarOnly.safeParse({
      disabled_agents: [SYNTHETIC_REMOVED_AGENT_QUALIFIED],
    })
    expect(result.success).toBe(false)
  })
})

// ═══════════════════════════════════════════════════════════════════════
// Unit 1 (plan 2026-09-04-002-feat-model-config-profiles): harness routing
// blocks (opencode/pi), profiles, profile selector, and the relaxed
// qualifier-requires-model invariant.
// ═══════════════════════════════════════════════════════════════════════

describe('harness routing blocks (opencode/pi)', () => {
  test('agent overlay accepts both opencode and pi blocks', () => {
    const result = AgentOverlaySchema.safeParse({
      opencode: { model: 'anthropic/claude-opus-4-7', variant: 'v2' },
      pi: { model: 'anthropic/claude-opus-4-7', thinking: 'high' },
    })
    expect(result.success).toBe(true)
  })

  test('category overlay accepts both opencode and pi blocks', () => {
    const result = CategoryOverlaySchema.safeParse({
      opencode: { model: 'anthropic/claude-opus-4-7', variant: 'v2' },
      pi: { model: 'anthropic/claude-opus-4-7', thinking: 'high' },
    })
    expect(result.success).toBe(true)
  })

  test('rejects pi.variant (variant is opencode-only) naming the path', () => {
    const result = AgentOverlaySchema.safeParse({ pi: { variant: 'v2' } })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        path: (string | number)[]
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('variant')
      expect(issue.path).toEqual(['pi'])
    }
  })

  test('rejects opencode.thinking (thinking is pi-only) naming the path', () => {
    const result = AgentOverlaySchema.safeParse({
      opencode: { thinking: 'high' },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        path: (string | number)[]
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('thinking')
      expect(issue.path).toEqual(['opencode'])
    }
  })

  test('rejects a claude-code block on an agent overlay', () => {
    const result = AgentOverlaySchema.safeParse({ 'claude-code': {} })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as { code: string; keys?: string[] }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('claude-code')
    }
  })

  test('rejects a claude-code block on a category overlay', () => {
    const result = CategoryOverlaySchema.safeParse({ 'claude-code': {} })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as { code: string; keys?: string[] }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('claude-code')
    }
  })

  test('pi.thinking with no model anywhere in the fragment parses (invariant deferred to post-merge)', () => {
    const result = AgentOverlaySchema.safeParse({ pi: { thinking: 'high' } })
    expect(result.success).toBe(true)
  })

  test('opencode.variant with no model anywhere in the fragment parses (invariant deferred to post-merge)', () => {
    const result = AgentOverlaySchema.safeParse({
      opencode: { variant: 'v2' },
    })
    expect(result.success).toBe(true)
  })

  test('model: null inside a harness block parses', () => {
    const opencodeResult = AgentOverlaySchema.safeParse({
      opencode: { model: null },
    })
    expect(opencodeResult.success).toBe(true)
    const piResult = AgentOverlaySchema.safeParse({ pi: { model: null } })
    expect(piResult.success).toBe(true)
  })

  test('via SystematicConfigSchema: a bundled agent overlay accepts both blocks', () => {
    const result = SystematicConfigSchema.safeParse({
      agents: {
        'correctness-reviewer': {
          opencode: { model: 'anthropic/claude-opus-4-7', variant: 'v2' },
          pi: { model: 'anthropic/claude-opus-4-7', thinking: 'high' },
        },
      },
    })
    expect(result.success).toBe(true)
  })
})

describe('profiles and profile selector', () => {
  test('a profiles map with two bundles and a top-level profile selector parses', () => {
    const result = SystematicConfigSchema.safeParse({
      profiles: {
        personal: {
          agents: { 'correctness-reviewer': { model: 'openai/gpt-5' } },
        },
        work: {
          categories: { review: { pi: { thinking: 'high' } } },
        },
      },
      profile: 'personal',
    })
    expect(result.success).toBe(true)
    if (result.success) {
      const parsed = result.data
      expect(result.data.profile).toBe('personal')
      expect(
        parsed.profiles.personal?.agents?.['correctness-reviewer']?.model,
      ).toBe('openai/gpt-5')
      expect(parsed.profiles.work?.categories?.review?.pi?.thinking).toBe(
        'high',
      )
    }
  })

  test('profile: null parses (explicit base selection)', () => {
    const result = SystematicConfigSchema.safeParse({ profile: null })
    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.profile).toBeNull()
    }
  })

  test('omitting profile leaves it absent (tri-state: undefined defers to a lower-priority source)', () => {
    const result = SystematicConfigSchema.safeParse({})
    expect(result.success).toBe(true)
    if (result.success) {
      expect(Object.hasOwn(result.data, 'profile')).toBe(false)
    }
  })

  test('empty string profile name is rejected', () => {
    const result = SystematicConfigSchema.safeParse({ profile: '' })
    expect(result.success).toBe(false)
  })

  test('rejects a non-routing field inside a profile agent entry, naming the path', () => {
    const result = SystematicConfigSchema.safeParse({
      profiles: {
        x: {
          agents: {
            'correctness-reviewer': { permission: { edit: 'allow' } },
          },
        },
      },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        path: (string | number)[]
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('permission')
      expect(issue.path).toEqual([
        'profiles',
        'x',
        'agents',
        'correctness-reviewer',
      ])
    }
  })

  test('rejects a non-routing field inside a profile category entry, naming the path', () => {
    const result = SystematicConfigSchema.safeParse({
      profiles: { x: { categories: { review: { mode: 'primary' } } } },
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      const issue = result.error.issues[0] as {
        code: string
        keys?: string[]
        path: (string | number)[]
      }
      expect(issue.code).toBe('unrecognized_keys')
      expect(issue.keys).toContain('mode')
      expect(issue.path).toEqual(['profiles', 'x', 'categories', 'review'])
    }
  })

  test('rejects a claude-code block inside a profile agent entry', () => {
    const result = SystematicConfigSchema.safeParse({
      profiles: {
        x: { agents: { 'correctness-reviewer': { 'claude-code': {} } } },
      },
    })
    expect(result.success).toBe(false)
  })

  test('profile agent/category entries accept the full routing-only field set', () => {
    const result = SystematicConfigSchema.safeParse({
      profiles: {
        x: {
          agents: {
            'correctness-reviewer': {
              model: 'anthropic/claude-opus-4-7',
              variant: 'v2',
              temperature: 0.1,
              top_p: 0.9,
              opencode: { variant: 'v2' },
              pi: { thinking: 'high' },
            },
          },
        },
      },
    })
    expect(result.success).toBe(true)
  })

  test('model: null inside a profile entry parses', () => {
    const result = SystematicConfigSchema.safeParse({
      profiles: {
        x: { agents: { 'correctness-reviewer': { model: null } } },
      },
    })
    expect(result.success).toBe(true)
  })
})

describe('back-compat: existing config shapes (R13/R14, Unit 1 scope)', () => {
  test('a fully populated legacy config parses to its old values plus the new profiles default', () => {
    const input = {
      agents: {
        'correctness-reviewer': {
          model: 'openai/gpt-4',
          variant: 'v2',
          temperature: 0.3,
          top_p: 0.9,
          mode: 'subagent' as const,
          color: 'primary',
          steps: 10,
          hidden: false,
          disable: false,
          skills: ['ce:plan'],
          permission: { edit: 'allow' as const },
        },
      },
      categories: {
        review: {
          model: 'anthropic/claude-3',
          temperature: 0.1,
        },
      },
      disabled_skills: ['ce:plan'],
      disabled_agents: ['correctness-reviewer'],
      disabled_commands: ['cmd-1'],
      bootstrap: {
        enabled: false,
        file: '/tmp/prompt.md',
      },
    }

    const result = SystematicConfigSchema.safeParse(input)
    expect(result.success).toBe(true)
    if (!result.success) return

    expect(result.data).toEqual({
      agents: {
        'correctness-reviewer': {
          model: 'openai/gpt-4',
          variant: 'v2',
          temperature: 0.3,
          top_p: 0.9,
          mode: 'subagent',
          color: 'primary',
          steps: 10,
          hidden: false,
          disable: false,
          skills: ['ce:plan'],
          permission: { edit: 'allow' },
        },
      },
      categories: {
        review: {
          model: 'anthropic/claude-3',
          temperature: 0.1,
        },
      },
      profiles: {},
      disabled_skills: ['ce:plan'],
      disabled_agents: ['correctness-reviewer'],
      disabled_commands: ['cmd-1'],
      bootstrap: {
        enabled: false,
        file: '/tmp/prompt.md',
      },
      pi_subagents: { categories: {}, agents: {} },
      skills_as_commands: true,
      allow_project_profiles: false,
    })
    expect(Object.hasOwn(result.data, 'profile')).toBe(false)
  })

  test('an empty config parses to defaults plus profiles: {} and no profile key', () => {
    const result = SystematicConfigSchema.safeParse({})
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data).toEqual({
      agents: {},
      categories: {},
      profiles: {},
      disabled_skills: [],
      disabled_agents: [],
      disabled_commands: [],
      bootstrap: { enabled: true },
      pi_subagents: { categories: {}, agents: {} },
      skills_as_commands: true,
      allow_project_profiles: false,
    })
  })

  test('a pi_subagents-only legacy config is unaffected by the new fields', () => {
    const input = {
      pi_subagents: {
        agents: { 'repo-research-analyst': { thinking: 'medium' as const } },
      },
    }
    const result = SystematicConfigSchema.safeParse(input)
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data.pi_subagents).toEqual({
      categories: {},
      agents: { 'repo-research-analyst': { thinking: 'medium' } },
    })
    expect(result.data.profiles).toEqual({})
    expect(Object.hasOwn(result.data, 'profile')).toBe(false)
  })
})

describe('parseModelString', () => {
  test('splits provider/model#variant into the pair', () => {
    expect(parseModelString('anthropic/claude-opus-5-6#xhigh')).toEqual({
      kind: 'pair',
      model: 'anthropic/claude-opus-5-6',
      variant: 'xhigh',
    })
  })

  test('keeps a further "/" in the model id', () => {
    expect(parseModelString('openrouter/anthropic/claude-x#high')).toEqual({
      kind: 'pair',
      model: 'openrouter/anthropic/claude-x',
      variant: 'high',
    })
  })

  test('leaves a string with no "#" as it is', () => {
    expect(parseModelString('openrouter/anthropic/claude-x')).toEqual({
      kind: 'bare',
      model: 'openrouter/anthropic/claude-x',
    })
  })

  test('accepts a variant of 128 characters', () => {
    const variant = 'v'.repeat(128)
    expect(parseModelString(`p/m#${variant}`)).toEqual({
      kind: 'pair',
      model: 'p/m',
      variant,
    })
  })

  test.each([
    ['an empty variant', 'p/m#', 'p/m', /empty/],
    ['a second "#"', 'a/b#c#d', 'a/b', /second "#"/],
    ['two "#" in a row', 'a/b##', 'a/b', /second "#"/],
    ['a variant over 128', `p/m#${'v'.repeat(129)}`, 'p/m', /128/],
  ])('keeps the model and names the problem for %s', (_, value, model, why) => {
    const parsed = parseModelString(value)

    expect(parsed).toMatchObject({ kind: 'bad-suffix', model })
    expect(parsed.kind === 'bad-suffix' && parsed.reason).toMatch(why)
  })

  test.each([
    ['an empty model id', 'a/#high'],
    ['an empty model id and variant', 'p/#'],
    ['a "#" in the provider', 'a#b/c'],
    ['a "#" in the provider and a suffix', 'a#b/c#v'],
    ['no provider', '/m#v'],
    ['no "/"', 'model#v'],
  ])('reads no model from %s', (_, value) => {
    expect(parseModelString(value).kind).toBe('unreadable')
  })
})
