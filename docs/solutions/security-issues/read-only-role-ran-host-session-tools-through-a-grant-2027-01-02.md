---
title: A host namespace is not proof of an MCP tool, so a read-only role ran host session tools
date: 2027-01-02
category: security-issues
module: opencode-v2-adapter
problem_type: security_issue
component: tooling
symptoms:
  - "With execute denied and opencode_session_create allowed for councillor in the user-level systematic.json, the councillor and a council seat created a session (observed on OpenCode 2.7.0)"
  - "A granted opencode_session_rename ran for the same roles on 2.7.0 and on the 2.4.2 floor, and a granted automation_list ran on 2.7.0"
  - "The tool guard refused only the exact namespace opencode, so opencode.session and automation tools were treated as MCP tools"
root_cause: logic_error
resolution_type: code_fix
severity: medium
environment: "OpenCode v2, observed on 2.7.0 and 2.4.2"
tags:
  - opencode-v2
  - tool-guard
  - read-only
  - permissions
  - least-privilege
  - trust-boundary
  - code-mode
  - mcp
---

# A host namespace is not proof of an MCP tool, so a read-only role ran host session tools

## Problem

On OpenCode v2 the tool guard lets `councillor` and the council seats call a namespaced tool that a user-level Systematic overlay grants, on the reasoning that a host-set namespace marks an MCP server's tool. It excluded only the exact namespace `opencode`. The host's own session and automation tools carry other namespaces, so they passed the same check, and a role documented as unable to dispatch could create a session.

## Symptoms

The overlay denies `execute`, so the host offers its Code Mode tools to the role directly:

```jsonc
{ "agents": { "councillor": { "permission": {
  "execute": "deny", "opencode_session_create": "allow"
} } } }
```

- Observed on OpenCode 2.7.0: the councillor and a seat create a session.
- A granted `opencode_session_rename` runs on 2.7.0 and on 2.4.2. A granted `automation_list` runs on 2.7.0.
- Both rules have to be written in the user's own config. Nothing reaches this path by accident.

## What Didn't Work

- **Excluding one namespace.** The unit test `refuses a granted namespaced tool whose name is a host-native opencode_ call` was accurate for its case: `opencode_worktree_create` arrives with the namespace `opencode`. Nothing covered `opencode.session` or `automation`, because nobody had listed the host's namespaces.
- **Relying on the dispatch list.** #1836 added the session create, prompt and interrupt tools to the refusals for `designer`, `fixer`, `explorer` and `oracle`. The grant path for the read-only roles had no matching check.
- **Reading a tool's origin from the hook event.** The event has no origin field. A namespace does not mean MCP. A missing namespace is shared by host tools and plugin tools. The `codemode` marker on a by-name call to a hidden tool differs between 2.4.2 and 2.7.0. anomalyco/opencode#78200 asks the host for an origin field.

## Solution

PR #1913 changes `isGrantedMcpCall` in `src/lib/read-only-policy.ts`. The hook in `src/lib/opencode-v2-tool-guard.ts` passes the namespace to that policy.

Before:

```ts
const HOST_NATIVE_NAMESPACE = 'opencode'
// in isGrantedMcpCall
if (
  typeof namespace !== 'string' ||
  namespace === '' ||
  namespace === HOST_NATIVE_NAMESPACE
) {
  return false
}
```

After:

```ts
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
```

`isGrantedMcpCall` returns `false` when `isHostNamespace(namespace)` is true, before it reads any grant.

PR #1916 adds two related things. The refusal for a host namespace says that an MCP server with that name must be renamed to be granted. A reserved list of names and id prefixes (`RESERVED_TOOL_NAMES` and `RESERVED_TOOL_PREFIXES` in the same file) stops a grant from reaching a host tool that has no namespace.

## Why This Works

The root cause is an unchecked category: "has a namespace other than `opencode`" stood for "is an MCP tool". The host registers its own tools under several namespaces. Matching on the first dot-separated segment covers `opencode.session` and `browser.<group>`, and leaves `opencodex`, `browserbase` and `my.automation` grantable.

The accepted cost is that a user's MCP server named `opencode`, `automation`, `machine`, `browser` or `console_watch` cannot be granted to these roles.

## Prevention

- Before a rule treats a namespace as a category, list the host's namespaces from host source at the pinned and the floor versions. In `anomalyco/opencode` they are registered in `packages/core/src/tool/plugin/` (`opencode.ts`, `automation.ts`, `machine.ts`, and `cross-session.ts` at `v2.7.0`), `packages/plugin-browser/src/tools.ts` and `packages/core/src/plugin/provider/opencode-watches.ts`.
- Read those registrations again on every pin bump. The list is fixed, so a namespace a later host adds is not refused until it is added. Keep `HOST_NAMESPACES` and `RESERVED_TOOL_PREFIXES` in step.
- Test a permission guard with `execute` denied as well, because that deny changes which tools the host offers directly.
- Test each host namespace, and look-alike names that must stay grantable.

Tests that guard this:

- `tests/integration/orchestration-tool-scope.test.ts`: `%s is offered granted host session and automation tools directly, and the guard refuses each call`, with the control `build, the control, renames a session from Code Mode, and creates one where the host has the tool`. The 2.4.2 floor has no session-create tool, so session rename carries the case there.
- `tests/unit/read-only-policy.test.ts`: `refuses a granted tool in the host namespace %s`, `allows a granted tool in the namespace %s, which is not the host’s` and `of a tool in a host namespace says the namespace is reserved`.

`machine`, `browser` and `console_watch` have unit coverage only. CI runs the host test on the pinned version only.

## Related Issues

- [A session-level allow overrides an agent's deny on OpenCode v2](../integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md): why the guard exists, and what the hook receives for each kind of call.
- [A guard whose registration can fail must fail closed](../integration-issues/security-guard-registration-must-fail-closed-2026-11-09.md).
- PR #1913 (the fix), PR #1916 (the refusal hint and the reserved names), PR #1836 (the dispatch list for the no-dispatch roles).
- anomalyco/opencode#78200: a request for a tool origin on `execute.before`.
