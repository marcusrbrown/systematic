import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ToolResult } from '@opencode-ai/plugin'
import { buildCatalogEntries } from '../../src/lib/skill-catalog.ts'
import {
  createSkillOutputStore,
  createSkillTool,
  createSkillToolDescriptor,
  restoreCompactedSkillResults,
  restoreSkillOutput,
} from '../../src/lib/skill-tool.ts'

const mockContext = {
  ask: async () => {},
  metadata: () => {},
} as never

/** `ToolDefinition['execute']` returns the SDK's `ToolResult` union; the skill tool always resolves the string branch. */
function expectStringToolResult(result: ToolResult): string {
  if (typeof result !== 'string') {
    throw new Error(
      'Expected the skill tool to return a string ToolResult, got a structured result instead.',
    )
  }
  return result
}

describe('skill-tool', () => {
  let testDir: string

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-skill-test-'))
  })

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  describe('createSkillTool', () => {
    test('creates tool with description property', () => {
      const skillDir = path.join(testDir, 'test-skill')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: test-skill
description: A test skill for unit testing
---
# Test Skill Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      expect(tool.description).toContain('systematic:test-skill')
      expect(tool.description).toContain('A test skill for unit testing')
    })

    test('description bullet identities match the independently discovered, model-invocable bundled catalog and include ce:review-cleanup', () => {
      const options = {
        bundledSkillsDir: path.resolve(process.cwd(), 'skills'),
        disabledSkills: [],
      }

      // Ground truth: the exported discovery API, not a re-render of the
      // tool description or a hand-maintained numeric literal.
      // buildCatalogEntries already applies the intended catalog filter
      // (excludes disabled skills and skills with
      // disable-model-invocation: true).
      const expectedEntries = buildCatalogEntries(options)
      expect(expectedEntries.length).toBeGreaterThan(0)
      const expectedIdentities = expectedEntries
        .map((entry) => entry.prefixedName)
        .sort()

      const tool = createSkillTool(options)
      const renderedIdentities = [...tool.description.matchAll(/^- (\S+):/gm)]
        .map((match) => match[1])
        .filter((name): name is string => typeof name === 'string')
        .sort()

      expect(renderedIdentities).toEqual(expectedIdentities)
      expect(renderedIdentities).toContain('ce:review-cleanup')
    })

    test('description uses compact catalog format, not verbose XML', () => {
      const skillDir = path.join(testDir, 'ce-brainstorm')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: ce:brainstorm
description: Explore requirements and approaches through collaborative dialogue
---
# Brainstorm Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      // Compact format: markdown bullet list
      expect(tool.description).toContain('ce:brainstorm')
      expect(tool.description).toContain(
        'Explore requirements and approaches through collaborative dialogue',
      )
      // Must NOT contain verbose XML catalog
      expect(tool.description).not.toContain('<available_skills>')
      expect(tool.description).not.toContain('</available_skills>')
      expect(tool.description).not.toContain('<location>')
    })

    test('filters out disabled skills from description', () => {
      const skill1Dir = path.join(testDir, 'enabled-skill')
      const skill2Dir = path.join(testDir, 'disabled-skill')
      fs.mkdirSync(skill1Dir)
      fs.mkdirSync(skill2Dir)

      fs.writeFileSync(
        path.join(skill1Dir, 'SKILL.md'),
        `---
name: enabled-skill
description: Enabled
---
# Content`,
      )

      fs.writeFileSync(
        path.join(skill2Dir, 'SKILL.md'),
        `---
name: disabled-skill
description: Disabled
---
# Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: ['disabled-skill'],
      })

      expect(tool.description).toContain('systematic:enabled-skill')
      expect(tool.description).not.toContain('systematic:disabled-skill')
    })

    test('excludes disableModelInvocation skills from description', () => {
      const visibleDir = path.join(testDir, 'visible-skill')
      const hiddenDir = path.join(testDir, 'hidden-skill')
      fs.mkdirSync(visibleDir)
      fs.mkdirSync(hiddenDir)

      fs.writeFileSync(
        path.join(visibleDir, 'SKILL.md'),
        `---
name: visible-skill
description: Visible to model
---
# Content`,
      )

      fs.writeFileSync(
        path.join(hiddenDir, 'SKILL.md'),
        `---
name: hidden-skill
description: Hidden from model
disable-model-invocation: true
---
# Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      expect(tool.description).toContain('systematic:visible-skill')
      expect(tool.description).not.toContain('systematic:hidden-skill')
    })

    test('compact description and execution loadability agree on disabled vs disable-model-invocation skills', async () => {
      const normalDir = path.join(testDir, 'normal-skill')
      const disabledDir = path.join(testDir, 'disabled-skill')
      const hiddenDir = path.join(testDir, 'hidden-skill')
      fs.mkdirSync(normalDir)
      fs.mkdirSync(disabledDir)
      fs.mkdirSync(hiddenDir)

      fs.writeFileSync(
        path.join(normalDir, 'SKILL.md'),
        `---
name: normal-skill
description: Normal skill
---
# Normal`,
      )

      fs.writeFileSync(
        path.join(disabledDir, 'SKILL.md'),
        `---
name: disabled-skill
description: Disabled skill
---
# Disabled`,
      )

      fs.writeFileSync(
        path.join(hiddenDir, 'SKILL.md'),
        `---
name: hidden-skill
description: Hidden skill
disable-model-invocation: true
---
# Hidden`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: ['disabled-skill'],
      })

      // Disabled: not in description, not loadable
      expect(tool.description).not.toContain('systematic:disabled-skill')
      await expect(
        tool.execute({ name: 'systematic:disabled-skill' }, mockContext),
      ).rejects.toThrow()

      // Hidden (disableModelInvocation): not in description, IS loadable
      expect(tool.description).not.toContain('systematic:hidden-skill')
      const hiddenResult = await tool.execute(
        { name: 'systematic:hidden-skill' },
        mockContext,
      )
      expect(hiddenResult).toContain('# Hidden')

      // Normal: in description, loadable
      expect(tool.description).toContain('systematic:normal-skill')
      const normalResult = await tool.execute(
        { name: 'systematic:normal-skill' },
        mockContext,
      )
      expect(normalResult).toContain('# Normal')
    })
  })

  describe('execute', () => {
    test('loads systematic skill with prefix', async () => {
      const skillDir = path.join(testDir, 'load-test')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: load-test
description: Skill for loading test
---
# Load Test Skill

This is the skill content.`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute(
        { name: 'systematic:load-test' },
        mockContext,
      )

      expect(result).toContain('systematic:load-test')
      expect(result).toContain('# Load Test Skill')
      expect(result).toContain('This is the skill content.')
      expect(result).not.toContain('<skill-instruction>')
    })

    test('loads systematic skill without prefix', async () => {
      const skillDir = path.join(testDir, 'no-prefix')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: no-prefix
description: Test
---
# No Prefix Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute({ name: 'no-prefix' }, mockContext)

      expect(result).toContain('systematic:no-prefix')
      expect(result).toContain('# No Prefix Content')
    })

    test('loads skill that uses a non-systematic colon prefix', async () => {
      const skillDir = path.join(testDir, 'ce-plan')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: ce:plan
description: Test CE skill
---
# CE Plan Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const askCalls: unknown[] = []
      const metadataCalls: unknown[] = []
      const context = {
        ask: async (payload: unknown) => {
          askCalls.push(payload)
        },
        metadata: (payload: unknown) => {
          metadataCalls.push(payload)
        },
      } as never

      const result = await tool.execute({ name: 'ce:plan' }, context)

      expect(result).toContain('ce:plan')
      expect(result).toContain('# CE Plan Content')
      expect(result).not.toContain('systematic:ce:plan')
      expect(askCalls).toEqual([
        {
          permission: 'skill',
          patterns: ['ce:plan'],
          always: ['ce:plan'],
          metadata: {},
        },
      ])
      expect(metadataCalls).toEqual([
        {
          title: 'Loaded skill: ce:plan',
          metadata: {
            name: 'ce:plan',
            dir: skillDir,
          },
        },
      ])
    })

    test('bundled ce:plan result stays under the host tool-output cut', async () => {
      const tool = createSkillTool({
        bundledSkillsDir: path.resolve(process.cwd(), 'skills'),
        disabledSkills: [],
      })

      const result = expectStringToolResult(
        await tool.execute({ name: 'ce:plan' }, mockContext),
      )

      // The result repeats the install path, so keep 2000 bytes under the host's
      // 51200 byte cut for installs at longer paths than this checkout.
      expect(Buffer.byteLength(result, 'utf8')).toBeLessThan(51_200 - 2_000)
    })

    test('throws error when skill not found', async () => {
      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      await expect(
        tool.execute({ name: 'nonexistent' }, mockContext),
      ).rejects.toThrow('Skill "nonexistent" not found')
    })

    test('does not call ask or metadata when skill not found', async () => {
      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const askCalls: unknown[] = []
      const metadataCalls: unknown[] = []
      const context = {
        ask: async (payload: unknown) => {
          askCalls.push(payload)
        },
        metadata: (payload: unknown) => {
          metadataCalls.push(payload)
        },
      } as never

      await expect(
        tool.execute({ name: 'nonexistent' }, context),
      ).rejects.toThrow('Skill "nonexistent" not found')

      expect(askCalls).toEqual([])
      expect(metadataCalls).toEqual([])
    })

    test('strips frontmatter from loaded skill content', async () => {
      const skillDir = path.join(testDir, 'frontmatter-strip')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: frontmatter-strip
description: Test frontmatter stripping
---
# Actual Content

No frontmatter visible here.`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute(
        { name: 'frontmatter-strip' },
        mockContext,
      )

      expect(result).not.toContain('description: Test frontmatter stripping')
      expect(result).toContain('# Actual Content')
    })

    test('wraps output with skill_content tags and omits skill_files when no files found', async () => {
      const skillDir = path.join(testDir, 'wrap-test')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: wrap-test
description: Test wrapper
---
# Wrapped Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute({ name: 'wrap-test' }, mockContext)

      // New wrapper format
      expect(result).toContain('<skill_content name="systematic:wrap-test">')
      expect(result).toContain('</skill_content>')
      // New heading format
      expect(result).toContain('# Skill: systematic:wrap-test')
      // New base directory format with file:// URL
      expect(result).toContain('Base directory for this skill: file://')
      expect(result).toContain('# Wrapped Content')
      // skill_files section should be omitted when no files
      expect(result).not.toContain('<skill_files>')
      expect(result).not.toContain('</skill_files>')
    })

    test('includes discovered files in skill_files section', async () => {
      const skillDir = path.join(testDir, 'file-discovery-test')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: file-discovery-test
description: Test file discovery
---
# Test Content`,
      )
      // Add extra files to be discovered
      fs.writeFileSync(
        path.join(skillDir, 'helper.ts'),
        'export function helper() {}',
      )
      fs.writeFileSync(
        path.join(skillDir, 'utils.ts'),
        'export function util() {}',
      )
      fs.writeFileSync(path.join(skillDir, '.hidden'), 'hidden file')

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute(
        { name: 'file-discovery-test' },
        mockContext,
      )

      expect(result).toContain('<skill_files>')
      expect(result).toContain('</skill_files>')
      // Check for absolute paths ending with the filenames
      expect(result).toMatch(/<file>.*\/helper\.ts<\/file>/)
      expect(result).toMatch(/<file>.*\/utils\.ts<\/file>/)
      // SKILL.md should not be in the file list
      expect(result).not.toContain('<file>SKILL.md</file>')
      // Hidden files should be included (matches OpenCode v1.1.50 behavior)
      expect(result).toMatch(/<file>.*\/\.hidden<\/file>/)
    })

    test('enforces 10-file limit in skill_files section', async () => {
      const skillDir = path.join(testDir, 'file-limit-test')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: file-limit-test
description: Test file limit
---
# Test Content`,
      )
      // Create 15 extra files
      for (let i = 1; i <= 15; i++) {
        fs.writeFileSync(
          path.join(skillDir, `file${i}.ts`),
          `export const file${i} = ${i}`,
        )
      }

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = expectStringToolResult(
        await tool.execute({ name: 'file-limit-test' }, mockContext),
      )

      // Count the number of <file> tags
      const fileMatches = result.match(/<file>/g)
      expect(fileMatches).toBeDefined()
      expect(fileMatches?.length).toBe(10)
      // Verify at least one of the first 10 files is present
      const hasLimitedFiles = /file[0-9]\.ts/.test(result)
      expect(hasLimitedFiles).toBe(true)
    })

    test('loads disableModelInvocation skill when explicitly requested', async () => {
      const hiddenDir = path.join(testDir, 'hidden-skill')
      fs.mkdirSync(hiddenDir)
      fs.writeFileSync(
        path.join(hiddenDir, 'SKILL.md'),
        `---
name: hidden-skill
description: Hidden from model
disable-model-invocation: true
---
# Hidden Skill Content

This skill is only loadable by explicit request.`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      expect(tool.description).not.toContain('hidden-skill')

      const result = await tool.execute(
        { name: 'systematic:hidden-skill' },
        mockContext,
      )

      expect(result).toContain('systematic:hidden-skill')
      expect(result).toContain('# Hidden Skill Content')
      expect(result).toContain(
        'This skill is only loadable by explicit request.',
      )
    })

    test('does not list disableModelInvocation skills in error suggestions', async () => {
      const visibleDir = path.join(testDir, 'visible-skill')
      const hiddenDir = path.join(testDir, 'hidden-skill')
      fs.mkdirSync(visibleDir)
      fs.mkdirSync(hiddenDir)

      fs.writeFileSync(
        path.join(visibleDir, 'SKILL.md'),
        `---
name: visible-skill
description: Visible to model
---
# Content`,
      )

      fs.writeFileSync(
        path.join(hiddenDir, 'SKILL.md'),
        `---
name: hidden-skill
description: Hidden from model
disable-model-invocation: true
---
# Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      try {
        await tool.execute({ name: 'nonexistent' }, mockContext)
        expect.unreachable('Should have thrown')
      } catch (error) {
        const message = (error as Error).message
        expect(message).toContain('systematic:visible-skill')
        expect(message).not.toContain('hidden-skill')
      }
    })
  })

  describe('execute with arguments', () => {
    test('substitutes $ARGUMENTS in the skill body when arguments is supplied', async () => {
      const skillDir = path.join(testDir, 'arg-skill')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: arg-skill
description: Skill accepting arguments
---
# Arg Skill

Target: $ARGUMENTS`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute(
        { name: 'arg-skill', arguments: 'the-thing' },
        mockContext,
      )

      expect(result).toContain('Target: the-thing')
      expect(result).not.toContain('$ARGUMENTS')
    })

    test('omitting arguments leaves placeholders literal, matching the native skill tool', async () => {
      const skillDir = path.join(testDir, 'arg-skill-omitted')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: arg-skill-omitted
description: Skill accepting arguments
---
# Arg Skill Omitted

Target: [$ARGUMENTS]`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute(
        { name: 'arg-skill-omitted' },
        mockContext,
      )

      expect(result).toContain('Target: [$ARGUMENTS]')
    })

    test('an explicit empty arguments string substitutes empty', async () => {
      const skillDir = path.join(testDir, 'arg-skill-empty')
      fs.mkdirSync(skillDir)
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: arg-skill-empty
description: Skill accepting arguments
---
# Arg Skill Empty

Target: [$ARGUMENTS]`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const result = await tool.execute(
        { name: 'arg-skill-empty', arguments: '' },
        mockContext,
      )

      expect(result).toContain('Target: []')
    })
  })

  describe('deprecated skill frontmatter', () => {
    test('a skill with a deprecated: block gets no special handling — field is ignored', async () => {
      const skillDir = path.join(testDir, 'old-skill')
      fs.mkdirSync(skillDir, { recursive: true })
      fs.writeFileSync(
        path.join(skillDir, 'SKILL.md'),
        `---
name: old-skill
description: A deprecated skill
deprecated:
  since: v2.19.0
  removal: v3.0.0
  replacement: new-skill
  reason: "Old API no longer supported."
---
# Deprecated Skill Content`,
      )

      const tool = createSkillTool({
        bundledSkillsDir: testDir,
        disabledSkills: [],
      })

      const warnSpy = spyOn(console, 'warn')

      await tool.execute({ name: 'old-skill' }, mockContext)

      const deprecationWarns = (warnSpy.mock.calls as unknown[][]).filter(
        (args: unknown[]) =>
          typeof args[0] === 'string' && args[0].includes('deprecated'),
      )
      expect(deprecationWarns).toEqual([])

      warnSpy.mockRestore()
    })
  })
})

describe('createSkillTool with outputStore', () => {
  let testDir: string

  beforeEach(() => {
    testDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-skill-output-test-'),
    )
    const skillDir = path.join(testDir, 'output-test')
    fs.mkdirSync(skillDir)
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      `---
name: output-test
description: Skill for output store testing
---
# Output Test Skill`,
    )
  })

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  test('stores the exact returned output keyed by sessionID and callID', async () => {
    const outputStore = createSkillOutputStore()
    const tool = createSkillTool({
      bundledSkillsDir: testDir,
      disabledSkills: [],
      outputStore,
    })

    const context = {
      sessionID: 's',
      callID: 'c',
      ask: async () => {},
      metadata: () => {},
    } as never

    const result = expectStringToolResult(
      await tool.execute({ name: 'output-test' }, context),
    )

    expect(outputStore.take('s', 'c')).toBe(result)
  })

  test('stores nothing when ask rejects', async () => {
    const outputStore = createSkillOutputStore()
    const tool = createSkillTool({
      bundledSkillsDir: testDir,
      disabledSkills: [],
      outputStore,
    })

    const context = {
      sessionID: 's',
      callID: 'c',
      ask: async () => {
        throw new Error('denied')
      },
      metadata: () => {},
    } as never

    await expect(
      tool.execute({ name: 'output-test' }, context),
    ).rejects.toThrow('denied')

    expect(outputStore.take('s', 'c')).toBeUndefined()
  })

  test('stores nothing and does not throw when the context has no callID', async () => {
    const outputStore = createSkillOutputStore()
    const tool = createSkillTool({
      bundledSkillsDir: testDir,
      disabledSkills: [],
      outputStore,
    })

    const context = {
      sessionID: 's',
      ask: async () => {},
      metadata: () => {},
    } as never

    const result = await tool.execute({ name: 'output-test' }, context)

    expect(result).toBeTruthy()
    expect(outputStore.take('s', 'anything')).toBeUndefined()
  })
})

describe('createSkillOutputStore', () => {
  test('evicts the oldest entry once maxEntries is exceeded', () => {
    const store = createSkillOutputStore({ maxEntries: 32 })
    for (let i = 0; i < 32; i++) {
      store.put('s', `c${i}`, `full-${i}`)
    }
    store.put('s', 'c32', 'full-32') // 33rd put evicts the oldest (c0)

    expect(store.take('s', 'c0')).toBeUndefined()
    expect(store.take('s', 'c1')).toBe('full-1')
    expect(store.take('s', 'c32')).toBe('full-32')
  })

  test('does not return an expired entry', () => {
    let currentTime = 0
    const store = createSkillOutputStore({
      ttlMs: 1000,
      now: () => currentTime,
    })
    store.put('s', 'c', 'full-text')
    currentTime = 2000 // past ttlMs

    expect(store.take('s', 'c')).toBeUndefined()
  })
})

describe('restoreSkillOutput', () => {
  test('restores full output when truncated and the preview matches', () => {
    const store = createSkillOutputStore()
    const full = `head-content-${'x'.repeat(60_000)}`
    store.put('s', 'c', full)

    const preview = full.slice(0, 100)
    const output = {
      output: `${preview}\n\n...500 lines truncated...\n\nRe-run with a narrower scope.`,
      metadata: { truncated: true, outputPath: '/tmp/x', marker: 'keep' },
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: false },
    )

    expect(output.output).toBe(full)
    expect(output.metadata.truncated).toBe(false)
    expect(output.metadata).not.toHaveProperty('outputPath')
    expect(output.metadata.marker).toBe('keep')
  })

  test('leaves output unchanged and still deletes the entry when metadata.truncated is not true', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    const output = {
      output: 'preview text',
      metadata: { truncated: false },
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: false },
    )

    expect(output.output).toBe('preview text')
    expect(output.metadata.truncated).toBe(false)
    expect(store.take('s', 'c')).toBeUndefined()
  })

  test('leaves output unchanged and still deletes the entry when the user set an explicit output limit', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    const output = {
      output: 'preview\n\n...10 lines truncated...\n\nhint',
      metadata: { truncated: true, outputPath: '/tmp/x' },
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: true },
    )

    expect(output.output).toBe('preview\n\n...10 lines truncated...\n\nhint')
    expect(output.metadata.truncated).toBe(true)
    expect(store.take('s', 'c')).toBeUndefined()
  })

  test('leaves output unchanged when the stored full text does not start with the preview', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'completely different full text')

    const output = {
      output: 'preview-that-does-not-match\n\n...10 lines truncated...\n\nhint',
      metadata: { truncated: true, outputPath: '/tmp/x' },
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: false },
    )

    expect(output.output).toContain('preview-that-does-not-match')
    expect(output.metadata.truncated).toBe(true)
    expect(store.take('s', 'c')).toBeUndefined()
  })

  test('ignores input for a different tool and does not consume the stored entry', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    const output = {
      output: 'preview\n\n...10 lines truncated...\n\nhint',
      metadata: { truncated: true, outputPath: '/tmp/x' },
    }

    restoreSkillOutput(
      store,
      { tool: 'other_tool', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: false },
    )

    expect(output.output).toBe('preview\n\n...10 lines truncated...\n\nhint')
    expect(output.metadata.truncated).toBe(true)
    // Entry NOT consumed: still retrievable.
    expect(store.take('s', 'c')).toBe('full-text')
  })

  test('restores two callIDs within the same session independently', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c1', 'full-text-one')
    store.put('s', 'c2', 'full-text-two')

    const output1 = {
      output: '\n\n...5 lines truncated...\n\nhint-one',
      metadata: { truncated: true, outputPath: '/tmp/1' },
    }
    const output2 = {
      output: '\n\n...5 lines truncated...\n\nhint-two',
      metadata: { truncated: true, outputPath: '/tmp/2' },
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c1' },
      output1,
      { userOutputLimitSet: false },
    )
    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c2' },
      output2,
      { userOutputLimitSet: false },
    )

    expect(output1.output).toBe('full-text-one')
    expect(output2.output).toBe('full-text-two')
  })

  test('does not throw and still consumes the entry when output is not a record', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    expect(() =>
      restoreSkillOutput(
        store,
        { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
        'not-a-record-output',
        { userOutputLimitSet: false },
      ),
    ).not.toThrow()

    expect(store.take('s', 'c')).toBeUndefined()
  })

  test('leaves output unchanged and still deletes the entry when metadata is missing', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    const output: { output: string; metadata?: unknown } = {
      output: 'preview\n\n...10 lines truncated...\n\nhint',
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: false },
    )

    expect(output.output).toBe('preview\n\n...10 lines truncated...\n\nhint')
    expect(output.metadata).toBeUndefined()
    expect(store.take('s', 'c')).toBeUndefined()
  })

  test('leaves output unchanged and still deletes the entry when output.output is not a string', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    const output = {
      output: 12345,
      metadata: { truncated: true, outputPath: '/tmp/x' },
    }

    restoreSkillOutput(
      store,
      { tool: 'systematic_skill', sessionID: 's', callID: 'c' },
      output,
      { userOutputLimitSet: false },
    )

    expect(output.output).toBe(12345)
    expect(output.metadata.truncated).toBe(true)
    expect(store.take('s', 'c')).toBeUndefined()
  })
})

describe('restoreCompactedSkillResults', () => {
  const COMPACTED_TIME = { start: 10, end: 20, compacted: 30 }

  /** A tool part as the host hands it to the messages transform. */
  function toolPart(
    tool: string,
    options: { status?: string; time?: unknown; output?: string } = {},
  ) {
    return {
      type: 'tool',
      tool,
      callID: `${tool}-call`,
      state: {
        status: options.status ?? 'completed',
        input: {},
        output: options.output ?? `${tool} body`,
        time: 'time' in options ? options.time : { ...COMPACTED_TIME },
      },
    }
  }

  function messagesOf(...parts: unknown[]) {
    return { messages: [{ info: {}, parts }] }
  }

  test('clears the compacted flag of a completed systematic_skill part and keeps the rest of its time', () => {
    const part = toolPart('systematic_skill', { output: 'full skill body' })

    restoreCompactedSkillResults(messagesOf(part))

    expect(part.state.time).toEqual({ start: 10, end: 20 })
    expect(part.state.time).not.toHaveProperty('compacted')
    expect(part.state.output).toBe('full skill body')
    expect(part.state.status).toBe('completed')
  })

  test('assigns a fresh time object and leaves the old one as it was', () => {
    const original = { ...COMPACTED_TIME }
    const part = toolPart('systematic_skill', { time: original })

    restoreCompactedSkillResults(messagesOf(part))

    expect(part.state.time).not.toBe(original)
    expect(original).toEqual(COMPACTED_TIME)
  })

  test('leaves a compacted result of any other tool alone', () => {
    const read = toolPart('read')
    const skill = toolPart('systematic_skill')

    restoreCompactedSkillResults(messagesOf(read, skill))

    expect(read.state.time).toEqual(COMPACTED_TIME)
    expect(skill.state.time).not.toHaveProperty('compacted')
  })

  test('matches the exact tool name, not a prefix, suffix or the native skill tool', () => {
    const lookalikes = [
      toolPart('skill'),
      toolPart('systematic_skill_extra'),
      toolPart('my_systematic_skill'),
      toolPart('Systematic_Skill'),
    ]

    restoreCompactedSkillResults(messagesOf(...lookalikes))

    for (const part of lookalikes) {
      expect(part.state.time).toEqual(COMPACTED_TIME)
    }
  })

  test.each(['pending', 'running', 'error'])(
    'leaves a %s systematic_skill part untouched',
    (status) => {
      const part = toolPart('systematic_skill', { status })

      restoreCompactedSkillResults(messagesOf(part))

      expect(part.state.time).toEqual(COMPACTED_TIME)
    },
  )

  test('keeps the reference of state.time for a part that was never compacted', () => {
    const time = { start: 1, end: 2 }
    const part = toolPart('systematic_skill', { time })

    restoreCompactedSkillResults(messagesOf(part))

    expect(part.state.time).toBe(time)
  })

  test('applying it twice gives the same result as once', () => {
    const once = messagesOf(toolPart('systematic_skill'), toolPart('read'))
    const twice = messagesOf(toolPart('systematic_skill'), toolPart('read'))

    restoreCompactedSkillResults(once)
    restoreCompactedSkillResults(twice)
    restoreCompactedSkillResults(twice)

    expect(twice).toEqual(once)
  })

  test('keeps the messages array and each parts array as they were', () => {
    const output = messagesOf(toolPart('systematic_skill'))
    const messages = output.messages
    const parts = output.messages[0]?.parts

    restoreCompactedSkillResults(output)

    expect(output.messages).toBe(messages)
    expect(output.messages[0]?.parts).toBe(parts)
  })

  test('restores parts in every message of the request', () => {
    const first = toolPart('systematic_skill')
    const second = toolPart('systematic_skill')
    const output = {
      messages: [
        { info: {}, parts: [first] },
        { info: {}, parts: [{ type: 'text', text: 'hi' }, second] },
      ],
    }

    restoreCompactedSkillResults(output)

    expect(first.state.time).not.toHaveProperty('compacted')
    expect(second.state.time).not.toHaveProperty('compacted')
  })

  test.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'text'],
    ['no messages', {}],
    ['messages that is not an array', { messages: 'nope' }],
    ['a message that is not an object', { messages: [null, 3] }],
    ['a message without parts', { messages: [{ info: {} }] }],
    ['parts that is not an array', { messages: [{ info: {}, parts: {} }] }],
    ['parts that are not objects', { messages: [{ parts: [null, 'x', 4] }] }],
    [
      'a part without state',
      { messages: [{ parts: [{ type: 'tool', tool: 'systematic_skill' }] }] },
    ],
    [
      'a part whose state is not an object',
      {
        messages: [
          { parts: [{ type: 'tool', tool: 'systematic_skill', state: 'x' }] },
        ],
      },
    ],
  ])('leaves %s as it was without throwing', (_label, input) => {
    const before = structuredClone(input)

    expect(() => restoreCompactedSkillResults(input)).not.toThrow()
    expect(input).toEqual(before)
  })

  test.each([
    ['missing', undefined],
    ['a number', 7],
    ['null', null],
    ['an array', [1, 2]],
  ])(
    'leaves a completed systematic_skill part whose time is %s untouched',
    (_label, time) => {
      const part = toolPart('systematic_skill', { time })

      expect(() => restoreCompactedSkillResults(messagesOf(part))).not.toThrow()
      expect(part.state.time).toBe(time)
    },
  )

  test('does not treat a falsy compacted value as compacted', () => {
    const time = { start: 1, compacted: undefined }
    const part = toolPart('systematic_skill', { time })

    restoreCompactedSkillResults(messagesOf(part))

    expect(part.state.time).toBe(time)
  })
})

describe('createSkillOutputStore peek', () => {
  test('returns the stored output without consuming it', () => {
    const store = createSkillOutputStore()
    store.put('s', 'c', 'full-text')

    expect(store.peek('s', 'c')).toBe('full-text')
    expect(store.peek('s', 'c')).toBe('full-text')
    expect(store.take('s', 'c')).toBe('full-text')
    expect(store.peek('s', 'c')).toBeUndefined()
  })

  test('does not return an expired entry', () => {
    let currentTime = 0
    const store = createSkillOutputStore({
      ttlMs: 1000,
      now: () => currentTime,
    })
    store.put('s', 'c', 'full-text')
    currentTime = 2000

    expect(store.peek('s', 'c')).toBeUndefined()
  })

  test('is keyed by session and call together', () => {
    const store = createSkillOutputStore()
    store.put('s1', 'c', 'one')
    store.put('s2', 'c', 'two')

    expect(store.peek('s1', 'c')).toBe('one')
    expect(store.peek('s2', 'c')).toBe('two')
    expect(store.peek('s1', 'other')).toBeUndefined()
  })
})

describe('createSkillToolDescriptor', () => {
  let testDir: string

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-descriptor-'))
    for (const [name, body] of [
      ['alpha', '# Alpha\n\nTarget: $ARGUMENTS'],
      ['beta', '# Beta\n\nPlain body.'],
      ['ns:gamma', '# Gamma'],
    ] as const) {
      const dir = path.join(testDir, name.replace(':', '-'))
      fs.mkdirSync(dir)
      fs.writeFileSync(
        path.join(dir, 'SKILL.md'),
        `---\nname: ${name}\ndescription: ${name} skill\n---\n${body}\n`,
      )
    }
  })

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  test('describes the tool with the shared catalog description and a JSON Schema input', () => {
    const descriptor = createSkillToolDescriptor({
      bundledSkillsDir: testDir,
      disabledSkills: ['beta'],
    })
    const v1 = createSkillTool({
      bundledSkillsDir: testDir,
      disabledSkills: ['beta'],
    })

    expect(descriptor.name).toBe('systematic_skill')
    expect(descriptor.description).toBe(v1.description)
    expect(descriptor.description).toContain('systematic:alpha')
    expect(descriptor.description).not.toContain('systematic:beta')
    expect(descriptor.input).toMatchObject({
      type: 'object',
      required: ['name'],
      additionalProperties: false,
    })
    expect(Object.keys(descriptor.input.properties)).toEqual([
      'name',
      'arguments',
    ])
    expect(descriptor.input.properties.name.type).toBe('string')
    expect(descriptor.input.properties.arguments.type).toBe('string')
    // The name hint and the arguments hint are the ones the v1 tool shows.
    expect(JSON.stringify(descriptor.input)).toContain('available_skills')
    expect(JSON.stringify(descriptor.input)).toContain('$ARGUMENTS')
  })

  test('loads a skill by bare or prefixed name with the same output as the v1 tool', async () => {
    const options = { bundledSkillsDir: testDir, disabledSkills: [] }
    const descriptor = createSkillToolDescriptor(options)
    const v1 = createSkillTool(options)

    const bare = descriptor.load({ name: 'alpha' })
    const prefixed = descriptor.load({ name: 'systematic:alpha' })
    const expected = await v1.execute({ name: 'alpha' }, mockContext)

    expect(bare.output).toBe(expected as string)
    expect(prefixed.output).toBe(bare.output)
    // The permission resource is the bare skill name, whichever form was asked.
    expect(bare.skillName).toBe('alpha')
    expect(prefixed.skillName).toBe('alpha')
    expect(bare.title).toBe('Loaded skill: systematic:alpha')
    expect(bare.dir).toBe(path.join(testDir, 'alpha'))
  })

  test('a skill name that already has a colon keeps it', () => {
    const descriptor = createSkillToolDescriptor({
      bundledSkillsDir: testDir,
      disabledSkills: [],
    })

    const loaded = descriptor.load({ name: 'ns:gamma' })

    expect(loaded.skillName).toBe('ns:gamma')
    expect(loaded.output).toContain('<skill_content name="ns:gamma">')
  })

  test('substitutes arguments exactly as the v1 tool does', async () => {
    const options = { bundledSkillsDir: testDir, disabledSkills: [] }
    const descriptor = createSkillToolDescriptor(options)
    const v1 = createSkillTool(options)

    const loaded = descriptor.load({ name: 'alpha', arguments: 'the-thing' })

    expect(loaded.output).toContain('Target: the-thing')
    expect(loaded.output).toBe(
      (await v1.execute(
        { name: 'alpha', arguments: 'the-thing' },
        mockContext,
      )) as string,
    )
    // Omitting arguments leaves the placeholder, as the native tool does.
    expect(descriptor.load({ name: 'alpha' }).output).toContain('$ARGUMENTS')
  })

  test('a disabled skill is not found, with the v1 message listing what is available', () => {
    const descriptor = createSkillToolDescriptor({
      bundledSkillsDir: testDir,
      disabledSkills: ['beta'],
    })

    expect(() => descriptor.load({ name: 'systematic:beta' })).toThrow(
      'Skill "systematic:beta" not found. Available systematic skills: systematic:alpha, ns:gamma',
    )
  })

  test('an unknown skill throws the not-found message', () => {
    const descriptor = createSkillToolDescriptor({
      bundledSkillsDir: testDir,
      disabledSkills: [],
    })

    expect(() => descriptor.load({ name: 'nope' })).toThrow(
      'Skill "nope" not found.',
    )
  })
})
