---
title: Count real use before replacing a capability a host removed
date: 2027-01-01
category: best-practices
module: opencode-v2-adapter
problem_type: best_practice
component: tooling
severity: medium
applies_when:
  - "A host release removes a tool or capability that some agent roles relied on"
  - "A standing rule such as nothing loses access would require building a replacement"
  - "Review keeps finding new edges in the same hand-written component"
  - "A remedy is about to be offered to operators without having been run"
related_components:
  - development_workflow
  - assistant
tags:
  - opencode-v2
  - host-capability-removal
  - webfetch
  - code-mode
  - read-only
  - usage-measurement
  - traces
  - review-churn
environment: "OpenCode 2.7.0 and later, where webfetch is removed and pages are fetched with fetch() in a Code Mode script"
---

# Count real use before replacing a capability a host removed

## Context

OpenCode 2.7.0 removed the `webfetch` tool. A page is fetched there with `fetch()` inside a Code Mode `execute` script. The read-only roles are the councillor, every council seat and `connections-researcher`. The tool guard (`src/lib/opencode-v2-tool-guard.ts`, with the policy in `src/lib/read-only-policy.ts`) refuses them `execute`, because a script cannot be held to fetching: it can send a POST, and with the host's `codemode_agents` flag on it can call `llm()`.

A standing rule said that nothing with web access should lose it. Under that rule, PR #1885 built a replacement plugin tool, `systematic_fetch`. The plan called for a small tool. The module reached 633 lines, with its own HTML-to-text step, size and time bounds, and URL rule matching. CI ran its tests against a fake host and a local server, but the pinned host was 2.6.7, so CI never ran the tool on a host that needed it.

Seven review rounds followed. The last four each found another edge in the hand-written HTML and XHTML handling or in rule matching: script closing tags, `textarea` and `title` content, XHTML self-closing tags, CDATA.

Only then was use measured. The tool was removed before the PR merged.

## Guidance

When a host removes a capability, count how often the affected roles used it before building a replacement. A query against the session database or the traces takes minutes.

- Count per affected role, not across all agents. Heavy use by roles that keep the capability says nothing about the gap.
- Put a standing "nothing loses access" rule back to the owner, with the usage number beside the replacement's cost. The rule was set before either was known.
- Treat repeated findings in one hand-written component as a reason to question the component, not only to patch it.
- Run a remedy before offering it. Granting `execute` was proposed as a way back for these roles, but the guard refuses it to them whatever the rules say.

## Why This Matters

The use was small. In December 2026 the councillor and seats made five `webfetch` calls, all in one session and all for GitHub raw files. `connections-researcher` had never made one, across 74 local sessions and 366 traced spans.

The agents that fetch often were unaffected, because they are offered `execute`: the orchestrator (254 calls), the reviewers (402), the researchers (115) and `explorer` (80).

The replacement carried ongoing costs: parser edge cases, a second place to enforce URL rules, and behaviour CI could not check on a real host. Removing it took the PR from 4,491 added lines to 2,843.

## When to Apply

- A host upgrade removes or moves a tool.
- A replacement needs hand-written parsing, networking or permission logic.
- A "keep parity" requirement was set before anyone measured use or cost.
- Review keeps returning to the same new component.

## Examples

**Before:** the host removed `webfetch`. Read-only roles must keep web access, so build `systematic_fetch`.

**After:** the host removed `webfetch`. Measure each affected role's calls, then show the owner the count beside the cost of a replacement. Decide whether to build, grant another route or accept the limit.

The shipped result accepted the limit: Systematic added no fetch tool, and on OpenCode 2.7.0 and later the read-only roles had no web fetch. Issue #1777 records the open choice for a later major: a host tool if OpenCode adds one, an MCP grant, or a documented limit.

*Update 2027-01-02:* Systematic still ships no fetch tool of its own, and `execute` stays refused. `connections-researcher` cannot fetch web pages there. `councillor` and the seats can through AFT's `aft_outline` and `aft_zoom` where AFT is installed (outside `webfetch` rules), or through a tool the operator grants. `docs/src/content/docs/guides/native-orchestration.mdx` describes this.

## Related

- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: why the read-only roles are held by a guard and refused `execute`.
- `docs/solutions/best-practices/fail-closed-shape-guard-for-user-owned-markdown-edits-2026-10-24.md`: another hand-written parser that kept drawing fixes.
- PR #1885; issue #1777.
- [A probe of what a host offers an agent needs every class of tool in its fixture](probe-host-tool-offers-with-every-class-of-tool-2027-01-02.md): checking what a proposed remedy offers these roles.
