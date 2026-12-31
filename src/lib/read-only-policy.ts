import type { PermissionRuleTriple } from './asset-plan.js'

/**
 * The one place a read-only agent's tools are defined. OpenCode v1 turns it
 * into explicit denies (`finalDeniesFor`, appended after every overlay, for the
 * roles and seats only: the researcher's v1 permissions are its
 * own frontmatter plus the operator's overlays) and OpenCode v2 turns it into
 * an `execute.before` allowlist (`decideReadOnlyCall`, which covers the
 * researcher too). Neither host restates the tool lists.
 *
 * Who is read-only:
 * - `connections-researcher`, always. It may fetch web pages. No web search and
 *   no MCP passthrough.
 * - `councillor`, when the plan emits it. A caller narrows to the emitted
 *   agents (`readOnlyAgentNames` takes the plan's agents), so a role the user
 *   disabled, or a host agent of the same name the plan did not replace, is
 *   left alone. `explorer` and `oracle` are not read-only: they may run
 *   commands, and their dispatch and file-edit limits are permission rules in
 *   their files. On v2 the tool guard also refuses them dispatch, and nothing
 *   else.
 * - every `council_seats` name, with the councillor's policy: a seat is a copy
 *   of the councillor on another model.
 *
 * No read-only agent gets a shell or Code Mode. They keep read, grep, glob,
 * skill lookup, `systematic_search`, and a page fetch: the host's `webfetch`, or
 * on a host without it `systematic_fetch` (`opencode-v2-page-fetch.ts`). The
 * host's `webfetch` permission decides which URLs either one reads.
 *
 * On v2 a session allow lifts an agent's own deny there, so the guard also
 * refuses either fetch when the agent's planned Systematic rules end in a deny
 * for `webfetch` at the call's URL (`deniesWebFetch`). An `ask` is left to the
 * host, which asks, and which a session allow answers. The guard sees the URL
 * of the call only: the host's `webfetch` follows redirects itself, so a URL
 * rule does not hold there against a redirect under a session allow.
 *
 * MCP passthrough rule (v2). The guard cannot tell an MCP tool from a host
 * tool by name, so it takes three facts together and refuses on any miss:
 *
 *   1. the host marks the tool as namespaced (`event.info.options.namespace`
 *      is a non-empty string other than `opencode`, the host-native Code Mode
 *      namespace). MCP tools and other plugins' namespaced tools carry one;
 *      `shell`, `edit`, `write`, `execute` and `subagent` never do.
 *   2. the agent's own planned permission rules, read in order with the last
 *      match winning, end on a rule for the tool that covers every resource
 *      and is not a deny, and a rule naming the tool (exactly, or with a
 *      `*`/`?` wildcard that is not the bare `*`) allowed it with a resource
 *      of `*`. Every rule that matches the tool counts for the last match, a
 *      bare `*` blanket included, so a later blanket deny revokes an earlier
 *      grant. The operator wrote those rules in `agents.<name>.permission` (or
 *      a category overlay).
 *   3. the policy has `mcp: true` (the researcher's does not).
 *
 * A blanket `*` rule (or `**`, any run of `*`) is not a per-tool grant. A grant written only in
 * OpenCode's own config (`agent.<name>.permission`) is applied by the host
 * after this plugin and is not seen here, so it is refused: grant MCP access
 * through a Systematic overlay.
 *
 * On v1 there is no MCP rule: the deny list names only `bash`, `edit` and
 * `task`, so every MCP tool the host
 * exposes stays offered and only v2 needs an operator grant. "Read-only"
 * covers the host's own shell and local file mutation. What an MCP tool does
 * is the operator's choice on both hosts; nothing here enforces it.
 *
 * This module imports nothing at runtime.
 */

/** Tools every read-only agent may call. */
export const READ_ONLY_BASE_TOOLS: readonly string[] = [
  'read',
  'grep',
  'glob',
  'skill',
  'systematic_search',
  'systematic_skill',
]

/** Systematic's page fetch tool, registered on a host with no `webfetch`. */
export const PAGE_FETCH_TOOL_NAME = 'systematic_fetch'

/** The names a page fetch goes by: the host's tool and Systematic's. */
const PAGE_FETCH_TOOLS: readonly string[] = ['webfetch', PAGE_FETCH_TOOL_NAME]

/** The bundled roles that are read-only. */
export const READ_ONLY_ROLE_NAMES: readonly string[] = ['councillor']

/** The researcher: read-only on every host, whatever the config says. */
export const RESEARCHER_AGENT = 'connections-researcher'
const RESEARCHER = RESEARCHER_AGENT

/** The host-native namespace of Code Mode's nested calls. Never an MCP tool. */
const HOST_NATIVE_NAMESPACE = 'opencode'

export interface ReadOnlyPolicy {
  /** The agent may fetch a web page. */
  readonly webfetch: boolean
  /** The v1 definition denies web search outright. */
  readonly websearchDenied: boolean
  /** The agent may call a namespaced tool the operator granted it. */
  readonly mcp: boolean
}

const RESEARCHER_POLICY: ReadOnlyPolicy = {
  webfetch: true,
  websearchDenied: true,
  mcp: false,
}
const ROLE_POLICY: ReadOnlyPolicy = {
  webfetch: true,
  websearchDenied: false,
  mcp: true,
}

/** The part of the loaded config this module reads. */
export interface ReadOnlyConfigView {
  readonly council_seats?: Readonly<Record<string, unknown>>
}

/** The policy for `name` under `config`, or `undefined` when it is not read-only. */
export function readOnlyPolicyOf(
  name: string,
  config: ReadOnlyConfigView,
): ReadOnlyPolicy | undefined {
  if (name === RESEARCHER) return RESEARCHER_POLICY
  if (READ_ONLY_ROLE_NAMES.includes(name)) return ROLE_POLICY
  const seats = config.council_seats
  if (seats !== undefined && Object.hasOwn(seats, name)) return ROLE_POLICY
  return undefined
}

/**
 * Every read-only agent name under `config`. With `emitted` (the plan's agents)
 * the roles and seats are narrowed to the ones the plugin actually emits; the
 * researcher is always listed, because its name is protected whether or not
 * the plan holds it.
 */
export function readOnlyAgentNames(
  config: ReadOnlyConfigView,
  emitted?: Readonly<Record<string, unknown>>,
): string[] {
  const names = [RESEARCHER]
  const candidates = [
    ...READ_ONLY_ROLE_NAMES,
    ...Object.keys(config.council_seats ?? {}).sort(),
  ]
  for (const name of candidates) {
    if (names.includes(name)) continue
    if (emitted !== undefined && !Object.hasOwn(emitted, name)) continue
    names.push(name)
  }
  return names
}

/**
 * The permission names a v1 definition must deny outright for this policy.
 * Never a `'*'` rule: a wildcard deny hides MCP tools and every unnamed tool,
 * which HARNESSES.md rules out for bundled agents.
 */
export function finalDeniesFor(policy: ReadOnlyPolicy): readonly string[] {
  return [
    'bash',
    'edit',
    'task',
    ...(policy.webfetch ? [] : ['webfetch']),
    ...(policy.websearchDenied ? ['websearch'] : []),
  ]
}

/** `*` any run, `?` one character, everything else literal. */
function nameMatches(pattern: string, tool: string): boolean {
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === tool
  const escaped = pattern.replaceAll(/[.+^${}()|[\]\\]/g, '\\$&')
  return new RegExp(
    `^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`,
    's',
  ).test(tool)
}

/** A name of `*` characters only matches every tool, so it names none. */
function isBlanketName(pattern: string): boolean {
  return /^\*+$/.test(pattern)
}

/** The host's own resource match, so a rule means here what it means there. */
export function resourceMatches(pattern: string, resource: string): boolean {
  let source = pattern
    .replaceAll('\\', '/')
    .replaceAll(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
  // `GET /api/info *` also matches with nothing after the path.
  if (source.endsWith(' .*')) source = `${source.slice(0, -3)}( .*)?`
  const flags = process.platform === 'win32' ? 'si' : 's'
  return new RegExp(`^${source}$`, flags).test(resource.replaceAll('\\', '/'))
}

/** A URL as `systematic_fetch` asserts and requests it: parsed, no fragment. */
export function parseFetchUrl(raw: unknown): URL | null {
  const url = typeof raw === 'string' ? URL.parse(raw) : null
  if (url !== null) url.hash = ''
  return url
}

/**
 * The forms of a fetch call's URL that a rule is matched against.
 * `systematic_fetch` asserts and requests the parsed one only. The host's
 * `webfetch` matches it as written (less the fragment), so both are read there.
 */
function fetchUrls(tool: string, input: unknown): string[] {
  if (typeof input !== 'object' || input === null || !('url' in input))
    return []
  const { url } = input
  if (typeof url !== 'string') return []
  const parsed = parseFetchUrl(url)?.href
  if (tool === PAGE_FETCH_TOOL_NAME) return parsed === undefined ? [] : [parsed]
  const [written = ''] = url.split('#')
  return parsed === undefined ? [written] : [written, parsed]
}

/**
 * Whether these rules deny a web fetch of the call's URL: for any form of it
 * from `fetchUrls`, the last rule that matches both `webfetch` and the URL is a
 * deny. With no URL only the rules that cover every resource are read.
 */
function deniesWebFetch(
  rules: readonly PermissionRuleTriple[],
  tool: string,
  input: unknown,
): boolean {
  const forFetch = rules.filter((rule) =>
    nameMatches(rule.permission, 'webfetch'),
  )
  const endsInDeny = (applies: (pattern: string) => boolean): boolean =>
    forFetch.findLast((rule) => applies(rule.pattern))?.setting === 'deny'
  const urls = fetchUrls(tool, input)
  if (urls.length === 0) return endsInDeny((pattern) => pattern === '*')
  return urls.some((url) =>
    endsInDeny((pattern) => resourceMatches(pattern, url)),
  )
}

/**
 * Whether the operator granted `tool` in these rules. The rules are read in
 * order, last match wins. Two matches must both pass, and each must cover every
 * resource and be an explicit `allow`:
 *
 * - the last rule that matches at all, a bare `*` blanket included, so a later
 *   blanket deny revokes an earlier grant;
 * - the last rule that names the tool (exactly or by wildcard, never a blanket
 *   of `*` characters alone), so a specific grant that a later wildcard deny revoked stays revoked
 *   even when a blanket allow follows. A blanket allow alone is not a grant of
 *   one tool.
 *
 * Only `allow` grants. `ask` pauses for a person, which a read-only role does
 * not have, so a prompt is not a grant.
 */
export function grantsTool(
  rules: readonly PermissionRuleTriple[],
  tool: string,
): boolean {
  const covers = (rule: PermissionRuleTriple | undefined): boolean =>
    rule !== undefined && rule.pattern === '*' && rule.setting === 'allow'
  const matching = rules.filter((rule) => nameMatches(rule.permission, tool))
  const last = matching.at(-1)
  const lastNamed = matching.findLast((rule) => !isBlanketName(rule.permission))
  return covers(last) && covers(lastNamed)
}

export interface ReadOnlyCall {
  readonly tool: unknown
  /** The host's namespace for the tool (`event.info.options.namespace`). */
  readonly namespace?: unknown
  /** The agent's planned permission rules, for the MCP and web fetch checks. */
  readonly rules?: readonly PermissionRuleTriple[]
  /** The call's arguments; a fetch's URL is read from them. */
  readonly input?: unknown
}

export type ReadOnlyVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string }

function allowedList(policy: ReadOnlyPolicy): string {
  const tools = policy.webfetch
    ? [...READ_ONLY_BASE_TOOLS, ...PAGE_FETCH_TOOLS]
    : [...READ_ONLY_BASE_TOOLS]
  return policy.mcp
    ? `${tools.join(', ')}, and the MCP tools the operator granted it`
    : tools.join(', ')
}

function isGrantedMcpCall(
  policy: ReadOnlyPolicy,
  tool: string,
  call: ReadOnlyCall,
): boolean {
  if (!policy.mcp) return false
  const { namespace } = call
  if (
    typeof namespace !== 'string' ||
    namespace === '' ||
    namespace === HOST_NATIVE_NAMESPACE
  ) {
    return false
  }
  return grantsTool(call.rules ?? [], tool)
}

/** Pure decision: may a read-only `agent` with this `policy` make this call? Never throws. */
export function decideReadOnlyCall(
  agent: string,
  policy: ReadOnlyPolicy,
  call: ReadOnlyCall,
): ReadOnlyVerdict {
  const { tool } = call
  if (typeof tool === 'string') {
    if (READ_ONLY_BASE_TOOLS.includes(tool)) return { allowed: true }
    if (policy.webfetch && PAGE_FETCH_TOOLS.includes(tool)) {
      if (!deniesWebFetch(call.rules ?? [], tool, call.input)) {
        return { allowed: true }
      }
      return {
        allowed: false,
        message: `The tool "${tool}" is refused: web fetch is denied for the ${agent} agent by its Systematic permission rule for webfetch.`,
      }
    }
    if (isGrantedMcpCall(policy, tool, call)) return { allowed: true }
  }
  const name = typeof tool === 'string' ? tool : 'unknown'
  return {
    allowed: false,
    message: `The tool "${name}" is not available to the read-only ${agent} agent. It may call only: ${allowedList(policy)}.`,
  }
}
