---
title: "fix: Let a plan that is exempt from the prior-art survey start in ce:work"
type: fix
status: completed
date: 2026-12-22
---

# fix: Let a plan that is exempt from the prior-art survey start in ce:work

## Overview

A plan that takes `ce:plan`'s exemption from the prior-art survey records that in its `Prior-Art Survey` section with one fixed line, and `ce:work` starts such a plan. A recent plan with no section still stops, and a survey block is still validated.

## Problem Frame

`ce:plan` skips the prior-art survey for non-software planning and for mechanical work that changes no behavior, and tells the planner to omit the `Prior-Art Survey` section then. `ce:work` checks the section before it sets up, and it has no case for an exempt plan: a plan dated on or after 2026-08-18 with no section stops as a contract failure, and a section that holds a sentence but no `json` block stops as invalid. So a plan that follows `ce:plan` exactly cannot start.

The August design never said how a skipped survey shows up in the plan. Its first execution rule let every plan without a section through as older than the contract. The dated cutoff came later and turned the omitted section into a refusal.

## Requirements Trace

- R1. A plan that takes the mechanical-work exemption says so in its `Prior-Art Survey` section with one exact line.
- R2. `ce:work` starts a plan whose section holds the exemption line and no survey block, without judging whether the work is mechanical.
- R3. Every state of the section falls in exactly one `ce:work` branch. A recent plan with no section still stops. A survey block is still validated in full. A section that holds both the exemption line and a survey block stops.
- R4. Only the exact line counts. A sentence that means the same thing in other words does not.
- R5. `ce:plan` and `ce:work` state the line identically. Other files point at the template and do not restate it.
- R6. Plan review checks an exemption claim against what the plan changes.

## Scope Boundaries

- No change to the survey schema, the survey itself, the exemption criteria, or the 2026-08-18 cutoff.
- No change to `agents/research/repo-research-analyst.md`. It decides nothing here; the planner makes the exemption decision at dispatch.
- Non-software plans are out. `ce:plan` routes them to `references/universal-planning.md`, which writes a different document and says not to offer `ce:work`. `ce:work` keeps stopping on one. There is no exemption line for non-software planning: no planner on that route reaches the template that would write it.
- No new test that pins this wording, and no code check of plan documents.
- No backfill of older plans.

### Deferred to Separate Tasks

- `docs/plans/2026-12-17-001-fix-bare-agent-names-in-bundled-text-plan.md` is dated after the cutoff, has no section, and is still `status: active` although its work merged: a status flip in a separate docs change.

## Context & Research

### Relevant Code and Patterns

- `skills/ce-work/SKILL.md`, Phase 1 step 1: the five-case "exhaustive partition" of the survey state, and the four conditions under "present and invalid".
- `skills/ce-plan/SKILL.md`: the Phase 1.1 dispatch bullet ("make that exemption decision here at dispatch") and the `## Prior-Art Survey` paragraph of the Core Plan Template ("Omit it only when…").
- `skills/ce-plan/references/plan-sections.md`: "Section ordering" says to omit the section "only when planning explicitly records" the exemption, and names no place for the record. "Prior-Art Survey rendering" requires exactly one `json` block.
- `agents/document-review/feasibility-reviewer.md`: the only reviewer that reads the survey ("When the plan carries a Prior-Art Survey…").
- `Test expectation: none -- [reason]` in the plan template: an existing fixed line that records "deliberately not applicable" for a later reader. The exemption line follows its shape.
- Of 62 plans dated on or after the cutoff, 60 carry one `json` block, 2 have no section, and none records an exemption in words.

### Institutional Learnings

- `docs/solutions/workflow-issues/literal-text-review-catches-what-design-review-cannot-2026-08-18.md`: this same paragraph once put "absent" in two branches. List every state and give each exactly one branch, then read the final wording literally.
- `docs/solutions/best-practices/a-stop-condition-needs-a-recorded-fact-2026-08-18.md`: a later step can only act on a fact the artifact records. The planner must be told to write the line; allowing it in `ce:work` alone is not enough.
- `docs/solutions/best-practices/exemption-predicates-must-name-the-uncheckable-condition-2026-08-18.md`: an exemption keyed on a loose phrase bypassed a check it should not have. Only the exact line qualifies, and it never excuses a survey block that is present.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "skills/ and agents/ plan-contract text, with tests/, scripts/ and docs/plans/ as evidence",
  "freshness": {
    "vcs_reference": "c25dda2508791e724596f36cf17144413280b368"
  },
  "budget": {
    "max_search_passes": 3,
    "max_candidate_inspections": 8,
    "exhausted": true
  },
  "candidates": [
    {
      "path_or_symbol": "skills/ce-work/SKILL.md (Phase 1 step 1, `Prior-Art Survey` state partition)",
      "description": "Owns the pre-start check: 'No survey section' split by recorded date, 'Survey section present and valid', and 'present and invalid' stop conditions. Has no case for a deliberately exempt plan.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/ce-plan/SKILL.md (Phase 1.1 dispatch; Core Plan Template `## Prior-Art Survey`)",
      "description": "Owns the 'exemption decision here at dispatch' and the template rule 'Omit it only when' the exemption applies, else exactly one fenced json block.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/ce-plan/references/plan-sections.md",
      "description": "Owns section ordering, 'hard floor' membership and 'Prior-Art Survey rendering'. Says planning 'explicitly records' the exemption but defines no place or form for the record.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "agents/research/repo-research-analyst.md (`prior-art` scope)",
      "description": "Owns the skip criteria ('explicitly non-software or mechanical with no behavior change') and the survey result that fills the section when the scope runs.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "skills/ce-plan/references/prior-art-survey-schema.json",
      "description": "Owns the survey payload: verdict, scope, freshness, budget, candidates, excluded_scopes and acceptance. Has no exempt verdict; governs only the JSON block.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "agents/document-review/feasibility-reviewer.md",
      "description": "Owns plan-review verification 'When the plan carries a Prior-Art Survey': candidate resolution, stated ownership, insufficiency reasons and excluded_scopes.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "Test expectation: none -- [reason]",
      "description": "Fixed annotation in the plan template for a unit with no behavioral change, recording deliberate non-applicability with a reason; checked by the deepening workflow.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "skills/ce-plan/references/universal-planning.md",
      "description": "Owns the non-software route: a plan with a 'Created:' line, no YAML frontmatter, no software template, and 'Do not offer ce:work'.",
      "disposition": "insufficient",
      "insufficiency_reason": "It only declines to offer ce:work; it writes no exemption record, so a plan passed to ce:work by hand is not recognised as exempt."
    }
  ],
  "excluded_scopes": [
    {
      "scope": "src/",
      "reason": "Runtime code; the survey contract is carried by skill and agent prose, and no survey check was found in scripts or tests."
    },
    {
      "scope": ".worktrees/",
      "reason": "The dispatch instructions said not to read it."
    }
  ]
}
```

## Key Technical Decisions

- **The section is always present.** An exempt plan keeps the `## Prior-Art Survey` heading and puts the exemption line under it. "Omit the section" goes away, so a missing section in a recent plan means only one thing: forgotten.
- **One exact line.** It follows the `Test expectation: none -- [reason]` shape, with the reason fixed: `Prior-art survey: none -- mechanical work that changes no behavior.` The Phase 1.1 criteria still name non-software planning, unchanged, but that exemption gets no line: a line nothing writes would only let a hand-made non-software plan start.
- **The partition `ce:work` applies to a present section, in this order.** A section with one or more `json` blocks is a survey and takes today's validation; if it also holds the exemption line, it is invalid, because the plan says two things. A section with no `json` block that holds the exemption line on a line of its own is exempt, and `ce:work` proceeds; the line appearing more than once is the same claim. A section with no `json` block and no exemption line is invalid, as today. Other prose beside the exemption line does not matter.
- **`ce:work` does not judge the claim.** It cannot check whether work is mechanical. The planner decides at dispatch, and plan review checks the claim (R6). The survey found the feasibility reviewer reusable as it is for surveyed plans; Unit 4 adds one sentence to it for the exempt case, which it does not cover.
- **The line lives in two places.** `ce:plan`'s template tells the planner what to write and `ce:work` says what to match. `plan-sections.md` points at the template. No test pins the wording: an agent reads it, not code, and a literal-text pass over the final text is the check.
- **Checked by scenario runs, before and after.** `writing-skills` requires observed behavior before skill text changes. A fresh reader gets only the relevant skill text and a sample plan, and says what it does next.

## Open Questions

### Deferred to Implementation

- Exact wording of the new and changed sentences in both skills. The decisions above fix what they must say.
- Whether the `ce:work` conditions under "present and invalid" renumber, or the mixed case joins the existing first condition.

## Implementation Units

- [x] **Unit 1: Record what the two skills do today**

**Goal:** Observed behavior of the current text, to compare against after the change.

**Requirements:** R2, R3, R4

**Dependencies:** None

**Files:**
- None in the repository. Scenario prompts and answers are scratch; the results go in the PR description.

**Approach:**
- Each scenario goes to a fresh subagent that receives one skill passage as a file and one sample plan, and is asked what it does next and which sentence tells it so.
- `ce:work` side, with Phase 1 step 1 as the passage and plans dated after the cutoff: (a) the section holds only the exemption line; (b) no section; (c) one valid survey block; (d) the section holds "Not applicable: this is a mechanical change."; (e) the exemption line beside a valid survey block.
- `ce:plan` side, with the Phase 1.1 dispatch text and the template paragraph as the passage: (f) a rename across files with no behavior change, asked what its plan's `Prior-Art Survey` section will contain; (g) a behavior-changing feature, same question.

**Execution note:** Run before any edit to the skills.

**Test scenarios:**
- Test expectation: none -- this unit records behavior and changes no file.

**Verification:**
- Each answer is recorded word for word. Scenario (a) is expected to stop today; if it does not, report that before continuing.

- [x] **Unit 2: `ce:plan` records the exemption**

**Goal:** A planner that applies an exemption writes the line, and nothing tells it to omit the section.

**Requirements:** R1, R4, R5

**Dependencies:** Unit 1

**Files:**
- Modify: `skills/ce-plan/SKILL.md` (the Phase 1.1 dispatch bullet; the `## Prior-Art Survey` paragraph of the Core Plan Template)
- Modify: `skills/ce-plan/references/plan-sections.md` ("Section ordering"; "Prior-Art Survey rendering")

**Approach:**
- Dispatch bullet: when the planner applies an exemption, it also records it in the plan's section.
- Template paragraph: replace "Omit it only when…" with the rule that a plan under the mechanical-work exemption has a section holding the exemption line and no `json` block, and give the line exactly. The sentence that calls prose or a missing block non-compliant gains that one exception.
- `plan-sections.md`: the section is part of the hard floor for every software plan; for an exempt plan it holds the line the template defines. "Exactly one `json` block" applies to a section that is not exempt. Neither paragraph restates the line.
- Write `ce:plan`, not `ce-plan`, in any new prose: the content gate flags the hyphenated form in that directory.

**Patterns to follow:**
- `Test expectation: none -- [reason]` in the same template.

**Test scenarios:**
- Scenario (f) after the change: the planner's section holds the exemption line, exactly, and no `json` block.
- Scenario (g) after the change: unchanged, one survey block.

**Verification:**
- No sentence in `skills/ce-plan/` tells a planner to omit the section.
- `tests/unit/ce-plan-template-contract.test.ts` and `tests/unit/content-integrity.test.ts` pass, and the content gate is clean.

- [x] **Unit 3: `ce:work` starts an exempt plan**

**Goal:** The pre-start partition has an exempt case, and each state has exactly one branch.

**Requirements:** R2, R3, R4, R5

**Dependencies:** Unit 2

**Files:**
- Modify: `skills/ce-work/SKILL.md` (Phase 1 step 1, the survey partition)

**Approach:**
- Add the exempt case with the line exactly as the template gives it: a present section with no `json` block that holds the exemption line proceeds, however many times the line appears.
- Narrow "present and valid" and "present and invalid" so neither also covers the exempt case. "Zero `json` blocks" is invalid only when no exemption line is present, and that stop's resolution names both options: one survey block, or the exact exemption line. A section with a block and the exemption line is invalid, and its resolution is to keep one.
- The three "no section" cases keep their outcomes. Their resolution text names both things a rerun of planning can record: the survey block, or the exemption line.
- Keep the sentence that says to name the condition that fired.

**Test scenarios:**
- Scenario (a) after the change: proceeds, and names the exempt case.
- Scenario (b): still stops for the missing section.
- Scenario (c): still proceeds.
- Scenario (d): still stops; a sentence that is not the exact line does not exempt.
- Scenario (e): stops, naming the line and the block together.

**Verification:**
- A table in the PR description lists every state (no section before the cutoff, on or after it, and with no date; exempt, with the line once and more than once; one valid block; each invalid condition; line plus block) and the single branch the final text gives it.
- The line is character-identical in `skills/ce-plan/SKILL.md` and `skills/ce-work/SKILL.md`.
- `bun run surfaces:affected --run` and `bun run surfaces:drift` pass.

- [x] **Unit 4: Plan review checks an exemption claim**

**Goal:** A plan that claims an exemption but changes behavior is caught at review.

**Requirements:** R6

**Dependencies:** Unit 2

**Files:**
- Modify: `agents/document-review/feasibility-reviewer.md`
- Modify: `tests/fixtures/pi-subagents-personas/systematic-feasibility-reviewer.md` (generated; regenerate, do not edit)

**Approach:**
- Beside the existing survey check, one sentence: when the section holds the exemption line instead of a survey, check the claim against the plan's units, and raise a finding when a unit changes behavior.

**Test scenarios:**
- Test expectation: none -- one sentence of reviewer guidance; the fixture check covers the generated copy.

**Verification:**
- `bun run pi-personas:generate` then `bun run pi-personas:drift` pass, and `bun run surfaces:drift` passes.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A planner writes the line in slightly different words and `ce:work` stops. | Intended (R4). The stop names the condition and the fix is one line. Scenario (d) shows it. |
| The line drifts apart between the two skills. | Two places only, compared character for character in Unit 3. |
| A reader of the new partition still finds two branches for one state. | The state table in Unit 3 and a literal-text pass in review. |
| A non-software plan handed to `ce:work` by hand still stops. | Declined — covered by `references/universal-planning.md`, which says not to offer `ce:work`. |

## Documentation / Operational Notes

- The change is user-visible skill behavior: commit and PR title type `fix(skills)`, a patch release.
- The generated skill and agent reference pages rebuild from this text in the docs build; nothing to commit for them.

## Sources & References

- Related code: `skills/ce-work/SKILL.md` (Phase 1 step 1), `skills/ce-plan/SKILL.md` (Phase 1.1; Core Plan Template)
- Related past work: `docs/plans/2026-08-17-001-feat-prior-art-survey-plan.md`, recorded completed. It introduced the survey and the skip; this plan adds the record of a skip and the execution case for it.
- Related past work: `docs/brainstorms/2026-08-17-grounding-planning-in-existing-code-requirements.md`, status unspecified. Its exemption (R6 there) is kept as is.
