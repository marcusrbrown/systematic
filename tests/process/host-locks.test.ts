import { afterEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'

import path from 'node:path'

import { syncHostLock } from '../../scripts/sync-host-locks.ts'
import { copyLockDir, LOCKS } from '../helpers/host-locks-shared.js'

describe.each(LOCKS)('host lock $dir', (lock) => {
  const digest = (bytes: number) =>
    `sha512-${Buffer.alloc(bytes, 7).toString('base64')}`

  describe('regeneration', () => {
    let savedPath: string | undefined

    function withFakeNpm(script: string): { dir: string; binDir: string } {
      const dir = copyLockDir(lock)
      const binDir = path.join(dir, 'fake-bin')
      fs.mkdirSync(binDir)
      fs.writeFileSync(path.join(binDir, 'npm'), script, { mode: 0o755 })
      savedPath = process.env.PATH
      process.env.PATH = `${binDir}:${process.env.PATH ?? ''}`
      return { dir, binDir }
    }

    function snapshot(dir: string): Record<string, string> {
      const target = path.join(dir, lock.dir)
      return Object.fromEntries(
        fs
          .readdirSync(target)
          .sort()
          .map((name) => [
            name,
            fs.readFileSync(path.join(target, name), 'utf8'),
          ]),
      )
    }

    afterEach(() => {
      if (savedPath !== undefined) process.env.PATH = savedPath
      savedPath = undefined
    })

    test('leaves the existing lock untouched when npm fails', () => {
      const { dir } = withFakeNpm('#!/bin/bash\necho boom >&2\nexit 1\n')
      try {
        const before = snapshot(dir)

        expect(() => syncHostLock(dir, lock, '9999.2.1')).toThrow()
        expect(snapshot(dir)).toEqual(before)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })

    test('leaves the existing lock untouched when npm writes a lock without the platform entry', () => {
      // A lock that resolves the CLI but lacks the runner's platform package is
      // the incomplete result `npm ci` would turn into a launcher fallback.
      const { dir } = withFakeNpm(
        [
          '#!/bin/bash',
          'cat > package-lock.json <<EOF',
          '{"lockfileVersion":3,"packages":{',
          '"":{"dependencies":{"@opencode/cli":"9999.2.1"}},',
          `"node_modules/@opencode/cli":{"version":"9999.2.1","resolved":"https://registry.npmjs.org/x.tgz","integrity":"${digest(64)}"}`,
          '}}',
          'EOF',
        ].join('\n'),
      )
      try {
        const before = snapshot(dir)

        expect(() => syncHostLock(dir, lock, '9999.2.1')).toThrow(
          /cli-linux-x64/,
        )
        expect(snapshot(dir)).toEqual(before)
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })
})
