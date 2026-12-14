import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { discoverSkills } from '../../src/lib/discovered-skills.ts'
import { interceptListings } from '../helpers/listing-intercept.ts'
import { withXdgConfigHome } from '../helpers/xdg-env.ts'

function writeSkill(
  dir: string,
  name: string,
  opts: { frontmatterName?: string; description?: string; extra?: string } = {},
): void {
  fs.mkdirSync(dir, { recursive: true })
  const frontmatterName = opts.frontmatterName ?? name
  const description = opts.description ?? `Description for ${name}`
  const extra = opts.extra ?? ''
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---
name: ${frontmatterName}
description: ${description}
${extra}---
# Body for ${name}
`,
  )
}

describe('discoverSkills', () => {
  let root: string
  let homeDir: string
  let projectDir: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-discovered-'))
    homeDir = path.join(root, 'home')
    projectDir = path.join(root, 'project')
    fs.mkdirSync(homeDir, { recursive: true })
    fs.mkdirSync(projectDir, { recursive: true })
    // mark projectDir as a git worktree root
    fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  test('happy path: discovers a skill in project .opencode/skills', () => {
    writeSkill(path.join(projectDir, '.opencode/skills/foo'), 'foo', {
      description: 'A project opencode skill',
    })

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result).toHaveLength(1)
    expect(result[0]?.name).toBe('foo')
    expect(result[0]?.description).toBe('A project opencode skill')
    expect(result[0]?.skillPath).toBe(
      path.join(projectDir, '.opencode/skills/foo/SKILL.md'),
    )
    expect(result[0]?.root).toBe('project-opencode')
    // body is read once at discovery (frontmatter stripped) so the inline
    // command-only path never re-reads the file.
    expect(result[0]?.body.trim()).toBe('# Body for foo')
  })

  test('precedence: .opencode wins over project .claude and global .claude', () => {
    // global claude
    writeSkill(path.join(homeDir, '.claude/skills/foo'), 'foo', {
      description: 'global claude version',
    })
    // project .claude at worktree root
    writeSkill(path.join(projectDir, '.claude/skills/foo'), 'foo', {
      description: 'project claude version',
    })
    // project .opencode: must win over both external sources
    writeSkill(path.join(projectDir, '.opencode/skills/foo'), 'foo', {
      description: 'project opencode version',
    })

    const result = discoverSkills({ startDir: projectDir, homeDir })
    const winners = result.filter((s) => s.name === 'foo')

    expect(winners).toHaveLength(1)
    expect(winners[0]?.skillPath).toBe(
      path.join(projectDir, '.opencode/skills/foo/SKILL.md'),
    )
    expect(winners[0]?.root).toBe('project-opencode')
    expect(winners[0]?.description).toBe('project opencode version')
  })

  test('multi-level up-walk: worktree-root .claude skill wins over subdir-level .claude skill', () => {
    const nested = path.join(projectDir, 'nested', 'deep')
    fs.mkdirSync(nested, { recursive: true })

    // same name at the subdir level and at the worktree root
    writeSkill(path.join(nested, '.claude/skills/foo'), 'foo', {
      description: 'subdir level version',
    })
    writeSkill(path.join(projectDir, '.claude/skills/foo'), 'foo', {
      description: 'worktree root version',
    })

    const result = discoverSkills({ startDir: nested, homeDir })
    const winners = result.filter((s) => s.name === 'foo')

    expect(winners).toHaveLength(1)
    expect(winners[0]?.skillPath).toBe(
      path.join(projectDir, '.claude/skills/foo/SKILL.md'),
    )
    expect(winners[0]?.description).toBe('worktree root version')
  })

  test('multi-level up-walk: a skill only present at a subdirectory level is still discovered', () => {
    const nested = path.join(projectDir, 'nested', 'deep')
    fs.mkdirSync(nested, { recursive: true })

    writeSkill(path.join(nested, '.claude/skills/subdir-only'), 'subdir-only')

    const result = discoverSkills({ startDir: nested, homeDir })

    expect(result.map((s) => s.name)).toContain('subdir-only')
    const found = result.find((s) => s.name === 'subdir-only')
    expect(found?.skillPath).toBe(
      path.join(nested, '.claude/skills/subdir-only/SKILL.md'),
    )
  })

  test('recursive external glob: skills nested more than one level under skills/ are discovered', () => {
    writeSkill(
      path.join(homeDir, '.agents/skills/nested/deep/foo'),
      'nested-deep-foo',
    )

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result.map((s) => s.name)).toContain('nested-deep-foo')
  })

  test('{skill,skills}: a skill under the singular .opencode/skill/ dir is found', () => {
    writeSkill(path.join(projectDir, '.opencode/skill/singular'), 'singular')

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result.map((s) => s.name)).toEqual(['singular'])
    expect(result[0]?.root).toBe('project-opencode')
  })

  test('dedup by frontmatter name, not directory name', () => {
    // dir named "alpha" but frontmatter name is "beta"
    writeSkill(path.join(projectDir, '.opencode/skills/alpha'), 'alpha', {
      frontmatterName: 'beta',
      description: 'alpha dir, beta name',
    })

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result).toHaveLength(1)
    expect(result[0]?.name).toBe('beta')
    expect(result[0]?.description).toBe('alpha dir, beta name')
  })

  test('frontmatter: disable-model-invocation surfaces in result', () => {
    writeSkill(path.join(projectDir, '.opencode/skills/cmdonly'), 'cmdonly', {
      extra: 'disable-model-invocation: true\n',
    })

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result).toHaveLength(1)
    expect(result[0]?.frontmatter.disableModelInvocation).toBe(true)
  })

  test('regex skip: invalid frontmatter name is skipped, others still discovered', () => {
    // invalid frontmatter name (uppercase, underscore) — dir name is irrelevant now
    writeSkill(path.join(projectDir, '.opencode/skills/Foo_Bar'), 'Foo_Bar', {
      frontmatterName: 'Foo_Bar',
    })
    writeSkill(path.join(projectDir, '.opencode/skills/valid-one'), 'valid-one')

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result).toHaveLength(1)
    expect(result[0]?.name).toBe('valid-one')
  })

  test('missing root: none of the roots exist returns empty array, no throw', () => {
    // remove project skill dirs; only .git exists
    const result = discoverSkills({ startDir: projectDir, homeDir })
    expect(result).toEqual([])
  })

  test('worktree walk: skills above the worktree root are not discovered', () => {
    const nested = path.join(projectDir, 'nested', 'deep')
    fs.mkdirSync(nested, { recursive: true })

    // skill above the git root (in root/, not in projectDir) should NOT be discovered
    writeSkill(path.join(root, '.opencode/skills/above'), 'above')
    // skill inside the project worktree root
    writeSkill(path.join(projectDir, '.opencode/skills/inside'), 'inside')

    const result = discoverSkills({ startDir: nested, homeDir })

    expect(result.map((s) => s.name)).toEqual(['inside'])
  })

  test('error path: unreadable SKILL.md (directory named SKILL.md) is skipped, discovery completes', () => {
    const skillDir = path.join(projectDir, '.opencode/skills/broken')
    fs.mkdirSync(skillDir, { recursive: true })
    // SKILL.md is a directory, not a file - simulates unreadable content
    fs.mkdirSync(path.join(skillDir, 'SKILL.md'), { recursive: true })

    writeSkill(path.join(projectDir, '.opencode/skills/ok'), 'ok')

    const result = discoverSkills({ startDir: projectDir, homeDir })

    expect(result.map((s) => s.name)).toEqual(['ok'])
  })

  test('reports bounded source issues without changing winning discovery results', () => {
    const skillDir = path.join(projectDir, '.opencode/skills/broken')
    fs.mkdirSync(skillDir, { recursive: true })
    fs.mkdirSync(path.join(skillDir, 'SKILL.md'), { recursive: true })

    const issues: string[] = []
    const result = discoverSkills({
      startDir: projectDir,
      homeDir,
      onIssue: (issue) => issues.push(issue),
    })

    expect(result).toEqual([])
    expect(issues).toEqual(['read-failed'])
  })

  test('configDir override: skills discovered from custom OpenCode config dir', () => {
    const configDir = path.join(root, 'custom-config')
    writeSkill(path.join(configDir, 'skills/customcfg'), 'customcfg')

    const result = discoverSkills({
      startDir: projectDir,
      homeDir,
      configDir,
    })

    expect(result.map((s) => s.name)).toEqual(['customcfg'])
    expect(result[0]?.root).toBe('global-opencode-config')
  })

  test('XDG_CONFIG_HOME: the default global config dir is $XDG_CONFIG_HOME/opencode, not <home>/.config/opencode', () => {
    const xdg = path.join(root, 'xdg')
    writeSkill(path.join(xdg, 'opencode/skills/fromxdg'), 'fromxdg')
    writeSkill(
      path.join(homeDir, '.config/opencode/skills/fromhome'),
      'fromhome',
    )

    const result = withXdgConfigHome(xdg, () =>
      discoverSkills({ startDir: projectDir, homeDir }),
    )

    expect(result.map((s) => s.name)).toEqual(['fromxdg'])
    expect(result[0]?.root).toBe('global-opencode-config')
  })

  test('XDG_CONFIG_HOME: an explicit configDir still wins', () => {
    const xdg = path.join(root, 'xdg')
    const configDir = path.join(root, 'custom-config')
    writeSkill(path.join(xdg, 'opencode/skills/fromxdg'), 'fromxdg')
    writeSkill(path.join(configDir, 'skills/explicit'), 'explicit')

    const result = withXdgConfigHome(xdg, () =>
      discoverSkills({ startDir: projectDir, homeDir, configDir }),
    )

    expect(result.map((s) => s.name)).toEqual(['explicit'])
  })

  test('no git worktree root: discovers a skill at startDir itself but does not climb to ancestors', () => {
    const noGitRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-nogit-'),
    )
    try {
      const startDir = path.join(noGitRoot, 'nested', 'start')
      fs.mkdirSync(startDir, { recursive: true })

      // Skill at startDir itself: should be discovered.
      writeSkill(path.join(startDir, '.claude/skills/foo'), 'foo')

      // Skill at a parent of startDir (no .git anywhere): must NOT be
      // discovered — the walk should not climb past startDir when there is
      // no git worktree root.
      writeSkill(path.join(noGitRoot, '.claude/skills/bar'), 'bar')

      const result = discoverSkills({ startDir, homeDir })

      expect(result.map((s) => s.name)).toEqual(['foo'])
    } finally {
      fs.rmSync(noGitRoot, { recursive: true, force: true })
    }
  })

  test('precedence: project .opencode/skills wins over global .config/opencode/skills', () => {
    writeSkill(path.join(homeDir, '.config/opencode/skills/foo'), 'foo', {
      description: 'global opencode config version',
    })
    writeSkill(path.join(projectDir, '.opencode/skills/foo'), 'foo', {
      description: 'project opencode version',
    })

    const result = discoverSkills({ startDir: projectDir, homeDir })
    const winners = result.filter((s) => s.name === 'foo')

    expect(winners).toHaveLength(1)
    expect(winners[0]?.root).toBe('project-opencode')
    expect(winners[0]?.skillPath).toBe(
      path.join(projectDir, '.opencode/skills/foo/SKILL.md'),
    )
  })

  test('precedence: project .opencode/skills wins over global .agents/skills', () => {
    writeSkill(path.join(homeDir, '.agents/skills/foo'), 'foo', {
      description: 'global agents version',
    })
    writeSkill(path.join(projectDir, '.opencode/skills/foo'), 'foo', {
      description: 'project opencode version',
    })

    const result = discoverSkills({ startDir: projectDir, homeDir })
    const winners = result.filter((s) => s.name === 'foo')

    expect(winners).toHaveLength(1)
    expect(winners[0]?.root).toBe('project-opencode')
    expect(winners[0]?.skillPath).toBe(
      path.join(projectDir, '.opencode/skills/foo/SKILL.md'),
    )
  })

  test('discovery: project-level .agents/skills skill is discovered with root project-agents', () => {
    writeSkill(path.join(projectDir, '.agents/skills/agent-only'), 'agent-only')

    const result = discoverSkills({ startDir: projectDir, homeDir })
    const found = result.find((s) => s.name === 'agent-only')

    expect(found).toBeDefined()
    expect(found?.root).toBe('project-agents')
    expect(found?.skillPath).toBe(
      path.join(projectDir, '.agents/skills/agent-only/SKILL.md'),
    )
  })

  test('opencodeConfigDirOverride: wins over everything, including the default global config dir', () => {
    writeSkill(path.join(homeDir, '.claude/skills/foo'), 'foo', {
      description: 'global claude version',
    })
    const overrideDir = path.join(root, 'env-override-config')
    writeSkill(path.join(overrideDir, 'skills/foo'), 'foo', {
      description: 'override config version',
    })

    const result = discoverSkills({
      startDir: projectDir,
      homeDir,
      opencodeConfigDirOverride: overrideDir,
    })
    const winners = result.filter((s) => s.name === 'foo')

    expect(winners).toHaveLength(1)
    expect(winners[0]?.description).toBe('override config version')
  })

  test('skipRoot: a skipped root is not scanned, so it cannot replace a skill of another root', () => {
    writeSkill(path.join(homeDir, '.claude/skills/foo'), 'foo', {
      description: 'global version',
    })
    writeSkill(path.join(projectDir, '.claude/skills/foo'), 'foo', {
      description: 'project version',
    })

    const all = discoverSkills({ startDir: projectDir, homeDir })
    expect(all.find((s) => s.name === 'foo')?.description).toBe(
      'project version',
    )

    const scanned: string[] = []
    const kept = discoverSkills({
      startDir: projectDir,
      homeDir,
      skipRoot: (root, dir) => {
        scanned.push(`${root}:${dir}`)
        return root === 'project-claude'
      },
    })
    expect(kept.find((s) => s.name === 'foo')?.description).toBe(
      'global version',
    )
    expect(scanned).toContain(`project-claude:${projectDir}`)
  })

  test('skipRoot: a skipped root has no file read', () => {
    writeSkill(path.join(projectDir, '.claude/skills/foo'), 'foo', {
      frontmatterName: 'Bad Name',
    })
    const issues: string[] = []
    discoverSkills({
      startDir: projectDir,
      homeDir,
      onIssue: (issue) => issues.push(issue),
    })
    expect(issues).toEqual(['source-invalid'])

    issues.length = 0
    discoverSkills({
      startDir: projectDir,
      homeDir,
      skipRoot: (root) => root === 'project-claude',
      onIssue: (issue) => issues.push(issue),
    })
    expect(issues).toEqual([])
  })

  describe('symlinks', () => {
    let userSkills: string
    let store: string

    beforeEach(() => {
      userSkills = path.join(homeDir, '.agents/skills')
      store = path.join(root, 'store')
      fs.mkdirSync(userSkills, { recursive: true })
      fs.mkdirSync(store, { recursive: true })
    })

    test('follows a symlinked skill directory in a user root', () => {
      writeSkill(path.join(store, 'brand-voice'), 'brand-voice')
      fs.symlinkSync(
        path.join(store, 'brand-voice'),
        path.join(userSkills, 'brand-voice'),
        'dir',
      )

      const result = discoverSkills({ startDir: projectDir, homeDir })

      expect(result.map((s) => s.name)).toEqual(['brand-voice'])
      expect(result[0]?.skillPath).toBe(
        path.join(userSkills, 'brand-voice', 'SKILL.md'),
      )
      expect(result[0]?.root).toBe('global-agents')
    })

    test('accepts a symlinked SKILL.md that resolves to a regular file', () => {
      writeSkill(path.join(store, 'real'), 'linked-file')
      fs.mkdirSync(path.join(userSkills, 'linked-file'))
      fs.symlinkSync(
        path.join(store, 'real', 'SKILL.md'),
        path.join(userSkills, 'linked-file', 'SKILL.md'),
        'file',
      )

      const result = discoverSkills({ startDir: projectDir, homeDir })

      expect(result.map((s) => s.name)).toEqual(['linked-file'])
    })

    test('skips a broken link without an issue and still finds other skills', () => {
      writeSkill(path.join(userSkills, 'good'), 'good')
      fs.symlinkSync(
        path.join(store, 'missing'),
        path.join(userSkills, 'dangling'),
        'dir',
      )
      fs.mkdirSync(path.join(userSkills, 'broken-file'))
      fs.symlinkSync(
        path.join(store, 'missing', 'SKILL.md'),
        path.join(userSkills, 'broken-file', 'SKILL.md'),
        'file',
      )
      const issues: string[] = []

      const result = discoverSkills({
        startDir: projectDir,
        homeDir,
        onIssue: (issue) => issues.push(issue),
      })

      expect(result.map((s) => s.name)).toEqual(['good'])
      expect(issues).toEqual([])
    })

    test('does not accept a SKILL.md link that resolves to a directory', () => {
      fs.mkdirSync(path.join(store, 'a-dir'))
      fs.mkdirSync(path.join(userSkills, 'odd'))
      fs.symlinkSync(
        path.join(store, 'a-dir'),
        path.join(userSkills, 'odd', 'SKILL.md'),
        'dir',
      )
      const issues: string[] = []

      const result = discoverSkills({
        startDir: projectDir,
        homeDir,
        onIssue: (issue) => issues.push(issue),
      })

      expect(result).toEqual([])
      expect(issues).toEqual([])
    })

    test('terminates on a self-referential link and lists each skill once', () => {
      writeSkill(path.join(userSkills, 'solo'), 'solo')
      // A link to the root's own ancestor, and a link to itself via the root.
      fs.symlinkSync(userSkills, path.join(userSkills, 'loop'), 'dir')
      fs.symlinkSync(homeDir, path.join(userSkills, 'solo', 'up'), 'dir')

      const result = discoverSkills({ startDir: projectDir, homeDir })

      expect(result.map((s) => s.name)).toEqual(['solo'])
    })

    test('two links that point at each other terminate', () => {
      fs.mkdirSync(path.join(store, 'a'))
      fs.mkdirSync(path.join(store, 'b'))
      fs.symlinkSync(path.join(store, 'b'), path.join(store, 'a', 'to-b'))
      fs.symlinkSync(path.join(store, 'a'), path.join(store, 'b', 'to-a'))
      writeSkill(path.join(store, 'a', 'skill-a'), 'skill-a')
      fs.symlinkSync(path.join(store, 'a'), path.join(userSkills, 'a'), 'dir')

      const result = discoverSkills({ startDir: projectDir, homeDir })

      expect(result.map((s) => s.name)).toEqual(['skill-a'])
    })

    test('lists a skill reachable directly and through a link once', () => {
      writeSkill(path.join(userSkills, 'direct'), 'direct')
      fs.symlinkSync(
        path.join(userSkills, 'direct'),
        path.join(userSkills, 'alias'),
        'dir',
      )
      const skillPaths: string[] = []

      const result = discoverSkills({ startDir: projectDir, homeDir })
      for (const skill of result) skillPaths.push(skill.skillPath)

      expect(result.map((s) => s.name)).toEqual(['direct'])
      expect(skillPaths).toHaveLength(1)
    })

    test('keeps the direct path when a skill is reachable through a link too', () => {
      // Several aliases at different names, so at least one is listed before
      // the direct path whatever order the filesystem lists in.
      const direct = path.join(userSkills, 'm-direct')
      for (const alias of ['a-alias', 'g-alias', 's-alias', 'z-alias']) {
        fs.symlinkSync(direct, path.join(userSkills, alias), 'dir')
      }
      writeSkill(direct, 'm-direct')

      const result = discoverSkills({ startDir: projectDir, homeDir })

      expect(result.map((s) => s.skillPath)).toEqual([
        path.join(direct, 'SKILL.md'),
      ])
    })

    for (const order of ['asc', 'desc'] as const) {
      test(`a deep alias does not hide a skill on a shallower direct path (listing order ${order})`, () => {
        // `a-deep` sorts before `z-direct`, so ascending order walks the deep
        // route first. Through the link at depth 8 `mid` is listed with depth
        // to spare, but the skill's SKILL.md would be at depth 11, past the
        // limit of 10; the direct route has it at depth 3.
        const direct = path.join(userSkills, 'z-direct')
        const deepDir = path.join(userSkills, 'a-deep', ...Array(7).fill('d'))
        fs.mkdirSync(deepDir, { recursive: true })
        fs.symlinkSync(direct, path.join(deepDir, 'link'), 'dir')
        writeSkill(path.join(direct, 'mid', 'skill'), 'hidden')

        const intercept = interceptListings({ order })
        try {
          const result = discoverSkills({ startDir: projectDir, homeDir })
          expect(result.map((s) => s.skillPath)).toEqual([
            path.join(direct, 'mid', 'skill', 'SKILL.md'),
          ])
        } finally {
          intercept.restore()
        }
      })
    }

    test('an alias does not change which of two same-named skills wins', () => {
      // Ascending order walks: alias of A, then B, then A's own directory. The
      // later one wins a name clash, so A must still be last.
      function skillsRoot(home: string): string {
        const dir = path.join(home, '.agents/skills')
        fs.mkdirSync(dir, { recursive: true })
        return dir
      }
      function build(home: string, withAlias: boolean): void {
        const dir = skillsRoot(home)
        if (withAlias) {
          fs.symlinkSync(
            path.join(dir, 'c-a'),
            path.join(dir, 'a-alias'),
            'dir',
          )
        }
        writeSkill(path.join(dir, 'b-b'), 'b-b', { frontmatterName: 'clash' })
        writeSkill(path.join(dir, 'c-a'), 'c-a', { frontmatterName: 'clash' })
      }
      const withAlias = path.join(root, 'with')
      const without = path.join(root, 'without')
      build(withAlias, true)
      build(without, false)

      const intercept = interceptListings({ order: 'asc' })
      try {
        const winner = (home: string) => {
          const result = discoverSkills({ startDir: projectDir, homeDir: home })
          return result.map((s) => ({
            name: s.name,
            file: path.relative(home, s.skillPath),
            body: s.body,
          }))
        }
        expect(winner(withAlias)).toEqual(winner(without))
        expect(winner(withAlias)[0]?.file).toBe('.agents/skills/c-a/SKILL.md')
      } finally {
        intercept.restore()
      }
    })

    test('a linked directory whose listing throws does not drop the skills of the root (injected EACCES)', () => {
      writeSkill(path.join(userSkills, 'good'), 'good')
      fs.mkdirSync(path.join(store, 'target'))
      fs.symlinkSync(
        path.join(store, 'target'),
        path.join(userSkills, 'bad'),
        'dir',
      )
      const intercept = interceptListings({
        failing: [path.join(userSkills, 'bad')],
      })
      try {
        const result = discoverSkills({ startDir: projectDir, homeDir })
        expect(result.map((s) => s.name)).toEqual(['good'])
      } finally {
        intercept.restore()
      }
    })

    test.skipIf(process.getuid?.() === 0)(
      'an unreadable linked directory does not drop the skills of the root',
      () => {
        writeSkill(path.join(userSkills, 'good'), 'good')
        const locked = path.join(store, 'locked-target')
        fs.mkdirSync(locked)
        fs.symlinkSync(locked, path.join(userSkills, 'bad'), 'dir')
        fs.chmodSync(locked, 0o111)
        try {
          const result = discoverSkills({ startDir: projectDir, homeDir })
          expect(result.map((s) => s.name)).toEqual(['good'])
        } finally {
          fs.chmodSync(locked, 0o755)
        }
      },
    )
  })
})
