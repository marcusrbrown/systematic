import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ROOT_DIR, SRC_DIR } from '../helpers/plugin-shared.js'

describe('plugin loading', () => {
  test('cli runs under Bun', async () => {
    const cliPath = path.join(SRC_DIR, 'cli.ts')
    const result = Bun.spawnSync(['bun', cliPath, '--help'])
    expect(result.exitCode).toBe(0)
  })
})

describe('CLI functionality', () => {
  const CLI_PATH = path.join(SRC_DIR, 'cli.ts')

  test('cli --help returns usage info', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, '--help'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('systematic')
    expect(output).toContain('list')
    expect(output).toContain('config')
  })

  test('cli convert falls through to unknown-command handling', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'convert', 'agent', 'x'])
    const stderr = result.stderr.toString()
    expect(result.exitCode).toBe(1)
    expect(stderr).toContain('Unknown command: convert')
  })

  test('cli --version returns version', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, '--version'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toMatch(/systematic v\d+\.\d+\.\d+/)
  })

  test('cli list skills shows bundled skills', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'list', 'skills'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('ce:brainstorm')
  })

  test('cli list agents shows bundled agents', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'list', 'agents'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('architecture-strategist')
  })

  test('cli list commands exits successfully with empty result', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'list', 'commands'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('No commands found')
  })

  test('cli config path shows paths', () => {
    const result = Bun.spawnSync(['bun', CLI_PATH, 'config', 'path'])
    const output = result.stdout.toString()
    expect(result.exitCode).toBe(0)
    expect(output).toContain('User:')
    expect(output).toContain('Project:')
  })
})

// Fixture git commands run with no inherited `GIT_*` variables, so a hook or
// runner that sets GIT_DIR or GIT_WORK_TREE cannot point them at another
// repository, and with no global or system config. The identity comes from
// `-c`, so nothing is written to any config file.
describe('fixture git isolation', () => {
  const FIXTURE_SETUP_DIR_ENV = 'SYSTEMATIC_TEST_FIXTURE_SETUP_DIR'
  const FIXTURE_SETUP_TEST = 'fixture git setup in a subprocess'

  /** The environment a git command sees with every `GIT_*` variable removed. */
  function withoutGitEnv(): Record<string, string> {
    return Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] =>
          !entry[0].startsWith('GIT_') && entry[1] !== undefined,
      ),
    )
  }

  function run(cwd: string, args: readonly string[]): void {
    const result = Bun.spawnSync(
      [
        'git',
        '-c',
        'user.name=Guard Off',
        '-c',
        'user.email=guard-off@example.invalid',
        ...args,
      ],
      {
        cwd,
        env: {
          ...withoutGitEnv(),
          GIT_CONFIG_GLOBAL: '/dev/null',
          GIT_CONFIG_NOSYSTEM: '1',
        },
      },
    )
    if (result.exitCode !== 0) throw new Error(`git ${args[0]} failed`)
  }

  /** Initializes a repository with one commit. */
  function initFixtureRepo(project: string): void {
    run(project, ['init', '--quiet'])
    run(project, ['commit', '--quiet', '--allow-empty', '-m', 'initial'])
  }

  // Runs only in the subprocess the test below starts, with GIT_DIR and
  // GIT_WORK_TREE in its starting environment. Skipped in a normal run.
  test.skipIf(process.env[FIXTURE_SETUP_DIR_ENV] === undefined)(
    FIXTURE_SETUP_TEST,
    () => {
      const project = process.env[FIXTURE_SETUP_DIR_ENV]
      if (!project) throw new Error(`${FIXTURE_SETUP_DIR_ENV} is not set`)
      initFixtureRepo(project)
    },
  )

  test('fixture git setup leaves a repository named by GIT_DIR and GIT_WORK_TREE untouched', () => {
    const tempDir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-git-isolation-'),
    )
    try {
      const sentinel = path.join(tempDir, 'sentinel')
      const project = path.join(tempDir, 'project-under-test')
      fs.mkdirSync(sentinel)
      fs.mkdirSync(project)
      const sentinelGit = (...args: string[]): string => {
        const result = Bun.spawnSync(
          [
            'git',
            '-c',
            'user.name=Sentinel',
            '-c',
            'user.email=sentinel@example.invalid',
            ...args,
          ],
          {
            cwd: sentinel,
            env: {
              ...withoutGitEnv(),
              GIT_CONFIG_GLOBAL: '/dev/null',
              GIT_CONFIG_NOSYSTEM: '1',
            },
          },
        )
        if (result.exitCode !== 0) throw new Error(`sentinel ${args[0]} failed`)
        return result.stdout.toString().trim()
      }
      sentinelGit('init', '--quiet')
      sentinelGit('commit', '--quiet', '--allow-empty', '-m', 'sentinel')
      const gitDir = path.join(sentinel, '.git')
      const snapshot = () => ({
        head: fs.readFileSync(path.join(gitDir, 'HEAD')),
        config: fs.readFileSync(path.join(gitDir, 'config')),
        commit: sentinelGit('rev-parse', 'HEAD'),
      })
      const before = snapshot()

      // A hook or another runner starts the test process with GIT_DIR and
      // GIT_WORK_TREE already set. Bun hands a child only the environment the
      // process started with, so the setup runs in a process that starts that way.
      const child = Bun.spawnSync(
        [process.execPath, 'test', import.meta.path, '-t', FIXTURE_SETUP_TEST],
        {
          cwd: ROOT_DIR,
          env: {
            ...withoutGitEnv(),
            GIT_DIR: gitDir,
            GIT_WORK_TREE: sentinel,
            [FIXTURE_SETUP_DIR_ENV]: project,
          },
          stdout: 'pipe',
          stderr: 'pipe',
        },
      )

      expect(child.exitCode).toBe(0)
      const after = snapshot()
      expect(after.head.equals(before.head)).toBe(true)
      expect(after.config.equals(before.config)).toBe(true)
      expect(after.commit).toBe(before.commit)
      // The fixture repository itself was set up.
      expect(fs.existsSync(path.join(project, '.git', 'HEAD'))).toBe(true)
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
