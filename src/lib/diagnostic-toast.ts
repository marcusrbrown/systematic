/**
 * The words of a diagnostic toast, shared by the OpenCode v1 server sink and
 * the v2 TUI part, so both hosts say the same thing. Imports nothing from a
 * host.
 */
import fs from 'node:fs'
import path from 'node:path'

/** The longest diagnostic text a toast shows, before the pointer. */
export const TOAST_TEXT_LIMIT = 200
export const TOAST_TITLE = 'Systematic'
/** How long every toast is asked to stay, and so how far apart they are sent. */
export const TOAST_MS = 8_000
/**
 * A sentence that starts `See <http(s) URL>`, with any words after the URL. A
 * toast cannot be clicked and is short; the line and the log keep the URL.
 */
const SEE_URL_SENTENCE =
  /(?<=^\s*|[.!?]\s+)See\s+https?:\/\/\S*[^\s.,;:!?)\]](?:\s+(?:[^.!?]|[.!?](?!\s|$))*)?[.!?]?(?=\s|$)/g
/**
 * Where a path can start: at the start of the text, or after whitespace, a
 * quote, a backtick, an opening bracket, `=`, `:`, `,` or `;`.
 */
const PATH_START = `(?<=^|[\\s'"\`([{<=:,;])`

export interface ToastBody {
  readonly title: string
  readonly message: string
  readonly variant: 'warning' | 'error'
  readonly duration: number
}

export interface ToastRoots {
  readonly homeDir: string
  readonly directory: string
}

/** One problem waiting for a toast. */
export interface WaitingToast {
  /** A feature stopped working, which is worse than a problem to fix. */
  readonly stopped: boolean
  /** The diagnostic's toast text, from {@link toastText}. */
  readonly text: string
}

/** A directory as given and by real path, since a line may hold either. */
function spellings(directory: string): string[] {
  const resolved = path.resolve(directory)
  try {
    return [...new Set([resolved, fs.realpathSync(resolved)])]
  } catch {
    return [resolved]
  }
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Write the project directory as `.` and the home directory as `~`. */
function abbreviate(text: string, roots: ToastRoots): string {
  const replacements = [
    ...spellings(roots.homeDir).map((root) => [root, '~'] as const),
    ...spellings(roots.directory).map((root) => [root, '.'] as const),
  ].sort(([a], [b]) => b.length - a.length)
  let result = text
  for (const [root, short] of replacements) {
    // Never the filesystem root, which every absolute path starts with.
    if (path.dirname(root) === root) continue
    // Only at the start of a path, and only whole segments: `/work/app` is not
    // part of `/mnt/work/app` or of `/work/app-old`.
    const whole = `${PATH_START}${escapePattern(root)}(?=$|[\\\\/\\s)'",:;\`]|\\.(?:\\s|$))`
    result = result.replace(new RegExp(whole, 'g'), short)
  }
  return result
}

/**
 * A diagnostic on one short-pathed line: its own short text, or the printed
 * line without its prefix.
 */
export function diagnosticSummary(
  line: string,
  toast: string | undefined,
  roots: ToastRoots,
): string {
  const source = toast ?? line.replace(/^(?:\[systematic\] |systematic: )/, '')
  return abbreviate(source.replace(SEE_URL_SENTENCE, ''), roots)
    .replace(/\s+/g, ' ')
    .trim()
}

/** The one line of a diagnostic a toast shows, without its pointer. */
export function toastText(
  line: string,
  toast: string | undefined,
  roots: ToastRoots,
): string {
  const flat = diagnosticSummary(line, toast, roots)
  return flat.length > TOAST_TEXT_LIMIT
    ? `${flat.slice(0, TOAST_TEXT_LIMIT - 1)}…`
    : flat
}

/**
 * One waiting problem as it is; several as a count and the most serious.
 * `items` are in the order raised. `pointer` says where the full text is.
 */
export function toastBody(
  items: readonly WaitingToast[],
  pointer: string,
): ToastBody | undefined {
  const stopped = items.find((item) => item.stopped)
  const shown = stopped ?? items[0]
  if (shown === undefined) return undefined
  const sentence = /[.!?…]$/.test(shown.text) ? shown.text : `${shown.text}.`
  const lead =
    items.length > 1 ? `${items.length} problems, most serious: ` : ''
  return {
    title: TOAST_TITLE,
    message: `${lead}${sentence} ${pointer}`,
    variant: stopped === undefined ? 'warning' : 'error',
    duration: TOAST_MS,
  }
}
