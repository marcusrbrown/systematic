/**
 * Checks for the committed part of the `ce:connect` evaluation: the leak scan.
 * Pure functions, so tests can feed them the committed files.
 */
import fs from 'node:fs'

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json }

interface LeakPattern {
  readonly label: string
  readonly pattern: RegExp
}

/** Shapes that never belong in a committed evaluation file: a home path, a scratch path, an org slug. */
export const BUILTIN_LEAK_PATTERNS: readonly LeakPattern[] = [
  { label: 'home path', pattern: /\/Users\/|\/home\/[a-z]/ },
  { label: 'scratch path', pattern: /systematic-scratch/ },
  { label: 'org slug', pattern: /\bfro-bot\// },
]

/**
 * Scans file contents for private terms (case-insensitive, literal) and, unless
 * switched off, the built-in shapes. Returns `file: term` for each hit.
 */
export function findLeaks(
  files: Readonly<Record<string, string>>,
  terms: readonly string[],
  options: { readonly builtin?: boolean } = {},
): string[] {
  const hits: string[] = []
  const wanted = terms.filter((term) => term !== '')
  for (const [file, content] of Object.entries(files)) {
    const lower = content.toLowerCase()
    for (const term of wanted) {
      if (lower.includes(term.toLowerCase())) hits.push(`${file}: ${term}`)
    }
    if (options.builtin === false) continue
    for (const { label, pattern } of BUILTIN_LEAK_PATTERNS) {
      if (pattern.test(content)) hits.push(`${file}: ${label}`)
    }
  }
  return hits
}

/** Reads one private term per line. An unset or unreadable file means no terms. */
export function readPrivateTerms(file: string | undefined): string[] {
  if (file === undefined || file === '') return []
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
  } catch {
    return []
  }
}
