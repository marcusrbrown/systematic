import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createTempDirTracker } from './temp-dirs.js'

/** One instance per test file: state held here must not be shared by the unit and process halves. */
export function createSearchUserConfigFixtures() {
  const temp = createTempDirTracker()

  function makeTempDir(label: string): string {
    return temp.track(
      fs.mkdtempSync(
        path.join(os.tmpdir(), `systematic-search-user-${label}-`),
      ),
    )
  }

  return { temp, makeTempDir }
}
