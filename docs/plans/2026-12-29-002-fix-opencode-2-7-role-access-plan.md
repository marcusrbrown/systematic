---
title: "fix: Keep role web access and close the host API route on OpenCode 2.7.0"
type: fix
status: completed
date: 2026-12-29
---

# fix: Keep role web access and close the host API route on OpenCode 2.7.0

## Overview

**Outcome note (2026-12-31):** the page-fetch tool this plan describes (`systematic_fetch`, U3, and every requirement about read-only roles keeping web access) was built and then removed before merge. Measured use was five `webfetch` calls in a month by the councillor and none by the connections researcher. On a host with no `webfetch` tool those roles cannot read web pages. The host API refusal, the `webfetch` deny that holds against a session allow, and the researcher's grant on hosts that have `webfetch` shipped.

OpenCode 2.7.0 removed the `webfetch` tool and added a host API route that a script can call. This plan gives the councillor, the council seats and the connections researcher a page-fetch tool of Systematic's own on hosts that have none, denies the host API route to every bundled agent that is barred from dispatch, and makes the host tests pass on both the pinned host and 2.7.0.

---

## Problem Frame

Systematic pins OpenCode v2 at 2.6.7. On 2.7.0 a page is fetched with `fetch` inside a Code Mode `execute` script, still gated by the `webfetch` permission. A real 2.7.0 host with a scripted model showed two problems:

- The councillor and the council seats lose web access. Their guard allowlist names the `webfetch` tool, which no longer exists, and refuses `execute`. Every other role with web access keeps it, because those roles are offered `execute`.
- A script can call `fetch("opencode:///api/...")`. The host checks the permission `opencode_api`, allowed by default for a custom agent, against `METHOD /api/path`. The route covers session create and prompt, commands, automation, worktrees and VCS operations. The tool guard refuses tool names such as `opencode_session_create`; a `fetch` is not a tool call, so the guard never sees it. `oracle` and `explorer` created a session this way.

Host source at `v2.7.0` shows where a plugin can act on the second problem: the permission `evaluate` hook receives a script's `fetch` check with the agent, the session, the action and the resource, and can turn an allow into a deny. The repository already registers that hook for a different purpose.

The same source shows that a read-only role cannot be given scripts safely. With the host's `codemode_agents` flag on, a script can call `llm()`, which makes a model request and checks no permission. A script can also list the tool catalog unchecked, and its `fetch` accepts a method and a body. So read-only roles stay refused `execute`, and they fetch through a tool that can only read a page.

Twenty-two of the 24 bundled dispatch-denied agents can run shell commands, so they can already start `opencode run` themselves. For them the API deny stops dispatch by habit. The councillor and the connections researcher have no shell, and neither do the council seats, which are copies made from config. These roles are refused `execute`, so they cannot reach the route either way.

---

## Requirements Trace

**Web access**

- R1. On a host without the `webfetch` tool, the councillor and each council seat can fetch an `http` or `https` page with a tool Systematic registers. The `webfetch` permission still decides which URLs.
- R2. The connections researcher can fetch pages on OpenCode: with the host's `webfetch` tool where the host has it, and with Systematic's tool where it does not. This is a new grant.
- R3. Systematic's tool only reads: one `GET` of one `http` or `https` URL, with no request body. It does not follow a redirect; it reports the target, and fetching that is a new call with its own permission check. Response size and time have one fixed bound each.
- R4. Read-only roles are refused `execute` on every host, as today.
- R5. An operator rule that denies `webfetch` for one of these roles still holds.

**Host API route**

- R6. On a host that checks `opencode_api`, a bundled agent whose definition denies dispatch is refused every request to the host API route from a script, read routes included.
- R7. A session-level allow does not lift that refusal.
- R8. An operator's Systematic permission overlay that names `opencode_api` and allows the request's method and path is respected. A blanket `*` allow is not such a rule. An allow that comes only from the host's own config or from a session is not an exception.
- R9. An agent that is not barred from dispatch, such as the orchestrator, still reaches the route.

**Compatibility**

- R10. Behaviour on the pinned 2.6.7 and the 2.4.2 floor does not change, except the grant in R2.
- R11. The host tests pass on both the pinned host and 2.7.0. The two other 2.7.0 failures are explained and resolved.
- R12. If the tool cannot be registered, read-only roles have no web access on that host and the user gets one diagnostic. If registering the enforcement in R6 fails, the emitted deny still applies and the user gets one diagnostic; a host with no permission hook API gets none, because every host probed (2.4.2, 2.6.7, 2.7.0) has it. A fault while deciding an `opencode_api` request for a dispatch-denied agent refuses that request.

---

## Scope Boundaries

- Sketcher is unchanged. Its tests pass on 2.7.0 as they are.
- The host's own `general`, `build` and `explore` agents are not restricted.
- Whether the dispatch guard should exist at all stays with the v4 list (#1777).
- The pin is not moved. Renovate does that.
- On the pinned 2.6.7 a script's request to the host route asks the `shell` permission and then fails with `opencode:// URLs are off` (observed locally, also with the host flag set). Nothing changes there. The 2.4.2 floor was not run.
- An agent with shell can still start a host process. This plan does not change that.
- The fetch tool is not a security boundary against other agents. Any agent that calls it gets the same `webfetch` check it would get from a script.
- OpenCode v1, Pi and Claude Code have no Code Mode. Nothing changes there except what R2's grant requires in the researcher's definition.

### Deferred to Separate Tasks

- Records that name the pinned version (`HARNESSES.md` rows observed in CI): a separate PR after Renovate's pin PR merges.

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/read-only-policy.ts`: who is read-only, `READ_ONLY_BASE_TOOLS`, the per-role policy (`webfetch`, `mcp`), `finalDeniesFor`, `grantsTool` (a blanket allow is not a grant of one tool), `decideReadOnlyCall` and the refusal text. Its header comment says the researcher has no web access.
- `src/lib/opencode-v2-tool-guard.ts`: the one `execute.before` hook. It reads the agent, the tool and the namespace, and throws to refuse. `DISPATCH_TOOLS` holds the refused dispatch tools. Registration fails closed through `installGuardOrReport` in `src/lib/opencode-v2.ts`.
- `src/lib/search-tool.ts` (`installSearch`): registers a v2 plugin tool with `codemode: false`, handles a name collision, and removes a tool from a request with a `context` hook.
- `src/lib/opencode-v2-skill-access.ts`: the only permission `evaluate` hook today. It feature-detects `permission?.hook` and skips workspace locations.
- `src/lib/asset-plan.ts`: `applyAgentOverlays` (frontmatter, then category, then agent; last match wins), then `withReadOnlyDenies` and `withChildControlDenies`, appended after overlays.
- `src/lib/opencode-v2-permissions.ts`: `translatePermissionRules` passes unknown action names through.
- `src/lib/opencode-v2-skills.ts`: `addBundledSkill` reports a bundled skill id that is already registered.
- Tests gate by comparing the pin: the constants near the top of `tests/integration/opencode-v2.test.ts` (`HOST_HAS_SESSION_CREATE` and its neighbours). `tests/unit/opencode-pin.test.ts` rejects a pinned version written literally in a test.
- `src/lib/connect-config.ts` (`observedBy`) names two host tests as evidence, mirrored in the generated `skills/ce-connect/scripts/connect.mjs`.
- `scripts/lib/generated-surfaces.ts`: an agent definition change regenerates `tests/fixtures/pi-subagents-personas/`.

### Institutional Learnings

- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: a session allow lifts an agent deny, so an emitted rule is not the boundary. Keep a negative control and fail closed.
- `docs/solutions/best-practices/enabling-a-host-flag-for-one-agent-changes-every-agent-2026-12-18.md`: `agent()` in a script fires no tool hook, and a host flag changes what every agent's script can do.
- `docs/solutions/test-failures/agent-allowed-web-search-stalls-opencode-v2-host-contract-tests-for-60s-2026-12-04.md`: restrict a provider-dependent call only in tests that do not assert it.
- `docs/solutions/workflow-issues/host-contract-evidence-is-ci-owned-2026-09-04.md`: evidence belongs to the CI run at the pinned version; a local run is labelled as one.

### External References

- OpenCode `v2.7.0` release notes: https://github.com/anomalyco/opencode/releases/tag/v2.7.0
- Permission evaluation: https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/permission.ts
- Code Mode fetch: https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/codemode/fetch.ts
- API route allowlist: https://github.com/anomalyco/opencode/blob/v2.7.0/packages/core/src/codemode/api.ts
- `fro-bot/agent` #2798, which denies `opencode_api` in the rules its own runs emit.

---

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "src/lib (OpenCode v2 adapter, read-only policy, asset plan) and agents/",
  "freshness": { "vcs_reference": "765177651685a9bebc15c9441eec9b3970e4d708" },
  "budget": { "max_search_passes": 3, "max_candidate_inspections": 20, "exhausted": false },
  "candidates": [
    {
      "path_or_symbol": "src/lib/opencode-v2-tool-guard.ts#installToolGuard",
      "description": "Owns the execute.before guard table: 'read-only' allowlist and 'no-dispatch' entries (DISPATCH_TOOLS), keyed on event.agent; throws to refuse; registration fails closed.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/read-only-policy.ts#decideReadOnlyCall",
      "description": "Owns who is read-only, READ_ONLY_BASE_TOOLS, ReadOnlyPolicy {webfetch, mcp}, grantsTool, finalDeniesFor and the refusal text. webfetch is matched as a tool name only.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/asset-plan.ts#withReadOnlyDenies",
      "description": "With withChildControlDenies, owns the denies appended after overlays in each PlannedAgent's permission rules.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2.ts#agentPermissionRules",
      "description": "Writes planned rules onto v2 agents through translatePermissionRules; action names other than bash/task/doom_loop/lsp pass through.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/search-tool.ts#installSearch",
      "description": "Owns v2 registration of the durable-output search tool: codemode false, name-collision handling, and a context hook that removes a tool from a request.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-skill-access.ts#installSkillAccess",
      "description": "Owns the only permission 'evaluate' hook, paired with execute.before/after call tracking by source messageID and id. It turns external_directory 'ask' into 'allow' and names no agent.",
      "disposition": "insufficient",
      "insufficiency_reason": "Acts only on external_directory asks, never denies, is not per role, and is skipped for workspace locations. It shows the hook pattern but does not own role refusals."
    },
    {
      "path_or_symbol": "agents/**/*.md permission frontmatter",
      "description": "Per-agent permission rules: task, edit, bash, webfetch, websearch and tool-name keys; normalizePermission keeps them in file order.",
      "disposition": "insufficient",
      "insufficiency_reason": "Session allow rules lift agent denies on v2. It names no opencode_api rule today."
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-sketcher.ts#installSketcher",
      "description": "Session context hook that filters sketcher's request tools, including execute, and cuts Code Mode instruction entries.",
      "disposition": "insufficient",
      "insufficiency_reason": "Shapes what one primary agent is offered; it refuses no call and no permission for other roles."
    }
  ],
  "excluded_scopes": [
    { "scope": "src/pi.ts and Pi delegate modules", "reason": "No Code Mode or opencode:// route; tool lists come from frontmatter." },
    { "scope": "src/lib/opencode-v1.ts", "reason": "The concern is bounded to OpenCode v2 tool hooks and permissions." },
    { "scope": "host source (anomalyco/opencode)", "reason": "Not repository code; read only to describe the integration boundary." }
  ]
}
```

---

## Key Technical Decisions

- KTD1. The permission `evaluate` hook carries the API refusal (R6 to R9). An emitted rule is lifted by a session allow; the hook is not. The tool guard cannot do it because a script's `fetch` is not a tool call. Hooks run in registration order on a shared event, so another trusted plugin can override the decision; the plan does not claim otherwise.
- KTD2. Read-only roles fetch through a plugin tool, not through scripts. A script cannot be held to fetching: `llm()` checks no permission, catalog listing is unchecked, and `fetch` can send a body. A tool that does one `GET` has no such surface and does not change when the host adds script features. The cost is a small fetcher to maintain.
- KTD3. The tool stays small. It follows no redirect, converts nothing with a new dependency, and has nothing configurable. It returns the response as text up to the size bound, with an HTML page reduced to its text. A redirect comes back as a result naming the target.
- KTD4. "Barred from dispatch" is read from the bundled definition, before overlays: an agent whose own rules deny dispatch. That covers the 24 agents with no second list to keep in step, and an overlay that re-allows dispatch does not also open the API route.
- KTD5. The API deny is also emitted as a permission rule, placed before overlays so an operator overlay can lift it. The hook evaluates the agent's ordered Systematic rules, category first and agent last, against the request's `METHOD /path`. It passes the request through only when the last matching rule that names `opencode_api` allows it, and refuses otherwise. This follows `grantsTool`, where a blanket allow grants no single tool.
- KTD6. Systematic registers its tool only when `webfetch` is absent from the host's tool registry at setup. If the registry cannot be read then, the host version from the plugin context decides. A later host that brings a native tool back gets no Systematic tool.
- KTD7. The tool is registered as `installSearch` registers search: offered directly and kept out of the Code Mode catalog. It is removed from the requests of agents outside the fetching roles, so they carry no unused definition, and it refuses a caller outside those roles. Neither is a security requirement.
- KTD8. The connections researcher's grant is made in the read-only policy and in its definition, so it applies on OpenCode v1 and v2. Its definition's instruction not to fetch is removed. Its `disallowedTools` entry for Pi and Claude Code is left alone; `ce:connect` runs only on OpenCode.
- KTD9. Failures fail closed. A tool that cannot be registered leaves read-only roles without web access and raises one `degraded` diagnostic. A hook whose registration throws raises one. A fault inside the hook refuses the `opencode_api` request it was deciding, with no diagnostic.
- KTD10. Tests branch on the pin with the existing constant pattern. A test that `connect-config.ts` cites as evidence keeps its name unless its meaning changes, and then the cite changes with it.

---

## Open Questions

### Resolved During Planning

- Does any bundled skill or agent use the host API route? No; none names `opencode:///` or `opencode api`.
- Is `opencode://` usable before 2.7.0? Not on 2.6.7: the request asks `shell` and the host then answers that `opencode://` URLs are off.
- Does an operator's blanket `*` allow lift the API deny? No. See KTD5.

### Deferred to Implementation

- How a plugin tool asserts a permission with its caller's session and agent on 2.7.0. First step of U3.
- Whether the tool registry is readable at setup. First step of U3.
- Why the nested `opencode_models` and `opencode_worktree_*` hook events are missing on 2.7.0. U4.
- The `git-worktree` duplicate diagnostic. The failing test plants that disk skill itself, so the likely cause is that 2.7.0 shows disk skills to the transform. U4 confirms it on a host before changing the test.

---

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

| Caller | Request | Decided by | Result |
|---|---|---|---|
| Read-only role | `execute`, any host | tool guard | refused, as today |
| Read-only role | host `webfetch` tool, where it exists | host rules | unchanged |
| Read-only role | Systematic's fetch tool, host has no `webfetch` | the tool asserts `webfetch` for the URL | host rules decide |
| Agent outside those roles | Systematic's fetch tool | the tool | not offered; refused if called |
| Dispatch-denied agent | script `fetch` of the host API, no operator rule allows it | permission hook | refused |
| Dispatch-denied agent | script `fetch` of the host API, an operator rule allows that method and path | permission hook | host rules decide |
| Orchestrator or a user's agent | script `fetch` of the host API | nobody | unchanged |

---

## Implementation Units

### U2. Deny the host API route to dispatch-denied agents

- [x] **U2**

**Goal:** R6 to R9, and the R6 part of R12.

**Requirements:** R6, R7, R8, R9, R10, R12.

**Dependencies:** None.

**Files:**
- Create: `src/lib/opencode-v2-role-access.ts`
- Modify: `src/lib/asset-plan.ts`, `src/lib/opencode-v2.ts`, `src/lib/diagnostics.ts`, `src/lib/AGENTS.md`, `ARCHITECTURE.md`, `HARNESSES.md`, `docs/src/content/docs/guides/native-orchestration.mdx`
- Test: `tests/unit/opencode-v2-role-access.test.ts`, `tests/unit/asset-plan.test.ts`, `tests/integration/opencode-v2.test.ts`

**Approach:**
- First step, on a real 2.7.0 host from a scratch copy with the pin changed there: confirm the `evaluate` hook fires for a script's host API `fetch` with the agent and `METHOD /path`, that returning a deny refuses it under a session-level allow, and that it coexists with the skill-access hook. If it cannot deny under a session allow, stop and return for a decision.
- The plan emits an `opencode_api` deny for each dispatch-denied bundled agent, before overlays.
- The new module registers one `evaluate` hook, for every location including workspace locations. For an `opencode_api` request from a dispatch-denied agent it applies KTD5. Other requests pass through untouched.
- The hook never throws. A fault while deciding such a request refuses it.
- The installer follows `installSkillAccess`: feature-detect, register, and raise one diagnostic when the host has the permission but the hook cannot be installed.
- The new module needs the `ARCHITECTURE.md` codemap entry and the `src/lib/AGENTS.md` module-table row; the diagnostic gets a row in the classification table.
- The orchestration guide says dispatch-denied agents are refused the host API route, how an operator overlay lifts it, and the limits: older hosts, and agents with shell.

**Execution note:** Implement test-first.

**Patterns to follow:** `src/lib/opencode-v2-skill-access.ts` for the hook and installer; `withChildControlDenies` for the emitted rule; `grantsTool` for what counts as an allow.

**Test scenarios:**
- Happy path (host): on 2.7.0, `oracle`, a reviewer and a researcher each run a script that posts to the session route; each is refused, and no session exists on the host afterwards, counting all sessions.
- Happy path (host): the same agents are refused a read route.
- Edge case (host): with a session-level allow for `opencode_api`, the refusal holds.
- Edge case (host): with an operator overlay allowing `opencode_api` for `oracle`, the request passes to the host's own rules.
- Integration (host): the orchestrator's script reaches the route. This is the negative control.
- Integration (host): on the pinned host the emitted rule changes nothing an agent could do before.
- Edge case (unit): an overlay allowing only `GET` on one path passes that request and refuses a `POST` to the session route.
- Edge case (unit): a category overlay allow applies to an agent in that category, and an agent overlay after it wins.
- Edge case (unit): a blanket `*` allow does not lift the refusal.
- Edge case (unit): an overlay that re-allows dispatch for an agent does not open the route.
- Error path (unit): a fault inside the hook while deciding such a request refuses it and does not throw.
- Error path (unit): the hook cannot be installed on a host that has the permission; one diagnostic is raised and the emitted deny is still planned.

**Verification:** on 2.7.0 no dispatch-denied agent creates or prompts a session through a script; the control agent does; the suites pass on the pinned host; the content gate and the docs build pass.

### U3. A page-fetch tool for read-only roles

- [x] **U3**

**Goal:** R1 to R5, and the tool part of R12.

**Requirements:** R1, R2, R3, R4, R5, R10, R12.

**Dependencies:** None.

**Files:**
- Create: `src/lib/opencode-v2-page-fetch.ts`
- Modify: `src/lib/read-only-policy.ts`, `src/lib/opencode-v2-tool-guard.ts`, `src/lib/opencode-v2.ts`, `src/lib/diagnostics.ts`, `src/lib/AGENTS.md`, `ARCHITECTURE.md`, `HARNESSES.md`, `agents/research/connections-researcher.md`, `tests/fixtures/pi-subagents-personas/` (regenerated), `docs/src/content/docs/guides/native-orchestration.mdx`, `docs/src/content/docs/guides/cross-project-connections.mdx`
- Test: `tests/unit/opencode-v2-page-fetch.test.ts`, `tests/unit/read-only-policy.test.ts`, `tests/unit/opencode-v2-tool-guard.test.ts`, `tests/integration/opencode-v2.test.ts`, `tests/integration/orchestration-tool-scope.test.ts`

**Approach:**
- First step, on a real 2.7.0 host: register a probe tool and confirm it can assert the `webfetch` permission with its caller's session and agent, so that an operator deny refuses and an `ask` prompts; and read the tool registry at setup. If a plugin tool cannot make that assertion, stop and return for a decision.
- On a host with no `webfetch` tool, the plugin registers one tool that fetches a page, as KTD6 and KTD7 describe.
- The tool accepts a URL and nothing else that changes the request. It refuses any scheme but `http` and `https`, asserts `webfetch` for the URL, and sends one `GET` with no body.
- It follows no redirect. A redirect response becomes a result that names the target.
- One fixed size bound and one fixed time bound. The call ends when the turn is cancelled. The result says when content was cut.
- The policy lets the connections researcher fetch, and its header comment is corrected. The guard's allowlist names Systematic's tool beside `webfetch` for the fetching roles and still refuses `execute` and every other tool.
- The researcher's definition drops its web fetch deny and its instruction not to fetch; its web search deny stays. The generated surfaces the change touches are regenerated.
- The new module needs the `ARCHITECTURE.md` codemap entry and the `src/lib/AGENTS.md` module-table row; its diagnostic gets a row in the classification table.
- The orchestration guide says how read-only roles fetch on hosts without `webfetch` and what the tool does not do. The connections guide says the researcher can fetch pages and what that means for a project whose learnings it reads.

**Execution note:** Implement test-first.

**Patterns to follow:** `installSearch` in `src/lib/search-tool.ts` for registration, the collision case and request filtering; `decideReadOnlyCall` for the allowlist decision and its message.

**Test scenarios:**
- Happy path (host): on 2.7.0 the councillor, a seat and the connections researcher each fetch a page from a local server; the request arrives as a `GET` and the text comes back.
- Happy path (host): on the pinned host the tool is not registered; the councillor fetches with the host's `webfetch` tool as today, and the connections researcher now can.
- Edge case (host): an operator `webfetch` deny for the role refuses the fetch.
- Edge case (host): a read-only role is still refused `execute` on 2.7.0, with a session-level allow for everything.
- Edge case (unit): a `file:`, `data:` or `opencode:` URL is refused before any request.
- Edge case (unit): a redirect response returns the target and makes no second request.
- Edge case (unit): a response larger than the bound is cut and says so; a server that never answers ends at the time bound.
- Edge case (unit): an agent outside the fetching roles does not have the tool in its request and is refused if it names it.
- Error path (unit): the request fails or the connection closes mid-response; the tool returns an error result and does not throw.
- Error path (unit): the tool cannot be registered; one diagnostic is raised.

**Verification:** on 2.7.0 each of the three roles reads a page and can do nothing else new; on the pinned host nothing changes except the researcher's fetch; the content gate, surface drift and the docs build pass.

### U4. Make the host tests hold on both versions

- [x] **U4**

**Goal:** R11.

**Requirements:** R10, R11.

**Dependencies:** U2, U3.

**Files:**
- Modify: `tests/integration/opencode-v2.test.ts`, `tests/integration/orchestration-tool-scope.test.ts`, `tests/integration/opencode-v1-isolation.test.ts`, `tests/helpers/connect-delegated-proof.ts`, `tests/unit/connect-host-isolation.test.ts`, `tests/unit/connect-skill-contract.test.ts`, `tests/unit/reviewer-tool-deny-list-contract.test.ts`, the config corpus fixtures that embed the researcher's definition, `src/lib/connect-config.ts`, `skills/ce-connect/scripts/connect.mjs` (generated), `HARNESSES.md`, `src/lib/opencode-v2-skills.ts` (only if the duplicate diagnostic proves wrong on 2.7.0)
- Test: the same files

**Approach:**
- Add one pin-derived constant for "the host has the `webfetch` tool", built like its neighbours, and branch the twelve assertions on it: where the tool is gone, assert the fetch through Systematic's tool for read-only roles and through a script for the others.
- Assert requests and refusals, not only tool listings. The councillor tool-scope test also asserts that `execute` is refused.
- The researcher's grant reverses what several tests expect. Definition tests change their exact deny maps. Host tests and the shared delegated proof now expect the fetch to succeed, and still expect shell, write and edit to be refused.
- Find the cause of the missing nested hook events on 2.7.0 and confirm the cause of the `git-worktree` diagnostic on a host, then correct the test or the code, whichever is wrong.
- Record local 2.7.0 observations in `HARNESSES.md`, labelled as local runs with date and version.

**Test scenarios:**
- Integration: both host files pass on the pinned host with no assertion removed.
- Integration: both host files pass on 2.7.0 from a scratch copy with the pin changed there.
- Integration: the Sketcher files pass unchanged on both.
- Integration: the v1 isolation file passes with the researcher's fetch allowed.

**Verification:** zero failures on both versions; the fast tier passes; surface drift is clean.

---

## System-Wide Impact

- **Interaction graph:** a second permission `evaluate` hook beside skill access; one plugin tool registered on hosts without `webfetch`; one more name in the read-only allowlist.
- **Error propagation:** neither the hook nor the tool may throw into the turn. A hook fault refuses the API request it was deciding. A fetch failure is a tool error result.
- **State lifecycle risks:** the tool holds one outbound request per call and must release it on cancel and on timeout.
- **API surface parity:** OpenCode v1, Pi and Claude Code are unchanged apart from the researcher's definition on v1.
- **Integration coverage:** each requirement has a real-host scenario on 2.7.0 and a no-change scenario on the pinned host, with the orchestrator as control.
- **Unchanged invariants:** the guard's refusal of dispatch tools; read-only roles are refused `execute`; the read-only allowlist and its MCP grant rule; a session allow cannot widen a read-only role; Sketcher's tool filtering; an operator deny always wins; permission overlays are trusted from user-level config only; behaviour on the pinned host apart from the researcher's grant.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A plugin tool cannot assert `webfetch` for its caller | First step of U3; stop for a decision |
| The hook cannot deny under a session allow | First step of U2; stop for a decision |
| Systematic now maintains a fetcher | It does one `GET` with fixed bounds and no redirects; it is not registered when the host has its own tool |
| The councillor, the seats and the researcher read text they do not control and can fetch URLs it names, a route for sending data out in a URL | The owner chose the grants; the guides state it; an operator `webfetch` rule limits URLs |
| A host change moves the permission key again, as 2.7.0 did | The API refusal tests are gated on the pin and start running when it reaches 2.7.0; they fail on a later pin PR if the key moves |
| 2.7.0 runs locally only until the pin moves | Local runs are labelled; CI evidence comes with Renovate's pin PR |
| Denying the whole route blocks a use nobody has found | No bundled text uses it; an operator overlay lifts it |
| Another plugin's `evaluate` hook, registered later, overrides the API refusal | Not defended; the owner does not harden against other plugins' conflicts |
| Declined — covered by shell access: closing the route for agents with shell is not a boundary | Stated in the guide |

---

## Documentation / Operational Notes

- Ships as a patch release. The researcher's grant is a behaviour change and is named in the PR description.
- The 2.7.0 real-host runs need no paid model calls.

---

## Sources & References

- Related code: `src/lib/opencode-v2-tool-guard.ts`, `src/lib/read-only-policy.ts`, `src/lib/search-tool.ts`, `src/lib/opencode-v2-skill-access.ts`, `src/lib/asset-plan.ts`
- Related past work: `docs/plans/2026-11-30-001-feat-native-orchestration-plan.md`, recorded as completed. It set the rule that only the orchestrator dispatches and rejected shell for read-only roles; it did not consider a page-fetch tool for them.
- Related past work: `docs/plans/2026-11-06-001-feat-cross-project-connections-plan.md`, recorded as completed. Its researcher had no network; this plan grants page fetching at the owner's decision.
- Related past work: `docs/plans/2026-11-27-003-fix-reviewer-tool-allow-list-plan.md`, recorded as active. It rejected bundled wildcard allows because they override operator denies; this plan adds denies and does not treat a wildcard as an allow.
- Related PRs/issues: #1836, #1847, #1777
- External docs: https://github.com/anomalyco/opencode/releases/tag/v2.7.0
