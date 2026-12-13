/**
 * Tests for src/lib/pi-subagents-export.ts (Unit 2).
 *
 * Test-first: written before implementation.
 *
 * Coverage:
 *   - Target resolution: project (.pi/agents) and global ($PI_CODING_AGENT_DIR/agents or ~/.pi/agent/agents)
 *   - Preview: no writes, lists create/update/refuse/remove plan
 *   - Export: happy path, idempotent, refuses pre-existing unowned file, refuses unowned systematic-*.md
 *   - Refresh: detects drift, replaces only owned files, never touches unowned
 *   - Cleanup: removes only manifest-owned files and manifest, leaves others
 *   - Path safety: traversal rejection, symlink escape rejection, validate manifest filenames
 *   - Atomic writes: no partial state on failure
 *   - Manifest: read/write/parse, hostile manifest (traversal in filename)
 *   - No writes from module import
 */

import { afterAll, describe, expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'

import * as fs from 'node:fs'
import os from 'node:os'
import * as path from 'node:path'
import {
  exportPersonas,
  readManifest,
  refresh,
} from '../../src/lib/pi-subagents-export.js'

// ---------------------------------------------------------------------------
// Temp dir helpers
// ---------------------------------------------------------------------------

const TEMP_ROOTS: string[] = []

function mkTmp(prefix = 'pi-export-test-'): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  TEMP_ROOTS.push(d)
  return d
}

afterAll(() => {
  for (const r of TEMP_ROOTS) fs.rmSync(r, { recursive: true, force: true })
})

// ---------------------------------------------------------------------------
// Disabled personas: the export honors the same disable settings as OpenCode
// ---------------------------------------------------------------------------

describe('export honors disabled personas', () => {
  const DISABLED_KEY = 'repo-research-analyst'
  const DISABLED_FILE = 'systematic-repo-research-analyst.md'

  let fakeHome: string
  let originalOsHomedir: (() => string) | undefined
  let originalConfigDir: string | undefined

  function useFakeHome(): void {
    fakeHome = mkTmp('pi-export-disable-home-')
    originalOsHomedir = os.homedir
    originalConfigDir = process.env.OPENCODE_CONFIG_DIR
    delete process.env.OPENCODE_CONFIG_DIR
    os.homedir = () => fakeHome
  }

  function restoreHome(): void {
    if (originalOsHomedir) os.homedir = originalOsHomedir
    if (originalConfigDir === undefined) delete process.env.OPENCODE_CONFIG_DIR
    else process.env.OPENCODE_CONFIG_DIR = originalConfigDir
  }

  function writeUserConfig(config: Record<string, unknown>): void {
    const dir = path.join(fakeHome, '.config', 'opencode')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'systematic.json'), JSON.stringify(config))
  }

  /** Runs `body` against an isolated home with a project directory. */
  function withProject(
    body: (ctx: { cwd: string; agentsRoot: string }) => void,
  ): void {
    useFakeHome()
    try {
      const cwd = mkTmp('pi-export-disable-project-')
      body({ cwd, agentsRoot: path.join(cwd, '.pi', 'agents') })
    } finally {
      restoreHome()
    }
  }

  function exportProject(cwd: string, agentsRoot: string) {
    return exportPersonas(agentsRoot, { scope: 'project', cwd })
  }

  function listing(root: string): Record<string, string> {
    const out: Record<string, string> = {}
    for (const name of fs.readdirSync(root).sort())
      out[name] = fs.readFileSync(path.join(root, name), 'utf-8')
    return out
  }

  describe('refresh', () => {
    const SECOND_KEY = 'best-practices-researcher'
    const SECOND_FILE = 'systematic-best-practices-researcher.md'

    function refreshProject(cwd: string, agentsRoot: string) {
      return refresh(agentsRoot, { scope: 'project', cwd })
    }

    // A file the user cannot unlink makes the second removal fail after the
    // first succeeded. Only macOS lets an owner make a file immutable without
    // privileges, so the mid-transaction rollback is proven there.
    test.skipIf(process.platform !== 'darwin')(
      'when a later removal fails, earlier removals are restored along with the manifest',
      () => {
        withProject(({ cwd, agentsRoot }) => {
          exportProject(cwd, agentsRoot)
          const before = listing(agentsRoot)
          writeUserConfig({ disabled_agents: [DISABLED_KEY, SECOND_KEY] })
          const order = (readManifest(agentsRoot)?.files ?? [])
            .map((f) => f.filename)
            .filter((f) => f === DISABLED_FILE || f === SECOND_FILE)
          const locked = path.join(agentsRoot, order.at(-1) ?? '')
          expect(order).toHaveLength(2)
          spawnSync('chflags', ['uchg', locked])
          try {
            const result = refreshProject(cwd, agentsRoot)

            expect(result.status).toBe('error')
            expect(result.removed).toEqual([])
          } finally {
            spawnSync('chflags', ['nouchg', locked])
          }
          expect(listing(agentsRoot)).toEqual(before)
        })
      },
    )
  })
})
