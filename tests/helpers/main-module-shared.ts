import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTempDirTracker } from './temp-dirs.js'

export const ROOT_DIR = path.resolve(import.meta.dirname, '../..')

export const temp = createTempDirTracker()

export function makeDir(): string {
  return temp.track(
    fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-module-'))),
  )
}
