/**
 * Regression pins for the shipped connections-researcher definition on each host.
 *
 * These tests read the definition and the loaders; they never run a host. They
 * pin the shape that the real-host proofs in the integration files exercise,
 * so a change that would silently drop a deny entry fails here first. They are
 * not evidence that a host enforces the entries: only an observed deny on a
 * real host is.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { definition } from '../helpers/connect-host-isolation-shared.js'

const tempDirs: string[] = []

afterAll(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-connect-iso-'))
  tempDirs.push(dir)
  return dir
}

describe('Claude Code definition', () => {
  const claude = Bun.which('claude')

  // `claude plugin validate` needs no login and never starts a model run. It
  // is a parse check: an agent whose frontmatter fails to parse does not load
  // at all, so tools and disallowedTools would never apply.
  test.skipIf(claude === null)(
    'claude plugin validate accepts the definition and rejects one that does not parse',
    () => {
      const run = (agentsDir: string) =>
        spawnSync(
          claude ?? 'claude',
          ['plugin', 'validate', agentsDir, '--json', '--strict'],
          { encoding: 'utf8' },
        )
      // The validator checks a directory of agents only when it is named
      // `agents`; any other name is read as a plugin root.
      const good = path.join(makeTempDir(), 'agents')
      fs.mkdirSync(good)
      fs.writeFileSync(path.join(good, 'connections-researcher.md'), definition)
      const bad = path.join(makeTempDir(), 'agents')
      fs.mkdirSync(bad)
      fs.writeFileSync(
        path.join(bad, 'connections-researcher.md'),
        '---\nname: [broken\n  : : :\n---\nbody\n',
      )

      expect(run(good).status).toBe(0)
      expect(run(bad).status).not.toBe(0)
    },
    60_000,
  )
})
