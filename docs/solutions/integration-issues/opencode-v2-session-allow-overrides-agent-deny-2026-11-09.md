---
title: On OpenCode v2 a session-level allow overrides an agent's deny, so a read-only subagent needs an execute.before allowlist
date: 2026-11-09
last_updated: 2027-01-02
category: integration-issues
module: opencode-v2-adapter
problem_type: integration_issue
component: tooling
symptoms:
  - "With the agent's own deny entries present, a session that allowed shell, edit and webfetch let the subagent write a marker file, hit a local fetch server and add a git worktree"
  - "The proof for that run ended with the verdict code isolation-breach and the child had been reached"
  - "With only bash, edit and webfetch denied, the child was still offered websearch and subagent"
  - "Denying execute did not help: the same host-native tools reappeared as opencode_worktree_create and its siblings"
  - "A shell: entry in agent frontmatter vanished from the translated rules with no error"
root_cause: wrong_api
resolution_type: code_fix
severity: high
tags:
  - opencode-v2
  - permissions
  - subagent
  - tool-guard
  - code-mode
  - read-only
  - least-privilege
---

# On OpenCode v2 a session-level allow overrides an agent's deny, so a read-only subagent needs an execute.before allowlist

## Problem

A plugin-bundled subagent that must stay read-only declared `permission:` denies in its frontmatter. On OpenCode v1 those denies hold. On OpenCode v2 (observed on 2.2.5) they are not a boundary. v2 evaluates an ordered rule list with last match winning, and a session's rules come after the agent's, so a session-level allow lifts every deny the agent set. Separately, Code Mode `execute` reaches host-native `opencode_*` tools that no frontmatter key names, and one of them writes into the project's `.git`.

## Symptoms

- The negative control `without the guard a session-level allow lifts the definition denies and the breach reproduces` (in `tests/integration/opencode-v2.test.ts`, the control under the `runConnectIsolation` call) wrote the shell marker file, reached the fetch server and added a git worktree, with the agent's deny entries intact. The proof verdict was `isolation-breach`.
- A child with only `bash`, `edit` and `webfetch` denied was still offered `websearch` and `subagent`. In server mode an unanswered `websearch` ask waited about 60 seconds for its own timeout (observed once while probing the host, not re-checked). `subagent` would let the child start an agent that has a shell.
- Denying `execute` alone changed nothing: the host-native tools then appeared directly, as `opencode_worktree_create`, `opencode_session_move` and `opencode_session_rename`. Denying those three by name left the other `opencode_*` tools.
- The frontmatter key for the shell tool is `bash:`. The v2 translator renames it to `shell` (`src/lib/opencode-v2-permissions.ts:26-29`, `RENAMED_ACTIONS`). When this was written, a literal `shell:` key was not a known permission key and the loader dropped it without an error. Since 2026-11-27 the loader keeps any tool-name key whose value is `allow`, `ask` or `deny`, so a `shell:` line reaches v2 as a rule and leaves v1 with no `bash` rule.
- Before the fix, `normalizePermission` (`src/lib/validation.ts`) had no `websearch` key, so a `websearch: deny` line was dropped the same way.

## What Didn't Work

- **Writing the deny list from an assumed tool set.** The first list named `bash`, `edit` and `webfetch`. The list was incomplete until the child's real tool list was read on the host: `websearch`, `subagent` and `execute` were all missing.
- **Spelling the v2 name in frontmatter.** `shell:` did not survive the loader then. It does now, but v1 knows the tool only as `bash`, so the definition still has to say `bash:`.
- **Denying individual tools.** Denying `execute`, or the three obvious `opencode_*` tools, leaves either the Code Mode route or the other host-native tools open. The `opencode_*` namespace is not something a deny list can enumerate for a future host.
- **Expressing an allowlist in frontmatter.** The robust shape is `*: deny` plus a short allow list, but `normalizePermission` then kept only a fixed set of keys. Since 2026-11-27 it accepts a quoted `'*'` and tool-name keys in file order. No bundled agent uses the wildcard shape: an agent's rules come after the user's top-level rules, so the allows that must follow `'*': deny` would override the user's own deny or ask for those tools. The code-review agents deny unwanted tools by name instead. Either way these are ordinary rules that a session allow overrides, so the guard below remains the enforcement for a read-only agent.

## Solution

Keep the `permission:` denies as a first layer, add the two missing keys, and enforce the boundary with a plugin hook that session rules cannot reach.

```yaml
# agents/research/connections-researcher.md (frontmatter)
permission:
  bash: deny
  edit: deny
  websearch: deny   # new: the loader now keeps this key
  task: deny        # new: v2 spells it subagent
  external_directory: allow
```

The hook is an allowlist keyed on the exact agent name. `installToolGuard` registers one `execute.before` hook (`src/lib/opencode-v2-tool-guard.ts:77-79`). `decideToolCall` allows only the tools in `READ_ONLY_TOOL_ALLOWLIST` for an agent named in `READ_ONLY_AGENT_NAMES`, refuses every other tool including ones it has never heard of, and leaves other agents alone (`src/lib/opencode-v2-tool-guard.ts:31-64`).

*Update 2026-11-30:* the fixed `READ_ONLY_TOOL_ALLOWLIST` and `READ_ONLY_AGENT_NAMES` described above are now the researcher's baseline only. Who is read-only and what each agent may call come from one shared policy in `src/lib/read-only-policy.ts`, and the guard keeps a per-agent table built from the plan (the roles and seats get `webfetch`, and an MCP tool the operator granted in the agent's planned rules). The roles `designer`, `fixer`, `explorer` and `oracle` are in the same table with a dispatch-only refusal (a `no-dispatch` entry). `explorer` and `oracle` are not read-only: they may run commands, and the guard refuses them only the tools in `DISPATCH_TOOLS` (`src/lib/opencode-v2-tool-guard.ts`): the dispatch tool, the three child-control tools, and the host's session and automation operations. Only `councillor`, the seats and `connections-researcher` are read-only. Since 2026-12-30 the researcher may fetch pages where the host has a `webfetch` tool; its `websearch` deny remains. From OpenCode 2.7.0 the host has no `webfetch` tool, and no read-only role can fetch a page there, because the guard refuses them `execute`. At that date the MCP passthrough rule was not host-verified. Since 2027-01-02 a host test runs a real MCP server for it (see the hook-event table below), and it fails closed. The hook body throws to refuse a call (`src/lib/opencode-v2-tool-guard.ts:72-75`, `refuseOutsideAllowlist`).

*Update 2027-01-02:* the guard does not refuse every tool outside a fixed list. It also admits, for `councillor` and the seats only, AFT's `aft_outline`, `aft_zoom`, `aft_search` and `ast_grep_search`, a plugin tool with no namespace that a Systematic overlay allows by exact name, and an operator-granted MCP tool. `connections-researcher` keeps the fixed list. Two facts shape the check for a tool with no namespace. The host runs `execute.before` before it resolves a hidden Code Mode tool that is called by name, and that event has no registration info (`event.info`), so the guard admits such a tool only when the info is present and `event.codemode` is `false`. The event also says nothing about where a tool came from, so a reserved name list keeps the host's own tools ungrantable. A rule that names a built-in and denies it refuses it. The rule is in `src/lib/read-only-policy.ts`. This update also narrows the 2026-11-30 statement that no read-only role can fetch a page from OpenCode 2.7.0: that holds for `connections-researcher`, while `councillor` and the seats can through AFT's `aft_outline` and `aft_zoom` where AFT is installed (outside `webfetch` rules), or through a tool the operator grants.

What the host does with that hook, checked against 2.2.5 sources and live runs:

- It fires for the model's direct calls, for tools the agent was never offered, and for each call made from inside Code Mode, which arrives under its host-native `opencode_*` name with the same agent id.
- A throw becomes that one call's error message. The session keeps running and the model can read the message.
- It does not consult permission rules, so a session-level allow cannot reach it.

*Update 2027-01-01:* a tool-name guard does not see everything a script can do. From OpenCode 2.7.0 a Code Mode script can call the host's own API with `fetch("opencode:///api/...")`, including `POST /api/session`. The host checks it as the permission `opencode_api` on `METHOD /path`, allowed by default for a custom agent. A `fetch` is not a tool call, so `execute.before` never fires, and with the plugin loaded `oracle` and `explorer` created sessions this way although the guard refuses them the session tools. On 2.6.7 and the 2.4.2 floor the same request asks `shell` and then answers `opencode:// URLs are off`.

The boundary for that route is the permission `evaluate` hook. `src/lib/opencode-v2-role-access.ts` registers one and sets `deny` for `opencode_api` for every bundled agent whose own definition denies dispatch, and for the council seats, read routes included. Selection reads the bundled definition before overlays, so re-allowing `task` does not open the route. A Systematic overlay that names `opencode_api` and allows the request's method and path leaves the request to the host's rules. `src/lib/asset-plan.ts` also emits the deny as a rule. A fault while deciding a barred agent's request denies it.

Three matching gaps closed with it, all in `src/lib/read-only-policy.ts`:

- An all-star key such as `**` or `* *` counted as a named grant. Every all-wildcard name is now a blanket rule. The same hole had let such a key grant the councillor and seats every MCP tool.
- The guard's matcher was stricter than the host's. `wildcardMatches` now follows the host's `Wildcard.match` for actions and resources: a trailing ` *` is optional, and case is ignored only on Windows.
- A session allow lifted a Systematic `webfetch` deny on a read-only role. The guard now refuses the host's `webfetch` itself when the role's Systematic rules end in a deny for the URL.

*Update 2027-01-02:* what `execute.before` receives decides whether a tool with no namespace may be admitted. Observed on OpenCode 2.7.0 and 2.4.2, the same for `councillor` and a seat:

| Call | `event.info` | Namespace | `event.codemode` (2.7.0 / 2.4.2) |
|---|---|---|---|
| Plugin tool registered directly, with no namespace | present | none | `false` / `false` |
| MCP tool of a server with `codemode: false` | present | the server's name | `false` / `false` |
| MCP tool that exists only in the Code Mode catalog, called by its flattened name | absent | none | `true` / `false` |
| Host `shell`, not offered to the role | absent | none | `true` / `false` |
| Host `read`, offered | present | none | `false` / `false` |

The host runs the hook before it looks a by-name call up in the Code Mode catalog, so that event carries no registration info and no namespace, even for an MCP server's tool. If the guard admits it, the host resolves the name and runs the tool, and no separate `execute` call reaches the hook. In a local run with the guard changed to honour a grant for such a call, the MCP server received it. So `isAdmittedBeyondBase` in `src/lib/read-only-policy.ts` admits a tool with no namespace only when `hasInfo` is `true` and `codemode` is `false`, and a missing or malformed value refuses. `codemode` alone is not enough: 2.4.2 never sets it for the by-name call, and in the 2.7.0 source the host sets it only when the request offers `execute`. An offered host tool and a plugin tool with no namespace look the same, which is why the reserved name list exists. A namespace does not mark an MCP server's tool either: see [a host namespace is not proof of an MCP tool](../security-issues/read-only-role-ran-host-session-tools-through-a-grant-2027-01-02.md).

The hook must be registered directly. If it ran through a never-throw wrapper the refusal would be swallowed and the call would proceed. Whether registration succeeded matters just as much: see [a guard whose registration can fail must fail closed](security-guard-registration-must-fail-closed-2026-11-09.md).

## Why This Works

The failure came from treating a rule list as a boundary. Rules are ordered, user-controlled and per-session, and the tool namespace they match against grows with the host. An allowlist enforced in code, at the point every tool call passes through (the `execute.before` hook that `installToolGuard` registers in `src/lib/opencode-v2-tool-guard.ts`), does not depend on rule order or on knowing every tool name, with one exception (2027-01-02): a fixed list of host tool names can never be granted, so a tool a later host adds can be granted by exact name until the list gains it. It covers tool calls only. A script's request to the host API is a permission check, not a tool call, and the permission `evaluate` hook is where that is refused. A subagent started with Code Mode `agent()` is not a tool call and does not pass through that hook ([a host-wide flag enabled for one agent changes every agent's request](../best-practices/enabling-a-host-flag-for-one-agent-changes-every-agent-2026-12-18.md)). The remaining deny entries still do useful work: they make the host stop offering the tools, which saves the model a refused call, and they are the real boundary on v1.

## Prevention

- Do not call a v2 subagent "denied by definition". If it must be read-only, give it a guard keyed on its exact name and say so where the support claim is made.
- Read the child's actual tool list on the host before finishing a deny list. Do not stop at the list you assumed.
- Keep a negative control that reproduces the breach with the same session allows, using an agent the guard does not name. In this repo the control is the test cited above, and its guarded twins are `a session-level allow does not lift the guarded researcher when it runs directly` (in the same file, the `runConnectIsolation` call with `mode: 'direct'`) and `a session-level allow does not lift the guarded researcher when a parent with that rule dispatches it` (in the same file, which asserts `run.packaged` is the committed definition).
- Pin the translation: the unit test asserts a `shell` deny and a `subagent` deny appear in the translated rules and that no `bash` action remains (`v2 translation turns bash into a shell deny and task into a subagent deny, and drops no deny` in `tests/unit/connect-host-isolation.test.ts`), and that the shipped definition spells the deny `bash` and carries no `shell` key (`the definition spells the shell deny with the v1 name bash, not the v2 name shell`, in the same file).
- After a host upgrade, list what a script can reach without a tool call, and enforce those routes in the permission `evaluate` hook. The host tests `%s gets neither the session route nor a read route under a session allow, and creates no session` keep the refusal under a session allow, with the control `the orchestrator is not refused: the route answers it as the host does` (both in `tests/integration/opencode-v2.test.ts`).
- Match a rule the way the host matches it, in one function, and treat every all-wildcard name as blanket (`a %s allow is a blanket too, so it does not lift the refusal` and `an action ending in space-star matches the bare name, as on the host`, in the unit tests).
- Record what the hook receives before a rule relies on a field of it. The host tests `%s: a direct plugin tool with no namespace reaches the guard with registration info and without the Code Mode marker`, `%s: a direct MCP tool reaches the guard with its server as namespace`, `%s: a hidden Code Mode MCP tool called by name reaches the guard with no registration info`, `%s: an offered host tool reaches the guard with the same fields as a plugin tool` and `%s: the host shell, not offered, reaches the guard with no registration info` (in `tests/integration/orchestration-tool-scope.test.ts`, with the probe plugin in `tests/integration/fixtures/tool-guard-probe.ts`) assert each row of the table above. List a probe plugin that records hook events before the guarding plugin, because a refusal stops the hooks after it. `refuses a built-in and a granted tool on a call with %s` (in `tests/unit/read-only-policy.test.ts`) covers missing and malformed direct-call facts.
- The refusal is not a boundary for an agent with a shell, which can start a host process, and a hook another plugin registers later can change the decision. The 2.7.0 evidence is a local run with a scripted model until the pin moves.
- Do not carry a result across majors; see [host support evidence](../best-practices/support-a-host-only-after-an-observed-deny-2026-11-09.md). On v1 the `permission:` map restricts a plugin agent, and a blanket allow in the user's host config does not lift it (`a blanket allow in the host's own permission block does not lift the shipped researcher's deny` in `tests/integration/opencode-v1-isolation.test.ts`, the `hostPermission` test). On v2 the same denies are only a first layer.
- The hook covers only the named agent, including a user agent with the same name, and cannot stop a tool from being offered. A scripted model made the calls, so the proofs show what the host enforces, not what a live model would choose.

## Related Issues

- [Cross-harness `tools:` frontmatter divergence](cross-harness-tools-frontmatter-divergence-2026-08-16.md): what a string `tools:` line does on each host.
- [Subagent skill permission scoping](../workflow-issues/subagent-skill-permission-scoping-2026-05-20.md): per-agent skill permissions, which v2 does enforce.
- [Silent defect swallow in plugin hooks](opencode-plugin-hook-silent-defect-swallow-2026-05-19.md): why the guard's hook is the one callback that must throw.
- [Schemas need adversarial probes](../best-practices/schemas-need-adversarial-probes-not-just-compilation-2026-08-16.md): the silent-drop class this loader fell into.
- [Support a host only after observed evidence that its tool limits hold](../best-practices/support-a-host-only-after-an-observed-deny-2026-11-09.md): how this proof feeds the support table.
- [A host namespace is not proof of an MCP tool](../security-issues/read-only-role-ran-host-session-tools-through-a-grant-2027-01-02.md): the host's own namespaced tools passed the MCP grant rule.
- [A probe of what a host offers an agent needs every class of tool in its fixture](../best-practices/probe-host-tool-offers-with-every-class-of-tool-2027-01-02.md): what an `execute` deny does to the tools a role is offered.
