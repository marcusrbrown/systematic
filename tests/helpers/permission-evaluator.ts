/**
 * Test-side model of how OpenCode v1 reads permission rules, so a written rule
 * list and the object the v1 adapter folds it into can be asked the same
 * questions.
 *
 * v1 flattens an agent's permission object with `Object.entries`, which lists
 * an integer-like key first, so a folded object is always read back through a
 * real object here.
 */

export type RuleSetting = 'allow' | 'ask' | 'deny'

export interface PermissionRule {
  permission: string
  pattern: string
  setting: RuleSetting
}

const regexByPattern = new Map<string, RegExp>()

/** Whole-value wildcard match: `*` is any run, `?` is one character. */
export function wildcardMatches(pattern: string, value: string): boolean {
  if (pattern === '*') return true
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === value
  let regex = regexByPattern.get(pattern)
  if (regex === undefined) {
    const escaped = pattern.replaceAll(/[.+^${}()|[\]\\]/g, '\\$&')
    regex = new RegExp(
      `^${escaped.replaceAll('*', '.*').replaceAll('?', '.')}$`,
      's',
    )
    regexByPattern.set(pattern, regex)
  }
  return regex.test(value)
}

/** The rules the host builds from a v1 permission object, in `Object.entries` order. */
export function flattenV1Permission(
  permission: Readonly<Record<string, Readonly<Record<string, RuleSetting>>>>,
): PermissionRule[] {
  const rules: PermissionRule[] = []
  for (const [name, entry] of Object.entries(permission)) {
    for (const [pattern, setting] of Object.entries(entry)) {
      rules.push({ permission: name, pattern, setting })
    }
  }
  return rules
}

/** Last rule matching both name and resource wins; nothing matching asks. */
export function evaluate(
  rules: readonly PermissionRule[],
  name: string,
  resource: string,
): RuleSetting {
  return (
    rules.findLast(
      (rule) =>
        wildcardMatches(rule.permission, name) &&
        wildcardMatches(rule.pattern, resource),
    )?.setting ?? 'ask'
  )
}

function lastRuleForTool(
  rules: readonly PermissionRule[],
  tool: string,
): PermissionRule | undefined {
  return rules.findLast((rule) => wildcardMatches(rule.permission, tool))
}

/** A tool is hidden when the last rule for its name is a `*` deny. */
export function isToolHidden(
  rules: readonly PermissionRule[],
  tool: string,
): boolean {
  const rule = lastRuleForTool(rules, tool)
  return rule?.pattern === '*' && rule.setting === 'deny'
}

/** A tool is pre-approved when the last rule for its name does not ask. */
export function isPreApproved(
  rules: readonly PermissionRule[],
  tool: string,
): boolean {
  return lastRuleForTool(rules, tool)?.setting !== 'ask'
}

/** The permission names written exactly, which the host checks by presence. */
export function exactNames(rules: readonly PermissionRule[]): string[] {
  return [...new Set(rules.map((rule) => rule.permission))].sort()
}
