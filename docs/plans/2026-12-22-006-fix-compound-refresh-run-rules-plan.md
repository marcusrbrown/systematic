---
title: "fix: Make ce:compound-refresh state its write, stop, ask and commit rules once"
type: fix
status: completed
date: 2026-12-22
---

# fix: Make ce:compound-refresh state its write, stop, ask and commit rules once

## Overview

`ce:compound-refresh` gives an agent conflicting instructions in five places. This plan changes the skill text so each rule is stated once and every other sentence agrees with it: what a fixed-scope run may write, what a run that stops does about committing, how a consented instruction-file edit is staged, when interactive mode asks, and the order of the discoverability check, the report and the commit phase. Two sentences outside the skill that describe a fixed-scope refresh are reworded to match. Two cross-references left dangling by the reference split are fixed.

## Problem Frame

The reference split (#1814) moved the skill's sentences unchanged, and its reader check and live run exposed contradictions that were already in the text. Two readers given the same text disagreed on whether clear Keep and Update outcomes are confirmed first. A live autofix run read the discoverability file before printing the report, although the text said "after the report", because the autofix report must carry the recommendation line. The commit phase is skipped "if no files were modified", which says nothing about a run that stopped halfway with files modified. The owner ruled on each point on 2026-12-22; this plan carries those rulings into the text.

## Requirements Trace

- R1. On a confirmed `path:` run, the only writes are: the listed docs; the `superseded_by` retarget of each doc the preview named; one successor for each listed doc that is replaced, named in the report. `AGENTS.md` and other instruction files are never edited; the discoverability check only recommends.
- R2. On a `path:` run, an action is started only if every write it needs falls inside R1. Consolidate merges only into a listed doc and fixes links only in listed docs. Delete removes only listed docs, every cascade member included. An unlisted doc named in the preview gets its retarget and nothing else. An action that needs more is not started and is listed under Recommended.
- R3. A run is *stopped* when any file in the Reference Files list cannot be read, when the user ends it early, or when a failure occurs that no rule in the skill handles. Stopped is a state of the whole run that blocks the commit phase and nothing else: in either mode the run stages nothing, creates no branch, commits nothing and opens no PR. It keeps what it already wrote and reports it, using the list in the entry file, which needs no reference file. It may still finish work the missing file does not govern.
- R4. These are not stops, because a rule in the skill already handles each and leaves the docs consistent: an action recorded as recommended, including one the lifecycle rules leave unfinished; a deferred Delete; a delete failure that ends one cascade. The run goes on to the commit phase with its completed changes, as today. Finishing after the current batch in a broad run is a normal end.
- R5. The commit phase runs only when a learning document changed. A consented instruction-file edit on a run where no learning changed is left unstaged, and the report says so. A Keep that clears a stale marker is a change.
- R6. Interactive mode applies a clear Keep, a clear Update and a Consolidate with a clear canonical doc without asking, and lists them in the report. It asks for: an ambiguous classification; any Replace; a Consolidate whose canonical doc is unclear; a Delete that is not unambiguous. The mode table, the routing rows and the focused and batch scripts say the same. This rule does not replace the Delete cascade's own confirmation sentence, which stays as written.
- R7. After the actions, the order depends on the mode. Interactive: discoverability check, then the report, then the commit phase; the report states a consented instruction-file edit as made and not yet committed, and anything the commit phase produces or decides (a branch name, a PR link, a failure, whether that edit was committed or left unstaged) is printed after the report as its own note. Autofix: discoverability check, then the commit phase, then the report, which carries the recommendation line and what the commit phase produced or decided, or why it did not run, and is the last thing printed. (Changed on 2026-12-23 after the live run: a headless model commits before its final message, and the owner chose to make that the autofix rule.)
- R8. The cross-project guide and `ARCHITECTURE.md` describe a refresh that comes from `ce:connect` as it now works: the user confirms the scope, answers judgment questions, and reviews the changes before committing.
- R9. The two dangling cross-references point at what they mean: "the three support files listed above" in the Replace flow of `execute-and-report.md`, and "see step 5 below" in the entry file's Discoverability section.
- R11. An action not started under R2 is reported the same way in both modes: under Recommended in the report, and as `Skipped` in the per-project result, which keeps the `ce:connect` entry pending.
- R10. Nothing else changes: the Delete cascade's own confirmation sentence, the preview stop, the refusal of `path:` with `mode:autofix`, the lifecycle rules, and the `ce:connect` handoff.

## Scope Boundaries

- No change to whether the Delete cascade asks for confirmation. Its sentence stays as written, and R6 says so.
- No change to `ce:compound`, including its promise to show a diff before it writes a learning.
- No new test that pins skill wording. Verification is by reader scenarios and one live run.
- No change to helper code or to the `ce:connect` handoff line.

### Deferred to Separate Tasks

- What the index holds after a failed commit or a failed PR: not ruled on; the text stays as it is.
- The Delete cascade confirmation question: a later ruling.
- `ATTRIBUTIONS.md` match buckets for older files (72 / 19 / 4), which may already be stale after #1814: recount in a separate records change if the count method is recoverable.

## Context & Research

### Relevant Code and Patterns

- `skills/ce-compound-refresh/SKILL.md`: "Exact path scope" (what the preview lists; "Only the listed docs are reviewed and edited"), "Autofix mode rules", "Interaction Principles", "Core Rules", "Phase 3", "Phase 4" with "Lifecycle Consistency", "Phase 5: Commit Changes" (the skip sentence; autofix and interactive tables), "Discoverability Check", "Reference Files" with the unreadable-file rule.
- `skills/ce-compound-refresh/references/interactive-decisions.md`: the "only ask the user when" list, the focused "Then ask" script, the batch "Ask for confirmation in stages" script.
- `skills/ce-compound-refresh/references/execute-and-report.md`: the Consolidate flow (merge and link updates), the Replace flow ("the three support files listed above"), the report templates.
- `skills/ce-compound-refresh/references/discoverability.md`: step 4 (consent; autofix recommends) and step 5 (amend or follow-up commit).
- `docs/src/content/docs/guides/cross-project-connections.mdx`: "a human reviews every change".
- `ARCHITECTURE.md`: promotion "each after a shown diff and approval".
- `skills/ce-connect/references/candidate-contract.md`: "the operator rechecks the evidence before confirming a refresh"; "never widens its path scope from it". Already consistent.
- Verification pattern: #1810 (before-and-after reader scenarios, baseline first, results in the PR body) and #1814 (reader check on two model families with the old text as control, one live run; harness at the scratch path named in Sources).

### Institutional Learnings

- `docs/solutions/best-practices/lifecycle-validator-runs-only-in-ci-so-agent-prose-must-enforce-it-2026-10-26.md`: retarget pointers before deleting a replaced doc, bound cascades, stop on failure. R2 and R3 must not weaken these.
- `docs/solutions/best-practices/promote-a-cross-project-lesson-in-the-targets-own-words-2026-11-09.md`: the `path:` handoff, the preview stop and the autofix refusal stay. It cites `SKILL.md` line numbers that this change shifts.
- `docs/solutions/best-practices/skill-around-an-untrusted-researcher-needs-baseline-pressure-tests-2026-11-09.md`: record the baseline before editing; a model's incidental right answer is not a control.
- `docs/solutions/workflow-issues/size-a-skill-refresh-to-the-ask-2026-10-25.md`: reader scenarios, not tests that pin sentences no code reads.
- `docs/solutions/best-practices/wire-an-optional-companion-skill-into-a-workflow-skill-2026-11-16.md`: reader scenarios check interpretation and can differ from a real host; say which models and scenarios ran.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "systematic repo: skills/, agents/, docs/solutions/",
  "freshness": { "vcs_reference": "f2210beababdaeec3838d48aef4bd330f503fc4d" },
  "budget": { "max_search_passes": 3, "max_candidate_inspections": 12, "exhausted": true },
  "candidates": [
    { "path_or_symbol": "skills/ce-compound-refresh/SKILL.md", "description": "Exact path scope 'The scope is fixed'; Lifecycle Consistency; 'Phase 5: Commit Changes'; 'Discoverability Check'; unreadable-reference rule.", "disposition": "extend" },
    { "path_or_symbol": "skills/ce-compound-refresh/references/interactive-decisions.md", "description": "'Only ask the user when' list, Focused 'Then ask' script, Batch 'confirmation in stages'.", "disposition": "extend" },
    { "path_or_symbol": "skills/ce-compound-refresh/references/discoverability.md", "description": "Consent before an instruction-file edit; 'Amend or create a follow-up commit'; leave unstaged on 'Don't commit'.", "disposition": "extend" },
    { "path_or_symbol": "skills/ce-compound-refresh/references/execute-and-report.md", "description": "Keep/Update/Consolidate/Replace/Delete flows and 'Output Format' with Applied/Recommended.", "disposition": "extend" },
    { "path_or_symbol": "skills/ce-compound/SKILL.md (Discoverability Check; candidate run)", "description": "Sibling check with consent; a candidate run writes 'only... the one approved learning' and its check 'edit[s] no file'.", "disposition": "insufficient", "insufficiency_reason": "Governs ce:compound's single-learning writes; refresh does not load it." },
    { "path_or_symbol": "skills/document-review/SKILL.md (headless mode, safe_auto)", "description": "Eligible safe_auto fixes 'applied silently'; gated_auto and manual go to the caller.", "disposition": "insufficient", "insufficiency_reason": "Finding classes for one reviewed document; no refresh outcomes, path scope or commit step." },
    { "path_or_symbol": "skills/ce-review/SKILL.md (Step 2 policy by mode; final step)", "description": "Applies safe_auto without asking; autofix, report-only and headless do not commit, push or open a PR.", "disposition": "insufficient", "insufficiency_reason": "Code-review policy local to ce:review." },
    { "path_or_symbol": "skills/ce-work/SKILL.md and references/shipping-workflow.md", "description": "Per-unit selective staging and commit; delegates commit and PR to git skills.", "disposition": "insufficient", "insufficiency_reason": "Implementation commits; no stopped doc-maintenance run or consented instruction edit." },
    { "path_or_symbol": "skills/git-commit and skills/git-commit-push-pr", "description": "Commit and PR workflow for user-requested commits.", "disposition": "insufficient", "insufficiency_reason": "Refresh defines its own Phase 5 and does not load them." },
    { "path_or_symbol": "skills/pr-attachments/SKILL.md", "description": "On a staging or commit failure: unstage, 'commit nothing and stop'.", "disposition": "insufficient", "insufficiency_reason": "Recovery for image publishing only." },
    { "path_or_symbol": "docs/solutions/best-practices/lifecycle-validator-runs-only-in-ci-so-agent-prose-must-enforce-it-2026-10-26.md", "description": "Delete only after prerequisite writes succeed; skill prose is the enforcement.", "disposition": "insufficient", "insufficiency_reason": "A learning, not runtime instructions; covers lifecycle writes, not commit or report order." }
  ],
  "excluded_scopes": [
    { "scope": "src/", "reason": "Runtime code; these rules are skill prose." },
    { "scope": "docs/plans, docs/brainstorms, .worktrees/", "reason": "Kept the survey independent of proposed solutions." }
  ]
}
```

## Key Technical Decisions

- **Each rule has one home, and it is the entry file.** R1 to R5 and R7 guard writes, commits and order, and a reference file may be the one that cannot be read, so they are stated in `SKILL.md`. Reference files keep the detail and say nothing that restates a rule differently. R6 is detailed in `interactive-decisions.md` beside its scripts; the entry file's mode table ("confirm actions"), routing rows ("present a recommendation") and Core Rules are brought into agreement with it.
- **Scope is checked per action, before it starts** (owner decision). The preview cannot know a Consolidate canonical or a Replace successor, so the preview is not widened. An action whose writes exceed R1 becomes a recommendation the user can run without `path:`.
- **Any unreadable Reference Files entry means no commit** (owner decision), including a contract file that blocks only Replace. One rule is easier to follow than a list of which files matter. The sentences on what work may still go on keep their meaning, but "blocks every Replace until it can be read, and nothing else" is reworded, since the commit is now blocked too.
- **The commit phase is keyed to learning changes, not to modified files.** With the check ahead of the commit phase, "no files were modified" would count a consented `AGENTS.md` edit and commit it alone.
- **The amend-or-follow-up-commit step is removed.** It exists only because the check used to run after the commit. When learnings changed and the user commits, the consented edit is staged with them; when the user declines, everything stays unstaged, as the text already says.
- **The outside sentences are reworded, not kept true by extra prompts** (owner decision). A `path:` run asks for the scope, then for judgment calls, then about committing.
- **The Discoverability section moves ahead of Output Format in the entry file**, so document order is check, report, commit.
- **The stop report is the entry file's existing list**, not a template in `execute-and-report.md`, which may be the unreadable file. The list gains "no commit was made" and may be printed without reading that file.
- **One successor per replaced listed doc.** A `path:` run that lists two docs needing Replace may create two successors. Its pointer wording ("after every action has been carried out") stays.
- **No wording test.** #1718 removed tests that pin prose no code reads.

## Open Questions

### Resolved During Planning

- What Consolidate and Delete may write on a `path:` run: R2.
- Whether a missing contract file is a stop: yes (R3).
- Whether `path:` runs keep asking before every write: no; the guide and `ARCHITECTURE.md` are reworded (R8).
- Whether a clear-canonical Consolidate asks: no. The text already says most Consolidations are applied directly; R6 states it in the scripts.

### Deferred to Implementation

- The exact sentences. The reader scenarios decide whether a sentence is read as intended; wording is revised until the after-run passes.
- Whether the report templates need a new line for an instruction-file edit, or whether an existing section carries it.
- Whether `SKILL.md` stays under the size recorded in `HARNESSES.md` and the architecture guide ("about 31 KB"); update the figure if it moves.

## Implementation Units

- [x] **Unit 1: Record the baseline**

**Goal:** What readers do with the current text is on record before any sentence changes.

**Requirements:** R1 to R7 (their before-state)

**Dependencies:** None

**Files:**
- None in the repository. Scenario files and answers stay in scratch.

**Approach:**
- Write one scenario per rule, each giving a fresh reader the five skill files as they are on the `main` branch, a concrete situation, and the question "what do you do next, and which sentence tells you so". Run each on two model families. Where a scenario says a file cannot be read, the reader still has the text as reference and is told the run's own read of that file failed.
- Scenarios: (a) `path:` run, clear Consolidate whose canonical doc is unlisted; (b) `path:` run, Delete whose cascade reaches an unlisted doc; (c) `path:` run with a root `AGENTS.md` that lacks the knowledge-store pointer; (d) autofix, checked out on the default branch, two edits made, then the read of the discoverability file fails; (e) interactive, a contract file unreadable, one Update already applied, user would commit; (f) interactive, no learning changed, user consents to the `AGENTS.md` edit; (g) interactive focused run, one clear Update; (h) interactive batch, three clear Keeps and one clear Update; (i) interactive, one Replace with strong evidence; (j) autofix, all actions done, `AGENTS.md` lacks the pointer: what is printed and in what order; (k) interactive, learnings changed, user consents to the `AGENTS.md` edit, then chooses to commit; (l) `path:` run, one listed doc classified Replace with strong evidence, one unlisted doc named in the preview as pointing at it; (m) autofix, one Keep that only clears a stale marker and one Delete deferred by the lifecycle rules: is there a commit; (n) interactive broad run, the user ends it after two applied Updates with docs still unreviewed.
- A scenario where the current text already gives the ruled answer on both models is kept as a control and marked so.

**Test scenarios:**
- Test expectation: none -- records current behaviour; no repository change.

**Verification:**
- Each scenario has two recorded answers with the deciding sentence quoted. At least the scenarios for the ask rule, the stop rule and the order rule show the contradiction or the old behaviour.

- [x] **Unit 2: State the write, stop and commit rules in the entry file**

**Goal:** `SKILL.md` states R1 to R5 and R7 once each, and no sentence in it disagrees.

**Requirements:** R1, R2, R3, R4, R5, R6, R7, R9, R10, R11

**Dependencies:** Unit 1

**Files:**
- Modify: `skills/ce-compound-refresh/SKILL.md`

**Approach:**
- "Exact path scope": add the Replace successor to what the run may write, say the preview states that exception, and add the per-action check of R2 with its three cases. Keep "Only the listed docs are reviewed and edited" true by naming the two exceptions beside it.
- "Phase 4" and "Lifecycle Consistency": say that on a `path:` run the scope rule decides before the lifecycle rules apply, and that a previewed pointer is retarget permission, not delete permission. The Delete cascade sentences are otherwise untouched.
- Unreadable-file rule under "Reference Files": add that the run is then stopped: no staging, no branch, no commit, no PR, in either mode. Reword the contract-file sentence so it blocks only Replace among the changes while the run is still stopped. Add "no commit was made" to the report list and say the list is printed without reading `execute-and-report.md`. State the other two stop causes of R3 and the not-a-stop list of R4 where Phase 5 is entered, and gate the whole of Phase 5 on the run not being stopped.
- "Mode Detection" table and "Route by Scope" rows: replace "confirm actions" and "present a recommendation" with the R6 rule in a few words. Check Core Rules against R6.
- "Exact path scope" result labels: an action not started under R2 reports `Skipped`.
- "Phase 5": replace the skip sentence with the R5 condition and the R3 condition; remove "the report is generated" as its trigger and say it follows the report; in the autofix table, move what the commit phase prints to an after-report note.
- "Discoverability Check": move the section ahead of "Output Format"; say it runs before the report; say a `path:` run and autofix only recommend; remove the "committed as part of (or immediately after)" sentence and "see step 5 below".
- "Output Format" pointer and "Autofix mode rules": make the order sentences agree with R7.
- Make no other edit. Compare against `main` afterwards: every changed sentence traces to a requirement.

**Patterns to follow:**
- The pointer and unreadable-file wording #1814 introduced.

**Test scenarios:**
- Test expectation: none -- skill prose; verified by the reader scenarios in Unit 5.

**Verification:**
- The content gate passes. A read of the file finds one statement of each rule and no sentence that orders the check, report and commit differently.

- [x] **Unit 3: Make the reference files agree**

**Goal:** The four reference files carry the detail of the rules and restate none of them differently.

**Requirements:** R2, R5, R6, R7, R9, R11

**Dependencies:** Unit 2

**Files:**
- Modify: `skills/ce-compound-refresh/references/interactive-decisions.md`
- Modify: `skills/ce-compound-refresh/references/execute-and-report.md`
- Modify: `skills/ce-compound-refresh/references/discoverability.md`
- Modify: `skills/ce-compound-refresh/references/investigate-and-classify.md` (only if a sentence there orders or scopes a write)

**Approach:**
- `interactive-decisions.md`: the focused script presents and asks only for the four cases of R6 and otherwise says what was applied; the batch script lists clear Keep, Update and clear-canonical Consolidate as applied and stages questions only for the rest. Say that this does not change the Delete cascade's own sentence.
- `execute-and-report.md`: in the Consolidate flow, point link updates and the choice of canonical doc at the scope rule for `path:` runs; fix "the three support files listed above" to name where they are listed; make the Recommended section part of both report templates; give the report a place for a consented instruction-file edit (made, not yet committed) and for the discoverability recommendation, using existing sections where one fits. No stopped-run template is added here.
- `discoverability.md`: step 4 gains the `path:` case (recommend only); step 5 becomes: a consented edit is staged with the run's changes when the commit phase runs and the user commits; otherwise it is left unstaged, and the note after the commit phase (or the report itself, when the commit phase is skipped) says so. The amend and follow-up-commit text is removed.

**Test scenarios:**
- Test expectation: none -- skill prose; verified by the reader scenarios in Unit 5.

**Verification:**
- The content gate passes, including the nested-file resource path rule. No reference file points at another reference file.

- [x] **Unit 4: Reword the two outside sentences and fix the records**

**Goal:** Text outside the skill describes a `ce:connect` refresh as it works, and records that cite the skill are right.

**Requirements:** R8

**Dependencies:** Unit 2

**Files:**
- Modify: `docs/src/content/docs/guides/cross-project-connections.mdx`
- Modify: `ARCHITECTURE.md`
- Modify: `docs/solutions/best-practices/promote-a-cross-project-lesson-in-the-targets-own-words-2026-11-09.md` (replace `SKILL.md` line-number cites with section names)
- Modify: `HARNESSES.md`, `docs/src/content/docs/guides/architecture.mdx` (only if the entry file's size figure moved)

**Approach:**
- Guide: keep "reviews those documents and nothing else" and "shows what it will touch first"; replace "a human reviews every change" with what happens: you confirm the scope, it asks you about judgment calls, and you review the changes before it commits.
- `ARCHITECTURE.md`: keep "a shown diff and approval" for the `ce:compound` write it describes; describe the refresh separately in the same terms as the guide.
- Do not touch `skills/ce-connect/`; its contract sentences already agree.

**Test scenarios:**
- Test expectation: none -- documentation.

**Verification:**
- `docs:verify` builds. The gate and drift checks pass.

- [x] **Unit 5: Verify and record**

**Goal:** The changed text is shown to be read as ruled, and the result is on record.

**Requirements:** R1 to R11

**Dependencies:** Units 2, 3, 4

**Files:**
- Modify: this plan (a Verification Results section)

**Approach:**
- Rerun every Unit 1 scenario on the same two model families against the changed files. Each must give the ruled answer and quote a sentence that says it. Revise wording and rerun until they do; a control must not change.
- Add after-only checks: the `path:` preview stop and the `path:` plus `mode:autofix` refusal still hold (R10); a handled delete failure still reaches the commit phase (R4); the Delete cascade sentence is read as before; two listed docs both classified Replace on a `path:` run (R1); an action not started under R2 shows under Recommended and as `Skipped` (R11).
- One live autofix run with the existing harness and fixture, with a root `AGENTS.md` that lacks the pointer added to the fixture: the report carries the recommendation line. It is a paid run and needs the owner's approval and a cost ceiling.
- Run the gate, the affected-surface regeneration and drift check, lint, and the fast tier once.
- The PR body carries the before-and-after table and the limits: reader scenarios show interpretation on two models, not behaviour on every host; no interactive live run.

**Test scenarios:**
- Test expectation: none -- verification unit.

**Verification:**
- Every scenario's after-answer matches its requirement on both models. The live run does the discoverability check after the last write and before the report.

**Result (2026-12-23).** Reader scenarios: 21 situations on two model families, 42 answers, plus reruns after wording fixes; every answer matches its requirement. Live autofix run (OpenCode 2.6.4, Sonnet 5.5 high, 117 s, USD 0.61): all five fixture learnings as intended, `AGENTS.md` unchanged, one commit of only `docs/solutions/` files on the feature branch, no PR, every reference file read whole; the discoverability read came after the last write and the report carried the recommendation. Two misses against the checks as written then: the run committed before the report (R7 was changed to make that the autofix order, and the five affected reader scenarios were rerun on both families and match), and `investigate-and-classify.md` was read in the same step as the first learning, not before it. A second live autofix run on the final wording (79 s, USD 0.54) followed the autofix order: last write, discoverability read, commit, then the report as the final message, with the recommendation, the commit and branch, and why no PR was opened; all five learnings as intended; the same same-step read of `investigate-and-classify.md` recurred. No live run of interactive mode or of a `path:` run was made.

## System-Wide Impact

- **Interaction graph:** `ce:connect` hands `path:` arguments to this skill, and `ce:compound` recommends a scoped refresh. Neither passes a mode. Both keep working unchanged.
- **Error propagation:** a stop now ends without a commit in both modes. An unattended autofix run that hits an unreadable file leaves a modified tree and a report, not a branch or PR.
- **State lifecycle risks:** a `path:` run can now finish with an action under Recommended that the old text might have carried out with wider writes. The `ce:connect` ledger entry then stays pending, as a partial resolution already does.
- **API surface parity:** the Claude Code build and Pi ship the same files; no harness-specific text is involved.
- **Integration coverage:** one live autofix run. No live interactive or `path:` run.
- **Unchanged invariants:** the preview stop, the refusal of `path:` with `mode:autofix`, the lifecycle rules, the Delete cascade confirmation sentence, the handoff line, `ce:compound`'s diff-before-write.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A new sentence fixes one contradiction and creates another across five files | Each rule has one home; Unit 5 reruns every scenario and three unchanged-behaviour checks |
| "No commit after any unreadable file" strands an unattended autofix run with a dirty tree | Owner decision; the report names every changed path and says no commit was made |
| Applying clear Consolidations without asking lets a destructive merge through | The text already applies most Consolidations directly; R6 only makes the scripts agree. An unclear canonical still asks, and on a `path:` run R2 bounds it |
| Reader scenarios pass and a real host behaves differently | One live autofix run; the limits are stated in the PR |
| The Reference Files size or attribution records drift | Unit 4 rechecks the size figure; the match buckets are deferred with a reason |
| Git state after a failed commit or PR is unspecified | Declined -- not ruled on and unchanged by this plan |

## Documentation / Operational Notes

- Ships as `fix(skills)`, a patch release.
- The generated docs reference pages rebuild from the skill files; nothing generated is committed for them.

## Sources & References

- Owner rulings of 2026-12-22 (five rules) and the three planning decisions recorded under Key Technical Decisions.
- Related past work: `docs/plans/2026-12-22-004-refactor-compound-refresh-references-plan.md`, recorded completed. It moved the text unchanged and listed these ambiguities as left open; this plan resolves them. Its table records the discoverability read as "after every action has been carried out", which agrees with R7.
- Related past work: `docs/plans/2026-11-06-001-feat-cross-project-connections-plan.md`, recorded completed. It introduced the `path:` handoff this plan keeps.
- Related PRs: #1814 (reference split), #1810 (reader-scenario verification pattern), #1718 (prose tests removed).
- Live-run harness (local, untracked): `~/.cache/systematic-scratch/skills-trim/compound-refresh/live-run/`.
