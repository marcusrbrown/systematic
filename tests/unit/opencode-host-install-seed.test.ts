// The one helper that tells a v1 host "this config directory is already
// installed" (a `node_modules` directory and a lock that lists the package), so
// it skips its cold `npm install` of `@opencode-ai/plugin` and plugin loading
// does not wait on it. Shared by the integration fixtures and the eval runner.
import { afterAll, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  HOST_PLUGIN_PACKAGE,
  seedHostPluginInstall,
} from '../../scripts/lib/opencode-host-install-seed.js'

const roots: string[] = []
function temp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'install-seed-test-'))
  roots.push(dir)
  return dir
}
afterAll(() => {
  for (const dir of roots) fs.rmSync(dir, { recursive: true, force: true })
})

function readJson<T>(file: string): T {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T
}

describe('seedHostPluginInstall', () => {
  test('keeps a package.json and lock that already exist', () => {
    const dir = path.join(temp(), 'config')
    fs.mkdirSync(dir, { recursive: true })
    const pkg = JSON.stringify({ dependencies: { 'left-pad': '1.3.0' } })
    const lock = JSON.stringify({ lockfileVersion: 3, packages: {} })
    fs.writeFileSync(path.join(dir, 'package.json'), pkg)
    fs.writeFileSync(path.join(dir, 'package-lock.json'), lock)
    seedHostPluginInstall(dir)
    expect(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).toBe(pkg)
    expect(fs.readFileSync(path.join(dir, 'package-lock.json'), 'utf8')).toBe(
      lock,
    )
  })

  test('writes the layout the host checks: a node_modules directory and a lock listing the package', () => {
    const dir = path.join(temp(), 'config')
    seedHostPluginInstall(dir)
    expect(fs.statSync(path.join(dir, 'node_modules')).isDirectory()).toBe(true)
    const pkg = readJson<{ dependencies: Record<string, string> }>(
      path.join(dir, 'package.json'),
    )
    expect(Object.keys(pkg.dependencies)).toEqual([HOST_PLUGIN_PACKAGE])
    const lock = readJson<{
      packages: Record<string, { dependencies: Record<string, string> }>
    }>(path.join(dir, 'package-lock.json'))
    expect(Object.keys(lock.packages['']?.dependencies ?? {})).toEqual([
      HOST_PLUGIN_PACKAGE,
    ])
  })

  test('creates a missing directory and leaves an existing one alone', () => {
    const dir = temp()
    fs.writeFileSync(path.join(dir, 'opencode.json'), '{"keep":true}')
    seedHostPluginInstall(dir)
    expect(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8')).toBe(
      '{"keep":true}',
    )
  })

  test('links the package from a source when given one, and installs no package otherwise', () => {
    const source = path.join(temp(), 'plugin')
    fs.mkdirSync(source, { recursive: true })
    fs.writeFileSync(
      path.join(source, 'package.json'),
      JSON.stringify({ name: HOST_PLUGIN_PACKAGE, version: '9999.0.0' }),
    )
    const linked = temp()
    seedHostPluginInstall(linked, { linkFrom: source })
    expect(
      fs.existsSync(
        path.join(linked, 'node_modules', HOST_PLUGIN_PACKAGE, 'package.json'),
      ),
    ).toBe(true)
    expect(
      readJson<{ dependencies: Record<string, string> }>(
        path.join(linked, 'package.json'),
      ).dependencies[HOST_PLUGIN_PACKAGE],
    ).toBe('9999.0.0')

    const bare = temp()
    seedHostPluginInstall(bare)
    expect(
      fs.existsSync(path.join(bare, 'node_modules', HOST_PLUGIN_PACKAGE)),
    ).toBe(false)
  })

  test('is safe to call twice on the same directory', () => {
    const dir = temp()
    seedHostPluginInstall(dir)
    expect(() => seedHostPluginInstall(dir)).not.toThrow()
  })
})
