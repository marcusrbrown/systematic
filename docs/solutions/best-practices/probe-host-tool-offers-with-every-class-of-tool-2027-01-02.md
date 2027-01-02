---
title: A probe of what a host offers an agent needs every class of tool in its fixture
date: 2027-01-02
category: best-practices
module: opencode-v2-adapter
problem_type: best_practice
component: testing_framework
severity: medium
applies_when:
  - "Probing which tools a host offers an agent under a setting or a permission rule"
  - "Scoping a fix that adds or removes a deny on a shipped role"
  - "A probe fixture configures no MCP server"
  - "A change meant for users of an off-by-default flag also reaches users without it"
related_components:
  - assistant
  - configuration
tags:
  - opencode-v2
  - code-mode
  - permissions
  - read-only
  - mcp
  - capability-probe
  - fixtures
  - host-contract
environment: "OpenCode v2 2.7.0, 2.6.7 and 2.4.2, local scripted-model probes"
---

# A probe of what a host offers an agent needs every class of tool in its fixture

## Context

OpenCode v2's `experimental.full_codemode` is off by default. With it on, the host moves the file tools into `execute`. The read-only roles (`councillor`, the council seats, `connections-researcher`) are refused `execute` by Systematic's tool guard, so they are not offered `grep` or `glob`, and `read` is not offered directly. Where AFT is installed, `councillor` and the seats keep its search tools.

A scripted-model probe on real hosts (observed on 2.7.0, 2.6.7 and 2.4.2) found that five deny rules bring `read`, `grep` and `glob` back: `execute`, `automation_*`, `opencode_*`, `classify` and `cancel`. Shipping them in the role definitions looked like the fix. It was not shipped. PR #1906 documents the limit and a user overlay instead.

## Guidance

When probing what a host offers an agent under a setting:

- Put every class of tool the host can offer into the fixture: host tools, a plugin tool, an MCP server left in Code Mode, and one with `codemode: false`.
- Run the default configuration as a comparison. Users who do not have the problem run it.
- Record the offered tool list and the request size, not only whether the wanted tools work.
- Read the host's offer logic for the rule you plan to change before scoping a fix from a probe.

The first probe had a flag-off control but no MCP server, so it could not show what an `execute` deny does to MCP tools. The host's offer logic shows it (`packages/core/src/tool.ts` in `anomalyco/opencode` at `v2.7.0`, excerpt):

```ts
// Without Code Mode its tools would be unreachable, so expose them as direct tools instead.
const codeModeEnabled = codeModeAvailable(policy)
// ...
for (const [name, tool] of data.tools) {
  if (hidden?.has(name)) continue
  if (PermissionPolicy.isActionDenied(policy, tool.options?.permission ?? name)) continue
  if (codeModeEnabled && defaultCodeMode(tool) && !keepDirect?.has(name)) {
    codemodeEntries.push([name, tool])
    continue
  }
  direct.set(name, tool)
}
```

`codeModeAvailable` is false when the policy denies `execute`. Every Code Mode tool that is not itself denied then becomes a direct tool, MCP tools included, with the flag on or off.

## Why This Matters

A second probe with one stdio MCP server confirmed this on all three versions. By default, a Code Mode server's tool is not offered to these roles. With `execute` denied, it is.

Shipping the denies would have added the tool definitions of every MCP server left in Code Mode to every councillor, seat and researcher request, including for users who never turned the flag on. Without a grant the guard refuses the call, so those definitions are cost with no use.

The net size depends on the servers. With the single test tool on 2.7.0, the councillor's tool definitions were 5,990 bytes by default and 4,823 bytes under the five denies, because the denies also drop `execute`. The one MCP tool accounted for about 150 bytes. Real servers add more, and that was not measured.

The denies also do not hold against ordinary user config. A top-level `permission` allow of `*` or `execute` in `opencode.json` undoes them. So does either allow in the role's Systematic overlay, or a session that allows everything. A `*` allow under `categories.review.permission` does not.

## When to Apply

- Adding a deny to an agent definition to change what the host offers, above all a deny of `execute`.
- Scoping a fix for a problem that only an opt-in host setting causes.
- Turning a working probe overlay into a shipped default.

## Examples

**Before:** five denies restore the file tools in the probe, so ship them for the read-only roles.

**After:** the denies also expose every Code Mode MCP tool and change the requests of users on the default configuration. Leave the definitions alone. Document the overlay and its costs for people who turn the flag on:

```json
{ "agents": { "councillor": { "permission": {
  "execute": "deny", "automation_*": "deny", "opencode_*": "deny", "classify": "deny", "cancel": "deny"
} } } }
```

Seats follow the `councillor` entry. `connections-researcher` takes the same rules under its own name. The guide section is "Full Code Mode" in `docs/src/content/docs/guides/native-orchestration.mdx`, and the observations are `HARNESSES.md` ORCH-13.

Two tests in `tests/integration/orchestration-tool-scope.test.ts` cover the MCP side on a real host:

- `%s is not offered a granted MCP tool of a server left in Code Mode, and a call by name is refused without reaching the server`
- `%s is offered a granted MCP tool of a server left in Code Mode directly when execute is denied, and the server receives one call`

## Related

- [A session-level allow overrides an agent's deny on OpenCode v2](../integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md): it already recorded host tools appearing directly when `execute` is denied.
- [A host-wide flag enabled for one agent changes every agent's request](enabling-a-host-flag-for-one-agent-changes-every-agent-2026-12-18.md).
- [Count real use before replacing a capability a host removed](count-real-use-before-replacing-a-removed-host-capability-2027-01-01.md).
- [Support a host only after observed evidence that its tool limits hold](support-a-host-only-after-an-observed-deny-2026-11-09.md).
- PR #1906.
