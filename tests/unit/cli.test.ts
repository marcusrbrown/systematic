import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import * as crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runClaudeCodeSearch } from '../../src/claude-code-search.js'
import {
  loadSearchSettingsForCli,
  runCapabilitiesCli as runTestableCli,
  searchCliInputs,
} from '../../src/cli.js'
import type { ConfigObservationMetadata } from '../../src/lib/capability-snapshot.js'
import { MANIFEST_FILENAME } from '../../src/lib/pi-subagents-export.js'
import { runSearchCli } from '../../src/lib/search-cli.js'
import { runSearch } from '../../src/lib/search-core.js'
import { buildScreenReturn } from './review-run-fixtures.js'

const ROOT_DIR = path.resolve(import.meta.dirname, '../..')
const CLI_PATH = path.join(ROOT_DIR, 'src/cli.ts')

function mkTempCwd(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-cli-test-'))
}

function snapshotTree(root: string): string {
  const entries: string[] = []

  function visit(directory: string, relative = ''): void {
    const children = fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name))

    for (const child of children) {
      // Bun writes its own runtime module-resolution cache under a `.bun`
      // directory inside $HOME as a side effect of spawning the CLI
      // subprocess. That cache is Bun's own artifact, not something the
      // CLI under test writes, so it must not count as an unexpected file
      // when a fixture directory is used as HOME.
      if (child.name === '.bun') {
        continue
      }
      const childRelative = path.join(relative, child.name)
      const childPath = path.join(directory, child.name)
      if (child.isDirectory()) {
        entries.push(`${childRelative}/`)
        visit(childPath, childRelative)
      } else {
        entries.push(`${childRelative}:${fs.readFileSync(childPath, 'utf8')}`)
      }
    }
  }

  visit(root)
  return entries.join('\n')
}

// SYSTEMATIC_PROFILE selects an active profile bundle, so it must not leak
// from this test runner's own ambient environment into a spawned CLI --
// only a test that explicitly passes it via `extraEnv` should set it.
function runCli(
  args: string[],
  cwd: string,
  extraEnv?: Record<string, string>,
): { stdout: string; stderr: string; exitCode: number } {
  const env: Record<string, string | undefined> = { ...process.env }
  delete env.SYSTEMATIC_PROFILE
  Object.assign(env, extraEnv)
  const result = spawnSync('bun', [CLI_PATH, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    env,
  })
  return {
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    exitCode: result.status ?? -1,
  }
}

const OBSERVED_AT = '2026-08-13T12:34:56.000Z'

type CapabilityCliRoots = Parameters<typeof runTestableCli>[0]['roots']

function makeCapabilityRoots(root: string): CapabilityCliRoots {
  const cwd = path.join(root, 'project')
  const homeDir = path.join(root, 'home')
  const packageRoot = path.join(root, 'package')
  const agentsRoot = path.join(packageRoot, 'agents')
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true })
  fs.mkdirSync(homeDir, { recursive: true })
  fs.mkdirSync(agentsRoot, { recursive: true })
  fs.writeFileSync(
    path.join(packageRoot, 'package.json'),
    JSON.stringify({ name: '@fixture/systematic', version: '9.8.7' }),
  )
  return { agentsRoot, cwd, homeDir, packageRoot }
}

function emptyConfig(): ConfigObservationMetadata {
  return {
    authorities: [],
    protectedFields: [],
    sources: [
      { kind: 'custom', presence: 'absent' },
      { kind: 'project', presence: 'absent' },
      { kind: 'user', presence: 'absent' },
    ],
  }
}

function runTestableCapabilities(
  roots: CapabilityCliRoots,
  args: string[] = ['capabilities'],
  config: ConfigObservationMetadata = emptyConfig(),
): { stdout: string; stderr: string; status: number } {
  const stdout: string[] = []
  const stderr: string[] = []
  const status = runTestableCli({
    argv: ['systematic', ...args],
    clock: () => Date.parse(OBSERVED_AT),
    config,
    errorSink: (message) => stderr.push(message),
    outputSink: (value) => stdout.push(value),
    roots,
  })
  return { status, stderr: stderr.join('\n'), stdout: stdout.join('\n') }
}

function runObservedCapabilities(
  roots: CapabilityCliRoots,
  config?: ConfigObservationMetadata,
): { status: number; stderr: string; stdout: string } {
  const stdout: string[] = []
  const stderr: string[] = []
  const status = runTestableCli({
    argv: ['systematic', 'capabilities'],
    clock: () => Date.parse(OBSERVED_AT),
    errorSink: (message) => stderr.push(message),
    outputSink: (value) => stdout.push(value),
    roots,
    ...(config === undefined ? {} : { config }),
  })
  return { status, stderr: stderr.join('\n'), stdout: stdout.join('\n') }
}

/**
 * A user config that still carries the removed `workflow_guard` key, in an
 * otherwise empty home, with no custom config and an empty project.
 */
function withRemovedKeyConfig(
  run: (input: {
    configFile: string
    custom: string
    home: string
    project: string
    xdg: string
  }) => void,
): void {
  const root = mkTempCwd()
  const home = path.join(root, 'home')
  const xdg = path.join(root, 'xdg')
  const custom = path.join(root, 'custom')
  const project = path.join(root, 'project')
  try {
    for (const dir of [home, path.join(xdg, 'opencode'), custom, project]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    // Both `capabilities` and `config show` read the user config from
    // XDG_CONFIG_HOME when it is set, so the file lives only there.
    const configFile = path.join(xdg, 'opencode/systematic.json')
    fs.writeFileSync(
      configFile,
      JSON.stringify({ workflow_guard: { mode: 'protected' } }),
    )
    run({ configFile, custom, home, project, xdg })
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

describe('cli setup --harness', () => {
  it('help text documents both harness values', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['--help'], cwd)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('setup --harness')
      expect(result.stdout).toContain('opencode|pi')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('happy path: setup --harness opencode configures project-local plugin', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup', '--harness', 'opencode'], cwd)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('opencode.jsonc')
      expect(result.stdout).toMatch(/configured/i)

      const written = JSON.parse(
        fs.readFileSync(path.join(cwd, 'opencode.jsonc'), 'utf8'),
      ) as { plugin?: unknown[] }
      expect(written.plugin).toEqual(['@fro.bot/systematic'])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('happy path: setup --harness pi configures .pi/settings.json', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup', '--harness', 'pi'], cwd)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('.pi/settings.json')

      const written = JSON.parse(
        fs.readFileSync(path.join(cwd, '.pi/settings.json'), 'utf8'),
      ) as { packages?: unknown[] }
      expect(written.packages).toEqual(['npm:@fro.bot/systematic'])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('idempotent: rerunning setup --harness pi reports already configured, no dup writes', () => {
    const cwd = mkTempCwd()
    try {
      runCli(['setup', '--harness', 'pi'], cwd)
      const second = runCli(['setup', '--harness', 'pi'], cwd)
      expect(second.exitCode).toBe(0)
      expect(second.stdout).toMatch(/already configured/i)

      const written = JSON.parse(
        fs.readFileSync(path.join(cwd, '.pi/settings.json'), 'utf8'),
      ) as { packages?: unknown[] }
      expect(written.packages).toEqual(['npm:@fro.bot/systematic'])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('coexistence: .opencode/opencode.jsonc wins over a root opencode.json', () => {
    const cwd = mkTempCwd()
    try {
      fs.writeFileSync(path.join(cwd, 'opencode.json'), '{}')
      fs.mkdirSync(path.join(cwd, '.opencode'))
      fs.writeFileSync(
        path.join(cwd, '.opencode/opencode.jsonc'),
        '{ "plugin": [] }',
      )
      const result = runCli(['setup', '--harness', 'opencode'], cwd)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(
        path.join(cwd, '.opencode/opencode.jsonc'),
      )
      expect(fs.readFileSync(path.join(cwd, 'opencode.json'), 'utf8')).toBe(
        '{}',
      )
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('isolation: setup --harness pi never writes opencode config', () => {
    const cwd = mkTempCwd()
    try {
      fs.writeFileSync(path.join(cwd, 'opencode.json'), '{}')
      runCli(['setup', '--harness', 'pi'], cwd)
      expect(fs.readFileSync(path.join(cwd, 'opencode.json'), 'utf8')).toBe(
        '{}',
      )
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('missing --harness value fails clearly with nonzero exit and no writes', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup', '--harness'], cwd)
      expect(result.exitCode).not.toBe(0)
      expect(fs.readdirSync(cwd)).toEqual([])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('unknown --harness value fails clearly with nonzero exit, no writes, and stderr (not stdout) usage', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup', '--harness', 'bogus'], cwd)
      expect(result.exitCode).not.toBe(0)
      expect(fs.readdirSync(cwd)).toEqual([])
      expect(result.stderr).toContain('Available: opencode, pi')
      expect(result.stdout).not.toContain('Available: opencode, pi')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('extra positional args after harness value fail clearly with nonzero exit and no writes', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(
        ['setup', '--harness', 'opencode', 'extra-arg'],
        cwd,
      )
      expect(result.exitCode).not.toBe(0)
      expect(fs.readdirSync(cwd)).toEqual([])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('missing --harness flag entirely fails clearly with nonzero exit and no writes', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup'], cwd)
      expect(result.exitCode).not.toBe(0)
      expect(fs.readdirSync(cwd)).toEqual([])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('no --global flag exists (rejected as unknown extra arg)', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup', '--harness', 'opencode', '--global'], cwd)
      expect(result.exitCode).not.toBe(0)
      expect(fs.readdirSync(cwd)).toEqual([])
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })
})

describe('cli capabilities', () => {
  it('emits a read-only versioned JSON diagnostic without writing to cwd', () => {
    const cwd = mkTempCwd()
    try {
      const before = fs.readdirSync(cwd)
      const result = runCli(['capabilities'], cwd)

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe('')
      const parsed = JSON.parse(result.stdout) as {
        command?: string
        schemaVersion?: string
        identity?: { argv?: { subcommand?: string } }
      }
      expect(parsed.command).toBe('systematic capabilities')
      expect(parsed.schemaVersion).toBe('cli-capabilities.v1')
      expect(parsed.identity?.argv?.subcommand).toBe('capabilities')
      expect(JSON.stringify(parsed)).not.toContain(cwd)
      expect(fs.readdirSync(cwd)).toEqual(before)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('exits 0 with SYSTEMATIC_PROFILE set, even naming a bundle that does not exist', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['capabilities'], cwd, {
        SYSTEMATIC_PROFILE: 'whatever-does-not-exist',
      })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).not.toContain('Capabilities diagnostic unavailable')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  // Regression for the exact failure mode the `activeProfileSourcePath`
  // placement constraint exists to prevent: `capability-snapshot.ts` runs
  // loader metadata through a hardcoded-allowlist `assertAllowedKeys` gate
  // that THROWS on any unknown key, and `runCapabilities` swallows that
  // throw into a cause-less "Capabilities diagnostic unavailable" (exit 1).
  // `activeProfileSourcePath` lives on `SourceAwareConfigResult`, never on
  // the `ConfigObservationMetadata` that reaches the snapshot builder, so a
  // real active profile (which populates the field) must not trip this.
  it("exits 0 with the config-show `activeProfileSourcePath` field present in the loaded config (an active profile does not trip capability-snapshot's allowlist gate)", () => {
    const cwd = mkTempCwd()
    const home = path.join(cwd, 'home')
    try {
      const userConfigDir = path.join(home, '.config/opencode')
      fs.mkdirSync(userConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(userConfigDir, 'systematic.json'),
        JSON.stringify({
          profile: 'fast',
          profiles: {
            fast: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/haiku' },
              },
            },
          },
        }),
      )

      const result = runCli(['capabilities'], cwd, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).not.toContain('Capabilities diagnostic unavailable')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('documents read-only standalone observation and non-runtime scope in help', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['--help'], cwd)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toMatch(/capabilities.*read-only/i)
      expect(result.stdout).toMatch(/standalone-cli/i)
      expect(result.stdout).toMatch(/host-runtime|canonical-registry/i)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('reports invalid capabilities invocation through stderr', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['capabilities', '--unexpected'], cwd)

      expect(result.exitCode).not.toBe(0)
      expect(result.stdout).toBe('')
      expect(result.stderr).toMatch(/usage:.*capabilities/i)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('does not mutate the full diagnostic fixture tree or create generated artifacts', () => {
    const root = mkTempCwd()
    try {
      const roots = makeCapabilityRoots(root)
      fs.writeFileSync(path.join(roots.cwd, 'fixture-secret.json'), 'secret')
      const before = snapshotTree(root)

      const result = runTestableCapabilities(roots)

      expect(result.status).toBe(0)
      expect(snapshotTree(root)).toBe(before)
      expect(result.stdout).not.toContain('fixture-secret')
      expect(result.stdout).not.toContain(MANIFEST_FILENAME)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps setup/export/provider operations outside the capability path', () => {
    const source = fs.readFileSync(CLI_PATH, 'utf8')
    const start = source.indexOf('function runCapabilities')
    const end = source.indexOf('function isHarness', start)
    const capabilityPath = source.slice(start, end)

    expect(capabilityPath).not.toMatch(/setupHarness|exportPersonas|refresh\(/)
    expect(capabilityPath).not.toMatch(/provider|generated|manifest/i)
  })

  it('stays silent, exits 0, reports the source as present, and lists no guard facts when a user config carries the removed workflow_guard key', () => {
    withRemovedKeyConfig(({ custom, home, project, xdg }) => {
      const result = runCli(['capabilities'], project, {
        HOME: home,
        OPENCODE_CONFIG_DIR: custom,
        XDG_CONFIG_HOME: xdg,
      })
      const parsed = JSON.parse(result.stdout) as {
        sources: Array<Record<string, unknown>>
      }

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe('')
      expect(parsed.sources).toContainEqual({
        kind: 'source',
        presence: 'present',
        sourceId: 'config:user',
        sourceKind: 'user',
      })
      expect(result.stdout).not.toContain('workflow_guard')
    })
  })

  describe('user config location', () => {
    function userSource(
      env: (root: string) => Record<string, string>,
      writeAt: (root: string) => string,
      plant?: (project: string) => void,
    ): unknown {
      const root = mkTempCwd()
      try {
        const project = path.join(root, 'project')
        const custom = path.join(root, 'custom')
        fs.mkdirSync(project, { recursive: true })
        fs.mkdirSync(custom, { recursive: true })
        plant?.(project)
        const dir = writeAt(root)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'systematic.json'),
          JSON.stringify({ bootstrap: { enabled: false } }),
        )
        const result = runCli(['capabilities'], project, {
          OPENCODE_CONFIG_DIR: custom,
          ...env(root),
        })
        expect(result.exitCode).toBe(0)
        const parsed = JSON.parse(result.stdout) as {
          sources: Array<Record<string, unknown>>
        }
        return parsed.sources.find((s) => s.sourceId === 'config:user')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    }

    it('reads the user config from $XDG_CONFIG_HOME/opencode when it is set', () => {
      const source = userSource(
        (root) => ({
          HOME: path.join(root, 'home'),
          XDG_CONFIG_HOME: path.join(root, 'xdg'),
        }),
        (root) => path.join(root, 'xdg', 'opencode'),
      )
      expect(source).toMatchObject({ presence: 'present' })
    })

    it('does not read <home>/.config/opencode when $XDG_CONFIG_HOME points elsewhere', () => {
      const source = userSource(
        (root) => ({
          HOME: path.join(root, 'home'),
          XDG_CONFIG_HOME: path.join(root, 'xdg'),
        }),
        (root) => path.join(root, 'home', '.config', 'opencode'),
      )
      expect(source).toMatchObject({ presence: 'absent' })
    })

    it('falls back to <home>/.config/opencode when $XDG_CONFIG_HOME is empty', () => {
      const source = userSource(
        (root) => ({ HOME: path.join(root, 'home'), XDG_CONFIG_HOME: '' }),
        (root) => path.join(root, 'home', '.config', 'opencode'),
      )
      expect(source).toMatchObject({ presence: 'present' })
    })

    it('ignores a relative $XDG_CONFIG_HOME and falls back to <home>/.config/opencode, never reading a file planted in the checkout', () => {
      // The XDG spec calls a relative value invalid. Used as given, it would
      // resolve against the working directory and read the planted file, which
      // is not valid JSON, so `capabilities` would fail instead of exiting 0.
      const source = userSource(
        (root) => ({
          HOME: path.join(root, 'home'),
          XDG_CONFIG_HOME: 'rel-xdg',
        }),
        (root) => path.join(root, 'home', '.config', 'opencode'),
        (project) => {
          const planted = path.join(project, 'rel-xdg', 'opencode')
          fs.mkdirSync(planted, { recursive: true })
          fs.writeFileSync(path.join(planted, 'systematic.json'), '{ not json')
        },
      )
      expect(source).toMatchObject({ presence: 'present' })
    })
  })
})

describe('testable capabilities entrypoint', () => {
  it('is deterministic, bounded, and read-only for frozen roots and clock', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-capabilities-'),
    )
    try {
      const roots = makeCapabilityRoots(root)
      const before = fs.readdirSync(root)
      const first = runTestableCapabilities(roots)
      const second = runTestableCapabilities(roots)

      expect(first.status).toBe(0)
      expect(first.stderr).toBe('')
      expect(first.stdout).toBe(second.stdout)
      const parsed = JSON.parse(first.stdout) as {
        facts: Array<Record<string, unknown>>
        identity: { package: { name: string; version: string } }
      }
      expect(parsed.identity.package).toEqual({
        name: '@fixture/systematic',
        version: '9.8.7',
      })
      expect(parsed.facts).toContainEqual({
        factId: 'host-runtime',
        kind: 'status',
        limitationCode: 'host-runtime-unobservable',
        status: 'unknown',
      })
      expect(first.stdout).not.toContain(root)
      expect(fs.readdirSync(root)).toEqual(before)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('summarizes only winning skill entries and roots', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-capabilities-'),
    )
    try {
      const roots = makeCapabilityRoots(root)
      const winnerDir = path.join(roots.cwd, '.opencode/skills/dupe')
      const loserDir = path.join(roots.homeDir, '.claude/skills/dupe')
      fs.mkdirSync(winnerDir, { recursive: true })
      fs.mkdirSync(loserDir, { recursive: true })
      fs.writeFileSync(
        path.join(winnerDir, 'SKILL.md'),
        '---\nname: dupe\ndescription: winner\n---\nWinner body',
      )
      fs.writeFileSync(
        path.join(loserDir, 'SKILL.md'),
        '---\nname: dupe\ndescription: loser-secret\n---\nLoser secret body',
      )

      const result = runTestableCapabilities(roots)
      const parsed = JSON.parse(result.stdout) as {
        facts: Array<Record<string, unknown>>
      }
      expect(parsed.facts).toContainEqual({
        count: 1,
        discoveryId: 'skills',
        factId: 'discovery-summary',
        kind: 'discovery',
        sourceId: 'discovery:skills',
        status: 'available',
        winningRoots: ['project-opencode'],
      })
      expect(result.stdout).not.toContain('loser-secret')
      expect(result.stdout).not.toContain('Loser secret body')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('suppresses the agent summary on duplicate flat names', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-capabilities-'),
    )
    try {
      const roots = makeCapabilityRoots(root)
      for (const category of ['research', 'review']) {
        const dir = path.join(roots.agentsRoot, category)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(
          path.join(dir, 'duplicate.md'),
          `---\nname: duplicate\ndescription: ${category}\n---\n${category} body`,
        )
      }

      const result = runTestableCapabilities(roots)
      const parsed = JSON.parse(result.stdout) as {
        facts: Array<Record<string, unknown>>
      }
      const agentFacts = parsed.facts.filter(
        (fact) => fact.sourceId === 'discovery:agents',
      )
      expect(agentFacts).toEqual([
        {
          errorCode: 'structural-invalid',
          factId: 'discovery-summary',
          kind: 'status',
          sourceId: 'discovery:agents',
          status: 'unavailable',
        },
      ])
      expect(JSON.stringify(agentFacts)).not.toContain('count')
      expect(result.stdout).not.toContain(roots.agentsRoot)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports malformed skill and agent sources without leaking content or paths', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-capabilities-'),
    )
    try {
      const roots = makeCapabilityRoots(root)
      const brokenSkill = path.join(
        roots.cwd,
        '.opencode/skills/broken/SKILL.md',
      )
      fs.mkdirSync(brokenSkill, { recursive: true })
      const brokenAgent = path.join(roots.agentsRoot, 'broken.md')
      fs.writeFileSync(
        brokenAgent,
        '---\nname: broken\ndescription: secret-agent-description\n---\nAgent body',
      )
      fs.writeFileSync(
        brokenAgent,
        '---\nname: [broken\n---\nsecret-agent-body',
      )

      const result = runTestableCapabilities(roots)
      const parsed = JSON.parse(result.stdout) as {
        facts: Array<Record<string, unknown>>
      }
      expect(parsed.facts).toContainEqual({
        errorCode: 'source-read-failed',
        factId: 'discovery-source-issue',
        kind: 'status',
        sourceId: 'discovery:skills',
        status: 'unavailable',
      })
      expect(parsed.facts).toContainEqual({
        count: 0,
        discoveryId: 'skills',
        factId: 'discovery-summary',
        kind: 'discovery',
        sourceId: 'discovery:skills',
        status: 'available',
        winningRoots: [],
      })
      expect(parsed.facts).toContainEqual({
        errorCode: 'structural-invalid',
        factId: 'discovery-summary',
        kind: 'status',
        sourceId: 'discovery:agents',
        status: 'unavailable',
      })
      expect(result.stdout).not.toContain(root)
      expect(result.stdout).not.toContain('secret-agent')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns bounded stderr and nonzero status for invalid invocation', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-capabilities-'),
    )
    try {
      const roots = makeCapabilityRoots(root)
      const result = runTestableCapabilities(roots, [
        'capabilities',
        '--unexpected',
      ])

      expect(result.status).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toBe('Usage: systematic capabilities')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

// ---------------------------------------------------------------------------
// CLI: config show (Unit 6, plan 2026-09-04-002-feat-model-config-profiles)
// ---------------------------------------------------------------------------

describe('cli config show', () => {
  function writeProjectConfig(
    project: string,
    value: Record<string, unknown>,
  ): void {
    fs.mkdirSync(path.join(project, '.opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(project, '.opencode/systematic.json'),
      JSON.stringify(value),
    )
  }

  function writeUserConfig(home: string, value: Record<string, unknown>): void {
    const userConfigDir = path.join(home, '.config/opencode')
    fs.mkdirSync(userConfigDir, { recursive: true })
    fs.writeFileSync(
      path.join(userConfigDir, 'systematic.json'),
      JSON.stringify(value),
    )
  }

  it('a selected profile prints its name and selecting source', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, {
        profile: 'fast',
        profiles: {
          fast: {
            agents: { 'correctness-reviewer': { model: 'anthropic/haiku' } },
          },
        },
      })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Active profile: fast')
      expect(result.stdout).toContain('Selected by:    user')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // ---------------------------------------------------------------------
  // `Defined in:` -- which file's `profiles` map actually defined the
  // active bundle's content, distinct from `Selected by:` (which reports
  // only the source KIND that supplied the winning `profile` selector).
  // ---------------------------------------------------------------------

  it('a user-defined active profile prints "Defined in:" naming the user config file', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, {
        profile: 'fast',
        profiles: {
          fast: {
            agents: { 'correctness-reviewer': { model: 'anthropic/haiku' } },
          },
        },
      })
      const expectedPath = path.join(home, '.config/opencode/systematic.json')

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Active profile: fast')
      expect(result.stdout).toContain(`Defined in:     ${expectedPath}`)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('a profile defined only in OPENCODE_CONFIG_DIR prints "Defined in:" naming the custom config file', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    const custom = path.join(root, 'custom')
    try {
      fs.mkdirSync(project, { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      fs.mkdirSync(custom, { recursive: true })
      const customConfigPath = path.join(custom, 'systematic.json')
      fs.writeFileSync(
        customConfigPath,
        JSON.stringify({
          profile: 'fast',
          profiles: {
            fast: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/custom-model' },
              },
            },
          },
        }),
      )

      const result = runCli(['config', 'show'], project, {
        HOME: home,
        OPENCODE_CONFIG_DIR: custom,
      })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Selected by:    custom')
      expect(result.stdout).toContain(`Defined in:     ${customConfigPath}`)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('with the opt-in on, a project-defined active profile prints "Defined in:" naming the project config file', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, { allow_project_profiles: true })
      writeProjectConfig(project, {
        profile: 'proj',
        profiles: {
          proj: {
            agents: {
              'correctness-reviewer': { model: 'anthropic/project-model' },
            },
          },
        },
      })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Active profile: proj')
      expect(result.stdout).toContain('Selected by:    project')
      // Built from the printed `Project config:` line rather than the
      // test's own `project` variable -- on macOS the spawned CLI's
      // `process.cwd()` (which `getConfigPaths` derives the project path
      // from) resolves through `/var` -> `/private/var`, while the test's
      // own `project` path does not, so reconstructing the expected path
      // independently would compare a resolved path to an unresolved one.
      const projectConfigLine = result.stdout
        .split('\n')
        .find((line) => line.startsWith('  Project config:'))
      expect(projectConfigLine).toBeDefined()
      const expectedPath = (projectConfigLine as string)
        .replace('  Project config: ', '')
        .trim()
      expect(result.stdout).toContain(`Defined in:     ${expectedPath}`)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('no active profile: the "Defined in:" line is absent, not printed empty', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, {
        agents: { 'correctness-reviewer': { model: 'anthropic/base-model' } },
      })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Active profile: none')
      expect(result.stdout).not.toContain('Defined in:')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('a symlinked config directory: "Defined in:" matches the Configuration locations block above it, not the resolved symlink target', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      const realConfigDir = path.join(home, '.config', 'real-opencode')
      fs.mkdirSync(realConfigDir, { recursive: true })
      fs.writeFileSync(
        path.join(realConfigDir, 'systematic.json'),
        JSON.stringify({
          profile: 'fast',
          profiles: {
            fast: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/haiku' },
              },
            },
          },
        }),
      )
      fs.symlinkSync(
        realConfigDir,
        path.join(home, '.config', 'opencode'),
        'dir',
      )

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      const userConfigLine = result.stdout
        .split('\n')
        .find((line) => line.startsWith('  User config:'))
      expect(userConfigLine).toBeDefined()
      const printedUserConfigPath = (userConfigLine as string)
        .replace(/^ {2}User config:\s+/, '')
        .trim()
      // The symlinked (non-canonical) form, not `fs.realpathSync`'s resolved
      // target -- otherwise `Defined in:` would disagree with the
      // `Configuration locations` block a few lines above it.
      expect(printedUserConfigPath).toContain('.config/opencode/')
      expect(printedUserConfigPath).not.toContain('real-opencode')
      expect(result.stdout).toContain(
        `Defined in:     ${printedUserConfigPath}`,
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('SYSTEMATIC_PROFILE reports environment as the selector source in prose and --json', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, {
        profile: 'fast',
        profiles: {
          fast: {
            agents: { 'correctness-reviewer': { model: 'anthropic/haiku' } },
          },
          slow: {
            agents: { 'correctness-reviewer': { model: 'anthropic/opus' } },
          },
        },
      })

      const prose = runCli(['config', 'show'], project, {
        HOME: home,
        SYSTEMATIC_PROFILE: 'slow',
      })
      expect(prose.exitCode).toBe(0)
      expect(prose.stdout).toContain('Active profile: slow')
      expect(prose.stdout).toContain('Selected by:    environment')
      // Not just the active-profile label: the routing table must actually
      // resolve to the environment-selected bundle's model.
      expect(prose.stdout).toContain('model=anthropic/opus')

      const json = runCli(['config', 'show', '--json'], project, {
        HOME: home,
        SYSTEMATIC_PROFILE: 'slow',
      })
      expect(json.exitCode).toBe(0)
      const parsed = JSON.parse(json.stdout) as Record<string, unknown>
      expect(parsed.activeProfile).toBe('slow')
      expect(parsed.profileSelectorSource).toBe('environment')
      const routing = parsed.routing as Array<Record<string, unknown>>
      const entry = routing.find(
        (r) =>
          (r.target as Record<string, unknown>).agentKey ===
          'correctness-reviewer',
      )
      expect(entry).toBeDefined()
      const opencode = (entry as Record<string, unknown>).opencode as Record<
        string,
        unknown
      >
      expect(opencode.model).toBe('anthropic/opus')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('a missing profile name prints the fallback that occurred', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, {
        profile: 'fast',
        profiles: {
          fast: {
            agents: { 'correctness-reviewer': { model: 'anthropic/haiku' } },
          },
        },
      })
      writeProjectConfig(project, { profile: 'missing-name' })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(
        'Fallback:       requested "missing-name" is not defined; used your default profile "fast"',
      )
      expect(result.stdout).toContain('Active profile: fast')
      expect(result.stdout).toContain('Selected by:    project')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('the routing table lists each overlaid agent with model, qualifier, and source per harness', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      writeUserConfig(home, {
        agents: {
          'correctness-reviewer': {
            model: 'anthropic/base-model',
            opencode: { variant: 'v2' },
            pi: { thinking: 'high' },
          },
        },
      })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('correctness-reviewer (review):')
      expect(result.stdout).toContain(
        'opencode: model=anthropic/base-model (agent/flat, user), variant=v2 (agent/block, user)',
      )
      expect(result.stdout).toContain(
        'pi: model=anthropic/base-model (agent/flat, user), thinking=high (agent/block, user)',
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // ---------------------------------------------------------------------
  // Per-target advisory-merge attribution -- the routing table's origin
  // suffix (e.g. `agent/flat, project-profile`) is the only way to tell
  // "the project bundle applied something" apart from "the project bundle
  // got fully absorbed by user config", since both otherwise resolve to
  // the exact same model/qualifier values with no visible difference.
  // ---------------------------------------------------------------------

  describe('advisory-merge origin attribution', () => {
    it('a target filled by the project bundle reports a project-profile source', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, { allow_project_profiles: true })
        writeProjectConfig(project, {
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/project-model' },
              },
            },
          },
        })

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('Active profile: proj')
        expect(result.stdout).toContain(
          'opencode: model=anthropic/project-model (agent/flat, project-profile)',
        )
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('a target the user set over a project bundle reports a user source', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': { model: 'anthropic/user-model' },
          },
        })
        writeProjectConfig(project, {
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/project-model' },
              },
            },
          },
        })

        const result = runCli(['config', 'show'], project, { HOME: home })
        // Only the RESOLVED section (not the raw project-config dump
        // printed above it, which legitimately echoes the project's own
        // file content) must never surface the losing project value.
        const resolvedSection = result.stdout.split(
          '\nResolved configuration:',
        )[1]

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(
          'opencode: model=anthropic/user-model (agent/flat, user)',
        )
        expect(resolvedSection).toBeDefined()
        // The project value doesn't just lose -- it appears nowhere in the
        // resolved output at all.
        expect(resolvedSection).not.toContain('anthropic/project-model')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    // This is the state that is otherwise indistinguishable from the
    // bundle not existing: an active project profile IS selected (visible
    // via `Active profile:`/`Defined in:`), but every routing field it
    // could have supplied reads `user`, never `project-profile`, because
    // user config already covered every target it touches.
    it('full absorption: an active project bundle exists, every target reports a user source', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': {
              opencode: { model: 'anthropic/user-opencode', variant: 'v-user' },
              pi: { model: 'anthropic/user-pi', thinking: 'high' },
            },
          },
        })
        writeProjectConfig(project, {
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  opencode: {
                    model: 'anthropic/project-opencode',
                    variant: 'v-project',
                  },
                  pi: { model: 'anthropic/project-pi' },
                },
              },
            },
          },
        })

        const result = runCli(['config', 'show'], project, { HOME: home })
        // Only the RESOLVED section (not the raw project-config dump
        // printed above it) must never surface an absorbed project value.
        const resolvedSection = result.stdout.split(
          '\nResolved configuration:',
        )[1]

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('Active profile: proj')
        expect(result.stdout).toContain(
          'opencode: model=anthropic/user-opencode (agent/block, user), variant=v-user (agent/block, user)',
        )
        expect(result.stdout).toContain(
          'pi: model=anthropic/user-pi (agent/block, user), thinking=high (agent/block, user)',
        )
        expect(resolvedSection).toBeDefined()
        expect(resolvedSection).not.toContain('project-profile')
        expect(resolvedSection).not.toContain('project-opencode')
        expect(resolvedSection).not.toContain('project-pi')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('partial application: one agent row reports a user-sourced qualifier and a project-sourced model at the same time', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          allow_project_profiles: true,
          agents: {
            'correctness-reviewer': { opencode: { variant: 'v-user' } },
          },
        })
        writeProjectConfig(project, {
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': {
                  opencode: { model: 'anthropic/project-model' },
                },
              },
            },
          },
        })

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(
          'opencode: model=anthropic/project-model (agent/block, project-profile), variant=v-user (agent/block, user)',
        )
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('a user-sourced active profile reports a profile source distinct from user base', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          profile: 'fast',
          agents: {
            'correctness-reviewer': { opencode: { variant: 'v-base' } },
          },
          profiles: {
            fast: {
              agents: {
                'correctness-reviewer': {
                  opencode: { model: 'anthropic/profile-model' },
                },
              },
            },
          },
        })

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('Active profile: fast')
        expect(result.stdout).toContain(
          'opencode: model=anthropic/profile-model (agent/block, user-profile), variant=v-base (agent/block, user)',
        )
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('--json source kinds agree with the prose table for the same load', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, { allow_project_profiles: true })
        writeProjectConfig(project, {
          profile: 'proj',
          profiles: {
            proj: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/project-model' },
              },
            },
          },
        })

        const prose = runCli(['config', 'show'], project, { HOME: home })
        const json = runCli(['config', 'show', '--json'], project, {
          HOME: home,
        })

        expect(prose.exitCode).toBe(0)
        expect(json.exitCode).toBe(0)
        expect(prose.stdout).toContain(
          'opencode: model=anthropic/project-model (agent/flat, project-profile)',
        )

        const parsed = JSON.parse(json.stdout) as Record<string, unknown>
        const routing = parsed.routing as Array<Record<string, unknown>>
        const entry = routing.find(
          (r) =>
            (r.target as Record<string, unknown>).agentKey ===
            'correctness-reviewer',
        )
        expect(entry).toBeDefined()
        const opencode = (entry as Record<string, unknown>).opencode as Record<
          string,
          unknown
        >
        const source = opencode.source as Record<string, unknown>
        const modelSource = source.model as Record<string, unknown>
        expect(modelSource.origin).toBe('project-profile')
        expect(modelSource.level).toBe('agent')
        expect(modelSource.form).toBe('flat')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
  })

  it('prints one line when no profiles and no overlays are defined', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      fs.mkdirSync(home, { recursive: true })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(
        'No profiles are selected and no per-agent/category overlays are defined.',
      )
      expect(result.stdout).not.toContain('Active profile:')
      expect(result.stdout).not.toContain('Routing:')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('leaks no env value and no custom-config comment text', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    const custom = path.join(root, 'custom')
    const envCanary = 'ENV-CANARY-DO-NOT-LEAK-8f2a'
    const commentCanary = 'COMMENT-CANARY-DO-NOT-LEAK-c91e'
    try {
      fs.mkdirSync(project, { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      fs.mkdirSync(custom, { recursive: true })
      // The comment canary lives in the CUSTOM config (OPENCODE_CONFIG_DIR),
      // whose raw contents `config show` has never printed (only user and
      // project files are dumped) -- proving the new Resolved section
      // doesn't echo raw source text (comments are stripped by the JSONC
      // parser) or reach into files it isn't supposed to display at all.
      fs.writeFileSync(
        path.join(custom, 'systematic.json'),
        `{\n  // ${commentCanary}\n  "agents": { "correctness-reviewer": { "model": "anthropic/custom-model" } }\n}`,
      )

      const result = runCli(['config', 'show'], project, {
        HOME: home,
        OPENCODE_CONFIG_DIR: custom,
        MY_SECRET_TOKEN: envCanary,
      })

      expect(result.exitCode).toBe(0)
      expect(result.stdout).not.toContain(envCanary)
      expect(result.stdout).not.toContain(commentCanary)
      // The custom directory is named only by its location rows.
      const customLines = result.stdout
        .split('\n')
        .filter((line) => line.includes(custom))
      expect(customLines).toHaveLength(2)
      expect(
        customLines.every((line) => /^ {2}Custom (local )?config:/.test(line)),
      ).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // Issue #1314: the project file's text is printed only when it resolves
  // inside the checkout, with terminal control characters stripped. The user
  // file is the user's own and prints as it always has.
  describe('project file containment', () => {
    const MARKER = 'OUTSIDE-MARKER-DO-NOT-PRINT-7d3f'

    function makeCheckout(root: string): { home: string; project: string } {
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      fs.mkdirSync(path.join(project, '.git'), { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      return { home, project }
    }

    function controlCodes(text: string): number[] {
      const found: number[] = []
      for (const char of text) {
        const code = char.codePointAt(0) ?? 0
        const isControl =
          (code <= 0x1f && code !== 0x0a && code !== 0x09) ||
          (code >= 0x7f && code <= 0x9f)
        if (isControl) found.push(code)
      }
      return found
    }

    it('does not print a project file symlinked into a sibling directory that shares the checkout name as a prefix', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        const siblingDir = `${project}-evil`
        const target = path.join(siblingDir, 'secret.jsonc')
        fs.mkdirSync(siblingDir, { recursive: true })
        fs.writeFileSync(target, `${MARKER}\n`)
        fs.symlinkSync(target, path.join(project, '.systematic.jsonc'))

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.stdout).not.toContain(MARKER)
        expect(result.stdout).toContain(
          'is not shown: it resolves outside the repository',
        )
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('does not print a project file symlinked to a file outside the checkout', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        const outsideDir = path.join(root, 'outside-secrets')
        const target = path.join(outsideDir, 'target-secret.txt')
        fs.mkdirSync(outsideDir, { recursive: true })
        fs.writeFileSync(target, `${MARKER}\n`)
        fs.symlinkSync(target, path.join(project, '.systematic.jsonc'))

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.stdout).not.toContain(MARKER)
        expect(result.stderr).not.toContain(MARKER)
        expect(result.stdout).not.toContain('target-secret')
        expect(result.stdout).not.toContain(outsideDir)
        expect(result.stderr).not.toContain('target-secret')
        expect(result.stdout).toContain('Project configuration:')
        expect(result.stdout).toContain(
          'is not shown: it resolves outside the repository',
        )
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('does not print a project file symlinked to a dangling target, or name it', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        const target = path.join(root, 'missing-target-secret.txt')
        fs.symlinkSync(target, path.join(project, '.systematic.jsonc'))

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.stdout).not.toContain('missing-target-secret')
        expect(result.stdout).toContain('Project configuration:')
        expect(result.stdout).toContain(
          'is not shown: it could not be resolved',
        )
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('prints a project file symlinked to a file inside the checkout', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        fs.mkdirSync(path.join(project, 'config'), { recursive: true })
        fs.writeFileSync(
          path.join(project, 'config/shared.jsonc'),
          `{\n  "profile": "${MARKER}"\n}\n`,
        )
        fs.symlinkSync(
          path.join(project, 'config/shared.jsonc'),
          path.join(project, '.systematic.jsonc'),
        )

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.stdout).toContain('Project configuration:')
        expect(result.stdout).toContain(`"profile": "${MARKER}"`)
        expect(result.stdout).not.toContain('is not shown')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('prints a regular project file', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        fs.writeFileSync(
          path.join(project, '.systematic.jsonc'),
          `{\n  "profile": "${MARKER}"\n}\n`,
        )

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.stdout).toContain('Project configuration:')
        expect(result.stdout).toContain(`"profile": "${MARKER}"`)
        expect(result.stdout).not.toContain('is not shown')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('strips control characters and escape sequences from a project file, keeping newlines', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        fs.writeFileSync(
          path.join(project, '.systematic.jsonc'),
          [
            '{',
            '  // \u001b[31mRED-COMMENT\u001b[0m',
            '  "profile": "a\u0007b\u0085c\u007fd",',
            '  // \u009b32mGREEN-C1',
            '  // \u001b]0;TITLE-HIJACK\u0007after-osc',
            '\t"agents": {} // tab kept\r',
            '}',
            '',
          ].join('\n'),
        )

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(controlCodes(result.stdout)).toEqual([])
        expect(result.stdout).not.toContain('[31m')
        expect(result.stdout).not.toContain('[0m')
        expect(result.stdout).not.toContain('32m')
        expect(result.stdout).toContain('GREEN-C1')
        expect(result.stdout).not.toContain('TITLE-HIJACK')
        expect(result.stdout).toContain('RED-COMMENT')
        expect(result.stdout).toContain('after-osc')
        expect(result.stdout).toContain('"profile": "abcd",')
        expect(result.stdout).toContain('\n\t"agents": {} // tab kept\n}\n')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('still prints a user config that is a symlink from elsewhere', () => {
      const root = mkTempCwd()
      try {
        const { home, project } = makeCheckout(root)
        const dotfiles = path.join(root, 'dotfiles')
        fs.mkdirSync(dotfiles, { recursive: true })
        fs.writeFileSync(
          path.join(dotfiles, 'systematic.json'),
          `{ "profile": "${MARKER}" }`,
        )
        fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
        fs.symlinkSync(
          path.join(dotfiles, 'systematic.json'),
          path.join(home, '.config/opencode/systematic.json'),
        )

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.stdout).toContain('User configuration:')
        expect(result.stdout).toContain(`{ "profile": "${MARKER}" }`)
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
  })

  // A project config carrying a trust-protected overlay field must NOT make
  // `loadConfigWithSources` throw (issue #992): that used to drop the
  // plugin's entire config contribution (all bundled agents) from a single
  // offending project file. The trust boundary itself stays -- the field is
  // stripped and never applies -- but the config load, and `config show`,
  // both succeed, with the diagnostic downgraded to a warning on stderr
  // naming the offending file and key.
  it('a project security-overlay field warns and is ignored, not a load failure', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      writeProjectConfig(project, {
        categories: { review: { model: 'anthropic/haiku' } },
      })

      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toContain('categories.review.model')
      expect(result.stderr).toContain(
        'only valid in user config or OPENCODE_CONFIG_DIR config',
      )
      expect(result.stderr).toContain('has been ignored')
      expect(result.stdout).toContain('Resolved configuration:')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // A malformed config fails earlier than the trust boundary, at the JSONC
  // parse. It names the file but has no key to name, so any prose or docs
  // promising "the file and key" over-promises for this shape.
  it('a malformed project config is skipped: the parse failure is reported in prose and in --json, and the command exits 0', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(path.join(project, '.opencode'), { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      fs.writeFileSync(
        path.join(project, '.opencode', 'systematic.json'),
        '{,]',
      )

      const file = fs.realpathSync(
        path.join(project, '.opencode', 'systematic.json'),
      )
      const result = runCli(['config', 'show'], project, { HOME: home })

      expect(result.exitCode).toBe(0)
      expect(result.stderr).not.toContain('unavailable')
      expect(result.stdout).toContain('Resolved configuration:')
      expect(result.stdout).toContain(`Project config skipped: ${file}`)
      expect(result.stdout).toContain('JSONC parse error')

      const json = runCli(['config', 'show', '--json'], project, { HOME: home })
      expect(json.exitCode).toBe(0)
      const parsed = JSON.parse(json.stdout) as {
        error?: string
        projectSkipped?: { path: string; reason: string }
      }
      expect(parsed.error).toBeUndefined()
      expect(parsed.projectSkipped?.path).toBe(file)
      expect(parsed.projectSkipped?.reason).toContain('JSONC parse error')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  // The prose reason and exit code must both agree with `--json`; they read
  // the same Error. This is the regression that would reintroduce the split.
  //
  // A project config can no longer fail the load (it is skipped), and a
  // project security-overlay field is stripped and warned about (issue #992).
  // So this exercises a still-throwing failure: a malformed overlay VALUE in
  // the user's own config, which names both the file and the key.
  it('the load-failure reason and exit code match --json', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(project, { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      writeUserConfig(home, {
        agents: { 'correctness-reviewer': 'not-an-object' },
      })

      const prose = runCli(['config', 'show'], project, { HOME: home })
      const json = runCli(['config', 'show', '--json'], project, { HOME: home })

      expect(json.exitCode).toBe(1)
      // The `--json` envelope stays on stdout even on failure: that document
      // is the machine-readable output, error field included, so a consumer
      // can still pipe it. Only the prose report moves to stderr.
      const parsed = JSON.parse(json.stdout) as { error: string }
      expect(parsed.error).toContain('agents.correctness-reviewer')
      expect(prose.stderr).toContain(parsed.error)
      expect(prose.exitCode).toBe(json.exitCode)
      // The asymmetry runs both ways: prose diagnostics must never leak
      // into the `--json` branch, or a consumer reading stderr for errors
      // would find the same failure reported twice, in two shapes.
      expect(json.stderr).toBe('')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  describe('--json', () => {
    it('carries activeProfileSourcePath and stays within the file-paths-only contract', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      const envCanary = 'ENV-CANARY-DO-NOT-LEAK-json-5f1c'
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          profile: 'fast',
          profiles: {
            fast: {
              agents: {
                'correctness-reviewer': { model: 'anthropic/haiku' },
              },
            },
          },
        })
        const expectedPath = path.join(home, '.config/opencode/systematic.json')

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
          MY_SECRET_TOKEN: envCanary,
        })

        expect(result.exitCode).toBe(0)
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        expect(parsed.activeProfileSourcePath).toBe(expectedPath)
        // File-paths-only contract: no env values, no raw file content.
        expect(result.stdout).not.toContain(envCanary)
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('activeProfileSourcePath is null when no profile is active', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          agents: {
            'correctness-reviewer': { model: 'anthropic/base-model' },
          },
        })

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
        })

        expect(result.exitCode).toBe(0)
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        expect(parsed.activeProfileSourcePath).toBeNull()
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    // Both the prose routing table and the --json routing array must
    // exclude a disabled agent.
    it('a disabled agent is excluded from the --json routing array', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          disabled_agents: ['correctness-reviewer'],
          categories: { review: { model: 'anthropic/haiku' } },
        })

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
        })

        expect(result.exitCode).toBe(0)
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        const routing = parsed.routing as Array<Record<string, unknown>>
        const disabledEntry = routing.find(
          (r) =>
            (r.target as Record<string, unknown>).agentKey ===
            'correctness-reviewer',
        )
        expect(disabledEntry).toBeUndefined()
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('parses as JSON and has the documented top-level keys', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          profile: 'fast',
          profiles: {
            fast: {
              agents: { 'correctness-reviewer': { model: 'anthropic/haiku' } },
            },
          },
        })

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
        })

        expect(result.exitCode).toBe(0)
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        expect(Object.keys(parsed).sort()).toEqual([
          'activeProfile',
          'activeProfileSourcePath',
          'locations',
          'profileFallback',
          'profileSelectorSource',
          'routing',
          'search',
        ])
        expect(parsed.activeProfile).toBe('fast')
        expect(parsed.profileSelectorSource).toBe('user')
        expect(parsed.profileFallback).toBeNull()
        const locations = parsed.locations as Record<string, unknown>
        expect(Object.keys(locations).sort()).toEqual([
          'custom',
          'customLocal',
          'ignoredProject',
          'project',
          'user',
          'userLocal',
        ])
        expect(typeof locations.user).toBe('string')
        expect(typeof locations.userLocal).toBe('string')
        expect(typeof locations.project).toBe('string')
        expect(locations.custom).toBeNull()
        expect(locations.customLocal).toBeNull()
        expect(locations.ignoredProject).toBeNull()
        const routing = parsed.routing as Array<Record<string, unknown>>
        expect(routing.length).toBeGreaterThan(0)
        const entry = routing.find(
          (r) =>
            (r.target as Record<string, unknown>).agentKey ===
            'correctness-reviewer',
        )
        expect(entry).toBeDefined()
        expect(Object.keys(entry as object).sort()).toEqual([
          'opencode',
          'pi',
          'target',
        ])
        const opencode = (entry as Record<string, unknown>).opencode as Record<
          string,
          unknown
        >
        // 'qualifier' is undefined (unset) for this fixture, so
        // JSON.stringify legitimately omits the key -- only 'model' and
        // 'source' are guaranteed present here.
        for (const key of Object.keys(opencode)) {
          expect(['model', 'qualifier', 'source']).toContain(key)
        }
        expect(opencode.model).toBe('anthropic/haiku')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    // A profile defined and selected entirely from custom config
    // (OPENCODE_CONFIG_DIR), with NO user config file at all, must still
    // be attributed correctly and its routing listed.
    it('lists routing for a profile defined and selected with no user config file at all', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      const custom = path.join(root, 'custom')
      try {
        fs.mkdirSync(project, { recursive: true })
        fs.mkdirSync(custom, { recursive: true })
        fs.writeFileSync(
          path.join(custom, 'systematic.json'),
          JSON.stringify({
            profile: 'work',
            profiles: {
              work: {
                agents: { 'correctness-reviewer': { model: 'a/work' } },
              },
            },
          }),
        )

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
          OPENCODE_CONFIG_DIR: custom,
        })

        expect(result.exitCode).toBe(0)
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        expect(parsed.activeProfile).toBe('work')
        expect(parsed.profileSelectorSource).toBe('custom')
        const routing = parsed.routing as Array<Record<string, unknown>>
        const entry = routing.find(
          (r) =>
            (r.target as Record<string, unknown>).agentKey ===
            'correctness-reviewer',
        )
        expect(entry).toBeDefined()
        const opencode = (entry as Record<string, unknown>).opencode as Record<
          string,
          unknown
        >
        expect(opencode.model).toBe('a/work')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('contains no raw config contents (comment canary absent)', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      const commentCanary = 'JSON-MODE-CANARY-DO-NOT-LEAK-4b7e'
      try {
        fs.mkdirSync(project, { recursive: true })
        fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
        fs.writeFileSync(
          path.join(home, '.config/opencode/systematic.jsonc'),
          `{\n  // ${commentCanary}\n  "agents": { "correctness-reviewer": { "model": "anthropic/haiku" } }\n}`,
        )

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
        })

        expect(result.exitCode).toBe(0)
        expect(result.stdout).not.toContain(commentCanary)
        expect(result.stdout).not.toContain('//')
        expect(() => JSON.parse(result.stdout)).not.toThrow()
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        const routing = parsed.routing as Array<Record<string, unknown>>
        const entry = routing.find(
          (r) =>
            (r.target as Record<string, unknown>).agentKey ===
            'correctness-reviewer',
        )
        expect(
          (
            (entry as Record<string, unknown>).opencode as Record<
              string,
              unknown
            >
          ).model,
        ).toBe('anthropic/haiku')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('prose mode is unchanged when --json is omitted', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        writeUserConfig(home, {
          profile: 'fast',
          profiles: {
            fast: {
              agents: { 'correctness-reviewer': { model: 'anthropic/haiku' } },
            },
          },
        })

        const result = runCli(['config', 'show'], project, { HOME: home })

        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain('Configuration locations:')
        expect(result.stdout).toContain('Active profile: fast')
        expect(() => JSON.parse(result.stdout)).toThrow()
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    it('an unknown flag is rejected with a nonzero exit and usage text', () => {
      const root = mkTempCwd()
      try {
        fs.mkdirSync(root, { recursive: true })
        const result = runCli(['config', 'show', '--bogus'], root)

        expect(result.exitCode).not.toBe(0)
        expect(result.stderr).toContain('Unknown argument')
        expect(result.stderr).toContain('--json')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })

    // A load failure must be reported as `{ error }` with a nonzero exit,
    // not silently degrade to a success-shaped `{ routing: [] }` with no
    // indication anything failed.
    it('a config load failure is reported as { error } with a nonzero exit', () => {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(project, { recursive: true })
        // A variant with no model anywhere is a config-load error (R3b).
        writeUserConfig(home, {
          agents: { 'correctness-reviewer': { variant: 'high' } },
        })

        const result = runCli(['config', 'show', '--json'], project, {
          HOME: home,
        })

        expect(result.exitCode).not.toBe(0)
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>
        expect(typeof parsed.error).toBe('string')
        expect(parsed.error as string).toContain('correctness-reviewer')
        expect(parsed.routing).toBeUndefined()
        expect(parsed.activeProfile).toBeUndefined()
        expect(typeof (parsed.search as Record<string, unknown>)).toBe('object')
        const locations = parsed.locations as Record<string, unknown>
        expect(typeof locations.user).toBe('string')
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    })
  })

  it('prints the removed-setting warning once, naming the file, and still exits 0 when a user config carries the removed workflow_guard key', () => {
    withRemovedKeyConfig(({ configFile, custom, home, project, xdg }) => {
      const result = runCli(['config', 'show'], project, {
        HOME: home,
        OPENCODE_CONFIG_DIR: custom,
        XDG_CONFIG_HOME: xdg,
      })

      expect(result.exitCode).toBe(0)
      const warnings = result.stderr
        .split('\n')
        .filter((line) => line.includes('workflow_guard'))
      expect(warnings).toHaveLength(1)
      expect(warnings[0]).toContain(configFile)
      expect(warnings[0]).toContain('/reference/configuration#removed-settings')
      // The command prints the user file as written, but the resolved
      // configuration carries no guard setting.
      const resolved = result.stdout.split('Resolved configuration')[1] ?? ''
      expect(resolved).not.toContain('workflow_guard')
    })
  })
})

// ---------------------------------------------------------------------------
// CLI: config show locations and Search section
// ---------------------------------------------------------------------------

describe('cli config show: locations and search', () => {
  interface ShowBox {
    readonly root: string
    readonly project: string
    readonly home: string
    readonly userDir: string
    readonly env: Record<string, string>
  }

  function mkShowBox(): ShowBox {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-cli-show-')),
    )
    const project = path.join(root, 'project')
    const home = path.join(root, 'home')
    const userDir = path.join(home, '.config/opencode')
    fs.mkdirSync(path.join(project, '.git'), { recursive: true })
    fs.mkdirSync(path.join(project, 'docs/solutions'), { recursive: true })
    fs.writeFileSync(
      path.join(project, 'docs/solutions/zebra-flake.md'),
      '---\ntitle: Zebra crossing flake\n---\n\nThe zebra flake appears when retries overlap.\n',
    )
    fs.mkdirSync(userDir, { recursive: true })
    return {
      root,
      project,
      home,
      userDir,
      env: { HOME: home, OPENCODE_CONFIG_DIR: '' },
    }
  }

  function writeIn(dir: string, name: string, content: string): void {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }

  function showJson(
    box: ShowBox,
    cwd = box.project,
    extraEnv: Record<string, string> = {},
  ): {
    parsed: Record<string, unknown>
    exitCode: number
    stdout: string
    stderr: string
  } {
    const result = runCli(['config', 'show', '--json'], cwd, {
      ...box.env,
      ...extraEnv,
    })
    return {
      ...result,
      parsed: JSON.parse(result.stdout) as Record<string, unknown>,
    }
  }

  interface SourceRow {
    readonly name: string
    readonly status: string
    readonly origin: string
    readonly format?: string
    readonly roots?: ReadonlyArray<{ path: string; present: boolean | null }>
    readonly exclude?: readonly string[]
    readonly warnings: readonly string[]
    readonly reason?: string
  }

  interface SearchSection {
    readonly enabled: boolean
    readonly allowProjectSources: readonly string[]
    readonly projectAllowed: boolean
    readonly projectRoot: string
    readonly sources: readonly SourceRow[]
    readonly builtIn: ReadonlyArray<{
      kind: string
      directory: string
      state: string
    }>
    readonly warnings: readonly string[]
  }

  function searchOf(parsed: Record<string, unknown>): SearchSection {
    return parsed.search as SearchSection
  }

  it('lists the local, custom and ignored-project paths and keeps the existing keys', () => {
    const box = mkShowBox()
    const custom = path.join(box.root, 'custom')
    try {
      writeIn(box.project, '.systematic.jsonc', '{}')
      writeIn(path.join(box.project, '.opencode'), 'systematic.json', '{}')
      writeIn(custom, 'systematic.json', '{}')

      const { parsed, exitCode } = showJson(box, box.project, {
        OPENCODE_CONFIG_DIR: custom,
      })

      expect(exitCode).toBe(0)
      const locations = parsed.locations as Record<string, unknown>
      expect(Object.keys(locations).sort()).toEqual([
        'custom',
        'customLocal',
        'ignoredProject',
        'project',
        'user',
        'userLocal',
      ])
      expect(locations).toEqual({
        user: path.join(box.userDir, 'systematic.json'),
        userLocal: path.join(box.userDir, 'systematic.local.json'),
        project: path.join(box.project, '.systematic.jsonc'),
        ignoredProject: path.join(box.project, '.opencode/systematic.json'),
        custom: path.join(custom, 'systematic.json'),
        customLocal: path.join(custom, 'systematic.local.json'),
      })
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('has no custom paths without a custom directory and no ignored project file without a shadow', () => {
    const box = mkShowBox()
    try {
      const { parsed } = showJson(box)
      const locations = parsed.locations as Record<string, unknown>
      expect(locations.custom).toBeNull()
      expect(locations.customLocal).toBeNull()
      expect(locations.ignoredProject).toBeNull()
      expect(locations.project).toBe(
        path.join(box.project, '.opencode/systematic.json'),
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('resolves the project file from the repository root when run in a subfolder', () => {
    const box = mkShowBox()
    const inner = path.join(box.project, 'packages/inner')
    try {
      fs.mkdirSync(inner, { recursive: true })
      writeIn(box.project, '.systematic.json', '{}')

      const { parsed } = showJson(box, inner)
      expect((parsed.locations as Record<string, unknown>).project).toBe(
        path.join(box.project, '.systematic.json'),
      )
      expect(searchOf(parsed).projectRoot).toBe(box.project)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('human output lists the same paths', () => {
    const box = mkShowBox()
    const custom = path.join(box.root, 'custom')
    try {
      writeIn(box.project, '.systematic.jsonc', '{}')
      writeIn(path.join(box.project, '.opencode'), 'systematic.json', '{}')
      writeIn(custom, 'systematic.json', '{}')

      const result = runCli(['config', 'show'], box.project, {
        ...box.env,
        OPENCODE_CONFIG_DIR: custom,
      })

      expect(result.exitCode).toBe(0)
      const { parsed } = showJson(box, box.project, {
        OPENCODE_CONFIG_DIR: custom,
      })
      const locations = parsed.locations as Record<string, string>
      for (const location of Object.values(locations)) {
        expect(result.stdout).toContain(location)
      }
      expect(result.stdout).toContain(
        `  User config:            ${locations.user}`,
      )
      expect(result.stdout).toContain(
        `  Project config:         ${locations.project}`,
      )
      expect(result.stdout).toContain(
        `  Ignored project config: ${locations.ignoredProject}`,
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('reports enabled, the allow list and the origin of a source defined in a local file', () => {
    const box = mkShowBox()
    const vault = path.join(box.home, 'vault')
    try {
      fs.mkdirSync(vault, { recursive: true })
      writeIn(
        box.userDir,
        'systematic.local.json',
        JSON.stringify({
          search: {
            allow_project_sources: [box.project],
            sources: [
              {
                name: 'wiki',
                format: 'markdown',
                roots: [vault, path.join(box.home, 'gone')],
                projects: [box.project],
                exclude: ['log.md', '[secret-pattern]'],
              },
              {
                name: 'theirs',
                format: 'markdown',
                roots: [vault],
                projects: ['/some/other/project'],
              },
            ],
          },
        }),
      )

      const { parsed, exitCode, stdout } = showJson(box)

      expect(exitCode).toBe(0)
      const search = searchOf(parsed)
      expect(search.enabled).toBe(true)
      expect(search.allowProjectSources).toEqual([box.project])
      expect(search.projectAllowed).toBe(true)
      expect(search.projectRoot).toBe(box.project)
      expect(search.sources.map((source) => source.name)).toEqual(['wiki'])
      const wiki = search.sources[0]
      expect(wiki).toMatchObject({
        origin: 'user.local',
        format: 'markdown',
        status: 'missing root',
        exclude: ['log.md'],
        roots: [
          { path: vault, present: true },
          { path: path.join(box.home, 'gone'), present: false },
        ],
      })
      expect(wiki?.warnings).toHaveLength(1)
      expect(wiki?.warnings[0]).toContain('exclude[1]')
      expect(stdout).not.toContain('secret-pattern')
      expect(search.builtIn).toEqual([
        {
          kind: 'solution',
          directory: path.join(box.project, 'docs/solutions'),
          state: 'present',
        },
        {
          kind: 'plan',
          directory: path.join(box.project, 'docs/plans'),
          state: 'missing',
        },
        {
          kind: 'brainstorm',
          directory: path.join(box.project, 'docs/brainstorms'),
          state: 'missing',
        },
        {
          kind: 'ideation',
          directory: path.join(box.project, 'docs/ideation'),
          state: 'missing',
        },
      ])
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('human output prints the Search section with the same facts', () => {
    const box = mkShowBox()
    const vault = path.join(box.home, 'vault')
    try {
      fs.mkdirSync(vault, { recursive: true })
      writeIn(
        box.userDir,
        'systematic.local.json',
        JSON.stringify({
          search: {
            allow_project_sources: [box.project],
            sources: [
              {
                name: 'wiki',
                format: 'markdown',
                roots: [vault, path.join(box.home, 'gone')],
                projects: [box.project],
                exclude: ['log.md'],
              },
            ],
          },
        }),
      )

      const result = runCli(['config', 'show'], box.project, box.env)

      expect(result.exitCode).toBe(0)
      const section = result.stdout.split('\nSearch:')[1] ?? ''
      expect(section).not.toBe('')
      expect(section).toContain('Enabled:')
      expect(section).toContain(box.project)
      expect(section).toContain('wiki [missing root]')
      expect(section).toContain('user.local')
      expect(section).toContain(`${vault} (present)`)
      expect(section).toContain(`${path.join(box.home, 'gone')} (missing)`)
      expect(section).toContain('log.md')
      expect(section).toContain('solution')
      expect(section).toContain('present')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('never prints a local file raw text, but shows what it defines', () => {
    const box = mkShowBox()
    const sentinel = 'LOCAL-SENTINEL-DO-NOT-LEAK-71c9'
    const vault = path.join(box.home, 'vault')
    const custom = path.join(box.root, 'custom')
    try {
      fs.mkdirSync(vault, { recursive: true })
      const local = `{\n  // ${sentinel}\n  "search": {\n    "allow_project_sources": ["${box.project}"],\n    "sources": [{ "name": "wiki", "format": "markdown", "roots": ["${vault}"], "projects": ["${box.project}"] }]\n  }\n}`
      writeIn(box.userDir, 'systematic.local.jsonc', local)
      writeIn(custom, 'systematic.local.jsonc', local)

      const human = runCli(['config', 'show'], box.project, {
        ...box.env,
        OPENCODE_CONFIG_DIR: custom,
      })
      const json = showJson(box, box.project, { OPENCODE_CONFIG_DIR: custom })

      expect(human.exitCode).toBe(0)
      expect(human.stdout).not.toContain(sentinel)
      expect(json.stdout).not.toContain(sentinel)
      expect(human.stderr).not.toContain(sentinel)
      for (const text of [human.stdout, json.stdout]) {
        expect(text).toContain('wiki')
        expect(text).toContain(vault)
      }
      expect(searchOf(json.parsed).allowProjectSources).toEqual([box.project])
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('an invalid local file gives the error shape plus search, and still exits 1', () => {
    const box = mkShowBox()
    const vault = path.join(box.home, 'vault')
    try {
      fs.mkdirSync(vault, { recursive: true })
      // `variant` with no model anywhere fails the full load; the `search`
      // block in the same file is still readable on its own.
      writeIn(
        box.userDir,
        'systematic.local.json',
        JSON.stringify({
          agents: { 'correctness-reviewer': { variant: 'high' } },
          search: {
            sources: [
              {
                name: 'wiki',
                format: 'markdown',
                roots: [vault],
                projects: [box.project],
              },
            ],
          },
        }),
      )

      const json = showJson(box)
      expect(json.exitCode).toBe(1)
      expect(typeof json.parsed.error).toBe('string')
      expect(json.parsed.routing).toBeUndefined()
      expect(searchOf(json.parsed).sources.map((s) => s.name)).toEqual(['wiki'])

      const human = runCli(['config', 'show'], box.project, box.env)
      expect(human.exitCode).toBe(1)
      expect(human.stdout).toContain('\nSearch:')
      expect(human.stdout).toContain('wiki [active]')
      expect(human.stderr).toContain('correctness-reviewer')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('a local file that does not parse is named in the search warnings', () => {
    const box = mkShowBox()
    try {
      const localPath = path.join(box.userDir, 'systematic.local.json')
      fs.writeFileSync(localPath, '{ "search": { "sources": [ ')

      const json = showJson(box)
      expect(json.exitCode).toBe(1)
      expect(searchOf(json.parsed).warnings.join('\n')).toContain(localPath)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('names a project proposal off the allow list here, while the tool, the bin and the CLI search never do', async () => {
    const box = mkShowBox()
    try {
      writeIn(
        path.join(box.project, '.opencode'),
        'systematic.json',
        JSON.stringify({
          search: {
            sources: [
              {
                name: 'quokka-notes',
                format: 'markdown',
                roots: ['docs/quokka-vault'],
              },
            ],
          },
        }),
      )

      const json = showJson(box)
      const proposal = searchOf(json.parsed).sources.find(
        (source) => source.name === 'quokka-notes',
      )
      expect(proposal).toMatchObject({
        status: 'not allowed',
        origin: 'project',
        roots: [
          {
            path: path.join(box.project, 'docs/quokka-vault'),
            present: null,
          },
        ],
      })
      const human = runCli(['config', 'show'], box.project, box.env)
      for (const text of [json.stdout, human.stdout]) {
        expect(text).toContain('quokka-notes')
        expect(text).toContain('docs/quokka-vault')
      }

      const configOptions = { homeDir: box.home, customConfigDir: null }
      const tool = await runSearch(
        { query: 'zebra', kind: 'external' },
        { startDir: box.project, configOptions },
      )
      const binOut: string[] = []
      const binErr: string[] = []
      await runClaudeCodeSearch({
        argv: ['zebra', '--kind', 'external'],
        cwd: box.project,
        userLevel: configOptions,
        outputSink: (message) => binOut.push(message),
        errorSink: (message) => binErr.push(message),
      })
      const cliSearch = runCli(
        ['search', 'zebra', '--kind', 'external'],
        box.project,
        box.env,
      )
      for (const reply of [
        tool.text,
        binOut.join('\n'),
        binErr.join('\n'),
        cliSearch.stdout,
        cliSearch.stderr,
      ]) {
        expect(reply).not.toContain('quokka')
      }
      expect(tool.text).toContain('not in search.allow_project_sources')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('keeps the warnings that name a not-allowed proposal out of the fixed and the normal reply, and shows them here', async () => {
    const box = mkShowBox()
    const vault = path.join(box.home, 'vault')
    try {
      fs.mkdirSync(vault, { recursive: true })
      fs.writeFileSync(
        path.join(vault, 'zebra-wiki.md'),
        '# Zebra wiki page\n\nThe zebra flake is documented here.\n',
      )
      writeIn(
        path.join(box.project, '.opencode'),
        'systematic.json',
        JSON.stringify({
          search: {
            sources: [
              {
                name: 'quokka-notes',
                format: 'markdown',
                roots: ['docs/quokka-vault'],
                exclude: ['[bad]'],
              },
              { name: 'quokka-broken', format: 'markdown', roots: ['..'] },
            ],
          },
        }),
      )
      const configOptions = { homeDir: box.home, customConfigDir: null }

      const repliesFor = async (): Promise<string[]> => {
        const tool = await runSearch(
          { query: 'zebra', kind: 'external' },
          { startDir: box.project, configOptions },
        )
        const binOut: string[] = []
        const binErr: string[] = []
        await runClaudeCodeSearch({
          argv: ['zebra', '--kind', 'external'],
          cwd: box.project,
          userLevel: configOptions,
          outputSink: (message) => binOut.push(message),
          errorSink: (message) => binErr.push(message),
        })
        const cliSearch = runCli(
          ['search', 'zebra', '--kind', 'external'],
          box.project,
          box.env,
        )
        // The CLI's stderr carries the config loader's notes about the project
        // file, which name no proposal of a project that is not allowed.
        return [
          tool.text,
          binOut.join('\n'),
          binErr.join('\n'),
          cliSearch.stdout,
          cliSearch.stderr,
        ]
      }

      // Fixed reply: no user source is active.
      const fixed = await repliesFor()
      expect(fixed[0]).toContain('not in search.allow_project_sources')
      for (const reply of fixed) expect(reply).not.toContain('quokka')

      // Normal reply: a mapped user source is active beside the proposals.
      writeIn(
        box.userDir,
        'systematic.json',
        JSON.stringify({
          search: {
            sources: [
              {
                name: 'wiki',
                format: 'markdown',
                roots: [vault],
                projects: [box.project],
              },
            ],
          },
        }),
      )
      const normal = await repliesFor()
      expect(normal[0]).toContain('wiki (user)')
      for (const reply of normal) expect(reply).not.toContain('quokka')

      // Once the project is allowed, the CLI's stderr carries the loader's
      // warnings about its entries.
      writeIn(
        box.userDir,
        'systematic.json',
        JSON.stringify({
          search: { allow_project_sources: [box.project] },
        }),
      )
      const allowedStderr = (await repliesFor())[4] ?? ''
      expect(allowedStderr).toContain('quokka-broken')
      expect(allowedStderr).toContain('exclude[0]')
      writeIn(
        box.userDir,
        'systematic.json',
        JSON.stringify({
          search: {
            sources: [
              {
                name: 'wiki',
                format: 'markdown',
                roots: [vault],
                projects: [box.project],
              },
            ],
          },
        }),
      )

      const rows = searchOf(showJson(box).parsed).sources
      const notes = rows.find((row) => row.name === 'quokka-notes')
      expect(notes?.status).toBe('not allowed')
      expect(notes?.warnings.join('\n')).toContain('exclude[0]')
      const broken = rows.find((row) => row.name === 'quokka-broken')
      expect(broken?.status).toBe('dropped invalid')
      expect(broken?.warnings.join('\n')).toContain('dropped')
      const human = runCli(['config', 'show'], box.project, box.env)
      expect(human.stdout).toContain('quokka-notes')
      expect(human.stdout).toContain('quokka-broken')
      expect(human.stdout).toContain('exclude[0]')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('reports a project source whose root is a symlink as root rejected, in JSON and in the human output', () => {
    const box = mkShowBox()
    try {
      fs.mkdirSync(path.join(box.project, 'real'), { recursive: true })
      fs.symlinkSync(
        path.join(box.project, 'real'),
        path.join(box.project, 'docs/linked'),
      )
      writeIn(
        box.userDir,
        'systematic.json',
        JSON.stringify({ search: { allow_project_sources: [box.project] } }),
      )
      writeIn(
        path.join(box.project, '.opencode'),
        'systematic.json',
        JSON.stringify({
          search: {
            sources: [
              { name: 'linked', format: 'markdown', roots: ['docs/linked'] },
            ],
          },
        }),
      )

      const { parsed } = showJson(box)
      const row = searchOf(parsed).sources.find((s) => s.name === 'linked')
      expect(row?.status).toBe('root rejected')
      expect(row?.reason).toBe('a project root is a symlink')

      const human = runCli(['config', 'show'], box.project, box.env)
      expect(human.stdout).toContain('linked [root rejected]')
      expect(human.stdout).toContain('reason:  a project root is a symlink')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('gives each warning to the declaration that produced it, in JSON and in the human output', () => {
    const box = mkShowBox()
    const vault = path.join(box.home, 'vault')
    try {
      fs.mkdirSync(vault, { recursive: true })
      const baseFile = path.join(box.userDir, 'systematic.json')
      const localFile = path.join(box.userDir, 'systematic.local.json')
      const projectFile = path.join(box.project, '.opencode/systematic.json')
      writeIn(
        box.userDir,
        'systematic.json',
        JSON.stringify({
          search: {
            allow_project_sources: [box.project],
            sources: [
              {
                name: 'notes',
                format: 'markdown',
                roots: [vault],
                projects: [box.project],
                exclude: ['[bad]'],
              },
            ],
          },
        }),
      )
      writeIn(
        box.userDir,
        'systematic.local.json',
        JSON.stringify({
          search: {
            sources: [{ name: 'notes', format: 'markdown', roots: [vault] }],
          },
        }),
      )
      writeIn(
        path.join(box.project, '.opencode'),
        'systematic.json',
        JSON.stringify({
          search: {
            sources: [{ name: 'notes', format: 'markdown', roots: ['..'] }],
          },
        }),
      )

      const rows = searchOf(showJson(box).parsed).sources.filter(
        (row) => row.name === 'notes',
      )
      expect(rows).toHaveLength(3)
      const owned = rows.map((row) => {
        expect(row.warnings).toHaveLength(1)
        return [row.status, row.origin, row.warnings[0] ?? ''] as const
      })
      const valid = owned.find(([status]) => status !== 'dropped invalid')
      const droppedLocal = owned.find(
        ([status, , warning]) =>
          status === 'dropped invalid' && warning.includes(localFile),
      )
      const droppedProject = owned.find(
        ([status, origin]) =>
          status === 'dropped invalid' && origin === 'project',
      )
      expect(valid?.[2]).toContain('exclude[0]')
      expect(valid?.[2]).toContain(baseFile)
      expect(droppedLocal?.[2]).toContain('was dropped')
      expect(droppedProject?.[2]).toContain('was dropped')
      expect(droppedProject?.[2]).toContain(projectFile)

      const human = runCli(['config', 'show'], box.project, box.env)
      const section = human.stdout.split('\nSearch:')[1] ?? ''
      const blocks = section
        .split(/\n {4}(?=\S)/)
        .filter((block) => block.startsWith('notes ['))
      expect(blocks).toHaveLength(3)
      for (const block of blocks) {
        const warningLines = block
          .split('\n')
          .filter((line) => line.startsWith('      warning:'))
        expect(warningLines).toHaveLength(1)
        const active =
          block.startsWith('notes [missing root]') ||
          block.startsWith('notes [active]')
        if (active) {
          expect(warningLines[0]).toContain('exclude[0]')
          expect(warningLines[0]).toContain(baseFile)
        } else if (block.includes('origin:  project')) {
          expect(warningLines[0]).toContain(projectFile)
        } else {
          expect(warningLines[0]).toContain(localFile)
        }
      }
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  describe('a config file the dump cannot read', () => {
    const OVERSIZED = ' '.repeat(1024 * 1024 + 1)

    /** The Search section prints, and a one-line note names the file and the reason. */
    function expectNote(
      result: { stdout: string; stderr: string; exitCode: number },
      heading: string,
      file: string,
      reason: string,
    ): void {
      expect(result.stdout).toContain(`\n${heading}:\n`)
      expect(result.stdout).toContain(
        `  ${file} could not be shown: ${reason}\n`,
      )
      expect(result.stdout).toContain('\nSearch:')
      expect(result.stdout).toContain('Built-in kinds:')
      expect(result.stdout.length).toBeLessThan(200_000)
      expect(result.stderr).not.toContain('EISDIR')
    }

    it('an oversized root config is not dumped', () => {
      const box = mkShowBox()
      try {
        const file = path.join(box.project, '.systematic.json')
        writeIn(box.project, '.systematic.json', `{}${OVERSIZED}`)
        const result = runCli(['config', 'show'], box.project, box.env)
        expectNote(
          result,
          'Project configuration',
          file,
          'file is larger than 1 MB',
        )
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(`Project config skipped: ${file}`)
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('a directory at the config path is reported', () => {
      const box = mkShowBox()
      try {
        const file = path.join(box.project, '.systematic.json')
        fs.mkdirSync(file)
        const result = runCli(['config', 'show'], box.project, box.env)
        expectNote(result, 'Project configuration', file, 'not a regular file')
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(`Project config skipped: ${file}`)
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('a FIFO at the config path does not block the command', () => {
      const box = mkShowBox()
      try {
        const file = path.join(box.project, '.systematic.json')
        expect(spawnSync('mkfifo', [file]).status).toBe(0)
        const result = runCli(['config', 'show'], box.project, box.env)
        expectNote(result, 'Project configuration', file, 'not a regular file')
        expect(result.exitCode).toBe(0)
        expect(result.stdout).toContain(`Project config skipped: ${file}`)
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('a dangling link at the config path is reported', () => {
      const box = mkShowBox()
      try {
        const file = path.join(box.project, '.systematic.json')
        fs.symlinkSync(path.join(box.project, 'no-such-target'), file)
        const result = runCli(['config', 'show'], box.project, box.env)
        // The project file is repository-controlled, so the dump withholds a
        // link it cannot resolve (#1314) instead of attempting the read.
        expect(result.stdout).toContain('\nProject configuration:\n')
        expect(result.stdout).toContain(
          `  ${file} is not shown: it could not be resolved\n`,
        )
        expect(result.stdout).toContain('\nSearch:')
        expect(result.stdout).not.toContain('no-such-target')
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('an oversized user config is not dumped', () => {
      const box = mkShowBox()
      try {
        const file = path.join(box.userDir, 'systematic.json')
        fs.writeFileSync(file, `{}${OVERSIZED}`)
        const result = runCli(['config', 'show'], box.project, box.env)
        expectNote(
          result,
          'User configuration',
          file,
          'file is larger than 1 MB',
        )
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('a directory at the user config path is reported', () => {
      const box = mkShowBox()
      try {
        const file = path.join(box.userDir, 'systematic.json')
        fs.mkdirSync(file)
        const result = runCli(['config', 'show'], box.project, box.env)
        expectNote(result, 'User configuration', file, 'not a regular file')
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('a readable file is still printed as it is', () => {
      const box = mkShowBox()
      try {
        writeIn(box.project, '.systematic.json', '{ "disabled_skills": [] }')
        const result = runCli(['config', 'show'], box.project, box.env)
        expect(result.stdout).toContain(
          'Project configuration:\n{ "disabled_skills": [] }',
        )
        expect(result.stdout).not.toContain('could not be shown')
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })
  })
})

// ---------------------------------------------------------------------------
// CLI: pi-subagents command
// ---------------------------------------------------------------------------

describe('cli pi-subagents', () => {
  it('pi-subagents with no subcommand prints usage and exits nonzero', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['pi-subagents'], cwd)
      expect(result.exitCode).not.toBe(0)
      expect(result.stderr).toMatch(
        /usage|subcommand|preview|export|refresh|cleanup/i,
      )
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('pi-subagents with unknown subcommand exits nonzero', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['pi-subagents', 'bogus'], cwd)
      expect(result.exitCode).not.toBe(0)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('backward compat: existing setup --harness pi still works', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['setup', '--harness', 'pi'], cwd)
      expect(result.exitCode).toBe(0)
      expect(fs.existsSync(path.join(cwd, '.pi', 'settings.json'))).toBe(true)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('preview: exits 0 and writes nothing', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['pi-subagents', 'preview'], cwd)
      expect(result.exitCode).toBe(0)
      // No .pi/agents directory created
      expect(fs.existsSync(path.join(cwd, '.pi', 'agents'))).toBe(false)
      // Output mentions the target path and some action words
      expect(result.stdout).toMatch(/\.pi[/\\]agents/i)
      expect(result.stdout).toMatch(/create|update|refuse/i)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('preview --scope global: exits 0 and writes nothing, shows global path', () => {
    const cwd = mkTempCwd()
    const fakeGlobal = mkTempCwd()
    try {
      const result = runCli(
        ['pi-subagents', 'preview', '--scope', 'global'],
        cwd,
        { PI_CODING_AGENT_DIR: fakeGlobal },
      )
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(fakeGlobal)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
      fs.rmSync(fakeGlobal, { recursive: true, force: true })
    }
  })

  it('export: writes persona files under .pi/agents/', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['pi-subagents', 'export'], cwd)
      expect(result.exitCode).toBe(0)

      const agentsDir = path.join(cwd, '.pi', 'agents')
      expect(fs.existsSync(agentsDir)).toBe(true)

      const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'))
      expect(files.length).toBeGreaterThan(0)
      for (const f of files) {
        expect(f).toMatch(/^systematic-[a-z0-9-]+\.md$/)
      }
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('export: prints per-file preview action lines before the mutation summary', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['pi-subagents', 'export'], cwd)
      expect(result.exitCode).toBe(0)

      const targetIdx = result.stdout.indexOf('Target:')
      const createIdx = result.stdout.indexOf('(create)')
      const summaryIdx = result.stdout.indexOf('Summary:')
      const exportedIdx = result.stdout.indexOf('Exported')

      // Preview renders per-file action lines (e.g. "+ foo.md  (create)")
      expect(createIdx).toBeGreaterThan(-1)
      // Preview renders a Summary line before the export mutates anything
      expect(summaryIdx).toBeGreaterThan(-1)
      // Ordering: target, then action lines, then summary, then mutation result
      expect(targetIdx).toBeGreaterThan(-1)
      expect(createIdx).toBeGreaterThan(targetIdx)
      expect(summaryIdx).toBeGreaterThan(createIdx)
      expect(exportedIdx).toBeGreaterThan(summaryIdx)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('export idempotent: second run reports no changes', () => {
    const cwd = mkTempCwd()
    try {
      runCli(['pi-subagents', 'export'], cwd)
      const result2 = runCli(['pi-subagents', 'export'], cwd)
      expect(result2.exitCode).toBe(0)
      expect(result2.stdout).toMatch(/no changes|up.to.date|already/i)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('export refuses to overwrite pre-existing unowned file', () => {
    const cwd = mkTempCwd()
    try {
      const agentsDir = path.join(cwd, '.pi', 'agents')
      fs.mkdirSync(agentsDir, { recursive: true })
      fs.writeFileSync(
        path.join(agentsDir, 'systematic-adversarial-reviewer.md'),
        'user content',
      )

      runCli(['pi-subagents', 'export'], cwd)
      // Export with pre-existing unowned file: either nonzero or ok with warning
      // Either way, the user file must be untouched
      expect(
        fs.readFileSync(
          path.join(agentsDir, 'systematic-adversarial-reviewer.md'),
          'utf-8',
        ),
      ).toBe('user content')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('refresh: reports drift after manual file edit', () => {
    const cwd = mkTempCwd()
    try {
      runCli(['pi-subagents', 'export'], cwd)
      const agentsDir = path.join(cwd, '.pi', 'agents')
      const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'))
      const first = files[0]
      expect(first).toBeDefined()
      if (!first) return
      const filePath = path.join(agentsDir, first)
      const original = fs.readFileSync(filePath, 'utf-8')
      fs.appendFileSync(filePath, '\n<!-- drift -->')

      const result = runCli(['pi-subagents', 'refresh'], cwd)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toMatch(/updated|refresh|restored/i)
      expect(fs.readFileSync(filePath, 'utf-8')).toBe(original)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('cleanup: removes all generated files and manifest, leaves user files', () => {
    const cwd = mkTempCwd()
    try {
      runCli(['pi-subagents', 'export'], cwd)
      const agentsDir = path.join(cwd, '.pi', 'agents')
      // Plant a user file
      fs.writeFileSync(path.join(agentsDir, 'my-agent.md'), 'user')

      const result = runCli(['pi-subagents', 'cleanup'], cwd)
      expect(result.exitCode).toBe(0)

      // All systematic-*.md gone
      const remaining = fs
        .readdirSync(agentsDir)
        .filter((f) => f !== 'my-agent.md')
      expect(remaining).toHaveLength(0)
      // User file survives
      expect(
        fs.readFileSync(path.join(agentsDir, 'my-agent.md'), 'utf-8'),
      ).toBe('user')
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('default scope is project when --scope omitted', () => {
    const cwd = mkTempCwd()
    try {
      runCli(['pi-subagents', 'export'], cwd)
      expect(fs.existsSync(path.join(cwd, '.pi', 'agents'))).toBe(true)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('--scope global writes to PI_CODING_AGENT_DIR/agents', () => {
    const cwd = mkTempCwd()
    const globalBase = mkTempCwd()
    try {
      const result = runCli(
        ['pi-subagents', 'export', '--scope', 'global'],
        cwd,
        { PI_CODING_AGENT_DIR: globalBase },
      )
      expect(result.exitCode).toBe(0)
      const agentsDir = path.join(globalBase, 'agents')
      expect(fs.existsSync(agentsDir)).toBe(true)
      const files = fs.readdirSync(agentsDir).filter((f) => f.endsWith('.md'))
      expect(files.length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
      fs.rmSync(globalBase, { recursive: true, force: true })
    }
  })

  it('export applies trusted custom-config-dir model overlay to matching exported persona', () => {
    const cwd = mkTempCwd()
    const customConfigDir = mkTempCwd()
    try {
      fs.writeFileSync(
        path.join(customConfigDir, 'systematic.json'),
        JSON.stringify({
          agents: { 'repo-research-analyst': { model: 'openai/gpt-5' } },
        }),
      )

      const result = runCli(['pi-subagents', 'export'], cwd, {
        OPENCODE_CONFIG_DIR: customConfigDir,
      })
      expect(result.exitCode).toBe(0)

      const target = path.join(
        cwd,
        '.pi',
        'agents',
        'systematic-repo-research-analyst.md',
      )
      expect(fs.existsSync(target)).toBe(true)
      expect(fs.readFileSync(target, 'utf-8')).toMatch(
        /^model: "openai\/gpt-5"$/m,
      )
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
      fs.rmSync(customConfigDir, { recursive: true, force: true })
    }
  })

  it('export fails closed on malformed pi_subagents config before writing anything', () => {
    const cwd = mkTempCwd()
    const customConfigDir = mkTempCwd()
    try {
      fs.writeFileSync(
        path.join(customConfigDir, 'systematic.json'),
        JSON.stringify({
          pi_subagents: { agents: { x: { thinking: 'turbo' } } },
        }),
      )

      const result = runCli(['pi-subagents', 'export'], cwd, {
        OPENCODE_CONFIG_DIR: customConfigDir,
      })
      expect(result.exitCode).not.toBe(0)
      expect(fs.existsSync(path.join(cwd, '.pi', 'agents'))).toBe(false)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
      fs.rmSync(customConfigDir, { recursive: true, force: true })
    }
  })

  it('export with a remove-only plan (stale manifest-owned file, nothing to create/update) still invokes exportPersonas and removes the stale file', () => {
    const cwd = mkTempCwd()
    try {
      // Populate the manifest-owned persona set first via a real export.
      const first = runCli(['pi-subagents', 'export'], cwd)
      expect(first.exitCode).toBe(0)
      const agentsDir = path.join(cwd, '.pi', 'agents')

      // Inject a stale manifest entry (no longer curated) for a file that
      // exists on disk with a hash matching the manifest — this makes the
      // plan remove-only: no create/update/refuse actions, only `remove`.
      const manifestPath = path.join(agentsDir, MANIFEST_FILENAME)
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
        generatedAt: string
        agentsRoot: string
        files: { filename: string; hash: string; status: string }[]
      }
      const staleFilename = 'systematic-no-longer-curated.md'
      const staleContent = 'stale content'
      fs.writeFileSync(
        path.join(agentsDir, staleFilename),
        staleContent,
        'utf-8',
      )
      manifest.files.push({
        filename: staleFilename,
        hash: crypto.createHash('sha256').update(staleContent).digest('hex'),
        status: 'exported',
      })
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

      // Second export: every curated persona is already up to date (skip),
      // and the only action in the plan is the `remove` of the stale file.
      const result = runCli(['pi-subagents', 'export'], cwd)
      expect(result.exitCode).toBe(0)

      // The stale file must actually be removed — proves exportPersonas ran
      // rather than short-circuiting on "no create/update/refuse" work.
      expect(fs.existsSync(path.join(agentsDir, staleFilename))).toBe(false)

      // The final mutation-result line must not claim "no changes", since a
      // removal did happen (per-file preview lines legitimately say
      // "(up to date)" for the still-current personas — only the terminal
      // summary sentence is under test here).
      expect(result.stdout).not.toContain(
        'All persona files are already up to date. No changes.',
      )
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('uses injected config roots instead of process-global config locations', () => {
    const root = mkTempCwd()
    const globalCustomDir = path.join(root, 'global-custom')
    const previousCustomDir = process.env.OPENCODE_CONFIG_DIR
    try {
      fs.mkdirSync(globalCustomDir, { recursive: true })
      fs.writeFileSync(
        path.join(globalCustomDir, 'systematic.json'),
        JSON.stringify({
          bootstrap: { file: '/private/global-secret-path' },
          skills_as_commands: false,
        }),
      )
      const roots = {
        ...makeCapabilityRoots(root),
        configDir: path.join(root, 'injected-config'),
        opencodeConfigDirOverride: undefined,
      }
      process.env.OPENCODE_CONFIG_DIR = globalCustomDir

      const result = runObservedCapabilities(roots)
      const parsed = JSON.parse(result.stdout) as {
        facts: Array<Record<string, unknown>>
        sources: Array<Record<string, unknown>>
      }

      expect(result.status).toBe(0)
      expect(parsed.sources).not.toContainEqual(
        expect.objectContaining({
          sourceId: 'config:custom',
          presence: 'present',
        }),
      )
      expect(parsed.facts).not.toContainEqual(
        expect.objectContaining({
          fieldPath: 'skills_as_commands',
          sourceId: 'config:custom',
        }),
      )
      expect(result.stdout).not.toContain(globalCustomDir)
      expect(result.stdout).not.toContain('global-secret')
    } finally {
      if (previousCustomDir === undefined) {
        delete process.env.OPENCODE_CONFIG_DIR
      } else {
        process.env.OPENCODE_CONFIG_DIR = previousCustomDir
      }
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps successful capabilities stderr empty when config drops removed names', () => {
    const root = mkTempCwd()
    const home = path.join(root, 'home')
    const xdg = path.join(root, 'xdg')
    const custom = path.join(root, 'custom')
    const project = path.join(root, 'project')
    try {
      fs.mkdirSync(path.join(project, '.opencode'), { recursive: true })
      fs.mkdirSync(home, { recursive: true })
      fs.mkdirSync(xdg, { recursive: true })
      fs.mkdirSync(custom, { recursive: true })
      fs.writeFileSync(
        path.join(project, '.opencode/systematic.json'),
        JSON.stringify({ categories: { docs: {} } }),
      )

      const result = runCli(['capabilities'], project, {
        HOME: home,
        OPENCODE_CONFIG_DIR: custom,
        XDG_CONFIG_HOME: xdg,
      })

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe('')
      expect(() => JSON.parse(result.stdout)).not.toThrow()
      expect(result.stderr).not.toContain('docs')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps valid skill winners while reporting a separate malformed-source fact', () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-capabilities-'),
    )
    try {
      const roots = makeCapabilityRoots(root)
      const winnerDir = path.join(roots.cwd, '.opencode/skills/good')
      const brokenDir = path.join(roots.cwd, '.opencode/skills/broken')
      fs.mkdirSync(winnerDir, { recursive: true })
      fs.mkdirSync(brokenDir, { recursive: true })
      fs.writeFileSync(
        path.join(winnerDir, 'SKILL.md'),
        '---\nname: good\ndescription: winner\n---\nWinner body',
      )
      fs.writeFileSync(path.join(brokenDir, 'SKILL.md'), '---\nname: [broken')

      const result = runTestableCapabilities(roots)
      const parsed = JSON.parse(result.stdout) as {
        facts: Array<Record<string, unknown>>
      }

      expect(parsed.facts).toContainEqual({
        count: 1,
        discoveryId: 'skills',
        factId: 'discovery-summary',
        kind: 'discovery',
        sourceId: 'discovery:skills',
        status: 'available',
        winningRoots: ['project-opencode'],
      })
      expect(parsed.facts).toContainEqual({
        errorCode: 'source-malformed',
        factId: 'discovery-source-issue',
        kind: 'status',
        sourceId: 'discovery:skills',
        status: 'unavailable',
      })
      expect(
        parsed.facts.filter((fact) => fact.sourceId === 'discovery:skills'),
      ).toHaveLength(2)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('deduplicates symlink-equivalent capability roots at the CLI boundary', () => {
    const root = mkTempCwd()
    try {
      const roots = makeCapabilityRoots(root)
      const realRoot = path.join(root, 'real-root')
      const aliasRoot = path.join(root, 'alias-root')
      fs.mkdirSync(path.join(realRoot, 'agents'), { recursive: true })
      fs.writeFileSync(
        path.join(realRoot, 'package.json'),
        JSON.stringify({ name: '@fixture/systematic', version: '1.0.0' }),
      )
      fs.symlinkSync(realRoot, aliasRoot, 'dir')

      const result = runTestableCapabilities({
        ...roots,
        agentsRoot: path.join(realRoot, 'agents'),
        cwd: realRoot,
        packageRoot: aliasRoot,
      })
      const parsed = JSON.parse(result.stdout) as {
        roots: Array<{ id: string }>
      }

      expect(
        parsed.roots.filter(({ id }) => id === 'cwd' || id === 'package'),
      ).toHaveLength(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('observes isolated valid and malformed config fixtures in a real subprocess', () => {
    const cases = [
      {
        name: 'valid',
        project: JSON.stringify({
          bootstrap: { enabled: false },
          allow_project_profiles: true,
        }),
        assert: (parsed: Record<string, unknown>) => {
          const facts = parsed.facts as Array<Record<string, unknown>>
          expect(facts).toContainEqual({
            factId: 'config-field-authority',
            fieldPath: 'bootstrap.enabled',
            kind: 'authority',
            sourceId: 'config:project',
            status: 'available',
          })
          expect(facts).toContainEqual({
            factId: 'config-field-authority',
            fieldPath: 'skills_as_commands',
            kind: 'authority',
            sourceId: 'config:custom',
            status: 'available',
          })
          expect(facts).toContainEqual({
            factId: 'config-protected-field',
            fieldPath: 'allow_project_profiles',
            kind: 'protection',
            outcome: 'blocked',
            sourceId: 'config:project',
            status: 'available',
          })
        },
      },
      {
        name: 'malformed-jsonc',
        project: '{ malformed secret }',
        assert: (parsed: Record<string, unknown>) => {
          expect(parsed.sources).toContainEqual({
            errorCode: 'source-malformed',
            kind: 'source',
            presence: 'invalid',
            sourceId: 'config:project',
            sourceKind: 'project',
          })
        },
      },
      {
        name: 'schema-invalid',
        project: JSON.stringify({ unknown_key: 'schema-secret' }),
        assert: (parsed: Record<string, unknown>) => {
          expect(parsed.sources).toContainEqual({
            errorCode: 'source-malformed',
            kind: 'source',
            presence: 'invalid',
            sourceId: 'config:project',
            sourceKind: 'project',
          })
        },
      },
    ] as const

    for (const fixture of cases) {
      const root = mkTempCwd()
      const home = path.join(root, 'home')
      const xdg = path.join(root, 'xdg')
      const custom = path.join(root, 'custom')
      const project = path.join(root, 'project')
      try {
        fs.mkdirSync(path.join(project, '.opencode'), { recursive: true })
        fs.mkdirSync(path.join(home, '.config/opencode'), {
          recursive: true,
        })
        fs.mkdirSync(path.join(xdg, 'opencode'), { recursive: true })
        fs.mkdirSync(custom, { recursive: true })
        fs.mkdirSync(xdg, { recursive: true })
        const userConfig = JSON.stringify({ workflow_guard: { debug: true } })
        fs.writeFileSync(
          path.join(home, '.config/opencode/systematic.json'),
          userConfig,
        )
        fs.writeFileSync(path.join(xdg, 'opencode/systematic.json'), userConfig)
        fs.writeFileSync(
          path.join(custom, 'systematic.json'),
          JSON.stringify({
            bootstrap: { file: '/private/custom-secret-path' },
            skills_as_commands: false,
          }),
        )
        fs.writeFileSync(
          path.join(project, '.opencode/systematic.json'),
          fixture.project,
        )
        const before = snapshotTree(root)
        const result = runCli(['capabilities'], project, {
          HOME: home,
          OPENCODE_CONFIG_DIR: custom,
          XDG_CONFIG_HOME: xdg,
        })
        const parsed = JSON.parse(result.stdout) as Record<string, unknown>

        expect(result.exitCode).toBe(0)
        expect(result.stderr).toBe('')
        expect(parsed.command).toBe('systematic capabilities')
        fixture.assert(parsed)
        expect(result.stdout).not.toContain(root)
        expect(result.stdout).not.toContain('secret')
        expect(snapshotTree(root)).toBe(before)
      } finally {
        fs.rmSync(root, { recursive: true, force: true })
      }
    }
  })
})

// ---------------------------------------------------------------------------
// CLI: pi-subagents with disabled personas
// ---------------------------------------------------------------------------

describe('cli pi-subagents with disabled personas', () => {
  const DISABLED_FILE = 'systematic-repo-research-analyst.md'
  const STILL_ACTIVE_HEADING =
    'Still active in pi-subagents (edited since export, left in place)'

  interface Sandbox {
    cwd: string
    home: string
    env: Record<string, string>
    agentsDir: string
  }

  /** A project dir plus an isolated HOME and OPENCODE_CONFIG_DIR: no ambient user config reaches the CLI. */
  function mkSandbox(): Sandbox {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-cli-disable-'),
    )
    const cwd = path.join(root, 'project')
    const home = path.join(root, 'home')
    fs.mkdirSync(cwd, { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    return {
      cwd,
      home,
      env: {
        HOME: home,
        OPENCODE_CONFIG_DIR: path.join(home, '.config', 'opencode'),
      },
      agentsDir: path.join(cwd, '.pi', 'agents'),
    }
  }

  function writeUserConfig(box: Sandbox, config: Record<string, unknown>) {
    const dir = path.join(box.home, '.config', 'opencode')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'systematic.json'), JSON.stringify(config))
  }

  function cleanupSandbox(box: Sandbox): void {
    fs.rmSync(path.dirname(box.cwd), { recursive: true, force: true })
  }

  /** Exports with no disable settings, edits the persona file, then disables the persona. */
  function exportThenEditThenDisable(box: Sandbox): void {
    const first = runCli(['pi-subagents', 'export'], box.cwd, box.env)
    expect(first.exitCode).toBe(0)
    fs.writeFileSync(path.join(box.agentsDir, DISABLED_FILE), 'my edits\n')
    writeUserConfig(box, { disabled_agents: ['repo-research-analyst'] })
  }

  it('export removes the file of a disabled persona and reports a removal', () => {
    const box = mkSandbox()
    try {
      runCli(['pi-subagents', 'export'], box.cwd, box.env)
      writeUserConfig(box, { disabled_agents: ['repo-research-analyst'] })

      const result = runCli(['pi-subagents', 'export'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(`- ${DISABLED_FILE}  (remove stale)`)
      expect(result.stdout).not.toContain(STILL_ACTIVE_HEADING)
      expect(fs.existsSync(path.join(box.agentsDir, DISABLED_FILE))).toBe(false)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('export prints a hand-edited file of a disabled persona under its own heading, leaves it, and exits 0', () => {
    const box = mkSandbox()
    try {
      exportThenEditThenDisable(box)

      const result = runCli(['pi-subagents', 'export'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(STILL_ACTIVE_HEADING)
      expect(result.stdout).toContain(DISABLED_FILE)
      expect(result.stdout).toMatch(/revert|delete/i)
      expect(result.stdout).not.toContain('Refused (pre-existing')
      expect(
        fs.readFileSync(path.join(box.agentsDir, DISABLED_FILE), 'utf-8'),
      ).toBe('my edits\n')
    } finally {
      cleanupSandbox(box)
    }
  })

  it('a repeat export keeps printing the still-active section and keeps the file', () => {
    const box = mkSandbox()
    try {
      exportThenEditThenDisable(box)
      runCli(['pi-subagents', 'export'], box.cwd, box.env)

      const again = runCli(['pi-subagents', 'export'], box.cwd, box.env)

      expect(again.exitCode).toBe(0)
      expect(again.stdout).toContain(STILL_ACTIVE_HEADING)
      expect(again.stdout).toContain(DISABLED_FILE)
      expect(fs.existsSync(path.join(box.agentsDir, DISABLED_FILE))).toBe(true)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('preview shows the same still-active section and writes nothing', () => {
    const box = mkSandbox()
    try {
      exportThenEditThenDisable(box)
      const before = snapshotTree(box.agentsDir)

      const result = runCli(['pi-subagents', 'preview'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(STILL_ACTIVE_HEADING)
      expect(result.stdout).toContain(DISABLED_FILE)
      expect(result.stdout).not.toContain(`${DISABLED_FILE}  (remove stale)`)
      expect(snapshotTree(box.agentsDir)).toBe(before)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('refresh removes the file of a disabled persona and does not report "No changes"', () => {
    const box = mkSandbox()
    try {
      runCli(['pi-subagents', 'export'], box.cwd, box.env)
      writeUserConfig(box, { disabled_agents: ['repo-research-analyst'] })

      const result = runCli(['pi-subagents', 'refresh'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(DISABLED_FILE)
      expect(result.stdout).toMatch(/Removed 1 /)
      expect(result.stdout).not.toMatch(/No changes/)
      expect(result.stdout).not.toContain(STILL_ACTIVE_HEADING)
      expect(fs.existsSync(path.join(box.agentsDir, DISABLED_FILE))).toBe(false)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('refresh prints a hand-edited file of a disabled persona under its own heading, leaves it, and exits 0', () => {
    const box = mkSandbox()
    try {
      exportThenEditThenDisable(box)

      const result = runCli(['pi-subagents', 'refresh'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain(STILL_ACTIVE_HEADING)
      expect(result.stdout).toContain(DISABLED_FILE)
      expect(result.stdout).not.toMatch(/No changes/)
      expect(
        fs.readFileSync(path.join(box.agentsDir, DISABLED_FILE), 'utf-8'),
      ).toBe('my edits\n')
    } finally {
      cleanupSandbox(box)
    }
  })

  it('refresh with nothing to update, remove or retain still says no changes', () => {
    const box = mkSandbox()
    try {
      runCli(['pi-subagents', 'export'], box.cwd, box.env)

      const result = runCli(['pi-subagents', 'refresh'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toMatch(/No changes/)
      expect(result.stdout).not.toContain(STILL_ACTIVE_HEADING)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('export whose only remaining entry is an edited file does not say "No changes" and counts it in the Summary', () => {
    const box = mkSandbox()
    try {
      exportThenEditThenDisable(box)

      const result = runCli(['pi-subagents', 'export'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).not.toMatch(/No changes/)
      expect(result.stdout).toMatch(/Summary: .*, 1 still active/)
      expect(result.stdout).toContain(STILL_ACTIVE_HEADING)
      expect(result.stdout).toContain(DISABLED_FILE)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('export with nothing to write or report still says no changes, with a zero still-active count', () => {
    const box = mkSandbox()
    try {
      runCli(['pi-subagents', 'export'], box.cwd, box.env)

      const result = runCli(['pi-subagents', 'export'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toMatch(/No changes/)
      expect(result.stdout).toMatch(/Summary: .*, 0 still active/)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('preview counts edited files in the same Summary line as export', () => {
    const box = mkSandbox()
    try {
      exportThenEditThenDisable(box)

      const result = runCli(['pi-subagents', 'preview'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toMatch(/Summary: .*, 1 still active/)
    } finally {
      cleanupSandbox(box)
    }
  })

  it('usage says refresh also removes unchanged owned files for personas that are no longer exported', () => {
    const cwd = mkTempCwd()
    try {
      const result = runCli(['pi-subagents'], cwd)

      expect(result.stderr).toMatch(/no longer exported/i)
      expect(result.stderr).toMatch(/edited .*still active/is)
    } finally {
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })

  it('a refused unowned file is still listed under the refused heading, not under still active', () => {
    const box = mkSandbox()
    try {
      fs.mkdirSync(box.agentsDir, { recursive: true })
      fs.writeFileSync(
        path.join(box.agentsDir, 'systematic-adversarial-reviewer.md'),
        'user content',
      )

      const result = runCli(['pi-subagents', 'export'], box.cwd, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Refused (pre-existing')
      expect(result.stdout).not.toContain(STILL_ACTIVE_HEADING)
    } finally {
      cleanupSandbox(box)
    }
  })
})

describe('cli search', () => {
  interface SearchBox {
    readonly root: string
    readonly project: string
    readonly home: string
    readonly env: Record<string, string>
  }

  function mkSearchBox(): SearchBox {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-cli-search-')),
    )
    const project = path.join(root, 'project')
    const home = path.join(root, 'home')
    fs.mkdirSync(path.join(project, '.git'), { recursive: true })
    fs.mkdirSync(path.join(project, 'docs/solutions'), { recursive: true })
    fs.mkdirSync(path.join(project, 'packages/inner'), { recursive: true })
    fs.mkdirSync(home, { recursive: true })
    fs.writeFileSync(
      path.join(project, 'docs/solutions/zebra-flake.md'),
      '---\ntitle: Zebra crossing flake\nsymptoms:\n  - zebra flake on retry\n---\n\nThe zebra flake appears when retries overlap.\n',
    )
    return {
      root,
      project,
      home,
      // An empty OPENCODE_CONFIG_DIR counts as unset, so a developer's own
      // value cannot reach the spawned CLI.
      env: { HOME: home, OPENCODE_CONFIG_DIR: '' },
    }
  }

  function writeUserFile(box: SearchBox, name: string, content: string): void {
    const dir = path.join(box.home, '.config/opencode')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), content)
  }

  it('prints ranked hits for a query and exits 0', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(['search', 'zebra', 'flake'], box.project, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toBe('')
      expect(result.stdout).toContain('docs/solutions/zebra-flake.md')
      expect(result.stdout).toContain('Zebra crossing flake')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('--dir at a subdirectory resolves up to the project root, from a foreign cwd', () => {
    const box = mkSearchBox()
    const elsewhere = path.join(box.root, 'elsewhere')
    fs.mkdirSync(elsewhere)
    try {
      const result = runCli(
        [
          'search',
          'zebra',
          '--dir',
          path.join(box.project, 'packages/inner'),
          '--limit',
          '3',
          '--kind',
          'solution',
        ],
        elsewhere,
        box.env,
      )

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('docs/solutions/zebra-flake.md')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('exits 2 with stderr only for usage errors', () => {
    const box = mkSearchBox()
    try {
      for (const args of [
        ['search'],
        ['search', 'zebra', '--limit', '0'],
        ['search', 'zebra', '--limit', '21'],
        ['search', 'zebra', '--limit', 'abc'],
        ['search', 'zebra', '--kind', 'bogus'],
        ['search', 'zebra', '--json'],
      ]) {
        const result = runCli(args, box.project, box.env)
        expect(result.exitCode).toBe(2)
        expect(result.stdout).toBe('')
        expect(result.stderr).not.toBe('')
      }
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('names systematic search in the usage of a parse error', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(
        ['search', 'zebra', '--bogus'],
        box.project,
        box.env,
      )
      expect(result.exitCode).toBe(2)
      expect(result.stdout).toBe('')
      expect(result.stderr).toContain('Usage: systematic search <query...>')
      expect(result.stderr).not.toContain('systematic-search')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('prints disabled and exits 0 when the user config switches search off', () => {
    const box = mkSearchBox()
    try {
      writeUserFile(
        box,
        'systematic.json',
        JSON.stringify({ search: { enabled: false } }),
      )
      const result = runCli(['search', 'zebra'], box.project, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toMatch(/disabled/i)
      expect(result.stdout).not.toContain('zebra-flake')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('AE2: prints the project-config strip warning on stderr, ignores the field, and still searches', () => {
    const box = mkSearchBox()
    try {
      fs.mkdirSync(path.join(box.project, '.opencode'))
      fs.writeFileSync(
        path.join(box.project, '.opencode/systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const result = runCli(['search', 'zebra'], box.project, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stderr).toContain('`search.enabled` in project config')
      expect(result.stderr).toContain('has been ignored')
      expect(result.stdout).toContain('docs/solutions/zebra-flake.md')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('an invalid user search block warns, still searches with a config unreadable note, and exits 0', () => {
    const box = mkSearchBox()
    try {
      writeUserFile(
        box,
        'systematic.json',
        JSON.stringify({ search: { enabled: 'SECRET-VALUE-no' } }),
      )
      const result = runCli(['search', 'zebra'], box.project, box.env)

      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Notes: config unreadable')
      expect(result.stdout).toContain('docs/solutions/zebra-flake.md')
      expect(result.stderr).toContain('search.enabled')
      expect(result.stderr).not.toContain('SECRET-VALUE')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('stays disabled when the same user file has an invalid sibling key', () => {
    const box = mkSearchBox()
    try {
      writeUserFile(
        box,
        'systematic.json',
        JSON.stringify({
          search: { enabled: false },
          disabled_skills: 'not-an-array',
        }),
      )
      const result = runCli(['search', 'zebra'], box.project, box.env)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Search is disabled')
      expect(result.stdout).not.toContain('zebra-flake.md')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('help lists the search command and its flags', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(['--help'], box.project, box.env)
      expect(result.stdout).toContain('search <query...>')
      expect(result.stdout).toContain('--dir')
      expect(result.stdout).toContain('--limit')
      expect(result.stdout).toContain('--kind')
      expect(result.stdout).toContain('systematic search ')
      expect(result.stdout).toContain(
        '[--kind solution|plan|brainstorm|ideation|all|external]',
      )
      expect(result.stdout).toContain('docs/plans')
      expect(result.stdout).toContain('docs/brainstorms')
      expect(result.stdout).toContain('docs/ideation')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('help says --limit applies to each source for --kind external, at most 5 per source', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(['--help'], box.project, box.env)
      const flat = result.stdout.replace(/\s+/g, ' ')
      expect(flat).toContain(
        '--kind external searches the external sources you allowed, ranked per source; --limit then applies to each source, at most 5 per source.',
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('help says how to resolve an external hit path', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(['--help'], box.project, box.env)
      const flat = result.stdout.replace(/\s+/g, ' ')
      expect(flat).toContain(
        "An external hit prints as <source>/<path>; strip the source name for a path inside one of the source's roots (with several roots, the first that has the file).",
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('search --help prints the search usage', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(['search', '--help'], box.project, box.env)
      expect(result.exitCode).toBe(0)
      expect(result.stdout).toContain('Usage: systematic search <query...>')
      expect(result.stdout).not.toContain('systematic-search')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('searches plans with --kind plan and every kind with --kind all', () => {
    const box = mkSearchBox()
    try {
      fs.mkdirSync(path.join(box.project, 'docs/plans'), { recursive: true })
      fs.writeFileSync(
        path.join(box.project, 'docs/plans/zebra-rollout.md'),
        '---\ntitle: Zebra rollout\nstatus: completed\n---\n\nRolling out the zebra change.\n',
      )
      const plan = runCli(
        ['search', 'zebra', '--kind', 'plan'],
        box.project,
        box.env,
      )
      expect(plan.exitCode).toBe(0)
      expect(plan.stdout).toContain('docs/plans/zebra-rollout.md')
      expect(plan.stdout).not.toContain('docs/solutions/zebra-flake.md')

      const all = runCli(
        ['search', 'zebra', '--kind', 'all'],
        box.project,
        box.env,
      )
      expect(all.exitCode).toBe(0)
      expect(all.stdout).toContain('docs/plans/zebra-rollout.md')
      expect(all.stdout).toContain('docs/solutions/zebra-flake.md')
      expect(all.stdout).toContain(
        'Corpus: solution 1, plan 1, brainstorm none, ideation none.',
      )

      const bogus = runCli(
        ['search', 'zebra', '--kind', 'bogus'],
        box.project,
        box.env,
      )
      expect(bogus.exitCode).toBe(2)
      expect(bogus.stderr).toContain(
        'kind must be one of: solution, plan, brainstorm, ideation, all, external.',
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  function proposeDecisions(box: SearchBox): void {
    fs.mkdirSync(path.join(box.project, 'docs/decisions'), { recursive: true })
    fs.writeFileSync(
      path.join(box.project, 'docs/decisions/zebra-rollback.md'),
      '---\ntitle: Zebra rollback decision\nstatus: accepted\n---\n\nRoll the zebra flake fix back.\n',
    )
    fs.mkdirSync(path.join(box.project, '.opencode'), { recursive: true })
    fs.writeFileSync(
      path.join(box.project, '.opencode/systematic.json'),
      JSON.stringify({
        search: {
          sources: [
            {
              name: 'decisions',
              format: 'markdown',
              roots: ['docs/decisions'],
            },
          ],
        },
      }),
    )
  }

  it('help no longer says a project config cannot change search settings', () => {
    const box = mkSearchBox()
    try {
      const result = runCli(['--help'], box.project, box.env)
      expect(result.stdout).not.toContain('a project config cannot change them')
      expect(result.stdout).toContain(
        'propose external sources but cannot allow them or switch search off.',
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('searches the sources a project proposes and the user allowed, from the real command', () => {
    const box = mkSearchBox()
    try {
      proposeDecisions(box)
      const denied = runCli(
        ['search', 'zebra', '--kind', 'external'],
        box.project,
        box.env,
      )
      expect(denied.exitCode).toBe(0)
      expect(denied.stdout).toContain('not in search.allow_project_sources')
      expect(denied.stdout).toContain(box.project)
      expect(denied.stdout).not.toContain('decisions (project)')

      writeUserFile(
        box,
        'systematic.json',
        JSON.stringify({ search: { allow_project_sources: [box.project] } }),
      )
      const allowed = runCli(
        ['search', 'zebra', '--kind', 'external'],
        box.project,
        box.env,
      )
      expect(allowed.exitCode).toBe(0)
      expect(allowed.stderr).toBe('')
      expect(allowed.stdout).toContain('decisions (project)')
      expect(allowed.stdout).toContain('decisions/zebra-rollback.md')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('--kind external also honours search.enabled false from the user config', () => {
    const box = mkSearchBox()
    try {
      proposeDecisions(box)
      writeUserFile(
        box,
        'systematic.json',
        JSON.stringify({
          search: { enabled: false, allow_project_sources: [box.project] },
        }),
      )
      const result = runCli(
        ['search', 'zebra', '--kind', 'external'],
        box.project,
        box.env,
      )
      expect(result.stdout).toContain('Search is disabled')
      expect(result.stdout).not.toContain('decisions (project)')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })
})

describe('searchCliInputs', () => {
  function mkBox() {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-cli-inputs-')),
    )
    const project = path.join(root, 'project')
    const home = path.join(root, 'home')
    fs.mkdirSync(path.join(project, '.git'), { recursive: true })
    fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
    fs.mkdirSync(path.join(project, 'docs/decisions'), { recursive: true })
    fs.writeFileSync(
      path.join(project, 'docs/decisions/zebra.md'),
      '---\ntitle: Zebra decision\n---\n\nzebra\n',
    )
    fs.mkdirSync(path.join(project, '.opencode'))
    fs.writeFileSync(
      path.join(project, '.opencode/systematic.json'),
      JSON.stringify({
        search: {
          sources: [
            {
              name: 'decisions',
              format: 'markdown',
              roots: ['docs/decisions'],
            },
          ],
        },
      }),
    )
    fs.writeFileSync(
      path.join(home, '.config/opencode/systematic.json'),
      JSON.stringify({ search: { allow_project_sources: [project] } }),
    )
    return { root, project, home }
  }

  async function run(
    options: Parameters<typeof searchCliInputs>[0],
    cwd: string,
  ) {
    const stdout: string[] = []
    const stderr: string[] = []
    const status = await runSearchCli({
      argv: ['zebra', '--kind', 'external'],
      cwd,
      usageName: 'systematic search',
      ...searchCliInputs(options),
      outputSink: (message) => stdout.push(message),
      errorSink: (message) => stderr.push(message),
    })
    return { status, stdout, stderr }
  }

  it('hands one config-dir override to the settings loader and to the external reader', async () => {
    const box = mkBox()
    try {
      const inputs = searchCliInputs({
        homeDir: box.home,
        userConfigDir: path.join(box.home, '.config/opencode'),
        customConfigDir: null,
      })
      expect(inputs.configOptions).toEqual({
        homeDir: box.home,
        userConfigDir: path.join(box.home, '.config/opencode'),
        customConfigDir: null,
      })

      // The process home is not `box.home`, so only the override can find the allow list.
      const withOverride = await run(
        {
          homeDir: box.home,
          userConfigDir: path.join(box.home, '.config/opencode'),
          customConfigDir: null,
        },
        box.project,
      )
      expect(withOverride.status).toBe(0)
      expect(withOverride.stdout[0]).toContain('decisions (project)')

      const other = fs.mkdtempSync(
        path.join(os.tmpdir(), 'systematic-cli-other-'),
      )
      try {
        const withOther = await run(
          { homeDir: other, customConfigDir: null },
          box.project,
        )
        expect(withOther.stdout[0]).toContain(
          'not in search.allow_project_sources',
        )
      } finally {
        fs.rmSync(other, { recursive: true, force: true })
      }
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('with no override it leaves the reader on the environment default', () => {
    expect(searchCliInputs().configOptions).toEqual({})
  })
})

describe('loadSearchSettingsForCli', () => {
  function mkBox() {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-cli-search-load-')),
    )
    const project = path.join(root, 'project')
    const home = path.join(root, 'home')
    fs.mkdirSync(path.join(project, '.git'), { recursive: true })
    fs.mkdirSync(path.join(project, 'sub'), { recursive: true })
    fs.mkdirSync(path.join(home, '.config/opencode'), { recursive: true })
    return {
      root,
      project,
      home,
      load: (startDir: string) =>
        loadSearchSettingsForCli(startDir, {
          homeDir: home,
          userConfigDir: path.join(home, '.config/opencode'),
          customConfigDir: null,
        }),
    }
  }

  it('returns clean, empty settings when no config exists', () => {
    const box = mkBox()
    try {
      expect(box.load(box.project)).toEqual({
        settings: undefined,
        warnings: [],
        unreadable: false,
      })
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('returns the merged user settings', () => {
    const box = mkBox()
    try {
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      expect(box.load(box.project)).toEqual({
        settings: { enabled: false },
        warnings: [],
        unreadable: false,
      })
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('reads project config at the project root when started from a subdirectory', () => {
    const box = mkBox()
    try {
      fs.mkdirSync(path.join(box.project, '.opencode'))
      fs.writeFileSync(
        path.join(box.project, '.opencode/systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const loaded = box.load(path.join(box.project, 'sub'))
      expect(loaded.settings).toBeUndefined()
      expect(loaded.warnings).toHaveLength(1)
      expect(loaded.warnings[0]).toContain('`search.enabled` in project config')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('maps a source the loader reports as invalid to unreadable, with a fixed warning', () => {
    const box = mkBox()
    try {
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        '{ "search": { "enabled": false ',
      )
      const loaded = box.load(box.project)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.warnings.length).toBeGreaterThan(0)
      expect(loaded.warnings.join('\n')).not.toContain('enabled')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('names an invalid project config, marks search unreadable, and keeps the user settings', () => {
    const box = mkBox()
    try {
      const projectFile = path.join(box.project, '.opencode/systematic.json')
      fs.mkdirSync(path.dirname(projectFile), { recursive: true })
      fs.writeFileSync(projectFile, '{ "search": { "enabled": false ')
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const loaded = box.load(box.project)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.settings).toEqual({ enabled: false })
      expect(
        loaded.warnings.filter((w) => w.includes(projectFile)),
      ).toHaveLength(1)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('names a root project file with an invalid non-search field, marks search unreadable, and still lets the per-call reader see its sources', async () => {
    const box = mkBox()
    try {
      const rootFile = path.join(box.project, '.systematic.jsonc')
      fs.writeFileSync(
        rootFile,
        `// the search block is valid, the rest is not\n${JSON.stringify({
          disabled_skills: 'not-an-array',
          search: {
            sources: [
              {
                name: 'decisions',
                format: 'markdown',
                roots: ['docs/decisions'],
              },
            ],
          },
        })}`,
      )
      fs.mkdirSync(path.join(box.project, 'docs/decisions'), {
        recursive: true,
      })
      fs.writeFileSync(
        path.join(box.project, 'docs/decisions/zebra.md'),
        '---\ntitle: Zebra decision\n---\n\nzebra\n',
      )
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({ search: { allow_project_sources: [box.project] } }),
      )

      const stdout: string[] = []
      const stderr: string[] = []
      const status = await runSearchCli({
        argv: ['zebra', '--kind', 'external'],
        cwd: path.join(box.project, 'sub'),
        usageName: 'systematic search',
        ...searchCliInputs({
          homeDir: box.home,
          userConfigDir: path.join(box.home, '.config/opencode'),
          customConfigDir: null,
        }),
        outputSink: (message) => stdout.push(message),
        errorSink: (message) => stderr.push(message),
      })
      expect(status).toBe(0)
      expect(stderr.filter((line) => line.includes(rootFile))).toHaveLength(1)
      expect(stdout[0]).toContain('Notes: config unreadable')
      expect(stdout[0]).toContain('decisions (project)')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('names a syntax error in user.local once, marks search unreadable, and honors the valid files', () => {
    const box = mkBox()
    try {
      const userDir = path.join(box.home, '.config/opencode')
      fs.writeFileSync(
        path.join(userDir, 'systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const brokenLocal = path.join(userDir, 'systematic.local.json')
      fs.writeFileSync(brokenLocal, '{ "search": { "enabled": ')

      const loaded = box.load(box.project)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.settings).toEqual({ enabled: false })
      expect(
        loaded.warnings.filter((w) => w.includes(brokenLocal)),
      ).toHaveLength(1)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('honors a valid search.enabled:false in a local file beside an invalid sibling', () => {
    const box = mkBox()
    try {
      const userDir = path.join(box.home, '.config/opencode')
      fs.writeFileSync(path.join(userDir, 'systematic.json'), '{ nope')
      fs.writeFileSync(
        path.join(userDir, 'systematic.local.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const loaded = box.load(box.project)
      expect(loaded.settings).toEqual({ enabled: false })
      expect(loaded.unreadable).toBe(true)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it("names an invalid non-search field in custom.local and reads that file's valid search block", () => {
    const box = mkBox()
    try {
      const customDir = path.join(box.root, 'custom')
      fs.mkdirSync(customDir)
      const customLocal = path.join(customDir, 'systematic.local.json')
      fs.writeFileSync(
        customLocal,
        JSON.stringify({
          search: { enabled: false },
          disabled_skills: 'not-an-array',
        }),
      )
      const loaded = loadSearchSettingsForCli(box.project, {
        homeDir: box.home,
        userConfigDir: path.join(box.home, '.config/opencode'),
        customConfigDir: customDir,
      })
      expect(loaded.settings).toEqual({ enabled: false })
      expect(loaded.unreadable).toBe(true)
      expect(
        loaded.warnings.filter((w) => w.includes(customLocal)),
      ).toHaveLength(1)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('prints the caught message when the loader throws, and keeps the user-level settings', () => {
    const box = mkBox()
    try {
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({
          search: { enabled: false },
          profiles: {
            broken: { categories: { 'zz-not-a-category': { model: 'a/b' } } },
          },
        }),
      )
      const loaded = box.load(box.project)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.settings).toEqual({ enabled: false })
      expect(loaded.warnings.join('\n')).toContain('zz-not-a-category')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it("keeps the fallback's warnings, once each, when a sibling key in the same file is invalid", () => {
    const box = mkBox()
    try {
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({
          search: { enabled: 'x', sources: 'nope' },
          disabled_skills: 'not-an-array',
        }),
      )
      const loaded = box.load(box.project)
      expect(loaded.warnings.length).toBeGreaterThan(0)
      expect(new Set(loaded.warnings).size).toBe(loaded.warnings.length)
      expect(
        loaded.warnings.filter((w) => w.includes('search.enabled')),
      ).toHaveLength(1)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('reports an unparseable file once, not once by the loader and again by the fallback', () => {
    const box = mkBox()
    try {
      const userFile = path.join(box.home, '.config/opencode/systematic.json')
      fs.writeFileSync(userFile, '{ "search": { "enabled": ')
      const loaded = box.load(box.project)
      expect(loaded.warnings.filter((w) => w.includes(userFile))).toHaveLength(
        1,
      )
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('two calls in one process each report their own failures', () => {
    const box = mkBox()
    try {
      const userFile = path.join(box.home, '.config/opencode/systematic.json')
      fs.writeFileSync(userFile, '{ nope')
      for (const _call of [1, 2]) {
        expect(
          box.load(box.project).warnings.filter((w) => w.includes(userFile)),
        ).toHaveLength(1)
      }
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('with no .git anywhere reads <start>/.opencode/systematic.json under the unresolved start path', () => {
    const root = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-cli-nogit-')),
    )
    try {
      const real = path.join(root, 'real')
      const link = path.join(root, 'link')
      fs.mkdirSync(path.join(real, 'proj/.opencode'), { recursive: true })
      fs.mkdirSync(path.join(root, 'home/.config/opencode'), {
        recursive: true,
      })
      fs.symlinkSync(real, link)
      fs.writeFileSync(
        path.join(real, 'proj/.opencode/systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const start = path.join(link, 'proj')
      const loaded = loadSearchSettingsForCli(start, {
        homeDir: path.join(root, 'home'),
        userConfigDir: path.join(root, 'home/.config/opencode'),
        customConfigDir: null,
      })
      expect(loaded.warnings).toHaveLength(1)
      expect(loaded.warnings[0]).toContain(
        path.join(start, '.opencode/systematic.json'),
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps a valid search.enabled:false when a sibling key in the same user file is invalid', () => {
    const box = mkBox()
    try {
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({
          search: { enabled: false },
          disabled_skills: 'not-an-array',
        }),
      )
      const loaded = box.load(box.project)
      expect(loaded.settings).toEqual({ enabled: false })
      expect(loaded.unreadable).toBe(true)
      expect(loaded.warnings.length).toBeGreaterThan(0)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  it('takes the search block from the custom file when the user file is invalid', () => {
    const box = mkBox()
    try {
      const customDir = path.join(box.root, 'custom')
      fs.mkdirSync(customDir)
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        '{ "search": { "enabled": true ',
      )
      fs.writeFileSync(
        path.join(customDir, 'systematic.json'),
        JSON.stringify({ search: { enabled: false } }),
      )
      const loaded = loadSearchSettingsForCli(box.project, {
        homeDir: box.home,
        userConfigDir: path.join(box.home, '.config/opencode'),
        customConfigDir: customDir,
      })
      expect(loaded.settings).toEqual({ enabled: false })
      expect(loaded.unreadable).toBe(true)
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })

  describe('a file two layers share does not hide the failure of another file', () => {
    /** An invalid non-search field beside a valid opt-out. */
    const OPT_OUT_WITH_BAD_FIELD = {
      search: { enabled: false },
      agents: { 'correctness-reviewer': { model: 42 } },
    }

    function loadWithCustom(box: ReturnType<typeof mkBox>, customDir: string) {
      return loadSearchSettingsForCli(box.project, {
        homeDir: box.home,
        userConfigDir: path.join(box.home, '.config/opencode'),
        customConfigDir: customDir,
      })
    }

    it('an invalid user base keeps its opt-out when custom.local is user.local reached through a link', () => {
      const box = mkBox()
      try {
        const userDir = path.join(box.home, '.config/opencode')
        const customDir = path.join(box.root, 'custom')
        fs.mkdirSync(customDir)
        fs.writeFileSync(
          path.join(userDir, 'systematic.json'),
          JSON.stringify(OPT_OUT_WITH_BAD_FIELD),
        )
        fs.writeFileSync(path.join(userDir, 'systematic.local.json'), '{}')
        fs.writeFileSync(path.join(customDir, 'systematic.json'), '{}')
        fs.symlinkSync(
          path.join(userDir, 'systematic.local.json'),
          path.join(customDir, 'systematic.local.json'),
        )

        const loaded = loadWithCustom(box, customDir)
        expect(loaded.settings).toEqual({ enabled: false })
        expect(loaded.unreadable).toBe(true)
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('an invalid user.local keeps its opt-out when the custom base is the user base reached through a link', () => {
      const box = mkBox()
      try {
        const userDir = path.join(box.home, '.config/opencode')
        const customDir = path.join(box.root, 'custom')
        fs.mkdirSync(customDir)
        fs.writeFileSync(path.join(userDir, 'systematic.json'), '{}')
        fs.writeFileSync(
          path.join(userDir, 'systematic.local.json'),
          JSON.stringify(OPT_OUT_WITH_BAD_FIELD),
        )
        fs.symlinkSync(
          path.join(userDir, 'systematic.json'),
          path.join(customDir, 'systematic.json'),
        )
        fs.writeFileSync(path.join(customDir, 'systematic.local.json'), '{}')

        const loaded = loadWithCustom(box, customDir)
        expect(loaded.settings).toEqual({ enabled: false })
        expect(loaded.unreadable).toBe(true)
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })

    it('gives the same settings as the arrangement with no link', () => {
      const box = mkBox()
      try {
        const userDir = path.join(box.home, '.config/opencode')
        const customDir = path.join(box.root, 'custom')
        fs.mkdirSync(customDir)
        fs.writeFileSync(
          path.join(userDir, 'systematic.json'),
          JSON.stringify(OPT_OUT_WITH_BAD_FIELD),
        )
        fs.writeFileSync(path.join(userDir, 'systematic.local.json'), '{}')
        fs.writeFileSync(path.join(customDir, 'systematic.json'), '{}')
        fs.writeFileSync(path.join(customDir, 'systematic.local.json'), '{}')

        const loaded = loadWithCustom(box, customDir)
        expect(loaded.settings).toEqual({ enabled: false })
        expect(loaded.unreadable).toBe(true)
      } finally {
        fs.rmSync(box.root, { recursive: true, force: true })
      }
    })
  })

  it('maps a bad search block to unreadable and keeps the rest of the file', () => {
    const box = mkBox()
    try {
      fs.writeFileSync(
        path.join(box.home, '.config/opencode/systematic.json'),
        JSON.stringify({ search: { enabled: 'x' }, disabled_skills: [] }),
      )
      const loaded = box.load(box.project)
      expect(loaded.unreadable).toBe(true)
      expect(loaded.settings).toBeUndefined()
      expect(loaded.warnings.join('\n')).toContain('search.enabled')
    } finally {
      fs.rmSync(box.root, { recursive: true, force: true })
    }
  })
})

describe('cli validate-review', () => {
  const SHIM = path.join(
    ROOT_DIR,
    'skills/ce-review/scripts/validate-review.mjs',
  )

  // The bin is a fallback for a skill directory that does not resolve, so it
  // must behave exactly like the shim it stands in for.
  function runBoth(args: string[], input: string) {
    const options = { encoding: 'utf8', input, timeout: 30_000 } as const
    const bin = spawnSync(
      'bun',
      [CLI_PATH, 'validate-review', ...args],
      options,
    )
    const shim = spawnSync('node', [SHIM, ...args], options)
    return {
      bin: { status: bin.status, stdout: bin.stdout, stderr: bin.stderr },
      shim: { status: shim.status, stdout: shim.stdout, stderr: shim.stderr },
    }
  }

  it('help documents the subcommand', () => {
    const { stdout, exitCode } = runCli(['--help'], mkTempCwd())
    expect(exitCode).toBe(0)
    expect(stdout).toContain('validate-review <phase>')
  })

  it('screen admits a valid return with the shim output and exit status', () => {
    const input = JSON.stringify(
      buildScreenReturn({
        reviewer: 'correctness',
        findings: [{ file: 'src/a.ts' }],
      }),
    )
    const { bin, shim } = runBoth(
      ['screen', '--reviewer', 'correctness', '--harness', 'opencode'],
      input,
    )
    expect(shim.status).toBe(0)
    expect(bin).toEqual(shim)
  })

  it('screen rejects a malformed return with the shim output and exit 1', () => {
    const { bin, shim } = runBoth(
      ['screen', '--reviewer', 'correctness', '--harness', 'opencode'],
      '{not json',
    )
    expect(shim.status).toBe(1)
    expect(bin).toEqual(shim)
  })

  it.each(['prepare', 'merge', 'finalize'])(
    '%s rejects an empty envelope with the shim stderr and exit 1',
    (phase) => {
      const { bin, shim } = runBoth([phase], '{}')
      expect(shim.status).toBe(1)
      expect(bin).toEqual(shim)
    },
  )

  it('exits 2 with the usage line for a missing or unknown phase', () => {
    for (const args of [[], ['bogus']]) {
      const { bin, shim } = runBoth(args, '')
      expect(shim.status).toBe(2)
      expect(bin).toEqual(shim)
    }
  })
})
