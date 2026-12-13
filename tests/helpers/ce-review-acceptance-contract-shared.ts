import fs from 'node:fs'

import path from 'node:path'

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

export function read(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}

export function fencedBlocks(text: string): string[] {
  const blocks: string[] = []
  let current: string[] | undefined
  for (const line of text.split('\n')) {
    if (line.startsWith('```')) {
      if (current === undefined) {
        current = []
      } else {
        blocks.push(current.join('\n'))
        current = undefined
      }
      continue
    }
    current?.push(line)
  }
  return blocks
}

export const PIPELINE = read(
  'skills/ce-review/references/pipeline-invocation.md',
)

// `screen` replaced the standalone `return` invocation as the skill-level raw
// return admission call (U6); its full block, including the fresh-delimiter
// heredoc, now lives in the shared pipeline-invocation reference rather than
// being duplicated at every call site.
export const rawValidatorBlock = fencedBlocks(PIPELINE).find((block) =>
  block.includes('validate-review.mjs" screen'),
)
