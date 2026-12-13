import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createMainModuleFixtures,
  ROOT_DIR,
} from '../helpers/main-module-shared.js'
import { NODE_BIN } from '../helpers/real-node.js'

const { makeDir, temp } = createMainModuleFixtures()

const MAIN_MODULE_SOURCE = path.join(ROOT_DIR, 'src/lib/main-module.ts')

afterEach(() => temp.cleanup())

/**
 * Runs the guard in a real process. The fixture is a Node-target bundle of a
 * one-line entry that imports the real `main-module.ts`, so the same bytes run
 * under both runtimes.
 */
describe('isMainModule in a real process', () => {
  async function buildFixture(): Promise<{ dir: string; entry: string }> {
    const dir = makeDir()
    const source = path.join(dir, 'fixture-source.ts')
    fs.writeFileSync(
      source,
      [
        `import { isMainModule } from ${JSON.stringify(MAIN_MODULE_SOURCE)}`,
        "if (isMainModule(import.meta.url)) console.log('RAN')",
        '',
      ].join('\n'),
    )
    const result = await Bun.build({
      entrypoints: [source],
      outdir: dir,
      naming: 'entry.mjs',
      target: 'node',
    })
    if (!result.success) {
      throw new Error(result.logs.map((log) => log.message).join('\n'))
    }
    return { dir, entry: path.join(dir, 'entry.mjs') }
  }

  const runtimes = [
    { name: 'node', bin: NODE_BIN },
    { name: 'bun', bin: process.execPath },
  ] as const

  for (const runtime of runtimes) {
    function run(args: string[], cwd: string): string {
      const result = spawnSync(runtime.bin, args, {
        cwd,
        encoding: 'utf8',
        timeout: 30_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      expect(result.stderr).toBe('')
      expect(result.status).toBe(0)
      return result.stdout
    }

    it(`fires on a direct run under ${runtime.name}`, async () => {
      const { dir, entry } = await buildFixture()
      expect(run([entry], dir)).toBe('RAN\n')
    }, 60_000)

    it(`fires through a symlink under ${runtime.name}`, async () => {
      const { dir, entry } = await buildFixture()
      const link = path.join(dir, 'linked.mjs')
      fs.symlinkSync(entry, link)
      expect(run([link], dir)).toBe('RAN\n')
    }, 60_000)

    it(`fires through a relative path under ${runtime.name}`, async () => {
      const { dir } = await buildFixture()
      expect(run(['./entry.mjs'], dir)).toBe('RAN\n')
      fs.mkdirSync(path.join(dir, 'sub'))
      expect(run(['../entry.mjs'], path.join(dir, 'sub'))).toBe('RAN\n')
    }, 60_000)

    it(`fires through a symlinked directory under ${runtime.name}`, async () => {
      const { dir } = await buildFixture()
      const linkedDir = path.join(dir, 'linked-dir')
      fs.symlinkSync(dir, linkedDir)
      expect(run([path.join(linkedDir, 'entry.mjs')], dir)).toBe('RAN\n')
    }, 60_000)

    it(`runs nothing when the module is imported under ${runtime.name}`, async () => {
      const { dir, entry } = await buildFixture()
      const importer = path.join(dir, 'importer.mjs')
      fs.writeFileSync(
        importer,
        `await import(${JSON.stringify(pathToFileURL(entry).href)})\nconsole.log('imported')\n`,
      )
      expect(run([importer], dir)).toBe('imported\n')
    }, 60_000)

    it(`runs nothing when there is no argv[1] under ${runtime.name}`, async () => {
      const { dir, entry } = await buildFixture()
      const args =
        runtime.name === 'node'
          ? [
              '--input-type=module',
              '-e',
              `await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log('imported')`,
            ]
          : [
              '-e',
              `await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log('imported')`,
            ]
      expect(run(args, dir)).toBe('imported\n')
    }, 60_000)
  }
})
