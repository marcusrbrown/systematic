import { afterAll, beforeAll, describe, expect, test } from 'bun:test'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  __dirname,
  seedBundledFilesystem,
  writeFile,
  writePackageJson,
  writeSchemaFile,
} from '../helpers/generate-config-schema-shared.js'

const TEMP_ROOTS: string[] = []

function makeTempRepo(): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gen-config-schema-'))
  TEMP_ROOTS.push(tmp)
  return tmp
}

afterAll(() => {
  for (const root of TEMP_ROOTS) {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

// ═════════════════════════════════════════════════════════════════
// Import / module resolution (TDD first check)
// ═════════════════════════════════════════════════════════════════

describe('module resolution', () => {
  test('imports from the generator script', async () => {
    // This test verifies the module can be resolved.
    // It should fail with "module not found" until the generator exists.
    const mod = await import('../../scripts/generate-config-schema.js')
    expect(mod).toBeDefined()
    expect(typeof mod.generateSchemaContent).toBe('function')
    expect(typeof mod.resolveVersion).toBe('function')
    expect(typeof mod.normalizeForCompare).toBe('function')
    expect(typeof mod.checkSchemaFiles).toBe('function')
    expect(typeof mod.SCHEMA_ID_TEMPLATE).toBe('string')
  })
})

// ═════════════════════════════════════════════════════════════════
// resolveVersion — unit tests
// ═════════════════════════════════════════════════════════════════

describe('resolveVersion', () => {
  // These tests import from the generator dynamically after
  // verifying it exists.

  let resolveVersionFn: (explicit: string | null, rootDir?: string) => string

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    resolveVersionFn = mod.resolveVersion
  })

  test('explicit --version flag is used as-is', () => {
    const tmp = makeTempRepo()
    writePackageJson(tmp, '0.0.0-semantic-release') // ignored due to explicit flag
    const result = resolveVersionFn('3.0.0', tmp)
    expect(result).toBe('3.0.0')
  })

  test('explicit --version with prerelease', () => {
    const tmp = makeTempRepo()
    writePackageJson(tmp, '0.0.0-semantic-release')
    const result = resolveVersionFn('3.0.0-rc.1', tmp)
    expect(result).toBe('3.0.0-rc.1')
  })

  test('explicit --version overrides everything', () => {
    const tmp = makeTempRepo()
    // Set up a valid package.json that should be ignored
    writePackageJson(tmp, '1.2.3')
    const result = resolveVersionFn('99.99.99', tmp)
    expect(result).toBe('99.99.99')
  })

  test('rejects invalid explicit version', () => {
    expect(() => resolveVersionFn('not-semver', '/tmp')).toThrow(
      /Invalid version format/,
    )
  })

  test('rejects explicit version with wrong format', () => {
    expect(() => resolveVersionFn('1.2', '/tmp')).toThrow(
      /Invalid version format/,
    )
  })
})

// ═════════════════════════════════════════════════════════════════
// Integration: generate+write all three files
// ═════════════════════════════════════════════════════════════════

describe('generateAndWrite — three-file output', () => {
  let generateAndWriteFn: (
    content: string,
    version: string,
    rootDir: string,
  ) => string[]

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    generateAndWriteFn = mod.generateAndWrite
  })

  test('writes three files that are byte-identical', () => {
    const tmp = makeTempRepo()
    const version = '3.0.0'
    const content = JSON.stringify({ test: true })

    const paths = generateAndWriteFn(content, version, tmp)

    // Verify three paths are returned
    expect(paths).toHaveLength(3)

    // All three files exist
    for (const p of paths) {
      expect(fs.existsSync(p)).toBe(true)
    }

    // All three are byte-identical
    const contents = paths.map((p) => fs.readFileSync(p, 'utf-8'))
    expect(contents[0]).toBe(contents[1])
    expect(contents[1]).toBe(contents[2])
  })

  test('writes to v3/, latest/, and dist/schemas/', () => {
    const tmp = makeTempRepo()
    const version = '3.0.0'
    const content = JSON.stringify({ version: 3 })

    const paths = generateAndWriteFn(content, version, tmp)
    const relPaths = paths.map((p) => path.relative(tmp, p))

    // Find the three expected paths
    const v3Path = relPaths.find(
      (p) => p.includes('schemas/v3/') && !p.includes('latest'),
    )
    const latestPath = relPaths.find((p) => p.includes('schemas/latest/'))
    const distPath = relPaths.find(
      (p) => p.startsWith('dist/') && p.includes('schemas/'),
    )

    expect(v3Path).toBeDefined()
    expect(latestPath).toBeDefined()
    expect(distPath).toBeDefined()

    if (!v3Path || !latestPath || !distPath) {
      throw new Error('Expected three schema target paths to be defined')
    }
    const v3Content = fs.readFileSync(path.join(tmp, v3Path), 'utf-8')
    const latestContent = fs.readFileSync(path.join(tmp, latestPath), 'utf-8')
    const distContent = fs.readFileSync(path.join(tmp, distPath), 'utf-8')

    expect(v3Content).toBe(latestContent)
    expect(latestContent).toBe(distContent)
  })

  test('generates v2/ directory for version 2.11.0', () => {
    const tmp = makeTempRepo()
    const version = '2.11.0'
    const content = JSON.stringify({ version: 2 })

    const paths = generateAndWriteFn(content, version, tmp)
    const relPaths = paths.map((p) => path.relative(tmp, p))

    expect(relPaths.some((p) => p.includes('schemas/v2/'))).toBe(true)
    expect(relPaths.some((p) => p.includes('schemas/latest/'))).toBe(true)
  })

  test('major bump: v3/ written, v2/ stays intact, latest/ updated', () => {
    const tmp = makeTempRepo()

    // Simulate existing v2/ schema
    const v2Id =
      'https://fro.bot/systematic/schemas/v2/systematic-config.schema.json'
    writeSchemaFile(
      tmp,
      'docs/public/schemas/v2/systematic-config.schema.json',
      JSON.stringify({ $id: v2Id }),
    )

    // Write v3
    const content = JSON.stringify({ version: 3 })
    generateAndWriteFn(content, '3.0.0', tmp)

    // v2 still intact
    const v2Content = fs.readFileSync(
      path.join(tmp, 'docs/public/schemas/v2/systematic-config.schema.json'),
      'utf-8',
    )
    expect(JSON.parse(v2Content)).toEqual({ $id: v2Id })

    // v3 written
    const v3Content = fs.readFileSync(
      path.join(tmp, 'docs/public/schemas/v3/systematic-config.schema.json'),
      'utf-8',
    )
    expect(JSON.parse(v3Content)).toEqual({ version: 3 })

    // latest/ now points to v3 content
    const latestContent = fs.readFileSync(
      path.join(
        tmp,
        'docs/public/schemas/latest/systematic-config.schema.json',
      ),
      'utf-8',
    )
    expect(JSON.parse(latestContent)).toEqual({ version: 3 })
  })

  test('second run is a no-op (byte-identical output)', () => {
    const tmp = makeTempRepo()
    const version = '3.0.0'
    const content = JSON.stringify({ stable: true })

    const firstPaths = generateAndWriteFn(content, version, tmp)
    const firstMtimes = firstPaths.map((p) => fs.statSync(p).mtimeMs)

    const secondPaths = generateAndWriteFn(content, version, tmp)
    const secondMtimes = secondPaths.map((p) => fs.statSync(p).mtimeMs)

    // mtimes should be identical (files weren't re-written)
    for (let i = 0; i < firstMtimes.length; i++) {
      expect(secondMtimes[i]).toBe(firstMtimes[i])
    }
  })
})

// ═════════════════════════════════════════════════════════════════
// normalizeForCompare — utility tests
// ═════════════════════════════════════════════════════════════════

describe('normalizeForCompare', () => {
  let normalizeForCompareFn: (content: string) => string

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    normalizeForCompareFn = mod.normalizeForCompare
  })

  test('strips trailing whitespace and newlines', () => {
    expect(normalizeForCompareFn('  foo\n\n  ')).toBe('  foo')
    expect(normalizeForCompareFn('{"a":1}\n')).toBe('{"a":1}')
  })

  test('normalizes CRLF to LF', () => {
    expect(normalizeForCompareFn('a\r\nb\r\n')).toBe('a\nb')
  })

  test('preserves content with no trailing whitespace', () => {
    expect(normalizeForCompareFn('hello world')).toBe('hello world')
  })
})

// ═════════════════════════════════════════════════════════════════
// checkSchemaFiles — drift detection
// ═════════════════════════════════════════════════════════════════

describe('checkSchemaFiles — drift detection', () => {
  let checkSchemaFilesFn: (
    rootDir: string,
    explicitVersion?: string | null,
  ) => { ok: boolean; message: string }

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    checkSchemaFilesFn = mod.checkSchemaFiles
  })

  test('detects missing files — returns !ok with message', () => {
    const tmp = makeTempRepo()
    writePackageJson(tmp, '3.0.0')

    // Don't write anything, just check
    const result = checkSchemaFilesFn(tmp, '3.0.0')
    expect(result.ok).toBe(false)
    expect(result.message).toMatch(/not found|does not exist/i)
  })
})

describe('discoverBundledNames — filesystem walk', () => {
  let discoverFn: (rootDir: string) => { agents: string[]; skills: string[] }

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    discoverFn = mod.discoverBundledNames
  })

  test('walks the agents directory and returns sorted bundled agent names', () => {
    const tmp = makeTempRepo()
    seedBundledFilesystem(
      tmp,
      [
        { category: 'review', name: 'correctness-reviewer' },
        { category: 'design', name: 'designer' },
        { category: 'review', name: 'security-reviewer' },
      ],
      [],
    )
    const { agents } = discoverFn(tmp)
    expect(agents).toEqual([
      'correctness-reviewer',
      'designer',
      'security-reviewer',
    ])
  })

  test('walks the skills directory and returns sorted bundled skill names', () => {
    const tmp = makeTempRepo()
    seedBundledFilesystem(tmp, [], ['ce:plan', 'ce:review', 'ce:work'])
    const { skills } = discoverFn(tmp)
    expect(skills).toEqual(['ce:plan', 'ce:review', 'ce:work'])
  })

  test('returns empty arrays when directories are empty', () => {
    const tmp = makeTempRepo()
    fs.mkdirSync(path.join(tmp, 'agents'), { recursive: true })
    fs.mkdirSync(path.join(tmp, 'skills'), { recursive: true })
    const { agents, skills } = discoverFn(tmp)
    expect(agents).toEqual([])
    expect(skills).toEqual([])
  })

  test('returns empty arrays when directories are absent (no agents/ or skills/)', () => {
    const tmp = makeTempRepo()
    const { agents, skills } = discoverFn(tmp)
    expect(agents).toEqual([])
    expect(skills).toEqual([])
  })

  test('discovers agents in real repo and returns at least 37 names', () => {
    // Smoke check against the actual project layout — should never go below 37.
    const projectRoot = path.resolve(__dirname, '../..')
    const { agents, skills } = discoverFn(projectRoot)
    expect(agents.length).toBeGreaterThanOrEqual(37)
    expect(skills.length).toBeGreaterThanOrEqual(31)
  })
})

// ═════════════════════════════════════════════════════════════════
// generateBundledNamesContent — TS emission + sanity check
// ═════════════════════════════════════════════════════════════════

describe('generateBundledNamesContent — sanity check + emission', () => {
  let generateFn: (
    agents: string[],
    skills: string[],
    options?: {
      previousAgentCount?: number
      previousSkillCount?: number
      allowShrink?: boolean
    },
  ) => string

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    generateFn = mod.generateBundledNamesContent
  })

  test('aborts when discovered agents is empty', () => {
    expect(() => generateFn([], ['skill-a'])).toThrow(/empty/i)
  })

  test('aborts when discovered skills is empty', () => {
    expect(() => generateFn(['agent-a'], [])).toThrow(/empty/i)
  })

  test('aborts when agent count shrinks from previous committed count', () => {
    expect(() =>
      generateFn(['agent-a'], ['skill-a', 'skill-b'], {
        previousAgentCount: 5,
        previousSkillCount: 2,
      }),
    ).toThrow(/shrink|allow-shrink/i)
  })

  test('aborts when skill count shrinks from previous committed count', () => {
    expect(() =>
      generateFn(['agent-a', 'agent-b'], ['skill-a'], {
        previousAgentCount: 2,
        previousSkillCount: 5,
      }),
    ).toThrow(/shrink|allow-shrink/i)
  })

  test('partial-discovery (significantly reduced count) is caught by shrink check', () => {
    // Simulates filesystem-permission failure, truncated walk, or symlink issue
    // that returns only some of the expected names.
    expect(() =>
      generateFn(
        ['agent-a', 'agent-b'], // discovered: 2
        ['skill-a', 'skill-b'],
        { previousAgentCount: 51, previousSkillCount: 45 }, // expected: 51 + 45
      ),
    ).toThrow(/shrink|allow-shrink/i)
  })

  test('first-run exemption still rejects empty discovery', () => {
    // Even on first run, an empty set is a real generator bug, not "no previous baseline".
    expect(() => generateFn([], [])).toThrow(/empty/i)
  })
})

// readCommittedBundledNamesCounts — regression guard for quote-agnostic regex
// The countEntries regex must match Biome-formatted double-quoted entries.
// A single-quote-only regex returns 0 for every entry, making the shrink
// guard silently dead (every run looks like a first-run with no baseline).
describe('readCommittedBundledNamesCounts — double-quoted entry parsing', () => {
  let readCommittedFn: (rootDir: string) => {
    previousAgentCount?: number
    previousSkillCount?: number
  }

  beforeAll(async () => {
    const mod = await import('../../scripts/generate-config-schema.js')
    readCommittedFn = mod.readCommittedBundledNamesCounts
  })

  test('counts double-quoted entries (Biome output format) correctly', () => {
    const tmp = makeTempRepo()
    // Write a fake bundled-names.ts with double-quoted entries — the format
    // Biome actually emits. A single-quote-only regex would return 0 here.
    writeFile(
      tmp,
      'src/lib/bundled-names.ts',
      [
        'export const BUNDLED_AGENT_NAMES = [',
        '  "agent-a",',
        '  "agent-b",',
        '  "agent-c",',
        '] as const',
        '',
        'export const BUNDLED_SKILL_NAMES = [',
        '  "skill-x",',
        '  "skill-y",',
        '] as const',
      ].join('\n'),
    )

    const result = readCommittedFn(tmp)
    expect(result.previousAgentCount).toBe(3)
    expect(result.previousSkillCount).toBe(2)
  })
})

describe('createSystematicConfigSchema — generator integration', () => {
  // Verifies that the factory correctly reflects custom name sets, which is the
  // property that makes the cache-bust workaround unnecessary: the generator
  // passes fresh discovery results directly to the factory rather than relying
  // on a re-imported module to pick up a freshly written bundled-names.ts.
  test('factory schema accepts only the names passed to it, not the committed bundled set', async () => {
    const { createSystematicConfigSchema } = await import(
      '../../src/lib/config-schema.js'
    )
    const customSchema = createSystematicConfigSchema({
      agentNames: ['custom-agent'],
      qualifiedAgentIds: ['custom/custom-agent'],
      skillNames: ['custom-skill'],
    })
    // Custom names are accepted
    expect(
      customSchema.safeParse({ agents: { 'custom-agent': {} } }).success,
    ).toBe(true)
    expect(
      customSchema.safeParse({ disabled_skills: ['custom-skill'] }).success,
    ).toBe(true)
    // Committed bundled names are rejected (they're not in this factory call)
    expect(
      customSchema.safeParse({ agents: { 'correctness-reviewer': {} } })
        .success,
    ).toBe(false)
    expect(
      customSchema.safeParse({ disabled_skills: ['ce:plan'] }).success,
    ).toBe(false)
  })
})
