import { afterEach, describe, expect, test } from 'bun:test'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'

import path from 'node:path'

import { loadUserLevelSearchSettings } from '../../src/lib/search-user-config.js'

import { createSearchUserConfigFixtures } from '../helpers/search-user-config-shared.js'

const { makeTempDir, temp } = createSearchUserConfigFixtures()

afterEach(() => {
  temp.cleanup()
})

describe('loadUserLevelSearchSettings', () => {
  function layout() {
    const root = makeTempDir('reader')
    const homeDir = path.join(root, 'home')
    const userConfigDir = path.join(homeDir, '.config/opencode')
    const customConfigDir = path.join(root, 'custom')
    fs.mkdirSync(userConfigDir, { recursive: true })
    fs.mkdirSync(customConfigDir, { recursive: true })
    return { root, homeDir, userConfigDir, customConfigDir }
  }

  test('a FIFO or a directory at a user-level path is unreadable, not a hang', () => {
    const { homeDir, userConfigDir } = layout()
    const fifo = path.join(userConfigDir, 'systematic.json')
    expect(spawnSync('mkfifo', [fifo]).status).toBe(0)
    // A one-shot writer lets a blocking read return, so a reader that still
    // blocks fails the assertions below instead of wedging the run.
    const writer = spawn('sh', ['-c', 'echo "{}" > "$0"', fifo], {
      stdio: 'ignore',
    })
    try {
      const loaded = loadUserLevelSearchSettings({
        homeDir,
        customConfigDir: null,
      })
      expect(loaded.unreadable).toBe(true)
      expect(loaded.readFailures).toHaveLength(1)
      expect(loaded.warnings.join('\n')).toContain(fifo)
    } finally {
      writer.kill()
    }

    const local = path.join(userConfigDir, 'systematic.local.json')
    fs.mkdirSync(local)
    const withDirectory = loadUserLevelSearchSettings({
      homeDir,
      customConfigDir: null,
    })
    expect(withDirectory.readFailures.join('\n')).toContain(local)
  })
})
