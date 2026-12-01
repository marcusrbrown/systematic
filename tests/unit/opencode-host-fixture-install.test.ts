// A v1 host installs `@opencode-ai/plugin` into every config directory that has
// no `node_modules`, and blocks plugin loading until that install finishes.
// With a fresh HOME and cache per fixture the install is cold and takes about
// two minutes of CPU, on every test (measured on the current v1 pin). The
// fixture seeds the directories it owns and shares one npm cache, so the host
// finds nothing to install.
import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'

import {
  buildIsolatedOpencodeEnv,
  createIsolatedFixture,
  destroyIsolatedFixture,
  type IsolatedFixture,
  seedProjectOpencodeDir,
} from '../integration/fixtures/opencode-host.js'

const PLUGIN_PACKAGE = '@opencode-ai/plugin'
const fixtures: IsolatedFixture[] = []

function makeFixture(host: 'v1' | 'v2'): IsolatedFixture {
  const fixture = createIsolatedFixture(host)
  fixtures.push(fixture)
  return fixture
}

afterAll(() => {
  for (const fixture of fixtures) destroyIsolatedFixture(fixture)
})

function readJson(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>
}

describe('a v1 fixture leaves the host nothing to install', () => {
  test.each([
    ['the OPENCODE_CONFIG_DIR directory', (f: IsolatedFixture) => f.configDir],
    [
      'the global config directory',
      (f: IsolatedFixture) => path.join(f.xdgConfigHome, 'opencode'),
    ],
  ])(
    '%s is seeded the way the host checks for a finished install',
    (_name, dirOf) => {
      const dir = dirOf(makeFixture('v1'))
      expect(fs.statSync(path.join(dir, 'node_modules')).isDirectory()).toBe(
        true,
      )
      const pkg = readJson(path.join(dir, 'package.json'))
      expect(Object.keys((pkg.dependencies ?? {}) as object)).toContain(
        PLUGIN_PACKAGE,
      )
      const lock = readJson(path.join(dir, 'package-lock.json')) as {
        packages?: Record<string, { dependencies?: Record<string, string> }>
      }
      expect(Object.keys(lock.packages?.['']?.dependencies ?? {})).toContain(
        PLUGIN_PACKAGE,
      )
    },
  )

  test('the host plugin package resolves from the seeded directory', () => {
    const fixture = makeFixture('v1')
    const linked = path.join(fixture.configDir, 'node_modules', PLUGIN_PACKAGE)
    expect(fs.existsSync(path.join(linked, 'package.json'))).toBe(true)
  })

  test('every v1 fixture env shares one npm cache outside the fixture', () => {
    const a = makeFixture('v1')
    const b = makeFixture('v1')
    const envA = buildIsolatedOpencodeEnv(a, '{}', undefined, 'v1')
    const envB = buildIsolatedOpencodeEnv(b, '{}', undefined, 'v1')
    expect(envA.npm_config_cache).toBeDefined()
    expect(envA.npm_config_cache).toBe(envB.npm_config_cache)
    expect(envA.npm_config_cache?.startsWith(a.tempRoot)).toBe(false)
  })

  test('the shared cache is a private directory owned by the current user', () => {
    const env = buildIsolatedOpencodeEnv(
      makeFixture('v1'),
      '{}',
      undefined,
      'v1',
    )
    const stat = fs.lstatSync(env.npm_config_cache ?? '')
    expect(stat.isDirectory()).toBe(true)
    expect(stat.isSymbolicLink()).toBe(false)
    if (process.platform !== 'win32') expect(stat.mode & 0o077).toBe(0)
  })

  test('an explicit npm_config_cache override wins over the shared cache', () => {
    const fixture = makeFixture('v1')
    const own = path.join(fixture.tempRoot, 'npm-cache')
    const env = buildIsolatedOpencodeEnv(
      fixture,
      '{}',
      { npm_config_cache: own },
      'v1',
    )
    expect(env.npm_config_cache).toBe(own)
  })

  test('a v2 fixture env gets no shared npm cache', () => {
    const env = buildIsolatedOpencodeEnv(
      makeFixture('v2'),
      '{}',
      undefined,
      'v2',
    )
    expect(env.npm_config_cache).toBeUndefined()
  })
})

describe('the v2 suite', () => {
  // The fixture defaults to the environment's host, which a local v2 run that
  // sets only the v2 binary leaves at v1. Every v2 fixture names its host.
  test('names the v2 host at every fixture it creates', () => {
    const source = fs.readFileSync(
      path.join(import.meta.dir, '../integration/opencode-v2.test.ts'),
      'utf8',
    )
    const calls = [...source.matchAll(/createIsolatedFixture\(([^)]*)\)/g)]
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.filter((call) => call[1]?.trim() !== 'HOST')).toEqual([])
  })
})

describe('a project .opencode a test creates', () => {
  test('is seeded too, so the host does not install into it', () => {
    const fixture = makeFixture('v1')
    const dir = seedProjectOpencodeDir(fixture, 'v1')
    expect(dir).toBe(path.join(fixture.projectDir, '.opencode'))
    expect(fs.statSync(path.join(dir, 'node_modules')).isDirectory()).toBe(true)
    expect(
      Object.keys(
        (
          readJson(path.join(dir, 'package-lock.json')) as {
            packages: Record<string, { dependencies: object }>
          }
        ).packages['']?.dependencies ?? {},
      ),
    ).toContain(PLUGIN_PACKAGE)
  })

  test('keeps files a test writes into it', () => {
    const fixture = makeFixture('v1')
    const dir = seedProjectOpencodeDir(fixture, 'v1')
    fs.writeFileSync(path.join(dir, 'systematic.json'), '{}')
    expect(fs.existsSync(path.join(dir, 'systematic.json'))).toBe(true)
  })
})

describe('a v2 fixture is left as it was', () => {
  test('a project .opencode is created but not seeded', () => {
    const fixture = makeFixture('v2')
    const dir = seedProjectOpencodeDir(fixture, 'v2')
    expect(fs.statSync(dir).isDirectory()).toBe(true)
    expect(fs.existsSync(path.join(dir, 'package.json'))).toBe(false)
  })

  test('no seeded install and no shared npm cache', () => {
    const fixture = makeFixture('v2')
    expect(fs.existsSync(path.join(fixture.configDir, 'package.json'))).toBe(
      false,
    )
    expect(fs.existsSync(path.join(fixture.xdgConfigHome, 'opencode'))).toBe(
      false,
    )
    expect(
      buildIsolatedOpencodeEnv(fixture, '{}', undefined, 'v2').npm_config_cache,
    ).toBeUndefined()
  })
})
