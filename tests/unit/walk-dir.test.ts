import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { walkDir } from '../../src/lib/walk-dir.ts'

describe('walkDir followSymlinks', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-walk-'))
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true })
  })

  function relPaths(entries: { path: string }[]): string[] {
    return entries.map((e) => path.relative(root, e.path)).sort()
  }

  test('does not enter a directory that is already an ancestor on this path', () => {
    fs.mkdirSync(path.join(root, 'a/b'), { recursive: true })
    fs.symlinkSync(root, path.join(root, 'a/b/up'), 'dir')
    fs.symlinkSync(path.join(root, 'a'), path.join(root, 'a/b/self'), 'dir')

    const entries = walkDir(root, { maxDepth: 10, followSymlinks: true })

    expect(relPaths(entries)).toEqual(['a', 'a/b'])
  })

  test('visits one real directory under every name that reaches it, flagging link routes', () => {
    fs.mkdirSync(path.join(root, 'real/inner'), { recursive: true })
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), 'dir')

    const entries = walkDir(root, { maxDepth: 3, followSymlinks: true })

    expect(relPaths(entries)).toEqual([
      'alias',
      'alias/inner',
      'real',
      'real/inner',
    ])
    const via = Object.fromEntries(
      entries.map((e) => [path.relative(root, e.path), e.viaSymlink === true]),
    )
    expect(via).toEqual({
      real: false,
      'real/inner': false,
      alias: true,
      'alias/inner': true,
    })
  })

  test('a deeper link encountered first does not hide a shallower direct path', () => {
    // Eight independent pairs, so that in at least one the deep route is
    // listed before the direct path whatever order the filesystem lists in.
    const pairs = Array.from({ length: 8 }, (_, i) => i)
    for (const i of pairs) {
      fs.mkdirSync(path.join(root, `p${i}-deep`, 'x'), { recursive: true })
      // Through the link (depth 2) `mid` is listed at depth 3, but `leaf`
      // (depth 4) is past maxDepth 3. The direct route reaches `leaf` at depth 2.
      fs.symlinkSync(
        path.join(root, `p${i}-direct`),
        path.join(root, `p${i}-deep`, 'x', 'link'),
        'dir',
      )
      fs.mkdirSync(path.join(root, `p${i}-direct`, 'mid/leaf'), {
        recursive: true,
      })
    }

    const found = relPaths(walkDir(root, { maxDepth: 3, followSymlinks: true }))

    for (const i of pairs) expect(found).toContain(`p${i}-direct/mid/leaf`)
  })

  test('without the option, links are not followed', () => {
    fs.mkdirSync(path.join(root, 'real'))
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), 'dir')

    const entries = walkDir(root)

    const alias = entries.find((e) => e.name === 'alias')
    expect(alias?.isDirectory).toBe(false)
    expect(alias?.viaSymlink).toBeUndefined()
  })

  describe('a directory that cannot be listed (injected EACCES)', () => {
    function failListing(failing: string): { restore: () => void } {
      const real = fs.readdirSync
      const spy = spyOn(fs, 'readdirSync').mockImplementation(((
        dir: fs.PathLike,
        options?: unknown,
      ) => {
        if (String(dir) === failing) {
          throw Object.assign(new Error('EACCES: permission denied'), {
            code: 'EACCES',
          })
        }
        return (real as (d: fs.PathLike, o?: unknown) => unknown)(dir, options)
      }) as unknown as typeof fs.readdirSync)
      return { restore: () => spy.mockRestore() }
    }

    test('a linked directory is skipped and its siblings are still found', () => {
      fs.mkdirSync(path.join(root, 'store/target'), { recursive: true })
      fs.mkdirSync(path.join(root, 'tree/ok'), { recursive: true })
      fs.mkdirSync(path.join(root, 'tree/also-ok'), { recursive: true })
      fs.symlinkSync(
        path.join(root, 'store/target'),
        path.join(root, 'tree/bad'),
        'dir',
      )
      const failure = failListing(path.join(root, 'tree/bad'))
      try {
        const entries = walkDir(path.join(root, 'tree'), {
          followSymlinks: true,
        })
        expect(entries.map((e) => e.name).sort()).toEqual([
          'also-ok',
          'bad',
          'ok',
        ])
      } finally {
        failure.restore()
      }
    })

    test('an ordinary directory still throws (unchanged from main)', () => {
      fs.mkdirSync(path.join(root, 'tree/bad'), { recursive: true })
      const failure = failListing(path.join(root, 'tree/bad'))
      try {
        expect(() =>
          walkDir(path.join(root, 'tree'), { followSymlinks: true }),
        ).toThrow('EACCES')
        expect(() => walkDir(path.join(root, 'tree'))).toThrow('EACCES')
      } finally {
        failure.restore()
      }
    })

    test('a directory below a linked directory is skipped too', () => {
      fs.mkdirSync(path.join(root, 'store/target/inner'), { recursive: true })
      fs.mkdirSync(path.join(root, 'tree'), { recursive: true })
      fs.symlinkSync(
        path.join(root, 'store/target'),
        path.join(root, 'tree/link'),
        'dir',
      )
      const failure = failListing(path.join(root, 'tree/link/inner'))
      try {
        const entries = walkDir(path.join(root, 'tree'), {
          followSymlinks: true,
        })
        expect(entries.map((e) => e.name).sort()).toEqual(['inner', 'link'])
      } finally {
        failure.restore()
      }
    })
  })

  describe.skipIf(process.getuid?.() === 0)('unreadable directories', () => {
    let locked: string[]

    beforeEach(() => {
      locked = []
    })

    afterEach(() => {
      for (const dir of locked) fs.chmodSync(dir, 0o755)
    })

    function lock(dir: string): void {
      fs.chmodSync(dir, 0o111)
      locked.push(dir)
    }

    test('an unreadable ordinary directory still throws (unchanged from main)', () => {
      fs.mkdirSync(path.join(root, 'ok'))
      fs.mkdirSync(path.join(root, 'locked'))
      lock(path.join(root, 'locked'))

      expect(() => walkDir(root, { followSymlinks: true })).toThrow()
      expect(() => walkDir(root)).toThrow()
    })

    test('an unreadable linked directory is skipped and its siblings are still found', () => {
      const store = path.join(root, 'store')
      fs.mkdirSync(path.join(store, 'locked-target'), { recursive: true })
      fs.mkdirSync(path.join(root, 'tree/ok'), { recursive: true })
      fs.symlinkSync(
        path.join(store, 'locked-target'),
        path.join(root, 'tree/bad'),
        'dir',
      )
      lock(path.join(store, 'locked-target'))

      const entries = walkDir(path.join(root, 'tree'), {
        followSymlinks: true,
      })

      expect(entries.map((e) => e.name)).toContain('ok')
    })
  })
})
