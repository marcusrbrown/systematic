import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { discoverSkills } from '../../src/lib/discovered-skills.ts'
import { findSkillsInDir } from '../../src/lib/skills.ts'
import { createTempDirTracker } from '../helpers/temp-dirs.ts'

const temp = createTempDirTracker()

function writeSkill(dir: string, name: string): void {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Description for ${name}\n---\n# Body\n`,
  )
}

// The socket needs a listening server, which is why this file is in the
// process tier. The unit tier covers the link-to-directory case with no server.
describe('a SKILL.md link that resolves to a socket', () => {
  let root: string
  let sockDir: string
  let server: net.Server
  let sockPath: string

  beforeEach(async () => {
    root = temp.track(
      fs.mkdtempSync(path.join(os.tmpdir(), 'systematic-sock-')),
    )
    // Socket paths are limited to about 100 bytes, so bind in a short dir.
    sockDir = temp.track(fs.mkdtempSync(path.join(os.tmpdir(), 's-')))
    sockPath = path.join(sockDir, 'k')
    server = net.createServer()
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(sockPath, resolve)
    })
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    temp.cleanup()
  })

  test('discoverSkills skips it without an issue and still finds other skills', () => {
    const homeDir = path.join(root, 'home')
    const projectDir = path.join(root, 'project')
    fs.mkdirSync(path.join(projectDir, '.git'), { recursive: true })
    const userSkills = path.join(homeDir, '.agents/skills')
    writeSkill(path.join(userSkills, 'good'), 'good')
    fs.mkdirSync(path.join(userSkills, 'odd'))
    fs.symlinkSync(sockPath, path.join(userSkills, 'odd', 'SKILL.md'))
    const issues: string[] = []

    const result = discoverSkills({
      startDir: projectDir,
      homeDir,
      onIssue: (issue) => issues.push(issue),
    })

    expect(result.map((s) => s.name)).toEqual(['good'])
    expect(issues).toEqual([])
  })

  test('findSkillsInDir does not list it', () => {
    writeSkill(path.join(root, 'good'), 'good')
    fs.mkdirSync(path.join(root, 'odd'))
    fs.symlinkSync(sockPath, path.join(root, 'odd', 'SKILL.md'))

    expect(findSkillsInDir(root).map((s) => s.name)).toEqual(['good'])
  })
})
