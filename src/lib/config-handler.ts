import os from 'node:os'
import { resolve as resolvePath } from 'node:path'
import type { Config } from '@opencode-ai/plugin'
import type { AgentConfig } from '@opencode-ai/sdk'
import {
  type AssetPlan,
  buildAssetPlan,
  ORCHESTRATOR_AGENT,
  type PermissionRuleTriple,
  type PlannedAgent,
} from './asset-plan.js'
import { type LoadConfigOptions, loadConfigWithSources } from './config.js'
import {
  type DiagnosticReporter,
  diagnosticNotice,
  emitDiagnostic,
} from './diagnostics.js'
import { opencodeUserConfigDir } from './opencode-config-dir.js'
import { RESEARCHER_AGENT } from './read-only-policy.js'
import { formatSkillCommandName } from './skill-loader.js'
import { isRecord, type PermissionSetting } from './validation.js'

// The agent-description helpers moved to the shared asset plan; keep the
// long-standing import path working.
export { formatAgentDescription, toTitleCase } from './asset-plan.js'

export interface ConfigHandlerDeps {
  directory: string
  bundledSkillsDir: string
  bundledAgentsDir: string
  bundledCommandsDir: string
  /** Home directory for discovered-skill lookups. Defaults to `os.homedir()`; inject a temp dir in tests. */
  homeDir?: string
  /** OpenCode global config directory override for discovered-skill lookups. Defaults to `$XDG_CONFIG_HOME/opencode` when set, else `<homeDir>/.config/opencode`. */
  opencodeConfigDir?: string
  /**
   * Receives the hook's diagnostics, its own and those of its config load. Omit
   * to write them with `console.warn`.
   */
  report?: DiagnosticReporter
}

type CommandConfig = NonNullable<Config['command']>[string]

function isSystematicAgentConfig(agent: AgentConfig | undefined): boolean {
  const description = agent?.description
  return (
    typeof description === 'string' && /\(.* - Systematic\)$/.test(description)
  )
}

/**
 * Security-sensitive bundled agents already written about, one notice per agent
 * and project directory per process: the hook runs on every config load, and
 * one warning is enough.
 */
const reportedSecuritySensitiveAgents = new Set<string>()

/** The routing another config entry supplied for a security-sensitive agent. */
interface ForeignRouting {
  readonly model?: string
  readonly variant?: string
}

/**
 * Routing taken from another entry, by host config object and agent name. The
 * hook replaces `config.agent` on every run, so after the first run the entry
 * in place is this hook's own output and no longer shows what the other entry
 * set. The config object is the one thing that stays the same across reruns.
 */
let foreignRoutingByConfig = new WeakMap<object, Map<string, ForeignRouting>>()

/** Clear the once-per-process notice record and captured routing. For tests. */
export function resetSecuritySensitiveAgentNotices(): void {
  reportedSecuritySensitiveAgents.clear()
  foreignRoutingByConfig = new WeakMap()
}

function isSystematicCommandConfig(
  command: CommandConfig | undefined,
): boolean {
  const description = command?.description
  return (
    typeof description === 'string' && description.startsWith('(Systematic) ')
  )
}

/**
 * Merge emitted entries into the host's. A key the host already has keeps its
 * entry, unless `shouldDropExisting` says it is prior Systematic output or
 * `enforceOver` returns a replacement for it. `enforceOver` is for the entries
 * Systematic must not defer on; it sees the entry in place and the emitted one.
 */
function mergeSystematicEntries<T>(
  existing: Record<string, T> | undefined,
  emitted: Record<string, T>,
  shouldDropExisting: (key: string, value: T | undefined) => boolean,
  enforceOver?: (key: string, present: T, emitted: T) => T,
): Record<string, T> {
  const merged: Record<string, T> = { ...(existing ?? {}) }

  for (const [key, value] of Object.entries(existing ?? {})) {
    if (shouldDropExisting(key, value)) {
      delete merged[key]
    }
  }

  for (const [key, value] of Object.entries(emitted)) {
    if (Object.hasOwn(merged, key)) {
      if (enforceOver !== undefined) {
        merged[key] = enforceOver(key, merged[key] as T, value)
      }
      continue
    }
    merged[key] = value
  }

  return merged
}

/**
 * Bundled agents whose safety is their own definition: the permission denies,
 * the tool limits and the prompt. Another entry of the same name must never
 * replace it. The names come from the shared read-only policy, the same list
 * the v2 tool guard keys on, so the two harnesses name the same agents.
 */
function isSecuritySensitiveAgent(
  name: string,
  protectedNames: readonly string[],
): boolean {
  return protectedNames.includes(name)
}

/** The string `model` and `variant` of another entry, nothing else. */
function readForeignRouting(entry: AgentConfig | undefined): ForeignRouting {
  if (!isRecord(entry)) return {}
  const { model, variant } = entry
  return {
    ...(typeof model === 'string' ? { model } : {}),
    ...(typeof variant === 'string' ? { variant } : {}),
  }
}

/** One warning per project directory and agent. It never prints the other entry. */
function reportForeignDefinition(
  name: string,
  directory: string,
  report: DiagnosticReporter | undefined,
): void {
  const key = `${resolvePath(directory)}\0${name}`
  if (reportedSecuritySensitiveAgents.has(key)) return
  reportedSecuritySensitiveAgents.add(key)
  emitDiagnostic(
    report,
    console.warn,
    `[systematic] agent "${name}" is also defined by another config entry; applied Systematic's read-only definition and kept only that entry's model and variant.`,
    diagnosticNotice('fixable', 'agent-definition-replaced', name),
  )
}

/**
 * The entry for a security-sensitive agent another config entry also defines.
 * Systematic's definition wins whole; only `model` and `variant` come from the
 * other entry, because a model choice cannot widen what the agent may do. The
 * other entry's `permission` and `tools` are not merged: a merge could only
 * add to the agent's reach. The other entry's routing wins over a Systematic
 * overlay's, on the first run and on every rerun.
 *
 * An entry carrying the Systematic marker is this hook's own earlier output. It
 * contributes nothing, so an overlay change or `model: null` applies on a
 * rerun; routing from a genuinely other entry is reapplied from the copy taken
 * on first sight. The warning never prints the other entry's contents.
 */
function enforceSecuritySensitiveAgent(
  config: object,
  name: string,
  present: AgentConfig | undefined,
  emitted: AgentConfig,
  protectedNames: readonly string[],
  directory: string,
  report: DiagnosticReporter | undefined,
): AgentConfig {
  if (!isSecuritySensitiveAgent(name, protectedNames)) return present ?? emitted

  const captured = foreignRoutingByConfig.get(config) ?? new Map()
  foreignRoutingByConfig.set(config, captured)

  let foreign: ForeignRouting | undefined
  if (isSystematicAgentConfig(present)) {
    foreign = captured.get(name)
  } else {
    foreign = readForeignRouting(present)
    captured.set(name, foreign)
    reportForeignDefinition(name, directory, report)
  }

  const result: AgentConfig = { ...emitted }
  if (foreign?.model !== undefined) result.model = foreign.model
  if (foreign?.variant !== undefined) result.variant = foreign.variant
  return result
}

/**
 * Per-tool permission rule map as actually emitted by {@link foldPermissionRulesToV1Map}:
 * each key is a match pattern (`'*'` or an exact name) mapped to a setting.
 */
export type AgentPermissionRuleMap = Record<string, PermissionSetting>

/**
 * Agent permission shape as emitted onto `AgentConfig.permission`, narrowed at
 * this module's boundary to include `skill`. The `@opencode-ai/sdk` v1 `Config`
 * type this module targets omits `skill` from `AgentConfig['permission']`
 * (it only appears on the SDK's v2 `PermissionRuleConfig` surface), but
 * `toV1AgentConfig` genuinely writes a `skill` rule map identical in shape
 * to `bash`. This type documents and reads that
 * real runtime shape without migrating the module to the v2 type surface.
 *
 * `foldPermissionRulesToV1Map` emits a rule map for whatever permission key
 * appears in the rule list — not just the named keys below (e.g. `task`, per
 * `PermissionConfig` in validation.ts and the `task` overlay field applied in
 * the asset plan's overlay pass). The named keys stay for documentation of
 * the common cases; the index signature covers every other emitted tool key.
 */
export interface EmittedAgentPermission {
  edit?: AgentPermissionRuleMap
  bash?: AgentPermissionRuleMap
  webfetch?: AgentPermissionRuleMap
  doom_loop?: AgentPermissionRuleMap
  external_directory?: AgentPermissionRuleMap
  skill?: AgentPermissionRuleMap
  readonly [tool: string]: AgentPermissionRuleMap | undefined
}

/**
 * Read an agent's emitted permission map, narrowed to include `skill` (see
 * {@link EmittedAgentPermission}). Use this instead of `AgentConfig['permission']`
 * when a caller needs to observe the `skill` rule map this module writes.
 */
export function readEmittedAgentPermission(
  agent: AgentConfig | undefined,
): EmittedAgentPermission | undefined {
  if (agent?.permission === undefined) return undefined
  return agent.permission as EmittedAgentPermission
}

type V1Entry = Map<string, PermissionSetting>

/** Today's grouping: names by first appearance, a repeated pattern moves to the end. */
function groupByPermission(
  rules: readonly PermissionRuleTriple[],
): Map<string, V1Entry> {
  const grouped = new Map<string, V1Entry>()
  for (const { permission, pattern, setting } of rules) {
    const entry = grouped.get(permission) ?? new Map()
    entry.delete(pattern)
    entry.set(pattern, setting)
    grouped.set(permission, entry)
  }
  return grouped
}

/**
 * The list with the `systematic:`-prefixed allow written after each bare allow
 * a managed `skills` list wrote. Only a rule that survives, the last one for its
 * permission and pattern, is mirrored. The list is the later layer, so it wins
 * over a prefixed rule written before it, and the mirror is still left out when
 * the user wrote a deny or ask for the prefixed name after the list. A rule a
 * later rule replaces is not mirrored.
 */
function withSkillMirrors(
  rules: readonly PermissionRuleTriple[],
): PermissionRuleTriple[] {
  const survivorIndex = new Map<string, number>()
  rules.forEach((rule, index) => {
    survivorIndex.set(JSON.stringify([rule.permission, rule.pattern]), index)
  })

  const mirrored: PermissionRuleTriple[] = []
  rules.forEach((rule, index) => {
    mirrored.push(rule)
    if (
      rule.permission !== 'skill' ||
      rule.setting !== 'allow' ||
      !rule.fromSkillsList ||
      survivorIndex.get(JSON.stringify([rule.permission, rule.pattern])) !==
        index
    ) {
      return
    }
    const prefixed = formatSkillCommandName(rule.pattern)
    if (prefixed === rule.pattern) return
    const laterIndex =
      survivorIndex.get(JSON.stringify(['skill', prefixed])) ?? -1
    const later = rules[laterIndex]
    if (
      laterIndex > index &&
      later !== undefined &&
      !later.fromSkillsList &&
      later.setting !== 'allow'
    ) {
      return
    }
    mirrored.push({ permission: 'skill', pattern: prefixed, setting: 'allow' })
  })
  return mirrored
}

function toObjectMap(
  grouped: ReadonlyMap<string, V1Entry>,
): Record<string, Record<string, PermissionSetting>> {
  const folded: Record<string, Record<string, PermissionSetting>> = {}
  for (const [permission, entry] of grouped) {
    folded[permission] = Object.fromEntries(entry)
  }
  return folded
}

/** Whether the language lists an entry's keys in the order they were written. */
function keepsWrittenOrder(entry: V1Entry): boolean {
  const written = [...entry.keys()]
  return Object.keys(Object.fromEntries(entry)).every(
    (key, index) => key === written[index],
  )
}

/**
 * Whether the copies changed what v1's tool-output check finds. v1 adds its own
 * allow for its tool-output directory unless an `external_directory` deny names
 * exactly that directory's glob, so for such a pattern the lowered entry must
 * hold a deny exactly when the user's own rules did.
 */
function changesToolOutputDeny(
  permission: string,
  own: V1Entry,
  lowered: V1Entry,
): boolean {
  if (permission !== 'external_directory') return false
  const patterns = new Set([...own.keys(), ...lowered.keys()])
  return [...patterns].some(
    (pattern) =>
      /[\\/]tool-output[\\/]\*$/.test(pattern) &&
      (own.get(pattern) === 'deny') !== (lowered.get(pattern) === 'deny'),
  )
}

/** A name's own rules and each `*` rule, in written order, last setting per pattern. */
function withStarCopies(
  rules: readonly PermissionRuleTriple[],
  permission: string,
): V1Entry {
  const entry: V1Entry = new Map()
  for (const rule of rules) {
    if (rule.permission !== permission && rule.permission !== '*') continue
    entry.delete(rule.pattern)
    entry.set(rule.pattern, rule.setting)
  }
  return entry
}

/**
 * Whether two of these permission names can match the same tool on v1.
 *
 * This is a safe over-estimate, not v1's matcher. A name that holds a wildcard,
 * such as `mcp_*`, is taken to overlap every name that starts with the text
 * before its first wildcard. Names are compared without regard to case or to
 * slash direction, as v1 does on Windows, and that text loses trailing spaces
 * because v1 lets a trailing ` *` match nothing. Two wildcard names are taken
 * to overlap without comparing them.
 */
function canMatchOneTool(names: readonly string[]): boolean {
  const plain = names.map((name) => name.toLowerCase().replaceAll('\\', '/'))
  const wildcards = plain.filter((name) => /[*?]/.test(name))
  if (wildcards.length > 1) return true
  if (new Set(plain).size < plain.length) return true
  return wildcards.some((wildcard) => {
    const start = wildcard.slice(0, wildcard.search(/[*?]/)).trimEnd()
    return plain.some((name) => name !== wildcard && name.startsWith(start))
  })
}

/**
 * Whether a name has a rule written after the first rule of a later name that
 * can match the same tool (see {@link canMatchOneTool}). v1 applies each name's
 * rules at the name's first position, so that later rule would be applied
 * before the other name's rules and could lose to them. A finally denied name
 * (see {@link isFinallyDenied}) is left out: its entry is emitted last, so its
 * tool is answered as written.
 */
function interleavesOverlappingNames(
  rules: readonly PermissionRuleTriple[],
): boolean {
  const first = new Map<string, number>()
  const last = new Map<string, number>()
  rules.forEach((rule, index) => {
    if (rule.permission === '*') return
    if (isFinallyDenied(rules, rule.permission)) return
    if (!first.has(rule.permission)) first.set(rule.permission, index)
    last.set(rule.permission, index)
  })
  const names = [...first.keys()]
  return names.some((earlier, i) =>
    names
      .slice(i + 1)
      .some(
        (later) =>
          (last.get(earlier) ?? 0) > (first.get(later) ?? 0) &&
          canMatchOneTool([earlier, later]),
      ),
  )
}

/**
 * The grouped map, rewritten so a rule named `*` also answers inside each named
 * entry written before it, or `undefined` when an entry cannot hold that order.
 *
 * v1 flattens the map one name after another. A `*` rule matches every name, so
 * a `*` rule written after a name's first rule would otherwise land before it.
 * The `*` entry goes first. A name with a `*` rule written after its first rule
 * lists, from that first rule on, its own rules and a copy of each `*` rule.
 *
 * Copying is sound only when no two named entries match the same tool: a copy
 * in the later entry would override the earlier one. So when a copy is needed
 * and two names can match one tool (see {@link canMatchOneTool}), the result is
 * `undefined`, as it is when an integer-like pattern would make the language
 * reorder an entry, or when a copy would change what v1's tool-output check
 * finds (see {@link changesToolOutputDeny}).
 */
function lowerStarRules(
  rules: readonly PermissionRuleTriple[],
  grouped: ReadonlyMap<string, V1Entry>,
): Map<string, V1Entry> | undefined {
  const lowered = new Map<string, V1Entry>()
  const star = grouped.get('*')
  if (star) lowered.set('*', star)
  const namesOverlap = canMatchOneTool(
    [...grouped.keys()].filter((permission) => permission !== '*'),
  )
  for (const [permission, own] of grouped) {
    if (permission === '*') continue
    const first = rules.findIndex((rule) => rule.permission === permission)
    const copiesStar = rules.some(
      (rule, index) => index > first && rule.permission === '*',
    )
    if (!copiesStar) {
      lowered.set(permission, own)
      continue
    }
    if (namesOverlap) return undefined
    const entry = withStarCopies(rules.slice(first), permission)
    if (!keepsWrittenOrder(entry)) return undefined
    if (changesToolOutputDeny(permission, own, entry)) return undefined
    lowered.set(permission, entry)
  }
  return lowered
}

/** Whether a rule under one of these names can apply to a tool the other names. */
function mayMatchSameTool(one: string, other: string): boolean {
  return (
    one === '*' ||
    other === '*' ||
    !isAscii(one) ||
    !isAscii(other) ||
    canMatchOneTool([one, other])
  )
}

/** v1's case-insensitive matching is compared here for ASCII names only. */
function isAscii(name: string): boolean {
  return !/[^\x20-\x7e]/.test(name)
}

/**
 * Whether the written order denies this name's tool outright, in a way v1 can
 * be made to keep: the name holds no wildcard, its last written rule is a deny
 * of every resource, and no rule written after that can apply to it. A name the
 * language would list first whatever its position (an integer-like key) does
 * not count, because its entry cannot be moved. A name outside ASCII is taken
 * to apply to every tool, because its case-insensitive matches are not compared
 * here.
 */
function isFinallyDenied(
  rules: readonly PermissionRuleTriple[],
  name: string,
): boolean {
  if (/[*?]/.test(name) || /^(0|[1-9]\d*)$/.test(name)) return false
  const last = rules.findLastIndex((rule) => rule.permission === name)
  const rule = rules[last]
  if (rule?.pattern !== '*' || rule.setting !== 'deny') return false
  return !rules
    .slice(last + 1)
    .some((later) => mayMatchSameTool(later.permission, name))
}

/**
 * The map with each finally denied name (see {@link isFinallyDenied}) moved to
 * the end when a later entry could apply to its tool. The deny is then the last
 * match for that tool. An exact name applies to its own tool only, so no other
 * tool's answer changes.
 */
function withFinalDeniesLast(
  rules: readonly PermissionRuleTriple[],
  entries: ReadonlyMap<string, V1Entry>,
): ReadonlyMap<string, V1Entry> {
  const names = [...entries.keys()]
  const moved = names.filter(
    (name, position) =>
      isFinallyDenied(rules, name) &&
      names.slice(position + 1).some((later) => mayMatchSameTool(later, name)),
  )
  if (moved.length === 0) return entries
  const ordered = new Map(entries)
  for (const name of moved) {
    const entry = ordered.get(name)
    if (entry === undefined) continue
    ordered.delete(name)
    ordered.set(name, entry)
  }
  return ordered
}

/**
 * Lower the shared core's written permission list to the v1 object map.
 *
 * The list is the rules in the order the layers wrote them, with the last
 * matching rule winning. v1 holds one entry per permission name, so the fold
 * groups the list by name, a repeated pattern moving to the end of its entry.
 * When no rule is named `*`, that grouping is the whole answer. A rule named
 * `*` matches every name, so a `*` rule written between two rules for one name
 * is copied into that name's entry (see {@link lowerStarRules}). When that
 * cannot be done soundly, because an integer-like pattern would make the
 * language reorder such an entry, another name holds a wildcard, or a copy would
 * add or replace a deny of the host's tool-output directory, no copy is made
 * and `onFallback` is called.
 *
 * On every path, a name that ends on a deny of every resource is emitted last
 * when a later entry could apply to it (see {@link withFinalDeniesLast}). That
 * is the only change to the grouping on the fallback path and when no rule is
 * named `*`.
 *
 * `onFallback` is also called, with the output unchanged, when two names that
 * can match one tool have rules written in between each other and neither was
 * moved last (see {@link interleavesOverlappingNames}).
 *
 * Integer-like keys are hoisted by a plain object, so a skills list such as
 * `['10', 'alpha', '2']` becomes `{2, 10, *, alpha}` here even though the list
 * kept true order. That is v1 behavior pinned by the v1 golden tests and is
 * reproduced on purpose. Returns `undefined` for an empty list.
 *
 * v1 has two skill tools that ask permission under two names: the native
 * `skill` tool with the bare name, `systematic_skill` with `systematic:<name>`.
 * A rule reaches only the tool whose form it uses. A bare allow whose rule came
 * from a managed `skills` list (`fromSkillsList`) is followed by the same allow
 * for the prefixed form, so the list reaches both tools. A rule the user wrote
 * by hand is never mirrored. The list is a later layer than any prefixed rule
 * written before it, so the mirror overrides that rule; a deny or ask the user
 * writes for the prefixed name after the list still wins, and no mirror is
 * added. A hand-written prefixed allow agrees with the mirror, so
 * the mirror still moves it after the list's `*` deny. Only the last rule
 * written for a name and pattern is mirrored.
 */
export function foldPermissionRulesToV1Map(
  rules: readonly PermissionRuleTriple[],
  onFallback?: () => void,
): Record<string, Record<string, PermissionSetting>> | undefined {
  const written = withSkillMirrors(rules)
  const grouped = groupByPermission(written)
  const hasStar = grouped.has('*')
  const lowered = hasStar ? lowerStarRules(written, grouped) : grouped
  if (lowered === undefined || interleavesOverlappingNames(written)) {
    onFallback?.()
  }

  const folded = toObjectMap(withFinalDeniesLast(written, lowered ?? grouped))
  return Object.keys(folded).length > 0 ? folded : undefined
}

/**
 * The folded map with each trailing deny written over any entry of its name and
 * placed last, in order. Every trailing rule is an exact-name deny of every
 * resource, so each is one `{ '*': 'deny' }` entry.
 */
function withTrailingDenies(
  folded: Record<string, Record<string, PermissionSetting>> | undefined,
  trailing: readonly PermissionRuleTriple[],
): Record<string, Record<string, PermissionSetting>> | undefined {
  if (trailing.length === 0) return folded
  const map = { ...folded }
  for (const rule of trailing) {
    delete map[rule.permission]
    map[rule.permission] = { [rule.pattern]: rule.setting }
  }
  return map
}

/**
 * Turn a planned agent into the v1 `config.agent` entry. A managed
 * permission replaces the agent's own permission in place (key position is
 * kept) or removes it when the folded map is empty. `reported` holds the
 * agents already warned about, so a repeat run stays quiet.
 */
export function toV1AgentConfig(
  planned: PlannedAgent,
  reported: Set<string> = new Set(),
  report?: DiagnosticReporter,
): AgentConfig {
  const result: AgentConfig = { ...planned.config }
  if (planned.permission.kind === 'unmanaged') return result

  // Exact-name denies the plan marks as the last word stay out of the lowering:
  // a wildcard rule such as `systematic_*` beside them would push it into the
  // grouped fallback and cost an agent a rule it wrote. They replace any entry
  // of the same name and come last.
  const { rules, trailingDenies = 0 } = planned.permission
  const written = trailingDenies > 0 ? rules.slice(0, -trailingDenies) : rules
  const trailing = trailingDenies > 0 ? rules.slice(-trailingDenies) : []
  const folded = foldPermissionRulesToV1Map(written, () => {
    if (reported.has(planned.name)) return
    reported.add(planned.name)
    emitDiagnostic(
      report,
      console.warn,
      `[systematic] agent "${planned.name}" has permission rules whose written order OpenCode v1 cannot hold, so a later rule may lose to an earlier one; the rules are applied grouped by permission name. Causes: two permission names that can match one tool with rules written in between each other or before a rule named *, an integer-like pattern that would be reordered, or a deny of the tool-output directory that would be added or replaced. Writing exact tool names in place of wildcard names avoids the first.`,
      diagnosticNotice(
        'fixable',
        'permission-order-not-kept',
        planned.name,
        undefined,
        `Agent "${planned.name}" has permission rules that OpenCode v1 cannot keep in order. Use exact tool names instead of wildcard names.`,
      ),
    )
  })
  const permission = withTrailingDenies(folded, trailing)
  if (permission) {
    result.permission = permission as AgentConfig['permission']
  } else {
    delete result.permission
  }
  return result
}

/**
 * Agents OpenCode v1 always defines for a command to name: `build`, `plan`,
 * `general` and `explore` (`packages/opencode/src/agent/agent.ts` at v1.19.4).
 * The host also keeps three hidden internal agents (`compaction`, `title`,
 * `summary`); a skill has no reason to route there, so they are left out.
 */
const OPENCODE_V1_BUILT_IN_AGENTS = [
  'build',
  'plan',
  'general',
  'explore',
] as const

/** The built-ins above that run only as a child: the host refuses them as a default. */
const OPENCODE_V1_BUILT_IN_SUBAGENTS: readonly string[] = ['general', 'explore']

/**
 * The host config with the one top-level key this hook may write that the v1
 * SDK types leave out. The host reads it all the same.
 */
type ConfigWithDefaultAgent = Config & { default_agent?: string }

/**
 * Whether OpenCode would run `name` only as a child: its entry says
 * `mode: subagent`, or it has no `mode` and is a built-in subagent (an entry
 * of the same name merges over the built-in, which keeps its mode). An unknown
 * name is not a subagent here; the host reports that one itself.
 */
function namesSubagent(
  agents: Record<string, AgentConfig | undefined> | undefined,
  name: string,
): boolean {
  const mode = agents?.[name]?.mode
  if (mode !== undefined) return mode === 'subagent'
  return OPENCODE_V1_BUILT_IN_SUBAGENTS.includes(name)
}

/**
 * Make the plan's default agent the host's default, but never over a choice
 * the user made. The host refuses a subagent as the default, so a
 * `default_agent` that names one is replaced; a primary agent, `build` and an
 * unknown name are left alone.
 */
function applyDefaultAgent(
  config: ConfigWithDefaultAgent,
  planned: string | undefined,
): void {
  if (planned === undefined) return
  const named = config.default_agent
  if (named === undefined || namesSubagent(config.agent, named)) {
    config.default_agent = planned
  }
}

/**
 * Agent names a command can route to once every plugin has merged its agents:
 * the built-ins plus every key of `config.agent`, except an agent switched off
 * with `disable: true`, which the host removes. The host matches names exactly.
 */
function knownAgentNames(
  agents: Record<string, AgentConfig | undefined> | undefined,
): Set<string> {
  const known = new Set<string>(OPENCODE_V1_BUILT_IN_AGENTS)
  for (const [name, agent] of Object.entries(agents ?? {})) {
    if (agent?.disable === true) known.delete(name)
    else known.add(name)
  }
  return known
}

/** Why a declared agent cannot be passed on, or `undefined` when it can. */
function agentProblem(
  agent: string,
  isSubtask: boolean,
  known: ReadonlySet<string>,
): string | undefined {
  if (!isSubtask) {
    return `sets agent "${agent}" but does not run as a subtask (context: fork or subtask: true)`
  }
  return known.has(agent)
    ? undefined
    : `sets agent "${agent}", which is not an OpenCode agent`
}

/**
 * Why a declared model cannot be passed on, or `undefined` when it can. The
 * shape is `provider/model` with both sides non-empty; whether the provider
 * exists is the host's call.
 */
function modelProblem(model: string): string | undefined {
  const slash = model.indexOf('/')
  return slash > 0 && slash < model.length - 1
    ? undefined
    : `sets model "${model}", which is not in provider/model form`
}

const IGNORED_ROUTING_HINT =
  'it is ignored. Write an OpenCode command to route it.'

/**
 * Copy the routing a discovered skill declared onto its emitted command, but
 * only the parts OpenCode v1 can run. A value the host would reject (an unknown
 * agent, a model that is not `provider/model`) would make the whole command
 * fail, so it is dropped with one warning instead.
 *
 * - `subtask` passes through as declared, `false` included.
 * - `agent` passes only for a subtask, and only when it names a known agent.
 * - `model` passes only in `provider/model` form.
 *
 * A command that is not the one this hook emitted (a user command of the same
 * name won the merge) is left alone, and nothing is reported for it.
 */
function applyDiscoveredRouting(
  config: Config,
  plan: AssetPlan,
  reported: Set<string>,
  report: DiagnosticReporter | undefined,
): void {
  const known = knownAgentNames(
    config.agent as Record<string, AgentConfig | undefined> | undefined,
  )
  const drop = (name: string, field: string, reason: string): void => {
    const key = `${name}\0${field}`
    if (reported.has(key)) return
    reported.add(key)
    emitDiagnostic(
      report,
      console.warn,
      `[systematic] skill "${name}" ${reason}; ${IGNORED_ROUTING_HINT}`,
      diagnosticNotice(
        'fixable',
        'skill-routing-ignored',
        `${name}.${field}`,
        undefined,
        `Skill "${name}": its ${field} setting is ignored. Write an OpenCode command to route it.`,
      ),
    )
  }

  for (const [name, declared] of Object.entries(plan.discoveredRouting)) {
    const command = config.command?.[name]
    if (command === undefined || command !== plan.commands[name]) continue

    const { agent, model, subtask } = declared
    if (agent !== undefined) {
      const problem = agentProblem(agent, subtask === true, known)
      if (problem === undefined) command.agent = agent
      else drop(name, 'agent', problem)
    }
    if (model !== undefined) {
      const problem = modelProblem(model)
      if (problem === undefined) command.model = model
      else drop(name, 'model', problem)
    }
    if (subtask !== undefined) command.subtask = subtask
  }
}

/** What one run of the config hook emitted. */
export interface ConfigHandlerResult {
  /**
   * Whether the plan emitted the bundled orchestrator into this host config.
   * False when it is disabled, when the host or the user already defines an
   * agent of that name, or when the plan could not be built (the hook throws
   * then and returns nothing). The adapter registers child control from this
   * and nothing else.
   */
  readonly orchestratorEmitted: boolean
}

/**
 * Create the config hook handler for the Systematic plugin.
 *
 * This injects bundled agents, skills (as commands), and commands into
 * OpenCode's configuration.
 *
 * Bundled content is loaded and then tuned with Systematic agent overlays.
 * Existing native OpenCode agents with the same emitted key are preserved as
 * replacements for bundled agents. The exception is a security-sensitive agent
 * (see {@link isSecuritySensitiveAgent}): its Systematic definition is applied
 * over any other entry of the same name, keeping only that entry's model and
 * variant.
 */
export function createConfigHandler(deps: ConfigHandlerDeps) {
  const {
    directory,
    bundledSkillsDir,
    bundledAgentsDir,
    bundledCommandsDir,
    report,
  } = deps
  const homeDir = deps.homeDir ?? os.homedir()
  const opencodeConfigDir =
    deps.opencodeConfigDir ?? opencodeUserConfigDir(homeDir)
  const opencodeConfigDirOverride =
    process.env.OPENCODE_CONFIG_DIR?.trim() || undefined
  // Routing warnings already written, so a repeat run of this hook stays quiet.
  const reportedRouting = new Set<string>()
  const reportedPermissionFallback = new Set<string>()
  // Guarded, since a sink that throws fails the load. The loader passes a
  // notice with every warning; its public sink type leaves it optional.
  const loadSink: LoadConfigOptions['warningSink'] =
    report &&
    ((line, notice) => {
      if (notice) emitDiagnostic(report, console.warn, line, notice)
    })

  return async (config: Config): Promise<ConfigHandlerResult> => {
    // An invalid user-level config throws here, before any plan is built (not fail-open).
    // The same home and user config dir feed the asset plan below, so config and
    // plan resolve one user directory.
    const { config: systematicConfig, overlays } = loadConfigWithSources(
      directory,
      { homeDir, userConfigDir: opencodeConfigDir, warningSink: loadSink },
    )
    const existingAgents = { ...(config.agent ?? {}) }
    const existingCommands = { ...(config.command ?? {}) }
    // The researcher is never a native replacement: its own definition is
    // applied over any entry of the same name (see below). Every other bundled
    // agent, the read-only roles included, gives way to an agent of its name
    // that the host or the user already defined, and a seat that clashes with
    // one is a collision the plan reports.
    const protectedNames = [RESEARCHER_AGENT]
    const nativeAgentNames = Object.entries(existingAgents)
      .filter(
        ([name, agent]) =>
          !isSystematicAgentConfig(agent) &&
          !isSecuritySensitiveAgent(name, protectedNames),
      )
      .map(([name]) => name)

    const plan = buildAssetPlan({
      config: systematicConfig,
      overlays,
      nativeAgentNames,
      directory,
      bundledSkillsDir,
      bundledAgentsDir,
      bundledCommandsDir,
      homeDir,
      opencodeConfigDir,
      opencodeConfigDirOverride,
      host: 'opencode-v1',
    })
    const bundledAgents: Record<string, AgentConfig> = Object.fromEntries(
      Object.entries(plan.agents).map(([name, planned]) => [
        name,
        toV1AgentConfig(planned, reportedPermissionFallback, report),
      ]),
    )

    // The drop predicate uses the explicit emitted-key set instead of
    // `Object.hasOwn(bundledAgents, key)` so the invariant ("only drop a prior
    // entry when this hook is emitting a replacement") is self-evident and
    // independent of how `collectAgents` builds its result. The
    // `isSystematicAgentConfig` regex matches descriptions ending with
    // `(<Name> - Systematic)`; this is a heuristic, not ownership proof. A
    // user-authored agent with a Systematic-styled description can be treated
    // as prior Systematic output. Acceptable today because the false-positive
    // only triggers when the user also reuses an emitted key — which already
    // signals an intentional override.
    const bundledAgentKeys = new Set(Object.keys(bundledAgents))
    config.agent = mergeSystematicEntries(
      existingAgents as Record<string, AgentConfig>,
      bundledAgents,
      (key, agent) =>
        bundledAgentKeys.has(key) &&
        isSystematicAgentConfig(agent) &&
        !isSecuritySensitiveAgent(key, protectedNames),
      (key, present, emitted) =>
        enforceSecuritySensitiveAgent(
          config,
          key,
          present,
          emitted,
          protectedNames,
          directory,
          report,
        ),
    )

    // Only with the orchestrator emitted does the plan name a default;
    // otherwise (disabled, or replaced by a host agent of that name) the host
    // config's `default_agent` is not touched.
    applyDefaultAgent(config, plan.defaultAgent)

    // Bundled commands/skills carry the `(Systematic) ` marker and are
    // dropped-then-re-emitted every load (refresh semantics). Discovered-skill
    // commands are intentionally UNMARKED — they're the user's own skills,
    // not Systematic's — so they're add-if-absent and never refreshed or
    // cleaned up across reloads. That's fine: OpenCode rebuilds config
    // in-memory on every launch, so a deleted skill just isn't re-emitted;
    // nothing stale persists to disk.
    config.command = mergeSystematicEntries(
      existingCommands as Record<string, CommandConfig>,
      plan.commands,
      (_key, command) => isSystematicCommandConfig(command),
    )
    applyDiscoveredRouting(config, plan, reportedRouting, report)

    // skills.paths exists at runtime (v2 SDK types) but not in our v1 import
    registerSkillsPaths(config, plan.skillsDir)

    // The whole bundled skills directory is registered above, so OpenCode's
    // native `skill` tool would still list and load a disabled skill.
    denyDisabledSkills(config, systematicConfig.disabled_skills)

    return {
      orchestratorEmitted: Object.hasOwn(plan.agents, ORCHESTRATOR_AGENT),
    }
  }
}

/**
 * The deny rules this hook added to a config object, and the rule maps it wrote
 * them into. A deny on a bare name looks the same as one the user wrote, so the
 * hook remembers which it added and removes only those when a skill is enabled
 * again. The record is trusted only while `permission` and `permission.skill`
 * are still the same objects: if either was replaced, the user's map is not
 * ours and nothing in it is removed.
 */
interface OwnedSkillDenies {
  permission: RuleMap
  skill: RuleMap
  patterns: readonly string[]
}

const ownedSkillDenies = new WeakMap<object, OwnedSkillDenies>()

type RuleMap = Record<string, unknown>

/** The top-level `permission` as a rule map; a string shorthand becomes its `*` rule. */
function readPermissionMap(host: RuleMap): RuleMap {
  if (isRecord(host.permission)) return host.permission
  return typeof host.permission === 'string' ? { '*': host.permission } : {}
}

/** The `permission.skill` rule map; a string shorthand becomes its `*` rule. */
function readSkillRuleMap(permission: RuleMap): RuleMap {
  if (isRecord(permission.skill)) return permission.skill
  return typeof permission.skill === 'string' ? { '*': permission.skill } : {}
}

/** The bare name and, when it differs, the `systematic:` name of each skill. */
function skillDenyPatterns(skills: readonly string[]): string[] {
  return [...new Set(skills.flatMap((s) => [s, formatSkillCommandName(s)]))]
}

/**
 * Deny each disabled bundled skill for the native `skill` tool (bare name) and
 * for `systematic_skill` (`systematic:<name>`), at the top level of the
 * host config. Per-agent managed allows still override it.
 *
 * Re-running refreshes the denies: the ones added last time are removed first,
 * so a skill that is enabled again loses its denies and a repeat run changes
 * nothing. A rule the user already wrote for the same name is left alone, and
 * is not removed later. If the user replaced `permission` or `permission.skill`
 * since the last run, nothing is removed from the new map. A config with
 * nothing disabled is not touched.
 */
function denyDisabledSkills(
  config: Config,
  disabledSkills: readonly string[],
): void {
  const host = config as RuleMap
  const owned = ownedSkillDenies.get(config)
  const current = isRecord(host.permission) ? host.permission : undefined
  const stillOurs =
    owned !== undefined &&
    owned.permission === current &&
    owned.skill === current.skill
  const previous = stillOurs ? owned.patterns : []
  const wanted = skillDenyPatterns(disabledSkills)
  if (previous.length === 0 && wanted.length === 0) {
    ownedSkillDenies.delete(config)
    return
  }

  const permission = readPermissionMap(host)
  const skill = readSkillRuleMap(permission)

  for (const pattern of previous) {
    if (skill[pattern] === 'deny') delete skill[pattern]
  }
  const added = wanted.filter((pattern) => !Object.hasOwn(skill, pattern))
  for (const pattern of added) skill[pattern] = 'deny'

  if (Object.keys(skill).length > 0) permission.skill = skill
  else delete permission.skill
  if (Object.keys(permission).length > 0) host.permission = permission
  else delete host.permission

  if (added.length > 0) {
    ownedSkillDenies.set(config, { permission, skill, patterns: added })
  } else {
    ownedSkillDenies.delete(config)
  }
}

// Config.skills exists in v2 SDK types but not v1 — bridge until import upgrade
type ConfigWithSkills = Config & {
  skills?: { paths?: string[] }
}

/** Register a directory for OpenCode's native skill discovery (`skill` tool). */
export function registerSkillsPaths(config: Config, skillsDir: string): void {
  const extended = config as ConfigWithSkills
  const paths = extended.skills?.paths ?? []
  const nextPaths = removeSystematicSkillPaths(paths)
  if (!nextPaths.includes(skillsDir)) nextPaths.push(skillsDir)
  extended.skills = {
    ...extended.skills,
    paths: nextPaths,
  }
}

function removeSystematicSkillPaths(paths: string[]): string[] {
  return paths.filter((path) => !isSystematicSkillPath(path))
}

function isSystematicSkillPath(path: string): boolean {
  const normalizedPath = normalizePath(path)
  return (
    normalizedPath.endsWith('/.config/opencode/systematic/skills') ||
    normalizedPath.endsWith('/.cache/opencode/systematic/skills') ||
    normalizedPath.endsWith('/.local/share/opencode/systematic/skills') ||
    normalizedPath.endsWith('/.opencode/systematic/skills') ||
    /(?:^|\/)\.cache\/opencode\/packages\/@fro\.bot\/systematic@[^/]+\/node_modules\/@fro\.bot\/systematic\/skills(?:$|\/)/u.test(
      normalizedPath,
    )
  )
}

function normalizePath(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/u, '')
}
