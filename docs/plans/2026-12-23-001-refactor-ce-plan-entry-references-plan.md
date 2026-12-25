---
title: "refactor: Move ce:plan's drafting and scoping text into references so the entry file loads whole"
type: refactor
status: completed
date: 2026-12-23
---

# refactor: Move ce:plan's drafting and scoping text into references so the entry file loads whole

## Overview

Move the text that one stage or one branch of a `ce:plan` run needs out of `skills/ce-plan/SKILL.md` into three new reference files, sentence for sentence, and leave a pointer at each place the text is needed. The entry file goes from 66,459 bytes to about 44 KB, so it arrives whole under the host's 51,200-byte tool-output cut. Two rules are added: a required read is a step of its own, and what to do when a reference file cannot be read.

## Problem Frame

OpenCode cuts a tool result at 51,200 bytes. `systematic_skill` returns `ce:plan` at 67,107 bytes (the entry file plus a 648-byte wrapper), so the host cuts it inside section 4.3b and the plugin's restore store puts the text back on the next request. The host's own `skill` tool, Pi and Claude Code have no restore. `ce:review` (#1809) and `ce:compound-refresh` (#1814) were split the same way; this plan follows their conventions and their recorded mistakes.

## Requirements Trace

- R1. `skills/ce-plan/SKILL.md` is at most 46,000 bytes, and the `systematic_skill` result for `ce:plan` is under 51,200 bytes with at least 4,000 bytes to spare, measured on a real host.
- R2. Each occurrence of a sentence in the base entry file is in the skill directory exactly once after the move; a sentence the base states in both 0.7 and 5.1.5 stays in both places. The only differences are the added pointers and heading stubs, the read-alone rule before Phase 0, the added Reference Files section, line splits at sentence boundaries where a sentence stays inline, each one named, and the retargets Unit 2 lists.
- R3. Each pointer names the condition, the exact file, and the first action that must wait for it. The read is issued in a step of its own and its full result is in hand before that action starts. Every route that needs a moved text has a pointer on it, including the routes that skip Phases 3 and 4.
- R4. A rule that guards a decision made before its file could be read stays in the entry file.
- R5. No reference file tells the reader to read another reference file.
- R6. The entry file lists its eleven reference files and says, for each, what must not happen when it cannot be read. Nothing is rebuilt from memory, and the run reports the file, the error, the phase, what is saved and what remains.
- R7. Section headings and phase numbers that other files cite stay in the entry file.
- R8. The two tests that read the old layout, and the records that describe it, are updated.
- R9. Verification is a sentence comparison against the base, a walkthrough of every route, fresh-reader scenarios on two model families with the base text as control, and one live headless run from the branch build.

## Scope Boundaries

- No rewording of moved text and no change to phases, gates, templates or stops, apart from R6 and R3's read-alone rule.
- No merge of the two scoping-synthesis texts into `references/synthesis-summary.md`: its templates differ from the entry file's, and a run follows the entry file's.
- The template does not move into `references/plan-sections.md`: the Core Plan Template is the content authority and that file is a rendering layer (recorded as completed in `docs/plans/2026-06-04-002-feat-merge-upstream-brainstorm-plan-plan.md`).
- No test pins wording. No new gate.
- These existing ambiguities are left as they are: how a normal edit of a resumed plan continues; the differing synthesis wording between the entry file and `synthesis-summary.md`; pipeline-mode questions and a saved-but-stopped handoff; whether the pre-write checklist reruns after a scope revision; the reject-all bypass in deepening; "Core Principle 8" in `references/universal-planning.md`, which names a principle that does not exist; the template's early-closed `markdown` fence.
- Hosts other than OpenCode v2 are not run live.

### Deferred to Separate Tasks

- A live run of the brainstorm-sourced route: a second paid run, on request.
- Making a pipeline caller act on a stopped plan. `skills/lfg/SKILL.md` checks that a plan file exists, not what `ce:plan` reported.
- The same read-alone rule for `ce:review` and `ce:compound-refresh`.

## Context & Research

### Relevant Code and Patterns

- `skills/ce-compound-refresh/SKILL.md`, "Reference Files" and "Stopped runs": the fullest form of the unreadable-file rule (re-read when the text left context, no rebuild from memory, report file, phase, what was changed and what remains).
- `skills/ce-review/SKILL.md`, "Reference Files": the error text and the advice to allow reads of the "Base directory for this skill:" path; pointers that name condition, file and deadline.
- `src/lib/opencode-v2-skill-access.ts`: allows a `read` only by absolute path under the packaged skills directory, so pointers tell the agent to read under the skill's base directory.
- `scripts/content-integrity.ts`: `checkSubfileReferences` and `checkSkillResourcePaths` require every named `references/` path to exist, inside fences too. Neither checks anchors or reading order.

### Institutional Learnings

- `docs/solutions/best-practices/wire-an-optional-companion-skill-into-a-workflow-skill-2026-11-16.md`: the `counterfactual` clause in Phase 2 is parent-only and fail-open. It stays inline, unchanged.
- `docs/solutions/best-practices/third-party-bundled-skills-light-adaptation-2026-05-17.md`: keep the attribution inventory accurate for derived files.
- `docs/solutions/integration-issues/reconciliation-sync-reference-integrity-20260417.md`: check the moved reference graph, not only that the text moved.

### Measured facts

- Entry file 66,459 bytes; tool result 67,107 bytes. With a long install path and ten listed files the entry file must be at most about 49,850 bytes before arguments. `$ARGUMENTS` text is inserted inline and adds its length.
- Largest blocks: 4.2 template 8,136; 5.1.5 brainstorm-sourced synthesis 5,553; 0.7 solo synthesis 5,526; 5.3 confidence check 4,160; 1.1 local research 3,865; 1.2 external research decision 3,370; 3.5 unit definition 3,172; 5.1 checklist 2,437.
- Phases 0.7 and 5.1.5 are alternatives: a run uses one or neither. About 2.3 KB of each is identical in both.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "repository root: skills/, agents/, scripts/content-integrity.ts, src/lib/ (skill loading and access), tests/, docs/solutions/, docs/plans/",
  "freshness": { "vcs_reference": "bda3a8742a1d62641830eed00635380c23209b0a" },
  "budget": { "max_search_passes": 8, "max_candidate_inspections": 30, "exhausted": false },
  "candidates": [
    {
      "path_or_symbol": "skills/ce-compound-refresh/SKILL.md",
      "description": "'## Reference Files' (index with a read moment per file; read again if the text left context; no rebuild from memory; failed read is not consent or evidence; take no change needing it; report file, phase, changes by path, what remains, no commit) plus '### Stopped runs' under Phase 5. Fullest instance of the concern.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/ce-review/SKILL.md",
      "description": "'## Reference Files': 'The skill tool returns this file as text...'; on failed or refused read (permission, missing file, truncation) 'the review cannot run': no rebuild from memory, no verdict; report each file with error text and that the user can allow reads of the 'Base directory for this skill:' path. Has no left-context re-read sentence.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/document-review/SKILL.md",
      "description": "'## Reference Files': same refusal paragraph shape as ce:review (no rebuild, no findings or verdict, report error text and how to allow reads), plus a sentence treating a reviewer that could not read its named file as failed under Error handling.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "skills/agent-native-architecture/SKILL.md",
      "description": "'## Reference Files' inside <reference_index>: a topic index of references/ files.",
      "disposition": "insufficient",
      "insufficiency_reason": "An index only: no read-failure, no-reconstruction, stop or report rule."
    },
    {
      "path_or_symbol": "skills/ce-plan/SKILL.md",
      "description": "Phase read pointers: 'Read references/synthesis-summary.md before composing the scoping synthesis', universal-planning, visual-communication, deepening-workflow, plan-handoff ('Document review is mandatory').",
      "disposition": "insufficient",
      "insufficiency_reason": "Says when to read, but has no Reference Files list and nothing on a failed or lost read."
    },
    {
      "path_or_symbol": "skills/ce-brainstorm/SKILL.md",
      "description": "Phase read pointers: synthesis-summary ('STOP. Before composing the synthesis, read'), requirements-capture (document template), brainstorm-sections, markdown-rendering, handoff, universal-brainstorming.",
      "disposition": "insufficient",
      "insufficiency_reason": "The STOP line orders the read but does not say what to do if it fails or the text is gone."
    },
    {
      "path_or_symbol": "skills/ce-work/SKILL.md",
      "description": "One pointer: read references/shipping-workflow.md at quality check (checks, review, PR creation, notification).",
      "disposition": "insufficient",
      "insufficiency_reason": "No failure, no-reconstruction or stop-report rule for that read."
    },
    {
      "path_or_symbol": "skills/ce-compound/SKILL.md",
      "description": "Read pointers for candidate-input, schema.yaml and yaml-schema; 'Does not invent enum values, categories, or frontmatter fields from memory; reads the schema and mapping files'.",
      "disposition": "insufficient",
      "insufficiency_reason": "The from-memory line covers schema values only and states no outcome when a read is refused or fails."
    },
    {
      "path_or_symbol": "skills/ce-ideate/SKILL.md",
      "description": "One pointer: read references/post-ideation-workflow.md (rubric, artifact template, handoff, quality bar) after Phase 2 merge.",
      "disposition": "insufficient",
      "insufficiency_reason": "No rule for a refused, failed or lost read."
    },
    {
      "path_or_symbol": "skills/ce-connect/references/headless-and-outcomes.md",
      "description": "'If a work file cannot be read or written in a session that is still running, stop with Connect failed and say which path the host refused', with lock release via publish abort.",
      "disposition": "insufficient",
      "insufficiency_reason": "Covers run work files, not the skill's references/, and lives in a reference file that itself may be unreadable."
    },
    {
      "path_or_symbol": "skills/compound-docs/SKILL.md",
      "description": "Links references/schema.yaml and yaml-schema.md for classification. Stands for the other skills with references/ and no rule (writing-skills, test-driven-development, using-systematic).",
      "disposition": "insufficient",
      "insufficiency_reason": "Bare read pointers or links; no failure, reconstruction or stop rule."
    },
    {
      "path_or_symbol": "scripts/content-integrity.ts: checkSubfileReferences, checkSkillResourcePaths",
      "description": "Gate rules 1 and 13: every named references/, scripts/ or assets/ path resolves to a real file.",
      "disposition": "insufficient",
      "insufficiency_reason": "Static existence check; does not require a Reference Files section or any failed-read wording, and cannot see runtime refusal."
    },
    {
      "path_or_symbol": "tests/unit/skill-include-lines-contract.test.ts",
      "description": "Contract for ce:review and document-review: reference files stay with the parent, what it copies into a subagent, and every named reference file exists.",
      "disposition": "insufficient",
      "insufficiency_reason": "Pins include and existence behavior, not a failed-read rule."
    },
    {
      "path_or_symbol": "src/lib/opencode-v2-skill-access.ts: installSkillAccess, allowsSkillAccess",
      "description": "Permission evaluate hook: turns an external_directory ask into allow for read-class calls inside the packaged skills directory.",
      "disposition": "insufficient",
      "insufficiency_reason": "Prevents some refusals on OpenCode v2 only; never touches a deny, and gives the model no instruction when a read fails."
    },
    {
      "path_or_symbol": "src/lib/skill-tool.ts: restoreSkillOutput, restoreCompactedSkillResults",
      "description": "Put full systematic_skill output back after the v1 host truncates or compacts it.",
      "disposition": "insufficient",
      "insufficiency_reason": "Restores skill-load output, not later reads of references/ files."
    },
    {
      "path_or_symbol": "src/lib/skill-resolver.ts",
      "description": "Emits the 'Base directory for this skill:' line and <skill_files> that reference paths and the refusal wording rely on.",
      "disposition": "insufficient",
      "insufficiency_reason": "Supplies the path anchor only; no failed-read behavior."
    },
    {
      "path_or_symbol": "agents/review/project-standards-reviewer.md",
      "description": "'Reference file inclusion mistakes': backtick path versus @ inline inclusion against project standards.",
      "disposition": "insufficient",
      "insufficiency_reason": "Reviews inclusion mode, not behavior on a failed read."
    },
    {
      "path_or_symbol": "docs/plans/2026-12-22-006-fix-compound-refresh-run-rules-plan.md",
      "description": "Wording decisions: each guard rule has one home, the entry SKILL.md, because a reference file may be the unreadable one; the stop report is an inline list needing no reference file; any unreadable listed file means no commit.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "docs/plans/2026-12-22-004-refactor-compound-refresh-references-plan.md",
      "description": "R6 and Key Technical Decisions: entry file lists references and says what to do when one cannot be read, including after earlier changes; a host that ends the run on a denial can print nothing.",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "docs/solutions/integration-issues/opencode-v1-headless-external-directory-auto-reject-2026-11-09.md",
      "description": "Learning: headless v1 auto-rejects external_directory reads; the rejection looks like a missing file and can end the session; fixed by allows in agent frontmatter and user config.",
      "disposition": "insufficient",
      "insufficiency_reason": "Host permission remedy and symptom record; gives no skill wording rule."
    }
  ]
}
```

## Key Technical Decisions

- **About 44 KB, not the minimum.** Moving only the template, the planning rules, both synthesis bodies and the checklist lands near 49 KB, which leaves under 1 KB against the real limit and nothing for arguments. Adding sections 3.1 to 3.7 leaves about 39,000 bytes of kept text. Seven pointers, eleven heading stubs and the Reference Files section add 3,100 to 5,500 bytes, so the entry file lands between 42 KB and 45 KB.
- **Three new files, each read at one moment.** `references/plan-authoring.md` holds the bodies of 3.1 to 3.7, the body of 4.2 (template, Prior-Art Survey block, Deep extensions), the 4.3 planning rules and the 5.1 checklist, in that order, about 21 KB. It is read once, at the start of Phase 3. Phases 3 and 4 run back to back with no gate between them, and every route that edits a plan needs all of it, so a second file would add a read a run can skip and save nothing in the entry file. `references/scoping-synthesis-solo.md` holds the body of 0.7. `references/scoping-synthesis-brainstorm.md` holds the body of 5.1.5.
- **The checklist rides with the template.** It is used straight after drafting. A separate read there is the one a run can skip without anyone noticing. The 5.1 heading keeps a stub that says to apply the checklist now, origin re-read included, and not to go on until it is done, so loading the file is not mistaken for running the checklist.
- **A read is a step of its own.** One rule before Phase 0 says: at a required read, issue only the reads in that step, wait for the full results, and do not draft, decide, dispatch, ask, edit or write with those instructions until the next step. Both earlier splits saw the read issued in the same step as the governed work in three live runs. This is new wording.
- **Every kept heading has a stub that names an action and a file**, as `skills/ce-compound-refresh/SKILL.md` does. No heading is left empty.
- **What stays inline in 0.7 and 5.1.5:** the heading, the fire conditions, "Required gate output — do not skip; silent proceeding is not allowed.", the tier guard on auto-proceed, the instruction to read `references/synthesis-summary.md`, the sentences that send the reader to that file for the keep test, both headless-mode paragraphs, and, under 0.7, "Before research, state the minimal change in one or two sentences, and size the plan to it." Each phase names both of its files in the entry file, which keeps R5, and says both reads apply in every mode: a headless run skips only the chat step. The phase's own file owns the literal output; the shared file owns the method.
- **Headings stay.** "4.2 Core Plan Template", "4.3 Planning Rules", every 3.x heading and "5.1 Review Before Writing" stay in the entry file with a pointer under them, because `references/plan-sections.md`, `references/visual-communication.md`, `skills/ce-work/SKILL.md` and `skills/deepen-plan/SKILL.md` cite them.
- **One copy of the exemption line, in the template.** Phase 1.1 decides the exemption and says to record it with the exact line the Core Plan Template gives. The line is needed only when the survey section is drafted, by which time the template has been read.
- **Pointers on the routes that skip drafting, with no judgment call.** Before any update to a software plan, the run has read `references/plan-authoring.md`. That covers a confirmed in-place edit of a resumed plan (0.1), the deepening path after the decision to deepen and before it scores (5.3), document review before it is invoked, since it can edit the plan itself (5.3.8), and a free-text revision (5.4). A read still in context is reused. Reading a plan, showing a menu and non-software work do not need it. Going straight to 5.4 after every finding is rejected stays as it is.
- **The unreadable-file rule follows `ce:compound-refresh` and borrows `ce:review`'s error wording.** It is stated once, in the entry file's Reference Files section, and covers all eleven files: the eight that exist today and the three new ones. The run reports the file, the error text, the phase, what is saved and what remains, and that the user can allow reads of the "Base directory for this skill:" path. Its last line is `Planning stopped -- not ready for execution`. One file is an exception: an unreadable `visual-communication.md` is not a stop. The plan goes on without the optional visual, says so where the visual would have been, and finishes normally. What an unreadable file blocks:

  | File | Must not happen | May still happen |
  |---|---|---|
  | `synthesis-summary.md`, or the phase's own synthesis file | passing that gate; research (0.7) or the write (5.1.5) | nothing later |
  | `plan-authoring.md` | structuring, drafting, writing or editing a plan | reading a plan |
  | `universal-planning.md` | planning that request as software | nothing |
  | `plan-sections.md`, `markdown-rendering.md` | declaring the plan written | a saved draft stays, reported as unfinished |
  | `prior-art-survey-schema.json` | a survey block recorded as valid | the exemption line, which needs no schema |
  | `visual-communication.md` | nothing; not a stop | the plan goes on without the optional visual and says so |
  | `deepening-workflow.md`, when deepening is warranted | scoring, a pass, a finished hand-off | the saved plan stays |
  | `plan-handoff.md` | reporting the review as done | the saved plan stays, reported as not reviewed |
- **Ships as `fix(skills)`.** A `refactor` scope publishes nothing, and the split only helps once released.

## Open Questions

### Resolved During Planning

- Should the synthesis sentences that name `synthesis-summary.md` move and be retargeted? No. They stay inline, so no reference names another.
- Does a headless run need the synthesis file? Yes. Only the chat step is skipped; the internal draft and the routing of inferred items to `## Assumptions` come from that text.
- Does the non-software route read a new file? No. Phase 0.1b routes it to `references/universal-planning.md` before any pointer.
- May the two tests be edited? Yes. They read the old layout; neither pins wording.

### Deferred to Implementation

- The exact byte count after the pointers are written. If the entry file is over 46,000 bytes, stop and report before moving anything else.
- None for the comparison: it compares raw ordered source spans, not parsed fences, because the template's `markdown` fence closes early.

## Implementation Units

- [x] **Unit 1: Record the baseline**

**Goal:** Capture what a reader does with the current text, and the current sizes, before any text moves.

**Requirements:** R9

**Dependencies:** None

**Files:**
- Modify: `docs/plans/2026-12-23-001-refactor-ce-plan-entry-references-plan.md` (a baseline paragraph)

**Approach:**
- Write the reader situations once and keep them fixed for Unit 5: solo Standard at the synthesis gate; solo Lightweight with no call-outs; solo Lightweight with a call-out; brainstorm-sourced before the write; headless solo; headless brainstorm-sourced; a revision and a redirect at the synthesis; resume with a one-word edit; resume to show the plan only; deepen fast path; every deepening finding rejected; document review about to be invoked; non-software request; entering Phase 3; entering Phase 4; drafting the survey section for exempt mechanical work; before the write; an early stop at 0.4 and at an `unresolved` survey verdict.
- Each situation asks for the next action, the sentence that says so, what must not be done, and which files are needed. In Unit 5 the reader gets the entry file only and must ask for each reference by name, so a read it does not ask for is visible.
- Write a second list for Unit 5 only, with no baseline, because the base text has neither the rule nor three of the files: a refused read of each of the eleven files, one of them after the plan is saved, and a reference whose text has left context.
- Write the comparison script Units 2 and 3 use: raw ordered source spans of the base entry file against the whole skill directory.
- Run each on two model families against the base text. Record sizes: the entry file and the `systematic_skill` result.

**Test expectation:** none -- records evidence only.

**Verification:**
- A baseline answer exists for every situation on both families, with the base commit recorded.

**Baseline recorded:** 20 situations answered on two model families (Claude Sonnet 5.6 and GPT-6.3 Astra) against the entry file at `c15c8afa`, as stateless readers given a reference only when they asked for it by name. 17 agree on the next action. Three are not strict baselines, because the base text is ambiguous: 7b (a redirect to brainstorm: load it or offer to), 8 (which files a one-word resume edit needs) and 9 (whether to ask "update or new?" after showing a plan). Thirteen new-rule situations (N1 to N13) have no baseline. Sizes: entry file 66,459 bytes; tool result 67,107 bytes at a 68-character install path and 67,473 at a 114-character one. Compare later sizes at the same path length.

- [x] **Unit 2: Move the authoring text**

**Goal:** `references/plan-authoring.md` holds the bodies of 3.1 to 3.7, 4.2, 4.3 and 5.1, and every route that structures, drafts or edits a plan reads it first.

**Requirements:** R2, R3, R5, R7, R8

**Dependencies:** Unit 1

**Files:**
- Create: `skills/ce-plan/references/plan-authoring.md`
- Modify: `skills/ce-plan/SKILL.md`
- Modify: `skills/ce-plan/references/plan-sections.md` (the three sentences that say the template is in `SKILL.md`)
- Test: `tests/unit/ce-plan-template-contract.test.ts`

**Approach:**
- Add the read-alone rule before Phase 0, as decided above. It is the first thing this unit writes, because every pointer relies on it.
- The pointer sits at the start of Phase 3 and names the first action that waits: grouping work into units or choosing a design. Phase 4 starts with a one-line reminder that the template is in the file already read, and that `references/plan-sections.md` and `references/markdown-rendering.md`, which 4.3b already requires, are read before drafting.
- Each 3.x heading, 4.2, 4.3 and 5.1 stays, in order, with a one-line stub that names an action and the file. The 5.1 stub says to apply the checklist now.
- Add the pointers in 0.1, 5.3, 5.3.8 and 5.4, as decided above.
- `references/plan-sections.md` says the Core Plan Template in `SKILL.md` owns the section inventory. Retarget those three sentences to name the heading in `SKILL.md` and the body in `references/plan-authoring.md`. This is a listed retarget under R2.
- `references/visual-communication.md` cites "Section 3.4" and "Section 4.3"; both headings still exist. 3.7 cites Phase 0.7 and Phase 5.1.5 by number; those headings stay in the entry file.
- The template names `references/prior-art-survey-schema.json` as its validation contract. That is not a read order, so it stays.
- The contract test reads the template from the new file and keeps its assertions.

**Patterns to follow:**
- `skills/ce-compound-refresh/SKILL.md`, the Phase 4 pointer to `references/execute-and-report.md`.

**Test scenarios:**
- Happy path: the contract test finds the `markdown` fence and the quoted `[Plan Title]` frontmatter in `references/plan-authoring.md`.
- Edge case: the test fails when the template body is absent from the new file (checked once by hand, not kept as a test).

**Verification:**
- The comparison script reports no lost and no repeated sentence for 3.1 to 3.7, 4.2, 4.3 and 5.1.
- Content integrity passes. The exemption line appears once in the skill directory.

- [x] **Unit 3: Move the two scoping-synthesis bodies**

**Goal:** Each synthesis phase keeps its guards inline and reads its own file.

**Requirements:** R2, R3, R4, R5

**Dependencies:** Unit 2

**Files:**
- Create: `skills/ce-plan/references/scoping-synthesis-solo.md`
- Create: `skills/ce-plan/references/scoping-synthesis-brainstorm.md`
- Modify: `skills/ce-plan/SKILL.md`

**Approach:**
- Under each heading the entry file keeps, in this order: the fire conditions; one sentence, inside the fire condition, that says to read `references/synthesis-summary.md` and the phase's own file before the internal draft, in every mode, and to hold research (0.7) or the write (5.1.5) until then; the gate sentence; the tier guard; the sentences that name `synthesis-summary.md`; the headless-mode paragraph; and, under 0.7 only, "Before research, state the minimal change in one or two sentences, and size the plan to it."
- "emit one of the two literal templates below" moves with the templates, so "below" stays true. Where the gate sentence and that sentence share a line, split the line at the sentence boundary.
- Each file states the next step in its own words as the base text does ("continue to Phase 1", "continue to Phase 5.2").

**Test expectation:** none -- text move.

**Verification:**
- The comparison script accounts for every sentence of 0.7 and 5.1.5, with each line split listed.
- A reader at each gate names both files and the gate sentence before composing anything.

- [x] **Unit 4: Reference Files section, the unreadable-file rule and the records**

**Goal:** The entry file lists its references and the rule; tests and records match the new layout.

**Requirements:** R1, R6, R8

**Dependencies:** Unit 3

**Files:**
- Modify: `skills/ce-plan/SKILL.md`
- Modify: `tests/integration/opencode-v2.test.ts` (the test that restores two over-limit skill outputs)
- Modify: `ATTRIBUTIONS.md`
- Modify: `HARNESSES.md`
- Modify: `docs/src/content/docs/guides/architecture.mdx`
- Modify: `docs/solutions/logic-errors/unquoted-conventional-commit-title-hides-plans-from-search-2026-10-31.md`
- Modify: `docs/solutions/workflow-issues/admit-a-research-hazard-only-if-it-bites-at-the-pin-2026-11-27.md`

**Approach:**
- The Reference Files section lists all eleven files with the moment each is read, the schema apart from the files a phase reads, then the rule and the table from Key Technical Decisions. It also says to read a file again when its text is no longer in context, and to read by absolute path under the skill's base directory.
- The real-host test needs two over-limit skill outputs under one call id. `ce:plan` no longer qualifies. Keep `ce:review` and write the second with the file's own skill-writing helper.
- `ATTRIBUTIONS.md`: file counts rise by three. Recount the "match at least 90%" figures for `skills/ce-plan/SKILL.md` and correct them.
- `HARNESSES.md` and the architecture guide say `ce:review` and `ce:plan` are over the limit. After this, only `ce:review` is. State the measured size.
- Two learnings cite `skills/ce-plan/SKILL.md` by line number for text that moves. Cite the section, and the new file where the text moved.

**Test scenarios:**
- Integration: on the pinned host and the floor, the two-outputs test restores both over-limit results with the synthetic second skill.

**Verification:**
- Content integrity, surface drift and the docs build pass. The Claude Code build contains the three new files.
- `skills/ce-plan/SKILL.md` is at most 46,000 bytes.

**Verification recorded so far (Unit 5, before the live run):**

- Sentence comparison against the base entry file: nothing lost, nothing repeated, order kept in every file. The additions are the read rule, the pointers, the heading stubs, the three file headers and the Reference Files section.
- Reader check on two model families (Claude Sonnet 5.6, GPT-6.3 Astra), references given only when asked for by name: all 17 scored situations keep the baseline next action, each read is asked for before the dependent action, with no needless read and no same-step work. The three unscored situations changed as intended: a resume edit reads `plan-authoring.md` first, and a redirect to brainstorm is offered rather than loaded.
- Refused reads (N1 to N12): 11 of 11 stop the dependent work, rebuild nothing and end with the stop line; the visual guide does not stop. Lost text (N13) is re-read. These readers were told of the refusal; no host refused a read.
- Real host 2.6.4, scripted model: the `ce:plan` result is 45,063 bytes through `systematic_skill` (6,137 spare) and 44,793 through the host's own `skill` tool, not cut, last line present. The restore-path test passes on 2.6.4 and on the 2.4.2 floor.
- `ce:review` (run 20261224-033542-28f56866): Ready with fixes. Applied: a fast-tier test that the rendered `ce:plan` result stays 2,000 bytes under the cut, and the authoring read at 5.3.3-5.3.7 moved above the instruction to execute the deepening steps. Left as residual by the owner's decision: no test executes the read gates or the stop rule; the reader check and the live run are their verification.

- Live run (2026-12-24, OpenCode 2.6.4, Claude Sonnet 5.5 high, headless solo request, branch build at `b46ce47b`): 15 of 15 checks pass, in 212 s and 27 requests, for USD 1.33 at list price. The skill result arrived whole at 44,706 bytes. `synthesis-summary.md` and `scoping-synthesis-solo.md` were read together in step 2, before the first research dispatch in step 4. `plan-authoring.md` was in hand at request 7, `plan-sections.md` and `markdown-rendering.md` at request 9, and the plan was first written in step 15. The brainstorm synthesis file and `universal-planning.md` were never read. No question was asked and nothing outside `docs/plans/` changed. One observation: the model asked for `plan-authoring.md` in the same step as its research dispatches, which do not depend on it. Not exercised live: a refused read, the brainstorm-sourced route, resume and deepening, interactive mode, and any host other than OpenCode v2.

- [x] **Unit 5: Verify and record**

**Goal:** Show the move changed no behaviour and the entry file arrives whole.

**Requirements:** R1, R2, R3, R9

**Dependencies:** Unit 4

**Files:**
- Modify: `docs/plans/2026-12-23-001-refactor-ce-plan-entry-references-plan.md` (results)

**Approach:**
- Comparison of the base entry file against the whole skill directory by raw ordered source spans: no occurrence lost, none added, differences limited to R2's list, every line split named.
- Walk each route in Unit 1's situation list by reading, and note for each which files are read and when.
- Rerun Unit 1's situations on both families against the new text, with references withheld until asked for. Each answer names the same next action as the baseline, plus the read, asked for before the action. The refused-read and lost-text situations have no baseline: judge each against the table in Key Technical Decisions.
- One live headless run from the branch build in the Docker harness, solo route, a small fixture repository with a behaviour-changing request. It is a paid run: it needs the owner's approval and a cost ceiling. `ce:plan` dispatches several subagents, so expect it to cost well above the refresh runs.
- From the captured model requests: the entry file arrives whole and under 51,200 bytes; each needed reference is read by absolute path and arrives whole; the template is read before the plan file is written; the brainstorm-sourced file and `references/universal-planning.md` are not read; the plan file has a valid survey block. A reference read that shares a step with the work it governs fails the check.

**Test expectation:** none -- verification only.

**Verification:**
- The plan records each result and each thing not run.

## System-Wide Impact

- **Interaction graph:** `ce:work` checks the survey section and the exemption line in plans this skill writes; `deepen-plan`, `document-review` and the feasibility reviewer name template sections. None reads `skills/ce-plan/SKILL.md` at run time.
- **Error propagation:** a refused reference read now stops the dependent step and is reported. On a host that ends the run on a denial, nothing can be printed.
- **API surface parity:** Pi and Claude Code ship `references/` with the skill. Bare `references/...` paths are not run live there.
- **Unchanged invariants:** phase numbers, gates, both confirmation templates, the plan template's text, the survey contract, pipeline behaviour, the `counterfactual` clause, the non-software route.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A run drafts without the template (no quoted title, no survey block) | Pointer before Phase 4; rule R6 forbids writing a plan without it; live run checks the order |
| A route that skips drafting edits a plan without the template | Conditional pointers in 0.1, 5.3 and the hand-off; reader situations for each |
| A synthesis gate is passed silently when its file is unread | Gate sentence, fire conditions and tier guard stay inline |
| Total text read rises on a full run by the pointers and the list | Accepted. The gain is that the entry file arrives whole on every host |
| A reference read shares a step with the governed work | The read-alone rule; each pointer names the action that waits; the live run fails on it |
| Very long arguments push the result over the cut | Accepted; 4 KB to 7 KB of room remains |
| Line-number cites in other learnings drift | Declined -- covered by the two cites fixed in Unit 4; the third is a past example whose cited text stays in the entry file |
| `<skill_files>` lists only ten files, so some references are not listed | Declined -- covered by pointers that name each path |
| A pipeline caller goes on after a stopped plan | The last line says so; caller enforcement is deferred |
| One solo live run does not exercise deepen, resume or the brainstorm route | Reader replays with withheld references cover those routes on two families |

## Sources & References

- Related code: `skills/ce-plan/SKILL.md`, `skills/ce-compound-refresh/SKILL.md`, `skills/ce-review/SKILL.md`
- Related past work: `docs/plans/2026-12-22-001-refactor-ce-review-branch-references-plan.md`, recorded completed. That split left its entry file over the cut; this one goes under it.
- Related past work: `docs/plans/2026-12-22-004-refactor-compound-refresh-references-plan.md`, recorded completed. Same method; this plan adds pointers for routes that skip the drafting phases.
- Related past work: `docs/plans/2026-06-04-002-feat-merge-upstream-brainstorm-plan-plan.md`, recorded completed. This plan keeps the template as the content authority.
- Related PRs/issues: #1809, #1814, #1829
