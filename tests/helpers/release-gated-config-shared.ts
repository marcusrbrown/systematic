import fs from 'node:fs'

import path from 'node:path'

export const REPO_ROOT = path.resolve(import.meta.dir, '../..')

export const RELEASERC = path.join(REPO_ROOT, '.releaserc.yaml')

export const releasercYaml = fs.readFileSync(RELEASERC, 'utf8')
