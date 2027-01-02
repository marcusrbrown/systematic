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
 * No read-only agent is given a shell or Code Mode. Each keeps read, grep,
 * glob, skill lookup, `systematic_search`, and the host's `webfetch`, whose
 * permission decides which URLs it reads. A host without that tool (OpenCode
 * 2.7.0 and later) does not offer it, and Code Mode, which fetches there, is
 * refused. The councillor and the seats may also call AFT's four read tools
 * (`AFT_READ_TOOLS`), and AFT's outline and zoom read URLs under no `webfetch`
 * rule.
 *
 * On v2 a session allow lifts an agent's own deny, so the guard also refuses
 * `webfetch` when the agent's planned Systematic rules end in a deny for it at
 * the call's URL (`deniesWebFetch`). An `ask` is left to the
 * host, which asks, and which a session allow answers. The guard sees the URL
 * of the call only: the host's `webfetch` follows redirects itself, so a URL
 * rule does not hold there against a redirect under a session allow.
 *
 * Past the base list and `webfetch` (v2), a policy with `grantable: true` (the
 * researcher's is not) admits:
 *
 * - A namespaced tool (`event.info.options.namespace` is a non-empty string,
 *   as MCP tools and some plugins' tools carry) that the operator granted, by
 *   name or pattern (`grantsTool`). The host's own namespaces
 *   (`HOST_NAMESPACES`, and any namespace under one) are never granted.
 * - A tool with no namespace, on a direct call only: the event carries the
 *   tool's registration info and is not marked as a Code Mode call. The host
 *   gives no origin with a call, and runs the hook before it resolves a hidden
 *   tool called by name, which arrives with no info. Admitted are AFT's read
 *   tools, and a tool a rule names exactly and allows for every resource with
 *   no later matching deny or ask, except a reserved name (the host's own tool
 *   ids and Systematic's).
 *
 * A built-in (a base tool or an AFT read tool) is refused when the last rule
 * that names it denies it for every resource; a blanket deny names no tool.
 *
 * A blanket `*` rule (or `**`, any run of `*`, or `* *`) is not a per-tool
 * grant. A grant written only in OpenCode's own config
 * (`agent.<name>.permission`) is applied by the host after this plugin and is
 * not seen here, so it is refused: grant tools through a Systematic overlay
 * (`agents.<name>.permission` or a category's).
 *
 * On v1 there is no grant rule: the deny list names only `bash`, `edit` and
 * `task`, so every other tool the host exposes stays offered. "Read-only"
 * covers the host's own shell and local file mutation. What a granted tool
 * does is the operator's choice on both hosts; nothing here enforces it.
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

/**
 * AFT's read tools, which the councillor and the seats may call with no grant.
 * Not in the base list, which the researcher shares.
 */
export const AFT_READ_TOOLS: readonly string[] = [
  'aft_outline',
  'aft_zoom',
  'aft_search',
  'ast_grep_search',
]

/**
 * Names no grant of a tool without a namespace reaches: the host's own tool
 * ids under their v1 and v2 names. A base tool or `webfetch` is admitted by
 * its own rule and needs no grant.
 */
const RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set([
  'read',
  'grep',
  'glob',
  'list',
  'edit',
  'write',
  'patch',
  'apply_patch',
  'multiedit',
  'shell',
  'bash',
  'execute',
  'cd',
  'subagent',
  'task',
  'cancel',
  'handoff',
  'structured_output',
  'skill',
  'question',
  'todowrite',
  'todoread',
  'plan_enter',
  'plan_exit',
  'invalid',
  'lsp',
  'webfetch',
  'websearch',
  'codesearch',
  'classify',
  'generate_image',
  'generate_video',
])

/** The flattened ids of the host's namespaced tools, and Systematic's own. */
const RESERVED_TOOL_PREFIXES: readonly string[] = [
  'systematic_',
  'opencode_',
  'automation_',
  'machine_',
  'browser_',
  'console_watch_',
]

function isReservedTool(tool: string): boolean {
  return (
    RESERVED_TOOL_NAMES.has(tool) ||
    RESERVED_TOOL_PREFIXES.some((prefix) => tool.startsWith(prefix))
  )
}

/** The bundled roles that are read-only. */
export const READ_ONLY_ROLE_NAMES: readonly string[] = ['councillor']

/** The researcher: read-only on every host, whatever the config says. */
export const RESEARCHER_AGENT = 'connections-researcher'
const RESEARCHER = RESEARCHER_AGENT

/**
 * The namespaces of the host's own tools, such as session and automation
 * tools. Each covers the namespaces under it (`opencode.session`,
 * `browser.tabs`). The host gives no origin with a call, so a user's MCP server
 * with one of these names is refused too, which is accepted.
 */
const HOST_NAMESPACES: readonly string[] = [
  'opencode',
  'automation',
  'machine',
  'browser',
  'console_watch',
]

function isHostNamespace(namespace: string): boolean {
  const [root = ''] = namespace.split('.')
  return HOST_NAMESPACES.includes(root)
}

export interface ReadOnlyPolicy {
  /** The agent may fetch a web page. */
  readonly webfetch: boolean
  /** The v1 definition denies web search outright. */
  readonly websearchDenied: boolean
  /** Switches on AFT's read tools, tool grants (plugin or MCP) and built-in denies. */
  readonly grantable: boolean
}

const RESEARCHER_POLICY: ReadOnlyPolicy = {
  webfetch: true,
  websearchDenied: true,
  grantable: false,
}
const ROLE_POLICY: ReadOnlyPolicy = {
  webfetch: true,
  websearchDenied: false,
  grantable: true,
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

/**
 * A name of `*` characters, with or without a trailing ` *`, matches every
 * tool, so it names none (the host's `isUniversalPattern`).
 */
function isBlanketName(pattern: string): boolean {
  return /^\*+(?: \*)?$/.test(pattern)
}

/**
 * The host's own wildcard match, for actions and resources alike, so a rule
 * means here what it means there (`Wildcard.match` in the host's
 * `packages/core/src/util/wildcard.ts`).
 */
export function wildcardMatches(pattern: string, value: string): boolean {
  let source = pattern
    .replaceAll('\\', '/')
    .replaceAll(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')
  // `webfetch *` also matches `webfetch`, with nothing after it.
  if (source.endsWith(' .*')) source = `${source.slice(0, -3)}( .*)?`
  const flags = process.platform === 'win32' ? 'si' : 's'
  return new RegExp(`^${source}$`, flags).test(value.replaceAll('\\', '/'))
}

/**
 * The forms of a fetch call's URL that a rule is matched against: as written,
 * which is what the host's `webfetch` matches, and parsed, so another spelling
 * of a denied address is refused too. Neither keeps the fragment.
 */
function fetchUrls(input: unknown): string[] {
  if (typeof input !== 'object' || input === null || !('url' in input))
    return []
  const { url } = input
  if (typeof url !== 'string') return []
  const [written = ''] = url.split('#')
  const parsed = URL.parse(written)?.href
  return parsed === undefined ? [written] : [written, parsed]
}

/**
 * Whether these rules deny a web fetch of the call's URL: for either form of
 * it, the last rule that matches both `webfetch` and the URL is a deny. With no
 * URL only the rules that cover every resource are read.
 */
function deniesWebFetch(
  rules: readonly PermissionRuleTriple[],
  input: unknown,
): boolean {
  const forFetch = rules.filter((rule) =>
    wildcardMatches(rule.permission, 'webfetch'),
  )
  const endsInDeny = (applies: (pattern: string) => boolean): boolean =>
    forFetch.findLast((rule) => applies(rule.pattern))?.setting === 'deny'
  const urls = fetchUrls(input)
  if (urls.length === 0) return endsInDeny((pattern) => pattern === '*')
  return urls.some((url) =>
    endsInDeny((pattern) => wildcardMatches(pattern, url)),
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
  const matching = rules.filter((rule) =>
    wildcardMatches(rule.permission, tool),
  )
  const last = matching.at(-1)
  const lastNamed = matching.findLast((rule) => !isBlanketName(rule.permission))
  return covers(last) && covers(lastNamed)
}

/**
 * Whether these rules, all for one tool, end by refusing it outright. A deny
 * of some resources neither refuses it nor lifts an earlier refusal.
 */
function endsDenied(rules: readonly PermissionRuleTriple[]): boolean {
  const decisive = rules.findLast(
    (rule) => rule.setting !== 'deny' || isBlanketName(rule.pattern),
  )
  return decisive?.setting === 'deny'
}

/** Whether the rules that name `tool`, blankets aside, deny it. */
function deniesByName(
  rules: readonly PermissionRuleTriple[],
  tool: string,
): boolean {
  return endsDenied(
    rules.filter(
      (rule) =>
        !isBlanketName(rule.permission) &&
        wildcardMatches(rule.permission, tool),
    ),
  )
}

/**
 * Whether the operator granted a tool with no namespace: a rule whose action is
 * the tool's name allows every resource, and no later rule that matches the
 * tool is a deny or an ask. A later allow, of some resources too, revokes
 * nothing.
 */
function grantsToolByName(
  rules: readonly PermissionRuleTriple[],
  tool: string,
): boolean {
  const grantedAt = rules.findLastIndex(
    (rule) =>
      rule.permission === tool &&
      rule.pattern === '*' &&
      rule.setting === 'allow',
  )
  return (
    grantedAt !== -1 &&
    !rules
      .slice(grantedAt + 1)
      .some(
        (rule) =>
          rule.setting !== 'allow' && wildcardMatches(rule.permission, tool),
      )
  )
}

export interface ReadOnlyCall {
  readonly tool: unknown
  /** The host's namespace for the tool (`event.info.options.namespace`). */
  readonly namespace?: unknown
  /** The event carries the tool's registration info (`event.info`). */
  readonly hasInfo?: boolean
  /** The host's Code Mode marker (`event.codemode`). */
  readonly codemode?: unknown
  /** The agent's planned permission rules. */
  readonly rules?: readonly PermissionRuleTriple[]
  /** The call's arguments; a fetch's URL is read from them. */
  readonly input?: unknown
}

export type ReadOnlyVerdict =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string }

/** What a refusal says the agent may call, less what its rules deny it. */
function allowedList(
  policy: ReadOnlyPolicy,
  rules: readonly PermissionRuleTriple[],
): string {
  const kept = (tool: string): boolean =>
    !policy.grantable || !deniesByName(rules, tool)
  // A blanket deny reaches `webfetch`, unlike a built-in.
  const fetches =
    policy.webfetch &&
    (!policy.grantable ||
      !endsDenied(
        rules.filter((rule) => wildcardMatches(rule.permission, 'webfetch')),
      ))
  const tools = [
    ...READ_ONLY_BASE_TOOLS.filter(kept),
    ...(fetches ? ['webfetch'] : []),
  ].join(', ')
  if (!policy.grantable) return tools
  const aft = AFT_READ_TOOLS.filter(kept).join(', ')
  const plugins = "other plugins' tools the operator granted it by exact name"
  const direct = aft === '' ? plugins : `${aft} and ${plugins}`
  return `${tools}; ${direct}, where the host offers them to it directly; and MCP tools the operator granted it that the host offers to it directly`
}

function isGrantedMcpCall(tool: string, call: ReadOnlyCall): boolean {
  const { namespace } = call
  if (
    typeof namespace !== 'string' ||
    namespace === '' ||
    isHostNamespace(namespace)
  ) {
    return false
  }
  return grantsTool(call.rules ?? [], tool)
}

/** A call past the base list and `webfetch`, for a policy that allows one. */
function isAdmittedBeyondBase(tool: string, call: ReadOnlyCall): boolean {
  if (call.namespace !== undefined) return isGrantedMcpCall(tool, call)
  if (call.hasInfo !== true || call.codemode !== false) return false
  if (AFT_READ_TOOLS.includes(tool)) return true
  return !isReservedTool(tool) && grantsToolByName(call.rules ?? [], tool)
}

function reservedNamespaceNote(
  policy: ReadOnlyPolicy,
  { namespace }: ReadOnlyCall,
): string {
  return policy.grantable &&
    typeof namespace === 'string' &&
    isHostNamespace(namespace)
    ? ` The "${namespace}" namespace is reserved for the host: an MCP server with that name must be renamed to be granted.`
    : ''
}

/**
 * Whether the rules take a built-in, a base tool or an AFT read tool, from an
 * agent whose policy reads them for that.
 */
function deniesBuiltIn(
  policy: ReadOnlyPolicy,
  tool: string,
  rules: readonly PermissionRuleTriple[],
): boolean {
  return (
    policy.grantable &&
    (READ_ONLY_BASE_TOOLS.includes(tool) || AFT_READ_TOOLS.includes(tool)) &&
    deniesByName(rules, tool)
  )
}

/** Pure decision: may a read-only `agent` with this `policy` make this call? Never throws. */
export function decideReadOnlyCall(
  agent: string,
  policy: ReadOnlyPolicy,
  call: ReadOnlyCall,
): ReadOnlyVerdict {
  const { tool } = call
  const rules = call.rules ?? []
  if (typeof tool === 'string' && !deniesBuiltIn(policy, tool, rules)) {
    if (READ_ONLY_BASE_TOOLS.includes(tool)) return { allowed: true }
    if (policy.webfetch && tool === 'webfetch') {
      if (!deniesWebFetch(rules, call.input)) {
        return { allowed: true }
      }
      return {
        allowed: false,
        message: `The tool "${tool}" is refused: web fetch is denied for the ${agent} agent by its Systematic permission rule for webfetch.`,
      }
    }
    if (policy.grantable && isAdmittedBeyondBase(tool, call)) {
      return { allowed: true }
    }
  }
  const name = typeof tool === 'string' ? tool : 'unknown'
  return {
    allowed: false,
    message: `The tool "${name}" is not available to the read-only ${agent} agent. It may call only: ${allowedList(policy, rules)}.${reservedNamespaceNote(policy, call)}`,
  }
}
