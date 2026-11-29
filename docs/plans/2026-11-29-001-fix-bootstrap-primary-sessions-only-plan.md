---
title: "fix: give Systematic's bootstrap only to primary sessions on OpenCode"
type: fix
status: completed
date: 2026-11-29
---

# fix: give Systematic's bootstrap only to primary sessions on OpenCode

## Overview

On OpenCode v1 and v2 the bootstrap (`<SYSTEMATIC_WORKFLOWS>`) reaches every subagent session, whether Systematic owns the agent or not. Skip it for any session that has a parent. Primary sessions keep it unchanged.

## Problem Frame

The bootstrap tells an agent to load a skill before any response. A subagent has a narrow brief from its parent, so it doesn't need that instruction. In recorded runs (2026-11-26 to 11-28):

- Every subagent call carried the block, about 11,300 characters, which is 28–31% of its system message.
- 27 of 667 Systematic-owned subagent runs, and 14 of 32 built-in `general` runs, loaded a skill anyway, usually as their first action.
- 34 of those 41 loads were `ce:review`, loaded by the reviewers it had dispatched. That was before review agents were denied the skill tool.

The `<SUBAGENT-STOP>` prose inside the block asks subagents to skip it. Its probe was inconclusive.

## Requirements Trace

- R1. On OpenCode v1 and v2, a model call for a session with a parent carries no bootstrap. This holds for every agent, whether or not Systematic owns it. On v2 it holds for sessions first prompted after the change. A child session that already holds the entry keeps it.
- R2. A primary session's bootstrap is unchanged, including the title-agent skip.
- R3. If the parent cannot be read (no session id, or a failed lookup), the session gets the bootstrap, as it does today.

## Scope Boundaries

- Pi and Claude Code are out of scope. It is not yet known whether their subagents receive the bootstrap.
- The `<SUBAGENT-STOP>` prose stays. Hosts outside this change may still deliver the block to subagents.
- The bootstrap text is unchanged.

### Deferred to Separate Tasks

- A probe of whether Pi's pi-subagents children and Claude Code's Task subagents receive the bootstrap, with a fix if they do.

## Context & Research

### Relevant Code and Patterns

- `src/lib/opencode-v2-bootstrap.ts`: `installBootstrap` puts the keyed `systematic.bootstrap` instruction entry from `session.hook('prompt')`.
  - It keeps a bounded set of sessions already handled (`done`, `REMEMBERED_SESSIONS`), reads the session id with `sessionIdOf`, and runs the callback through `guard.async`.
  - Its header comment says subagent sessions are covered on purpose.
- `src/lib/opencode-v1.ts`: the async `experimental.chat.system.transform` hook appends the bootstrap with `applyBootstrapContent` (`src/lib/bootstrap.ts`).
  - Its only skip today is the title-agent text match, `INTERNAL_AGENT_SIGNATURES`.
  - `client` is already in scope there.

Host facts, read from source at v1 1.19.6 and v2 2.4.1:

- **v2 lookup:** `ctx.session.get({ sessionID })` returns the session `Info`, including `parentID`. It is an awaited in-process store read, and the `prompt` hook is awaited.
- **v1 lookup:** the system-transform hook is awaited. `client.session.get({ path: { id } })` returns `Info` with `parentID` through an in-process router call, unless `Server.url` is set.
- **v1 hook input:** the hook receives `{ sessionID?, model }`, with no agent or parent.
- **Caching:** a session's parent is written once, when the session is created. Caching the answer per session is therefore safe.
- **Don't key on agent mode:** a `mode: all` agent can run as a child, because the host's task tool checks only that the agent exists.

### Institutional Learnings

- `docs/solutions/best-practices/subagent-stop-prose-behavioral-null-result-2026-05-20.md` (active). The probe of the `<SUBAGENT-STOP>` prose was inconclusive. It recommends structural detection if suppression matters.
- `docs/solutions/integration-issues/opencode-plugin-hook-silent-defect-swallow-2026-05-19.md` (active). A v1 hook failure can disappear silently, and a v2 hook that throws can break the turn. Wrap the lookup so it cannot throw.
- `docs/solutions/integration-issues/opencode-plugin-factory-duplicate-registration-2026-05-04.md` (active). On v2 the entry persists per session and is keyed.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "src/lib (OpenCode v1 system-transform hook and v2 prompt hook) plus tests/ harnesses",
  "freshness": {
    "vcs_reference": "e8b4469ad1f60464c06b7b3b172b549b4c1add8f"
  },
  "budget": {
    "max_search_passes": 3,
    "max_candidate_inspections": 10,
    "exhausted": false
  },
  "candidates": [
    {
      "path_or_symbol": "src/lib/opencode-v2-bootstrap.ts: installBootstrap, done, REMEMBERED_SESSIONS, sessionIdOf",
      "description": "Per-session prompt hook that puts the keyed systematic.bootstrap instruction entry for every session, with a bounded set of sessions already handled; no parent check",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/opencode-v1.ts: experimental.chat.system.transform hook",
      "description": "Async system transform that applies the bootstrap for every session; the only skip is the INTERNAL_AGENT_SIGNATURES text match; ignores input.sessionID",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/bootstrap.ts: INTERNAL_AGENT_SIGNATURES",
      "description": "Content-based skip list for internal agents such as title generation",
      "disposition": "insufficient",
      "insufficiency_reason": "It matches system-prompt text, so it cannot tell a child session from a primary one."
    }
  ]
}
```

## Key Technical Decisions

- **Key on the session's parent, not the agent.** It covers agents Systematic does not own. It does not change when the user switches agents or a child is resumed.
- **Fail open.** Without a session id, or if the lookup fails, the session keeps the bootstrap. Dropping it from a primary session would remove the workflows. Wrongly giving it to a child is only today's behaviour.
- **v1 uses a cached lookup, not a `session.created` listener.** One `client.session.get` on a session's first request, with the answer remembered in a bounded map, is a single mechanism. A failed lookup is not remembered, so the next request tries again. A listener would see every bus event, miss sessions created before the plugin loaded, and still need the lookup as a fallback.
- **v2 decides once per session, at the point that already puts the entry.** A child session gets no `put`, and its id is remembered so it is not looked up again.
- **This reverses two recorded decisions.**
  - The 2026-05 choice to keep the block in subagents and rely on prose: `docs/plans/2026-05-17-003-feat-subagent-stop-instruction-priority-plan.md` (completed).
  - The v2 requirement that every session carries it: `docs/plans/2026-10-27-001-feat-opencode-v2-support-plan.md` (completed).
  - Both premises were untested, and the traces now measure the cost.

## Implementation Units

- [x] **Unit 1: v2 skips child sessions**

**Goal:** A v2 subagent session gets no `systematic.bootstrap` entry.

**Requirements:** R1, R2, R3

**Dependencies:** None

**Files:**
- Modify: `src/lib/opencode-v2-bootstrap.ts`
- Test: `tests/unit/opencode-v2-bootstrap.test.ts`
- Test: `tests/integration/opencode-v2.test.ts`

**Approach:**
- In the prompt callback, before the `put`, read the session's parent once through the session domain.
- If the session has a parent, remember it as handled and return without a `put`.
- A failed or missing lookup falls through to today's `put`, which marks the session handled as today.
- A child session that already holds the entry from before the change keeps it. Removing it would show the child an instruction update, and old child sessions are rarely resumed.
- Rewrite the header comment to state the new rule.

**Execution note:** Flip the existing real-host assertion first ("a subagent request carries the bootstrap once"). The child turn must carry zero entries and zero sentinels, and the parent turn stays unchanged. Watch it fail on the pinned host before changing the code. That failing run is the probe that the child receives the block today.

**Test scenarios:**
- Integration, on the pinned host: a parent dispatches a `general` child. The child's request has no bootstrap entry or sentinel. The parent's request still has exactly one.
- Happy path (unit): a session without a parent gets one `put`. A second prompt for it does not look it up again.
- Edge case: a session with a parent gets no `put`, and its next prompt makes no second lookup.
- Error path: the lookup rejects, or returns no session. The session gets its `put`, and the callback does not throw.
- Edge case: a prompt with no session id behaves as today.
- Existing: the title-request test still carries no bootstrap. The unit test "another session, such as a subagent, gets its own entry" becomes "a primary session gets its own entry, a child gets none".

**Verification:**
- The v2 integration file passes on the pin.
- The flipped assertion fails if the parent check is removed.

- [x] **Unit 2: v1 skips child sessions**

**Goal:** A v1 subagent's system message carries no bootstrap.

**Requirements:** R1, R2, R3

**Dependencies:** None (parallel with Unit 1)

**Files:**
- Modify: `src/lib/opencode-v1.ts`
- Test: `tests/unit/plugin.test.ts` (or the hook's existing unit test file)
- Test: `tests/integration/opencode-v1-isolation.test.ts`

**Approach:**
- In the system-transform hook, when `sessionID` is present, look up its parent once with `client.session.get` and remember the answer per session in a bounded map.
- The SDK can return an error result instead of throwing. Treat both an error result and a rejection as a failed lookup.
- A session with a parent returns before `applyBootstrapContent`.
- No `sessionID`, or a failed lookup, keeps today's path.
- The title-agent signature skip stays where it is.

**Execution note:** Start with a real-host assertion that a dispatched child's system text (`systemTextOf` from `tests/helpers/delegated-search-proof.ts`) lacks `<SYSTEMATIC_WORKFLOWS>` while the parent's has it. Watch it fail on the pinned v1 host.

**Test scenarios:**
- Integration, on the pinned host: a parent dispatches a child through `task`. The child's system text lacks the bootstrap, and the parent's has it once.
- Happy path (unit): a hook call with a primary session id appends the bootstrap. A second call does not repeat the lookup.
- Edge case: a hook call with a child session id leaves `system` unchanged.
- Error path: a hook call with no `sessionID` (today's unit tests pass `{}`) appends the bootstrap. A lookup that rejects, or returns an error result, also appends it, the hook does not throw, and the next call looks up again.
- Existing: the title-agent skip tests still pass.

**Verification:**
- The v1 isolation file passes on the pinned v1 host and on the oldest supported v1 host.
- The child assertion fails if the parent check is removed.

- [x] **Unit 3: docs**

**Goal:** Every document that describes where the bootstrap goes states the new rule.

**Requirements:** R1

**Dependencies:** Units 1 and 2

**Files:**
- Modify: `ARCHITECTURE.md` (the system-transform hook and the v2 bootstrap installer entries)
- Modify: `HARNESSES.md` (the v2 instruction-entries row and its evidence line)
- Modify: `docs/solutions/best-practices/subagent-stop-prose-behavioral-null-result-2026-05-20.md` (one line saying OpenCode skips child sessions structurally)

**Approach:** State the current rule in a sentence each. Add no history.

**Test expectation:** none -- documentation only. Content-integrity covers the links.

**Verification:** Content-integrity and surface drift pass.

## System-Wide Impact

- **Interaction graph:** all subagents on OpenCode lose the block, including built-in `general` and `explore` and other plugins' agents.
  - They keep the `systematic_skill` tool unless their own permissions deny it, so a parent can still tell a child to load a skill.
  - Review agents have that tool denied by their own permission block.
- **Unchanged invariants:**
  - Primary sessions and title requests.
  - The bootstrap text.
  - Pi and Claude Code.
  - The `<SUBAGENT-STOP>` prose.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A nested lane relied on the capability profile (how to delegate or track tasks) to do its job | Its parent's brief carries the task. The tools themselves are unchanged. Watch the next trace sweep for lanes that stall on delegation. |
| A lookup adds latency to a session's first request | One in-process read per session, cached. |
| v2 child sessions created before the change already hold a persisted entry, and a resume would still see it | Accepted and stated in R1. The host persists the entry, and removing it would show the child an instruction update. Old child sessions are rarely resumed. |
| `Server.url` set on v1 makes the lookup a real HTTP call | The cache limits it to once per session. |

## Sources & References

- Related code: `src/lib/opencode-v2-bootstrap.ts`, `src/lib/opencode-v1.ts`, `src/lib/bootstrap.ts`
- Related past work:
  - `docs/plans/2026-05-17-003-feat-subagent-stop-instruction-priority-plan.md`, recorded completed. This plan replaces its prose-only approach on OpenCode.
  - `docs/plans/2026-10-27-001-feat-opencode-v2-support-plan.md`, recorded completed. This plan narrows its every-session bootstrap requirement to primary sessions.
