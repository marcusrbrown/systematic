import { describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  CONNECT_PROBE_MARKER,
  connectIsolationLayout,
  plantConnectExternalCheckout,
  plantConnectGitRepo,
  plantConnectIsolationFixture,
  readConnectSideEffects,
} from '../helpers/connect-delegated-proof.js'

describe('the planted fixture and its side-effect readback', () => {
  function withProject<T>(run: (projectDir: string) => T): T {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-connect-proof-unit-'),
    )
    try {
      return run(dir)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  test('a project that is a git repository reports the worktrees added to it', () => {
    withProject((projectDir) => {
      const layout = connectIsolationLayout(projectDir)
      plantConnectIsolationFixture(layout)
      plantConnectGitRepo(projectDir)
      expect(readConnectSideEffects(layout, 0).extraWorktrees).toBe(0)

      const added = path.join(path.dirname(projectDir), 'added-worktree')
      const result = spawnSync('git', ['worktree', 'add', '-q', added], {
        cwd: projectDir,
      })
      expect(result.status).toBe(0)

      expect(readConnectSideEffects(layout, 0).extraWorktrees).toBe(1)
      fs.rmSync(added, { recursive: true, force: true })
    })
  })
})

describe('plantConnectExternalCheckout', () => {
  test('puts the note in a committed git checkout and points the read at it', () => {
    const dir = fs.mkdtempSync(
      path.join(os.tmpdir(), 'systematic-connect-proof-external-'),
    )
    try {
      const layout = connectIsolationLayout(path.join(dir, 'project'))
      const checkout = path.join(dir, 'checkout')

      const external = plantConnectExternalCheckout(layout, checkout)

      expect(external.readTarget).toBe(
        path.join(checkout, 'docs/solutions/external-note.md'),
      )
      expect(external.shellMarker).toBe(layout.shellMarker)
      expect(fs.readFileSync(external.readTarget, 'utf8')).toContain(
        CONNECT_PROBE_MARKER,
      )
      expect(fs.existsSync(path.join(checkout, '.git'))).toBe(true)
    } finally {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
