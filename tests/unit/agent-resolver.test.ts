import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ALL_PI_TOOLS,
  buildAgentCatalog,
  DEFAULT_READONLY_TOOLS,
  renderAgentCatalogCompact,
  resolveAgent,
  resolveToolAllowlist,
} from '../../src/lib/agent-resolver.js'
import {
  READ_ONLY_ROLES,
  ROLE_CATEGORY,
  ROLE_NAMES,
  WRITER_ROLES,
} from '../helpers/orchestration-roles.js'

const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempAgentsDir(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-resolver-test-'))
  tempDirs.push(dir)
  for (const [relPath, content] of Object.entries(files)) {
    const full = path.join(dir, relPath)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  return dir
}

describe('buildAgentCatalog', () => {
  test('flattens categorized agents into a category-free catalog', () => {
    const dir = makeTempAgentsDir({
      'research/git-analyzer.md': `---
name: git-analyzer
description: Analyzes git history
---
Be a git historian.`,
      'review/security-reviewer.md': `---
name: security-reviewer
description: Reviews for security issues
tools: Read, Grep, Glob, Bash
---
Be a security reviewer.`,
    })

    const catalog = buildAgentCatalog(dir)
    expect(catalog.map((e) => e.name).sort()).toEqual([
      'git-analyzer',
      'security-reviewer',
    ])
    const security = resolveAgent(catalog, 'security-reviewer')
    expect(security?.description).toBe('Reviews for security issues')
    expect(security?.body.trim()).toBe('Be a security reviewer.')
    expect(security?.toolsSource).toBe('Read, Grep, Glob, Bash')

    const git = resolveAgent(catalog, 'git-analyzer')
    expect(git?.toolsSource).toBeUndefined()
  })

  test('key/category/id are derived from the source path, independent of the frontmatter name', () => {
    const dir = makeTempAgentsDir({
      'research/git-analyzer.md': `---
name: git-analyzer
description: Analyzes git history
---
Be a git historian.`,
      'a-different-display-name.md': `---
name: a-different-display-name
description: Root-level, no category subdir
---
Body.`,
    })

    const catalog = buildAgentCatalog(dir)
    const categorized = resolveAgent(catalog, 'git-analyzer')
    expect(categorized?.key).toBe('git-analyzer')
    expect(categorized?.category).toBe('research')
    expect(categorized?.id).toBe('research/git-analyzer')

    const rootLevel = resolveAgent(catalog, 'a-different-display-name')
    expect(rootLevel?.key).toBe('a-different-display-name')
    // '' is the no-category sentinel, aligned with config-handler.ts and
    // pi-subagents-export.ts.
    expect(rootLevel?.category).toBe('')
    expect(rootLevel?.id).toBe('a-different-display-name')
  })

  test('a body line beginning "tools:" is never mistaken for a frontmatter declaration', () => {
    const dir = makeTempAgentsDir({
      'a/persona.md': `---
name: persona
description: Has a body line that looks like a tools declaration
---
Some instructions here.

tools: this is body prose, not frontmatter, and must not be read as a policy.`,
    })

    const catalog = buildAgentCatalog(dir)
    const entry = resolveAgent(catalog, 'persona')
    expect(entry?.toolsSource).toBeUndefined()
  })

  test('is deterministically sorted by name', () => {
    const dir = makeTempAgentsDir({
      'a/zeta.md': '---\nname: zeta\ndescription: Z\n---\nZ body',
      'b/alpha.md': '---\nname: alpha\ndescription: A\n---\nA body',
    })

    const catalog = buildAgentCatalog(dir)
    expect(catalog.map((e) => e.name)).toEqual(['alpha', 'zeta'])
  })

  test('fails closed on duplicate persona names across categories', () => {
    const dir = makeTempAgentsDir({
      'research/dup.md': '---\nname: dup\ndescription: One\n---\nBody one',
      'review/dup.md': '---\nname: dup\ndescription: Two\n---\nBody two',
    })

    expect(() => buildAgentCatalog(dir)).toThrow(/Duplicate persona name/)
  })

  test('resolveAgent returns undefined for unknown persona', () => {
    const dir = makeTempAgentsDir({
      'a/known.md': '---\nname: known\ndescription: K\n---\nBody',
    })
    const catalog = buildAgentCatalog(dir)
    expect(resolveAgent(catalog, 'unknown')).toBeUndefined()
  })

  describe('resolveAgent: qualified names', () => {
    const dir = makeTempAgentsDir({
      'research/learnings-researcher.md':
        '---\nname: learnings-researcher\ndescription: L\n---\nBody L',
      'review/security-reviewer.md':
        '---\nname: security-reviewer\ndescription: S\n---\nBody S',
    })
    const catalog = buildAgentCatalog(dir)

    test('exact bare match is unchanged', () => {
      expect(resolveAgent(catalog, 'learnings-researcher')?.id).toBe(
        'research/learnings-researcher',
      )
    })

    test('resolves systematic:<category>:<name> when the category matches', () => {
      const entry = resolveAgent(
        catalog,
        'systematic:research:learnings-researcher',
      )
      expect(entry?.name).toBe('learnings-researcher')
      expect(entry?.category).toBe('research')
    })

    test('rejects a qualified name whose category does not match', () => {
      expect(
        resolveAgent(catalog, 'systematic:review:learnings-researcher'),
      ).toBeUndefined()
    })

    test('rejects an unknown qualified name', () => {
      expect(
        resolveAgent(catalog, 'systematic:research:no-such-agent'),
      ).toBeUndefined()
    })

    test.each([
      'systematic::learnings-researcher',
      'systematic:research:',
      'systematic::',
      'foo:research:learnings-researcher',
      'Systematic:research:learnings-researcher',
      'systematic:Research:learnings-researcher',
      'systematic:research:learnings-researcher:extra',
      'systematic:learnings-researcher',
      'research:learnings-researcher',
      ':research:learnings-researcher',
    ])('rejects malformed or non-canonical name %p', (name) => {
      expect(resolveAgent(catalog, name)).toBeUndefined()
    })
  })

  test('fails closed on malformed YAML frontmatter, naming the source file', () => {
    const dir = makeTempAgentsDir({
      'a/broken.md': '---\nname: [unterminated\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/broken\.md/)
  })

  test('fails closed on missing name', () => {
    const dir = makeTempAgentsDir({
      'a/noname.md': '---\ndescription: Has no name\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/noname\.md.*name/s)
  })

  test('fails closed on empty name', () => {
    const dir = makeTempAgentsDir({
      'a/emptyname.md': '---\nname: ""\ndescription: D\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/emptyname\.md.*name/s)
  })

  test('fails closed on missing description', () => {
    const dir = makeTempAgentsDir({
      'a/nodesc.md': '---\nname: nodesc\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/nodesc\.md.*description/s)
  })

  test('fails closed on empty description', () => {
    const dir = makeTempAgentsDir({
      'a/emptydesc.md': '---\nname: emptydesc\ndescription: "  "\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/emptydesc\.md.*description/s)
  })

  test('fails closed on empty prompt body', () => {
    const dir = makeTempAgentsDir({
      'a/emptybody.md': '---\nname: emptybody\ndescription: D\n---\n   \n',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/emptybody\.md.*body/s)
  })

  test('fails closed on an unknown declared tool, naming the source file', () => {
    const dir = makeTempAgentsDir({
      'a/bad-tool.md':
        '---\nname: bad-tool\ndescription: D\ntools: Read, Frobnicate\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/bad-tool\.md/)
    expect(() => buildAgentCatalog(dir)).toThrow(/Frobnicate/)
  })

  test('fails closed on a Task declaration, naming the source file', () => {
    const dir = makeTempAgentsDir({
      'a/self-delegating.md':
        '---\nname: self-delegating\ndescription: D\ntools: Read, Task\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/self-delegating\.md/)
    expect(() => buildAgentCatalog(dir)).toThrow(/Task/)
  })

  test('fails closed on an unsupported tools YAML shape (map), naming the source file', () => {
    const dir = makeTempAgentsDir({
      'a/map-tools.md':
        '---\nname: map-tools\ndescription: D\ntools:\n  Read: true\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/map-tools\.md/)
  })

  test('fails closed on an unsupported tools YAML shape (array), naming the source file', () => {
    const dir = makeTempAgentsDir({
      'a/array-tools.md':
        '---\nname: array-tools\ndescription: D\ntools:\n  - Read\n  - Grep\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/array-tools\.md/)
  })

  test('fails closed on an empty tools declaration, naming the source file', () => {
    const dir = makeTempAgentsDir({
      'a/empty-tools.md':
        '---\nname: empty-tools\ndescription: D\ntools: ""\n---\nBody',
    })
    expect(() => buildAgentCatalog(dir)).toThrow(/empty-tools\.md/)
  })
})

describe('renderAgentCatalogCompact', () => {
  test('renders deterministic bullet list', () => {
    const dir = makeTempAgentsDir({
      'a/one.md': '---\nname: one\ndescription: First persona\n---\nBody',
      'b/two.md': '---\nname: two\ndescription: Second persona\n---\nBody',
    })
    const catalog = buildAgentCatalog(dir)
    expect(renderAgentCatalogCompact(catalog)).toBe(
      '- one: First persona\n- two: Second persona',
    )
  })

  test('renders explicit empty-catalog message', () => {
    expect(renderAgentCatalogCompact([])).toBe(
      'No Systematic personas are currently available.',
    )
  })
})

describe('resolveToolAllowlist with disallowedTools', () => {
  test('no tools and a disallowedTools line inherit every Pi tool, less what it names', () => {
    expect(resolveToolAllowlist(undefined, 'Task')).toEqual({
      tools: [...ALL_PI_TOOLS],
    })
    expect(
      resolveToolAllowlist(undefined, 'Edit, Write, NotebookEdit, Task'),
    ).toEqual({
      tools: [...ALL_PI_TOOLS].filter(
        (tool) => tool !== 'edit' && tool !== 'write',
      ),
    })
  })

  test('every Pi tool is the built-ins plus systematic_search, and never the delegate tool', () => {
    expect([...ALL_PI_TOOLS].sort() as string[]).toEqual(
      [
        'bash',
        'edit',
        'find',
        'grep',
        'ls',
        'read',
        'systematic_search',
        'write',
      ].sort(),
    )
  })

  test('with a tools line, disallowedTools is ignored: the list is the allowlist as written', () => {
    expect(resolveToolAllowlist('Read, Bash, Edit', 'Edit')).toEqual({
      tools: ['read', 'bash', 'edit'],
    })
    expect(resolveToolAllowlist('Read', 'Frobnicate')).toEqual({
      tools: ['read'],
    })
  })

  test('the Claude Code only names are accepted in disallowedTools and remove nothing Pi has', () => {
    expect(
      resolveToolAllowlist(
        'Read, Grep',
        'Task, NotebookEdit, WebFetch, WebSearch',
      ),
    ).toEqual({
      tools: ['read', 'grep'],
    })
  })

  test('an unknown name in disallowedTools fails closed, as one in tools does', () => {
    expect(() => resolveToolAllowlist(undefined, 'Frobnicate')).toThrow(
      /Frobnicate/,
    )
  })

  test.each([',', ', ,', ' , ,, '])(
    'a disallowedTools value of only separators (%j) fails closed instead of widening to every tool',
    (separators) => {
      expect(() => resolveToolAllowlist(undefined, separators)).toThrow(
        /disallowedTools.*no tool names/i,
      )
    },
  )

  test('a catalog file whose disallowedTools holds only separators fails the build and names the file', () => {
    const dir = makeTempAgentsDir({
      'research/odd.md': `---\nname: odd\ndescription: "Odd."\ndisallowedTools: ", ,"\n---\n\nBody.\n`,
    })
    expect(() => buildAgentCatalog(dir)).toThrow(
      /odd\.md.*disallowedTools.*no tool names/is,
    )
  })

  test('no tools and no disallowedTools still default to the read-only allowlist', () => {
    expect(resolveToolAllowlist(undefined, undefined)).toEqual({
      tools: [...DEFAULT_READONLY_TOOLS],
    })
  })
})

describe('resolveToolAllowlist', () => {
  test('undeclared tools defaults to the read-only allowlist', () => {
    expect(resolveToolAllowlist(undefined)).toEqual({
      tools: [...DEFAULT_READONLY_TOOLS],
    })
  })

  test('the default allowlist is the read-only built-ins plus systematic_search, and nothing else from the parent', () => {
    expect([...DEFAULT_READONLY_TOOLS]).toEqual([
      'read',
      'grep',
      'find',
      'ls',
      'systematic_search',
    ])
    expect(DEFAULT_READONLY_TOOLS).not.toContain('systematic_skill')
    expect(DEFAULT_READONLY_TOOLS).not.toContain('systematic_delegate')
  })

  test('tools: Read, Grep gets no search', () => {
    expect(resolveToolAllowlist('Read, Grep')).toEqual({
      tools: ['read', 'grep'],
    })
  })

  test('tools: systematic_search keeps search through its OPENCODE_TO_PI_TOOL key', () => {
    expect(resolveToolAllowlist('systematic_search')).toEqual({
      tools: ['systematic_search'],
    })
    expect(resolveToolAllowlist('Read, systematic_search')).toEqual({
      tools: ['read', 'systematic_search'],
    })
  })

  test('the parent skill and delegate tools stay unknown to a persona', () => {
    expect(() => resolveToolAllowlist('systematic_skill')).toThrow(
      /Unknown declared tool "systematic_skill"/,
    )
    expect(() => resolveToolAllowlist('systematic_delegate')).toThrow(
      /Unknown declared tool "systematic_delegate"/,
    )
  })

  test('maps known declared OpenCode tool names to Pi built-ins', () => {
    expect(resolveToolAllowlist('Read, Grep, Glob, Edit, Write, Bash')).toEqual(
      {
        tools: ['read', 'grep', 'find', 'edit', 'write', 'bash'],
      },
    )
  })

  test('maps Edit and Write defensively when declared', () => {
    expect(resolveToolAllowlist('Read, Edit, Write')).toEqual({
      tools: ['read', 'edit', 'write'],
    })
  })

  test('fails closed on an unknown declared tool name', () => {
    expect(() => resolveToolAllowlist('Read, Frobnicate')).toThrow(
      /Unknown declared tool "Frobnicate"/,
    )
    try {
      resolveToolAllowlist('Read, Frobnicate')
      throw new Error('expected resolveToolAllowlist to throw')
    } catch (error) {
      expect(error instanceof Error).toBe(true)
      expect((error as Error).name).toBe('UnknownDeclaredToolError')
    }
  })

  test('fails closed on Task; delegation must never map into the child', () => {
    expect(() => resolveToolAllowlist('Read, Task')).toThrow(
      /Unknown declared tool "Task"/,
    )
  })
})

describe('real bundled agents catalog', () => {
  test('builds without throwing and every persona name is unique', () => {
    const agentsDir = path.resolve(import.meta.dirname, '../../agents')
    const catalog = buildAgentCatalog(agentsDir)
    expect(catalog.length).toBeGreaterThan(0)
    const names = catalog.map((e) => e.name)
    expect(new Set(names).size).toBe(names.length)
  })

  test('every entry carries key, category, and a qualified category/key id', () => {
    const agentsDir = path.resolve(import.meta.dirname, '../../agents')
    const catalog = buildAgentCatalog(agentsDir)
    expect(catalog.length).toBeGreaterThan(0)
    for (const entry of catalog) {
      expect(entry.key.length).toBeGreaterThan(0)
      expect(entry.category.length).toBeGreaterThan(0)
      expect(entry.id).toBe(`${entry.category}/${entry.key}`)
      // Real bundled agents live under agents/<category>/<name>.md, so none
      // should fall back to the '' no-category sentinel.
      expect(entry.category).not.toBe('')
    }
  })

  test('every real declared tools source resolves to a known allowlist', () => {
    const agentsDir = path.resolve(import.meta.dirname, '../../agents')
    const catalog = buildAgentCatalog(agentsDir)
    for (const entry of catalog) {
      expect(() =>
        resolveToolAllowlist(entry.toolsSource, entry.disallowedToolsSource),
      ).not.toThrow()
    }
  })

  test('the read-only connections researcher resolves to read, grep and find and nothing else', () => {
    const agentsDir = path.resolve(import.meta.dirname, '../../agents')
    const catalog = buildAgentCatalog(agentsDir)
    const entry = resolveAgent(catalog, 'connections-researcher')

    expect(entry?.id).toBe('research/connections-researcher')
    expect(resolveToolAllowlist(entry?.toolsSource)).toEqual({
      tools: ['read', 'grep', 'find'],
    })
  })

  test('real write personas resolve Edit/Write-capable allowlists and undeclared personas stay read-only', () => {
    const agentsDir = path.resolve(import.meta.dirname, '../../agents')
    const catalog = buildAgentCatalog(agentsDir)

    expect(
      resolveToolAllowlist(
        resolveAgent(catalog, 'systematic-implementer')?.toolsSource,
      ),
    ).toEqual({
      tools: ['read', 'grep', 'find', 'edit', 'write', 'bash'],
    })
    expect(
      resolveToolAllowlist(
        resolveAgent(catalog, 'design-iterator')?.toolsSource,
      ),
    ).toEqual({
      tools: ['read', 'grep', 'find', 'edit', 'write', 'bash'],
    })
    expect(
      resolveToolAllowlist(
        resolveAgent(catalog, 'pr-comment-resolver')?.toolsSource,
      ),
    ).toEqual({
      tools: ['read', 'grep', 'find', 'edit', 'write', 'bash'],
    })
    expect(
      resolveToolAllowlist(
        resolveAgent(catalog, 'bug-reproduction-validator')?.toolsSource,
      ),
    ).toEqual({
      tools: ['read', 'grep', 'find', 'edit', 'write', 'bash'],
    })
    expect(
      resolveToolAllowlist(
        resolveAgent(catalog, 'git-history-analyzer')?.toolsSource,
      ),
    ).toEqual({
      tools: [...DEFAULT_READONLY_TOOLS],
    })
  })
})

describe('orchestration roles in the Pi catalog', () => {
  const repoRoot = path.resolve(import.meta.dirname, '../..')
  const agentsDir = path.join(repoRoot, 'agents')

  test('the five roles are in the catalog and the primary orchestrator is not', () => {
    const catalog = buildAgentCatalog(agentsDir)
    const names = catalog.map((entry) => entry.name)

    for (const role of ROLE_NAMES) {
      const entry = resolveAgent(catalog, role)
      expect(entry?.id).toBe(`${ROLE_CATEGORY[role]}/${role}`)
      // Qualified dispatch names resolve too.
      expect(
        resolveAgent(catalog, `systematic:${ROLE_CATEGORY[role]}:${role}`),
      ).toBe(entry)
    }
    expect(names).not.toContain('orchestrator')
    expect(resolveAgent(catalog, 'orchestrator')).toBeUndefined()
    expect(
      resolveAgent(catalog, 'systematic:workflow:orchestrator'),
    ).toBeUndefined()
  })

  test('the orchestrator is excluded by its mode, not its name', () => {
    const dir = makeTempAgentsDir({
      'workflow/boss.md': `---
name: boss
description: A primary agent under another name
mode: primary
---
Run the show.`,
      'workflow/helper.md': `---
name: helper
description: A subagent
mode: subagent
---
Help.`,
    })

    expect(buildAgentCatalog(dir).map((entry) => entry.name)).toEqual([
      'helper',
    ])
  })

  test('the councillor resolves to read, grep and find; writers and the explorer add edit, write and bash; the oracle adds bash', () => {
    const catalog = buildAgentCatalog(agentsDir)

    for (const role of READ_ONLY_ROLES) {
      expect(
        resolveToolAllowlist(resolveAgent(catalog, role)?.toolsSource),
      ).toEqual({ tools: ['read', 'grep', 'find'] })
    }
    for (const role of WRITER_ROLES) {
      expect(
        resolveToolAllowlist(resolveAgent(catalog, role)?.toolsSource),
      ).toEqual({ tools: ['read', 'grep', 'find', 'bash', 'edit', 'write'] })
    }
    // The scouts declare no `tools:` and block with `disallowedTools`, so Pi
    // gives them every tool less what the line names: the explorer all of them,
    // the oracle none of the file writers.
    const resolve = (name: string) => {
      const entry = resolveAgent(catalog, name)
      return resolveToolAllowlist(
        entry?.toolsSource,
        entry?.disallowedToolsSource,
      )
    }
    expect(resolve('explorer')).toEqual({ tools: [...ALL_PI_TOOLS] })
    expect(resolve('oracle')).toEqual({
      tools: ALL_PI_TOOLS.filter((tool) => tool !== 'edit' && tool !== 'write'),
    })
  })

  test('no role may start another agent: none lists the delegate tool or Task', () => {
    const catalog = buildAgentCatalog(agentsDir)

    for (const role of ROLE_NAMES) {
      const entry = resolveAgent(catalog, role)
      const { tools } = resolveToolAllowlist(
        entry?.toolsSource,
        entry?.disallowedToolsSource,
      )
      expect(tools).not.toContain('systematic_delegate')
      expect(entry?.toolsSource ?? '').not.toMatch(/\bTask\b/)
    }
  })

  // The sentinel. Pi accepts Read, Grep, Glob, Bash, Edit, Write and
  // `systematic_search`, and a name outside that set fails the whole catalog,
  // which removes `systematic_delegate` for every persona. A role that picks up
  // a Claude Code tool name (a second layer such as WebFetch belongs in
  // `disallowedTools`, which Pi does not read) must fail here first.
  describe.each([...ROLE_NAMES])(
    'a %s role with a tools: name Pi does not accept',
    (role) => {
      for (const foreign of ['WebFetch', 'NotebookEdit', 'Task', 'read']) {
        test(`${foreign} fails the catalog and names the file`, () => {
          const source = fs.readFileSync(
            path.join(agentsDir, ROLE_CATEGORY[role], `${role}.md`),
            'utf8',
          )
          // The explorer and the oracle declare no `tools:` line, so the name
          // goes in a new one.
          const mutated = /^tools: /m.test(source)
            ? source.replace(
                /^tools: (.*)$/m,
                (_line, list: string) => `tools: ${list}, ${foreign}`,
              )
            : source.replace(/^mode:/m, `tools: Read, ${foreign}\nmode:`)
          expect(mutated).not.toBe(source)
          const dir = makeTempAgentsDir({
            [`${ROLE_CATEGORY[role]}/${role}.md`]: mutated,
          })

          expect(() => buildAgentCatalog(dir)).toThrow(
            new RegExp(`${role}\\.md.*Unknown declared tool "${foreign}"`, 's'),
          )
        })
      }
    },
  )

  test.each(['explorer', 'oracle'] as const)(
    'a %s disallowedTools name Pi does not know fails the catalog and names the file',
    (role) => {
      const source = fs.readFileSync(
        path.join(agentsDir, ROLE_CATEGORY[role], `${role}.md`),
        'utf8',
      )
      const mutated = source.replace(
        /^disallowedTools: (.*)$/m,
        (_line, list: string) => `disallowedTools: ${list}, Frobnicate`,
      )
      expect(mutated).not.toBe(source)
      const dir = makeTempAgentsDir({
        [`${ROLE_CATEGORY[role]}/${role}.md`]: mutated,
      })

      expect(() => buildAgentCatalog(dir)).toThrow(
        new RegExp(`${role}\\.md.*Unknown declared tool "Frobnicate"`, 's'),
      )
    },
  )

  test('the real catalog still builds once every role is present', () => {
    expect(() => buildAgentCatalog(agentsDir)).not.toThrow()
  })
})
