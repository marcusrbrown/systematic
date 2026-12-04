---
title: Iterative Oracle Plan Review Loop
date: 2026-02-12
last_updated: 2026-12-04
module: workflow-system
problem_type: workflow_issue
category: workflow-issues
tags: [oracle, subagent, plan-review, iterative-feedback, quality-gate, session-continuity]
component: development_workflow
severity: low
resolution_time: ~30 minutes per review cycle
---

# Iterative Oracle Plan Review Loop

## Problem

Implementation plans executed literally by agents need quality-gating before execution. Without structured review, plans ship with issues like dead code, bad edge-case fallbacks, fragile dependencies on library internals, ambiguous wording, brittle line-number anchors, and missing verification steps — all of which cascade into broken implementations.

## Solution

Submit the plan to an Oracle subagent with a structured 6-dimension review framework. Address feedback, resubmit to the same Oracle session where the host allows it, and repeat until the Oracle certifies GREEN.

### The Loop

```
Write plan → Oracle review → YELLOW? → Fix issues → Re-review (task_id) → GREEN? → Execute
                              RED?   → Fix issues ↗                          No  → Loop ↗
```

### Step 1: Write the plan

Use `ce:plan` to create a plan under `docs/plans/`. It asks the plan to contain:
- Repo-relative file paths and class, component or pattern references for each modification, not line numbers
- Implementation decisions: approach, boundaries, dependencies and risks, precise enough for a reviewer to check ("add validation" is too vague)
- Verification scenarios per feature-bearing unit: specific inputs, actions and expected outcomes

It excludes implementation code (imports, exact signatures), git commands, per-task commit messages and exact test command recipes. Pseudo-code is allowed only as a design sketch labeled directional guidance.

### Step 2: Send to Oracle with structured review prompt

```typescript
task({
  subagent_type: "oracle",
  description: "Review implementation plan",
  prompt: `
    Review the implementation plan at docs/plans/YYYY-MM-DD-<name>.md.

    ## Context
    [Project summary, what the plan modifies, key architectural decisions]

    ## Source files to read for verification
    1. [file path] — [what to check]
    2. [file path] — [what to check]

    ## Review dimensions (rate each RED/YELLOW/GREEN)
    1. Correctness — code changes produce intended output, references accurate
    2. Completeness — no missing steps, edge cases handled
    3. Consistency — matches existing code style and conventions
    4. Risk — could changes break existing functionality
    5. YAGNI — no unnecessary features or premature abstractions
    6. Testability — verification steps sufficient, implementer can confirm success

    ## Expected output
    - Rating per dimension with specific issues and locations
    - Overall verdict: RED (blocking), YELLOW (fix first), GREEN (execute)
    - This plan will be executed literally by an agent — ambiguity cascades
  `,
})
```

### Step 3: Address feedback

If YELLOW or RED:
1. Create a todo item per issue raised
2. Fix each issue that [passes the hazard-admission check](./admit-a-research-hazard-only-if-it-bites-at-the-pin-2026-11-27.md); decline the rest and name the backstop where there is one.
3. Mark each todo complete once its fix lands or its decline reason is recorded

### Step 4: Re-submit to the same session

OpenCode v1 (`task` with `task_id`):

```typescript
task({
  task_id: "<id from the Step 2 result>",
  subagent_type: "oracle",
  description: "Re-review plan after fixes",
  prompt: `
    Re-reviewing the updated plan after addressing your feedback.

    Previous issues and fixes:
    1. [Issue] — FIXED: [what changed]
    2. [Issue] — FIXED: [what changed]
    3. [Issue] — DECLINED: [why, and the backstop that covers it]

    Re-evaluate against the same 6 dimensions.
    Certify GREEN if ready to implement.
  `,
})
```

OpenCode v2 equivalent: `subagent({ agent: "oracle", sessionID: "<id from the Step 2 result>", description, prompt })` (see `skills/using-systematic/references/opencode-v2-profile.md`).

Session continuity preserves the Oracle's full context — it knows what it reviewed, what issues it raised, and can verify fixes without re-reading everything. Saves ~70% tokens on re-reviews.

Continuation is a host capability, not a guarantee. A host that restores a previous run refuses to continue its children (see [a ce:review re-review must dispatch fresh reviewers](../integration-issues/ce-review-re-review-must-dispatch-fresh-reviewers-2026-12-04.md)). When the continuation is refused, dispatch a fresh Oracle with the plan, the previous findings and their dispositions. Record the fresh Oracle's handle (`task_id` or `sessionID`) and use it for the next round.

### Step 5: Repeat until GREEN

Continue Steps 3–4 until all dimensions are GREEN. In practice this takes 1–2 iterations.

## 6-Dimension Review Framework

| Dimension | What Oracle checks | Common YELLOW triggers |
|---|---|---|
| **Correctness** | Code compiles, APIs exist, references accurate | Wrong function signatures, stale line numbers |
| **Completeness** | All steps present, edge cases handled | Missing fallbacks, no error handling |
| **Consistency** | Matches project style, naming, patterns | Mixed conventions, wrong import style |
| **Risk** | No breaking changes, no fragile dependencies | Using library internals, OS-specific paths |
| **YAGNI** | Minimal scope, no speculative features | Dead code, unused parameters |
| **Testability** | Verification steps exist and are sufficient | No visual check for UI changes, vague "expected" |

## Example: Reference Section Refresh (YELLOW → GREEN)

### Initial review: YELLOW

Oracle identified 5 issues:
1. **Completeness/YELLOW** — Skill files named `SKILL.md` fall back to basename `"SKILL"` instead of directory name
2. **Correctness/YELLOW** — `path.relative()` uses OS separators; GitHub URLs would break on Windows
3. **Risk/YELLOW** — Plan uses Starlight's internal `sl-badge` CSS class which could change
4. **Correctness/YELLOW** — Goal says "type badge in header" but implementation puts it in sidebar only
5. **Risk/YELLOW** — Line-number anchors drift after intermediate commits

Plus a missing visual verification step.

### Fixes applied

Each issue was fixed in the plan document:
1. Added type-aware fallback: `definitionType === 'skill' ? path.basename(path.dirname(file)) : path.basename(file, '.md')`
2. Added POSIX normalization: `.split(path.sep).join('/')`
3. Removed `sl-badge` dependency, self-styled `.definition-category` with own CSS
4. Updated goal wording to "sidebar type badges"
5. Replaced all line-number references with function/string anchors
6. Added `bun run docs:dev` + browser checklist to Task 5

### Re-review: GREEN

Oracle re-evaluated with session continuity and certified GREEN across all 6 dimensions.

## When to Use

- Multi-step implementation plans (3+ tasks)
- Plans that modify multiple files or introduce new patterns
- Changes with UI/UX impact that need visual verification
- Architectural decisions with tradeoff implications

## When to Skip

- Single-file changes with obvious correctness
- Trivial fixes (typos, formatting, dependency bumps)
- Plans under 3 steps with no external dependencies

## Prevention: Pre-Review Checklist

Before submitting to Oracle, self-check:

- [ ] All file references use function/string anchors, not line numbers
- [ ] Edge cases have explicit fallback logic (test with sample data)
- [ ] No dependencies on library internals — use public APIs or self-style
- [ ] Wording is precise (no "type badge in header" when it's sidebar)
- [ ] UI changes have a visual verification step
- [ ] The plan states decisions and verification scenarios, not implementation code; any sketch is labeled directional guidance

## Anti-Patterns

| Don't | Do |
|---|---|
| Submit without self-review | Run the pre-review checklist first |
| Include speculative features in plans | Stick to immediate scope (YAGNI) |
| Iterate more than 3 rounds | If still RED after 3, rethink the approach |
| Use vague prompts ("review this plan") | Specify dimensions, source files, and context |
| Start fresh sessions for re-review when continuation works | Continue the same session with `task_id` |
| Defend flawed plans | Treat feedback as data, fix and resubmit |

## Related

- `skills/ce-plan/` — Plan creation workflow
- `skills/ce-review/` — Multi-agent code review (post-implementation)
- `skills/document-review/` — Lighter-weight document refinement (no Oracle)
- `agents/review/` — specialized review agents for different domains
- `docs/plans/2026-02-12-reference-section-refresh.md` — The plan that was reviewed in this example
