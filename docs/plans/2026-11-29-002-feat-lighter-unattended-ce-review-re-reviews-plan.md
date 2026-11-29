---
title: "feat: choose a re-review's conditional reviewers from what changed since the last review"
type: feat
status: completed
date: 2026-11-29
origin: docs/brainstorms/2026-11-20-lighter-unattended-ce-review-re-reviews-requirements.md
---

# Choose a re-review's conditional reviewers from what changed since the last review

## Overview

When ce:review runs unattended on a PR that the same account already reviewed, it selects the conditional specialists from the change since that review's commit, not from the whole PR. Scope, the core three, security, adversarial, validation and the verdict rules do not change. Coverage says whether the run was a re-review.

## Problem Frame

Every push to an open PR starts a new unattended review over the full PR. Re-reviews took a median of about 180 seconds, compared with about 272 for a first review. The change since the last reviewed commit was usually 1-16% of the full diff. Most of a re-review's dispatch re-runs the same specialists against code they already read (see origin).

The harness PR context now lists each prior review's reviewed commit, taken from GitHub's review record, along with the login the run posts as. The Fro Bot agent has no GitHub credential, so this is the only source of prior-review data.

## Requirements Trace

- R1. Only report-only and headless runs on a PR detect a re-review. Interactive and autofix runs keep today's selection.
- R2. A prior review qualifies when it is listed in the harness PR context's reviews, its status is not `DISMISSED`, its author equals the posting login, and its commit is a full 40-character SHA. The harness lists reviews oldest first, so the last qualifying entry is the newest.
- R3. A run is a re-review only when the newest qualifying review's commit is an ancestor of the pinned head commit and differs from it, and the delta reads succeed.
- R4. Otherwise an eligible run uses today's selection and records exactly one of these fallback reasons, the single list Coverage and the tests use:
  - no qualifying review;
  - the posting login is `(unverified)`, `unavailable` or `not applicable`;
  - the pin is the working tree;
  - the prior commit is missing from the checkout;
  - the prior commit is not an ancestor of the head;
  - the prior commit equals the head;
  - a delta read failed.
- R5. The core three run over the full pinned scope.
- R6. On a re-review, every conditional specialist except security, adversarial, `previous-comments` and the selections that do not depend on the diff is selected from the delta between the prior commit and the pinned head. A delta path absent from the pinned full manifest is ignored. A delta that was read successfully and is empty selects none of them.
- R7. Security and adversarial keep today's triggers, read from the full pinned diff.
- R8. `previous-comments` and the selections that do not depend on the diff are unchanged.
- R9. Finding validation, the open-blocker check and the verdict rules are unchanged. Reviewers and validators still receive the full pinned scope.
- R10. On an eligible run, Coverage states either the re-review, the prior commit and the specialists the delta did not trigger, or the fallback reason. Ineligible runs carry no re-review bullet.

## Scope Boundaries

- Out of scope: a true delta review, a coverage record, a blocker ledger, any fro-bot/agent or workflow change, validators, interactive and autofix modes, and round limits (see origin).

## Context & Research

### Relevant Code and Patterns

- `skills/ce-review/SKILL.md`:
  - Stage 3 selects reviewers. Its twin text is in `skills/ce-review/references/persona-catalog.md`, and a test requires the two to match.
  - Stage 1 handles PR detection and the scope pin (`BASE_SHA`, `HEAD_COMMIT`, `HEAD_PIN`, manifest, fingerprint).
  - Coverage has two lists: the headless envelope in `SKILL.md`, and the interactive section in `references/review-output-template.md`.
- `skills/ce-review/references/diff-scope.md` forbids range-wide diffs for reviewers. The delta read is selection-only, so this plan adds a narrow exception there.
- `tests/unit/ce-review-selection-contract.test.ts` pins the selection taxonomy, Stage 3 and catalog parity, the adversarial trigger, and the clause "all four modes share one selection policy". That clause gains the unattended exception.
- The harness renders the lines the skill reads (fro-bot/agent `packages/runtime/src/agent/prompt.ts`, pinned in `prompt.test.ts`):
  - Under `### Reviews (N)`, each entry has `- **Author:** <login>`, `- **Status:** <STATE>` and `- **Commit:** <sha|unavailable>`.
  - The event facts give `- **Posting login:** <login>`, `<login> (unverified)`, `unavailable` or `not applicable`.
- `.github/actions/fro-bot-agent/action.yaml` already pins fro-bot/agent v0.156.0, which renders these lines.

### Institutional Learnings

- `docs/solutions/workflow-issues/unattended-ce-review-cost-follows-the-prompt-contract-2026-11-16.md`: PR text never selects a mode or a risk class. This plan reads only the harness context, never PR text.
- `docs/solutions/best-practices/pin-the-review-scope-once-and-fingerprint-it-2026-11-16.md`: the selection delta must not replace the pinned scope handed to reviewers and validators.
- `docs/solutions/best-practices/wire-an-optional-companion-skill-into-a-workflow-skill-2026-11-16.md`: pin each mode, placement and fallback clause in a contract test.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "skills/ce-review (SKILL.md, references/), tests/unit/ce-review-*, docs/plans/2026-11-15-002-*",
  "freshness": {"vcs_reference": "7ea27a485483e5d8249352db080689bf6ae528cc"},
  "budget": {"max_search_passes": 3, "max_candidate_inspections": 10, "exhausted": false},
  "candidates": [
    {"path_or_symbol": "skills/ce-review/SKILL.md#Stage 3: Select reviewers", "description": "Selects the core three, then conditionals from the manifest and per-path diff; shared by all four modes", "disposition": "extend"},
    {"path_or_symbol": "skills/ce-review/references/persona-catalog.md#Selection rules", "description": "Twin selection text that must match Stage 3", "disposition": "extend"},
    {"path_or_symbol": "skills/ce-review/SKILL.md#Pin the scope", "description": "BASE_SHA, HEAD_COMMIT, HEAD_PIN, manifest and fingerprint; the ancestor check reuses the pinned head commit", "disposition": "reuse"},
    {"path_or_symbol": "skills/ce-review/references/review-output-template.md#Coverage", "description": "Coverage bullets that take a re-review line", "disposition": "extend"},
    {"path_or_symbol": "tests/unit/ce-review-selection-contract.test.ts", "description": "Pins selection taxonomy, Stage 3 and catalog parity, and Coverage rationale text", "disposition": "extend"},
    {"path_or_symbol": "docs/plans/2026-11-15-002-feat-proportional-unattended-ce-review-plan.md#Deferred", "description": "Records the true delta re-review as deferred, with its prerequisites", "disposition": "reuse"}
  ]
}
```

## Key Technical Decisions

- **Selection only, full scope kept.** Only the conditional choice reads the delta. Reviewers, validators and the fingerprint keep the pinned full scope. The narrowed specialists rely on the prior review for earlier code, and Coverage names that review (see origin).
- **The harness context is the source.** The skill reads the reviews and posting-login lines in the harness PR context, never PR body or comment text. It falls back when those lines are absent, so callers without them see no change.
- **Security and adversarial stay on the full diff.** Their triggers read the full pinned diff on every round, because the high-risk changes they guard are where a missed review costs most.
- **A narrow exception to the mode-parity rule.** The selection policy stays shared across modes, except that report-only and headless PR runs may narrow the conditional input. The contract test pins the exception.
- **The ancestor check uses the local checkout.** `git merge-base --is-ancestor <prior> <HEAD_COMMIT>` decides R3. A missing object, as in a shallow clone, counts as a fallback.
- **A failed delta read never narrows.** Any git command for the delta that fails discards the delta and falls back. A failure is not read as an empty delta.

## Open Questions

### Resolved During Planning

- How the run learns its own account: from the harness's `Posting login` line. Any form other than a plain login falls back.
- Which listed review is newest: the harness requests `reviews(last: N)`, which returns submission order, oldest first, and truncation drops the oldest. The last qualifying entry is the newest.

## Implementation Units

- [x] **Unit 1: Re-review selection in ce:review**

**Goal:** Report-only and headless PR re-reviews select the conditional specialists from the delta since the last qualifying review, and Coverage reports it.

**Requirements:** R1-R10

**Dependencies:** None

**Files:**
- Modify: `skills/ce-review/SKILL.md` (Stage 3, and the headless Coverage list)
- Modify: `skills/ce-review/references/persona-catalog.md` (the selection-rules twin)
- Modify: `skills/ce-review/references/review-output-template.md` (the interactive Coverage list)
- Modify: `skills/ce-review/references/diff-scope.md` (the selection-only delta exception)
- Test: `tests/unit/ce-review-selection-contract.test.ts`

**Approach:**
- Add one re-review step at the start of Stage 3, gated on report-only or headless mode and a PR target. It names the exact harness lines it reads, the qualifying rules (R2), the ancestor test (R3) and the R4 fallback list.
- On a re-review, the R6 specialists are chosen from `git diff --name-status <prior> <HEAD_COMMIT>` and the per-path delta diffs, limited to paths in the pinned full manifest.
- Add one `- Re-review:` Coverage bullet in both lists, for eligible runs only. It has two forms: "re-review since `<sha>`; not triggered by the delta: <list>" and "full selection: <R4 reason>".

**Execution note:** Write the contract clauses first, then the skill text.

**Patterns to follow:**
- The existing Stage 3 and catalog parity helpers (`sectionByPrefix`, `blockBetween`) in the selection contract test.
- How the adversarial trigger and the deletion-only rule are pinned.

**Test scenarios:**
- Happy path: Stage 3 and the catalog both name the harness `- **Commit:**`, `- **Status:**`, `- **Author:**` and `- **Posting login:**` lines, and the ancestor test against the pinned head commit.
- Happy path: on a re-review the core three stay unconditional, security, adversarial and `previous-comments` keep their current triggers, and only the R6 specialists are selected from the delta.
- Edge case: Stage 3 names every R4 fallback reason. The qualifying rules exclude `DISMISSED`, a commit of `unavailable`, and an author other than the posting login.
- Edge case: a failed delta read falls back, a successfully read empty delta selects no R6 specialist, and a delta path absent from the pinned manifest is ignored.
- Edge case: interactive and autofix modes are excluded, and the mode-parity clause carries the exception.
- Integration: both Coverage lists carry the `- Re-review:` bullet in both forms.
- Integration: `diff-scope.md` allows the delta read for selection only, and reviewers still get the pinned full-scope diffs.

**Verification:**
- The selection contract test fails before the skill edit and passes after it. A mutation that drops security from the full-diff list fails it.
- `bun run surfaces:drift` and content-integrity are clean.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A submitted review whose specialists failed is treated as covering that code | Declined — covered by the prior review's own Coverage and verdict, and by the core three on the full PR |
| Coverage that builds only across several small deltas never triggers a specialist | Declined — covered by the core three, security and adversarial reading the full PR every round |
| A lookalike `Commit:` line in PR or comment text | Declined — covered by reading only the harness reviews section, and by the full-diff reviewers that still run whatever it says |
| Prior commit absent from a shallow checkout | Falls back to today's selection (R4) |

## Documentation / Operational Notes

- After the first release, read one Fro Bot re-review's Coverage line and its dispatch count in the traces (auditing-agent-traces T5 and L4). Compare reviewer runs per re-review with the window before the release.

## Sources & References

- **Origin document:** `docs/brainstorms/2026-11-20-lighter-unattended-ce-review-re-reviews-requirements.md`. This file is gitignored and local to the maintainer's checkout.
- **Related past work:** `docs/plans/2026-11-15-002-feat-proportional-unattended-ce-review-plan.md`, recorded as completed. It deferred the true delta re-review. This plan narrows only conditional selection and keeps full scope.
- **Related issues:** fro-bot/agent#2298 (closed by #2449, which renders the prior-review commit and the posting login).
