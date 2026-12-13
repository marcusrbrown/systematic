import { afterEach, describe, expect, it } from 'bun:test'

import fs from 'node:fs'

import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isMainModule } from '../../src/lib/main-module.js'

import {
  createMainModuleFixtures,
  ROOT_DIR,
} from '../helpers/main-module-shared.js'

const { makeDir, temp } = createMainModuleFixtures()

afterEach(() => temp.cleanup())

describe('isMainModule', () => {
  it('is true when argv[1] names the module', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    fs.writeFileSync(file, '')
    expect(isMainModule(pathToFileURL(file).href, ['node', file])).toBe(true)
  })

  it('is false when argv[1] names a different file', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    const other = path.join(dir, 'other.mjs')
    fs.writeFileSync(file, '')
    fs.writeFileSync(other, '')
    expect(isMainModule(pathToFileURL(file).href, ['node', other])).toBe(false)
  })

  it('is true when argv[1] reaches the module through a symlink', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    const link = path.join(dir, 'link.mjs')
    fs.writeFileSync(file, '')
    fs.symlinkSync(file, link)
    expect(isMainModule(pathToFileURL(file).href, ['node', link])).toBe(true)
  })

  it('is true when argv[1] is a relative path', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    fs.writeFileSync(file, '')
    const relative = path.relative(process.cwd(), file)
    expect(path.isAbsolute(relative)).toBe(false)
    expect(isMainModule(pathToFileURL(file).href, ['node', relative])).toBe(
      true,
    )
  })

  it('is false when argv has no entry', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    fs.writeFileSync(file, '')
    expect(isMainModule(pathToFileURL(file).href, ['node'])).toBe(false)
    expect(isMainModule(pathToFileURL(file).href, ['node', ''])).toBe(false)
  })

  it('is false when argv[1] does not exist', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    fs.writeFileSync(file, '')
    expect(
      isMainModule(pathToFileURL(file).href, [
        'node',
        path.join(dir, 'missing.mjs'),
      ]),
    ).toBe(false)
  })

  it('is false when the module URL is not a resolvable file URL', () => {
    const dir = makeDir()
    const file = path.join(dir, 'entry.mjs')
    fs.writeFileSync(file, '')
    expect(isMainModule('https://example.com/entry.mjs', ['node', file])).toBe(
      false,
    )
    expect(isMainModule('not a url', ['node', file])).toBe(false)
    expect(
      isMainModule(pathToFileURL(path.join(dir, 'gone.mjs')).href, [
        'node',
        file,
      ]),
    ).toBe(false)
  })
})

describe('Node floor', () => {
  it('package.json engines.node equals the verified floor, 20.11', () => {
    // 20.11 is where `import.meta.dirname` (read at load time by `src/cli.ts`)
    // first exists. On 20.10 the built CLI throws ERR_INVALID_ARG_TYPE before
    // it prints anything; on 20.11 it runs, through a symlink and a relative
    // path. Nothing else under src/ needs a newer Node. Raise this only with
    // that check redone.
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'),
    ) as { engines?: { node?: string } }
    expect(manifest.engines?.node).toBe('>=20.11')
  })
})
