import { afterEach, describe, expect, test } from 'bun:test'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  type LoadConfigOptions,
  loadConfigWithSources,
} from '../../src/lib/config.js'

import { createTempDirTracker } from '../helpers/temp-dirs.js'

describe('layered config files', () => {
  const tracker = createTempDirTracker()
  afterEach(() => {
    tracker.cleanup()
    delete process.env.SYSTEMATIC_PROFILE
  })

  interface Fixture {
    readonly root: string
    readonly repo: string
    readonly start: string
    readonly homeDir: string
    readonly userDir: string
    readonly customDir: string
    readonly warnings: string[]
    readonly user: (value: unknown) => string
    readonly userLocal: (value: unknown) => string
    readonly project: (value: unknown) => string
    readonly rootProject: (value: unknown, name?: string) => string
    readonly custom: (value: unknown) => string
    readonly customLocal: (value: unknown) => string
    readonly load: (
      options?: Partial<LoadConfigOptions> & {
        readonly withCustom?: boolean
        readonly from?: string
      },
    ) => ReturnType<typeof loadConfigWithSources>
  }

  /**
   * A temp tree with a repository root at `repo/` (holding `.git` unless
   * `git: false`) and a session start directory below it at
   * `repo/packages/app`.
   */
  function setup(options: { readonly git?: boolean } = {}): Fixture {
    const root = tracker.track(
      fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-layers-')),
      ),
    )
    const homeDir = path.join(root, 'home')
    const userDir = path.join(homeDir, '.config/opencode')
    const customDir = path.join(root, 'custom')
    const repo = path.join(root, 'repo')
    const start = path.join(repo, 'packages/app')
    for (const dir of [userDir, customDir, start]) {
      fs.mkdirSync(dir, { recursive: true })
    }
    if (options.git !== false) fs.mkdirSync(path.join(repo, '.git'))
    const warnings: string[] = []
    const put = (dir: string, name: string, value: unknown): string => {
      fs.mkdirSync(dir, { recursive: true })
      const file = path.join(dir, name)
      fs.writeFileSync(
        file,
        typeof value === 'string' ? value : JSON.stringify(value),
      )
      return file
    }
    return {
      root,
      repo,
      start,
      homeDir,
      userDir,
      customDir,
      warnings,
      user: (value) => put(userDir, 'systematic.json', value),
      userLocal: (value) => put(userDir, 'systematic.local.json', value),
      project: (value) =>
        put(path.join(repo, '.opencode'), 'systematic.json', value),
      rootProject: (value, name = '.systematic.jsonc') =>
        put(repo, name, value),
      custom: (value) => put(customDir, 'systematic.json', value),
      customLocal: (value) => put(customDir, 'systematic.local.json', value),
      load: (loadOptions = {}) => {
        const { withCustom, from, ...rest } = loadOptions
        return loadConfigWithSources(from ?? start, {
          homeDir,
          customConfigDir: withCustom ? customDir : null,
          warningSink: (message) => warnings.push(message),
          ...rest,
        })
      },
    }
  }

  describe('a user-level config path that is not a regular file', () => {
    const LAYERS: {
      readonly layer: string
      readonly kind: 'custom' | 'user'
      readonly file: (t: Fixture) => string
    }[] = [
      {
        layer: 'user',
        kind: 'user',
        file: (t) => path.join(t.userDir, 'systematic.json'),
      },
      {
        layer: 'user.local',
        kind: 'user',
        file: (t) => path.join(t.userDir, 'systematic.local.json'),
      },
      {
        layer: 'custom',
        kind: 'custom',
        file: (t) => path.join(t.customDir, 'systematic.json'),
      },
      {
        layer: 'custom.local',
        kind: 'custom',
        file: (t) => path.join(t.customDir, 'systematic.local.json'),
      },
    ]

    /**
     * A FIFO at `file`, with a one-shot writer already running. A blocking read
     * of the FIFO therefore returns `{}` instead of hanging the test process,
     * so a loader that still reads it blocking fails an assertion rather than
     * wedging the run. The caller kills the writer.
     */
    function plantFifo(file: string): ChildProcess {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      expect(spawnSync('mkfifo', [file]).status).toBe(0)
      return spawn('sh', ['-c', 'echo "{}" > "$0"', file], { stdio: 'ignore' })
    }

    test.each(LAYERS)(
      'a FIFO at the $layer path fails fast: throw mode names the file and report mode marks the kind invalid',
      ({ kind, file }) => {
        const t = setup()
        const target = file(t)
        const writer = plantFifo(target)
        try {
          let message = ''
          try {
            t.load({ withCustom: true })
          } catch (error) {
            message = error instanceof Error ? error.message : String(error)
          }
          expect(message).toContain(target)
          expect(message).toContain('unable to read file (not a regular file)')

          const reported = t.load({ withCustom: true, invalidSource: 'report' })
          expect(
            reported.metadata.sources.find((source) => source.kind === kind),
          ).toEqual({ kind, presence: 'invalid', errorCode: 'read-failed' })
          expect(t.warnings.some((entry) => entry.includes(target))).toBe(true)
        } finally {
          writer.kill()
        }
      },
    )
  })
})
