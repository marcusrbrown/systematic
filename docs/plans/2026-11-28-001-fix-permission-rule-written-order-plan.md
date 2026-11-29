---
title: "fix: let a later permission layer win, by keeping an agent's rules in written order"
type: fix
status: completed
date: 2026-11-28
---

# fix: let a later permission layer win, by keeping an agent's rules in written order

## Overview

An agent's managed permission rules are built in layers: the agent file's frontmatter block, the user's category overlay, then the user's agent overlay. OpenCode applies the last matching rule, so a later layer should win. It does not always. The shared plan groups the rules by permission name and keeps each name where it was first written. A wildcard rule written between two rules for one tool ends up after both.

The fix keeps the rules as a flat list in written order. The v2 adapter emits that list. The v1 adapter, whose config holds one entry per name, lowers the list to an object that gives the same answers.

Tracked in #1563. Draft PR #1561 (the review agents' deny list) waits on it.

## Problem Frame

Three configs that Systematic accepts today resolve wrongly on `origin/main`. The first two use `connections-researcher`, the one bundled agent with a frontmatter block (`bash: deny` and four more).

| Config | Written order | Outcome today | Right outcome |
|---|---|---|---|
| Category `'*': allow`, agent `bash: deny` | `bash` deny, wildcard allow, `bash` deny | `bash` allowed | denied |
| Category `'*': deny`, agent `webfetch: allow` | `webfetch` deny, wildcard deny, `webfetch` allow | denied | allowed |
| Category `read: {'docs/**': allow}, '*': deny`, agent `read: {'src/**': allow}` (any agent) | `read docs` allow, wildcard deny, `read src` allow | `src/**` denied | `src/**` allowed, `docs/**` denied |

A fourth is v2 only. Category `bash: deny, shell: allow` and agent `bash: {pwd: deny}` become one v2 action, `shell`. The grouped order emits deny, the scoped deny, then allow, so `pwd` is allowed.

The first row lets through a tool the user denied for an agent that Systematic ships as read-only. #1561 would make rows 1 and 2 reachable for 18 more agents.

In this document, "the asset plan" is the code in `src/lib/asset-plan.ts`. A "star rule" is a rule whose permission name is exactly `*`.

Three attempts to fix this inside the grouped structure failed in review of #1561. Moving a name's group revives older rules or strands a scoped exception. Dropping shadowed rules removes entries the v1 host looks for by presence.

## Requirements Trace

- R1. A rule written by a later layer comes after every rule an earlier layer wrote, for every pair of rules that can match the same permission name. Rows 1 to 3 resolve to the right outcome on both hosts, and the fourth case on v2.
- R2. The asset plan's list drops no rule the user wrote, and no adapter invents a rule for a name the user never wrote. Only the adapters remove rules, and only an earlier rule that a later one repeats with the same written name and pattern, which is what `main` removes today.
- R3. On v1, the emitted object gives the same answer as the written list on each read the host makes: `evaluate`, tool hiding, pre-approval, and the exact-name presence check for `task` and `todowrite`.
- R4. On v1, a config with no star rule produces the same bytes as today. That includes a list allow that a later explicit rule for the same skill replaces: the replaced allow is not mirrored.
- R5. On v2, for a managed agent, the emitted rules are the written list, less any earlier rule that a later rule repeats with the same written name and pattern, then translated.
- R7. On v1, when the written order cannot be expressed in one object, the agent keeps today's output and a warning names it. No agent is dropped.
- R6. The `skills:` list mirror onto `systematic:`-prefixed names keeps its outcomes.

## Scope Boundaries

- The reviewer deny list and the wider frontmatter parser stay in #1561.
- Pi and Claude Code are unchanged. Neither reads these rules.
- No config field is added or changed.
- An agent with a frontmatter block and no permission overlay ("unmanaged") is emitted as today.

### Deferred to Separate Tasks

- A category `ask` on a prefixed skill under a later `skills:` list: stays open in #1563. The mirror is correctly suppressed, as for a deny. The `ask` is then lost because the list's own `skill` `*` deny is written after it. Whether a list should override an earlier explicit rule is a separate decision.
- Rebase #1561, remove its documented overlay limit and its test that pins the limit: after this merges.

## Context & Research

### Relevant Code and Patterns

- `src/lib/asset-plan.ts`: `applyAgentOverlays`, `applyAgentOverlayPass`, `addPermissionRules`, `addManagedSkillRules`, `setPermissionRule`, `permissionRulesToTriples`, and the types `PermissionRuleTriple` and `PlannedAgentPermission`. The accumulator is `Map<name, Map<pattern, rule>>`.
- `src/lib/config-handler.ts`: `foldPermissionRulesToV1Map` regroups the triples by name itself, computes `explicitSkillSettings`, and mirrors a bare list allow onto its prefixed name. `toV1AgentConfig` writes the result.
- `src/lib/opencode-v2-permissions.ts`: `translatePermissionRules` emits one rule per triple in order and renames `bash` to `shell` and `task` to `subagent`. `permissionMapToTriples` flattens a frontmatter object for unmanaged agents.
- Nothing else reads the triples. Nothing depends on a name's rules being contiguous in the plan.
- `tests/unit/opencode-v2-permissions.test.ts` holds the only evaluators (`wildcardMatches`, `evaluateV1`, `evaluateV2`), local to that file.
- `tests/fixtures/opencode-v1-goldens/` pins real nested key order for `category-permission`, `exact-skills` and `integer-skills`. None has a star rule. `tests/fixtures/config-corpus/` sorts keys and cannot see order.

### Host behaviour at the pins

Read from source at tags `v1.19.6` and `v2.4.1`.

v1:

- An agent's permission is one object, flattened with `Object.entries`. A bare setting is one rule with pattern `*`. A name appears once (`packages/opencode/src/permission/index.ts`, `fromConfig`).
- `evaluate` is last match on permission name and pattern, both matched with the same wildcard function. A rule named `*` matches every name.
- Tool hiding and pre-approval look at the last rule whose name matches the tool, whatever its pattern.
- Subagent derivation appends `task` and `todowrite` denies when the subagent has no rule with that exact name.
- The host appends an allow for its tool-output path unless a deny for exactly that path exists.

v2:

- An agent's permissions are an ordered array, and a plugin pushes onto it. `evaluate` is last match on action and resource.
- Tool hiding looks at the last rule for the action.
- The shell tool fails an unparseable command when any deny rule matches `shell`.
- `bash` and `task` are not runtime names. A rule named `bash` matches nothing.

### Institutional Learnings

- `docs/solutions/logic-errors/v1-skill-permission-names-need-provenance-tracked-mirroring-2026-10-29.md`: the mirror follows per-rule provenance, never the name. Its description of `setPermissionRule` replacing the marker goes stale with this plan.
- `docs/solutions/integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md`: a v2 session-level allow still overrides an agent rule. This plan does not change that.
- `docs/plans/2026-10-27-001-feat-opencode-v2-support-plan.md`, recorded as completed: it protected byte-identical v1 output with the goldens. It records no reason for keeping a name at its first position.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "src/lib permission path and tests/unit",
  "freshness": {
    "vcs_reference": "d86563b54d33f144228db5c9c6ccc72307288bb5"
  },
  "budget": {
    "max_search_passes": 3,
    "max_candidate_inspections": 10,
    "exhausted": false
  },
  "candidates": [
    {
      "path_or_symbol": "PermissionRuleTriple[] and PlannedAgentPermission in src/lib/asset-plan.ts",
      "description": "An ordered last-match rule list is already the contract between the plan and both adapters",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "translatePermissionRules in src/lib/opencode-v2-permissions.ts",
      "description": "Emits one v2 rule per triple in the order given and renames tool names",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "setPermissionRule and PermissionRuleAccumulator in src/lib/asset-plan.ts",
      "description": "Groups rules by permission name; the source of the wrong order",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "foldPermissionRulesToV1Map in src/lib/config-handler.ts",
      "description": "Already regroups triples by name for the v1 object; the place to resolve a wildcard against named rules",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "wildcardMatches, evaluateV1 and evaluateV2 in tests/unit/opencode-v2-permissions.test.ts",
      "description": "The only last-match evaluators in the repo, local to one test file",
      "disposition": "extend"
    }
  ]
}
```

## Key Technical Decisions

- **KTD1. The asset plan's rule list is the full written list.** `applyAgentOverlays` appends each rule in layer order: frontmatter, category, agent. Within one overlay, `permission` rules come before the `skills:` list rules, as today. Nothing is removed or moved in the asset plan. Each adapter removes only what its own format requires.
- **KTD2. v2 emits the list, less repeats, for managed agents.** Before translation, an earlier rule is dropped when a later rule has the same written name and pattern. That is the replacement `main`'s grouping already does, so the set of emitted rules is the same as today and only their order changes. A single layer with `bash: deny, shell: allow` still emits both, which the shell tool's any-deny check relies on. Unmanaged agents are emitted as today.
- **KTD2a. Two names for one v2 name now resolve in written order, and that changes outcomes.** Category `bash: deny, shell: allow` with agent `bash: deny` emits a final allow on `main`, because `bash` is grouped ahead of `shell`. In written order the agent's deny is last, so it is denied. This is the fourth case, and it is the one place where a config with no star rule changes outcome.
- **KTD3. v1 lowers the list by copying star rules into an entry.** With no star rule the fold is today's fold. With one:
  - The `*` key is emitted first, with all the star rules. Other names follow in first-appearance order.
  - For each other name `N`: if no star rule is written after `N`'s first rule, `N`'s entry holds `N`'s own rules, as today. Otherwise `N`'s entry is the written sequence, from `N`'s first rule on, of `N`'s own rules and copies of the star rules. A copy takes `N`'s name and the star rule's pattern and setting.
  - Inside any entry, a later rule with the same pattern replaces the earlier one and moves to the end. Today's fold already does this.
  - Only the name `*` is copied. Another name that contains a wildcard, such as `mcp_*`, is treated as an ordinary name unless it can match a tool another entry names: see KTD3a.
- **KTD3a. An order the object cannot hold falls back.** The language orders an integer-like key, such as `1`, first inside an object. If an entry that received copies would be read in a different order from the one built, the whole agent is emitted with today's fold and a warning names the agent (R7). The same fallback applies when a copy is needed and two names can match one tool, because a copy in the later entry would override the earlier one. That means a wildcard name that may match another written name, two wildcard names (taken to overlap without comparing them), or two names that differ only by case. The test is a safe over-estimate and not the host's matcher: a wildcard name overlaps every name that starts with the text before its first wildcard, ignoring case, slash direction and trailing spaces. A wildcard name that fails that test against every other written name is lowered as usual. Whatever path is taken, an exact name whose last written rule is a deny of every resource, with no later rule that can apply to it, has its entry emitted last when a later entry could apply to it, so that deny holds on v1. An integer-like name is left in place. Code review found a config where that hid a tool `main` allows. Two names that differ only by case count as overlapping too, because v1 matches names without regard to case on Windows. It also applies when the copies would add or replace an `external_directory` deny whose pattern is the host's tool-output glob (it ends in `tool-output/*`), because the host looks for that exact deny before it adds its own allow. A deny for any other pattern is lowered as usual. An entry with no copies is never checked, so a config with no star rule never falls back.
- **KTD4. A name with no rule of its own gets no entry.** The `*` entry already answers for it, and the exact-name presence checks see the same names.
- **KTD5. The skills mirror reads surviving rules only.** The fold first reduces the list to the last-written rule per name and pattern, with its provenance. That is the structure `main`'s grouping hands it today. The mirror and `explicitSkillSettings` are computed from those survivors, exactly as today. A copy of a star rule is never marked as coming from a list.
- **KTD6. The guarantee comes from the restriction, and an exhaustive check guards it.** Copying only `*`, which matches every name, plus the fallback in KTD3a, is what makes the lowered object equivalent. The check enumerates every written list up to four rules over names `*`, `a`, `b`, patterns `*`, `p`, `1` and the three settings. It reads the folded object back through a real object round trip, so key ordering is exercised. For a list with no star rule, or one that falls back, the output must equal today's fold. Otherwise it must answer as the written list does. A scratch model of this passed 551,880 lists before the plan was amended.

## Open Questions

### Resolved During Planning

- **Does anything rely on grouped order?** No. The v1 fold regroups, and v2 reads order only.
- **Can v1 express an interleaved order?** Yes for star rules, by KTD3, except where an integer-like pattern key reorders the entry (KTD3a). A copied rule gives the same answer on `evaluate`, tool hiding, pre-approval and the exact-name checks.
- **Should the plan drop an earlier rule with the same name and pattern?** No. Keeping the full list keeps each name's first position, which v1 key order depends on (R4).

### Deferred to Implementation

- Whether the evaluator in the test support file replaces the three local functions in `tests/unit/opencode-v2-permissions.test.ts` or sits beside them.
- How the four-rule enumeration is kept under a few seconds in the unit suite. The bound itself is fixed.
- Which existing warning channel the v1 config handler uses for the fallback warning.

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

Written list for row 3 of the table: `read docs/** allow`, `* * deny`, `read src/** allow`.

- v2 emits those three rules as they are.
- v1: a star rule is written after `read`'s first rule. So `read`'s entry is `docs/** allow`, a copy `* deny`, `src/** allow`, and the `*` key comes first:

```text
{ "*": "deny", "read": { "docs/**": "allow", "*": "deny", "src/**": "allow" } }
```

The host flattens that to `* * deny`, `read docs/** allow`, `read * deny`, `read src/** allow`. `read src/x` is allowed, `read docs/x` is denied, and every other tool is denied.

## Implementation Units

- [x] **U1. The plan emits the written list, and v2 emits it less exact repeats**

**Goal:** `PlannedAgentPermission.rules` is the full list in written order. v2 output follows it.

**Requirements:** R1, R2, R5.

**Dependencies:** None. Lands in the same change as U2.

**Files:**
- Modify: `src/lib/asset-plan.ts`
- Modify: `src/lib/opencode-v2-permissions.ts`
- Modify: `src/lib/opencode-v2.ts`
- Test: `tests/unit/asset-plan.test.ts`
- Test: `tests/unit/opencode-v2-permissions.test.ts`

**Approach:**
- Replace the grouped accumulator with an ordered list that `addPermissionRules` and `addManagedSkillRules` append to. `permissionRulesToTriples` and `setPermissionRule` go away or shrink to an append.
- Both the managed and the unmanaged branch call `translatePermissionRules` from `src/lib/opencode-v2.ts`. Remove repeats on the managed branch only, by written name and pattern, before translation.
- Update the doc comments on the rule list to state written order.

**Execution note:** Test-first. Start from the four cases in the Problem Frame as failing tests.

**Patterns to follow:** the hand-built triple tests in `tests/unit/opencode-v2-permissions.test.ts`; `planWith` and `managedRules` in `tests/unit/asset-plan.test.ts`.

**Test scenarios:**
- Happy path: category `'*': allow` and agent `bash: deny` on `connections-researcher` → the plan's list ends with the `bash` deny, after the wildcard.
- Happy path: one overlay with `permission` and `skills` → the `permission` rules come before the list's rules.
- Happy path, v2: the four Problem Frame configs → last match on the emitted rules gives the right outcome for the tool and resource named in each row.
- Edge case, v2: category `bash: deny` and agent `bash: allow` → one `shell` rule, the allow, and no `shell` deny.
- Edge case, v2: one layer with `bash: deny, shell: allow` → both `shell` rules are emitted, deny then allow, as today.
- Edge case, v2: category `bash: deny, shell: allow` and agent `bash: {pwd: deny}` → `pwd` denied, and other `shell` commands allowed.
- Edge case, v2: category `bash: deny, shell: allow` and agent `bash: deny` → `shell` denied. On `main` it is allowed (KTD2a).
- Edge case: an agent with a frontmatter block and no permission overlay stays `unmanaged`, and its v2 rules are as today.

**Verification:** the plan's list for each scenario equals the written order, and v2's emitted rules resolve each scenario correctly.

- [x] **U2. The v1 fold lowers the written list**

**Goal:** `foldPermissionRulesToV1Map` returns an object that answers as the written list does.

**Requirements:** R1, R2, R3, R4, R6, R7.

**Dependencies:** U1, in the same change.

**Files:**
- Modify: `src/lib/config-handler.ts`
- Create: `tests/helpers/permission-evaluator.ts`
- Test: `tests/unit/v1-permission-lowering.test.ts`
- Test: `tests/unit/config-handler.test.ts`
- Test: `tests/unit/opencode-v1-golden.test.ts` (expected unchanged)

**Approach:**
- Implement KTD3, KTD3a, KTD4 and KTD5 in the fold.
- The test support evaluator flattens a v1 object the way the host does and implements `evaluate`, tool hiding, pre-approval and the exact-name set, over either a written list or a flattened object.
- The exhaustive check enumerates written lists and compares the two on every read, for probe names that include one no rule names.

**Execution note:** Test-first. Write the exhaustive check before the fold change and see it fail on today's fold.

**Patterns to follow:** the existing fold tests in `tests/unit/config-handler.test.ts`; the golden replay in `tests/unit/opencode-v2-permissions.test.ts`.

**Test scenarios:**
- Happy path: rows 1 to 3 of the Problem Frame → the folded object, flattened, gives the right outcome. Row 3 produces the object in the High-Level Technical Design.
- Happy path: every written list up to four rules, over names `*`, `a`, `b`, patterns `*`, `p`, `1` and the three settings. With no star rule, or on fallback, the folded object equals today's fold. Otherwise, read back through an object round trip, it matches the written list on `evaluate` for each probe name and resource, on tool hiding, on pre-approval, and on the set of exact names.
- Edge case: a star rule written before a name's first rule and none after → that name's entry holds only its own rules.
- Edge case: `skill: allow` then `'*': {'1': deny}` → the agent is emitted with today's fold, skill `1` stays denied, and one warning names the agent.
- Edge case: `mcp_*: allow` between two star rules → the `mcp_*` entry receives the later star rule as a copy.
- Edge case: a name with no rule of its own, under a wildcard → no entry for it.
- Edge case: category `skill: {'systematic:x': deny}` then agent `skills: ['x']` → the prefixed name stays denied and is not mirrored.
- Edge case: category `skills: ['x']` then agent `skill: {x: deny}` → `x` is denied and no `systematic:x` allow is emitted, as today.
- Edge case: a wildcard rule merged into the `skill` entry is not treated as a list rule.
- Integration: the three order-sensitive goldens and the config corpus pass with no fixture change.

**Verification:** the exhaustive check passes, the goldens are byte-identical, and rows 1 to 3 resolve correctly through `toV1AgentConfig`.

- [x] **U3. Prove it on the hosts and correct the docs**

**Goal:** one real-host run per adapter shows the first Problem Frame row fixed, and the docs match the code.

**Requirements:** R1.

**Dependencies:** U1, U2.

**Files:**
- Modify: `tests/integration/opencode-v1-isolation.test.ts`
- Modify: `tests/integration/opencode-v2.test.ts`
- Modify: `docs/solutions/logic-errors/v1-skill-permission-names-need-provenance-tracked-mirroring-2026-10-29.md`
- Modify: `ARCHITECTURE.md`

**Approach:**
- On each host, with a user config that sets category `research` to `'*': allow` and `connections-researcher` to `bash: deny`, a dispatched researcher is not offered the shell tool. Both files have a researcher dispatch driver (`runConnectIsolation`) that records the child's request. Neither accepts overlays yet, so give each an option that writes a user-level `systematic.json`. Read the child's tools with `toolNamesOf` from `tests/helpers/delegated-search-proof.ts`.
- Correct the learning's description of how a replaced rule loses its list marker.
- State in `ARCHITECTURE.md`, where the asset plan's permission output is described, that rules are in written order and that the v1 adapter lowers them.

**Test scenarios:**
- Integration, v1: the config above → the researcher child's offered tools do not include `bash`. On `main` they do.
- Integration, v2: the same config → the child's offered tools do not include `shell`.

**Verification:** both host tests fail on `main` and pass on the branch. `bun scripts/content-integrity.ts` is clean.

## System-Wide Impact

- **Interaction graph:** the v1 `config` hook and the v2 `agent.transform` path both consume the same list. No other reader exists.
- **API surface parity:** `PermissionRuleTriple` keeps its shape. The list's order and length change.
- **Unchanged invariants:** unmanaged agents; the frontmatter parser; the top-level `permission.skill` edits made by `denyDisabledSkills`; v2 session-level allows still overriding agent rules; v1 output for any config with no star rule; the set of rules v2 receives; v2 outcomes for any config with no star rule, except the two-names case in KTD2a.
- **Behaviour change for users:** on v1, a config with a star rule emits the `*` key first and may carry copied rules in a named entry. Outcomes change only where a later layer was losing. On `connections-researcher`, a category `'*': deny` with an agent `bash: {pwd: ask}` now asks for `pwd` and offers the tool. The separate v2 tool guard still refuses the shell.
- **Integration coverage:** the two host tests in U3 exercise the full path from user config to the tools a child is offered.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| The lowering is wrong for an order no case test names | Only `*` is copied, and it matches every name. The exhaustive check in U2 covers every list up to four rules through a real object round trip |
| A golden changes | R4 and KTD3 keep today's fold when no star rule exists. A changed golden stops the work for review, and is not regenerated |
| Two wildcard names other than `*`, such as `mcp_*` and `mcp_github_*`, written interleaved across layers | Handled by KTD3a when a star rule would be copied: the agent falls back to today's fold with a warning. Otherwise their order against each other is first appearance, as on `main` |
| An integer-like pattern key reorders an entry that received copies | Handled by KTD3a: the agent falls back to today's fold with a warning |
| A permission name that is itself integer-like, such as `1`, is ordered ahead of the `*` key | Declined — not established at the current pin. No OpenCode tool or permission has such a name |
| An integer-like pattern key reorders an entry of a name's own rules | Declined — covered by the existing note in `src/lib/AGENTS.md`. The same holds on `main`, and the output is unchanged |
| A copied rule adds or replaces an `external_directory` rule for the host's tool-output path, which changes whether the host appends its own allow | Handled by KTD3a for the one case that differs from `main`: when the copies would add or replace an `external_directory` deny of the host's tool-output glob, the agent falls back to today's fold with a warning |
| Permission names that differ only by case, on a case-insensitive host | Handled by KTD3a when a star rule would be copied: the agent falls back to today's fold with a warning |
| A v2 session-level allow overrides the corrected agent rule | Declined — covered by the independent tool guard and the learning recorded on 2026-11-09 |

## Documentation / Operational Notes

- Title the PR as a `fix:` so it releases as a patch.
- After merge, #1561 rebases onto `main`, drops its overlay limit from `HARNESSES.md` and its PR body, and replaces the test that pins the limit with tests for both directions on a shipped reviewer.

## Sources & References

- Related issue: #1563
- Related PR: #1561 (draft, waits on this)
- Related code: `src/lib/asset-plan.ts`, `src/lib/config-handler.ts`, `src/lib/opencode-v2-permissions.ts`
- Related past work: `docs/plans/2026-10-27-001-feat-opencode-v2-support-plan.md`, recorded as completed. It introduced the shared list and the v1 fold and pinned v1 bytes. This plan changes the list's order and keeps those bytes where no wildcard-named rule exists.
- Host sources: `anomalyco/opencode` at tags `v1.19.6` and `v2.4.1`
