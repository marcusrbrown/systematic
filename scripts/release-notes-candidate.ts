#!/usr/bin/env bun
/**
 * The release-notes candidate hand-off for the two-phase narration run in
 * `.github/workflows/fro-bot.yaml`. The agent job writes a candidate body; a
 * later job on a fresh runner checks it and edits the release. This script
 * holds the checks both sides share.
 *
 * Subcommands:
 *   stage --workspace <dir> --out <dir>
 *     Runs in the agent job after the agent step. Checks that
 *     `.context/release-notes/candidate.md` under the workspace is a regular,
 *     non-empty file under the size cap with no symlink anywhere on its path,
 *     then copies it to `<out>/release-notes-candidate.md`. Only that copy is
 *     uploaded: `.context/` is a hidden path, which upload-artifact skips.
 *
 *   narrated --tag <vX.Y.Z> --repo <owner/name>
 *     Runs in the apply job. Reads the release body with `gh` and writes
 *     `narrated=true|false` to GITHUB_OUTPUT: a body that starts with the
 *     narrative marker is already narrated, and the apply job stops there.
 *   validate --candidate <file> --repo <owner/name> [--tag <vX.Y.Z>]
 *     Runs in the apply job, before the credential step. Checks the downloaded
 *     candidate against the release-notes-narrative skill's render contract
 *     (Step 11 preflight plus the Render Contract section) and adds the checks
 *     an untrusted body needs: size cap, no control or bidi characters, no raw
 *     HTML and no @mention outside code. Rules are listed on `ValidateRule`.
 *   apply --candidate <file> --tag <vX.Y.Z> --repo <owner/name>
 *     The only subcommand that writes. Validates again, edits the release with
 *     `gh release edit --notes-file` on a private copy of the validated text
 *     (never the candidate path), re-reads the body and requires it to
 *     equal the candidate after normalizing line endings and trailing
 *     whitespace. One edit, never a second; a mismatch is reported, not undone.
 *
 * `stage` never fails the agent job. A missing or rejected candidate sets
 * `exists=false` with the reason; the apply job decides what that means. Every
 * message of every subcommand names a rule or phase only and never echoes
 * candidate or release-body content.
 *
 * Environment:
 *   GITHUB_OUTPUT   when set, `stage` appends `exists`, `reason` (rejections)
 *                   and `path` (on success), and `narrated` appends `narrated`
 *   GH_TOKEN        read by `gh` in `narrated` and `apply`
 *   GH_BIN          the `gh` program to run (default `gh`); for tests
 *
 * Exit codes:
 *   0  the subcommand finished (`stage`: whether or not a candidate was
 *      staged; `validate`: the candidate is valid; `apply`: the edit landed and
 *      the body matches)
 *   1  `validate`, `apply` or `narrated` refused or failed; the message names
 *      the rule (`candidate-invalid: <rule>`, `edit-failed`, `verify-failed`,
 *      `verify-mismatch`, `narrated-check-failed`) or, when `gh` was refused
 *      for authentication or permission (HTTP 401 or 403, bad credentials), the
 *      fixed code `auth-failed`, which the dispatcher treats as a security-class
 *      failure
 *   2  bad usage
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/**
 * The largest candidate, in characters (UTF-16 code units, as `String#length`
 * counts them). Matches fro-bot/agent; `validate` reuses it.
 */
export const MAX_CANDIDATE_CHARS = 20_000

/**
 * The first line of a narrated release body. Three files carry this literal and
 * a test pins them together: this one, `scripts/dispatch-release-notes.sh`
 * (`NARRATIVE_MARKER`) and `docs/scripts/generate-release-notes.ts`.
 */
export const NARRATIVE_MARKER = "## What's new"

/** Where the agent writes the candidate, relative to the workspace root. */
export const CANDIDATE_RELATIVE_PATH = '.context/release-notes/candidate.md'

/** The name of the one file the agent job uploads. */
export const STAGED_FILE_NAME = 'release-notes-candidate.md'

/** Why a candidate was not staged. `absent` is not a rejection. */
export type StageRule =
  | 'absent'
  | 'symlink'
  | 'not-a-regular-file'
  | 'outside-workspace'
  | 'empty'
  | 'oversize'
  | 'unreadable'

export type StageResult =
  | { readonly exists: true; readonly path: string }
  | { readonly exists: false; readonly rule: StageRule }

export interface StageOptions {
  readonly workspace: string
  readonly outDir: string
}

/**
 * UTF-8 takes at most 4 bytes per character, so a file larger than this
 * cannot fit the cap and need not be read to say so.
 */
const MAX_CANDIDATE_BYTES = MAX_CANDIDATE_CHARS * 4

function isErrnoException(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error
}

/**
 * Open a file for reading without following a link in its last component.
 * A symlink fails with ELOOP (EMLINK on some BSDs). `O_NONBLOCK` keeps the
 * open from hanging on a FIFO: with no `lstat` first, a FIFO reaches the open,
 * and `fstat` on the descriptor then rejects it as not a regular file. It has
 * no effect on a regular file.
 */
function openNoFollow(file: string): number {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants
  return fs.openSync(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK)
}

function isSymlinkOpenError(error: unknown): boolean {
  return (
    isErrnoException(error) &&
    (error.code === 'ELOOP' || error.code === 'EMLINK')
  )
}

/**
 * Read from an open descriptor, at most `MAX_CANDIDATE_BYTES + 1` bytes. One
 * byte more than the cap is enough to say "too large" even when the file grew
 * after `fstat`: callers reject a result longer than `MAX_CANDIDATE_BYTES`.
 */
export function readCandidateBytes(fd: number): Buffer {
  const limit = MAX_CANDIDATE_BYTES + 1
  const buffer = Buffer.alloc(limit)
  let total = 0
  while (total < limit) {
    const read = fs.readSync(fd, buffer, total, limit - total, null)
    if (read === 0) break
    total += read
  }
  return buffer.subarray(0, total)
}

type ComponentCheck = StageRule | 'ok'

/**
 * Check each component of the candidate path from the workspace root down with
 * `lstat`, so a link is caught wherever it sits. The workspace root itself is
 * not checked: the runner decides where it lives.
 */
function checkPathComponents(workspace: string): ComponentCheck {
  const parts = CANDIDATE_RELATIVE_PATH.split('/')
  let current = workspace
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part)
    let stat: fs.Stats
    try {
      stat = fs.lstatSync(current)
    } catch (error) {
      return isErrnoException(error) && error.code === 'ENOENT'
        ? 'absent'
        : 'unreadable'
    }
    if (stat.isSymbolicLink()) return 'symlink'
    const isLast = index === parts.length - 1
    if (isLast ? !stat.isFile() : !stat.isDirectory()) {
      return 'not-a-regular-file'
    }
  }
  return 'ok'
}

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return (
    relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  )
}

/**
 * Check the candidate and copy it to `<outDir>/release-notes-candidate.md`.
 * Resolves with the outcome; a rejected candidate is not an error here.
 */
export async function stageCandidate(
  options: StageOptions,
): Promise<StageResult> {
  const { workspace, outDir } = options
  const destination = path.join(outDir, STAGED_FILE_NAME)
  // A stale copy from an earlier call must never outlive a rejection.
  fs.rmSync(destination, { force: true })

  const reject = (rule: StageRule): StageResult => ({ exists: false, rule })

  const components = checkPathComponents(workspace)
  if (components !== 'ok') return reject(components)

  const source = path.join(workspace, CANDIDATE_RELATIVE_PATH)
  let content: Buffer
  let fd: number | undefined
  try {
    // Defense in depth: with no link on the path, the real path is the lexical
    // one, but containment is what the artifact relies on, so it is checked.
    const realSource = fs.realpathSync(source)
    if (!isInside(fs.realpathSync(workspace), realSource)) {
      return reject('outside-workspace')
    }
    // One descriptor from here on: every check below runs on the file that is
    // read. `O_NOFOLLOW` makes a link swapped in for the last component fail the
    // open, and `checkPathComponents` has already ruled out a link above it.
    fd = openNoFollow(realSource)
    const opened = fs.fstatSync(fd)
    if (!opened.isFile()) return reject('not-a-regular-file')
    if (opened.size > MAX_CANDIDATE_BYTES) return reject('oversize')
    content = readCandidateBytes(fd)
  } catch (error) {
    return reject(isSymlinkOpenError(error) ? 'symlink' : 'unreadable')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }

  if (content.length > MAX_CANDIDATE_BYTES) return reject('oversize')
  if (content.length === 0) return reject('empty')
  // `ignoreBOM` keeps a leading U+FEFF in the count; `validate` rejects it.
  if (
    new TextDecoder('utf-8', { ignoreBOM: true }).decode(content).length >
    MAX_CANDIDATE_CHARS
  ) {
    return reject('oversize')
  }

  // Write the bytes that were checked, not a second read of the source.
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(destination, content)
  return { exists: true, path: destination }
}

// ---------------------------------------------------------------------------
// validate
// ---------------------------------------------------------------------------

/**
 * Why a candidate was rejected. Every value is a rule name: the log never
 * carries candidate content.
 *
 * Structural and content rules run on the text with fenced blocks and inline
 * code spans blanked, so a heading, tag or mention inside code does not count.
 * Control and bidi characters are checked everywhere, code included.
 */
export type ValidateRule =
  // The file, before its text is looked at.
  | 'unreadable'
  | 'symlink'
  | 'not-a-regular-file'
  | 'unexpected-files'
  | 'invalid-utf8'
  // The text.
  | 'empty'
  | 'oversize'
  | 'control-characters'
  | 'marker-not-first'
  | 'unbalanced-fence'
  | 'raw-html'
  | 'mention'
  | 'empty-heading'
  | 'unknown-heading'
  | 'no-bucket'
  | 'compare-missing'

export type ValidateResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly rule: ValidateRule }

export interface ValidateOptions {
  /** `owner/name`: the repository the Compare link must point into. */
  readonly repo: string
  /** When set, the Compare link must end at this tag. */
  readonly tag?: string | undefined
}

/**
 * Control characters other than tab, newline and carriage return, C1 controls
 * (U+009B is CSI), and the invisible and bidi formatting characters that can
 * spoof rendering or hide text from a reviewer. Ported from fro-bot/agent's
 * `CONTROL_CHARACTERS_PATTERN`, with NUL, C1, U+061C and the bidi isolates
 * (U+2066-U+2069) added.
 */
const CONTROL_CHARACTERS_PATTERN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/

/** A fence line that is still visible after code is blanked: it never paired. */
const UNPAIRED_FENCE_PATTERN = /^ {0,3}(?:`{3,}(?![^\n]*`)|~{3,})/m

/**
 * Any `<` that opens a tag, closing tag, comment, declaration or processing
 * instruction. Wider than a tag grammar on purpose: GitHub sanitizes HTML, but
 * nothing the agent writes needs it, and a body that cannot be told from markup
 * is better rejected.
 */
const RAW_HTML_PATTERN = /<(?:\/?[A-Za-z]|[!?])/

/**
 * `@login` or `@scope/name`, where the `@` follows the start of a line or
 * anything but a word character, `/` (a URL path such as `medium.com/@user`)
 * or another `@`. An address such as `me@example.com` has a word character
 * before the `@`, so it never matches.
 */
const MENTION_PATTERN =
  /(?<![\w/@])@[A-Za-z0-9][A-Za-z0-9-]{0,38}(?:\/[A-Za-z0-9_.-]+)?/

const HEADING_PATTERN = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/

const COMPARE_HEADING = 'Compare'

/**
 * The bucket headings of the release-notes-narrative skill's Bucket Map
 * (mirrored from `.releaserc.yaml`). A body needs at least one of them, or the
 * dependency-only section, unless it is the zero-commit shape. If the preset
 * config or the skill's map changes, change this list in the same PR.
 */
const BUCKET_HEADINGS: ReadonlySet<string> = new Set([
  'Features',
  'Bug Fixes',
  'Build System',
  'Documentation',
  'Tests',
  'Continuous Integration',
  'Styles',
  'Code Refactoring',
  'Performance Improvements',
  'Reverts',
  'Miscellaneous Chores',
])

/**
 * Step 8's tail section. A release made only of dependency-update commits
 * (a Renovate-only `fix(deps)` patch) renders as this section plus Compare, so
 * it counts in place of a bucket.
 */
const DEPENDENCY_ONLY_HEADING = 'Also in this release'

/**
 * The other level-three headings the skill defines: Step 7's breaking-change
 * section, Step 8's tail section and Step 9's Compare link. All are allowed.
 * Only the tail section can stand in for a bucket; `Breaking Changes` and
 * `Compare` never do.
 */
const SPECIAL_HEADINGS: ReadonlySet<string> = new Set([
  'Breaking Changes',
  DEPENDENCY_ONLY_HEADING,
  COMPARE_HEADING,
])

/**
 * Step 8's zero-commit note: "a note that no commits were found in the range".
 * The skill gives no exact wording, so the check is the sentence's core.
 */
const ZERO_COMMIT_NOTE_PATTERN = /\bno commits (?:were )?found\b/i

function escapeRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
}

interface Fence {
  readonly character: '`' | '~'
  readonly length: number
}

function isLineStart(text: string, position: number): boolean {
  return position === 0 || text[position - 1] === '\n'
}

/** The fence a line opens at `position`, if any. */
function fenceAt(text: string, position: number): Fence | null {
  if (!isLineStart(text, position)) return null

  // GFM: a fence may be indented by at most three spaces; four makes an
  // indented code block, whose content stays live markdown.
  let cursor = position
  while (cursor < text.length && text[cursor] === ' ' && cursor - position < 3)
    cursor += 1
  const character = text[cursor]
  if (character !== '`' && character !== '~') return null

  let length = 0
  while (text[cursor + length] === character) length += 1
  if (length < 3) return null

  // CommonMark: a backtick fence's info string may not contain a backtick.
  // Treating "```js`" as a fence would blank text GitHub renders as markup.
  if (character === '`') {
    const lineEnd = text.indexOf('\n', cursor + length)
    const infoString = text.slice(
      cursor + length,
      lineEnd === -1 ? text.length : lineEnd,
    )
    if (infoString.includes('`')) return null
  }

  return { character, length }
}

function closingFenceAt(text: string, position: number, fence: Fence): boolean {
  if (!isLineStart(text, position)) return false

  let cursor = position
  while (cursor < text.length && text[cursor] === ' ' && cursor - position < 3)
    cursor += 1
  let length = 0
  while (text[cursor + length] === fence.character) length += 1
  if (length < fence.length) return false

  cursor += length
  while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1
  return text[cursor] === '\n' || cursor === text.length
}

/**
 * Replace well-formed fenced blocks and inline code spans with `fill`,
 * keeping newlines, so line structure survives. Anything that cannot be paired
 * stays visible: an unclosed fence or span is never treated as code, which is
 * the fail-closed direction for the checks that read the result. Ported from
 * fro-bot/agent's `stripCodeSpans` (the `fill` parameter is new: `' '` hides
 * code from the content checks, a visible character lets a heading whose body
 * is a code block still count as non-empty).
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a near-verbatim port; its shape is kept so a fix upstream ports back
export function stripCodeSpans(text: string, fill = ' '): string {
  const output: string[] = []
  let index = 0

  const blanked = (value: string): string => value.replaceAll(/[^\n]/g, fill)

  while (index < text.length) {
    const fence = fenceAt(text, index)
    if (fence !== null) {
      let closing = index + 1
      while (closing < text.length && !closingFenceAt(text, closing, fence))
        closing += 1
      if (closing < text.length) {
        let end = text.indexOf('\n', closing)
        end = end === -1 ? text.length : end + 1
        output.push(blanked(text.slice(index, end)))
        index = end
        continue
      }
    }

    const character = text[index]
    // GFM: a backslash before a backtick or another backslash makes that
    // character literal. An escaped backtick neither opens nor closes a span,
    // and an escaped backslash leaves the backtick after it live. Both
    // characters stay visible. Inside a span the closing search below reads the
    // raw text instead, as in GFM, where escapes do not apply in code.
    if (
      character === '\\' &&
      (text[index + 1] === '`' || text[index + 1] === '\\')
    ) {
      output.push(character, text[index + 1] ?? '')
      index += 2
      continue
    }
    if (character === '`') {
      let length = 1
      while (text[index + length] === '`') length += 1
      // Inline spans stay on one line: a line-starting HTML tag interrupts the
      // paragraph per CommonMark, so a span crossing a newline could blank
      // live markup. Scanning less is the fail-closed direction.
      const lineEnd = text.indexOf('\n', index + length)
      const searchLimit = lineEnd === -1 ? text.length : lineEnd
      let closing = text.indexOf('`'.repeat(length), index + length)
      while (closing !== -1 && closing < searchLimit) {
        let runLength = 0
        while (text[closing + runLength] === '`') runLength += 1
        const startsRun = closing === 0 || text[closing - 1] !== '`'
        if (runLength === length && startsRun) break
        closing = text.indexOf('`'.repeat(length), closing + 1)
      }
      if (closing !== -1 && closing < searchLimit) {
        const end = closing + length
        output.push(blanked(text.slice(index, end)))
        index = end
        continue
      }
    }

    output.push(character ?? '')
    index += 1
  }

  return output.join('')
}

interface Heading {
  readonly line: number
  readonly level: number
  readonly text: string
}

function parseHeadings(lines: readonly string[]): Heading[] {
  const headings: Heading[] = []
  for (const [line, content] of lines.entries()) {
    const match = HEADING_PATTERN.exec(content)
    if (!match) continue
    headings.push({
      line,
      level: match[1]?.length ?? 0,
      text: (match[2] ?? '').replace(/[ \t]+#+$/, '').trim(),
    })
  }
  return headings
}

/** The lines below a heading, up to the next heading of the same or a higher level. */
function sectionLines(
  lines: readonly string[],
  headings: readonly Heading[],
  heading: Heading,
): string[] {
  const next = headings.find(
    (candidate) =>
      candidate.line > heading.line && candidate.level <= heading.level,
  )
  return lines.slice(heading.line + 1, next ? next.line : lines.length)
}

function hasContent(
  lines: readonly string[],
  headingLines: ReadonlySet<number>,
  offset: number,
): boolean {
  return lines.some(
    (content, index) =>
      content.trim() !== '' && !headingLines.has(offset + index),
  )
}

/**
 * Any unquoted `@login` or `@scope/name` outside code. A scoped form can be a
 * team mention in any organization, so a scoped package name must sit in a
 * code span (`@types/node`), which `stripCodeSpans` has already blanked.
 */
function hasMention(stripped: string): boolean {
  return MENTION_PATTERN.test(stripped)
}

function compareLinkPresent(
  section: string,
  options: ValidateOptions,
): boolean {
  const [owner = '', name = ''] = options.repo.split('/')
  const pattern = new RegExp(
    String.raw`\[[^\]\n]*\]\(https://github\.com/${escapeRegExp(owner)}/${escapeRegExp(name)}/compare/([\w.-]+)\.\.\.([\w.-]+)\)`,
    'gi',
  )
  for (const match of section.matchAll(pattern)) {
    if (options.tag === undefined || match[2] === options.tag) return true
  }
  return false
}

type TextCheck = ValidateRule | 'ok'

/** Size, hidden characters, marker, fences, raw HTML and mentions. */
function checkContent(
  candidate: string,
  text: string,
  repo: string,
): TextCheck {
  if (candidate.trim().length === 0) return 'empty'
  if (candidate.length > MAX_CANDIDATE_CHARS) return 'oversize'
  if (CONTROL_CHARACTERS_PATTERN.test(candidate)) return 'control-characters'
  // The release body must start with the marker (the dispatcher re-reads it
  // that way), so a blank line or any other text before it is a rejection.
  if (text.split('\n', 1)[0] !== NARRATIVE_MARKER) return 'marker-not-first'

  const hidden = stripCodeSpans(text)
  if (UNPAIRED_FENCE_PATTERN.test(hidden)) return 'unbalanced-fence'
  if (RAW_HTML_PATTERN.test(hidden)) return 'raw-html'
  if (hasMention(hidden)) return 'mention'
  return 'ok'
}

/** Headings: none empty, a bucket (or the zero-commit note), a Compare link. */
function checkStructure(text: string, options: ValidateOptions): TextCheck {
  // Structure reads the text with code masked by a visible character, so a
  // heading holding only a code block still has content.
  const lines = stripCodeSpans(text, 'x').split('\n')
  const headings = parseHeadings(lines)
  const headingLines = new Set(headings.map((heading) => heading.line))

  // The skill's preflight reads "no content below it before the next heading".
  // `## What's new` is always followed by a `###` bucket, so a heading counts
  // as empty only when its whole section, subsections included, holds no text.
  for (const heading of headings) {
    const section = sectionLines(lines, headings, heading)
    if (!hasContent(section, headingLines, heading.line + 1)) {
      return 'empty-heading'
    }
  }

  // Level-three headings come from the skill and nothing else: a bucket from
  // its map or one of its special sections.
  const sections = headings.filter((heading) => heading.level === 3)
  if (
    sections.some(
      (heading) =>
        !BUCKET_HEADINGS.has(heading.text) &&
        !SPECIAL_HEADINGS.has(heading.text),
    )
  ) {
    return 'unknown-heading'
  }

  const hasBucket = sections.some(
    (heading) =>
      BUCKET_HEADINGS.has(heading.text) ||
      heading.text === DEPENDENCY_ONLY_HEADING,
  )
  if (!hasBucket) {
    // The skill's zero-commit shape: the note under the marker, then Compare.
    // Any other intro is not a substitute for a bucket.
    const first = headings.find((heading) => heading.line > 0)
    const intro = lines.slice(1, first ? first.line : lines.length).join('\n')
    if (!ZERO_COMMIT_NOTE_PATTERN.test(intro)) return 'no-bucket'
  }

  const linked = sections
    .filter((heading) => heading.text === COMPARE_HEADING)
    .map((heading) => sectionLines(lines, headings, heading).join('\n'))
    .some((section) => compareLinkPresent(section, options))
  return linked ? 'ok' : 'compare-missing'
}

/** Check candidate text against the render contract and the untrusted-body rules. */
export function validateCandidateText(
  candidate: string,
  options: ValidateOptions,
): ValidateResult {
  // Line endings are normalized for structure only; the bytes are untouched.
  const text = candidate.replaceAll(/\r\n?/g, '\n')
  const content = checkContent(candidate, text, options.repo)
  const rule = content === 'ok' ? checkStructure(text, options) : content
  return rule === 'ok' ? { ok: true } : { ok: false, rule }
}

type CandidateRead =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly rule: ValidateRule }

/**
 * Read the candidate with the checks that need the file: a regular file, no
 * link, nothing else in its directory, small enough to hold the cap, UTF-8.
 */
function readCandidate(file: string): CandidateRead {
  const reject = (rule: ValidateRule): CandidateRead => ({ ok: false, rule })
  let fd: number | undefined
  try {
    // One descriptor: every check runs on the file that is read. A symlink
    // fails the open, so no separate `lstat` is needed.
    fd = openNoFollow(file)
    const stat = fs.fstatSync(fd)
    if (!stat.isFile()) return reject('not-a-regular-file')

    const siblings = fs.readdirSync(path.dirname(file))
    if (siblings.length !== 1 || siblings[0] !== path.basename(file)) {
      return reject('unexpected-files')
    }
    if (stat.size > MAX_CANDIDATE_BYTES) return reject('oversize')
    const bytes = readCandidateBytes(fd)
    if (bytes.length > MAX_CANDIDATE_BYTES) return reject('oversize')
    return {
      ok: true,
      // `ignoreBOM` keeps a leading U+FEFF in the text, so the control-character
      // rule sees it; the default would strip it and let `apply` publish bytes
      // that were never validated.
      text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
        bytes,
      ),
    }
  } catch (error) {
    if (isSymlinkOpenError(error)) return reject('symlink')
    return reject(error instanceof TypeError ? 'invalid-utf8' : 'unreadable')
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** Read the candidate file and check it. */
export function validateCandidateFile(
  file: string,
  options: ValidateOptions,
): ValidateResult {
  const read = readCandidate(file)
  if (!read.ok) return read
  return validateCandidateText(read.text, options)
}

// ---------------------------------------------------------------------------
// gh, apply and narrated
// ---------------------------------------------------------------------------

export type Env = Readonly<Record<string, string | undefined>>

export interface GhResult {
  readonly status: number
  readonly stdout: string
  /** Read only to classify a failure; never logged or echoed. */
  readonly stderr?: string | undefined
}

/**
 * Runs `gh` with the given arguments and environment. Injected so tests never
 * start a process; the default runs `GH_BIN` (or `gh`). Standard error comes
 * back for classification only: it may carry text we did not write, so it never
 * reaches the log.
 */
export type GhRunner = (args: readonly string[], env: Env) => GhResult

export interface CliDeps {
  readonly gh?: GhRunner
}

const runGh: GhRunner = (args, env) => {
  const childEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) childEnv[key] = value
  }
  const result = spawnSync(env.GH_BIN || 'gh', [...args], {
    env: childEnv,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 8 * 1024 * 1024,
  })
  return {
    status: result.status ?? 127,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  }
}

/**
 * What `gh` prints for a rejected credential or a missing permission: HTTP 401
 * or 403, a bad token, or a token that cannot reach the resource. Matched on
 * standard error, which is read here and nowhere else.
 */
const AUTH_FAILURE_PATTERN =
  /HTTP 40[13]\b|Bad credentials|Resource not accessible/i

function isAuthFailure(result: GhResult): boolean {
  return AUTH_FAILURE_PATTERN.test(result.stderr ?? '')
}

/**
 * Line endings, trailing whitespace on each line and trailing newlines are the
 * only differences `apply` forgives between the candidate and the re-read body:
 * GitHub and `gh` are free to change them.
 */
function normalizeBody(text: string): string {
  return text
    .replaceAll(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n+$/, '')
}

type BodyRead =
  | { readonly ok: true; readonly body: string }
  | { readonly ok: false; readonly authFailed: boolean }

function readReleaseBody(
  gh: GhRunner,
  env: Env,
  tag: string,
  repo: string,
): BodyRead {
  const result = gh(
    ['release', 'view', tag, '-R', repo, '--json', 'body', '-q', '.body'],
    env,
  )
  return result.status === 0
    ? { ok: true, body: result.stdout }
    : { ok: false, authFailed: isAuthFailure(result) }
}

/**
 * The code for a failed `gh` call: `auth-failed` when `gh` was refused, else
 * the phase's own code. Fixed strings only, so nothing `gh` printed reaches a
 * workflow command, and the dispatcher keys its exit-1 class on `auth-failed`.
 */
const AUTH_FAILED = 'auth-failed'

function failure(message: string): CliResult {
  return { exitCode: 1, stdout: `::error::${message}\n`, stderr: '' }
}

function invalidCandidate(rule: ValidateRule): CliResult {
  return failure(`candidate-invalid: ${rule}`)
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

export interface CliResult {
  readonly exitCode: number
  readonly stdout: string
  readonly stderr: string
}

const USAGE = [
  'Usage: bun scripts/release-notes-candidate.ts <subcommand> [options]',
  '',
  'Subcommands:',
  '  stage --workspace <dir> --out <dir>   check and copy the candidate for upload',
  '  narrated --tag <vX.Y.Z> --repo <owner/name>',
  '                                        write narrated=true|false for the release',
  '  validate --candidate <file> --repo <owner/name> [--tag <vX.Y.Z>]',
  '                                        check the candidate against the render contract',
  '  apply --candidate <file> --tag <vX.Y.Z> --repo <owner/name>',
  '                                        validate, edit the release and verify the body',
  '',
].join('\n')

function usageError(message: string): CliResult {
  return { exitCode: 2, stdout: '', stderr: `${message}\n${USAGE}` }
}

const TAG_PATTERN = /^v\d+\.\d+\.\d+$/
const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/

/**
 * Parse `--flag value` pairs in any order. Every `required` flag must appear
 * exactly once, an `optional` flag at most once, and nothing else is allowed.
 */
function parseFlags(
  args: readonly string[],
  required: readonly string[],
  optional: readonly string[] = [],
): Map<string, string> | undefined {
  if (args.length % 2 !== 0) return undefined
  const allowed = new Set([...required, ...optional])
  const values = new Map<string, string>()
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index]
    const value = args[index + 1]
    if (flag === undefined || value === undefined) return undefined
    if (!allowed.has(flag) || values.has(flag) || value === '') return undefined
    values.set(flag, value)
  }
  return required.every((flag) => values.has(flag)) ? values : undefined
}

/** Parse exactly `--workspace <dir> --out <dir>`, in either order. */
function parseStageArgs(args: readonly string[]): StageOptions | undefined {
  const values = parseFlags(args, ['--workspace', '--out'])
  const workspace = values?.get('--workspace')
  const outDir = values?.get('--out')
  if (!workspace || !outDir) return undefined
  return { workspace, outDir }
}

function appendGithubOutput(env: Env, lines: readonly string[]): void {
  const file = env.GITHUB_OUTPUT
  if (!file) return
  fs.appendFileSync(file, `${lines.join('\n')}\n`)
}

async function runStage(args: readonly string[], env: Env): Promise<CliResult> {
  const options = parseStageArgs(args)
  if (!options) return usageError('stage needs --workspace and --out.')

  const result = await stageCandidate(options)
  if (result.exists) {
    appendGithubOutput(env, ['exists=true', `path=${result.path}`])
    return {
      exitCode: 0,
      stdout: `Staged the release-notes candidate.\n`,
      stderr: '',
    }
  }

  appendGithubOutput(env, ['exists=false', `reason=${result.rule}`])
  if (result.rule === 'absent') {
    return {
      exitCode: 0,
      stdout: 'No release-notes candidate was written.\n',
      stderr: '',
    }
  }
  return {
    exitCode: 0,
    stdout: `::warning::The release-notes candidate was not staged (rule: ${result.rule}).\n`,
    stderr: '',
  }
}

/** `tag` and `repo` shapes shared by every subcommand that names a release. */
function checkReleaseFlags(
  tag: string | undefined,
  repo: string | undefined,
): string | undefined {
  if (tag !== undefined && !TAG_PATTERN.test(tag)) {
    return 'The tag must look like vX.Y.Z.'
  }
  if (repo !== undefined && !REPO_PATTERN.test(repo)) {
    return 'The repository must look like owner/name.'
  }
  return undefined
}

function runNarrated(
  args: readonly string[],
  env: Env,
  gh: GhRunner,
): CliResult {
  const values = parseFlags(args, ['--tag', '--repo'])
  const tag = values?.get('--tag')
  const repo = values?.get('--repo')
  if (!tag || !repo) return usageError('narrated needs --tag and --repo.')
  const problem = checkReleaseFlags(tag, repo)
  if (problem) return usageError(problem)

  const read = readReleaseBody(gh, env, tag, repo)
  if (!read.ok) {
    return failure(read.authFailed ? AUTH_FAILED : 'narrated-check-failed')
  }

  const narrated = read.body.startsWith(NARRATIVE_MARKER)
  appendGithubOutput(env, [`narrated=${narrated}`])
  return {
    exitCode: 0,
    stdout: narrated
      ? `${tag} is already narrated; nothing to apply.\n`
      : `${tag} is not narrated yet.\n`,
    stderr: '',
  }
}

function runValidate(args: readonly string[]): CliResult {
  const values = parseFlags(args, ['--candidate', '--repo'], ['--tag'])
  const candidate = values?.get('--candidate')
  const repo = values?.get('--repo')
  const tag = values?.get('--tag')
  if (!candidate || !repo) {
    return usageError('validate needs --candidate and --repo.')
  }
  const problem = checkReleaseFlags(tag, repo)
  if (problem) return usageError(problem)

  const result = validateCandidateFile(candidate, { repo, tag })
  if (!result.ok) return invalidCandidate(result.rule)
  return {
    exitCode: 0,
    stdout: 'The release-notes candidate is valid.\n',
    stderr: '',
  }
}

/**
 * Run `gh release edit` with the given text as the notes. The text goes to a
 * private temporary file (mode 0600, in a fresh directory) that is removed
 * afterwards; the bytes are the UTF-8 encoding of the validated string.
 */
function editReleaseNotes(
  gh: GhRunner,
  env: Env,
  tag: string,
  repo: string,
  text: string,
): GhResult {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'release-notes-apply-'))
  try {
    const notesFile = path.join(dir, STAGED_FILE_NAME)
    fs.writeFileSync(notesFile, text, { encoding: 'utf8', mode: 0o600 })
    return gh(
      ['release', 'edit', tag, '-R', repo, '--notes-file', notesFile],
      env,
    )
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

function runApply(args: readonly string[], env: Env, gh: GhRunner): CliResult {
  const values = parseFlags(args, ['--candidate', '--tag', '--repo'])
  const candidate = values?.get('--candidate')
  const tag = values?.get('--tag')
  const repo = values?.get('--repo')
  if (!candidate || !tag || !repo) {
    return usageError('apply needs --candidate, --tag and --repo.')
  }
  const problem = checkReleaseFlags(tag, repo)
  if (problem) return usageError(problem)

  // The credential step re-checks what the step before it checked: nothing
  // reaches `gh release edit` without a valid candidate.
  const read = readCandidate(candidate)
  if (!read.ok) return invalidCandidate(read.rule)
  const checked = validateCandidateText(read.text, { repo, tag })
  if (!checked.ok) return invalidCandidate(checked.rule)

  // Publish the text that was just validated, not the path: `gh` would read
  // the file a second time, and the file can change between the two reads.
  const edit = editReleaseNotes(gh, env, tag, repo, read.text)
  if (edit.status !== 0) {
    return failure(isAuthFailure(edit) ? AUTH_FAILED : 'edit-failed')
  }

  const published = readReleaseBody(gh, env, tag, repo)
  if (!published.ok) {
    return failure(published.authFailed ? AUTH_FAILED : 'verify-failed')
  }
  if (normalizeBody(published.body) !== normalizeBody(read.text)) {
    return failure(
      'verify-mismatch: the edit landed but the release body differs from the candidate. Reset the body to the committed CHANGELOG entry, then dispatch Release Notes for the tag.',
    )
  }
  return {
    exitCode: 0,
    stdout: `Applied the release-notes candidate to ${tag}.\n`,
    stderr: '',
  }
}

export async function runCli(
  argv: readonly string[],
  env: Env,
  deps: CliDeps = {},
): Promise<CliResult> {
  const gh = deps.gh ?? runGh
  const [subcommand, ...rest] = argv
  switch (subcommand) {
    case 'stage':
      return runStage(rest, env)
    case 'narrated':
      return runNarrated(rest, env, gh)
    case 'validate':
      return runValidate(rest)
    case 'apply':
      return runApply(rest, env, gh)
    default:
      return usageError(
        subcommand === undefined
          ? 'A subcommand is required.'
          : `Unknown subcommand: ${subcommand.slice(0, 40)}`,
      )
  }
}

if (import.meta.main) {
  const result = await runCli(process.argv.slice(2), process.env)
  if (result.stdout) process.stdout.write(result.stdout)
  if (result.stderr) process.stderr.write(result.stderr)
  process.exitCode = result.exitCode
}
