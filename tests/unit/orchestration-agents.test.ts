import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Config } from '@opencode-ai/sdk'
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
import { createConfigHandler } from '../../src/lib/config-handler.js'
import { parseFrontmatter } from '../../src/lib/frontmatter.js'
import { CURATED_PERSONAS } from '../../src/lib/pi-subagents-personas.js'
import {
  finalDeniesFor,
  readOnlyPolicyOf,
} from '../../src/lib/read-only-policy.js'

const AGENTS_DIR = fileURLToPath(new URL('../../agents', import.meta.url))
const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url))

const READ_ONLY_ROLES: string[] = ['councillor']
/** The roles that may run commands but never dispatch: a scout that may write, an advisor that may not edit. */
const SCOUT_ROLES: string[] = ['explorer', 'oracle']
const WRITING_ROLES: string[] = ['designer', 'fixer']
const ROLES = [...READ_ONLY_ROLES, ...SCOUT_ROLES, ...WRITING_ROLES]

/** Each role ships in the category of its kind, beside the agents it resembles. */
const ROLE_FILES: Readonly<Record<string, string>> = {
  explorer: 'research/explorer.md',
  oracle: 'review/oracle.md',
  councillor: 'review/councillor.md',
  designer: 'design/designer.md',
  fixer: 'workflow/fixer.md',
  orchestrator: 'workflow/orchestrator.md',
}

/** The roles whose frontmatter carries the review deny block plus a written `bash: deny`. */
const REVIEW_BLOCK_ROLES: string[] = ['councillor']

/** Longest prompt body a role may carry. These are role cards, not manuals. */
const MAX_PROMPT_CHARS = 3500

interface RoleFile {
  data: Record<string, unknown>
  body: string
}

function readRole(name: string): RoleFile {
  const content = fs.readFileSync(
    path.join(AGENTS_DIR, ROLE_FILES[name] as string),
    'utf8',
  )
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
  test('the five roles and the orchestrator are bundled, each in the category of its kind', () => {
    const found = findAgentsInDir(AGENTS_DIR)
      .filter((agent) => Object.hasOwn(ROLE_FILES, agent.name))
      .map((agent) => `${agent.category}/${agent.name}.md`)
      .sort()
    expect(found).toEqual(Object.values(ROLE_FILES).sort())
  })

  test('no agents/orchestration directory remains', () => {
    expect(fs.existsSync(path.join(AGENTS_DIR, 'orchestration'))).toBe(false)
  })

  test('the orchestrator and sketcher are the only primary agents in the whole bundle', () => {
    const primary = findAgentsInDir(AGENTS_DIR)
      .filter(
        (agent) =>
          parseFrontmatter(fs.readFileSync(agent.file, 'utf8')).data.mode ===
          'primary',
      )
      .map((agent) => agent.name)
    expect(primary.sort()).toEqual(['orchestrator', 'sketcher'])
  })

  test('Pi and Claude Code never list the orchestrator or sketcher, and still list the five roles', () => {
    const pi = buildAgentCatalog(AGENTS_DIR).map((entry) => entry.key)
    expect(pi).not.toContain('orchestrator')
    expect(pi).not.toContain('sketcher')
    for (const role of ROLES) expect(pi).toContain(role)

    const claude = flattenAgents(PROJECT_ROOT).map((agent) => agent.stem)
    expect(claude).not.toContain('orchestrator')
    expect(claude).not.toContain('sketcher')
    for (const role of ROLES) expect(claude).toContain(role)
    const inventory = buildSourceInventory(PROJECT_ROOT)
    expect(inventory.agentStems.has('orchestrator')).toBe(false)
    expect(inventory.agentStems.has('sketcher')).toBe(false)
    expect(inventory.agentStems.has('oracle')).toBe(true)
    expect(inventory.agentStems.has('explorer')).toBe(true)
  })

  test('the Claude Code hook facts count the roles and not the primary agents', () => {
    const subagents = findPortableAgentsInDir(AGENTS_DIR).length
    expect(subagents).toBe(findAgentsInDir(AGENTS_DIR).length - 2)
    expect(buildHookFacts(PROJECT_ROOT)).toContain(`${subagents} subagents`)
  })

  test('the Pi package agent output never holds a primary agent', () => {
    const personas = CURATED_PERSONAS.map((entry) => entry.relPath)
    expect(personas.some((file) => file.includes('orchestrator'))).toBe(false)
    expect(personas.some((file) => file.includes('sketcher'))).toBe(false)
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
      const scout = SCOUT_ROLES.includes(name)
      // The scouts declare no tools line and inherit by disallowedTools.
      expect(typeof data.tools).toBe(scout ? 'undefined' : 'string')
      expect(() =>
        resolveToolAllowlist(
          data.tools as string | undefined,
          data.disallowedTools as string | undefined,
        ),
      ).not.toThrow()
    })
  })

  describe.each(READ_ONLY_ROLES)('read-only role %s', (name) => {
    const reviewBlock = REVIEW_BLOCK_ROLES.includes(name)

    test('denies edit and dispatch explicitly, and the shell in the file or by the shared policy', () => {
      const { data } = readRole(name)
      const permission = permissionOf(data)
      expect(permission.edit).toBe('deny')
      expect(permission.task).toBe('deny')
      // Written in the file, so a file-only install has no shell either.
      expect(permission.bash).toBe('deny')
      if (reviewBlock) {
        // The tools line is the plain read-only one.
        expect(data.tools).toBe('Read, Grep, Glob')
        expect(data.disallowedTools).toBeUndefined()
      }
    })

    test('Pi and Claude Code resolve exactly Read, Grep and Glob', () => {
      const entry = buildAgentCatalog(AGENTS_DIR).find(
        (candidate) => candidate.key === name,
      )
      expect(entry).toBeDefined()
      expect(resolveToolAllowlist(entry?.toolsSource).tools).toEqual(
        resolveToolAllowlist('Read, Grep, Glob').tools,
      )
      expect(
        flattenAgents(PROJECT_ROOT).some((agent) => agent.stem === name),
      ).toBe(true)
    })

    test('the effective OpenCode denies include every one the shared policy names', () => {
      const policy = readOnlyPolicyOf(name, {})
      if (policy === undefined) throw new Error('no policy')
      const permission = permissionOf(readRole(name).data)
      for (const tool of finalDeniesFor(policy)) {
        expect(permission[tool]).toBe('deny')
      }
    })

    test('names no write tool and no dispatch tool once disallowedTools is applied', () => {
      const { data } = readRole(name)
      const disallowed = String(data.disallowedTools ?? '')
        .split(',')
        .map((tool) => tool.trim())
      const tools = String(data.tools)
        .split(',')
        .map((tool) => tool.trim())
        .filter((tool) => !disallowed.includes(tool))
      for (const forbidden of ['Bash', 'Edit', 'Write', 'Task']) {
        expect(tools).not.toContain(forbidden)
      }
    })
  })

  describe('explorer', () => {
    test('declares no tools line, so Pi and Claude Code inherit every tool, and blocks dispatch with disallowedTools', () => {
      const { data } = readRole('explorer')
      expect(data).not.toHaveProperty('tools')
      expect(data.disallowedTools).toBe('Task')
      expect(permissionOf(data)).toEqual({ task: 'deny' })
    })

    test('is not in the read-only policy', () => {
      expect(readOnlyPolicyOf('explorer', {})).toBeUndefined()
    })

    test('describes a scout that may run commands, not a read-only one', () => {
      const { data, body } = readRole('explorer')
      const description = String(data.description)
      expect(description).not.toMatch(/read-only|never edits/i)
      expect(description).toMatch(/may run commands/i)
      expect(description).toMatch(/scratch/i)
      expect(body).not.toMatch(/read-only|no shell|no tool that writes/i)
    })
  })

  describe('oracle', () => {
    test('declares no tools line and blocks file edits and dispatch with disallowedTools, and denies edit and task for OpenCode', () => {
      const { data } = readRole('oracle')
      expect(data).not.toHaveProperty('tools')
      expect(
        String(data.disallowedTools)
          .split(',')
          .map((tool) => tool.trim())
          .sort(),
      ).toEqual(['Edit', 'NotebookEdit', 'Task', 'Write'])
      expect(permissionOf(data)).toEqual({ edit: 'deny', task: 'deny' })
    })

    test('is not in the read-only policy', () => {
      expect(readOnlyPolicyOf('oracle', {})).toBeUndefined()
    })

    test('describes an advisor that makes no file edits, not a read-only one', () => {
      const { data, body } = readRole('oracle')
      expect(String(data.description)).not.toMatch(/read-only|never edits/i)
      expect(String(data.description)).toMatch(/no file edits/i)
      expect(body).not.toMatch(/read-only|no shell/i)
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
      expect(readOnlyPolicyOf(name, {})).toBeUndefined()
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
      const dir = path.join(root, 'review')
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

describe('the orchestrator keeps the structured question tool, through the real v1 fold', () => {
  async function orchestratorPermission(
    userConfig: Record<string, unknown>,
  ): Promise<unknown> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orch-question-'))
    const originalHome = os.homedir
    const originalConfigDir = process.env.OPENCODE_CONFIG_DIR
    try {
      const home = path.join(dir, 'home')
      fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
      fs.mkdirSync(path.join(dir, 'project'), { recursive: true })
      fs.writeFileSync(
        path.join(home, '.config/opencode/systematic.json'),
        JSON.stringify(userConfig),
      )
      os.homedir = () => home
      delete process.env.OPENCODE_CONFIG_DIR
      const handler = createConfigHandler({
        directory: path.join(dir, 'project'),
        bundledSkillsDir: path.join(PROJECT_ROOT, 'skills'),
        bundledAgentsDir: AGENTS_DIR,
        bundledCommandsDir: path.join(dir, 'commands'),
        homeDir: home,
      })
      const config: Config = {}
      await handler(config)
      return config.agent?.orchestrator?.permission
    } finally {
      os.homedir = originalHome
      if (originalConfigDir === undefined) {
        delete process.env.OPENCODE_CONFIG_DIR
      } else {
        process.env.OPENCODE_CONFIG_DIR = originalConfigDir
      }
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  test('a stock config lets the orchestrator ask the user structured questions, as the build agent can', async () => {
    const permission = await orchestratorPermission({})
    expect((permission as Record<string, unknown> | undefined)?.question).toBe(
      'allow',
    )
  })

  test('an operator overlay that denies question still wins', async () => {
    const permission = await orchestratorPermission({
      agents: { orchestrator: { permission: { question: 'deny' } } },
    })
    const question = (permission as Record<string, unknown> | undefined)
      ?.question
    // The fold keeps the operator's rule last, so the host reads a deny.
    expect(
      question === 'deny' ||
        (typeof question === 'object' &&
          question !== null &&
          (question as Record<string, unknown>)['*'] === 'deny'),
    ).toBe(true)
  })
})
