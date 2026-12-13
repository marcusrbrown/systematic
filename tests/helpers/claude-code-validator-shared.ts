import fs from 'node:fs'

import path from 'node:path'

export const ROOT_DIR = path.resolve(import.meta.dirname, '../..')

export const CONFORMING_FIXTURE = path.join(
  ROOT_DIR,
  'tests/fixtures/review-artifacts/conforming-review-summary.json',
)

export function artifactPath(cwd: string): string {
  const directory = path.join(cwd, '.context/systematic/ce-review')
  fs.mkdirSync(directory, { recursive: true })
  return path.join(directory, 'review-summary.json')
}
