---
title: "refactor: Move ce:compound-refresh phase text into reference files"
type: refactor
status: completed
date: 2026-12-22
---

# refactor: Move ce:compound-refresh phase text into reference files

## Overview

`skills/ce-compound-refresh/SKILL.md` is 59,538 bytes. OpenCode cuts a tool result at 51,200 bytes, so on a host that does not restore the text, the end of Phase 5, the relationship note and the whole Discoverability Check are missing. This plan moves phase text into four reference files, sentence for sentence, each reached by a pointer at the moment it is needed. The entry file ends near 30 KB. Behavior does not change.

## Problem Frame

The skill tool returns the entry file with a short wrapper, 59,815 bytes in all. The host's cut falls inside the Phase 5 autofix table. Systematic restores the full text for `systematic_skill` on OpenCode, but the host's own `skill` tool, Pi and the Claude Code build have no restore, and a user who sets output limits turns it off.

The `ce:review` move (PR #1809) moved only text needed on one branch. Here most of the weight is phases every run passes through, so a normal run reads several files in sequence. That makes the placement of each read, and what stays inline, the substance of the plan.

## Requirements Trace

- R1. The entry file is under the host's 51,200-byte cut with its wrapper, with room to spare: about 30 KB.
- R2. Every moved sentence appears exactly once after the move, unchanged except for cross-references that must name their new location.
- R3. Every write or delete guard and every stop, wait or skip rule that applies before its reference file could have been read stays in the entry file. A guard that applies only after its file is read may move with it.
- R4. Each reference file is read at one stated moment, once in a normal run, and a run that stops early reads none it does not need. No file under review is written, a stale mark included, before the execution and report file has been read.
- R5. A reference file never tells the reader to read another reference file.
- R6. The entry file lists the reference files and says what to do when one cannot be read, including after earlier phases changed files.
- R7. The `path:` hand-off from `ce:connect`, `mode:autofix` and `superseded_by` handling behave as before.
- R8. Docs that name this skill as over the host limit are corrected, and `ATTRIBUTIONS.md` counts the new files.

## Scope Boundaries

- No rewording beyond R2's cross-references, and no rewrite through `writing-skills`.
- Not an upstream-style shim: the skill stays a full skill.
- No change to `ce:compound`, `ce:connect`, the helper that prints the hand-off, or runtime code.
- No new test that pins wording.
- The three contract files (`references/schema.yaml`, `references/yaml-schema.md`, `assets/resolution-template.md`) are not edited; a parity test compares them byte for byte with `ce:compound`'s.
- Four ambiguities that exist in the skill today are left as they are. See Open Questions.

### Deferred to Separate Tasks

- The four existing ambiguities: each needs an owner ruling and would change behavior. Offered as follow-ups after this lands.
- A test that the `path:` rules in the skill and the TypeScript copy in the hand-off test agree. Today nothing reads the skill's section.

## Context & Research

### Relevant Code and Patterns

- `skills/ce-compound-refresh/SKILL.md`: 747 lines, longest line about 1,250 characters. `$ARGUMENTS` appears at lines 11, 17, 60, 147 and 149; it is substituted only in the entry file, and all five lines stay inline.
- Pointer form for a phase, already used by `skills/ce-plan/SKILL.md`, `skills/ce-ideate/SKILL.md`, `skills/ce-work/SKILL.md` and `skills/document-review/SKILL.md`: "When reaching this phase, read `references/<file>.md`. Do not load this file earlier."
- From PR #1809 (`ce:review`, approved, not merged): a line at the top of each reference file saying when it is read; a Reference Files list in the entry file that opens by saying the skill tool does not load the files; links back as `../SKILL.md#anchor`; no line over 2,000 characters; safety text stays inline; verification by sentence comparison, a walkthrough, a fresh-reader check on two model families, and one live run.
- `scripts/content-integrity.ts` checks that a backticked `references/`, `scripts/` or `assets/` path exists, and applies the banned-string and name checks to reference files. It does not check anchors or reading order.
- `tests/unit/compound-contract-parity.test.ts` reads the three contract files, not the entry file. `tests/unit/connect-promotion-contract.test.ts` checks the printed hand-off against a TypeScript copy of the path rules.
- `HARNESSES.md` and `docs/src/content/docs/guides/architecture.mdx` name this skill as over the host limit.
- `ATTRIBUTIONS.md` lists this skill with a file count and carries three totals. PR #1809 edits the same lines.
- The `<skill_files>` block samples 10 files; three existing plus four new are all listed.

### Institutional Learnings

- `docs/solutions/best-practices/lifecycle-validator-runs-only-in-ci-so-agent-prose-must-enforce-it-2026-10-26.md`: the lifecycle rules are enforced only by this skill's prose in a user's repository. They stay where the action needs them.
- `docs/solutions/best-practices/promote-a-cross-project-lesson-in-the-targets-own-words-2026-11-09.md`: the `path:` hand-off's producer and consumer must agree. Exercise the real printed hand-off, including the preview stop.
- `docs/solutions/integration-issues/plugin-tool-output-truncated-before-after-hook-2026-09-26.md`: a full return from the skill tool does not prove what the model received. Measure at the model request.
- `docs/solutions/best-practices/third-party-bundled-skills-light-adaptation-2026-05-17.md`: `ATTRIBUTIONS.md` is the inventory of derived files.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "systematic repo at origin/main: skills/, skill delivery in src/lib/, scripts/content-integrity.ts, skills/writing-skills/, docs/solutions/",
  "freshness": { "vcs_reference": "9dc2499a92404c0e35d8b0c40bbeea933a0492e8" },
  "budget": { "max_search_passes": 3, "max_candidate_inspections": 10, "exhausted": true },
  "candidates": [
    { "path_or_symbol": "skills/ce-ideate/SKILL.md -> references/post-ideation-workflow.md", "description": "Later phases live in one file: 'After merging and synthesis, read ...', 'Do not load this file before Phase 2 agent dispatch completes'; the file repeats the condition at its top.", "disposition": "extend" },
    { "path_or_symbol": "skills/ce-plan/SKILL.md (plan-handoff.md, deepening-workflow.md, universal-planning.md)", "description": "'When reaching this phase, read ... Do not load this file earlier'; execute named steps then 'return here'; a non-software route replaces later phases.", "disposition": "extend" },
    { "path_or_symbol": "skills/{ce-work,ce-brainstorm,document-review}/SKILL.md", "description": "Phase-transition reads: shipping-workflow.md when execution reaches quality check, handoff.md at next-step selection, synthesis-and-presentation.md after all agents report.", "disposition": "extend" },
    { "path_or_symbol": "skills/ce-compound/SKILL.md Candidate Input; skills/ce-connect/SKILL.md fetch: route", "description": "Argument-gated files: candidate-input.md for a candidate: token, fetch-and-import.md for a fetch: word. Support files are read on demand, not at skill start.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/skill-tool.ts: restoreSkillOutput, restoreCompactedSkillResults", "description": "Keeps full systematic_skill output and puts it back after the v1 host truncates or compacts it.", "disposition": "insufficient", "insufficiency_reason": "Restores the whole text instead of keeping later instructions out of the first load; limited to systematic_skill and skipped when the user set output limits." },
    { "path_or_symbol": "src/lib/opencode-v2-skills.ts: restoreSkillResults, createDurableSkillOutputs", "description": "Stores skill outputs by call and swaps them back into requests after the v2 host cut.", "disposition": "insufficient", "insufficiency_reason": "Same: OpenCode v2 systematic_skill only, and it defers nothing." },
    { "path_or_symbol": "src/lib/skill-resolver.ts: buildSkillContentOutput, discoverSkillFiles", "description": "Wraps the SKILL.md body, states the base directory and samples 10 skill file paths; sub-file contents are not included.", "disposition": "reuse" },
    { "path_or_symbol": "src/lib/skill-resolver.ts: substituteSkillArguments", "description": "Substitutes $N and $ARGUMENTS into the entry body.", "disposition": "insufficient", "insufficiency_reason": "Not a load mechanism; placeholders in a reference file are never substituted by it." },
    { "path_or_symbol": "scripts/content-integrity.ts: checkSubfileReferences, checkSkillResourcePaths", "description": "Fail when a named references/, scripts/ or assets/ path does not exist.", "disposition": "reuse" },
    { "path_or_symbol": "skills/writing-skills/references/anthropic-best-practices-distilled.md", "description": "Progressive disclosure guidance: keep the SKILL.md body under 500 lines and move detail to separate files.", "disposition": "reuse" }
  ],
  "excluded_scopes": [
    { "scope": "OpenCode, Pi and Claude Code host source", "reason": "Outside the repository; host skill-tool behavior is unverified." },
    { "scope": "docs/plans, unmerged branches, .worktrees/", "reason": "Excluded to keep the survey independent of the proposed solution." }
  ]
}
```

## Key Technical Decisions

- **Four files, four moments.** One file per phase would mean eight or more reads and pointers between files. Grouping by the moment of first need gives each file one clear trigger:

  | New file | Holds (today's lines) | Read |
  |---|---|---|
  | `references/investigate-and-classify.md` | 208–244, 255–311, 314–337, 340–425, 704–712 | After scope is settled, before the first investigation or subagent dispatch |
  | `references/interactive-decisions.md` | 438–510 | Interactive mode only, on entering Phase 3, before the first decision prompt |
  | `references/execute-and-report.md` | 513–589 without the contract read at 559–563, and 601–652 | Before the first write to or deletion of a document under review, a stale mark included, or before reporting a review that changed nothing |
  | `references/discoverability.md` | 715–747 without the opening paragraph and the root-file check (step 1) | After every action has been carried out, only when a root `AGENTS.md` exists (the live run showed autofix reads it before printing the report, because the report carries the recommendation line) |

- **Classification text loads with investigation.** The subagent rules (314–337) are needed before the first dispatch, and the stale-not-replace rule (381) is needed at classification. Reading them at their old headings would be too late.
- **The report format loads with execution, before the first write.** A run that has deleted a file must never depend on a later read to say what it did. The classification text at line 381 says to mark a document stale in place, and the Replace flow at 579 carries the same step as execution. So the pointer sits at both the Phase 2 and Phase 4 headings: classification records the action, and no write, a stale mark included, is made until the file has been read.
- **What stays inline, beyond the opening sections:** broad-scope triage (181–205), because it waits for confirmation before any reference would be read; Phase 5 (655–703), because its skip rule runs before any git call and its failure rule must be at hand after one; Lifecycle Consistency (590–598); the Replace contract read (559–563), placed at the first approved Replace before any directory is created or writer dispatched; the Discoverability opening paragraph and root `AGENTS.md` check (715–717); the whole Phase 1.5 body (247–251); every phase heading.
- **Phase headings stay with a pointer or a use sentence.** The Phase 1 heading carries the read. The Phase 1.75, Subagent Strategy, Phase 2 and Pattern Guidance headings say the text is in the file already read. Nothing asks for a second read.
- **The Phase 4 pointer restates scope authority.** A confirmed `path:` run's scope and the lifecycle rules govern every change, including one a subagent makes. The sentence is new, and it states a rule already in the entry file; it adds none.
- **Cross-references between moved passages name the section, not a read.** "See Phase 1.75" inside the classification file refers to a section of the same file. The execution file's references to earlier decisions say to use the recorded decision. The autofix note that points at the Output Format becomes a reference to the execution file's own section.
- **An unreadable file blocks only what depends on it, and is reported with what already happened.** The entry file gains a short rule: do not rebuild the file from memory; do not treat the failed read as a failed write, as consent, or as evidence; take no new change that needs the missing text; report the file and phase, what was reviewed, each change already made by path, and what remains. A partial merge, Replace or cascade names what was completed.
- **Reads use the skill's base directory**, which the skill tool states at the top of its output.
- **About 30 KB is the result.** Keeping the guards inline costs about 5 KB over the smallest possible entry file, and the result is still half the host's cut.
- **Order after #1809.** Both edit the same `ATTRIBUTIONS.md` lines. This work starts from main after #1809 merges.

## Open Questions

### Resolved During Planning

- Can the entry file reach 20 KB? Not with the write and delete guards inline. The owner chose about 30 KB.
- Does moving Replace Flow break the no-reference-to-reference rule? Not if the contract read stays in the entry file; the moved flow names the inputs without asking for a read.
- Do any `$ARGUMENTS` lines move? No.

### Deferred to Implementation

- The final byte count after pointers, the file list and the unreadable-file rule are written.
- Whether any moved line exceeds 2,000 characters once cross-references are retargeted.
- Whether `re-read` wording is needed for a run that resumes after a consent turn with the reference text no longer in context. Decide from the fresh-reader check.

### Existing ambiguities, not changed by this plan

- What a confirmed `path:` run may write beyond the listed files and previewed retargets (a mapped successor, an instruction edit).
- Whether a run that hits a failure after earlier batches wrote should commit the partial result.
- Whether an instruction-only edit, made after the commit phase was skipped, gets its own commit decision.
- Whether focused and batch scope confirm obvious actions: lines 438–443 say apply directly, 467 and 493–498 say ask.

## Implementation Units

- [x] **Unit 1: Investigation and classification**

**Goal:** The investigation, document-set, subagent and classification text lives in one file, read before the first investigation.

**Requirements:** R2, R3, R4, R5

**Dependencies:** PR #1809 merged

**Files:**
- Create: `skills/ce-compound-refresh/references/investigate-and-classify.md`
- Modify: `skills/ce-compound-refresh/SKILL.md`

**Approach:**
- Move lines 208–244, 255–311, 314–337, 340–425 and 704–712 in their current order, with their headings repeated in the file. The file opens with one line saying when it is read.
- The Phase 1 heading keeps a pointer in the phase form. The other headings that stay say their text is in that file.
- The Phase 1.5 body (lines 247–251) stays inline under its heading.
- Retarget "Replace Flow" at 380 to name the execution phase without asking for a read.

**Patterns to follow:**
- `skills/ce-plan/SKILL.md` phase pointers; the reference-file opening line from PR #1809.

**Test scenarios:**
- Test expectation: none -- a text move with no behavior change; verified in Unit 5.

**Verification:**
- `bun scripts/content-integrity.ts` passes, and each moved sentence is found once across the skill directory.

- [x] **Unit 2: Interactive decisions**

**Goal:** The interactive question text lives in one file that autofix never reads.

**Requirements:** R2, R3, R4

**Dependencies:** Unit 1

**Files:**
- Create: `skills/ce-compound-refresh/references/interactive-decisions.md`
- Modify: `skills/ce-compound-refresh/SKILL.md`

**Approach:**
- Move lines 438–510. The Phase 3 heading and its autofix subsection (428–435) stay inline. The interactive subsection keeps a pointer that names interactive mode as the condition.
- The wait-for-reply rule already inline at line 82 stays; the moved copy at 449 moves with its section.
- Retarget "Phase 2 criteria" at 441 to say the recorded classification is used.

**Test scenarios:**
- Test expectation: none -- a text move; verified in Unit 5.

**Verification:**
- The gate passes; a by-reading walk of an autofix run meets no pointer to this file.

- [x] **Unit 3: Execution and reporting**

**Goal:** The per-action flows and the report formats live in one file, read before the first change.

**Requirements:** R2, R3, R4, R5, R7

**Dependencies:** Unit 2

**Files:**
- Create: `skills/ce-compound-refresh/references/execute-and-report.md`
- Modify: `skills/ce-compound-refresh/SKILL.md`

**Approach:**
- Move lines 513–589 and 601–652. Lifecycle Consistency (590–598) and the Output Format heading stay inline, the heading with a use sentence.
- Lines 559–563, the read of the three contract files, stay in the entry file under the Phase 4 heading, conditioned on the first approved Replace with sufficient evidence. The moved Replace Flow names those inputs as already read.
- The pointer sits under the Phase 2 heading and again under the Phase 4 heading, worded as in Key Technical Decisions: read before the first write of any kind, or before reporting a review that changed nothing. The Phase 4 copy carries the scope-authority sentence.
- Retarget 434 and 543 as described in Key Technical Decisions.

**Test scenarios:**
- Test expectation: none -- a text move; verified in Unit 5.

**Verification:**
- The gate passes; `tests/unit/compound-contract-parity.test.ts` passes; no reference file contains a backticked path to another reference file except the three contract inputs named as already read.

- [x] **Unit 4: Discoverability, the file list and the unreadable-file rule**

**Goal:** The discoverability text is in its own file, and the entry file lists all four files and says what to do when one cannot be read.

**Requirements:** R2, R3, R4, R6

**Dependencies:** Unit 3

**Files:**
- Create: `skills/ce-compound-refresh/references/discoverability.md`
- Modify: `skills/ce-compound-refresh/SKILL.md`

**Approach:**
- Move lines 715–747 except the opening paragraph and step 1 (the root-file check), which stay under the Discoverability heading with the pointer. The consent and no-autofix-edit rule (step 4c) moves with step 4: kept inline it would sit apart from the step it belongs to, and no edit can be made without the file that holds both. The heading's text says the check runs after the report on every completed review, whatever the commit phase did.
- Add a Reference Files section: one bullet per file with its read moment, opening with the sentence that the skill tool does not load them, and saying the list is an index and not a list to preload.
- Add the unreadable-file rule from Key Technical Decisions.

**Test scenarios:**
- Test expectation: none -- a text move plus one new rule; verified in Unit 5.

**Verification:**
- The gate passes; the entry file's size is recorded.

- [x] **Unit 5: Records and verification**

**Goal:** The inventory and docs are right, and the move is shown to lose nothing and to be followed.

**Requirements:** R1, R2, R4, R7, R8

**Dependencies:** Unit 4

**Files:**
- Modify: `ATTRIBUTIONS.md`
- Modify: `HARNESSES.md`
- Modify: `docs/src/content/docs/guides/architecture.mdx`

**Approach:**
- `ATTRIBUTIONS.md`: this skill's file count and the three totals.
- `HARNESSES.md` and the architecture guide: this skill no longer exceeds the host limit; state its measured size.
- Sentence comparison, base against tip, with a throwaway script: every sentence of the old entry file appears once in the new skill directory; list and account for each difference.
- Sizes from the skill tool's own output builder: first load, and whole-run totals for an interactive focused run, an autofix batch run and a confirmed `path:` run. These show what Systematic returns, not what the model receives.
- A by-reading walk of each route: the trigger, the read, the first action after it, and every stop.
- A fresh-reader retrieval check on two model families against the original text. Situations: `path:` with `mode:autofix`; a `path:` preview and a decline; a scope miss; an all-Keep run with and without a stale marker; a mixed run with Update, Consolidate, Replace and Delete across two batches; insufficient Replace evidence; a broad run waiting at triage; a commit skipped and a git failure; a refused read of the execution file after an earlier write; discoverability with no root `AGENTS.md`. For each, the reader names the files it would read, when, and its next action.
- One live autofix run from the branch build, in the Docker harness used for #1809, in a scratch repository with a few stale learnings. It needs the owner's approval and a cost ceiling when it is reached. Check the read order, that only needed files were read, and that the report lists the real changes. From the captured model requests, confirm the whole entry file and each reference read arrived uncut, and record the host version and the tool route exercised. Hosts and routes not run are listed as untested.

**Test scenarios:**
- Test expectation: none -- documentation and verification. No wording test is added.

**Verification:**
- `bun run surfaces:affected --run`, `bun run surfaces:drift`, `bun scripts/content-integrity.ts`, lint and the named unit tests pass; the fast tier passes once; the Claude Code build and the npm pack contain the four new files.

## System-Wide Impact

- **Interaction graph:** `ce:compound` and `ce:connect` name this skill and pass arguments; neither refers to a heading or quotes its text. The helper prints `/ce:compound-refresh path:…`; the `path:` section it mirrors does not move.
- **Error propagation:** a refused or failed reference read is new. It is handled by the unreadable-file rule and cannot be made to print anything on a host that ends the run on a denial.
- **State lifecycle risks:** a read that fails after earlier writes. The report format is loaded before the first write, which leaves two later reads: the discoverability file, which changes nothing without consent, and the three contract files at the first approved Replace, where a failed read blocks that Replace only.
- **API surface parity:** the slash-command route delivers the entry file as a prompt with no file list; the base directory line is still at the top.
- **Integration coverage:** the live run is the only check of read order on a real host.
- **Unchanged invariants:** arguments, modes, the refusal line, the preview stop, the lifecycle rules, the report shapes, the commit defaults, and the three contract files.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A model skips or delays a pointer and classifies or executes without its rules | Reads are placed before the first action that needs them; the fresh-reader check and the live run test it on two model families |
| A sentence is lost or duplicated | Sentence comparison with every difference accounted for |
| An unattended run from another repository is refused a reference read | The skill-directory read allow covers absolute reads on OpenCode v2; the unreadable-file rule covers the rest. Not exercised under an ask rule in the #1809 run; stated as untested |
| A long run acts many steps after reading its rules | The fresh-reader check includes a two-batch mixed run; lifecycle rules stay inline at the point of change |
| The entry file's new sentences change behavior | They are limited to pointers, use sentences under headings whose text moved, the file list, the unreadable-file rule, the restated scope sentence, the Discoverability heading's sentence on when the check runs, and the condition on the contract read. Each is reviewed line by line in the comparison |
| Conflict with #1809 in `ATTRIBUTIONS.md` | Start after it merges |
| A pointer to a file that does not exist | Declined — covered by `scripts/content-integrity.ts` |
| A limit on a skill's file count or directory depth | Declined — not established at the current pin |

## Documentation / Operational Notes

- `refactor(skills)`: no release of its own.
- The PR description states first-load and whole-run sizes, and the live run's result.

## Verification Results

- **Sentence comparison against main:** no moved line lost, order kept in every file.
- **Fresh-reader check (Claude and GPT-6.3 Astra, 15 situations, with the original text as control):** each reader read the right file at the right moment and none on the early-stop routes. With the execution file refused after two edits, both stopped and reported.
- **Live run (OpenCode 2.6.4, Sonnet 5.5 high, autofix over five fixture learnings, 77 s, 16 requests, USD 0.52):** the entry file arrived whole at 30,854 bytes with its wrapper. Each reference file was read by absolute path and arrived whole: the investigation file before the first learning was read, the execution file before the first edit, the three contract files before the replacement writer was dispatched. The interactive file was not read. Nothing outside `docs/solutions/` changed. All five learnings came out as intended. The discoverability file was read after the last action and before the report was printed, because the autofix report carries the recommendation line; the pointer now says "after every action has been carried out".
- **Not run:** a live run with a read denied; an interactive live run; a host other than OpenCode v2.
- **Review:** a deletion is now named in the execution-file gate, and an unreadable interactive file in interactive mode blocks any change the user would have been asked about.

## Sources & References

- Related code: `skills/ce-compound-refresh/SKILL.md`, `src/lib/skill-resolver.ts`, `scripts/content-integrity.ts`
- Related past work: `docs/plans/2026-09-25-001-feat-opencode-skill-delivery-completeness-plan.md`, recorded completed. It delivers long skills whole on OpenCode; this shortens one so it does not depend on that.
- Related past work: `docs/plans/2026-11-06-001-feat-cross-project-connections-plan.md`, recorded completed. It created the `path:` hand-off this plan must leave working.
- Related PRs/issues: #1809
