import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ORIGINAL_CONFIG_DIR,
  ORIGINAL_HOMEDIR,
  PACKAGE_ROOT,
} from '../helpers/slim-preflight-shared.js'

let tempRoot: string
let projectDir: string
let homeDir: string

beforeEach(() => {
  tempRoot = fs.mkdtempSync(
    path.join(fs.realpathSync(os.tmpdir()), 'slim-preflight-'),
  )
  projectDir = path.join(tempRoot, 'project')
  homeDir = path.join(tempRoot, 'home')
  fs.mkdirSync(projectDir, { recursive: true })
  fs.mkdirSync(path.join(homeDir, '.config/opencode'), { recursive: true })
  process.env.OPENCODE_CONFIG_DIR = path.join(tempRoot, 'config')
  fs.mkdirSync(process.env.OPENCODE_CONFIG_DIR, { recursive: true })
  os.homedir = () => homeDir
})

afterEach(() => {
  os.homedir = ORIGINAL_HOMEDIR
  if (ORIGINAL_CONFIG_DIR === undefined) delete process.env.OPENCODE_CONFIG_DIR
  else process.env.OPENCODE_CONFIG_DIR = ORIGINAL_CONFIG_DIR
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

describe('the local package.json read is bounded', () => {
  test('a FIFO planted as package.json cannot hang the check', () => {
    const dir = path.join(tempRoot, 'fifo-plugin')
    fs.mkdirSync(dir, { recursive: true })
    const made = Bun.spawnSync(['mkfifo', path.join(dir, 'package.json')])
    if (made.exitCode !== 0) return
    // Run in a child so a blocking read fails this test instead of hanging the run.
    const run = Bun.spawnSync(
      [
        process.execPath,
        '-e',
        `import { findSlimDeclaration } from ${JSON.stringify(path.join(PACKAGE_ROOT, 'src/lib/slim-preflight.ts'))};
console.log(String(findSlimDeclaration([${JSON.stringify(dir)}], { directory: ${JSON.stringify(projectDir)}, homeDir: ${JSON.stringify(homeDir)} })))`,
      ],
      { timeout: 5000 },
    )
    expect(run.exitCode).toBe(0)
    expect(run.stdout.toString().trim()).toBe('undefined')
  })
})
