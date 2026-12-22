---
title: "feat: Let the user name extra tools for sketcher"
type: feat
status: active
date: 2026-12-22
---

# feat: Let the user name extra tools for sketcher

## Overview

`sketcher` offers one or two tools, chosen by `sketcher.tools`. A new user-only setting, `sketcher.extra_tools`, lists exact tool ids that a `sketcher` request also keeps when the host offers them. The agent stays minimal by default and the user shapes it. A named tool that is not offered is reported, and so are a direct-only MCP server's tools that `sketcher` removes. The reports go to the server's standard error, which a default OpenCode v2 setup discards, so until the visible-diagnostics work lands the guide is what explains both cases.

## Problem Frame

`sketcher`'s request hook deletes every direct tool except the ones `sketcher.tools` selects. No host or Systematic setting keeps one more. In recorded sessions the model searched the Code Mode catalog for `question` 24 times across four sessions and found nothing: `question` is never in the catalog, and the hook removes it from the request.

An MCP server configured to stay out of Code Mode offers its tools only as direct tools. The hook removes those too, so under `execute` or `both` the server is unreachable and nothing says why. All four of the owner's MCP servers are configured that way.

This deliberately extends the December requirements for `sketcher`, which said "Every other tool is absent from the request".

## Requirements Trace

- R1. `sketcher.extra_tools` is a list of exact tool ids. A bundled `sketcher` request keeps a listed id when that tool is still in the request's direct tools when the `sketcher` hook runs.
- R2. The setting is user-only, like the rest of the `sketcher` block. A project value is ignored with the existing warning.
- R3. A listed id that is not in the request's direct tools is reported once per session per id. Nothing is substituted and the turn continues.
- R4. With the list empty or absent, tool selection and instruction cuts are exactly today's.
- R5. Under `execute` or `both`, when the hook removes tools of an MCP server that stays out of Code Mode, a report names the server once per session and says how to reach it.
- R6. A report never fails, delays past a bound, or changes the model request.
- R7. The guide, `HARNESSES.md` and the module docs describe the setting and stop saying that no other tool can be reached.

## Scope Boundaries

- Exact ids only: no patterns, presets or groups, and matching is literal on case and whitespace.
- No id is rejected by name, including `subagent`, `skill`, `shell` and `execute`.
- Hooks that run earlier are unchanged. Systematic's search hook removes `systematic_code_search` from the direct tools first, so naming that id is reported as not offered; `systematic_search` is the id to name.
- The hook keeps or removes tools. It adds none and changes no permission.
- The instruction cuts follow `sketcher.tools` only. Keeping `execute` under `shell` does not bring back the Code Mode catalog, keeping an MCP tool under `shell` does not bring back the MCP instructions, and the host skill guidance stays cut.
- The composed prompt is unchanged, including the tool line taken from FreeHand.
- The usage line still counts only `sketcher`'s own steps, including when a kept `subagent` dispatches a child.
- OpenCode v2 only. A user-owned `sketcher` agent is untouched.

### Deferred to Separate Tasks

- Showing these reports to a person in the TUI: the visible-diagnostics work, whose requirements are in `docs/brainstorms/2026-12-22-visible-diagnostics-requirements.md` on an unmerged branch. This plan raises its reports through the existing reporter, and they become toasts when that channel lands.

## Context & Research

### Relevant Code and Patterns

- `src/lib/opencode-v2-sketcher.ts`: `decideSketcherRequest` is pure and returns `keep`, `cutKeys` and at most one diagnostic. `selectTools` builds the keep set. `keepOnly` deletes in place, so host order is preserved. `limit` applies the decision for both the `context` and `compaction` hooks. `oncePerSession` is a bounded reporter keyed by session id only. `lookup` and `bounded` give the usage line's host reads a deadline and a single-flight slot.
- `src/lib/config-schema.ts` (`SketcherSchema`, strict and trust-protected), `src/lib/config.ts` (`DEFAULT_CONFIG.sketcher`, `SketcherConfig`, `mergeSketcher`, which merges field by field).
- `docs/scripts/generate-config-reference.ts` holds a hand list of `sketcher` sub-fields. A field missing from it is silently left out of the reference.
- The `project_skills` field is the pattern for a new `sketcher` field: schema entry and description style, merge line, protected-field handling, generated schema and reference, guide table row, unit tests.
- Host facts read at v2.6.1 and the 2.4.2 floor: the request's tool map carries description and input schema only, and the host drops entries a hook invents. `ctx.tool.list()` returns each registered tool with its namespace and whether it stays out of Code Mode. An MCP tool's namespace is its server's normalized name. `ctx.mcp.list()` returns the servers. Neither call has been run from inside a request hook.
- `tests/integration/sketcher.test.ts` with `startSketcherHost` and the MCP fixture `tests/integration/fixtures/mcp-instructions-server.ts` (server `sketchprobe`, tool id `sketchprobe_probe`). The harness does not expose server output today.

### Institutional Learnings

- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: a session allow re-offers a tool an agent rule denied, which is why the tool limit lives in the hook. It also means "named and denied" is not a guarantee of absence.
- `docs/solutions/integration-issues/opencode-plugin-hook-silent-defect-swallow-2026-05-19.md`: on v2 every hook callback runs through the shared guard. `HARNESSES.md` records that a throwing `context` hook fails the turn, and the sync guard does not catch a rejected promise, so an async host read inside the hook needs its own catch.
- `docs/solutions/integration-issues/security-guard-registration-must-fail-closed-2026-11-09.md`: the installer order that withholds the agent when its hook fails to register stays as it is.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "systematic repo: src/, agents/, scripts/, HARNESSES.md",
  "freshness": { "vcs_reference": "c553aaf60c4c04840e7a6d63bca2502516441dae" },
  "budget": { "max_search_passes": 4, "max_candidate_inspections": 12, "exhausted": true },
  "candidates": [
    { "path_or_symbol": "src/lib/config-schema.ts#SketcherSchema", "description": "User-only sketcher block (enabled, tools, project_skills), trustProtected, strict; merged by mergeSketcher in config.ts.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/opencode-v2-sketcher.ts#decideSketcherRequest", "description": "Pure decision for a bundled sketcher request; selectTools and keepOnly delete every unselected tool key in context and compaction.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/opencode-v2-sketcher.ts#oncePerSession", "description": "Bounded once-per-session reporter used by reportOnce and reportMeterOnce; keyed by session id only.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/config-schema.ts#AgentOverlaySchema", "description": "agents.<name> overlay: model, variant, sampling, mode, disable, skills, permission; strict, no tools key.", "disposition": "insufficient", "insufficiency_reason": "A permission allow can only make the host offer a tool; the sketcher hook still deletes it." },
    { "path_or_symbol": "src/lib/config-schema.ts#PiSubagentsAgentOverlaySchema", "description": "pi_subagents.agents.<name>.tools comma selector for exported Pi personas.", "disposition": "insufficient", "insufficiency_reason": "Pi export only; never reaches an OpenCode request." },
    { "path_or_symbol": "src/lib/asset-plan.ts#applyAgentOverlays", "description": "Builds each agent's permission rules; withChildControlDenies appends trailing denies; composeSketcher builds the prompt.", "disposition": "insufficient", "insufficiency_reason": "Shapes permissions and prompt, not the request tool list." },
    { "path_or_symbol": "src/lib/opencode-v2-tool-guard.ts#installToolGuard", "description": "execute.before allowlist for read-only agents and dispatch refusal for named roles.", "disposition": "insufficient", "insufficiency_reason": "Refuses calls; does not shape offered tools and does not name sketcher." },
    { "path_or_symbol": "src/lib/read-only-policy.ts#grantsTool", "description": "Whether planned rules grant a read-only role one MCP tool.", "disposition": "insufficient", "insufficiency_reason": "Call-time grant check for read-only roles only." },
    { "path_or_symbol": "src/lib/search-tool.ts#dropSearchCodeTool", "description": "context and compaction hook that deletes systematic_code_search from any direct tool list.", "disposition": "insufficient", "insufficiency_reason": "Removes one fixed id; no user choice." },
    { "path_or_symbol": "src/lib/agent-overlays.ts#validateAgentOverlays", "description": "Fails the load on an unknown bundled agent or skill name; removed-names.ts warns on removed ones.", "disposition": "insufficient", "insufficiency_reason": "Load-time check against bundled inventories; tool ids are host-registered and unknown then." },
    { "path_or_symbol": "src/lib/opencode-v2-skills.ts#createDurableSkillOutputs", "description": "Local reportOnce keyed by failure kind.", "disposition": "insufficient", "insufficiency_reason": "Once per process per kind, not once per session." },
    { "path_or_symbol": "src/lib/opencode-v1.ts#setChildControl", "description": "Adds or deletes child-control tools in the v1 plugin tool registry.", "disposition": "insufficient", "insufficiency_reason": "v1 registration for all agents; sketcher is v2 only." },
    { "path_or_symbol": "src/lib/opencode-v2-skill-access.ts", "description": "Named in the concern. Not inspected within budget; opened afterwards: an external_directory permission hook for packaged skill files.", "disposition": "undispositioned" }
  ],
  "excluded_scopes": [
    { "scope": "claude-code/ and Pi runtime (src/pi.ts)", "reason": "sketcher is OpenCode v2 only" }
  ]
}
```

## Key Technical Decisions

- **A list of ids on the `sketcher` block, not the permission overlay.** An allow under `agents.sketcher.permission` already means "do not ask". Reading it as "keep this tool" would change what existing config does, and a permission rule can only make the host offer a tool; the hook would still delete it.
- **"Not offered" means not offered as a direct tool on this request.** A tool the host has moved into the Code Mode catalog is never in the request's tool map, so naming it is reported even though a script can reach it. The report says "not offered as a direct tool on this request" and, when `execute` is kept, that the tool may be reachable through it.
- **Each request decides from its own tool map.** A server that connects late or a model switch changes what is offered. The hook does not freeze the first request's set for cache stability.
- **Reports get their own once-per-session instances.** The existing reporter is keyed on session id alone, so a second kind of report on the same instance would be dropped. Missing ids are reported once per id; removed MCP tools once per server; the existing `tools`-setting report keeps its own. Requests, agent switches and compaction share them within a server process. A request emits at most one message per kind: one naming every newly missing id, sent without waiting for the registry reads, and one naming every newly affected server.
- **MCP attribution comes from the host's tool registry, read under a deadline.** The removed keys are matched against registered tools that stay out of Code Mode and whose namespace is an MCP server's normalized name. The two host reads are caught and bounded the way the usage line's are. When they fail, time out or do not attribute a tool, the MCP report is skipped and nothing else changes.
- **The MCP report says what was removed.** Removing some of a server's offered tools is reported as some; removing all is reported as all. A server whose tools are in the catalog, a tool the host did not offer, and the `shell` setting produce no report.
- **No name block.** A kept `subagent` dispatches for real, a kept `systematic_skill` is offered but its calls are refused under `sketcher`'s skill deny, and `systematic_task_*` cannot be re-offered by a Systematic overlay. The guide says so. Effective host permissions decide what is offered; the list only stops the hook removing it.

## Open Questions

### Resolved During Planning

- Does a kept `question` need a permission rule? No: the host's base rule allows it for a plugin agent. It needs a client that can answer.
- Does the list apply to the host's summary request? Yes, through the same decision, with no usage line, and it shares the report budget.
- Does a higher trusted config layer add to the list or replace it? Replace, as every other field does.
- Does an empty list change anything when an MCP server is direct-only? Yes, in one way: R5's report can fire. Selection and cuts are identical.

### Deferred to Implementation

- Whether `ctx.tool.list()` and `ctx.mcp.list()` answer from inside the `context` and `compaction` hooks on the pinned host and on the floor, and how long they take. Unit 3 starts by running this. If they do not answer reliably on the pin, drop Unit 3's report and R5, remove the MCP report from the Overview, keep the guide text, and say so in the PR.
- Whether the registry read can be cached for a session or must be read per request to stay correct when a server connects late.
- The tool ids a user is likely to name from other plugins, for the guide's example. Read them from a real request.

## Implementation Units

- [ ] **Unit 1: The config field**

**Goal:** `sketcher.extra_tools` is accepted, user-only, merged, and in the generated schema and reference.

**Requirements:** R1, R2, R4

**Dependencies:** None

**Files:**
- Modify: `src/lib/config-schema.ts`
- Modify: `src/lib/config.ts`
- Modify: `docs/scripts/generate-config-reference.ts`
- Regenerate: the config schema JSON under `docs/public/schemas/`, and the field reference in `docs/src/content/docs/reference/configuration.mdx`
- Test: `tests/unit/config-schema.test.ts`
- Test: `tests/unit/config.test.ts`
- Test: `tests/unit/generate-config-reference.test.ts`
- Test: `tests/unit/asset-plan.test.ts`

**Approach:**
- An array of non-empty strings, default empty. The description says exact ids, kept only when the host offers them, user-only, applied on restart. Extend the block description and its examples the way `project_skills` did.
- Add the field to the defaults, the config type, the field-by-field merge, and the reference generator's hand list.
- `tests/unit/asset-plan.test.ts` and other tests that compare the whole `sketcher` object need the new default.

**Patterns to follow:**
- `project_skills` in the same files.

**Test scenarios:**
- Happy path: a user config with `extra_tools: ["question"]` loads, and the resolved config carries it.
- Edge case: an absent block or field resolves to an empty list.
- Edge case: a later user-level layer that sets only `extra_tools` keeps the other fields from earlier layers, and a later list replaces an earlier one.
- Error path: a non-string entry, an empty string, or a non-array value fails validation with the field's path.
- Error path: a project config that sets the field is ignored with the existing warning, and the user value stands.
- Happy path: the generated reference lists the field.

**Verification:**
- `bun run surfaces:affected --run` then `bun run surfaces:drift` pass with the regenerated schema and reference.

- [ ] **Unit 2: Keep the named tools and report the missing ones**

**Goal:** A bundled `sketcher` request keeps each listed id it is offered and reports each one it is not.

**Requirements:** R1, R3, R4, R6

**Dependencies:** Unit 1

**Files:**
- Modify: `src/lib/opencode-v2-sketcher.ts`
- Modify: `tests/integration/fixtures/opencode-host.ts` or the `SketcherHost` wrapper in `tests/integration/sketcher.test.ts` (an accessor for server output)
- Test: `tests/unit/opencode-v2-sketcher.test.ts`
- Test: `tests/integration/sketcher.test.ts`

**Approach:**
- The decision takes the list from the snapshot's `sketcher` config and returns the base selection plus the listed ids present in the request's tool map, and the listed ids that are absent. Duplicates and ids the base selection already keeps have no further effect.
- The base selection's fallback is unchanged and independent: `both` still falls back to `execute` when the shell is not offered, whatever is named.
- Instruction cuts stay keyed on `sketcher.tools`.
- A per-id once-per-session reporter emits one message per request naming every newly missing id.
- The same path serves the `compaction` hook.

**Execution note:** Start with the failing real-host scenario for `question`.

**Patterns to follow:**
- `decide(tools, toolKeys, overrides)` and `describe('decideSketcherRequest: the tools a setting keeps')` in the unit file; `firstRequest` and `chatToolNames` in the real-host file.

**Test scenarios:**
- Happy path (unit): `shell` with `["question"]`, request offers `shell`, `question`, `read` -> keep is `shell` and `question`.
- Edge case (unit): empty list -> the decision equals today's for `shell`, `execute` and `both`, including `both` falling back to `execute`.
- Edge case (unit): `["question", "question", "shell"]` under `shell` -> keep is `shell` and `question`; no report.
- Edge case (unit): `["Question"]` or `[" question"]` -> not kept, reported as written.
- Error path (unit): a listed id absent from the tool map -> not kept, one report naming it; the next request in the session reports nothing; a different absent id later is reported.
- Edge case (unit): an id absent on the first request and present on the second -> kept on the second, with no second report.
- Edge case (unit): `shell` with `["execute"]`, both offered -> both kept, and the cut keys are those of `shell`.
- Edge case (unit): a different agent, or a `sketcher` whose system text is not the composed prompt -> the hook does nothing and reports nothing.
- Edge case (unit): the `tools`-setting report and a missing-id report in one session are both emitted.
- Integration (real host): with `extra_tools: ["question"]`, the `sketcher` request offers exactly the selected tool and `question`, a scripted `question` call is accepted by the host, and the orchestrator's request is unchanged.
- Integration: with `extra_tools: ["no_such_tool"]`, the request offers only the selected tool, the turn completes, and server output carries one report across two requests.
- Integration: the host's summary request offers the same tools as the turn before it.
- Integration: switching to the orchestrator and back keeps the selection and adds no report.

**Verification:**
- The real-host file passes on the pinned host and on the floor, and the `question` scenario fails without the change.

- [ ] **Unit 3: Report MCP tools that are out of reach**

**Goal:** When `sketcher` removes the tools of an MCP server that stays out of Code Mode, a report names the server and the remedies.

**Requirements:** R5, R6

**Dependencies:** Unit 2

**Files:**
- Modify: `src/lib/opencode-v2-sketcher.ts`
- Modify: `HARNESSES.md` (the host check's result)
- Test: `tests/unit/opencode-v2-sketcher.test.ts`
- Test: `tests/integration/sketcher.test.ts`

**Approach:**
- First run the deferred check on a real host: call both registry reads from the `context` and `compaction` hooks and record whether they answer and how long they take, on the pin and the floor.
- Under `execute` or `both`, after the decision, attribute the removed keys to direct-only MCP servers from the registry. Report each affected server once per session: its name, whether some or all of its offered tools were removed, and the two remedies (let the server into Code Mode in the host config, or list its tool ids in `sketcher.extra_tools`).
- The reads run under the existing deadline and single-flight pattern, with their rejections caught. Any failure skips this report only. The request has already been pruned and is not delayed beyond the bound.
- Under `shell` nothing is reported.
- The unit fake host gains `tool.list` and `mcp.list`.

**Execution note:** Start with the host check. Its result decides whether the rest of the unit is built.

**Test scenarios:**
- Happy path (unit): `both`, a server with two direct-only tools, neither named -> one report naming the server and saying all were removed.
- Edge case (unit): one of the two named -> that tool kept, one report saying some were removed.
- Edge case (unit): both named -> both kept, no report.
- Edge case (unit): `shell` -> no report.
- Edge case (unit): a server whose tools are in the catalog, and a direct-only tool the host did not offer -> no report.
- Edge case (unit): a removed plugin tool that is not an MCP tool -> no report.
- Error path (unit): a registry read that throws, one that rejects, and one that never answers -> the request is pruned as decided, a missing-id report still goes out, and no MCP report appears.
- Edge case (unit): a second server affected later in the session is reported; the first is not repeated.
- Integration (real host): the fixture server set to stay out of Code Mode under `both` produces the report once across two requests; with its tool id in `extra_tools`, the request offers the tool, a scripted call returns the fixture's answer, and no report appears.

**Verification:**
- The real-host scenarios pass on the pinned host, and the host check's result is recorded in `HARNESSES.md`.

- [ ] **Unit 4: Documentation**

**Goal:** The docs describe the setting and no longer say that nothing else can be reached.

**Requirements:** R7

**Dependencies:** Units 2 and 3

**Files:**
- Modify: `docs/src/content/docs/guides/sketcher.mdx`
- Modify: `HARNESSES.md`
- Modify: `ARCHITECTURE.md`
- Modify: `src/lib/AGENTS.md`

**Approach:**
- Guide: a section on the setting with a `question` example, how to find a tool's id, and the limits in plain sentences. They are: the host must offer the tool directly; a catalogued tool may already be reachable through `execute` when `execute` is kept; with full Code Mode on (host 2.6.0 and later), a kept direct tool can also be called by name from a kept `execute` script; `systematic_task_*` cannot be re-offered by a Systematic overlay; `systematic_code_search` is removed earlier, so name `systematic_search`; a denied tool needs the host's effective permissions to offer it first; cuts follow `sketcher.tools`; a kept `subagent` dispatches and is not counted by the usage line; a kept `systematic_skill` is refused; where reports appear.
- Guide: one paragraph on MCP servers that stay out of Code Mode.
- Guide: reword the existing sentences that become false when a tool is named ("Every other tool the host would offer is removed", "not available to a `sketcher` session by any path", "`sketcher` has no `subagent` tool", "there is no skill tool to call").
- `HARNESSES.md`: scope the "Limiting a `sketcher` request" and "Reach of a call inside `execute`" rows and the `OC2-SK-LIMIT` results to "with nothing named", and add the new observations with their test counts.
- `ARCHITECTURE.md` and `src/lib/AGENTS.md`: the `sketcher` hook description.

**Test scenarios:**
- Test expectation: none -- documentation.

**Verification:**
- `bun run docs:verify` and `bun scripts/content-integrity.ts` pass.

## System-Wide Impact

- **Interaction graph:** bundled `sketcher` requests on OpenCode v2 only, through the existing `context` and `compaction` hooks. Other agents, a user-owned `sketcher`, v1, Pi and Claude Code are untouched.
- **Error propagation:** a failure in a report or a registry read is caught inside the hook and never reaches the host as a hook failure.
- **State lifecycle risks:** the tool list is part of the cached prefix. A fixed list keeps it stable. A tool that appears or disappears between requests changes the prefix on that request. Report state is per server process, so a resumed session can report again after a restart.
- **API surface parity:** the strict schema means an older Systematic reading the same user file rejects the new key.
- **Integration coverage:** the real-host scenarios cover what unit tests cannot: that the host accepts a kept tool's call, and that the summary request matches.
- **Unchanged invariants:** the bootstrap and guidance cuts, the usage line, the composed prompt, the meaning of `sketcher.tools`, primary-only mode, and the installer order that withholds the agent when its hook fails to register.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| The registry reads do not answer from inside a request hook | Unit 3 checks first. If they do not, the report is dropped and the guide carries the explanation. |
| A report says a tool is not offered and a late server then offers it | The report says "on this request". The tool is kept on the request that offers it. No all-clear report. |
| A kept tool arrives without the host guidance that explains it | The tool's own description travels with it. The guide names the cases where guidance is cut. |
| With full Code Mode on, keeping a direct tool also lets a kept `execute` script call it by name (from host 2.6.0) | Accepted: it is what the user asked for. The guide says it. |
| Declined — covered by the host's permission checks | Rejecting risky ids such as `subagent` by name. The host still governs every call, and dispatch through `execute` already exists. |
| Declined — not established at the current pin | A plugin tool that uses an MCP server's name as its namespace being misattributed in the MCP report. |
| Declined — not established at the current pin | Freezing the tool list per session to protect the prompt cache. |

## Documentation / Operational Notes

- `feat` commit: a minor release.
- The reports go to the server's standard error until the visible-diagnostics channel lands. On a default OpenCode v2 setup that output is discarded, and the guide says where the reports appear.

## Sources & References

- Related code: `src/lib/opencode-v2-sketcher.ts`, `src/lib/config-schema.ts`, `src/lib/config.ts`, `tests/integration/sketcher.test.ts`
- Related past work: `docs/plans/2026-12-11-001-feat-sketcher-minimal-primary-agent-plan.md`, recorded completed. It fixed the tool set per setting; this adds a user list on top.
- Related issues: cortexkit/magic-context#1152, cortexkit/aft#1949
