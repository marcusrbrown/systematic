import type { Plugin } from '@opencode/plugin'
import { bounded } from './child-control.js'
import { diagnosticNotice } from './diagnostics.js'
import type { V2Installer, V2Snapshot } from './opencode-v2.js'
import {
  PAGE_FETCH_TOOL_NAME,
  parseFetchUrl,
  readOnlyAgentNames,
  readOnlyPolicyOf,
} from './read-only-policy.js'
import { isRecord } from './validation.js'

/**
 * A page fetch for the read-only roles on a host with no `webfetch` tool.
 * OpenCode 2.7.0 moved fetching into Code Mode, which these roles are refused,
 * because a script can do far more than read a page. This tool only reads: one
 * `GET` of one `http` or `https` URL, under the host's `webfetch` permission.
 *
 * It follows no redirect, sends no body, takes no option, and returns text
 * only. The bounds are fixed.
 */

/** From this host version there is no `webfetch` tool. Read only when the registry cannot be. */
const FIRST_VERSION_WITHOUT_WEBFETCH = [2, 7] as const

/** How long setup waits for the host's tool registry. */
const REGISTRY_DEADLINE_MS = 2000

/** The whole call, the body included. */
export const PAGE_FETCH_TIMEOUT_MS = 30_000
/** How much of a response is read. An HTML page is mostly not text. */
export const PAGE_FETCH_MAX_RESPONSE_BYTES = 1_048_576
// The host cuts a tool result at 51,200 bytes or 2,000 lines, which would drop
// the notice that says it was cut. The byte bound is on the whole result, the
// line bound on the body, which leaves lines for the header and notice.
export const PAGE_FETCH_MAX_OUTPUT_BYTES = 48_000
export const PAGE_FETCH_MAX_LINES = 1900

// How much of each of these the result shows; the metadata has a URL whole.
const MAX_SHOWN_URL_BYTES = 2000
const MAX_SHOWN_HEADER_BYTES = 200
const MAX_SHOWN_TARGET_BYTES = 40_000

const CUT_NOTICE = '[Content cut: only the start of the page is shown.]'
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([
  301, 302, 303, 307, 308,
])

const DESCRIPTION = [
  'Fetch one http or https page with a single GET request and return its text.',
  'An HTML page is reduced to plain text, so its links and layout are lost.',
  'Redirects are not followed: the result names the target, and you call this tool again with that URL.',
  'It cannot post, send headers or a body, or return anything but text.',
].join(' ')

export interface PageFetchResult {
  content: string
  metadata: Record<string, unknown>
}

function notFetched(reason: string): PageFetchResult {
  return {
    content: `The page was not fetched: ${reason}.`,
    metadata: { error: true },
  }
}

// ── HTML to text ───────────────────────────────────────────────────────────

/** Elements that start a new line. */
const BLOCK_ELEMENTS: ReadonlySet<string> = new Set(
  'address article aside blockquote br caption dd details div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol option p pre section summary table title tr ul'.split(
    ' ',
  ),
)

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: "'",
  gt: '>',
  lt: '<',
  nbsp: ' ',
  quot: '"',
}

function decodeEntity(whole: string, name: string): string {
  if (!name.startsWith('#')) return ENTITIES[name] ?? whole
  const hex = name[1] === 'x' || name[1] === 'X'
  const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10)
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole
}

function htmlSegment(segment: string): string {
  // A line break in the source is white space; only an element makes a line.
  return segment
    .replaceAll(/[\t\n\f\r ]+/g, ' ')
    .replaceAll(
      /&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g,
      decodeEntity,
    )
}

/**
 * The index of the `>` that ends the tag opened before `from`, or -1. A quote
 * opens a quoted value only after `=`, and a `>` inside one does not end it.
 */
function tagEnd(html: string, from: number): number {
  let previous = ''
  for (let at = from; at < html.length; at++) {
    const char = html[at] as string
    if (char === '>') return at
    if ((char === '"' || char === "'") && previous === '=') {
      at = html.indexOf(char, at + 1)
      if (at === -1) return -1
    }
    if (char.trim() !== '') previous = char
  }
  return -1
}

/** The start of a `script` or `style` tag, after its `<`. */
const OPENS_RAW_TEXT = /^(script|style)[\t\n\f\r />]/i

/** The start of a `textarea` or `title` tag, after its `<`: it holds only text. */
const OPENS_TEXT_ONLY = /^(textarea|title)[\t\n\f\r />]/i

/** The index of the closing tag of a `name` element, or the end of the page. */
function closingTagAt(html: string, name: string, from: number): number {
  // `</script-widget>` in a string does not end a script.
  const closing = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi')
  closing.lastIndex = from
  return closing.exec(html)?.index ?? html.length
}

/** The index past the closing tag of a `script` or `style` element. */
function pastClosingTag(html: string, name: string, from: number): number {
  const end = html.indexOf('>', closingTagAt(html, name, from))
  return end === -1 ? html.length : end + 1
}

/**
 * The start of the tag at `open`, for the elements whose content is not markup.
 * In XHTML a self-closing tag has none, so it is empty; HTML ignores the slash.
 */
function openerAt(
  html: string,
  open: number,
  end: number,
  xhtml: boolean,
): string {
  return xhtml && html[end - 1] === '/' ? '' : html.slice(open + 1, open + 10)
}

/** What the markup at `open` adds to the text, and where reading goes on. */
function readMarkup(
  html: string,
  open: number,
  xhtml: boolean,
): { text: string; next: number } {
  const rest = { text: '', next: html.length }
  if (html.startsWith('<!--', open)) {
    const end = html.indexOf('-->', open + 4)
    return end === -1 ? rest : { text: '', next: end + 3 }
  }
  if (!/[a-zA-Z/!?]/.test(html[open + 1] ?? '')) {
    return { text: '<', next: open + 1 }
  }
  const end = tagEnd(html, open + 1)
  // An unterminated tag takes the rest of the page, as in a browser.
  if (end === -1) return rest
  const opener = openerAt(html, open, end, xhtml)
  // `<style-guide>` is an element of its own, not the start of a style.
  const rawText = OPENS_RAW_TEXT.exec(opener)?.[1]
  if (rawText !== undefined) {
    const next = pastClosingTag(html, rawText.toLowerCase(), end + 1)
    return { text: '', next }
  }
  const textOnly = OPENS_TEXT_ONLY.exec(opener)?.[1]
  if (textOnly !== undefined) {
    const element = textOnly.toLowerCase()
    const next = closingTagAt(html, element, end + 1)
    const text = htmlSegment(html.slice(end + 1, next))
    return { text: BLOCK_ELEMENTS.has(element) ? `\n${text}` : text, next }
  }
  const raw = /^\/?([a-zA-Z][a-zA-Z0-9]*)/.exec(
    html.slice(open + 1, open + 32),
  )?.[1]
  const name = raw?.toLowerCase()
  if (name === undefined) return { text: '', next: end + 1 }
  if (BLOCK_ELEMENTS.has(name)) return { text: '\n', next: end + 1 }
  return { text: name === 'td' || name === 'th' ? ' ' : '', next: end + 1 }
}

/**
 * The text of an HTML page, one line for each block element. Script and style
 * content, comments and tags are dropped; what `textarea` and `title` hold is
 * text, markup included. It is not a browser: it drops link
 * targets and `pre` layout, keeps text a stylesheet would hide, and decodes
 * only numeric entities and `amp`, `apos`, `gt`, `lt`, `nbsp` and `quot`. It
 * reads the page once, so a hostile page cannot make it slow.
 */
export function htmlToText(html: string, xhtml = false): string {
  const out: string[] = []
  let at = 0
  while (at < html.length) {
    const open = html.indexOf('<', at)
    const end = open === -1 ? html.length : open
    out.push(htmlSegment(html.slice(at, end)))
    if (open === -1) break
    const { text, next } = readMarkup(html, open, xhtml)
    out.push(text)
    at = next
  }
  return out
    .join('')
    .split('\n')
    .map((line) => line.replaceAll(/ {2,}/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n')
}

// ── The request ────────────────────────────────────────────────────────────

type BodyKind = 'html' | 'xhtml' | 'text' | 'untyped' | 'other'

const TEXT_APPLICATION =
  /^application\/(json|xml|javascript|ecmascript|yaml|x-yaml|toml|x-sh)$/

function bodyKindOf(contentType: string): BodyKind {
  const mime = (contentType.split(';')[0] ?? '').trim().toLowerCase()
  if (mime === '') return 'untyped'
  if (mime === 'text/html') return 'html'
  if (mime === 'application/xhtml+xml') return 'xhtml'
  const isText =
    mime.startsWith('text/') ||
    mime.endsWith('+json') ||
    mime.endsWith('+xml') ||
    TEXT_APPLICATION.test(mime)
  return isText ? 'text' : 'other'
}

function decode(bytes: Uint8Array, contentType: string): string {
  const charset = /charset="?([\w.:-]+)/i.exec(contentType)?.[1]
  if (charset !== undefined) {
    try {
      return new TextDecoder(charset as 'utf-8').decode(bytes)
    } catch {
      // A charset the runtime does not know is read as UTF-8.
    }
  }
  return new TextDecoder().decode(bytes)
}

/**
 * The first `maxBytes` of the body; reading stops there. `cut` says the end of
 * the body was not seen. A failure after some of the body arrived keeps that
 * part, unless the call was cancelled.
 */
async function readStart(
  response: Response,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const reader = response.body?.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  let cut = false
  while (reader !== undefined && !cut) {
    const next = await reader.read().catch((error: unknown) => {
      if (length === 0 || signal?.aborted) throw error
      return null
    })
    if (next === null || next.done) {
      cut = next === null
      break
    }
    const chunk = next.value.subarray(0, maxBytes - length)
    chunks.push(chunk)
    length += chunk.length
    cut = length >= maxBytes
  }
  if (cut) await reader?.cancel().catch(() => {})
  return { bytes: Buffer.concat(chunks), cut }
}

/** The first `maxBytes` of `text`, without half a character at the end. */
function startOf(text: string, maxBytes: number): string {
  const bytes = new TextEncoder().encode(text)
  if (bytes.length <= maxBytes) return text
  const start = new TextDecoder().decode(bytes.subarray(0, maxBytes))
  return start.replace(/\uFFFD+$/, '')
}

/** `value` as a header shows it: whole, or its start and an ellipsis. */
function shown(value: string, maxBytes: number): string {
  const start = startOf(value, maxBytes)
  return start === value ? value : `${start}…`
}

/** `text` under the line bound and `maxBytes`. */
function cutToOutput(
  text: string,
  maxBytes: number,
): { text: string; cut: boolean } {
  const lines = text.split('\n')
  const kept = lines.slice(0, PAGE_FETCH_MAX_LINES).join('\n')
  const start = startOf(kept, maxBytes)
  return {
    text: start,
    cut: start !== kept || lines.length > PAGE_FETCH_MAX_LINES,
  }
}

/** The result for a response: its status line, then what can be said of its body. */
async function describeResponse(
  url: URL,
  response: Response,
  maxBytes: number,
  signal: AbortSignal | undefined,
): Promise<PageFetchResult> {
  const { status, statusText } = response
  const contentType = response.headers.get('content-type') ?? ''
  const head = [
    `URL: ${shown(url.href, MAX_SHOWN_URL_BYTES)}`,
    shown(`Status: ${status} ${statusText}`.trim(), MAX_SHOWN_HEADER_BYTES),
    ...(contentType === ''
      ? []
      : [`Content-Type: ${shown(contentType, MAX_SHOWN_HEADER_BYTES)}`]),
  ].join('\n')
  const metadata = { url: url.href, status }
  const location = response.headers.get('location')
  if (REDIRECT_STATUSES.has(status) && location !== null) {
    await response.body?.cancel().catch(() => {})
    const target = URL.parse(location, url.href)?.href ?? location
    const named = shown(target, MAX_SHOWN_TARGET_BYTES)
    const next =
      named === target
        ? `To read it, call ${PAGE_FETCH_TOOL_NAME} with that URL.`
        : 'The target is too long to show in full.'
    return {
      content: `${head}\n\nRedirect not followed. Target: ${named}\n${next}`,
      metadata: { ...metadata, redirect: target },
    }
  }
  const notText = async (): Promise<PageFetchResult> => {
    await response.body?.cancel().catch(() => {})
    return {
      content: `${head}\n\nThe response is not text, so its body is not returned.`,
      metadata,
    }
  }
  const kind = bodyKindOf(contentType)
  if (kind === 'other') return notText()
  const { bytes, cut } = await readStart(response, maxBytes, signal)
  if (kind === 'untyped' && bytes.includes(0)) return notText()
  const decoded = decode(bytes, contentType)
  const room =
    PAGE_FETCH_MAX_OUTPUT_BYTES -
    Buffer.byteLength(`${head}\n\n\n\n${CUT_NOTICE}`)
  const body = cutToOutput(
    kind === 'html' || kind === 'xhtml'
      ? htmlToText(decoded, kind === 'xhtml')
      : decoded,
    room,
  )
  const truncated = cut || body.cut
  return {
    content: `${head}\n\n${body.text}${truncated ? `\n\n${CUT_NOTICE}` : ''}`,
    metadata: truncated ? { ...metadata, truncated } : metadata,
  }
}

/**
 * One `GET` of `url`, redirects left alone. Never throws: a failure, the time
 * bound and a cancelled turn are each a result that says so. After part of the
 * body arrived, a failure or the time bound returns that part, marked as cut.
 */
export async function fetchPage(
  url: URL,
  options: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<PageFetchResult> {
  const { signal, timeoutMs = PAGE_FETCH_TIMEOUT_MS } = options
  const timeout = AbortSignal.timeout(timeoutMs)
  try {
    const response = await fetch(url.href, {
      method: 'GET',
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { accept: 'text/html,text/plain;q=0.9,*/*;q=0.5' },
    })
    return await describeResponse(
      url,
      response,
      PAGE_FETCH_MAX_RESPONSE_BYTES,
      signal,
    )
  } catch (error) {
    if (signal?.aborted) return notFetched('the call was cancelled')
    if (timeout.aborted) {
      return notFetched(`no complete answer within ${timeoutMs / 1000} seconds`)
    }
    const reason = error instanceof Error ? error.message : 'unknown error'
    return notFetched(`the request failed (${reason})`)
  }
}

// ── The tool ───────────────────────────────────────────────────────────────

type Target = { url: URL } | { refused: string }

/**
 * The URL to check and request, in its parsed spelling, so that what a rule is
 * matched against is what is sent. A URL with credentials is refused, because
 * `https://allowed@other` would match a rule for the first name.
 */
function targetOf(input: unknown): Target {
  const url = parseFetchUrl(isRecord(input) ? input.url : undefined)
  if (url === null) return { refused: 'the URL is not a complete URL' }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { refused: 'only http and https URLs can be fetched' }
  }
  if (url.username !== '' || url.password !== '') {
    return { refused: 'a URL with credentials in it cannot be fetched' }
  }
  return { url }
}

/** What "allow always" saves: the site, unless its name would act as a wildcard. */
function savedSite(url: URL): string[] | undefined {
  return /[*?]/.test(url.origin) ? undefined : [url.origin, `${url.origin}/*`]
}

interface PageFetchContext {
  readonly sessionID: string
  readonly agent: string
  readonly messageID: string
  readonly id: string
  readonly signal?: AbortSignal
}

interface PageFetchTool {
  name: string
  description: string
  input: {
    type: 'object'
    properties: { url: { type: string; description: string } }
    required: readonly string[]
    additionalProperties: false
  }
  options: { codemode: false; permission: 'webfetch' }
  execute(input: unknown, context: PageFetchContext): Promise<PageFetchResult>
}

interface PageFetchToolEditor {
  get(id: string): unknown
  add(tool: PageFetchTool): void
}

function createPageFetchTool(
  ctx: Plugin.Context,
  mayFetch: (agent: unknown) => boolean,
): PageFetchTool {
  return {
    name: PAGE_FETCH_TOOL_NAME,
    description: DESCRIPTION,
    input: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The http or https URL to read' },
      },
      required: ['url'],
      additionalProperties: false,
    },
    // Offered directly, never in the Code Mode catalog. The permission key
    // makes the host hide it from an agent that denies `webfetch` outright.
    options: { codemode: false, permission: 'webfetch' },
    async execute(input, context) {
      if (!mayFetch(context.agent)) {
        return notFetched(
          `the tool "${PAGE_FETCH_TOOL_NAME}" is not available to the ${context.agent} agent`,
        )
      }
      const target = targetOf(input)
      if ('refused' in target) return notFetched(target.refused)
      const save = savedSite(target.url)
      // Not caught: a refusal is the host's to report, and a plain rejection by
      // the user ends the step.
      await ctx.permission.assert({
        sessionID: context.sessionID,
        agent: context.agent,
        action: 'webfetch',
        resources: [target.url.href],
        ...(save !== undefined && { save }),
        metadata: { url: target.url.href },
        source: {
          type: 'tool',
          messageID: context.messageID,
          id: context.id,
        },
      })
      // Read only now: reading it opts the call into a cooperative stop, and a
      // pending permission request should be interrupted as usual.
      const { signal } = context
      return fetchPage(target.url, signal ? { signal } : {})
    },
  }
}

// ── Registration ───────────────────────────────────────────────────────────

/** The read-only roles the plan emits that may fetch. */
function fetchingRoles(snapshot: V2Snapshot): ReadonlySet<string> {
  const { config, plan } = snapshot
  return new Set(
    readOnlyAgentNames(config, plan.agents).filter(
      (name) =>
        Object.hasOwn(plan.agents, name) &&
        readOnlyPolicyOf(name, config)?.webfetch === true,
    ),
  )
}

/** Whether a host of this version has `webfetch`. An unknown version is taken to have it. */
function versionHasWebfetch(version: unknown): boolean {
  const parts =
    typeof version === 'string' ? /^(\d+)\.(\d+)\./.exec(version) : null
  if (parts === null) return true
  const [major, minor] = FIRST_VERSION_WITHOUT_WEBFETCH
  const found = Number(parts[1])
  return found < major || (found === major && Number(parts[2]) < minor)
}

/** Read from the host's tool registry; its version decides when that cannot be read. */
async function hostHasWebfetch(ctx: Plugin.Context): Promise<boolean> {
  const listed = await bounded(REGISTRY_DEADLINE_MS, async () => {
    const tools = await ctx.tool.list()
    return tools.some((tool) => tool.id === 'webfetch')
  })
  if (listed.ok) return listed.value
  const app: Plugin.Context['app'] | undefined = ctx.app
  return versionHasWebfetch(app?.version)
}

function registrationFailed(
  report: Parameters<V2Installer>[0]['report'],
): void {
  report(
    `${PAGE_FETCH_TOOL_NAME} could not be registered; this host has no webfetch tool, so the read-only roles cannot fetch web pages`,
    diagnosticNotice(
      'degraded',
      'page-fetch-registration-failed',
      PAGE_FETCH_TOOL_NAME,
      undefined,
      `${PAGE_FETCH_TOOL_NAME} did not register; read-only roles cannot fetch pages.`,
    ),
  )
}

/**
 * Registers the tool on a host with no `webfetch`, when the plan emits a role
 * that may fetch. A `context` and a `compaction` hook take it out of every
 * other agent's request, and act only while this tool is the registered one.
 */
export const installPageFetch: V2Installer = async ({
  ctx,
  snapshot,
  guard,
  report,
}) => {
  const roles = fetchingRoles(snapshot)
  if (roles.size === 0 || (await hostHasWebfetch(ctx))) return
  if (typeof ctx.permission?.assert !== 'function') {
    registrationFailed(report)
    return
  }
  // A name another plugin defined is not one of the roles.
  const mayFetch = (agent: unknown): boolean =>
    typeof agent === 'string' &&
    roles.has(agent) &&
    !snapshot.heldAgentNames?.has(agent)
  // Set in the transform, which the host may apply after this returns.
  let registered = false
  const reported = new Set<string>()
  const reportOnce = (key: string, send: () => void): void => {
    if (reported.has(key)) return
    reported.add(key)
    send()
  }

  // `none`: a request it fails on lists one tool more, which refuses the call.
  const dropTool = guard.sync(
    'page fetch request hook',
    'none',
    (event: unknown) => {
      if (!registered || !isRecord(event) || !isRecord(event.tools)) return
      if (!mayFetch(event.agent)) delete event.tools[PAGE_FETCH_TOOL_NAME]
    },
  )
  for (const kind of ['context', 'compaction'] as const) {
    await guard.async(`page fetch ${kind} hook registration`, 'degraded', () =>
      ctx.session.hook(kind, dropTool),
    )()
  }

  const addTool = (editor: PageFetchToolEditor): void => {
    try {
      if (editor.get(PAGE_FETCH_TOOL_NAME) !== undefined) {
        registered = false
        reportOnce('taken', () =>
          report(
            `tool "${PAGE_FETCH_TOOL_NAME}" is already registered by another plugin; not registering the bundled one`,
            diagnosticNotice(
              'fixable',
              'tool-name-taken',
              PAGE_FETCH_TOOL_NAME,
            ),
          ),
        )
        return
      }
      editor.add(createPageFetchTool(ctx, mayFetch))
      registered = true
    } catch {
      // A throwing transform would disable the whole plugin.
      reportOnce('failed', () => registrationFailed(report))
    }
  }
  try {
    await ctx.tool.transform(addTool)
  } catch {
    reportOnce('failed', () => registrationFailed(report))
  }
}
