import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTempDirTracker } from './temp-dirs.js'

export const temp = createTempDirTracker()

export function makeTempDir(label: string): string {
  return temp.track(
    fs.mkdtempSync(path.join(os.tmpdir(), `systematic-search-user-${label}-`)),
  )
}
