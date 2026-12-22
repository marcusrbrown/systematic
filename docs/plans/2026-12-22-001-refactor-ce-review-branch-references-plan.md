---
title: "refactor: Move branch-only ce:review text into reference files"
type: refactor
status: active
date: 2026-12-22
---

# Move branch-only ce:review text into reference files

## Overview

`skills/ce-review/SKILL.md` is 104,181 bytes and returns about 105.5 KB when loaded. Part of it applies to one mode, one argument form, or one conditional path. This plan moves that text into files under `skills/ce-review/references/`, sentence for sentence, and puts a pointer at the place where the branch is decided. A run then reads only the branches it takes. The loaded skill is expected to drop to roughly 80 KB.

## Problem Frame

Every review loads the whole skill, about 26,000 tokens, whichever mode and scope it runs in. A headless PR review carries the report-only rules and the branch-scope rules it never uses.

On OpenCode the host cuts a tool result at 51,200 bytes and the plugin restores the full text before the next request, so the model does receive the whole skill there. The host's own `skill` tool, Pi's `read` and Claude Code have no restore. This plan reduces what every run carries. It does not make the skill complete on a host that delivers only a prefix: the Stage 6 pointers and the final stop rule still sit beyond 51,200 bytes.

## Requirements Trace

- R1. Moved text is unchanged, except for the entries in "Wording and placement changes".
- R2. A passage moves only when every sentence in it is needed solely on one branch and only after that branch is known. A sentence another run needs, or that is needed to decide the branch, stays in `SKILL.md`.
- R3. Each moved passage's heading stays in `SKILL.md`. One pointer sentence sits where the branch is decided, before the first action that depends on the moved text.
- R4. Review behaviour does not change: same stages, same helper calls, same outputs.
- R5. No new gate, test machinery or runtime code.
- R6. A move must save at least 1 KB after its pointer is added. A smaller move stays inline.

## Scope Boundaries

- No rewording, reordering or deletion of instructions beyond R1.
- No change to `scripts/`, schemas, persona files or `src/`.
- These stay in `SKILL.md`: mode detection and the unattended default (lines 43–70); the autofix rules; the cross-mode concurrency sentences on browser testing; the stale-run rules; the execution-probe rules; the CE agent gate boundary (line 579); the persona table; both pin and head re-check fences; the closed-values block; the ignore-preparation command; prompt construction, the return example and the reviewer session rules; the screen step; merge; report assembly; the post-review flow.
- The skill stays above the host cut, so the tests that use `ce:review` as their over-limit fixture are untouched.
- The size is an outcome to measure, not a target to reach by moving more text.

### Deferred to Separate Tasks

- Other conditional passages not moved here: the `base:` path, the no-argument path, the interactive post-review policy and next steps, and the plan-assessment detail.
- `ce:compound-refresh`: the same kind of split, after this one lands.
- `ce:plan`: not planned yet.
- Bringing `ce:review` under the host cut: needs every-run text moved and the over-limit fixtures changed. Not decided.
- Rewording `ce:review` for current models: separate work with a baseline, per `writing-skills`.
- The link to `#diff-scope-rules` in "Pin the scope" already points at no heading. Not fixed here.

## Context & Research

### Relevant Code and Patterns

- Section map, duplication table and test requirements, and a validation pass by a second model family that read every moved range: local scratch notes, not in the repository. Line numbers below refer to `skills/ce-review/SKILL.md` at `c553aaf6`.
- Pointer wording already in the repo: `skills/ce-plan/SKILL.md` ("When reaching this phase, read `references/plan-handoff.md` … Do not load this file earlier."), `skills/document-review/SKILL.md`, `skills/ce-work/SKILL.md`, and `ce:review`'s own "Read `references/subagent-template.md` … Nothing loads that file for you".
- The stop rule at the end of `## Reference Files` covers any file in the skill directory.
- `scripts/content-integrity.ts`: `checkSubfileReferences` checks that each `references/` path named in `SKILL.md` exists, including the file part of a `./references/…` link. `checkSkillResourcePaths` checks backticked resource paths in nested markdown. Neither checks heading fragments or relative links inside reference files.
- `src/lib/opencode-v2-skill-access.ts` allows a `read` into the skill directory without a prompt only for an absolute path inside the root.
- The Claude Code build and the Pi and npm packaging copy every file under a skill, so new reference files need no build change.

### Institutional Learnings

- `docs/solutions/integration-issues/plugin-tool-output-truncated-before-after-hook-2026-09-26.md`: the host cuts before any hook, and the plugin restores.
- `docs/solutions/best-practices/lifecycle-validator-runs-only-in-ci-so-agent-prose-must-enforce-it-2026-10-26.md`: write each check as a step at the point where the agent acts on a pointer.
- `docs/solutions/workflow-issues/admit-a-research-hazard-only-if-it-bites-at-the-pin-2026-11-27.md`: keep a mechanical change mechanical.
- `skills/writing-skills/references/anthropic-best-practices-distilled.md`: link directly from `SKILL.md` to references, and avoid a reference that points at another reference.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "systematic repo on main: skills/, skill loaders in src/lib/, scripts/content-integrity.ts, skills/writing-skills/",
  "freshness": {
    "vcs_reference": "ff36afbddf49535021e21baa4ea7693c28e90d89"
  },
  "budget": {
    "max_search_passes": 3,
    "max_candidate_inspections": 8,
    "exhausted": true
  },
  "candidates": [
    {
      "path_or_symbol": "skills/{document-review,ce-ideate,ce-plan,ce-brainstorm,ce-work,ce-review}/SKILL.md",
      "description": "Step-gated `references/` pointers: 'read `references/...` (read it now)' in Phase/Stage text; 'Do not load this file before agent dispatch completes' (document-review, ce-ideate); non-software routes to `universal-planning.md` / `universal-brainstorming.md`; ce-work loads `shipping-workflow.md` at the Phase 2 to quality-check transition.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/ce-compound/SKILL.md (Support Files, Candidate Input); skills/ce-connect/SKILL.md (`fetch:` route)",
      "description": "Argument-gated files: `references/candidate-input.md` is read 'only when the arguments hold a `candidate:` token'; one `fetch:` word routes to `references/fetch-and-import.md`. ce-compound states 'Read them on-demand at the step that needs them — do not bulk-load at skill start.' A short trigger stays in the entry file (ce-compound keeps some branch rules inline after the pointer).",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/skill-resolver.ts: buildSkillContentOutput, discoverSkillFiles",
      "description": "Wraps the whole trimmed SKILL.md body in `<skill_content>`, adds the base directory and a sampled `<skill_files>` list of paths (limit 10, excludes SKILL.md). Sub-file contents are not included; the agent reads them.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/skill-resolver.ts: substituteSkillArguments",
      "description": "Text substitution of `$N` and `$ARGUMENTS` into the SKILL.md body; with no placeholders, non-blank arguments are appended. It chooses no branch and drops no text.",
      "disposition": "insufficient",
      "insufficiency_reason": "Not an include or conditional-load mechanism. It runs only on the entry body, so a `$ARGUMENTS` or `$N` placeholder moved into a reference file would reach the agent unsubstituted by this function."
    },
    {
      "path_or_symbol": "scripts/content-integrity.ts: checkSubfileReferences",
      "description": "For each `skills/<name>/SKILL.md`, checks that every `references/`, `scripts/`, `templates/` or `assets/` path with a listed extension resolves to a file in that skill (SUBFILE_PATH_REGEX).",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "scripts/content-integrity.ts: checkSkillResourcePaths",
      "description": "For nested Markdown under `skills/<skill>/`, checks that each backticked `references/`, `scripts/` or `assets/` path resolves from the skill root or the repo root. Text moved out of SKILL.md comes under this rule.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "skills/writing-skills/ (SKILL.md, references/anthropic-best-practices-distilled.md, references/foundation-conventions.md)",
      "description": "Skill structure guidance: keep SKILL.md 'small enough to decide whether and how to proceed', move heavy detail to `references/`, keep the body under 500 lines, link directly without nesting references, no `@` links because they force-load; word-count targets checked by hand with `wc -w`.",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-skills.ts: createDurableSkillOutputs, restoreSkillResults, DURABLE_MAX_ENTRY_BYTES",
      "description": "Stores and restores skill tool outputs; the per-entry byte cap is commented as 'ten times the largest bundled skill, with room for `$ARGUMENTS`'.",
      "disposition": "insufficient",
      "insufficiency_reason": "Preserves an already-loaded output. It does not select, include or defer any part of a skill."
    }
  ],
  "excluded_scopes": [
    {
      "scope": "Claude Code bundle, Pi and npm packaging builds",
      "reason": "Search passes were spent first on pointers, loaders, gates and guidance. Whether each build ships every sub-file, and how each harness resolves relative reads, is unverified."
    },
    {
      "scope": "docs/plans/ files dated 2026-12-22 and .worktrees/",
      "reason": "Excluded by the request so the survey stays independent of the proposed solution."
    }
  ]
}
```

The repository already has the pattern: a short trigger in `SKILL.md`, a file under `references/` read at the step or argument form that needs it, and gates that check the paths exist. This plan applies it to more of `ce:review`. The survey was run after the plan was drafted, with the concern stated independently of it.

## Key Technical Decisions

- **Headings stay, bodies move.** Inbound "see Stage 6" wording and `#anchor` links keep working.
- **The pointer sits at the decision, not at the heading**, when the two differ. The heading then names the same file without asking for a second read.
- **Pointer form:** condition, deadline, exact path. For example: "In headless mode, read `references/headless-mode.md` now, before Stage 1, and follow it throughout the review."
- **One file per read condition.** Report-only and headless get separate files, as do PR scope and branch scope. Unrelated conditions are never grouped to reduce the file count.
- **Text that guards a terminal transition stays inline.** The stale-run rules forbid `finalize`, fixes, artifacts and findings output. A skipped or refused read there costs more than 1.4 KB saves.
- **Text that carries a safety boundary stays inline.** The probe rules hold the trust check on the head repository and author permission.
- **Duplicates are removed, not moved.** Lines 404 and 416–423 are identical to passages in `references/persona-catalog.md`, which every run reads at Stage 3.
- **Existing local reminders of mode rules stay** (ignore preparation, post-review policy, artifacts). One early read of a mode file is not assumed to remain in view through a long review.
- **No committed checker.** The comparison and the walkthrough are done during the work, and their results go in the PR description.
- **Commit and PR title type `refactor(skills)`.** It publishes no release, and the text ships with the next one.

## Wording and placement changes

These are the only edits allowed to moved text or to text beside it:

| Where | Change |
|---|---|
| Line 406, the instruction to read the persona catalog | Moves to the top of Stage 3, before the re-review and classification pointers. It applies to every run, not only a PR argument. |
| Line 295, which defines `SKILL_DIR` ("beside this file") | Moves into Mode Detection, before the report-only and headless pointers, which are the first pointers a run meets. Done in Unit 2. |
| Lines 76 and 99, "see Stage 6", where they land in a reference file | Name `SKILL.md`. |
| Line 84 "described below" | Name the section and the file that now holds it. |
| Line 98 "see Stage 6 below" and "see Detail enrichment in Stage 6" | Point at the `### Headless output format` heading in `SKILL.md`, which stays and names the output file. A reference file does not point at another reference file. |
| Links to `#verification-gates` and `#pin-the-scope` inside moved text (lines 86, 96, 271, 307, 579, 648) | Retarget to `../SKILL.md#…`. |
| `references/review-output-template.md`, "the `### Headless output format` section of SKILL.md" | Unchanged. The heading stays in `SKILL.md` and names the new file, and a reference file does not point at another reference file. |
| The bold label that opens lines 416–423 | Dropped with the duplicate. The catalog text has no label. |
| Lines 590, 595 and 616 ("below", "in this section", "decision above") | Unchanged if the re-ask heading and the exit decision stay. Retarget only if the move breaks one. |

Backticked paths such as `references/resolve-base.sh` are skill-root paths, not links, and do not change.

## Implementation Units

- [x] **Unit 1: Remove the two passages the persona catalog already holds**

**Goal:** Drop the `SKILL.md` copies of the re-review selection rule and the deletion-only and docs-only classification rules.

**Requirements:** R1, R3, R4

**Dependencies:** None

**Files:**
- Modify: `skills/ce-review/SKILL.md`
- Modify: `skills/ce-review/references/persona-catalog.md`

**Approach:**
- Break the single 2,295-character catalog line that holds the re-review rule into sentence-sized lines, without changing a word. One `read` implementation clips a line at 2,000 characters.
- Make the catalog read the first instruction of Stage 3.
- Re-review: keep in `SKILL.md` the sentence that lists the fallback reasons and its failed-delta qualification, scoped as it is today, because Coverage and the headless envelope report the reason and name no list of their own. Point to the catalog's "Re-review selection" section for the rest.
- Classification: point to the catalog's "Deletion-only and docs-only changes" section as a step every run takes before choosing the conditional roster. The semantic overrides and ambiguous-case rules in it govern ordinary changes too, so the pointer is unconditional.

**Test scenarios:**
- Test expectation: none -- no code or helper behaviour changes. Unit 5 holds the retrieval check for the pointers.

**Verification:**
- Every sentence removed from `SKILL.md` is in the catalog, in the same order.
- No line in the catalog exceeds 2,000 characters.
- The fallback reasons are still named in `SKILL.md`.

- [x] **Unit 2: Move report-only and headless text**

**Goal:** The report-only rules, the headless rules and the headless output format load only in that mode.

**Requirements:** R1–R4

**Dependencies:** None

**Files:**
- Create: `skills/ce-review/references/report-only-mode.md`
- Create: `skills/ce-review/references/headless-mode.md`
- Create: `skills/ce-review/references/headless-output.md` (lines 706–786)
- Modify: `skills/ce-review/SKILL.md`

**Approach:**
- Lines 43–70 (mode detection, the unattended default) and the autofix rules (74–78) are unchanged.
- The `SKILL_DIR` definition (line 295) moves into Mode Detection, before the two mode pointers.
- From the report-only rules, the two sentences on running concurrently with browser testing (lines 87 and 89) stay in `SKILL.md` as common guidance. They decide whether a review may start at all.
- The headless sentence on concurrent mutating operations (line 102) moves with the headless rules, which are read before Stage 1.
- The mode pointers sit after mode detection and say "before Stage 1": the moved rules govern scope failure and checkout switching.
- The headless-output pointer sits before report assembly (line 685), where the parent is otherwise told to build the interactive tables. The `### Headless output format` heading stays and names the same file.

**Test scenarios:**
- Test expectation: none -- no code or helper behaviour changes.

**Verification:**
- A reader in default or autofix mode is told to read nothing extra.
- A reader in an inferred report-only run reaches the report-only file by the same pointer as an explicit one.
- The `SKILL_DIR` definition is read before the first pointer to a reference file, including the mode pointers.

- [ ] **Unit 3: Move scope-form text**

**Goal:** The PR or URL path and the branch path of Stage 1 load only for that argument form.

**Requirements:** R1–R4

**Dependencies:** None

**Files:**
- Create: `skills/ce-review/references/scope-pr.md` (lines 227–273)
- Create: `skills/ce-review/references/scope-branch.md` (lines 277–294 and 296–309)
- Modify: `skills/ce-review/SKILL.md`

**Approach:**
- Each pointer says to read the file before any checkout or scope command and to follow it through scope pinning.
- `#### Pin the scope` and both fences stay. A test reads the first fence under that heading.
- The `base:` and no-argument paths stay.

**Test scenarios:**
- Test expectation: none -- no code or helper behaviour changes.

**Verification:**
- `tests/process/ce-review-diff-handoff-contract.test.ts` still finds its fences.
- Neither scope file is needed to learn `SKILL_DIR`: its definition is no longer in the branch path.

- [ ] **Unit 4: Move three conditional passages, narrowly**

**Goal:** Text needed only when a CE agent is selected, a return is rejected, or a validator is dispatched loads only then.

**Requirements:** R1–R4, R6

**Dependencies:** None

**Files:**
- Create: `skills/ce-review/references/ce-agent-dispatch.md` (lines 575 and 577)
- Create: `skills/ce-review/references/re-ask.md` (the continuation-specific part of lines 595–614)
- Create: `skills/ce-review/references/validation-pass.md` (the dispatch part of lines 642–652)
- Modify: `skills/ce-review/SKILL.md`

**Approach:**
- CE agent dispatch: the pointer sits before the parallel launch (near line 472), not after prompt construction. Line 579, the gate boundary every CE dispatch must carry, stays in `SKILL.md`: the CE agent files do not carry that rule themselves.
- Re-ask: these stay in `SKILL.md`: the cap of two returns and two screens, "a report that is not final is not a return", the rule that an exit 1 without the envelope starts no re-ask, the terminal-result table, all of line 614, and lines 616–622. Only the instructions for resuming a rejected reviewer move. The pointer sits at the rejection decision and names the condition "exit 1 with the rejection envelope".
- Validation pass: these stay: line 642 (validators for exactly the named findings, including none), lines 645–646 (the closed outcomes and carrying every result into `finalize`), line 652, and a direct pointer to `references/validator-template.md`. The dispatch instructions and validator-specific detail move.
- If what is left to move from re-ask or validation is under 1 KB, that passage stays inline whole (R6).
- The fence after `**Re-resolve the head.**` in Stage 6 is not touched.

**Test scenarios:**
- Test expectation: none -- no code or helper behaviour changes.

**Verification:**
- A reader who never opens `re-ask.md` or `validation-pass.md` still knows every terminal outcome, the caps, and what to pass to `finalize` when no validator ran.
- `tests/unit/ce-review-acceptance-contract.test.ts` passes.

- [ ] **Unit 5: List the new files and check the move**

**Goal:** The new files fall under the stop rule, and the move is shown to preserve the text and the order of decisions.

**Requirements:** R1–R5

**Dependencies:** Units 1–4

**Files:**
- Modify: `skills/ce-review/SKILL.md` (`## Reference Files`)
- Modify: `ATTRIBUTIONS.md` (the list and the counts of `ce-review` files that derive from upstream)

**Approach:**
- Add each new file to `## Reference Files` with the condition that triggers its read. Lines 928 and 930 of that section stay verbatim: a real-host test requires line 928, and line 930 is the stop rule.
- Sentence comparison, with a throwaway script: the multiset of sentences across `SKILL.md` plus `references/*.md` at the base commit against the branch tip. The expected difference is exactly the Unit 1 duplicates removed once each, the pointer sentences and `## Reference Files` entries added, and the rows of "Wording and placement changes".
- Walkthrough, by reading: each original range against its destination and its pointer, in the order trigger, read, first dependent action, return or stop. Check headings, tables, fences and links are intact, and for each file answer "what does a reader who skips this file still know?"
- Retrieval check: give a fresh subagent the restructured `SKILL.md` and a one-line situation for each pointer (for example "the mode is headless and Stage 1 has not started", "the first screen exited 1 with the rejection envelope"), and ask for its next action. Run it on two model families. It passes when each names the read of the right file before the dependent action. Run the same situations against the original text for comparison.
- Measure the loaded size with `buildSkillContentOutput`. Report two figures for a headless PR review, a report-only review and an interactive review, before and after: the first load, and the first load plus every reference file that run's branches read. The second is computed from file sizes, with no model run.

**Test scenarios:**
- Test expectation: none -- no code or helper behaviour changes. The retrieval check above is the behavioural check for the skill text.

**Verification:**
- The sentence comparison shows only the expected differences.
- The walkthrough results, the retrieval check results and both size figures are in the PR description.
- `bun run surfaces:affected --run`, `surfaces:drift`, `bun scripts/content-integrity.ts` and lint pass.
- These files pass: `tests/unit/ce-review-acceptance-contract.test.ts`, `tests/unit/skill-include-lines-contract.test.ts`, `tests/unit/ce-review-persona-closed-values.test.ts`, `tests/unit/ce-review-cleanup-contract.test.ts`, `tests/unit/build-claude-code-plugin.test.ts`, `tests/unit/skill-script-invocation.test.ts`, `tests/process/ce-review-diff-handoff-contract.test.ts`, `tests/process/skill-script-invocation.test.ts`. One fast-tier run before submitting.
- One real review of a small branch in headless mode, from the branch build, with the transcript checked for a read of each file its branches require and none for a branch it did not take. This is a paid run and needs approval first. It does not exercise the rejection or validator paths.

## System-Wide Impact

- **Interaction graph:** `ce:review` is loaded by the orchestrator, by `ce:work`'s shipping flow and by the unattended PR review. All reach the new files through the same pointers.
- **Error propagation:** a failed read of a new file stops the review, by the existing rule. The re-ask and validation files are read after reviewers have run.
- **API surface parity:** Pi and Claude Code read the same files from disk. No per-harness text changes.
- **Unchanged invariants:** helper commands, schemas, persona prompts, closed values, the report and envelope shapes, and the skill's frontmatter.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A model skips a pointer and runs a branch without its rules | Pointers sit at the decision and name the deadline. Terminal-transition and safety text stays inline. The retrieval check runs on two model families. |
| A read of a new file is refused in a headless run | The stop rule reports it. Pointers come after the `SKILL_DIR` definition, and the plugin's skill-directory allow covers an absolute-path `read` on OpenCode v2. |
| A relative phrase or link is left pointing nowhere | The changes table lists them, and the walkthrough checks every link in a moved block. No gate checks fragments. |
| A sentence lands in the wrong file, or a pointer after its first use | The sentence comparison cannot see this. The walkthrough is the check for it. |
| Declined — covered by the existing over-limit tests staying valid | The skill stays above 51,200 bytes, so no fixture changes. |

## Sources & References

- Related code: `skills/ce-review/SKILL.md`, `skills/ce-review/references/`, `src/lib/skill-resolver.ts` (`buildSkillContentOutput`)
- Related past work: `docs/plans/2026-09-25-001-feat-opencode-skill-delivery-completeness-plan.md`, recorded completed. That plan restores cut output; this one reduces what is loaded.
- Related past work: `docs/ideation/2026-10-25-open-ideation.md`, an unexplored idea for a `SKILL.md` router with stage references. This plan is a narrower instance.
