import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { dedupeRoutes, walkDir } from '../../src/lib/walk-dir.ts'
import { interceptListings } from '../helpers/listing-intercept.ts'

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

  test('lists an alias of a directory that was already walked, but does not walk it again', () => {
    fs.mkdirSync(path.join(root, 'real/inner'), { recursive: true })
    fs.symlinkSync(path.join(root, 'real'), path.join(root, 'alias'), 'dir')

    const entries = walkDir(root, { maxDepth: 3, followSymlinks: true })

    expect(relPaths(entries)).toEqual(['alias', 'real', 'real/inner'])
    const via = Object.fromEntries(
      entries.map((e) => [path.relative(root, e.path), e.viaSymlink === true]),
    )
    expect(via).toEqual({ real: false, 'real/inner': false, alias: true })
  })

  test('walks a link that reaches deeper than the direct route can', () => {
    // Direct: x(0) t(1) leaf(2), past maxDepth 1. Through the link: leaf is at 1.
    fs.mkdirSync(path.join(root, 'x/t/leaf'), { recursive: true })
    fs.symlinkSync(path.join(root, 'x/t'), path.join(root, 'link'), 'dir')

    const found = relPaths(walkDir(root, { maxDepth: 1, followSymlinks: true }))

    expect(found).toContain('link/leaf')
  })

  for (const order of ['asc', 'desc'] as const) {
    test(`a deeper link does not hide a shallower direct path (listing order ${order})`, () => {
      // `a-deep` sorts before `z-direct`, so ascending order visits the deep
      // route first. Through the link (depth 2) `mid` is listed at depth 3, but
      // `leaf` (depth 4) is past maxDepth 3; the direct route reaches it at 2.
      fs.mkdirSync(path.join(root, 'a-deep/x'), { recursive: true })
      fs.mkdirSync(path.join(root, 'z-direct/mid/leaf'), { recursive: true })
      fs.symlinkSync(
        path.join(root, 'z-direct'),
        path.join(root, 'a-deep/x/link'),
        'dir',
      )

      const intercept = interceptListings({ order })
      try {
        const found = relPaths(
          walkDir(root, { maxDepth: 3, followSymlinks: true }),
        )
        expect(found).toContain('z-direct/mid/leaf')
      } finally {
        intercept.restore()
      }
    })
  }

  test('lists each real directory at most once, however many aliases reach it', () => {
    // Three levels, each with two links to the next sibling: without a bound
    // `d` is listed 8 times, `c` 4 times and `b` twice.
    const levels = ['a', 'b', 'c', 'd']
    for (const level of levels) fs.mkdirSync(path.join(root, level))
    fs.mkdirSync(path.join(root, 'd/leaf'))
    for (const [from, to] of [
      ['a', 'b'],
      ['b', 'c'],
      ['c', 'd'],
    ] as const) {
      for (const name of ['one', 'two']) {
        fs.symlinkSync(
          path.join(root, to),
          path.join(root, from, `${name}-${to}`),
          'dir',
        )
      }
    }
    const distinctRealDirectories = 6 // root, a, b, c, d, d/leaf

    for (const order of ['asc', 'desc'] as const) {
      const intercept = interceptListings({ order })
      try {
        const entries = walkDir(root, { maxDepth: 10, followSymlinks: true })
        expect(relPaths(entries)).toContain('d/leaf')
        expect(intercept.calls.length).toBeLessThanOrEqual(
          distinctRealDirectories,
        )
      } finally {
        intercept.restore()
      }
    }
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
    test('a linked directory is not listed and its siblings are still found', () => {
      fs.mkdirSync(path.join(root, 'store/target'), { recursive: true })
      fs.mkdirSync(path.join(root, 'tree/ok'), { recursive: true })
      fs.mkdirSync(path.join(root, 'tree/also-ok'), { recursive: true })
      fs.symlinkSync(
        path.join(root, 'store/target'),
        path.join(root, 'tree/bad'),
        'dir',
      )
      const intercept = interceptListings({
        failing: [path.join(root, 'tree/bad')],
      })
      try {
        const entries = walkDir(path.join(root, 'tree'), {
          followSymlinks: true,
        })
        expect(entries.map((e) => e.name).sort()).toEqual(['also-ok', 'ok'])
      } finally {
        intercept.restore()
      }
    })

    test('an ordinary directory still throws (unchanged from main)', () => {
      fs.mkdirSync(path.join(root, 'tree/bad'), { recursive: true })
      const intercept = interceptListings({
        failing: [path.join(root, 'tree/bad')],
      })
      try {
        expect(() =>
          walkDir(path.join(root, 'tree'), { followSymlinks: true }),
        ).toThrow('EACCES')
        expect(() => walkDir(path.join(root, 'tree'))).toThrow('EACCES')
      } finally {
        intercept.restore()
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
      const intercept = interceptListings({
        failing: [path.join(root, 'tree/link/inner')],
      })
      try {
        const entries = walkDir(path.join(root, 'tree'), {
          followSymlinks: true,
        })
        expect(entries.map((e) => e.name)).toEqual(['link'])
      } finally {
        intercept.restore()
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
  })
})

describe('dedupeRoutes', () => {
  type Item = { id: string; real: string; viaSymlink?: true }
  const via = (id: string, real: string): Item => ({
    id,
    real,
    viaSymlink: true,
  })
  const direct = (id: string, real: string): Item => ({ id, real })
  const ids = (items: Item[]) => items.map((i) => i.id)
  const keyOf = (i: Item) => i.real

  test('emits the preferred route at its own position, not at the alias slot', () => {
    // alias of A, then B, then A's direct path
    const result = dedupeRoutes(
      [via('alias-a', 'A'), direct('b', 'B'), direct('a', 'A')],
      keyOf,
    )

    expect(ids(result)).toEqual(['b', 'a'])
  })

  test('among linked routes the first in walk order wins, at its own position', () => {
    const result = dedupeRoutes(
      [via('one', 'A'), direct('b', 'B'), via('two', 'A')],
      keyOf,
    )

    expect(ids(result)).toEqual(['one', 'b'])
  })

  test('keeps entries without a key', () => {
    const result = dedupeRoutes(
      [direct('a', 'A'), direct('x', ''), direct('y', '')],
      (i) => (i.real === '' ? undefined : i.real),
    )

    expect(ids(result)).toEqual(['a', 'x', 'y'])
  })
})
