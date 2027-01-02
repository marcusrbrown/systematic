---
title: "feat: Let the councillor and seats use other plugins' read tools on OpenCode v2"
type: feat
status: completed
date: 2027-01-01
---

# feat: Let the councillor and seats use other plugins' read tools on OpenCode v2

## Overview

On OpenCode v2 the councillor and every council seat can call AFT's four read tools with no config, and a user-level Systematic overlay can grant them any other plugin's tool by its exact name. The host's own tools stay ungrantable, hidden Code Mode tools stay refused, and the connections researcher is unchanged.

---

## Problem Frame

The v2 tool guard refuses a read-only role every tool outside a fixed list, plus MCP tools the operator granted that arrive with a host-set namespace. A tool another plugin registers directly carries no namespace, so it is always refused and no setting lets it through.

In a real council run a seat called AFT's `aft_outline` twice and Magic Context's `ctx_reduce` once. All three were refused. The host offers these tools to the seat, and AFT's own guidance tells a model to prefer them, so the model tries, is refused, and falls back to `read` and `grep`.

The namespace requirement is also what keeps an overlay from granting the host's shell. Systematic's closing denies name `bash`, `edit` and `task`. They do not name `shell`, `write`, `patch`, `execute` or `subagent`, so dropping the requirement without a replacement would make those grantable, including through a category rule written for the reviewers.

---

## Requirements Trace

**Built-in tools**

- R1. On OpenCode v2, `councillor` and every council seat may call `aft_outline`, `aft_zoom`, `aft_search` and `ast_grep_search` with no config, when the host offers the tool to the role directly.

**Grants**

- R2. A user-level Systematic overlay grants `councillor` and the seats a tool that carries no namespace when a rule names the tool exactly and allows it for every resource. A pattern, a blanket rule, an `ask` and a resource-scoped allow grant nothing. A later matching deny revokes the grant.
- R3. The host's own tools are never grantable to a read-only role, under their v1 and v2 names. Tools the role's policy already allows are unaffected.
- R4. A tool the host does not offer the role directly stays refused when called by name, granted or not.
- R5. Grants of namespaced MCP tools keep their present behaviour, patterns included.

**Denies**

- R6. The guard refuses a built-in tool for `councillor` and the seats when the last rule in the role's planned rules that names the tool denies it for every resource. A rule names a tool when its action equals the tool name or is a pattern that matches it and is not a blanket. A later allow or ask that names the tool, resource-scoped or not, lifts the refusal. A later deny of only some resources does not. "Built-in" means a tool the policy allows without a grant: the base tools and the four AFT tools. `webfetch` keeps its own URL decision.

**Unchanged**

- R7. `connections-researcher` keeps exactly its current allowed list. No built-in is added for it and no grant reaches it.
- R8. OpenCode v1, Pi and Claude Code behave as before.

**Records**

- R9. The refusal message, the orchestration guide and the harness records state the new rules, including that AFT's outline and zoom give these roles a web route outside `webfetch` rules.

---

## Scope Boundaries

- No new config key. The existing `agents.<name>.permission` and category `permission` overlays carry grants.
- No per-seat grants. A seat follows `councillor`.
- No diagnostic for a grant written under `connections-researcher`. The guide states that it is ignored.
- No check of which plugin registered a tool name. A built-in or granted name is honoured whoever registers it.
- No inspection of a granted tool's inputs or effects. A grant is trust, as for MCP tools.
- No gate on host version for grants. The reserved list is fixed and covers the hosts observed.
- Nothing is emitted to make a tool offered. The host already offers a directly registered plugin tool to these roles.
- `execute` stays refused to read-only roles.

### Deferred to Separate Tasks

- A host-provided origin marker for tools would replace the reserved list. That is an upstream request, not part of this change.
- Whether read-only roles get a host fetch route back on hosts without `webfetch` stays on the v4 list (#1777).

---

## Context & Research

### Relevant Code and Patterns

- `src/lib/read-only-policy.ts`: `decideReadOnlyCall` is the one v2 decision for a read-only agent. It allows `READ_ONLY_BASE_TOOLS` without reading rules, then `webfetch` unless a Systematic rule denies the URL, then `isGrantedMcpCall`, which returns false for a missing or `opencode` namespace before it reads any rule. `grantsTool` reads the agent's planned rules with the last match winning and excludes blanket names.
- `grantsTool` has a second consumer, `allowsHostApiRequest` in `src/lib/opencode-v2-role-access.ts`. Its semantics must not change.
- `src/lib/opencode-v2-tool-guard.ts`: `installToolGuard` registers the `execute.before` hook. The hook passes `agent`, `tool`, `input` and `info.options.namespace` to the decision. The event also carries `info` and `codemode`, which the guard does not read today.
- `src/lib/opencode-v2-skill-access.ts`: `READ_CLASS_TOOLS` already names the four AFT tools for the packaged-skills read allowance. It is a different decision and is not consulted by the guard.
- `src/lib/asset-plan.ts`: `collectSeatAgents` builds each seat from `councillor`, overlays included. `withReadOnlyDenies` appends the closing denies for `councillor` and seats, not for the researcher.
- `RESEARCHER_POLICY` in `src/lib/read-only-policy.ts` has MCP off, which is how grants are kept from the researcher today.
- `createNamespaceProbe` in `tests/integration/orchestration-child-control.test.ts` registers a stand-in plugin tool on a real host. `tests/integration/orchestration-tool-scope.test.ts` holds the offered-list and seat harness, and (after #1908) a stdio MCP server run in Code Mode and out of it.

### Institutional Learnings

- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: a session allow lifts an agent's deny on v2, so the call-time guard is the boundary and rules only shape what is offered.
- `docs/solutions/best-practices/assert-per-host-version-on-a-pin-bump-2026-12-18.md`: host tests never skip by version, assert each host's own behaviour, and never write a pin or floor version literally.
- `docs/solutions/best-practices/count-real-use-before-replacing-a-removed-host-capability-2027-01-01.md`: read-only roles lost page fetching on hosts without `webfetch`, and whether they get a route back is recorded as open.

---

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "marcusrbrown/systematic: OpenCode v2 read-only tool decision and its operator config (src/lib, bundled read-only agents, their tests and docs)",
  "freshness": {
    "vcs_reference": "fbc09f36f8814f7488f028058c442e18d427fae3"
  },
  "budget": {
    "max_search_passes": 3,
    "max_candidate_inspections": 15,
    "exhausted": true
  },
  "candidates": [
    {
      "path_or_symbol": "src/lib/read-only-policy.ts#decideReadOnlyCall",
      "description": "The one v2 decision for a read-only agent: READ_ONLY_BASE_TOOLS, then webfetch unless denied, then isGrantedMcpCall; else refused with allowedList(policy). Any new admission path and its refusal message belong here. Changed in bcd5e96: the MCP clause of the refusal now reads 'that the host offers to it directly'.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/read-only-policy.ts#isGrantedMcpCall, HOST_NATIVE_NAMESPACE",
      "description": "Returns false before reading operator rules unless namespace is a non-empty string outside the host's own namespaces (HOST_NAMESPACES and any namespace under one, since fbc09f36); this refuses a namespace-less plugin tool. The check also stops an overlay 'shell: allow' from passing, since the closing denies name 'bash', not 'shell'. Unchanged by the three commits.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/read-only-policy.ts#ReadOnlyPolicy, readOnlyPolicyOf, readOnlyAgentNames",
      "description": "Who is read-only (connections-researcher, councillor, council_seats) and the webfetch, websearchDenied and mcp flags. RESEARCHER_POLICY has mcp false, so no operator grant reaches the researcher today. Unchanged by the three commits.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/read-only-policy.ts#grantsTool, wildcardMatches",
      "description": "Operator-grant reading: last match wins; a bare '*' allow or 'ask' is no grant. Already works on any tool name. Also used by the host API refusal. Unchanged by the three commits.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/read-only-policy.ts#READ_ONLY_BASE_TOOLS",
      "description": "Fixed exact names every read-only agent may call: read, grep, glob, skill, systematic_search, systematic_skill. Allowed by name without reading rules, whoever registered the name. Unchanged by the three commits.",
      "disposition": "insufficient",
      "insufficiency_reason": "A code constant shared with the researcher, with no operator input and no other plugin's tool names."
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-tool-guard.ts#buildGuardTable, plannedRules",
      "description": "Builds the per-agent table once from the frozen snapshot, carrying the planned Systematic rules into the decision. Operator rules already arrive; OpenCode's own agent permission is not seen. Source unchanged in the three commits.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-tool-guard.ts#namespaceOf, refuseOutsideAllowlist, installToolGuard",
      "description": "The execute.before hook. Passes agent, tool, info.options.namespace and input to the decision and throws to refuse. event.info and event.codemode are available and unread. Source unchanged in the three commits.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-skill-access.ts#READ_CLASS_TOOLS",
      "description": "The only list of other plugins' tool names treated as read-only: aft_outline, aft_zoom, aft_search, ast_grep_search, plus read, grep, glob. Turns an external_directory ask into allow for the packaged skills directory. Source unchanged in the three commits.",
      "disposition": "insufficient",
      "insufficiency_reason": "Not consulted by the tool guard; its purpose is path access, not call admission."
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-role-access.ts#allowsHostApiRequest",
      "description": "A second consumer of grantsTool: an operator rule for opencode_api lifts the host API refusal. Precedent for a Systematic overlay grant lifting a hook refusal. Source unchanged in the three commits.",
      "disposition": "insufficient",
      "insufficiency_reason": "Covers the opencode_api permission action only; host API requests are not tool calls."
    },
    {
      "path_or_symbol": "src/lib/config-schema.ts#permissionSchema, AgentOverlaySchema.permission, CategoryOverlaySchema.permission",
      "description": "Any string key to allow, ask or deny, or a pattern map; trust-protected, so project config is ignored. An allow for a plugin tool on councillor is accepted today and has no effect on v2. Schema unchanged in the three commits.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/asset-plan.ts#addPermissionRules, withReadOnlyDenies, collectSeatAgents",
      "description": "Folds overlay permissions into ordered triples, appends read-only denies last for councillor and seats, and builds each seat as a copy of councillor with its overlays. Source unchanged in the three commits.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/config-schema.ts#SketcherSchema.extra_tools; src/lib/opencode-v2-sketcher.ts#withExtraTools",
      "description": "User-owned exact tool ids that sketcher keeps among the request's offered direct tools. The nearest operator precedent for naming more tools. Source unchanged in the three commits.",
      "disposition": "insufficient",
      "insufficiency_reason": "Applies to the sketcher request's tool list only; no read-only agent reads this option."
    },
    {
      "path_or_symbol": "tests/unit/read-only-policy.test.ts; tests/unit/opencode-v2-tool-guard.test.ts",
      "description": "Pin the grant rules, the namespace requirement, refusal of granted non-namespaced tools and the exact allowlist. bcd5e96 added an assertion that the refusal for a granted Code Mode tool called by name contains 'that the host offers to it directly'.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "tests/integration/orchestration-child-control.test.ts#createNamespaceProbe; tests/integration/orchestration-tool-scope.test.ts",
      "description": "Real-host proof that a plugin tool with an overlay grant is refused to councillor (createNamespaceProbe, ORCH-6), and the offered-list and seat harness. bcd5e96 added a v2 describe to the scope file that runs a real stdio MCP server: a grant for a codemode:false server runs for councillor and a seat; a grant for a server left in Code Mode is not offered and is refused by name; an ungranted server tool is refused.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "tests/integration/fixtures/mcp-instructions-server.ts#MCP_FIXTURE_SERVER",
      "description": "A stdio MCP server with one tool, used as the real MCP case in orchestration-tool-scope. Optional call-log argument appends one line per tools/call so the test can show whether a call reached the server. Added in bcd5e96.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "HARNESSES.md (OpenCode v2 row, MCP paragraph, ORCH-13, ORCH-14)",
      "description": "Documents the v2 MCP rule: a granted tool runs only when the host offers it directly (codemode false, or execute denied for the role); a Code Mode server is refused by direct call and through execute. ORCH-13 is a local offer matrix (not in CI); ORCH-14 names the real stdio test. Changed in bcd5e96.",
      "disposition": "extend"
    }
  ]
}
```

---

## Key Technical Decisions

- KTD1. **A tool without a namespace is admitted only on evidence of a direct call.** The guard passes the decision whether the event carries the tool's registration info and whether the call came from Code Mode. A built-in AFT tool or an exact grant is admitted only when the info is present and the call is not a Code Mode call. Rationale: the host runs the guard before it resolves a hidden Code Mode tool called by name, so that call arrives with no info, and admitting it would run the tool without a separate `execute` call. The pin marks that first event as a Code Mode call and the floor does not, so info is the fact both hosts share.
- KTD2. **A fixed reserved list keeps host tools ungrantable.** The list holds the host's own tool ids under their v1 and v2 names, the prefixes of the host's session, automation and machine tools, and Systematic's own tool prefix. It is built from the host's tool registrations in source at the pin and the floor, with the offered lists as a cross-check. It includes tools the host offers directly only when `execute` is denied, such as `classify`. Namespaced host tools are already refused by the host-namespace check. It is checked before a grant of a tool without a namespace is read. Rationale: the host reports nothing about a tool's origin, so a name list is the only discriminator available. A tool a later host adds is grantable by its exact name until the list gains it, which the guide states.
- KTD3. **Exact names only for tools without a namespace.** The rule that grants must have an action equal to the tool name. Rationale: `aft_*` would also grant `aft_safety`, which changes files, and `?*` would match every tool. Namespaced MCP grants keep patterns, since a namespace already bounds them to one server.
- KTD4. **Category overlays grant as agent overlays do.** The planned rules the guard reads already merge both, and the reserved list removes the case that made category grants dangerous (a `shell` allow written for the reviewers).
- KTD5. **Only a rule that names a built-in removes it, and the last such rule decides.** A blanket deny does not remove a built-in, although it still revokes a grant. Rationale: the host already hides everything under a blanket deny, and refusing `read` on a blanket rule would leave a role with nothing on a config that works today. Last match wins because an `agents.councillor.skills` list emits a deny for `skill` followed by an allow per skill, and that role must keep the skills it was given.
- KTD6. **One policy field gates all three additions.** Built-in AFT tools, deny-honouring and grants apply where the policy allows operator grants today, which is `councillor` and the seats. The researcher's policy has it off. The four AFT names stay out of the base list the researcher shares.
- KTD7. **The AFT names live in one constant.** The policy module owns the list and the skill-access module's read-class set includes it, so the two cannot drift.
- KTD8. **Deny-honouring starts refusing the councillor's skill tools at call time.** The bundled `councillor` definition denies `skill` and `systematic_skill`, and the guard allows them today when a permissive session re-offers them. This is the intended result of R6. The guide on main still says these roles keep the skill tools; #1906 corrects it, and U4 checks that no record lists them for `councillor` or the seats.

---

## Open Questions

### Resolved During Planning

- Where grants are written: the existing `permission` overlays, not a new key.
- Whether a category overlay grants: yes (KTD4).
- Whether hidden Code Mode tools become callable once grants accept a missing namespace: no (R4, KTD1).
- Whether grants are refused on host versions not yet observed: no. The reserved list is fixed.
- Whether the researcher gets a diagnostic for an ignored grant: no.

### Deferred to Implementation

- The exact contents of the reserved list. U1 reads the host's tool list on the pin and the floor and records the ids.
- The refusal message wording. It must not promise a tool the guard would refuse, and the researcher's message must not change.
- Whether AFT registers its four tools as direct tools on the hosts tested. U1 observes it with the real plugin or a registration-faithful stand-in.

---

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

Decision order for a call from `councillor` or a seat:

| Step | Condition | Outcome |
|---|---|---|
| 1 | The tool is a built-in, and the last rule that names it denies it for every resource | Refuse |
| 2 | The tool is a base tool | Allow |
| 3 | The tool is `webfetch` and the policy allows it | Existing URL decision |
| 4 | The tool has a namespace | Refuse the host's own namespaces (the existing host-namespace check); otherwise the existing MCP grant decision. The decision ends here. |
| 5 | The call is not a direct call (no registration info, or a Code Mode call) | Refuse |
| 6 | The tool is one of the four AFT read tools | Allow |
| 7 | The tool is on the reserved list | Refuse |
| 8 | A rule with an action equal to the tool name grants it, and no later rule revokes it | Allow |
| 9 | Otherwise | Refuse |

Steps 5 to 8 apply only to a tool with no namespace. For the researcher, steps 1 and 5 to 8 do not apply.

---

## Implementation Units

### U1. Observe what the guard receives on both hosts

- [x] U1

**Goal:** Establish on the pinned host and the floor the facts KTD1 and KTD2 rest on, before the decision changes.

**Requirements:** R1, R3, R4

**Dependencies:** #1908 merged, which adds the stdio MCP server cases this unit extends.

**Files:**
- Modify: `tests/integration/orchestration-tool-scope.test.ts`
- Modify: `tests/integration/orchestration-child-control.test.ts`

**Approach:**
- Register a logging probe plugin ahead of Systematic in the fixture, because a refusal stops later hooks. Record, for each call, the tool id and whether registration info, a namespace and the Code Mode marker are present.
- Cover four calls from `councillor`: a directly registered plugin tool with no namespace, a direct MCP tool, a hidden Code Mode MCP tool called by name, and a host tool.
- Build the reserved list from the host's tool registrations in source at the pin and the floor, including tools that depend on model, flag or client. Use the offered lists of an unrestricted agent on each host as a cross-check.
- Observe whether AFT's four tools are offered to `councillor` as direct tools and whether they carry a namespace, with the real plugin if it installs in the isolated fixture, otherwise with a stand-in registered the way AFT registers them.

**Execution note:** Characterization first. These tests pass on main and state today's behaviour.

**Patterns to follow:**
- `createNamespaceProbe` in `tests/integration/orchestration-child-control.test.ts`
- The recording model and per-server call logs in `tests/integration/orchestration-tool-scope.test.ts`

**Test scenarios:**
- Integration: a direct plugin tool with no namespace reaches the guard with registration info and without the Code Mode marker, on both hosts.
- Integration: a hidden Code Mode MCP tool called by name reaches the guard with no registration info, on both hosts.
- Integration: a direct MCP tool reaches the guard with its server's namespace.
- Integration: a stand-in or real `aft_search` is in the offered list for `councillor` and a seat.

**Verification:**
- The four observations hold on the pin and the floor.
- Stop and return to the owner if a hidden tool called by name carries registration info, if a direct plugin tool lacks it, if AFT's tools are not offered directly to these roles, or if they carry a namespace.

### U2. Admit built-in and granted plugin tools in the policy

- [x] U2

**Goal:** Change the read-only decision to the order in the design table.

**Requirements:** R1, R2, R3, R4, R5, R6, R7

**Dependencies:** U1

**Files:**
- Modify: `src/lib/read-only-policy.ts`
- Modify: `src/lib/opencode-v2-tool-guard.ts`
- Modify: `src/lib/opencode-v2-skill-access.ts`
- Test: `tests/unit/read-only-policy.test.ts`
- Test: `tests/unit/opencode-v2-tool-guard.test.ts`
- Test: `tests/unit/opencode-v2-skill-access.test.ts`

**Approach:**
- The guard passes the two direct-call facts from the event to the decision. A missing or malformed value counts as not direct.
- The policy module owns the AFT list and the reserved list. The skill-access read-class set includes the AFT list.
- The exact-name grant check sits beside `grantsTool` and does not change it, since the host API refusal uses it.
- The refusal message lists what the role may call without promising a tool the guard would refuse. The researcher's message is unchanged.
- A refusal for a tool in one of the host's own namespaces says the namespace is reserved for the host and that an MCP server with that name must be renamed to be granted.
- Update the module header comments that describe the namespace rule.

**Execution note:** Test-first. Each new assertion is seen failing before the change.

**Patterns to follow:**
- `decideReadOnlyCall` and `isGrantedMcpCall` in `src/lib/read-only-policy.ts`
- The exact-set test on `READ_CLASS_TOOLS`

**Test scenarios:**
- Happy path: `aft_outline`, `aft_zoom`, `aft_search` and `ast_grep_search` called directly are allowed for `councillor` and a seat with no rules.
- Happy path: `ctx_search` called directly is allowed for `councillor` when a rule `ctx_search: allow` exists, and refused without it.
- Happy path: a category-level exact allow grants the same tool.
- Edge case: `aft_*: allow` does not grant `aft_safety`; `?*: allow`, `*_*: allow` and a blanket `*: allow` grant nothing.
- Edge case: an exact allow followed by an exact deny, or by a blanket deny, grants nothing.
- Edge case: an `ask` and a resource-scoped allow grant nothing.
- Error path: an exact allow for `shell`, `bash`, `write`, `edit`, `patch`, `execute`, `subagent`, `task`, `websearch`, a host session tool, a host automation tool and a Systematic child-control tool grants nothing.
- Error path: a built-in AFT tool and a granted tool are refused when registration info is absent, and when the call is marked as a Code Mode call.
- Error path: a namespaced MCP tool keeps its present decision, including a `server_*` pattern grant and the refusal of the host's own namespace.
- Error path: an exact allow for a tool in the host's own namespace whose name is outside the reserved list grants nothing.
- Edge case: `aft_search: deny` refuses `aft_search`; `aft_*: deny` refuses all four AFT tools; `read: deny` refuses `read`; a blanket `*: deny` refuses none of them.
- Edge case: `aft_search: deny` followed by `aft_search: allow` allows it.
- Edge case: a `councillor` with a `skills` list (a `skill` deny followed by an allow per skill) is allowed `skill`.
- Edge case: with the bundled `councillor` rules, `skill` and `systematic_skill` are refused.
- Error path: for `connections-researcher`, all four AFT tools are refused, an exact allow grants nothing, and `read: deny` does not change its decision.
- Happy path: the refusal for `councillor` names the direct-offer condition; the researcher's refusal text equals its text on main.
- Error path: the refusal for a granted tool in the namespace `browser` names the reserved namespace.
- Happy path: `READ_CLASS_TOOLS` still equals its present set.

**Verification:**
- The unit files pass, and the tests named in U3 as changing meaning fail until U3 updates them.
- Typecheck and lint pass.

### U3. Prove the new rules on real hosts

- [x] U3

**Goal:** Show on the pin and the floor that the guard admits and refuses as R1 to R7 say, under a session that allows everything.

**Requirements:** R1, R2, R3, R4, R5, R6, R7

**Dependencies:** U2

**Files:**
- Modify: `tests/integration/orchestration-child-control.test.ts`
- Modify: `tests/integration/orchestration-tool-scope.test.ts`

**Approach:**
- Rewrite the test that asserts a granted plugin tool is refused for `councillor`: it now runs. Keep its control for an agent the guard does not cover.
- Run the refusal cases under a session-level allow, so the guard and not the host's rules is what is proven.
- Keep the #1908 cases for a hidden Code Mode MCP tool. They must pass unchanged.
- Assert outcomes by what ran: the stand-in tool's own marker or call log, and a marker file that a refused shell or write would have created.
- No version-keyed skips and no pin or floor version literal in either file.

**Patterns to follow:**
- `createNamespaceProbe` and the session-allow cases under "an orchestration role under a permissive session"
- The call-log assertions added in #1908

**Test scenarios:**
- Integration: a stand-in plugin tool named `aft_search` runs for `councillor` and a seat with no config, and is refused for `connections-researcher`.
- Integration: a stand-in tool with another name is refused for `councillor` without a grant and runs with an exact grant; the seat follows.
- Integration: under a session that allows everything, exact grants for the host's shell, write, `execute` and dispatch tools run nothing, and no marker file appears.
- Integration: a pattern grant and a blanket allow do not let the stand-in tool run.
- Integration: `aft_search: deny` in the overlay refuses the built-in under a session that re-offers it.
- Integration: an MCP tool on a server left in Code Mode, granted by its exact name, is still not offered, refused by name, and the server receives no call; the `codemode: false` server still runs.
- Integration: a grant written under `connections-researcher` runs nothing.
- Integration: where the host has a session-create tool, the existing host-namespace case requires that the tool is offered to both roles, that each call is refused and that the control agent creates a session. Where the host lacks the tool, session rename carries the case. The branch is made inside the test body with the version helper in `tests/integration/opencode-v2.test.ts`.
- Integration: the refusal the agent receives for a granted tool on a server left in Code Mode contains the direct-offer clause.
- Integration: with a server left in Code Mode and `execute` denied for `councillor`, the granted tool is offered directly and the server receives one call.

**Verification:**
- Both files pass on the pinned host and on the floor, with no skipped test.
- Reverting each rule in turn (the direct-call check, the reserved list, the exact-name check, the researcher exclusion) makes at least one of these tests fail.
- The host-contract guard passes on the shard logs.

### U4. Update the guide and the records

- [x] U4

**Goal:** State the new rules where operators and maintainers read them, and remove claims that are now false.

**Requirements:** R9

**Dependencies:** U3, and #1906 merged.

**Files:**
- Modify: `docs/src/content/docs/guides/native-orchestration.mdx`
- Modify: `docs/src/content/docs/guides/cross-project-connections.mdx`
- Modify: `HARNESSES.md`
- Modify: `ARCHITECTURE.md`
- Modify: `src/lib/AGENTS.md`
- Modify: `agents/review/README.md`
- Modify: `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`

**Approach:**
- Guide: the councillor and seat tool list gains the four AFT tools "where AFT is installed". The MCP access section becomes a section on granting a tool, covering plugin tools and MCP tools: exact names for plugin tools, the host tools that cannot be granted, the direct-offer condition, that a grant is trust, and that a seat follows `councillor`.
- Guide: state that AFT also offers these roles tools that write and run commands (`bash_write` and others), which stay refused unless granted by exact name.
- Guide: state that AFT's outline and zoom fetch URLs, that `webfetch` rules do not cover them, and that denying those two tools closes the route. Correct the sentence that says these roles have no way to fetch a page on a host without `webfetch`.
- Guide: under Full Code Mode, say that AFT's search tools stay available to these roles when AFT is installed.
- Guide: an upgrade note. An exact allow for a plugin tool already written under `agents.councillor.permission` or the councillor's category did nothing on v2 before this release and grants the tool from it.
- Guide and `HARNESSES.md`: no list gives the skill tools to `councillor` or the seats.
- Connections guide: one sentence that a grant written for the researcher is ignored.
- `HARNESSES.md`: the OpenCode v2 row, the MCP paragraph, ORCH-4, ORCH-6 and ORCH-14, and one evidence item for the U3 tests, with the versions they ran on.
- The learning gains a dated update. Its statement that the guard refuses every other tool is qualified.

**Test scenarios:**
- Test expectation: none -- documentation and records.

**Verification:**
- The content gate, surface drift and the docs build pass.
- No sentence in the two guides or `HARNESSES.md` says a plugin tool cannot be granted to a read-only role, or that the councillor and seats cannot fetch a page where AFT is installed.

---

## System-Wide Impact

- **Interaction graph:** the `execute.before` guard and the policy it calls. The packaged-skills read allowance shares the AFT list. The host API refusal shares `grantsTool`, which does not change.
- **Error propagation:** a refusal stays a thrown error that becomes that call's result. A missing or malformed direct-call fact refuses.
- **API surface parity:** OpenCode v1 has no guard and already lets these roles call plugin tools. Pi and Claude Code have their own tool lists and do not change.
- **Integration coverage:** the session-allow cases in U3 are the only proof that the reserved list holds against the host, since unit tests use synthetic events.
- **Unchanged invariants:** the host's own `execute`, shell, file-write and dispatch tools stay refused to every read-only role. A granted plugin or MCP tool is not inspected and may do any of these. The researcher's allowed list is the same set. Namespaced MCP grants behave as before. A blanket allow grants nothing.

---

## Risks & Dependencies

| Risk | Mitigation |
|---|---|
| A later host adds a tool that writes, and an operator grants it by exact name | Accepted. The grant is explicit and user-level, and the guide states the list is fixed. |
| A host sends registration info for a hidden tool called by name | U1 stops the work if either host does. |
| AFT registers its read tools through Code Mode only, or with a namespace, on some host | U1 observes it, stops and returns to the owner. |
| An exact allow already in `agents.councillor.permission` or the councillor's category becomes a live grant on upgrade | Accepted. The guide and the PR description carry an upgrade note. No diagnostic is added. |
| An operator's `webfetch` deny for `councillor` does not cover URLs fetched through AFT's outline and zoom | Accepted by the owner. The guide states it and says that denying those two tools closes the route. |
| A user's existing rule that names a built-in and denies it starts refusing calls | Intended (R6). The host already hides a denied tool unless a session re-offers it. |
| Another plugin registers a tool under an AFT name | Declined -- covered by the owner's ruling that name collisions between plugins are not Systematic's to harden against. |
| A granted tool such as `ctx_reduce` removes context a seat needs | Declined -- covered by the grant being an explicit operator choice. The guide names the example. |
| Grants on host versions not yet observed | Declined -- not established at the current pin. The reserved list covers the pin and the floor. |
| #1906 and #1908 edit the same guide section, records and tests | Both merge first. U4 rewrites the shared passages once. |

---

## Documentation / Operational Notes

- Ships as a `feat`, a minor release.
- The PR description carries the upgrade note about existing exact allows.
- Operators who want Magic Context's tools for a council add exact names under `agents.councillor.permission`. The guide gives `ctx_search` as the example and notes that `ctx_reduce` changes what the seat sees next.

---

## Sources & References

- Related code: `src/lib/read-only-policy.ts`, `src/lib/opencode-v2-tool-guard.ts`, `src/lib/opencode-v2-skill-access.ts`
- Related past work: `docs/plans/2026-11-30-001-feat-native-orchestration-plan.md`, recorded completed. It made unrecognized tools fail closed and put operator-granted MCP tools outside the read-only guarantee. This plan extends the grant to plugin tools and keeps the fail-closed default.
- Related past work: `docs/plans/2026-12-29-002-fix-opencode-2-7-role-access-plan.md`, recorded completed. It kept `execute` from read-only roles and removed a Systematic fetch tool. This plan adds no fetch tool of its own; the web route comes from a tool the operator installed.
- Related past work: `docs/plans/2026-12-22-002-feat-sketcher-extra-tools-plan.md`, recorded completed. It chose exact ids with no patterns for Sketcher. This plan applies the same rule to plugin tool grants and reuses the existing permission overlay.
- Related PRs/issues: #1906, #1908, #1777
