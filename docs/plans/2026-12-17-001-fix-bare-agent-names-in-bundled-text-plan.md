---
title: "fix: Name agents by bare stem in bundled text"
type: fix
status: active
date: 2026-12-17
---

# fix: Name agents by bare stem in bundled text

## Overview

Bundled skill and agent text names agents as `systematic:<category>:<name>`. No OpenCode dispatch path resolves that form: the v1 `task` tool, the v2 `subagent` tool and Code Mode `agent()` all take the bare filename stem. A reader that follows the text literally gets `Unknown agent`. This plan rewrites every reference to the bare stem and makes the fixes other hosts need.

---

## Problem Frame

The orchestrator receives a bootstrap rule that translates the qualified form to the bare stem, and it never misnames an agent: 0 of 3,478 `subagent` calls in 14 days of traces. An agent without that bootstrap has only the skill text. `sketcher`, running `ce:review` through `agent()`, copied the qualified form and extended it to agents the text never named in a dispatch. All 14 calls failed, and the reviewer personas never ran.

The qualified form was chosen in July because the content-integrity gate could validate it against agent files. A plan that month tried bare names and reversed for that reason. This plan reverses that decision deliberately: the form the host resolves is the form the text uses, and misnamed dispatches are measured in traces, not prevented by a gate rule.

---

## Requirements Trace

- R1. No shipped file under `skills/` or `agents/` contains `systematic:<category>:<name>` for an agent category (`design`, `document-review`, `research`, `review`, `workflow`).
- R2. Every converted reference is the agent's bare stem in backticks.
- R3. No shipped text tells a reader to qualify agent names, and no reviewer persona treats a bare name as a defect.
- R4. A Claude Code bundle built from the new source still names each agent in the form Claude Code resolves.
- R5. Pi keeps resolving a qualified name passed to `systematic_delegate`.
- R6. The gate, the generated surfaces and the test tiers pass.

---

## Scope Boundaries

- Skill names (`ce:review`, `systematic:<skill>`) do not change.
- No new gate rule. The rule that validates the qualified form is removed, not replaced.
- No alias, hook or dispatch-time normalization on OpenCode.
- The `sketcher` prompt does not change.
- Historical plans, brainstorms and learnings keep their text, except the one decision record in Unit 4.
- Pi's qualified-name resolution stays until the next major.

---

## Context & Research

### Relevant Code and Patterns

- Inventory: 136 occurrences in 17 files (91 inline code, 32 table cells, 13 prose). The largest are `skills/ce-plan/references/deepening-workflow.md` (24), `skills/deepen-plan/SKILL.md` (23), `skills/ce-review/SKILL.md` (19), `skills/ce-review/references/persona-catalog.md` (19) and `skills/ce-compound/SKILL.md` (16).
- Text that instructs qualification: `skills/deepen-plan/SKILL.md` and `skills/ce-plan/references/deepening-workflow.md` ("Use fully-qualified agent names inside Task calls"), and `agents/review/project-standards-reviewer.md` (bare names listed as a defect).
- Gate: `checkReferenceIntegrity` and `buildReferenceRegex` in `scripts/content-integrity.ts`. The near-miss check in `checkDispatchIdentifiers` fails a backticked token that ends in `-<stem>` and is not a stem, so reworded examples must not backtick a wrong name.
- Claude Code build: `translateIdentifiers` and `checkGeneratedNamespace` in `scripts/build-claude-code-plugin.ts`. The builder matches `ce:x` and `systematic:x(:y)?` by word boundary and does not prefix a bare stem today.
- Profiles: `skills/using-systematic/references/opencode-profile.md` and `opencode-v2-profile.md` each carry a paragraph that teaches the two-form convention. The v2 profile is 4,994 of 5,000 characters (`tests/unit/bootstrap.test.ts`), so the edit must not grow it.
- Tests that read the qualified form from shipped files: `tests/unit/ce-review-persona-closed-values.test.ts` and `tests/unit/document-review-persona-closed-values.test.ts`.
- Pi: `resolveAgent` in `src/lib/agent-resolver.ts`. Only its comment changes.
- One Pi persona fixture copies changed text: `tests/fixtures/pi-subagents-personas/systematic-project-standards-reviewer.md`.

### Institutional Learnings

- `docs/solutions/best-practices/qualified-persona-ids-are-canonical-validated-references-2026-07-17.md` records the decision this plan reverses.
- `docs/solutions/integration-issues/zsh-for-loop-word-splitting-silent-failure-20260417.md`: a batch rewrite and its verification both covered zero files. Count before and after.
- `docs/solutions/workflow-issues/verify-installed-artifacts-not-just-build-gates-2026-07-18.md`: a Claude Code bundle passed every mechanical check and shipped wrong identifiers. Read the built bundle.

---

## Key Technical Decisions

- **Bare stems everywhere, in backticks.** One convention across the bundle, including descriptive mentions and the 13 prose mentions that have no backticks today.
- **Remove the validating rule and add none.** A rule that can no longer match proves nothing. After release, `Unknown agent` errors are counted in traces.
- **Claude Code translation only if needed.** The first step of Unit 3 checks whether Claude Code resolves a bare plugin agent name. If it does, the builder keeps only its leak guard. If it does not, the builder prefixes a backticked span that exactly equals a dispatchable stem.
- **Reword the one colliding line.** `skills/ce-review/SKILL.md` uses `` `fixer` `` as a queue name beside `residual` and `report_only`. Rewording that line in source is simpler than an exclusion list in the builder.
- **Mark the decision record `stale`.** No successor document, following the OCX learnings.

---

## Implementation Units

- [ ] **Unit 1: Rewrite agent references in bundled text**

**Goal:** Every agent reference in `skills/` and `agents/` is a backticked bare stem, and no text instructs qualification.

**Requirements:** R1, R2, R3

**Dependencies:** None

**Files:**
- Modify: the 17 files in the inventory, `skills/using-systematic/references/opencode-profile.md`, `skills/using-systematic/references/opencode-v2-profile.md`
- Modify: `tests/unit/ce-review-persona-closed-values.test.ts`, `tests/unit/document-review-persona-closed-values.test.ts`
- Regenerate: `tests/fixtures/pi-subagents-personas/systematic-project-standards-reviewer.md` through `bun run surfaces:affected --run`

**Approach:**
- Count occurrences per file before the rewrite and confirm the total is 136. After it, confirm zero with a second traversal method.
- Remove the two "fully-qualified agent names" lines. Invert the `project-standards-reviewer` rule so a qualified name is the defect.
- In both OpenCode profiles, delete the sentences on the canonical qualified form and "both forms are enforced". Keep the sentence that bundled examples name only shipped agents, and keep the v2 `model` sentence.
- Reword the `fixer` queue line in `skills/ce-review/SKILL.md` so the queue name is not a bare backticked agent stem.
- The two persona tests read stems from the agent column and keep their non-zero roster assertions.

**Test scenarios:**
- Happy path: each persona test still finds a non-empty roster and every name resolves to an agent file.
- Edge case: a search of `skills/` and `agents/` for the qualified form returns nothing.
- Edge case: the three budgeted profiles stay under 5,000 characters.

**Verification:**
- `bun scripts/content-integrity.ts` exits 0, and `bun run surfaces:drift` passes.

- [ ] **Unit 2: Remove the qualified-reference gate rule**

**Goal:** The gate no longer carries a rule for a form the bundle does not use.

**Requirements:** R6

**Dependencies:** Unit 1

**Files:**
- Modify: `scripts/content-integrity.ts`
- Modify: `tests/unit/content-integrity.test.ts`, `tests/process/content-integrity.test.ts`

**Approach:**
- Delete `checkReferenceIntegrity`, `buildReferenceRegex`, the `PhantomRef` result field, its printer and its part of the violation total. Keep `discoverCategories` if another rule uses it.
- Delete the rule's unit tests. In the process test, replace the clean fixture and the "exits 1" fixture with ones that use a rule that still exists.
- Fixtures elsewhere that use a qualified span as a "not flagged" case stay only where they still test a live rule.

**Test scenarios:**
- Happy path: the real-repo gate test passes with the field removed.
- Error path: the process test still proves a violation makes the command exit 1.

**Verification:**
- `bun run typecheck:all` and `bun run lint` exit 0.

- [ ] **Unit 3: Keep Claude Code agent names resolvable**

**Goal:** The built bundle names agents in a form Claude Code resolves.

**Requirements:** R4

**Dependencies:** Unit 1

**Files:**
- Modify (only if the check below fails): `scripts/build-claude-code-plugin.ts`, `tests/unit/build-claude-code-plugin.test.ts`
- Modify: `HARNESSES.md`

**Approach:**
- First determine, from Claude Code's documentation and `tests/manual/claude-code-roles.ts`, whether a bare plugin agent name resolves. Record the answer in `HARNESSES.md`.
- If it resolves: no translation. Keep the qualified-form leak guard in `checkGeneratedNamespace`.
- If it does not: add a pass to `translateIdentifiers` that rewrites a backticked span exactly equal to a dispatchable agent stem into `systematic:<stem>`, outside frontmatter, skipping spans that contain `:` and skipping the primary agents.
- Build the bundle and read `ce-review/SKILL.md` and one agent file from the output.

**Test scenarios:**
- Happy path (translation case): a backticked stem becomes the prefixed id; a real-repo test asserts a non-zero number of rewrites.
- Edge case (translation case): a bare word outside backticks, a frontmatter `name:` and an already prefixed id are unchanged.
- Integration: the built bundle contains no three-part form.

**Verification:**
- `bun run claude-code:build` succeeds and the output files read correctly.

- [ ] **Unit 4: Bring the surrounding documentation in line**

**Goal:** Contributor documentation describes the bare-stem convention.

**Requirements:** R3, R5

**Dependencies:** Units 1 to 3

**Files:**
- Modify: `ARCHITECTURE.md`, `HARNESSES.md`, `.agents/skills/importing-upstream-content/SKILL.md`, `src/lib/agent-resolver.ts` (comment only), header comments in `scripts/content-integrity.ts` and `scripts/build-claude-code-plugin.ts`
- Modify: `docs/solutions/best-practices/qualified-persona-ids-are-canonical-validated-references-2026-07-17.md`

**Approach:**
- The import guidance says to convert upstream `compound-engineering:<category>:<name>` to a backticked bare stem.
- The decision record gets `status: stale` and a one-line note that bundled text now uses bare stems.
- `HARNESSES.md` says Pi accepts the qualified form for compatibility.

**Test expectation:** none -- documentation and comments only.

**Verification:**
- `bun scripts/content-integrity.ts` exits 0.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A bare name that points at a missing agent is no longer caught at build time | Accepted. `Unknown agent` errors are counted in traces after release |
| An upstream refresh reintroduces a three-part form | The import guidance carries the conversion step; the `compound-engineering:` banned pattern still catches the upstream spelling |
| The rewrite misses files or covers none | Count 136 before, zero after, with two traversal methods |
| The Claude Code build mislabels an ordinary word | Backticked exact-stem spans only; the one known collision is reworded in source; the built bundle is read |

---

## Sources & References

- Trace evidence: 14 failed `agent()` calls in one `ce:review` run on 2026-12-17; 0 qualified names in 3,478 orchestrator dispatches from 2026-12-03 to 2026-12-17.
- Earlier attempt: `docs/plans/2026-07-17-001-refactor-ce-dispatch-prose-harness-neutral-plan.md`
