import fs from 'node:fs'

import path from 'node:path'

export const REPO_ROOT = path.resolve(import.meta.dirname, '../..')

export function read(relativePath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relativePath), 'utf8')
}

/**
 * Slice from a heading to the next heading of the same or shallower level.
 * Lines inside a code fence are never headings, so a shell comment cannot end
 * the slice early.
 */
export function section(text: string, heading: string): string {
  const lines = text.split('\n')
  const index = lines.findIndex((line) => line.trim() === heading)
  if (index < 0) return ''
  const level = (lines[index]?.match(/^#+/) ?? [''])[0]?.length ?? 0
  const out: string[] = []
  let inFence = false
  for (let i = index + 1; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    if (line.trim().startsWith('```')) inFence = !inFence
    const next = inFence ? null : line.match(/^(#+)\s/)
    if (next && (next[1]?.length ?? 0) <= level) break
    out.push(line)
  }
  return out.join('\n')
}

/** The first fenced code block in a slice of markdown. */
export function firstFence(text: string): string {
  const match = text.match(/```[a-z]*\n([\s\S]*?)\n```/)
  return match?.[1] ?? ''
}

export const SKILL = read('skills/ce-review/SKILL.md')

export const REVIEWER_TEMPLATE = read(
  'skills/ce-review/references/subagent-template.md',
)

export const PIN_RAW = section(SKILL, '#### Pin the scope')

export const STAGE_6_RAW = section(SKILL, '### Stage 6: Synthesize and present')

export const PIN_SCRIPT = firstFence(PIN_RAW)

export const RECHECK_SCRIPT = firstFence(
  STAGE_6_RAW.slice(STAGE_6_RAW.indexOf('**Re-resolve the head.**')),
)
