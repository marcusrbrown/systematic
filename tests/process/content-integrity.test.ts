import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'

import path from 'node:path'

import { checkContentIntegrity } from '../../scripts/content-integrity.ts'
import {
  FIXTURE_PLUGIN_HOOKS,
  KNOWLEDGE_BASE,
  makeFixtureRepo,
  OPENCODE_V1_ADAPTER,
  REPO_ROOT,
  solutionFrontmatter,
  writeAgent,
  writeCompliantSkill,
  writeFile,
  writePluginEntryPoint,
  writeSchemaFixture,
  writeSkill,
} from '../helpers/content-integrity-shared.js'

const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/content-integrity.ts')

describe('checkContentIntegrity — hook parity wiring', () => {
  test('surfaces hook parity violations and counts them toward the gate exit status', () => {
    const root = makeFixtureRepo()
    try {
      writePluginEntryPoint(root, FIXTURE_PLUGIN_HOOKS)
      writeFile(
        root,
        'ARCHITECTURE.md',
        'The plugin registers three hooks:\n' +
          '- **`config`**\n' +
          '- **`tool`**\n' +
          '- **`event`**\n',
      )

      const result = checkContentIntegrity(root)

      expect(result.hookParityViolations).toHaveLength(1)
      expect(result.hookParityViolations[0]?.missingHooks).toContain(
        'tool.execute.before',
      )

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
      expect(proc.stderr.toString()).toContain('Plugin hook parity violations')
      expect(proc.stderr.toString()).toContain('tool.execute.before')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity — codemap completeness wiring', () => {
  test('counts codemap violations and the CLI exits non-zero when an entry is removed', () => {
    const root = makeFixtureRepo()
    try {
      writeFile(root, 'src/lib/alpha.ts', 'export const alpha = true\n')
      writePluginEntryPoint(root, FIXTURE_PLUGIN_HOOKS)
      // The hook inventory now lives in a lib module, so register it and leave
      // only `alpha.ts` missing from the codemap.
      writeFile(
        root,
        'ARCHITECTURE.md',
        `## Codemap\n- \`${OPENCODE_V1_ADAPTER}\` — v1 adapter\n\n## Invariants\n`,
      )

      const result = checkContentIntegrity(root)

      expect(result.codemapCompletenessViolations).toHaveLength(1)
      expect(result.codemapCompletenessViolations[0]?.module).toBe(
        'src/lib/alpha.ts',
      )

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
      expect(proc.stderr.toString()).toContain(
        'Architecture codemap completeness violations',
      )
      expect(proc.stderr.toString()).toContain('src/lib/alpha.ts')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity — library module-table completeness wiring', () => {
  test('surfaces module-table violations in the aggregate result', () => {
    const root = makeFixtureRepo()
    try {
      writeFile(root, 'src/lib/alpha.ts', 'export const alpha = true\n')
      writeFile(root, 'src/lib/AGENTS.md', '## Modules\n')

      const result = checkContentIntegrity(root)

      expect(result.libModuleTableCompletenessViolations).toMatchObject([
        {
          kind: 'missing-from-table',
          module: 'alpha.ts',
        },
      ])

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
      expect(proc.stderr.toString()).toContain(
        'Library module-table completeness violations',
      )
      expect(proc.stderr.toString()).toContain('alpha.ts')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkStaleSkillLoadNames', () => {
  test('is wired into checkContentIntegrity and fails the CLI', () => {
    const root = makeFixtureRepo()
    try {
      writeCompliantSkill(root, 'foo', 'Load `ce-plan` next.\n')
      const result = checkContentIntegrity(root)
      expect(result.staleSkillLoadNameViolations).toHaveLength(1)
      expect(result.phantomSkillRefs).toEqual([])

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
      const stderr = new TextDecoder().decode(proc.stderr)
      expect(stderr).toContain('Stale skill load names')
      expect(stderr).toContain('skills/foo/SKILL.md:5')
      expect(stderr).toContain('ce:plan')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity — agentTemperatureViolations wiring', () => {
  test('agentTemperatureViolations counts toward totalViolations (CLI exits 1)', () => {
    // Proves the wiring end-to-end: agentTemperatureViolations must cause the
    // CLI to exit 1. A result with only agentTemperatureViolations non-empty
    // and all other arrays empty must produce a non-zero exit — deleting the
    // agentTemperatureViolations term from totalViolations() would break this.
    const root = makeFixtureRepo()
    try {
      writeFile(
        root,
        'agents/research/no-temp.md',
        '---\nname: no-temp\nmode: subagent\n---\nagent body',
      )

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('printAgentTemperatureViolations — CLI print path', () => {
  test('emits the agent-temperature-violation heading and offending file to stderr', () => {
    const root = makeFixtureRepo()
    try {
      writeFile(
        root,
        'agents/research/no-temp.md',
        '---\nname: no-temp\nmode: subagent\n---\nagent body',
      )

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(proc.exitCode).toBe(1)
      const stderr = proc.stderr.toString()
      expect(stderr).toContain('Agent temperature violations (1)')
      expect(stderr).toContain('agents/research/no-temp.md')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity — dispatch identifier wiring', () => {
  test('surfaces a dispatch-only violation and counts it toward the CLI exit status', () => {
    const root = makeFixtureRepo()
    try {
      writeCompliantSkill(
        root,
        'foo',
        'task({ subagent_type: "not-a-bundled-agent" })\n',
      )

      const result = checkContentIntegrity(root)

      expect(result.dispatchIdentifierViolations).toHaveLength(1)
      expect(result.dispatchIdentifierViolations[0]?.identifier).toBe(
        'not-a-bundled-agent',
      )
      expect(result.phantomRefs).toEqual([])
      expect(result.phantomSkillRefs).toEqual([])
      expect(result.brokenSubfileRefs).toEqual([])
      expect(result.bannedPatterns).toEqual([])
      expect(result.frontmatterViolations).toEqual([])
      expect(result.parseSafetyViolations).toEqual([])
      expect(result.agentModelViolations).toEqual([])
      expect(result.agentModeViolations).toEqual([])
      expect(result.agentColorViolations).toEqual([])
      expect(result.agentStemViolations).toEqual([])
      expect(result.agentTemperatureViolations).toEqual([])
      expect(result.argumentHintViolations).toEqual([])
      expect(result.migratedSkillIdentifierViolations).toEqual([])
      expect(result.removedNamesOverlapViolations).toEqual([])

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity — solution lifecycle wiring', () => {
  const OLD = 'docs/solutions/best-practices/old.md'
  const NEW = 'docs/solutions/best-practices/new.md'
  const GHOST = 'docs/solutions/best-practices/ghost.md'

  function writeDocs(root: string, oldExtra: string[]): void {
    writeSchemaFixture(root)
    writeFile(root, OLD, solutionFrontmatter(...KNOWLEDGE_BASE, ...oldExtra))
    writeFile(root, NEW, solutionFrontmatter(...KNOWLEDGE_BASE))
  }

  test('the CLI exits 1 and prints the lifecycle violation for a dangling superseded_by', () => {
    const root = makeFixtureRepo()
    try {
      writeDocs(root, ['status: superseded', `superseded_by: ${GHOST}`])
      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(result.exitCode).toBe(1)
      const stderr = result.stderr.toString()
      expect(stderr).toContain('Solution lifecycle violations (1)')
      expect(stderr).toContain(OLD)
      expect(stderr).toContain(GHOST)
      expect(stderr).toContain('dangling-superseded-by')
      expect(result.stdout.toString()).not.toContain('content-integrity: clean')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('the CLI exits 0 for a resolvable supersession (valid control)', () => {
    const root = makeFixtureRepo()
    try {
      writeDocs(root, ['status: superseded', `superseded_by: ${NEW}`])
      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(result.stderr.toString()).toBe('')
      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain('content-integrity: clean')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('the verbose CLI output counts lifecycle violations', () => {
    const root = makeFixtureRepo()
    try {
      writeDocs(root, ['status: superseded', `superseded_by: ${GHOST}`])
      const result = Bun.spawnSync(['bun', SCRIPT_PATH, '--verbose', root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(result.stdout.toString()).toContain(
        'solutionLifecycleViolations: 1',
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity (sub-file refs)', () => {
  test('CLI exits 1 when a broken sub-file ref is present', () => {
    const root = makeFixtureRepo()
    try {
      writeSkill(root, 'foo', '# foo\n\nRead `references/ghost.md`.\n')
      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root])
      expect(proc.exitCode).toBe(1)
      const stderr = proc.stderr.toString()
      expect(stderr).toContain('Broken sub-file references (1)')
      expect(stderr).toContain('references/ghost.md')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------------------
// CLI smoke: the script exits 0 on a clean repo.
// ---------------------------------------------------------------------------

describe('CLI', () => {
  test('exits 0 when a solution doc cites a line that no longer holds', () => {
    const root = makeFixtureRepo()
    try {
      writeFile(root, 'src/lib/cited.ts', 'export const citedValue = 1\n')
      writeFile(
        root,
        'docs/solutions/note.md',
        '`citedValue` was at src/lib/cited.ts:99 and is at src/lib/cited.ts:1.\n',
      )

      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain('content-integrity: clean')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('exits 0 against a clean fixture repo', () => {
    const root = makeFixtureRepo()
    try {
      writeAgent(root, 'research', 'a')
      writeCompliantSkill(root, 'foo', 'Clean skill. systematic:research:a\n')

      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(result.exitCode).toBe(0)
      expect(result.stdout.toString()).toContain('content-integrity: clean')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('exits 1 when phantom references exist', () => {
    const root = makeFixtureRepo()
    try {
      // At least one agents/ category must exist for the reference regex to build.
      fs.mkdirSync(path.join(root, 'agents', 'research'), { recursive: true })
      writeCompliantSkill(root, 'foo', 'systematic:research:ghost\n')

      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(result.exitCode).toBe(1)
      expect(result.stderr.toString()).toContain('Phantom references')
      expect(result.stderr.toString()).toContain('ghost')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('exits 1 when banned patterns are outside the allowlist', () => {
    const root = makeFixtureRepo()
    try {
      writeCompliantSkill(
        root,
        'foo',
        'Reintroduced TaskCreate accidentally.\n',
      )

      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(result.exitCode).toBe(1)
      expect(result.stderr.toString()).toContain(
        'Banned patterns outside allowlist',
      )
      expect(result.stderr.toString()).toContain('TaskCreate')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('exits 1 when a parse-safety violation exists in docs/solutions/', () => {
    // A docs/solutions/ file with a truncating frontmatter value must cause
    // the CLI to exit 1 and report the violation path and rule.
    const root = makeFixtureRepo()
    try {
      writeFile(
        root,
        'docs/solutions/truncating.md',
        [
          '---',
          'problem: cache miss # under load',
          'date: 2026-01-01',
          '---',
          'body',
        ].join('\n'),
      )
      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(result.exitCode).toBe(1)
      const stderr = result.stderr.toString()
      expect(stderr).toContain('Parse-safety violations')
      expect(stderr).toContain('truncating.md')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('exits 1 when the allowlist file contains malformed JSON', () => {
    const root = makeFixtureRepo()
    try {
      writeFile(root, 'scripts/.drift-allowlist.json', '{ invalid json }')

      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(result.exitCode).toBe(1)
      expect(result.stderr.toString()).toContain('content-integrity:')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  test('exits 1 when enforced frontmatter and agent-model violations exist', () => {
    const root = makeFixtureRepo()
    try {
      writeSkill(
        root,
        'foo',
        '---\nname: foo\ndescription: Test skill\npreconditions: before use\n---\nbody',
      )
      writeFile(
        root,
        'agents/research/a.md',
        '---\nname: a\nmodel: inherit\n---\nagent',
      )

      const result = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(result.exitCode).toBe(1)
      const stderr = result.stderr.toString()
      expect(stderr).toContain('Frontmatter violations (1)')
      expect(stderr).toContain('Agent model violations (1)')
      expect(stderr).toContain('preconditions')
      expect(stderr).toContain(
        'fix: Update frontmatter to match systematic:writing-skills',
      )
      expect(stderr).toContain('agents/research/a.md')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity -- argumentHintViolations wiring', () => {
  test('argumentHintViolations counts toward totalViolations (CLI exits 1)', () => {
    const root = makeFixtureRepo()
    try {
      writeSkill(
        root,
        'needs-hint',
        [
          '---',
          'name: needs-hint',
          'description: A skill',
          '---',
          'Run with $ARGUMENTS.',
        ].join('\n'),
      )

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })
      expect(proc.exitCode).toBe(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('printArgumentHintViolations -- CLI print path', () => {
  test('emits the argument-hint-violation heading and offending file to stderr', () => {
    const root = makeFixtureRepo()
    try {
      writeSkill(
        root,
        'needs-hint',
        [
          '---',
          'name: needs-hint',
          'description: A skill',
          '---',
          'Run with $ARGUMENTS.',
        ].join('\n'),
      )

      const proc = Bun.spawnSync(['bun', SCRIPT_PATH, root], {
        cwd: REPO_ROOT,
        stdout: 'pipe',
        stderr: 'pipe',
      })

      expect(proc.exitCode).toBe(1)
      const stderr = proc.stderr.toString()
      expect(stderr).toContain('Argument-hint violations')
      expect(stderr).toContain('skills/needs-hint/SKILL.md')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('checkContentIntegrity — skill resource path wiring', () => {
  function runCli(root: string) {
    return Bun.spawnSync(['bun', SCRIPT_PATH, root], {
      cwd: REPO_ROOT,
      stdout: 'pipe',
      stderr: 'pipe',
    })
  }

  test('the CLI exits non-zero and names a missing resource path, and exits 0 once the file exists', () => {
    const root = makeFixtureRepo()
    try {
      writeCompliantSkill(root, 'foo', '# foo\n')
      writeFile(
        root,
        'skills/foo/references/flow.md',
        'Open `references/walkthrough.md` next.\n',
      )

      const result = checkContentIntegrity(root)
      expect(result.skillResourcePathViolations).toHaveLength(1)

      const failing = runCli(root)
      expect(failing.exitCode).toBe(1)
      const stderr = failing.stderr.toString()
      expect(stderr).toContain('Skill resource paths that do not exist')
      expect(stderr).toContain('skills/foo/references/flow.md:1')
      expect(stderr).toContain('references/walkthrough.md')

      writeFile(root, 'skills/foo/references/walkthrough.md', '# walkthrough\n')
      const passing = runCli(root)
      expect(passing.stderr.toString()).toBe('')
      expect(passing.exitCode).toBe(0)
      expect(passing.stdout.toString()).toContain('content-integrity: clean')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
