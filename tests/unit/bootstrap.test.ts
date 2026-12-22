import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
  test,
} from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  applyBootstrapContent,
  composeBootstrapContent,
  composeSystemPromptWithBootstrap,
  computeBootstrapContentSafe,
  getBootstrapContent,
  INTERNAL_AGENT_SIGNATURES,
  readHarnessProfile,
  readWorktreePlacementRule,
} from '../../src/lib/bootstrap.ts'
import {
  buildCapabilitySnapshot,
  serializeCapabilitySnapshot,
} from '../../src/lib/capability-snapshot.ts'
import { loadConfig } from '../../src/lib/config.ts'
import type { DiagnosticNotice } from '../../src/lib/diagnostics.ts'
import { OPENCODE_V2_USAGE_TEMPLATE } from '../../src/lib/opencode-v2-bootstrap.ts'
import { resolveSkill } from '../../src/lib/skill-resolver.ts'

// ---------------------------------------------------------------------------
// getBootstrapContent
// ---------------------------------------------------------------------------

describe('getBootstrapContent', () => {
  let testDir: string

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-bootstrap-'))
  })

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  function makeBundledSkillsDir(usingSystematicBody?: string): string {
    const bundledSkillsDir = path.join(testDir, 'skills')
    fs.mkdirSync(bundledSkillsDir, { recursive: true })
    if (usingSystematicBody !== undefined) {
      fs.mkdirSync(path.join(bundledSkillsDir, 'using-systematic'))
      fs.writeFileSync(
        path.join(bundledSkillsDir, 'using-systematic', 'SKILL.md'),
        usingSystematicBody,
      )
    }
    return bundledSkillsDir
  }

  test('keeps the catalog-free bootstrap and system-prompt bytes unchanged after capability observation', () => {
    const skillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\ndescription: fixture\n---\nFixture bootstrap body',
    )
    const config = {
      bootstrap: { enabled: true },
      disabled_skills: [],
    }
    const deps = {
      bundledSkillsDir: skillsDir,
      profileBlock: 'Frozen profile block',
      usageTemplate: 'Frozen usage template',
    }

    const before = getBootstrapContent(config, deps)
    expect(before).not.toContain('<available_skills>')
    expect(before).not.toContain('<location>')
    const promptBefore = composeSystemPromptWithBootstrap(
      'Frozen system prompt',
      before,
    )
    const snapshot = buildCapabilitySnapshot({
      argv: ['systematic', 'capabilities'],
      clock: () => Date.parse('2026-08-13T12:34:56.000Z'),
      facts: [
        {
          factId: 'config-field-authority',
          fieldPath: 'bootstrap.enabled',
          kind: 'authority',
          sourceId: 'config:custom',
          status: 'available',
        },
      ],
      package: { name: '@fixture/systematic', version: '1.0.0' },
      roots: [{ id: 'cwd', path: testDir }],
      outputSink: () => undefined,
    })
    expect(serializeCapabilitySnapshot(snapshot)).toContain('config:custom')

    const after = getBootstrapContent(config, deps)
    const promptAfter = composeSystemPromptWithBootstrap(
      'Frozen system prompt',
      after,
    )

    expect(after).toBe(before)
    expect(promptAfter).toBe(promptBefore)
  })

  test('default config returns content with SYSTEMATIC_WORKFLOWS wrapper', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBootstrap body content here.',
    )
    const config = {
      bootstrap: { enabled: true, file: undefined },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }

    const content = getBootstrapContent(config, { bundledSkillsDir })

    expect(content).not.toBeNull()
    expect(content).toContain('<SYSTEMATIC_WORKFLOWS>')
    expect(content).toContain('</SYSTEMATIC_WORKFLOWS>')
    expect(content).toContain('Bootstrap body content here.')
    expect(content).toContain('**Skills naming:**')
    expect(content).toContain('Use the `skill` tool for non-Systematic skills')
    expect(content).not.toContain('**Tool Mapping for OpenCode:**')
  })

  test('custom usage template is included when provided without changing the default OpenCode template', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBootstrap body content here.',
    )
    const config = {
      bootstrap: { enabled: true, file: undefined },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }

    const content = getBootstrapContent(config, {
      bundledSkillsDir,
      usageTemplate: '**Pi-native guidance:**\n- use systematic_skill\n',
    })

    expect(content).not.toBeNull()
    expect(content).toContain('**Pi-native guidance:**')
    expect(content).not.toContain(
      'Use the `skill` tool for non-Systematic skills',
    )
  })

  test('inlines a profile after usage guidance and before the wrapper close', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBootstrap body content here.',
    )
    fs.mkdirSync(path.join(bundledSkillsDir, 'catalog-skill'))
    fs.writeFileSync(
      path.join(bundledSkillsDir, 'catalog-skill', 'SKILL.md'),
      '---\nname: catalog-skill\ndescription: Catalog entry\n---\nBody.',
    )
    const profile = 'PROFILE BLOCK'
    const content = getBootstrapContent(
      { bootstrap: { enabled: true }, disabled_skills: [] },
      {
        bundledSkillsDir,
        usageTemplate: 'USAGE TEMPLATE',
        profileBlock: profile,
      },
    )

    expect(content).not.toBeNull()
    const output = content as string
    expect(output.indexOf('USAGE TEMPLATE')).toBeLessThan(
      output.indexOf(profile),
    )
    expect(output.indexOf(profile)).toBeLessThan(
      output.indexOf('</SYSTEMATIC_WORKFLOWS>'),
    )
    expect(output).not.toContain('<available_skills>')
    expect(output).not.toContain('<location>')
  })

  test('reports missing harness profiles to stderr and returns null', () => {
    const bundledSkillsDir = makeBundledSkillsDir()
    const errors: unknown[][] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      expect(readHarnessProfile(bundledSkillsDir, 'missing')).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0]?.join(' ')).toContain('missing-profile.md')
      expect(errors[0]?.join(' ')).toContain('ENOENT')
    } finally {
      console.error = originalError
    }
  })

  test('reports profile read failures to stderr and still returns null', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBundled body',
    )
    const profileDir = path.join(
      bundledSkillsDir,
      'using-systematic/references/opencode-profile.md',
    )
    fs.mkdirSync(profileDir, { recursive: true })
    const errors: unknown[][] = []
    const originalError = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      expect(readHarnessProfile(bundledSkillsDir, 'opencode')).toBeNull()
      expect(errors).toHaveLength(1)
      expect(errors[0]?.join(' ')).toContain(profileDir)
      expect(errors[0]?.join(' ')).toContain('EISDIR')

      const content = getBootstrapContent(
        { bootstrap: { enabled: true }, disabled_skills: [] },
        { bundledSkillsDir },
      )
      expect(content).not.toBeNull()
      expect(content).not.toContain('PROFILE BLOCK')
    } finally {
      console.error = originalError
    }
  })

  test('resolves the claude-code harness profile', () => {
    const bundledSkillsDir = path.resolve(process.cwd(), 'skills')
    const profile = readHarnessProfile(bundledSkillsDir, 'claude-code')
    if (profile === null) {
      throw new Error('Expected claude-code harness profile to be found')
    }
    expect(profile).toContain('Claude Code Capability Profile')
  })

  test('real harness profiles do not contain bootstrap replacement sentinels', () => {
    const profilesDir = path.resolve(
      process.cwd(),
      'skills/using-systematic/references',
    )
    for (const name of ['opencode', 'opencode-v2', 'pi', 'claude-code']) {
      const profile = fs.readFileSync(
        path.join(profilesDir, `${name}-profile.md`),
        'utf8',
      )
      expect(profile).not.toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(profile).not.toContain('</SYSTEMATIC_WORKFLOWS>')
    }
  })

  test('the production-shaped OpenCode bootstrap inlines its profile and placement rule', () => {
    const bundledSkillsDir = path.resolve(process.cwd(), 'skills')
    // Same deps as src/index.ts passes: the rule is always supplied and the
    // gate lives in getBootstrapContent.
    const worktreePlacementRule = readWorktreePlacementRule(bundledSkillsDir)
    expect(worktreePlacementRule).not.toBeNull()
    const content = getBootstrapContent(
      { bootstrap: { enabled: true }, disabled_skills: [] },
      {
        bundledSkillsDir,
        worktreePlacementRule: worktreePlacementRule ?? undefined,
        profileBlock:
          readHarnessProfile(bundledSkillsDir, 'opencode') ?? undefined,
      },
    )
    expect(content).not.toBeNull()
    expect(content).toContain(worktreePlacementRule as string)
  })

  test('resolves the OpenCode v2 harness profile', () => {
    const bundledSkillsDir = path.resolve(process.cwd(), 'skills')
    const profile = readHarnessProfile(bundledSkillsDir, 'opencode-v2')
    if (profile === null) {
      throw new Error('Expected opencode-v2 harness profile to be found')
    }
    expect(profile).toContain('OpenCode v2 Capability Profile')
  })

  test('the production-shaped OpenCode v2 bootstrap inlines its profile and usage template', () => {
    const bundledSkillsDir = path.resolve(process.cwd(), 'skills')
    // Same call the v2 adapter makes: composition picks the profile and the
    // usage template; the v1 bootstrap above stays as it was.
    const content = composeBootstrapContent(
      { bootstrap: { enabled: true }, disabled_skills: [] },
      {
        bundledSkillsDir,
        profile: 'opencode-v2',
        usageTemplate: OPENCODE_V2_USAGE_TEMPLATE,
      },
    )
    expect(content).not.toBeNull()
    expect(content).toContain(OPENCODE_V2_USAGE_TEMPLATE)
    expect(content).toContain('# OpenCode v2 Capability Profile')
    expect(content).not.toContain('# OpenCode Capability Profile')
  })

  test('preserves marker-shaped profile text during Pi-style composition', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBootstrap body content here.',
    )
    const profile = 'literal <SYSTEMATIC_WORKFLOWS> marker text'
    const bootstrap = getBootstrapContent(
      { bootstrap: { enabled: true }, disabled_skills: [] },
      { bundledSkillsDir, profileBlock: profile },
    ) as string

    const composed = composeSystemPromptWithBootstrap(
      'Earlier prompt',
      bootstrap,
    )
    expect(composed).toContain(profile)
    expect(
      composeSystemPromptWithBootstrap(composed as string, bootstrap),
    ).toBe(composed)
  })

  test('applyBootstrapContent does not duplicate an inlined profile on rerun', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBootstrap body content here.',
    )
    const profile = 'PROFILE BLOCK'
    const bootstrap = getBootstrapContent(
      { bootstrap: { enabled: true }, disabled_skills: [] },
      { bundledSkillsDir, profileBlock: profile },
    ) as string
    const output = { system: ['Earlier prompt'] }

    applyBootstrapContent(output, bootstrap)
    applyBootstrapContent(output, bootstrap)

    const [systemPrompt = ''] = output.system
    expect(systemPrompt.split(profile)).toHaveLength(2)
    expect(systemPrompt.split('<SYSTEMATIC_WORKFLOWS>')).toHaveLength(2)
  })

  test('config.bootstrap.enabled = false returns null', () => {
    const bundledSkillsDir = makeBundledSkillsDir('body')
    const config = {
      bootstrap: { enabled: false, file: undefined },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }
    expect(getBootstrapContent(config, { bundledSkillsDir })).toBeNull()
  })

  test('custom config.bootstrap.file returns the file contents verbatim when it exists', () => {
    const bundledSkillsDir = makeBundledSkillsDir('bundled body')
    const customPath = path.join(testDir, 'custom-bootstrap.md')
    fs.writeFileSync(customPath, 'CUSTOM bootstrap override content')

    const config = {
      bootstrap: { enabled: true, file: customPath },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }
    const content = getBootstrapContent(config, { bundledSkillsDir })

    expect(content).toBe('CUSTOM bootstrap override content')
    // Must NOT be wrapped with <SYSTEMATIC_WORKFLOWS> when using a custom file.
    expect(content).not.toContain('<SYSTEMATIC_WORKFLOWS>')
  })

  test('custom config.bootstrap.file with ~/ prefix expands to the home directory', () => {
    const bundledSkillsDir = makeBundledSkillsDir('bundled body')
    // Bun ignores in-process HOME changes, so point `os.homedir` at a temp home
    // instead of writing into the developer's real one.
    const isolatedHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-bootstrap-home-'),
    )
    const homeFilename = 'bootstrap.md'
    fs.writeFileSync(
      path.join(isolatedHome, homeFilename),
      'HOME-DIR bootstrap',
    )
    const homedir = spyOn(os, 'homedir').mockReturnValue(isolatedHome)
    try {
      const config = {
        bootstrap: { enabled: true, file: `~/${homeFilename}` },
        disabled_skills: [] as string[],
        disabled_agents: [] as string[],
        disabled_commands: [] as string[],
      }
      expect(getBootstrapContent(config, { bundledSkillsDir })).toBe(
        'HOME-DIR bootstrap',
      )
    } finally {
      homedir.mockRestore()
      fs.rmSync(isolatedHome, { recursive: true, force: true })
    }
  })

  test('custom config.bootstrap.file pointing to nonexistent path falls through to the bundled skill', () => {
    // CORRECTNESS: bootstrap.ts:40-47 does not return early when the custom
    // file is missing — it falls through to the bundled using-systematic path.
    // This test locks in that intentional fallback. Change only with a
    // behavior change (e.g., return null on missing custom file).
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBundled body',
    )
    const config = {
      bootstrap: {
        enabled: true,
        file: path.join(testDir, 'does-not-exist.md'),
      },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }
    const content = getBootstrapContent(config, { bundledSkillsDir })
    expect(content).not.toBeNull()
    expect(content).toContain('<SYSTEMATIC_WORKFLOWS>')
    expect(content).toContain('Bundled body')
    expect(content).not.toContain('<available_skills>')
    expect(content).not.toContain('<location>')
  })

  test('zero discoverable skills and all skills disabled produce the same catalog-free bootstrap', () => {
    const usingSystematicBody =
      '---\nname: using-systematic\n---\nBootstrap body'
    const bundledSkillsDir = makeBundledSkillsDir(usingSystematicBody)
    const zeroSkills = getBootstrapContent(
      { bootstrap: { enabled: true }, disabled_skills: [] },
      { bundledSkillsDir },
    )

    const disabledSkillDir = path.join(bundledSkillsDir, 'disabled-skill')
    fs.mkdirSync(disabledSkillDir)
    fs.writeFileSync(
      path.join(disabledSkillDir, 'SKILL.md'),
      '---\nname: disabled-skill\ndescription: Disabled\n---\nBody.',
    )

    const allDisabled = getBootstrapContent(
      {
        bootstrap: { enabled: true },
        disabled_skills: ['using-systematic', 'disabled-skill'],
      },
      { bundledSkillsDir },
    )

    expect(zeroSkills).toBe(allDisabled)
    expect(zeroSkills).toContain('<SYSTEMATIC_WORKFLOWS>')
    expect(zeroSkills).toContain('</SYSTEMATIC_WORKFLOWS>')
    expect(zeroSkills).not.toContain('<available_skills>')
    expect(zeroSkills).not.toContain('<location>')
    expect(zeroSkills).not.toContain('\n\n\n')
  })

  test('returns null when using-systematic/SKILL.md is missing from bundledSkillsDir', () => {
    const bundledSkillsDir = makeBundledSkillsDir() // no SKILL.md
    const config = {
      bootstrap: { enabled: true, file: undefined },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }
    expect(getBootstrapContent(config, { bundledSkillsDir })).toBeNull()
  })

  test('strips YAML frontmatter from the bundled skill content', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\ndescription: Test skill\n---\n\nActual body content.',
    )
    const config = {
      bootstrap: { enabled: true, file: undefined },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }
    const content = getBootstrapContent(config, { bundledSkillsDir })

    expect(content).not.toBeNull()
    expect(content).toContain('Actual body content.')
    expect(content).not.toContain('---')
    expect(content).not.toContain('description: Test skill')
  })

  test('skill-usage template does not embed bundledSkillsDir as a raw path', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nbody',
    )
    const config = {
      bootstrap: { enabled: true, file: undefined },
      disabled_skills: [] as string[],
      disabled_agents: [] as string[],
      disabled_commands: [] as string[],
    }
    const content = getBootstrapContent(config, { bundledSkillsDir })

    expect(content).not.toBeNull()
    // The skill-usage prose must not embed the raw path.
    const skillUsageHeading = '**Skills naming:**'
    const skillUsageStart = (content ?? '').indexOf(skillUsageHeading)
    expect(skillUsageStart).toBeGreaterThan(-1)
    const afterHeading = (content ?? '').slice(skillUsageStart)
    expect(afterHeading).not.toContain(bundledSkillsDir)
    expect(content).toContain(
      'Bundled skills ship with the Systematic plugin and are discoverable via `systematic_skill`.',
    )
  })
})

describe('harness profile size budget', () => {
  test('keeps every inlined OpenCode and Pi profile below the compact bootstrap budget', () => {
    const profilesDir = path.resolve(
      process.cwd(),
      'skills/using-systematic/references',
    )
    const sizes = ['opencode', 'opencode-v2', 'pi'].map((name) => {
      const contents = fs.readFileSync(
        path.join(profilesDir, `${name}-profile.md`),
        'utf8',
      )
      return { name, size: contents.length }
    })

    // Keep each profile compact so every session gets capability routing
    // without making the bootstrap disproportionately large. The ceiling rose
    // from 4000 to 5000 characters when each profile gained its dispatch and
    // continuation section, the one place the orchestrating skills cite. The
    // OpenCode v2 profile is budgeted too: it is injected into every v2 session.
    for (const { name, size } of sizes) {
      expect(size, `${name} profile size`).toBeLessThan(5000)
    }
  })
})

// ---------------------------------------------------------------------------
// INTERNAL_AGENT_SIGNATURES skip heuristic (src/index.ts:91-97)
// ---------------------------------------------------------------------------

describe('INTERNAL_AGENT_SIGNATURES skip heuristic', () => {
  test('exports the 4 documented signatures', () => {
    expect(INTERNAL_AGENT_SIGNATURES).toEqual([
      'You are a title generator',
      'You are a helpful AI assistant tasked with summarizing conversations',
      'Summarize what was done in this conversation',
      'You are a context summarization agent',
    ])
  })
})

describe('computeBootstrapContentSafe', () => {
  let testDir: string

  beforeEach(() => {
    testDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-bootstrap-safe-'),
    )
  })

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  function makeBundledSkillsDir(usingSystematicBody?: string): string {
    const bundledSkillsDir = path.join(testDir, 'skills')
    fs.mkdirSync(bundledSkillsDir, { recursive: true })
    if (usingSystematicBody !== undefined) {
      fs.mkdirSync(path.join(bundledSkillsDir, 'using-systematic'))
      fs.writeFileSync(
        path.join(bundledSkillsDir, 'using-systematic', 'SKILL.md'),
        usingSystematicBody,
      )
    }
    return bundledSkillsDir
  }

  it('returns bootstrap content string for a valid bundled skills dir', () => {
    const bundledSkillsDir = makeBundledSkillsDir(
      '---\nname: using-systematic\n---\nBody content.',
    )
    const content = computeBootstrapContentSafe({ bundledSkillsDir })
    expect(content).not.toBeNull()
    expect(content).toContain('<SYSTEMATIC_WORKFLOWS>')
    expect(content).toContain('Body content.')
  })

  it('returns null (not throws) when using-systematic/SKILL.md is missing', () => {
    const bundledSkillsDir = makeBundledSkillsDir() // no SKILL.md
    expect(() =>
      computeBootstrapContentSafe({ bundledSkillsDir }),
    ).not.toThrow()
    expect(computeBootstrapContentSafe({ bundledSkillsDir })).toBeNull()
  })

  it('returns null (not throws) when bundledSkillsDir itself does not exist', () => {
    const missingDir = path.join(testDir, 'does-not-exist')
    expect(() =>
      computeBootstrapContentSafe({ bundledSkillsDir: missingDir }),
    ).not.toThrow()
    expect(
      computeBootstrapContentSafe({ bundledSkillsDir: missingDir }),
    ).toBeNull()
  })

  it('returns null (not throws) for a malformed/unreadable using-systematic SKILL.md fixture', () => {
    // Real temp-dir fixture: create using-systematic as a directory named
    // SKILL.md instead of a file, so fs.readFileSync throws EISDIR.
    const bundledSkillsDir = path.join(testDir, 'skills')
    fs.mkdirSync(path.join(bundledSkillsDir, 'using-systematic'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(bundledSkillsDir, 'using-systematic', 'SKILL.md'), {
      recursive: true,
    })
    expect(() =>
      computeBootstrapContentSafe({ bundledSkillsDir }),
    ).not.toThrow()
    expect(computeBootstrapContentSafe({ bundledSkillsDir })).toBeNull()
  })

  it('reports failures once and still returns null when the reporter throws', () => {
    const bundledSkillsDir = makeBundledSkillsDir()
    fs.mkdirSync(path.join(bundledSkillsDir, 'using-systematic'), {
      recursive: true,
    })
    fs.mkdirSync(path.join(bundledSkillsDir, 'using-systematic', 'SKILL.md'), {
      recursive: true,
    })

    let reportCalls = 0

    const result = computeBootstrapContentSafe({ bundledSkillsDir }, () => {
      reportCalls++
      throw new Error('reporter failure')
    })

    expect(reportCalls).toBe(1)
    expect(result).toBeNull()
  })
})

describe('composeSystemPromptWithBootstrap', () => {
  it('preserves earlier extension marker bytes exactly when appending the Systematic snapshot', () => {
    const existing =
      'You are a primary agent. Earlier extension contribution: <SYSTEMATIC_WORKFLOWS>example</SYSTEMATIC_WORKFLOWS>'
    const bootstrap = '<SYSTEMATIC_WORKFLOWS>\nContent\n</SYSTEMATIC_WORKFLOWS>'

    const result = composeSystemPromptWithBootstrap(existing, bootstrap)

    expect(result).not.toBeNull()
    expect(result).toBe(`${existing}\n\n${bootstrap}`)
  })

  it('returns the existing prompt unchanged when it already ends with the same snapshot', () => {
    const bootstrap = '<SYSTEMATIC_WORKFLOWS>\nContent\n</SYSTEMATIC_WORKFLOWS>'
    const existing = `Earlier.\n\n${bootstrap}`

    const result = composeSystemPromptWithBootstrap(existing, bootstrap)

    expect(result).toBe(existing)
  })

  it('handles an empty existing prompt by using bootstrap content alone', () => {
    const bootstrap = '<SYSTEMATIC_WORKFLOWS>\nContent\n</SYSTEMATIC_WORKFLOWS>'
    const result = composeSystemPromptWithBootstrap('', bootstrap)
    expect(result).toBe(bootstrap)
  })

  it('returns the existing prompt unchanged when bootstrap content is null', () => {
    const existing = 'You are a primary agent. Earlier extension contribution.'
    const result = composeSystemPromptWithBootstrap(existing, null)
    expect(result).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Worktree placement rule
// ---------------------------------------------------------------------------

describe('worktree placement rule', () => {
  const bundledSkillsDir = path.resolve(process.cwd(), 'skills')
  // Read from the shipped file, so rewording the rule does not fail these
  // tests: they check where the rule is placed, not what it says.
  const RULE_TEXT = readWorktreePlacementRule(bundledSkillsDir) ?? ''
  if (RULE_TEXT === '') throw new Error('worktree placement rule is missing')

  // `loadConfig` reads `os.homedir()/.config/opencode/systematic.json(c)`, and
  // Bun ignores in-process HOME changes, so swap `os.homedir` the way
  // tests/unit/pi.test.ts does. Without it a developer's real
  // `disabled_skills` changes the result.
  let isolatedHome: string
  const realHomedir = os.homedir
  const realConfigDir = process.env.OPENCODE_CONFIG_DIR
  const tempDirs: string[] = []

  beforeAll(() => {
    isolatedHome = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-bootstrap-home-'),
    )
    os.homedir = () => isolatedHome
    delete process.env.OPENCODE_CONFIG_DIR
  })

  afterAll(() => {
    os.homedir = realHomedir
    if (realConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = realConfigDir
    fs.rmSync(isolatedHome, { recursive: true, force: true })
    for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
  })

  function projectWithConfig(config: unknown): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-rule-proj-'))
    tempDirs.push(dir)
    fs.mkdirSync(path.join(dir, '.opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, '.opencode/systematic.json'),
      JSON.stringify(config),
    )
    return dir
  }

  /** Mirrors src/index.ts: real loadConfig, rule always supplied. */
  function openCodeBootstrap(config: unknown): string | null {
    const loaded = loadConfig(projectWithConfig(config))
    return getBootstrapContent(loaded, {
      bundledSkillsDir,
      worktreePlacementRule:
        readWorktreePlacementRule(bundledSkillsDir) ?? undefined,
      profileBlock:
        readHarnessProfile(bundledSkillsDir, 'opencode') ?? undefined,
    })
  }

  function countOf(haystack: string, needle: string): number {
    return haystack.split(needle).length - 1
  }

  describe('rule file', () => {
    test('the bare skill name resolves through the systematic_skill resolver', () => {
      const skill = resolveSkill(
        { bundledSkillsDir, disabledSkills: [] },
        'git-worktree',
      )
      expect(skill.name).toBe('git-worktree')
    })

    test('a missing rule file logs an error and returns null', () => {
      const emptyDir = fs.mkdtempSync(
        path.join(os.tmpdir(), 'systematic-rule-'),
      )
      tempDirs.push(emptyDir)
      const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(readWorktreePlacementRule(emptyDir)).toBeNull()
        expect(errorSpy).toHaveBeenCalledTimes(1)
      } finally {
        errorSpy.mockRestore()
      }
    })
  })

  describe('OpenCode composition through the real loadConfig', () => {
    test('with no config the bootstrap carries the rule once, after the usage template and before the profile', () => {
      const content = openCodeBootstrap({}) as string
      expect(content).not.toBeNull()
      expect(countOf(content, RULE_TEXT)).toBe(1)
      const usageEnd = content.indexOf(
        'Bundled skills ship with the Systematic plugin and are discoverable via `systematic_skill`.',
      )
      const rule = content.indexOf(RULE_TEXT)
      const profile = content.indexOf('# OpenCode Capability Profile')
      expect(usageEnd).toBeGreaterThan(-1)
      expect(profile).toBeGreaterThan(-1)
      expect(rule).toBeGreaterThan(usageEnd)
      expect(rule).toBeLessThan(profile)
    })

    test('disabling git-worktree removes the rule and nothing else', () => {
      const withRule = openCodeBootstrap({}) as string
      const without = openCodeBootstrap({
        disabled_skills: ['git-worktree'],
      }) as string
      expect(without).not.toContain(RULE_TEXT)
      expect(without).not.toContain('.worktrees/<branch>')
      expect(without).toBe(withRule.replace(`\n\n${RULE_TEXT}`, ''))
    })

    test('disabling a different skill keeps the rule', () => {
      const content = openCodeBootstrap({
        disabled_skills: ['ce:plan'],
      }) as string
      expect(countOf(content, RULE_TEXT)).toBe(1)
    })

    test('a qualified systematic:git-worktree entry fails config load instead of silently disabling the rule', () => {
      // The strict project read: the default read skips a failing project
      // file (the rule then stays on), and the schema error is the same.
      expect(() =>
        loadConfig(
          projectWithConfig({ disabled_skills: ['systematic:git-worktree'] }),
          { projectFailure: 'throw' },
        ),
      ).toThrow(/Unrecognized skill name 'systematic:git-worktree'/)
    })

    test('bootstrap.enabled false returns null', () => {
      expect(openCodeBootstrap({ bootstrap: { enabled: false } })).toBeNull()
    })

    test('an existing custom bootstrap.file is returned verbatim with no rule', () => {
      const customPath = path.join(isolatedHome, 'custom-bootstrap.md')
      fs.writeFileSync(customPath, 'CUSTOM bootstrap override content')
      const content = openCodeBootstrap({
        bootstrap: { enabled: true, file: customPath },
      })
      expect(content).toBe('CUSTOM bootstrap override content')
    })

    test('a missing custom bootstrap.file falls through to the bundled body, rule included once', () => {
      const content = openCodeBootstrap({
        bootstrap: {
          enabled: true,
          file: path.join(isolatedHome, 'does-not-exist.md'),
        },
      }) as string
      expect(content).toContain('<SYSTEMATIC_WORKFLOWS>')
      expect(countOf(content, RULE_TEXT)).toBe(1)
    })
  })

  describe('computeBootstrapContentSafe (Pi composition)', () => {
    test('carries the rule once by default and drops it only when git-worktree is disabled', () => {
      const deps = { bundledSkillsDir, worktreePlacementRule: RULE_TEXT }
      const withRule = computeBootstrapContentSafe(deps) as string
      expect(countOf(withRule, RULE_TEXT)).toBe(1)

      const without = computeBootstrapContentSafe(deps, undefined, [
        'git-worktree',
      ]) as string
      expect(without).not.toContain(RULE_TEXT)
      expect(without).toBe(withRule.replace(`\n\n${RULE_TEXT}`, ''))

      const other = computeBootstrapContentSafe(deps, undefined, [
        'ce:plan',
      ]) as string
      expect(other).toBe(withRule)
    })
  })
})

// ---------------------------------------------------------------------------
// Reader diagnostics
// ---------------------------------------------------------------------------

describe('bootstrap reader diagnostics', () => {
  let testDir: string
  let skillsDir: string

  beforeEach(() => {
    testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-bootstrap-'))
    // No packaged references at all, so both reads fail.
    skillsDir = path.join(testDir, 'skills')
  })

  afterEach(() => {
    fs.rmSync(testDir, { recursive: true, force: true })
  })

  const profilePath = (name: string) =>
    path.join(skillsDir, 'using-systematic/references', `${name}-profile.md`)
  const rulePath = () =>
    path.join(skillsDir, 'using-systematic/references/worktree-placement.md')
  const missing = (file: string) =>
    `ENOENT: no such file or directory, open '${file}'`

  const profileLine = () =>
    `Failed to read harness profile ${profilePath('opencode')}: ${missing(profilePath('opencode'))}`
  const ruleLine = () =>
    `Failed to read worktree placement rule ${rulePath()}: ${missing(rulePath())}`

  test('prints each failed read once to stderr, as one argument', () => {
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(readWorktreePlacementRule(skillsDir)).toBeNull()
      expect(readHarnessProfile(skillsDir, 'opencode')).toBeNull()
      expect(errorSpy.mock.calls as unknown[][]).toEqual([
        [ruleLine()],
        [profileLine()],
      ])
    } finally {
      errorSpy.mockRestore()
    }
  })

  test('hands each failed read to a reporter, as a stopped feature, and prints nothing', () => {
    const reported: [string, DiagnosticNotice][] = []
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      composeBootstrapContent(
        { bootstrap: { enabled: true }, disabled_skills: [] },
        {
          bundledSkillsDir: skillsDir,
          profile: 'opencode',
          report: (line, notice) => reported.push([line, notice]),
        },
      )
      expect(errorSpy.mock.calls).toEqual([])
    } finally {
      errorSpy.mockRestore()
    }

    expect(reported).toEqual([
      [
        ruleLine(),
        {
          noticeClass: 'degraded',
          identity: {
            kind: 'worktree-rule-unreadable',
            subject: 'worktree-placement.md',
          },
          toast:
            'The worktree placement rule could not be read, so it is missing from the system prompt: worktree-placement.md (ENOENT). Reinstall Systematic.',
        },
      ],
      [
        profileLine(),
        {
          noticeClass: 'degraded',
          identity: {
            kind: 'harness-profile-unreadable',
            subject: 'opencode-profile.md',
          },
          toast:
            'The opencode harness profile could not be read, so its guidance is missing from the system prompt: opencode-profile.md (ENOENT). Reinstall Systematic.',
        },
      ],
    ])
  })

  function compose(bootstrap: boolean, disabledSkills: string[] = []) {
    const subjects: string[] = []
    const content = composeBootstrapContent(
      { bootstrap: { enabled: bootstrap }, disabled_skills: disabledSkills },
      {
        bundledSkillsDir: skillsDir,
        profile: 'opencode',
        report: (_line, notice) => subjects.push(notice.identity.subject),
      },
    )
    return { content, subjects }
  }

  test('reads and reports nothing when the bootstrap is disabled', () => {
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    const readSpy = spyOn(fs, 'readFileSync')
    try {
      expect(compose(false)).toEqual({ content: null, subjects: [] })
      expect(readSpy).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      readSpy.mockRestore()
      errorSpy.mockRestore()
    }
  })

  test('does not read the placement rule when git-worktree is disabled', () => {
    expect(compose(true, ['git-worktree']).subjects).toEqual([
      'opencode-profile.md',
    ])
  })

  function composeWithFile(file: string) {
    const subjects: string[] = []
    const content = composeBootstrapContent(
      { bootstrap: { enabled: true, file }, disabled_skills: [] },
      {
        bundledSkillsDir: skillsDir,
        profile: 'opencode',
        report: (_line, notice) => subjects.push(notice.identity.subject),
      },
    )
    return { content, subjects }
  }

  test('reports nothing for unreadable packaged files a custom file replaces', () => {
    const file = path.join(testDir, 'custom.md')
    fs.writeFileSync(file, 'Custom bootstrap\n')
    const errorSpy = spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(composeWithFile(file)).toEqual({
        content: 'Custom bootstrap\n',
        subjects: [],
      })
      expect(errorSpy).not.toHaveBeenCalled()
    } finally {
      errorSpy.mockRestore()
    }
  })

  test('falls back to the packaged block, with its report, when the custom file is absent', () => {
    const references = path.join(skillsDir, 'using-systematic/references')
    fs.mkdirSync(references, { recursive: true })
    fs.writeFileSync(
      path.join(skillsDir, 'using-systematic/SKILL.md'),
      '---\nname: using-systematic\n---\nPackaged body',
    )
    fs.writeFileSync(rulePath(), 'Placement rule')

    const { content, subjects } = composeWithFile(
      path.join(testDir, 'absent.md'),
    )

    expect(content).toContain('Packaged body')
    expect(content).toContain('Placement rule')
    expect(subjects).toEqual(['opencode-profile.md'])
  })

  test('throws EISDIR for a custom path that is a directory, reading no packaged file', () => {
    const directory = path.join(testDir, 'not-a-file')
    fs.mkdirSync(directory)
    const subjects: string[] = []

    expect(() =>
      composeBootstrapContent(
        {
          bootstrap: { enabled: true, file: directory },
          disabled_skills: [],
        },
        {
          bundledSkillsDir: skillsDir,
          profile: 'opencode',
          report: (_line, notice) => subjects.push(notice.identity.subject),
        },
      ),
    ).toThrow('EISDIR')
    expect(subjects).toEqual([])
  })

  test('returns the same value when the reporter throws', () => {
    const report = () => {
      throw new Error('sink broke')
    }

    expect(readWorktreePlacementRule(skillsDir, report)).toBeNull()
    expect(readHarnessProfile(skillsDir, 'opencode', report)).toBeNull()
  })
})
