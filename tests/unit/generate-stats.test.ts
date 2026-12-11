import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  generateStats,
  serializeStats,
} from '../../docs/scripts/generate-stats.js'

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'generate-stats-'))
}

function setupFixtureTree(
  rootDir: string,
  opts: {
    skills?: string[]
    agents?: Record<string, string[]>
    /** Extra non-agent files, written as agents/<category>/<name>. */
    agentDocs?: Record<string, string[]>
    version?: string
  },
): void {
  const { skills = [], agents = {}, agentDocs = {}, version = '1.0.0' } = opts

  // Create skills/<name>/SKILL.md
  for (const skill of skills) {
    const skillDir = path.join(rootDir, 'skills', skill)
    fs.mkdirSync(skillDir, { recursive: true })
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `# ${skill}\n\nA skill.\n`,
    )
  }

  // Create agents/<category>/<name>.md
  for (const [category, names] of Object.entries(agents)) {
    const catDir = path.join(rootDir, 'agents', category)
    fs.mkdirSync(catDir, { recursive: true })
    for (const name of names) {
      fs.writeFileSync(path.join(catDir, `${name}.md`), `# ${name}\n`)
    }
  }

  for (const [category, names] of Object.entries(agentDocs)) {
    const catDir = path.join(rootDir, 'agents', category)
    fs.mkdirSync(catDir, { recursive: true })
    for (const name of names) {
      fs.writeFileSync(path.join(catDir, name), `# ${name}\n`)
    }
  }

  // Create package.json
  fs.writeFileSync(
    path.join(rootDir, 'package.json'),
    `${JSON.stringify({ name: 'test-pkg', version }, null, 2)}\n`,
  )
}

describe('generateStats', () => {
  let tmpDir: string

  beforeEach(() => {
    tmpDir = makeTempDir()
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('happy path: emits correct counts from a fixture tree', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan', 'ce-brainstorm', 'git-commit'],
      agents: {
        review: ['correctness-reviewer', 'adversarial-reviewer'],
        docs: ['document-reviewer'],
      },
      version: '2.24.0',
    })

    const stats = generateStats(tmpDir)

    expect(stats.skills).toBe(3)
    expect(stats.agents).toBe(3)
    expect(stats.components).toBe(6)
    expect(stats.version).toBe('2.24.0')
  })

  it('components is skills plus agents when the counts differ', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan', 'ce-brainstorm', 'git-commit', 'git-worktree'],
      agents: { review: ['correctness-reviewer'] },
    })

    const stats = generateStats(tmpDir)

    expect(stats.skills).toBe(4)
    expect(stats.agents).toBe(1)
    expect(stats.components).toBe(5)
  })

  it('does not count README.md files under agents/ as agents', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan'],
      agents: {
        review: ['correctness-reviewer', 'adversarial-reviewer'],
        docs: ['document-reviewer'],
      },
      agentDocs: { review: ['README.md'], docs: ['readme.md'] },
    })

    const stats = generateStats(tmpDir)

    expect(stats.agents).toBe(3)
    expect(stats.components).toBe(4)
  })

  it('counts what runtime discovery registers: nested skills in, agents past the depth limit out', () => {
    // findSkillsInDir (maxDepth 3) takes any directory with a SKILL.md, so
    // skills/group/nested-skill counts. findAgentsInDir (maxDepth 2) reads
    // files at depth 0-2: agents/review/sub/at-limit.md counts and
    // agents/review/sub/deeper/too-deep.md does not.
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan', 'group/nested-skill'],
      agents: {
        review: ['correctness-reviewer'],
        'review/sub': ['at-limit'],
        'review/sub/deeper': ['too-deep'],
      },
    })

    const stats = generateStats(tmpDir)

    expect(stats.skills).toBe(2)
    expect(stats.agents).toBe(2)
    expect(stats.components).toBe(4)
  })

  it('reads version from package.json, not hardcoded', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-review'],
      agents: { review: ['consistency-reviewer'] },
      version: '7.13.42',
    })

    const stats = generateStats(tmpDir)

    expect(stats.version).toBe('7.13.42')
  })

  it('real semver in package.json is used directly; git resolver is not consulted', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan'],
      agents: { review: ['correctness-reviewer'] },
      version: '3.1.4',
    })
    const gitResolver = (): string | null => {
      throw new Error('git resolver must not be called for a real semver')
    }

    const stats = generateStats(tmpDir, gitResolver)

    expect(stats.version).toBe('3.1.4')
  })

  it('semantic-release placeholder + git resolver returns tag → version is stripped tag', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan'],
      agents: { review: ['correctness-reviewer'] },
      version: '0.0.0-semantic-release',
    })
    const gitResolver = (): string | null => 'v2.24.0'

    const stats = generateStats(tmpDir, gitResolver)

    expect(stats.version).toBe('2.24.0')
  })

  it('placeholder + git resolver returns null → version is "unreleased", no throw', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan'],
      agents: { review: ['correctness-reviewer'] },
      version: '0.0.0-semantic-release',
    })
    const gitResolver = (): string | null => null

    const stats = generateStats(tmpDir, gitResolver)

    expect(stats.version).toBe('unreleased')
  })

  it('counts from the skills and agents directories alone', () => {
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan'],
      agents: { review: ['correctness-reviewer'] },
      version: '1.0.0',
    })

    expect(generateStats(tmpDir)).toEqual({
      skills: 1,
      agents: 1,
      components: 2,
      version: '1.0.0',
    })
  })

  it('idempotence: running twice produces byte-identical output', () => {
    const outputPath = path.join(tmpDir, 'stats.json')
    setupFixtureTree(tmpDir, {
      skills: ['ce-plan', 'git-worktree'],
      agents: {
        review: ['correctness-reviewer'],
        design: ['ux-reviewer'],
      },
      version: '2.24.0',
    })

    const stats1 = generateStats(tmpDir)
    const json1 = serializeStats(stats1)
    fs.writeFileSync(outputPath, json1)

    const stats2 = generateStats(tmpDir)
    const json2 = serializeStats(stats2)

    expect(json2).toBe(json1)
  })
})
