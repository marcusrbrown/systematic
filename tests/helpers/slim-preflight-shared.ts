import os from 'node:os'
import path from 'node:path'

export const PACKAGE_ROOT = path.resolve(import.meta.dir, '../..')

export const ORIGINAL_CONFIG_DIR = process.env.OPENCODE_CONFIG_DIR

export const ORIGINAL_HOMEDIR = os.homedir
