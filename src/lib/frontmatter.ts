import * as yaml from 'js-yaml'

export interface FrontmatterResult<T = Record<string, unknown>> {
  data: T
  body: string
  hadFrontmatter: boolean
  parseError: boolean
}

/**
 * Returns the raw YAML text between the opening and closing `---` delimiters,
 * or `null` when the content has no frontmatter block.
 *
 * Scope: flat top-level frontmatter only. Nested/indented mapping values are
 * returned verbatim as part of the block — callers that scan individual lines
 * (e.g. parse-safety checks) must skip indented lines themselves.
 *
 * The closing `---` must be a whole line, matching {@link parseFrontmatter}, which
 * shares this close rule (including end of input): a
 * value that merely contains or ends in `---` (`title: a---b`) cannot close the
 * block. Handles LF and CRLF line endings. The closing `---` does not need a
 * trailing newline (handles files that end immediately after the delimiter).
 */
export function extractFrontmatterBlock(content: string): string | null {
  // Group 1 is empty or ends in the line break before the closing `---`, so the
  // delimiter can only start at the beginning of a line. The `$` alternative
  // lets a file end right after it. The group is lazy (`??`) so the first valid
  // closing delimiter wins, including one right after the opener.
  const match = content.match(/^---\r?\n((?:[\s\S]*?\r?\n)??)---(?:\r?\n|$)/)
  if (!match) return null
  // Drop the line break that preceded the closing delimiter.
  return (match[1] ?? '').replace(/\r?\n$/, '')
}

/**
 * Parses YAML frontmatter from Markdown content.
 *
 * Uses js-yaml with CORE_SCHEMA (YAML 1.2 core tags only; no code-execution tags).
 * Supports all standard YAML keys including hyphenated ones (e.g., 'argument-hint').
 *
 * @param content - Markdown content with optional frontmatter
 * @returns Parsed frontmatter data, body content, and parsing status
 */
export function parseFrontmatter<T = Record<string, unknown>>(
  content: string,
): FrontmatterResult<T> {
  // The closing `---` must be a whole line. Group 1 is empty or ends in the
  // line break before it, so a value line that merely ends in `---` cannot
  // close the block, and empty frontmatter (`---\n---\n`) still matches. Like
  // {@link extractFrontmatterBlock}, the closing `---` may end the input, and
  // the lazy group (`??`) makes the first valid closing delimiter win.
  const frontmatterRegex =
    /^---\r?\n((?:[\s\S]*?\r?\n)??)---(?:\r?\n|$)([\s\S]*)$/
  const match = content.match(frontmatterRegex)

  if (!match) {
    return {
      data: {} as T,
      body: content,
      hadFrontmatter: false,
      parseError: false,
    }
  }

  const [, yamlContent = '', body = ''] = match

  try {
    // `load` throws on an empty or comment-only stream; `loadAll` returns no
    // documents there, which keeps empty frontmatter valid. A stream with more
    // than one document is still a parse error, as it was with `load`.
    const documents = yaml.loadAll(yamlContent, { schema: yaml.CORE_SCHEMA })
    if (documents.length > 1) throw new Error('expected a single document')
    const data = (documents[0] ?? {}) as T
    return { data, body, hadFrontmatter: true, parseError: false }
  } catch {
    return { data: {} as T, body, hadFrontmatter: true, parseError: true }
  }
}

export function formatFrontmatter(data: Record<string, unknown>): string {
  if (Object.keys(data).length === 0) {
    return ['---', '---'].join('\n')
  }

  const yamlContent = yaml
    .dump(data, {
      lineWidth: -1,
      noRefs: true,
    })
    .trimEnd()

  return ['---', yamlContent, '---'].join('\n')
}

/**
 * Removes YAML frontmatter from content and returns the body.
 * Convenience wrapper around parseFrontmatter.
 */
export function stripFrontmatter(content: string): string {
  const { body, hadFrontmatter } = parseFrontmatter(content)
  return hadFrontmatter ? body.trim() : content.trim()
}
