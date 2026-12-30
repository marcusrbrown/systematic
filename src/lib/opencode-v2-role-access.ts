import type { Plugin } from '@opencode/plugin'
import type { PermissionRuleTriple, PlannedAgent } from './asset-plan.js'
import { diagnosticNotice } from './diagnostics.js'
import type { V2Installer } from './opencode-v2.js'
import { permissionMapToTriples } from './opencode-v2-permissions.js'
import { grantsTool } from './read-only-policy.js'

/**
 * The host API refusal. A Code Mode script can `fetch("opencode:///api/...")`,
 * which creates and prompts sessions among other things, and which the host
 * checks as the `opencode_api` permission on `METHOD /api/path`. It is not a
 * tool call, so the tool guard never sees it.
 *
 * Every bundled agent whose definition denies dispatch has that request turned
 * into a deny by one `permission.hook('evaluate')`, unless its Systematic rules
 * name `opencode_api` and allow the request. A session allow lifts the deny rule
 * the plan emits, and does not lift the hook. Hooks run in registration order on
 * one event, so another plugin registered later can change the decision.
 *
 * A host that checks the route under another action is left alone.
 */

const HOST_API_ACTION = 'opencode_api'

/** The host's own resource match, so a rule means here what it means there. */
function resourceMatches(pattern: string, resource: string): boolean {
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

/**
 * Whether these rules name `opencode_api` and allow `resource` (`METHOD /path`).
 * Of the rules that match the resource, read as `grantsTool` reads them: the
 * last one that names the action must allow it, so a blanket `*` allow is not
 * enough, and the last one of all must allow it, so a later blanket deny or ask
 * takes the allow back.
 */
export function allowsHostApiRequest(
  rules: readonly PermissionRuleTriple[],
  resource: string,
): boolean {
  return grantsTool(
    rules
      .filter((rule) => resourceMatches(rule.pattern, resource))
      .map((rule) => ({ ...rule, pattern: '*' })),
    HOST_API_ACTION,
  )
}

/** True when there is a resource and the rules allow every one. */
function allowsEveryResource(
  rules: readonly PermissionRuleTriple[],
  resources: ReadonlyArray<string>,
): boolean {
  return (
    resources.length > 0 &&
    resources.every((resource) => allowsHostApiRequest(rules, resource))
  )
}

type BarredAgents = ReadonlyMap<string, readonly PermissionRuleTriple[]>

/** Each agent barred from dispatch, with its Systematic rules in written order. */
function barredAgents(
  agents: Readonly<Record<string, PlannedAgent>>,
): BarredAgents {
  return new Map(
    Object.values(agents)
      .filter((planned) => planned.deniesDispatch === true)
      .map((planned) => [
        planned.name,
        planned.permission.kind === 'managed'
          ? planned.permission.rules
          : permissionMapToTriples(planned.config.permission),
      ]),
  )
}

/** The part of the host's permission event this hook reads and writes. */
interface PermissionRequest {
  readonly action: string
  readonly agent?: string | undefined
  readonly resources: ReadonlyArray<string>
  effect: 'allow' | 'ask' | 'deny'
  message?: string | undefined
}

/**
 * The hook body. It never throws: a fault while it decides a barred agent's
 * request refuses that request. `held` names the bundled names another plugin
 * defined, which are not this plugin's agents; it is read on every call.
 */
function refuseHostApi(
  agents: BarredAgents,
  held: ReadonlySet<string> | undefined,
): (request: PermissionRequest) => void {
  return (request) => {
    let deciding = false
    try {
      if (request.action !== HOST_API_ACTION) return
      const { agent } = request
      if (agent === undefined) return
      const rules = agents.get(agent)
      if (rules === undefined) return
      deciding = true
      if (held?.has(agent)) return
      const { resources } = request
      if (allowsEveryResource(rules, resources)) return
      request.effect = 'deny'
      request.message = `The host API request "${resources.join(', ')}" is not available to the ${agent} agent. An operator can allow it with a Systematic permission rule for opencode_api; a session allow does not.`
    } catch {
      if (deciding) request.effect = 'deny'
    }
  }
}

function notInstalled(report: Parameters<V2Installer>[0]['report']): void {
  report(
    'the host API refusal could not be installed; agents that may not dispatch are denied the host API by a permission rule only, which a session allow or a blanket overlay allow lifts',
    diagnosticNotice(
      'degraded',
      'host-api-refusal-unavailable',
      'host API',
      undefined,
      'The host API refusal is not installed; a session allow or a blanket overlay allow lifts the deny rule.',
    ),
  )
}

/**
 * Registers the hook for every location, a workspace one included: the request
 * it refuses reaches the host's API, not a file system.
 */
export const installRoleAccess: V2Installer = async ({
  ctx,
  snapshot,
  report,
}) => {
  const agents = barredAgents(snapshot.plan.agents)
  if (agents.size === 0) return
  // A host with no hook API is older than the permission this refuses, so it
  // has nothing to lose and nothing to report.
  const permission: Plugin.Context['permission'] | undefined = ctx.permission
  if (typeof permission?.hook !== 'function') return
  try {
    await permission.hook(
      'evaluate',
      refuseHostApi(agents, snapshot.heldAgentNames),
    )
  } catch {
    notInstalled(report)
  }
}
