import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

export const __filename = fileURLToPath(import.meta.url)

export const __dirname = path.dirname(__filename)

export const REPO_ROOT = path.resolve(__dirname, '../..')
