import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildHookFacts,
  buildSourceInventory,
  flattenAgents,
} from '../../scripts/build-claude-code-plugin.js'
import {
  buildAgentCatalog,
  resolveToolAllowlist,
} from '../../src/lib/agent-resolver.js'
import {
  findAgentsInDir,
  findPortableAgentsInDir,
} from '../../src/lib/agents.js'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import { CURATED_PERSONAS } from '../../src/lib/pi-subagents-personas.js'
import {
  finalDeniesFor,
  readOnlyPolicyOf,
} from '../../src/lib/read-only-policy.js'

const AGENTS_DIR = fileURLToPath(new URL('../../agents', import.meta.url))
const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url))
const CATEGORY_DIR = path.join(AGENTS_DIR, 'orchestration')

const READ_ONLY_ROLES: string[] = ['explorer', 'oracle', 'councillor']
const WRITING_ROLES: string[] = ['designer', 'fixer']
const ROLES = [...READ_ONLY_ROLES, ...WRITING_ROLES]

/** Longest prompt body a role may carry. These are role cards, not manuals. */
const MAX_PROMPT_CHARS = 3500

interface RoleFile {
  data: Record<string, unknown>
  body: string
}

function readRole(name: string): RoleFile {
  const content = fs.readFileSync(path.join(CATEGORY_DIR, `${name}.md`), 'utf8')
  const parsed = parseFrontmatter(content)
  expect(parsed.parseError).toBe(false)
  return { data: parsed.data, body: parsed.body }
}

function permissionOf(data: Record<string, unknown>): Record<string, unknown> {
  const { permission } = data
  return typeof permission === 'object' && permission !== null
    ? (permission as Record<string, unknown>)
    : {}
}

describe('the orchestration role files', () => {
  test('the category holds the five roles and the orchestrator', () => {
    const files = fs
      .readdirSync(CATEGORY_DIR)
      .filter((file) => file.endsWith('.md'))
      .map((file) => file.replace(/\.md$/, ''))
      .sort()
    expect(files).toEqual([...ROLES, 'orchestrator'].sort())
  })

  test('the orchestrator is the one primary file in the category', () => {
    const modes = fs
      .readdirSync(CATEGORY_DIR)
      .filter((file) => file.endsWith('.md'))
      .map((file) => [
        file.replace(/\.md$/, ''),
        parseFrontmatter(fs.readFileSync(path.join(CATEGORY_DIR, file), 'utf8'))
          .data.mode,
      ])
    expect(modes.filter(([, mode]) => mode === 'primary')).toEqual([
      ['orchestrator', 'primary'],
    ])
  })

  test('Pi and Claude Code never list the orchestrator, and still list the five roles', () => {
    const pi = buildAgentCatalog(AGENTS_DIR).map((entry) => entry.key)
    expect(pi).not.toContain('orchestrator')
    for (const role of ROLES) expect(pi).toContain(role)

    const claude = flattenAgents(PROJECT_ROOT).map((agent) => agent.stem)
    expect(claude).not.toContain('orchestrator')
    for (const role of ROLES) expect(claude).toContain(role)
    const inventory = buildSourceInventory(PROJECT_ROOT)
    expect(inventory.agentStems.has('orchestrator')).toBe(false)
    expect(inventory.agentStems.has('oracle')).toBe(true)
  })

  test('the Claude Code hook facts count the roles and not the orchestrator', () => {
    const subagents = findPortableAgentsInDir(AGENTS_DIR).length
    expect(subagents).toBe(findAgentsInDir(AGENTS_DIR).length - 1)
    expect(buildHookFacts(PROJECT_ROOT)).toContain(`${subagents} subagents`)
  })

  test('the Pi package agent output never holds the orchestrator', () => {
    const personas = CURATED_PERSONAS.map((entry) => entry.relPath)
    expect(personas.some((file) => file.includes('orchestrator'))).toBe(false)
  })

  test('a primary agent anywhere is left out of the Pi catalog, not only this one', () => {
    const root = fs.mkdtempSync(
      path.join(
        fs.realpathSync(process.env.TMPDIR ?? '/tmp'),
        'primary-sentinel-',
      ),
    )
    try {
      const dir = path.join(root, 'review')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'boss.md'),
        '---\nname: boss\ndescription: boss\nmode: primary\ntools: Read, Grep, Glob\n---\nbody text\n',
      )
      fs.writeFileSync(
        path.join(dir, 'peer.md'),
        '---\nname: peer\ndescription: peer\nmode: subagent\ntools: Read, Grep, Glob\n---\nbody text\n',
      )
      expect(buildAgentCatalog(root).map((entry) => entry.key)).toEqual([
        'peer',
      ])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  describe.each(ROLES)('%s', (name) => {
    test('is a model-free subagent with an explicit temperature', () => {
      const { data } = readRole(name)
      expect(data.name).toBe(name)
      expect(data.mode).toBe('subagent')
      expect(typeof data.temperature).toBe('number')
      for (const field of ['model', 'variant', 'steps', 'disable']) {
        expect(data).not.toHaveProperty(field)
      }
      expect(typeof data.description).toBe('string')
    })

    test('denies dispatch and ships no wildcard deny', () => {
      const permission = permissionOf(readRole(name).data)
      expect(permission.task).toBe('deny')
      expect(permission).not.toHaveProperty('*')
    })

    test('keeps a short prompt that names its boundary', () => {
      const { body } = readRole(name)
      expect(body.trim().length).toBeGreaterThan(200)
      expect(body.length).toBeLessThanOrEqual(MAX_PROMPT_CHARS)
    })

    test('does not reach for the bootstrap or a skill index', () => {
      const { body } = readRole(name)
      expect(body).not.toMatch(/load (it|the skill|using-systematic)/i)
      expect(body).not.toContain('using-systematic')
    })

    test('stays out of the curated Pi personas', () => {
      const curated = CURATED_PERSONAS.map((entry) => JSON.stringify(entry))
      expect(curated.some((entry) => entry.includes(`"${name}"`))).toBe(false)
    })

    test('declares tools that Pi accepts', () => {
      const { data } = readRole(name)
      expect(typeof data.tools).toBe('string')
      expect(() => resolveToolAllowlist(data.tools as string)).not.toThrow()
    })
  })

  describe.each(READ_ONLY_ROLES)('read-only role %s', (name) => {
    test('denies edit and shell explicitly', () => {
      const permission = permissionOf(readRole(name).data)
      expect(permission.edit).toBe('deny')
      expect(permission.bash).toBe('deny')
    })

    test('lists only Read, Grep and Glob for Pi and Claude Code', () => {
      const tools = String(readRole(name).data.tools)
        .split(',')
        .map((tool) => tool.trim())
      expect(tools).toEqual(['Read', 'Grep', 'Glob'])
    })

    test('the frontmatter denies are exactly what the shared policy denies', () => {
      const policy = readOnlyPolicyOf(name, {
        orchestration: { enabled: true },
      })
      if (policy === undefined) throw new Error('no policy')
      const permission = permissionOf(readRole(name).data)
      for (const tool of finalDeniesFor(policy)) {
        expect(permission[tool]).toBe('deny')
      }
    })

    test('names no write tool and no dispatch tool', () => {
      const { data } = readRole(name)
      const tools = String(data.tools)
      for (const forbidden of ['Bash', 'Edit', 'Write', 'Task']) {
        expect(tools).not.toContain(forbidden)
      }
    })
  })

  describe.each(WRITING_ROLES)('writing role %s', (name) => {
    test('may write: Pi tools include Edit, Write and Bash, and OpenCode edit and shell are not denied', () => {
      const { data } = readRole(name)
      const tools = String(data.tools)
        .split(',')
        .map((tool) => tool.trim())
      for (const tool of ['Read', 'Grep', 'Glob', 'Bash', 'Edit', 'Write']) {
        expect(tools).toContain(tool)
      }
      expect(tools).not.toContain('Task')
      const permission = permissionOf(data)
      expect(permission.edit).not.toBe('deny')
      expect(permission.bash).not.toBe('deny')
    })

    test('is not in the read-only policy', () => {
      expect(
        readOnlyPolicyOf(name, { orchestration: { enabled: true } }),
      ).toBeUndefined()
    })
  })

  test('the designer says plainly when it has no visual input', () => {
    expect(readRole('designer').body).toMatch(/cannot see|can't see|no visual/i)
  })

  test('the fixer takes an ad hoc brief and cannot dispatch', () => {
    const { body } = readRole('fixer')
    expect(body).toMatch(/brief/i)
    expect(body).toMatch(
      /do not (start|dispatch|delegate)|never (start|dispatch|delegate)/i,
    )
  })

  test('the councillor returns a structured verdict with stance, reasoning and uncertainty', () => {
    const { body } = readRole('councillor')
    for (const field of ['stance', 'reasoning', 'uncertainty']) {
      expect(body.toLowerCase()).toContain(field)
    }
  })

  test('no role copies Slim: none names Slim or its tool names', () => {
    for (const name of ROLES) {
      expect(readRole(name).body).not.toMatch(/\bslim\b|oh-my-opencode/i)
    }
  })

  test('the Pi catalog still builds with the roles in it, and lists all five', () => {
    const catalog = buildAgentCatalog(AGENTS_DIR)
    const keys = catalog.map((entry) => entry.key)
    for (const name of ROLES) expect(keys).toContain(name)
  })

  test('a role whose tools line names a tool outside the Pi set fails the catalog', () => {
    const root = fs.mkdtempSync(
      path.join(
        fs.realpathSync(process.env.TMPDIR ?? '/tmp'),
        'role-sentinel-',
      ),
    )
    try {
      const dir = path.join(root, 'orchestration')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(
        path.join(dir, 'probe.md'),
        '---\nname: probe\ndescription: probe\nmode: subagent\ntools: Read, WebFetch\n---\nbody\n',
      )
      expect(() => buildAgentCatalog(root)).toThrow(/WebFetch/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
