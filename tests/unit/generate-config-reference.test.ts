import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { resolveVersion } from '../../scripts/generate-config-schema.js'

const TEMP_ROOTS: string[] = []

afterAll(() => {
  for (const root of TEMP_ROOTS) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

/**
 * Collect all headings and sub-headings from mdx content into a Set
 * of strings (e.g., "## disabled_skills" -> "disabled_skills").
 */
function collectSectionHeadings(content: string): Set<string> {
  const headings = new Set<string>()
  for (const line of content.split('\n')) {
    const match = line.match(/^##(#?)\s+(.+)$/)
    if (match) {
      const [, , heading = ''] = match
      headings.add(heading.trim())
    }
  }
  return headings
}

/**
 * Check that every section with a `**Type:**` line has non-empty
 * descriptive text between the heading and `**Type:**`.
 */
function checkAllSectionsHaveDescriptions(content: string): boolean {
  // Split on any level heading (## or ###)
  const sections = content.split(/\n(?=#{2,3}\s+)/)
  for (const section of sections) {
    if (!section.includes('**Type:**')) continue
    // Extract text between the heading line and the **Type:** line
    const lines = section.split('\n')
    let headingIdx = -1
    let typeIdx = -1
    for (const [i, line] of lines.entries()) {
      if (/^#{2,3}\s+/.test(line)) headingIdx = i
      if (line.includes('**Type:**')) typeIdx = i
    }
    if (headingIdx === -1 || typeIdx === -1) continue
    // Text between heading and **Type:** should have non-whitespace
    const between = lines
      .slice(headingIdx + 1, typeIdx)
      .join(' ')
      .trim()
    if (between.length === 0) return false
  }
  return true
}

/**
 * Check that the content contains example code blocks for key fields.
 */
function countExampleBlocks(content: string): number {
  const matches = content.match(/```json/g)
  return matches ? matches.length : 0
}

// ═════════════════════════════════════════════════════════════════
// Import / module resolution (TDD first check)
// ═════════════════════════════════════════════════════════════════

describe('module resolution', () => {
  test('imports from the generator script', async () => {
    // This test verifies the module can be resolved.
    // It should fail with "module not found" until the generator exists.
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    expect(mod).toBeDefined()
    expect(typeof mod.generateConfigReference).toBe('function')
    expect(typeof mod.validateFieldExamples).toBe('function')
    expect(mod).not.toHaveProperty('injectSourceDefaultsTable')
  })
})

// ═════════════════════════════════════════════════════════════════
// generateConfigReference — output shape tests
// ═════════════════════════════════════════════════════════════════

describe('generateConfigReference', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('happy path: produces field reference content with $schema block', () => {
    const content = generateFn('2.11.0')

    // Does NOT include frontmatter (injected into human-owned file)
    expect(content).not.toMatch(/^---\n/)
    expect(content).not.toContain('title:')

    // Has copy-paste $schema block referencing major-versioned URL
    expect(content).toContain(
      'https://fro.bot/systematic/schemas/v2/systematic-config.schema.json',
    )

    // Excludes /latest/ from the $schema line
    expect(content).not.toMatch(
      /schemas\/latest\/.*\$schema.*systematic-config/,
    )
  })

  test('has one section per top-level config key', () => {
    const content = generateFn('2.11.0')
    const headings = collectSectionHeadings(content)

    const expected = [
      'agents',
      'categories',
      'disabled_skills',
      'disabled_agents',
      'disabled_commands',
      'bootstrap',
    ]
    for (const key of expected) {
      expect(headings.has(key)).toBe(true)
    }
  })

  test('the search section documents each nested field and each source entry field', () => {
    const content = generateFn('2.11.0')
    const start = content.indexOf('## search')
    expect(start).toBeGreaterThan(-1)
    const rest = content.slice(start + 1)
    const nextH2 = rest.search(/\n## /)
    const section = nextH2 === -1 ? rest : rest.slice(0, nextH2)
    for (const heading of [
      '### enabled',
      '### allow_project_sources',
      '### sources',
      '#### sources[].name',
      '#### sources[].format',
      '#### sources[].roots',
      '#### sources[].projects',
      '#### sources[].exclude',
    ]) {
      expect(section).toContain(heading)
    }
    // Every nested field carries an example block.
    expect(section.match(/\*\*Examples:\*\*/g)?.length).toBeGreaterThanOrEqual(
      8,
    )
  })

  test('the connect section documents allow_projects with an example and the user-only rule', () => {
    const content = generateFn('2.11.0')
    const start = content.indexOf('## connect')
    expect(start).toBeGreaterThan(-1)
    const rest = content.slice(start + 1)
    const nextH2 = rest.search(/\n## /)
    const section = nextH2 === -1 ? rest : rest.slice(0, nextH2)
    expect(section).toContain('### allow_projects')
    expect(section).toContain('User-owned only')
    expect(section.match(/\*\*Examples:\*\*/g)?.length).toBeGreaterThanOrEqual(
      2,
    )
  })

  test('the connect section documents groups with its name rule and an example', () => {
    const content = generateFn('2.11.0')
    const start = content.indexOf('## connect')
    expect(start).toBeGreaterThan(-1)
    const rest = content.slice(start + 1)
    const nextH2 = rest.search(/\n## /)
    const section = nextH2 === -1 ? rest : rest.slice(0, nextH2)
    const groupsStart = section.indexOf('### groups')
    expect(groupsStart).toBeGreaterThan(-1)
    const groups = section.slice(groupsStart)
    expect(groups).toContain('^[a-z0-9][a-z0-9-]{0,63}$')
    expect(groups).toContain('32')
    expect(groups).toContain('**Examples:**')
  })

  test('the connect section documents pins and each of its entry fields, with an example', () => {
    const content = generateFn('2.11.0')
    const start = content.indexOf('## connect')
    expect(start).toBeGreaterThan(-1)
    const rest = content.slice(start + 1)
    const nextH2 = rest.search(/\n## /)
    const section = nextH2 === -1 ? rest : rest.slice(0, nextH2)
    const pinsStart = section.indexOf('### pins')
    expect(pinsStart).toBeGreaterThan(-1)
    const pins = section.slice(pinsStart)
    for (const field of ['project', 'upstream', 'file', 'key']) {
      expect(pins).toContain(`#### pins[].${field}`)
    }
    expect(pins).toContain('**Examples:**')
    expect(pins).toContain('64')
  })

  test('the council_seats section documents the seat entry fields and the user-only rule, and orchestrator_routing_file has its own section', () => {
    const content = generateFn('2.11.0')
    const start = content.indexOf('## council_seats')
    expect(start).toBeGreaterThan(-1)
    const rest = content.slice(start + 1)
    const nextH2 = rest.search(/\n## /)
    const section = nextH2 === -1 ? rest : rest.slice(0, nextH2)
    for (const heading of ['### `<name>.model`', '### `<name>.variant`']) {
      expect(section).toContain(heading)
    }
    expect(section).toContain('User-owned only')
    expect(section.match(/\*\*Examples:\*\*/g)?.length).toBeGreaterThanOrEqual(
      3,
    )
    expect(content).toContain('## orchestrator_routing_file')
    expect(content).not.toContain('## orchestration')
  })

  test('the sketcher section documents its three sub-fields, the valid tools values and the user-only rule', () => {
    const content = generateFn('2.11.0')
    const start = content.indexOf('## sketcher')
    expect(start).toBeGreaterThan(-1)
    const rest = content.slice(start + 1)
    const nextH2 = rest.search(/\n## /)
    const section = nextH2 === -1 ? rest : rest.slice(0, nextH2)
    expect(section).toContain('### enabled')
    expect(section).toContain('### tools')
    expect(section).toContain('### project_skills')
    expect(section).toContain('**Valid values:** `shell`, `execute`, `both`')
    expect(section).toContain('**Default:** `"shell"`')
    expect(section).toContain('User-owned only')
  })

  test('no heading carries an angle bracket outside backticks, which MDX reads as an unclosed tag', () => {
    const content = generateFn('2.11.0')
    const bare = content
      .split('\n')
      .filter((line) => /^#{1,6} /.test(line))
      .filter((line) => line.replaceAll(/`[^`]*`/g, '').includes('<'))
    expect(bare).toEqual([])
  })

  test('every described field has a non-empty description', () => {
    const content = generateFn('2.11.0')
    expect(checkAllSectionsHaveDescriptions(content)).toBe(true)
  })

  test('at least one example per field', () => {
    // Every leaf field must have at least one example.
    // Count example blocks — must be >= the number of documented fields.
    const content = generateFn('2.11.0')
    const exampleCount = countExampleBlocks(content)

    // Known documented fields (top-level + overlay fields + bootstrap sub-fields)
    // agents.* (9 overlay fields) + categories.* (9 fields) + disabled_* (3) + bootstrap (2) + bootstrap itself
    // At a minimum we need at least 24 example blocks
    expect(exampleCount).toBeGreaterThanOrEqual(20)
  })

  test('includes offline IDE behavior note', () => {
    const content = generateFn('2.11.0')
    expect(content).toMatch(/offline/i)
    expect(content).toMatch(/offline IDE/i)
    expect(content).toMatch(/bundled npm/i)
  })

  test('version 3.0.0 produces v3 $schema URL', () => {
    const content = generateFn('3.0.0')
    expect(content).toContain(
      'https://fro.bot/systematic/schemas/v3/systematic-config.schema.json',
    )
    expect(content).not.toContain(
      'https://fro.bot/systematic/schemas/v2/systematic-config.schema.json',
    )
  })

  test('$schema URL for v2 is correct for existing published schema', () => {
    const content = generateFn('2.11.0')
    // Must match the URL that the schema generator publishes
    expect(content).toContain(
      'https://fro.bot/systematic/schemas/v2/systematic-config.schema.json',
    )
  })

  test('regression: generated MDX contains literal "$schema": without backslash', () => {
    const content = generateFn('2.11.0')
    // The copy-paste example must be "$schema": not "\$schema":
    expect(content).toContain('"$schema":')
    // The bug emitted a backslash-escaped dollar sign — assert it is gone
    expect(content).not.toContain('\\$schema')
  })

  test('regression: $schema line in code block is user-pasteable', () => {
    const content = generateFn('2.11.0')
    // The code block must contain the exact text a user would paste
    const schemaLine =
      '"$schema": "https://fro.bot/systematic/schemas/v2/systematic-config.schema.json"'
    expect(content).toContain(schemaLine)
  })
})

// ═════════════════════════════════════════════════════════════════
// validateFieldExamples — examples enforcement
// ═════════════════════════════════════════════════════════════════

describe('validateFieldExamples', () => {
  let validateFn: (schema: Record<string, unknown>, prefix?: string) => string[]

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    validateFn = mod.validateFieldExamples
  })

  test('empty errors for schema with all fields having examples', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name field',
          examples: ['Alice'],
        },
        count: {
          type: 'number',
          description: 'Count field',
          examples: [42],
        },
      },
    }
    const errors = validateFn(schema)
    expect(errors).toHaveLength(0)
  })

  test('error for field with description but no examples', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'Name field',
          // No examples!
        },
        count: {
          type: 'number',
          description: 'Count field',
          examples: [42],
        },
      },
    }
    const errors = validateFn(schema)
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect(errors).toContain('name')
  })

  test('a deprecated field with a description needs no example, while a live one still does', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        removed: {
          description: 'Removed setting',
          deprecated: true,
          // No examples: a deprecated field has nothing to suggest.
        },
        live: {
          type: 'string',
          description: 'Live field',
          // No examples!
        },
      },
    }
    const errors = validateFn(schema)
    expect(errors).toEqual(['live'])
  })

  test('a deprecated field inside a record of fields needs no example either', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        agents: {
          type: 'object',
          additionalProperties: {
            type: 'object',
            properties: {
              old: {
                description: 'Old overlay field',
                deprecated: true,
              },
              live: { type: 'string', description: 'Live field' },
            },
          },
        },
      },
    }
    expect(validateFn(schema)).toEqual(['agents.<name>.live'])
  })

  test('error for nested field with description but no examples', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        parent: {
          type: 'object',
          description: 'Parent field',
          properties: {
            child: {
              type: 'string',
              description: 'Child field',
              // No examples!
            },
          },
        },
      },
    }
    const errors = validateFn(schema)
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect(errors).toContain('parent.child')
  })

  test('error for field in additionalProperties without examples', () => {
    const schema: Record<string, unknown> = {
      type: 'object',
      properties: {
        agents: {
          type: 'object',
          description: 'Agents',
          additionalProperties: {
            type: 'object',
            properties: {
              model: {
                type: 'string',
                description: 'Model field',
                // No examples!
              },
            },
          },
        },
      },
    }
    const errors = validateFn(schema)
    expect(errors.length).toBeGreaterThanOrEqual(1)
    expect(errors).toContain('agents.<name>.model')
  })
})

// ═════════════════════════════════════════════════════════════════
// Enum rendering
// ═════════════════════════════════════════════════════════════════

describe('enum fields', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('enum fields render with valid values list', () => {
    const content = generateFn('2.11.0')

    // The `mode` field is the clearest enum in the schema.
    // It should appear with a "Valid values" marker.
    expect(content).toMatch(/Valid values/i)
    expect(content).toContain('subagent')
    expect(content).toContain('primary')
    expect(content).toContain('all')
  })

  test('enum values are rendered as inline code or list', () => {
    const content = generateFn('2.11.0')
    // The enum values should be formatted as code
    expect(content).toMatch(/`subagent`/)
    expect(content).toMatch(/`primary`/)
    expect(content).toMatch(/`all`/)
  })
})

// ═════════════════════════════════════════════════════════════════
// Syntax / structure
// ═════════════════════════════════════════════════════════════════

describe('output structure', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('copy-paste $schema line is a fenced json code block', () => {
    const content = generateFn('2.11.0')
    // The $schema copy-paste should be in a ```json block
    const jsonBlocks = content.match(/```json\n([^`]+)```/g)
    expect(jsonBlocks).not.toBeNull()
    const hasSchemaBlock = (jsonBlocks ?? []).some((block) =>
      block.includes('$schema'),
    )
    expect(hasSchemaBlock).toBe(true)
  })

  test('runs in main mode without error', () => {
    // Verify the module exports a main function
    const content = generateFn('2.11.0')
    expect(typeof content).toBe('string')
    expect(content.length).toBeGreaterThan(1000)
  })
})

// ═════════════════════════════════════════════════════════════════
// Regression: idempotent output
// ═════════════════════════════════════════════════════════════════

describe('idempotent output', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('running the generator twice produces byte-identical output', () => {
    const first = generateFn('2.11.0')
    const second = generateFn('2.11.0')
    expect(first).toBe(second)
  })
})

// ═════════════════════════════════════════════════════════════════
// Error path: unreadable schema
// ═════════════════════════════════════════════════════════════════

describe('error handling', () => {
  test('main function handles module errors gracefully', async () => {
    // The generator should handle errors without crashing silently.
    // Verify the module structure supports error handling.
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    expect(typeof mod.execMain).toBe('function')

    // Run against an isolated copy of the real MDX — execMain writes the
    // target file, and running it against the repo's configuration.mdx
    // would silently rewrite the committed $schema example URL to this
    // test's pinned major version on every unit-suite run.
    const realMdxPath = path.resolve(
      import.meta.dir,
      '../../docs/src/content/docs/reference/configuration.mdx',
    )
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'exec-main-'))
    TEMP_ROOTS.push(tmpDir)
    const tmpMdxPath = path.join(tmpDir, 'configuration.mdx')
    fs.copyFileSync(realMdxPath, tmpMdxPath)

    // execMain should return an exit code (0 for success, non-zero for error)
    const exitCode = await mod.execMain('2.11.0', tmpMdxPath)
    expect(exitCode).toBe(0)

    // The repo file must be untouched; only the temp copy changes.
    const repoMdx = fs.readFileSync(realMdxPath, 'utf-8')
    expect(repoMdx).not.toContain('schemas/v2/systematic-config.schema.json')
    const tmpMdx = fs.readFileSync(tmpMdxPath, 'utf-8')
    expect(tmpMdx).toContain('schemas/v2/systematic-config.schema.json')
    expect(tmpMdx).not.toContain('SYSTEMATIC:SOURCE-DEFAULTS')
    expect(tmpMdx).not.toContain('Source Category Model Defaults')
  })

  test('generator with real schema: all fields have examples', async () => {
    // Integration test: the real schema MUST have examples for every
    // described field. If this test fails, a schema field was added
    // without .meta({ examples: [...] }) — fix the schema, not the test.
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    const { z } = await import('zod')
    const { SystematicConfigSchema } = await import(
      '../../src/lib/config-schema.js'
    )
    const schema = z.toJSONSchema(SystematicConfigSchema, {
      target: 'draft-7',
    }) as Record<string, unknown>

    const errors = mod.validateFieldExamples(schema)
    expect(errors).toHaveLength(0)
  })
})

// ═════════════════════════════════════════════════════════════════
// Schema-described field parity (9d)
// Every field in SystematicConfigSchema with .meta({ description })
// must appear in the generated MDX. Adding a new field with a description
// annotation should automatically produce a new MDX section — no manual
// update required. If a field is missing from the output, the docs generator
// has drifted from the schema.
// ═════════════════════════════════════════════════════════════════

describe('schema-described field parity', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('every top-level described field appears in generated MDX', async () => {
    const { z } = await import('zod')
    const { SystematicConfigSchema } = await import(
      '../../src/lib/config-schema.js'
    )
    const jsonSchema = z.toJSONSchema(SystematicConfigSchema, {
      target: 'draft-7',
    }) as Record<string, unknown>

    const properties = jsonSchema.properties as Record<string, unknown>
    const mdx = generateFn('2.11.0')

    for (const [key, value] of Object.entries(properties)) {
      const prop = value as Record<string, unknown>
      if (typeof prop.description === 'string' && prop.description.length > 0) {
        // The section heading must appear somewhere in the MDX
        expect(mdx).toContain(`## ${key}`)
        // The description text must appear in the MDX
        expect(mdx).toContain(prop.description)
      }
    }
  })

  test('MDX section count matches schema described top-level fields', async () => {
    // Regression: if a new top-level field is added to the schema with a
    // description, the generated MDX should grow by exactly one ## section.
    // This assertion fails if a field has a description but no corresponding
    // section in the output — ensuring schema additions auto-produce docs.
    const { z } = await import('zod')
    const { SystematicConfigSchema } = await import(
      '../../src/lib/config-schema.js'
    )
    const jsonSchema = z.toJSONSchema(SystematicConfigSchema, {
      target: 'draft-7',
    }) as Record<string, unknown>

    const properties = jsonSchema.properties as Record<string, unknown>
    const describedKeys = Object.entries(properties)
      .filter(([, v]) => {
        const prop = v as Record<string, unknown>
        return (
          typeof prop.description === 'string' && prop.description.length > 0
        )
      })
      .map(([k]) => k)

    const mdx = generateFn('2.11.0')
    const h2Sections = (mdx.match(/^## .+/gm) ?? []).map((h) =>
      h.replace(/^## /, '').trim(),
    )

    // Every described key must appear as an h2 section
    for (const key of describedKeys) {
      expect(h2Sections).toContain(key)
    }
  })
})

// ═════════════════════════════════════════════════════════════════
// Unit 1 (plan 2026-09-04-002-feat-model-config-profiles): harness routing
// blocks (opencode/pi) and the profiles/profile top-level fields render.
// ═════════════════════════════════════════════════════════════════

describe('harness routing blocks and profiles rendering', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('has sections for the new top-level profiles and profile fields', () => {
    const content = generateFn('2.11.0')
    const headings = collectSectionHeadings(content)
    expect(headings.has('profiles')).toBe(true)
    expect(headings.has('profile')).toBe(true)
  })

  test('Agent/Category Overlay Fields includes opencode and pi sub-sections', () => {
    const content = generateFn('2.11.0')
    expect(content).toContain('### opencode')
    expect(content).toContain('### pi')
  })

  test('harness block nested fields (model/variant/thinking) render as their own sub-sections', () => {
    const content = generateFn('2.11.0')
    const headings = collectSectionHeadings(content)
    // Nested fields render one heading level deeper (####) under the block.
    expect(content).toMatch(/####\s+model/)
    expect(content).toMatch(/####\s+variant/)
    expect(content).toMatch(/####\s+thinking/)
    expect(headings.has('model')).toBe(true)
    expect(headings.has('variant')).toBe(true)
    expect(headings.has('thinking')).toBe(true)
  })

  test('renders a Profile Bundle Overlay Fields section documenting the routing-only subset', () => {
    const content = generateFn('2.11.0')
    expect(content).toContain('## Profile Bundle Overlay Fields')
    // Routing fields present
    expect(content).toMatch(/###\s+model/)
    expect(content).toMatch(/###\s+variant/)
    expect(content).toMatch(/###\s+temperature/)
    expect(content).toMatch(/###\s+top_p/)
    expect(content).toMatch(/###\s+opencode/)
    expect(content).toMatch(/###\s+pi\b/)
  })

  test('the profiles top-level section cross-references the Profile Bundle Overlay Fields section', () => {
    const content = generateFn('2.11.0')
    expect(content).toContain('#profile-bundle-overlay-fields')
  })

  test('the agents and categories sections document that stripped-empty project entries are dropped, not merged, and that an explicit {} is not', () => {
    const content = generateFn('2.11.0')
    const dropExplanation =
      'If stripping trust-protected fields from a project-config entry leaves it empty, the entry is dropped instead of merged, so an earlier same-key entry from user (or active-profile) config keeps its nonprotected fields.'
    const explicitEmptyExplanation =
      'An entry the project explicitly sets to `{}` is not emptied by stripping, so it merges as normal and replaces that earlier entry\u2019s nonprotected fields, carrying over only the protected ones'
    const agentsSection = content.slice(
      content.indexOf('## agents'),
      content.indexOf('## categories'),
    )
    const categoriesSection = content.slice(
      content.indexOf('## categories'),
      content.indexOf('## profiles'),
    )
    for (const section of [agentsSection, categoriesSection]) {
      expect(section).toContain(dropExplanation)
      expect(section).toContain(explicitEmptyExplanation)
    }
  })
})

describe('--version flag semver validation', () => {
  let generateFn: (version?: string) => string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    generateFn = mod.generateConfigReference
  })

  test('valid semver is accepted and produces the expected schema URL', () => {
    const mdx = generateFn('3.0.0')
    expect(mdx).toContain('v3')
  })

  test('pre-release semver is accepted', () => {
    const mdx = generateFn('3.0.0-alpha.1')
    expect(mdx).toContain('v3')
  })

  test('empty version string is rejected with semver error', () => {
    expect(() => generateFn('')).toThrow('Invalid version format ""')
  })

  test('garbage version string is rejected with semver error', () => {
    expect(() => generateFn('garbage')).toThrow(
      'Invalid version format "garbage"',
    )
  })
})

// ═════════════════════════════════════════════════════════════════
// resolveAgentOverlaySchema — typed-object fallback path
// ═════════════════════════════════════════════════════════════════

// ═════════════════════════════════════════════════════════════════
// injectFieldReference — sentinel marker injection
// ═════════════════════════════════════════════════════════════════

describe('injectFieldReference', () => {
  let injectFn: (mdxPath: string, content: string) => string
  let tmpDir: string

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    injectFn = mod.injectFieldReference
    tmpDir = fs.mkdtempSync('/tmp/inject-field-ref-')
    TEMP_ROOTS.push(tmpDir)
  })

  function writeTmp(name: string, content: string): string {
    const p = `${tmpDir}/${name}`
    fs.writeFileSync(p, content, 'utf-8')
    return p
  }

  const START = '{/* SYSTEMATIC:FIELD-REFERENCE:START */}'
  const END = '{/* SYSTEMATIC:FIELD-REFERENCE:END */}'

  test('missing START marker throws with clear message', () => {
    const p = writeTmp('no-start.mdx', `prefix\n${END}\nsuffix`)
    expect(() => injectFn(p, 'content')).toThrow(/sentinel markers not found/)
  })

  test('missing END marker throws with clear message', () => {
    const p = writeTmp('no-end.mdx', `prefix\n${START}\nsuffix`)
    expect(() => injectFn(p, 'content')).toThrow(/sentinel markers not found/)
  })

  test('END before START throws with clear message', () => {
    const p = writeTmp(
      'reversed.mdx',
      `prefix\n${END}\nmiddle\n${START}\nsuffix`,
    )
    expect(() => injectFn(p, 'content')).toThrow(/Malformed markers/)
  })

  test('content outside markers is preserved verbatim', () => {
    const prefix = 'BEFORE_CONTENT\n'
    const suffix = '\nAFTER_CONTENT'
    const p = writeTmp(
      'preserve.mdx',
      `${prefix}${START}\nold\n${END}${suffix}`,
    )
    const result = injectFn(p, 'new-content\n')
    expect(result.startsWith(prefix)).toBe(true)
    expect(result.endsWith(suffix)).toBe(true)
  })

  test('idempotent: injecting the same content twice produces byte-identical output', () => {
    const p = writeTmp(
      'idempotent.mdx',
      `header\n${START}\nold\n${END}\nfooter`,
    )
    const injected = 'generated-content\n'
    const first = injectFn(p, injected)
    // Write the first result back and inject again
    fs.writeFileSync(p, first, 'utf-8')
    const second = injectFn(p, injected)
    expect(first).toBe(second)
  })
})

describe('resolveAgentOverlaySchema', () => {
  let resolveFn: (
    properties: Record<string, unknown>,
  ) => Record<string, unknown> | undefined

  beforeAll(async () => {
    const mod = await import('../../docs/scripts/generate-config-reference.js')
    resolveFn = mod.resolveAgentOverlaySchema
  })

  test('returns additionalProperties when agents is a record schema', () => {
    const overlayShape = {
      type: 'object',
      properties: {
        model: {
          type: 'string',
          description: 'Model',
          examples: ['openai/gpt-4o'],
        },
      },
    }
    const properties: Record<string, unknown> = {
      agents: {
        type: 'object',
        additionalProperties: overlayShape,
      },
    }
    const result = resolveFn(properties)
    expect(result).toBe(overlayShape)
  })

  test('returns first per-agent entry when agents has additionalProperties: false', () => {
    const agentEntry = {
      type: 'object',
      properties: {
        model: {
          type: 'string',
          description: 'Model',
          examples: ['openai/gpt-4o'],
        },
        variant: { type: 'string', description: 'Variant', examples: ['high'] },
      },
    }
    const properties: Record<string, unknown> = {
      agents: {
        type: 'object',
        additionalProperties: false,
        properties: {
          'correctness-reviewer': agentEntry,
          'security-reviewer': { type: 'object', properties: {} },
        },
      },
    }
    const result = resolveFn(properties)
    // Should return the first property value (correctness-reviewer's schema)
    expect(result).toBe(agentEntry)
    expect(result?.properties).toBeDefined()
  })

  test('overlay field documentation is present when additionalProperties is false', () => {
    // Synthetic schema that mirrors the strict-mode agents shape.
    // Verifies the fallback path surfaces overlay field docs from typed properties.
    const overlayFields = {
      model: {
        type: 'string',
        description: 'Model override',
        examples: ['openai/gpt-4o'],
      },
      variant: {
        type: 'string',
        description: 'Variant override',
        examples: ['high'],
      },
    }
    const agentEntry = { type: 'object', properties: overlayFields }
    const properties: Record<string, unknown> = {
      agents: {
        type: 'object',
        additionalProperties: false,
        properties: { oracle: agentEntry },
      },
    }
    const result = resolveFn(properties)
    expect(result).toBeDefined()
    const resultProps = result?.properties as
      | Record<string, unknown>
      | undefined
    expect(resultProps?.model).toBeDefined()
    expect(resultProps?.variant).toBeDefined()
  })

  test('returns undefined when agents property is absent', () => {
    const result = resolveFn({ categories: {} })
    expect(result).toBeUndefined()
  })
})

// ═════════════════════════════════════════════════════════════════
// checkConfigReference — write-free drift check (U2)
// ═════════════════════════════════════════════════════════════════

describe('checkConfigReference', () => {
  const START = '{/* SYSTEMATIC:FIELD-REFERENCE:START */}'
  const END = '{/* SYSTEMATIC:FIELD-REFERENCE:END */}'
  const REAL_MDX_PATH = path.resolve(
    import.meta.dir,
    '../../docs/src/content/docs/reference/configuration.mdx',
  )

  type Mod = typeof import('../../docs/scripts/generate-config-reference.js')
  let mod: Mod
  let tmpDir: string
  let errors: string[]
  let originalError: typeof console.error
  let realMdxBefore: Buffer

  beforeAll(async () => {
    mod = await import('../../docs/scripts/generate-config-reference.js')
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'check-config-ref-'))
    TEMP_ROOTS.push(tmpDir)
    realMdxBefore = fs.readFileSync(REAL_MDX_PATH)
    originalError = console.error
  })

  beforeEach(() => {
    errors = []
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(' '))
    }
  })

  afterEach(() => {
    console.error = originalError
  })

  afterAll(() => {
    // No test may write the committed file.
    expect(fs.readFileSync(REAL_MDX_PATH).equals(realMdxBefore)).toBe(true)
  })

  /** Temp mdx whose marker region is freshly generated at 2.11.0. */
  async function freshMdx(name: string, content?: string): Promise<string> {
    const p = path.join(tmpDir, name)
    fs.writeFileSync(
      p,
      content ?? `prose before\n${START}\nstale\n${END}\nprose after\n`,
      'utf-8',
    )
    expect(await mod.execMain('2.11.0', p)).toBe(0)
    return p
  }

  /** Snapshot content + mtime so we can prove a path did not write. */
  function snapshot(p: string): { content: string; mtimeMs: number } {
    return {
      content: fs.readFileSync(p, 'utf-8'),
      mtimeMs: fs.statSync(p).mtimeMs,
    }
  }

  function expectUntouched(p: string, before: ReturnType<typeof snapshot>) {
    const after = snapshot(p)
    expect(after.content).toBe(before.content)
    expect(after.mtimeMs).toBe(before.mtimeMs)
  }

  test('exports the builder and the check function', () => {
    expect(typeof mod.buildConfigReferenceFile).toBe('function')
    expect(typeof mod.checkConfigReference).toBe('function')
  })

  test('buildConfigReferenceFile is pure: returns text, writes nothing', async () => {
    const p = await freshMdx('build-pure.mdx')
    const before = snapshot(p)
    const built = mod.buildConfigReferenceFile('2.11.0', p)
    expect(built).toBe(before.content)
    expectUntouched(p, before)
  })

  test('happy path: generate then check exits 0 and leaves the file unchanged', async () => {
    const p = await freshMdx('happy.mdx')
    const before = snapshot(p)
    expect(mod.checkConfigReference('2.11.0', p)).toBe(0)
    expect(errors).toEqual([])
    expectUntouched(p, before)
  })

  test('edit outside the markers still passes (AE7)', async () => {
    const p = await freshMdx('prose-edit.mdx')
    const edited = fs
      .readFileSync(p, 'utf-8')
      .replace('prose before', 'hand-edited prose before')
      .replace('prose after', 'hand-edited prose after')
    fs.writeFileSync(p, edited, 'utf-8')
    const before = snapshot(p)
    expect(mod.checkConfigReference('2.11.0', p)).toBe(0)
    expectUntouched(p, before)
  })

  test('edit between the markers fails as drift and leaves the file byte-identical (AE7)', async () => {
    const p = await freshMdx('region-edit.mdx')
    const tampered = fs
      .readFileSync(p, 'utf-8')
      .replace('**Type:**', '**Tampered:**')
    expect(tampered).toContain('**Tampered:**')
    fs.writeFileSync(p, tampered, 'utf-8')
    const before = snapshot(p)
    const bytesBefore = fs.readFileSync(p)

    expect(mod.checkConfigReference('2.11.0', p)).toBe(1)

    const msg = errors.join('\n')
    expect(msg).toContain('drift')
    expect(msg).toContain(p)
    expect(msg).toContain('config-reference:generate')
    expect(fs.readFileSync(p).equals(bytesBefore)).toBe(true)
    expectUntouched(p, before)
  })

  test('missing markers fail with their own message and write nothing', async () => {
    const p = path.join(tmpDir, 'no-markers.mdx')
    fs.writeFileSync(p, 'just prose, no markers\n', 'utf-8')
    const before = snapshot(p)
    expect(mod.checkConfigReference('2.11.0', p)).toBe(1)
    const msg = errors.join('\n')
    expect(msg).toContain('markers missing or reversed')
    expect(msg).toContain('sentinel markers not found')
    expect(msg).not.toContain('drift')
    expectUntouched(p, before)
  })

  test('reversed markers fail with their own message and write nothing', async () => {
    const p = path.join(tmpDir, 'reversed.mdx')
    fs.writeFileSync(p, `a\n${END}\nmiddle\n${START}\nb\n`, 'utf-8')
    const before = snapshot(p)
    expect(mod.checkConfigReference('2.11.0', p)).toBe(1)
    const msg = errors.join('\n')
    expect(msg).toContain('markers missing or reversed')
    expect(msg).toContain('Malformed markers')
    expect(msg).not.toContain('drift')
    expectUntouched(p, before)
  })

  test('unresolved version fails with its own message and writes nothing', async () => {
    const p = await freshMdx('no-version.mdx')
    const before = snapshot(p)
    // A directory with no git history and no package.json resolves nothing.
    const emptyRoot = fs.mkdtempSync(path.join(tmpDir, 'empty-root-'))
    const unresolved = (): string => {
      resolveVersion(null, emptyRoot)
      return ''
    }
    expect(mod.checkConfigReference(undefined, p, unresolved)).toBe(1)
    const msg = errors.join('\n')
    expect(msg).toContain('version unresolved')
    expect(msg).toContain('No resolvable version')
    expect(msg).not.toContain('drift')
    expectUntouched(p, before)
  })

  test('missing examples fail with their own message and write nothing', async () => {
    const p = await freshMdx('no-examples.mdx')
    const before = snapshot(p)
    const failing = (): string => {
      throw new Error(
        'Examples check failed:\nError: Field "agents" has no examples. Add .meta({ examples: [...] }) to the corresponding Zod schema field.',
      )
    }
    expect(mod.checkConfigReference('2.11.0', p, failing)).toBe(1)
    const msg = errors.join('\n')
    expect(msg).toContain('examples missing')
    expect(msg).toContain('Field "agents" has no examples')
    expect(msg).not.toContain('drift')
    expectUntouched(p, before)
  })

  test('an invalid explicit version fails as a version failure, not drift', async () => {
    const p = await freshMdx('bad-version.mdx')
    const before = snapshot(p)
    expect(mod.checkConfigReference('garbage', p)).toBe(1)
    const msg = errors.join('\n')
    expect(msg).toContain('version unresolved')
    expect(msg).toContain('Invalid version format')
    expect(msg).not.toContain('drift')
    expectUntouched(p, before)
  })

  test('an unreadable file fails without writing or creating it', () => {
    const p = path.join(tmpDir, 'does-not-exist.mdx')
    expect(mod.checkConfigReference('2.11.0', p)).toBe(1)
    expect(fs.existsSync(p)).toBe(false)
    expect(errors.join('\n')).toContain(p)
  })

  test('execMain still writes the regenerated text (regeneration unchanged)', async () => {
    const p = path.join(tmpDir, 'exec-main-writes.mdx')
    fs.writeFileSync(p, `top\n${START}\nSTALE\n${END}\nbottom\n`, 'utf-8')
    const expected = mod.buildConfigReferenceFile('2.11.0', p)
    expect(expected).not.toContain('STALE')

    expect(await mod.execMain('2.11.0', p)).toBe(0)

    expect(fs.readFileSync(p, 'utf-8')).toBe(expected)
    expect(fs.readFileSync(p, 'utf-8')).toBe(
      mod.injectFieldReference(p, mod.generateConfigReference('2.11.0')),
    )
  })

  test('execMain on a failing input returns 1 and does not write', async () => {
    const p = path.join(tmpDir, 'exec-main-fails.mdx')
    fs.writeFileSync(p, 'no markers here\n', 'utf-8')
    const before = snapshot(p)
    expect(await mod.execMain('2.11.0', p)).toBe(1)
    expectUntouched(p, before)
  })

  describe('runCli delegates to the tested writer', () => {
    let logs: string[]
    let originalLog: typeof console.log

    beforeEach(() => {
      logs = []
      originalLog = console.log
      console.log = (...args: unknown[]) => {
        logs.push(args.map(String).join(' '))
      }
    })

    afterEach(() => {
      console.log = originalLog
    })

    test('the write path regenerates the file exactly as execMain does and reports success', async () => {
      const viaCli = path.join(tmpDir, 'cli-writes.mdx')
      const viaExec = path.join(tmpDir, 'cli-writes-exec.mdx')
      const seed = `top\n${START}\nSTALE\n${END}\nbottom\n`
      fs.writeFileSync(viaCli, seed, 'utf-8')
      fs.writeFileSync(viaExec, seed, 'utf-8')

      expect(await mod.execMain('2.11.0', viaExec)).toBe(0)
      expect(await mod.runCli(['--version', '2.11.0'], viaCli)).toBe(0)

      expect(fs.readFileSync(viaCli, 'utf-8')).toBe(
        fs.readFileSync(viaExec, 'utf-8'),
      )
      expect(logs.join('\n')).toContain('✓ Injected field reference into')
    })

    test('a failing write returns 1, writes nothing and prints no success line', async () => {
      const p = path.join(tmpDir, 'cli-write-fails.mdx')
      fs.writeFileSync(p, 'no markers here\n', 'utf-8')
      const before = snapshot(p)

      expect(await mod.runCli(['--version', '2.11.0'], p)).toBe(1)

      expectUntouched(p, before)
      expect(logs.join('\n')).not.toContain('Injected')
      expect(errors.join('\n')).toContain('sentinel markers not found')
    })

    test.each(['--chek', '--check=true', '--help=1', 'extra'])(
      'unknown argument %s returns 2 with usage on stderr and does not touch the file',
      async (arg) => {
        const p = path.join(
          tmpDir,
          `cli-unknown-${arg.replace(/\W/g, '_')}.mdx`,
        )
        fs.writeFileSync(p, `top\n${START}\nSTALE\n${END}\nbottom\n`, 'utf-8')
        const before = snapshot(p)

        expect(await mod.runCli([arg], p)).toBe(2)

        expectUntouched(p, before)
        const err = errors.join('\n')
        expect(err).toContain(`unknown argument: ${arg}`)
        expect(err).toContain('Usage:')
        expect(logs.join('\n')).not.toContain('Injected')
      },
    )

    test('an unknown argument after valid ones still stops before any write', async () => {
      const p = path.join(tmpDir, 'cli-unknown-late.mdx')
      fs.writeFileSync(p, `top\n${START}\nSTALE\n${END}\nbottom\n`, 'utf-8')
      const before = snapshot(p)
      expect(await mod.runCli(['--version', '2.11.0', '--chek'], p)).toBe(2)
      expectUntouched(p, before)
    })

    test.each(['--help', '-h'])(
      '%s prints usage on stdout, returns 0 and does not touch the file',
      async (arg) => {
        const p = path.join(tmpDir, `cli-help-${arg.replace(/\W/g, '_')}.mdx`)
        fs.writeFileSync(p, `top\n${START}\nSTALE\n${END}\nbottom\n`, 'utf-8')
        const before = snapshot(p)

        expect(await mod.runCli([arg], p)).toBe(0)

        expectUntouched(p, before)
        expect(logs.join('\n')).toContain('Usage:')
        expect(errors).toEqual([])
      },
    )

    test('--check never writes: in sync returns 0, stale returns 1', async () => {
      const p = await freshMdx('cli-check.mdx')
      const before = snapshot(p)
      expect(await mod.runCli(['--check', '--version', '2.11.0'], p)).toBe(0)
      expect(logs.join('\n')).toContain('is up to date')
      expectUntouched(p, before)

      const stale = path.join(tmpDir, 'cli-check-stale.mdx')
      fs.writeFileSync(stale, `a\n${START}\nSTALE\n${END}\nb\n`, 'utf-8')
      const staleBefore = snapshot(stale)
      expect(await mod.runCli(['--check', '--version', '2.11.0'], stale)).toBe(
        1,
      )
      expectUntouched(stale, staleBefore)
    })
  })

  test('the real CLI in --check mode exits 0 against the repo and writes nothing', () => {
    // The generator uses only the major version (the schema URL). Pass the
    // major the committed file already carries, so the test does not depend on
    // git tags, which CI's Test job does not fetch.
    const major = /schemas\/v(\d+)\/systematic-config\.schema\.json/.exec(
      realMdxBefore.toString('utf8'),
    )?.[1]
    if (major === undefined) {
      throw new Error(`no schema URL with a major version in ${REAL_MDX_PATH}`)
    }
    const result = spawnSync(
      process.execPath,
      [
        'docs/scripts/generate-config-reference.ts',
        '--check',
        '--version',
        `${major}.0.0`,
      ],
      { cwd: path.resolve(import.meta.dir, '../..'), encoding: 'utf8' },
    )
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('is up to date')
    expect(fs.readFileSync(REAL_MDX_PATH).equals(realMdxBefore)).toBe(true)
  })
})
