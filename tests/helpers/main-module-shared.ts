import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTempDirTracker } from './temp-dirs.js'

export const ROOT_DIR = path.resolve(import.meta.dirname, '../..')

/** One instance per test file: state held here must not be shared by the unit and process halves. */
export function createMainModuleFixtures() {
  const temp = createTempDirTracker()

  function makeDir(): string {
    return temp.track(
      fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-module-'))),
    )
  }

  return { temp, makeDir }
}
