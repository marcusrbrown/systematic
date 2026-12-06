---
title: "ci(fro-bot): split release-notes narration so its agent run never holds FRO_BOT_PAT"
type: feat
status: completed
date: 2026-12-06
---

# ci(fro-bot): split release-notes narration so its agent run never holds FRO_BOT_PAT

## Overview

The `mode=release-notes` dispatch of `fro-bot.yaml` becomes read-only. Its checkout and agent step use `github.token`, and the agent writes a full-body candidate file instead of editing the release. A new `apply-release-notes` job in `fro-bot.yaml` runs on a fresh runner. It re-checks the release target, validates the candidate against the skill's render contract and edits the release with `FRO_BOT_PAT`. Every other trigger keeps the PAT.

## Problem Frame

Release-notes narration runs the agent with `FRO_BOT_PAT`, the release write credential, while the agent reads commit bodies and PR descriptions that may contain untrusted text (#1645). `github.token` can't replace the PAT in place. The `fro-bot` job is `contents: read` for every trigger, and job-level permissions can't vary by trigger. fro-bot/agent solved the same problem with a read-only generate step and a separate apply job (fro-bot/agent#1239, fro-bot/agent#1388). This plan ports that split while keeping Systematic's full-body render contract and its fail-closed outcome.

## Requirements Trace

- R1. The release-notes agent run holds no `FRO_BOT_PAT`: neither the checkout nor the agent's `github-token`.
- R2. `FRO_BOT_PAT` appears in exactly one step, in a job that runs no agent and no PR-head code.
- R3. The agent's output crosses to the apply job only as one bounded Markdown candidate, validated as untrusted data before the PAT is exposed.
- R4. A missing or invalid candidate leaves the release body unchanged and fails the run. `dispatch-release-notes.sh` reports exit 2.
- R5. An already-narrated release is a successful no-op at apply, even when no candidate exists.
- R6. The release body stays the skill's full-body contract: `## What's new`, `###` bucket headings, `### Compare`.
- R7. PR review, issue triage, comment mentions, autoheal and every other trigger keep their current tokens and behavior.

## Scope Boundaries

- fro-bot/agent is not changed.
- The fragment-plus-assembled-body model is not adopted. The agent still writes the whole body.
- Authorizing who may dispatch `fro-bot.yaml` directly is not added; see Risks.
- The local (non-CI) release-notes procedure keeps applying the notes itself.

### Deferred to Separate Tasks

- A dedicated concurrency group for narration, separate from `scheduled-agent`. Narration already shares that group today, so this plan doesn't change queueing.

## Context & Research

### Relevant Code and Patterns

- `.github/workflows/fro-bot.yaml`: dispatch inputs `mode`, `prompt`, `correlation-id`; job `fro-bot` permissions; `Validate dispatch inputs`; checkout with `token: secrets.FRO_BOT_PAT`; the `Run Fro Bot` step (`github-token`, `isolate-agent`, `output-mode`); the `approval-backstop` job is the in-file precedent for a PAT-only job split from the agent job.
- `.github/workflows/connect.yaml`: the agent job uploads a hand-off artifact. A later job downloads it, checks for regular files with no symlinks against an allowlist, and seeds Git identity with `github-actions[bot]` for a read-only agent.
- `.github/actions/fro-bot-agent/action.yml`: `github-token` and `response-mode` are already inputs.
- `scripts/dispatch-release-notes.sh`: tag check, `NARRATIVE_MARKER`, `SCRATCH_PATH='.context/release-notes'`, prompt heredoc (Step 3 tells the agent to run `gh release edit`), correlation lookup, 600 s watch, exit-class classification with a final body re-read.
- `scripts/validate-release-target.sh`: tag shape, published, not draft or prerelease, author is `RELEASE_AUTHOR_LOGIN`. Supports `EVENT_NAME=workflow_dispatch` with `INPUT_TAG` and `REQUIRE_LATEST=false`.
- `.agents/skills/release-notes-narrative/SKILL.md`: the CI Automation paragraph, Step 11 preflight, Steps 12–13 edit, verify and rollback, and the render contract section.
- fro-bot/agent `.github/workflows/fro-bot.yaml` (`apply-release-notes` job, candidate detect and upload) and `scripts/release/assemble-release-notes.ts` (`validateCandidate`: size cap, control and bidi characters, `<details>`, code-span stripping).
- Pinned artifact actions already in the repo: upload-artifact `cf430e03…` (v7.0.2), download-artifact `9000827c…` (v8.0.2).

### Institutional Learnings

- `docs/solutions/security-issues/trusted-step-after-the-agent-needs-its-own-job-2026-11-09.md`: a same-job phase split is not a credential boundary. The PAT step needs a fresh runner, and the agent's outputs are untrusted data.
- `docs/solutions/integration-issues/fro-bot-agent-action-runtime-differs-from-a-plain-runner-2026-11-13.md`: under `isolate-agent`, `$RUNNER_TEMP` is read-only for the agent; scratch lives in `.context/release-notes`. Only a real dispatch through the pinned action proves runtime behavior.
- `docs/solutions/best-practices/release-notes-narrative-ci-automation-architecture-2026-05-23.md`: success means the final body starts with `## What's new`; missing narration fails visibly; docs refresh follows verified success.
- fro-bot/agent rule (project memory): a credential gate reads only `github.*` event or workflow metadata, never `env`, `steps`, `secrets` or `vars`.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": ".github/workflows/{fro-bot,release-notes,connect,release,release-gate}.yaml, .github/actions/fro-bot-agent, scripts/dispatch-release-notes.sh, scripts/validate-release-target.sh, .agents/skills/release-notes-narrative, tests/{unit,integration} release-notes and workflow tests",
  "freshness": {
    "vcs_reference": "1214c0c1a9ac8abcabee5baf213b374ecb47a5c2"
  },
  "budget": {
    "max_search_passes": 4,
    "max_candidate_inspections": 12,
    "exhausted": false
  },
  "candidates": [
    {
      "path_or_symbol": ".github/workflows/fro-bot.yaml approval-backstop job",
      "description": "Separate job with needs: fro-bot, its own runner, FRO_BOT_PAT only in one step's env",
      "disposition": "extend"
    },
    {
      "path_or_symbol": ".github/workflows/connect.yaml hand-off artifact and render job",
      "description": "Agent job uploads a hand-off artifact; a later job validates regular files with no symlinks; read-only agent with seeded Git identity",
      "disposition": "extend"
    },
    {
      "path_or_symbol": ".github/actions/fro-bot-agent/action.yml",
      "description": "Composite already accepts github-token and response-mode",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "scripts/validate-release-target.sh",
      "description": "Release target and author gate with workflow_dispatch support",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "scripts/dispatch-release-notes.sh",
      "description": "Dispatch, correlation, watch and exit classification; prompt tells the agent to edit the release",
      "disposition": "extend"
    },
    {
      "path_or_symbol": ".agents/skills/release-notes-narrative/SKILL.md",
      "description": "Preflight, edit and verify steps; the render contract is the validator spec",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "scripts/ (no candidate validator or release-edit helper)",
      "description": "No script validates a candidate notes file or edits a release outside the agent",
      "disposition": "insufficient",
      "insufficiency_reason": "Only the dispatch prompt and the skill mention gh release edit; the validate-and-apply script is new work inside the extended pattern"
    }
  ]
}
```

## Key Technical Decisions

- **Release-mode predicate on event metadata.** One predicate, `workflow_dispatch` with `inputs.mode == 'release-notes'`, selects `github.token` for both the checkout and the agent's `github-token`, and `response-mode: none`. It reads only `github.event_name` and dispatch inputs, so no earlier step can flip it.
- **Explicit `release-tag` input.** `dispatch-release-notes.sh` passes the tag as a dispatch input, and `Validate dispatch inputs` requires a valid tag shape in release mode. The apply job reads the tag from the input, not from the prompt.
- **Full-body contract, validated at apply.** The agent keeps writing the whole body. The script's validate step enforces the skill's Step 11 preflight and render contract (marker first, at least one bucket heading or the skill's dependency-only section, a `### Compare` link for this repo, balanced fences, no empty headings). It adds a size cap, a ban on control and bidi characters, and rejects raw HTML tags and `@mentions` outside code. Headings, tags and mentions inside code spans or fences don't count. Links are not allowlisted.
- **Stage the candidate outside the hidden scratch tree.** `.context/` is a hidden path, and upload-artifact skips hidden files by default. After the agent step, the script's stage step checks that `.context/release-notes/candidate.md` is a regular, non-empty file with no symlink anywhere on its path and under the size cap. It copies that file to `$RUNNER_TEMP`, and only the copy is uploaded.
- **Hand off by artifact ID.** The upload step's artifact ID becomes a `fro-bot` job output. The apply job downloads by that ID into an empty directory, separate from the checkout, and requires exactly the expected file. An apply-only re-run keeps the producer's output.
- **Apply re-checks the release target.** The apply job checks out the default branch and runs `validate-release-target.sh` with `EVENT_NAME=workflow_dispatch`, `INPUT_TAG` and `REQUIRE_LATEST=false` before the PAT step. A direct dispatch can't edit a release the release App didn't author.
- **Apply job steps, in order.** All steps without the PAT use `github.token`. (1) `validate-release-target.sh`. (2) Read the body; if already narrated, every later step is skipped and the job succeeds. (3) If the producer reported no artifact ID, fail with `candidate-missing`. (4) Download by ID. (5) Validate the candidate. (6) Only the edit step holds the PAT: it edits the release, re-reads it, and requires the body to equal the candidate after normalizing line endings and trailing whitespace.
- **Outcomes.** Already narrated → success, no download. Missing or invalid candidate → fail with the reason, release untouched. Verify mismatch → fail with `verify-mismatch`; the edit landed, so recovery is manual (see Documentation / Operational Notes). Rollback is dropped. Failure messages name the rule or phase and never echo candidate or body text to the log.
- **Seed Git identity.** The read-only agent can't look up the authenticated user, so release mode seeds `github-actions[bot]` the way `connect.yaml` does.
- **One script.** `scripts/release-notes-candidate.ts` has `stage`, `narrated`, `validate` and `apply` subcommands that share one size cap of 20,000 characters, matching fro-bot/agent. It runs with Bun, so each subcommand gets unit tests, and it needs no dependencies beyond `gh`. The tag reaches every step through `env`, never inline in `run:`.

## Open Questions

### Resolved During Planning

- Where the apply step lives: a new job in `fro-bot.yaml`, gated to the release-notes dispatch, mirroring fro-bot/agent.
- Body contract: keep the full body. fro-bot/agent's fragment model is not adopted.
- Bad candidate: nothing is applied, the release keeps its committed CHANGELOG body, and the run fails.

### Deferred to Implementation

- The exact watch budget in `dispatch-release-notes.sh`, now that it covers generate plus apply. Size it from a real run.
- Whether the composite's `response-mode: none` changes any other default in the pinned action. Confirm in the first real run.

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

```mermaid
sequenceDiagram
  participant RN as release-notes.yaml (github.token)
  participant FB as fro-bot job (github.token, isolated agent)
  participant AP as apply-release-notes job (fresh runner)
  participant GH as GitHub release
  RN->>RN: validate-release-target.sh
  RN->>FB: dispatch mode=release-notes, release-tag, correlation-id, prompt
  FB->>FB: agent writes .context/release-notes/candidate.md
  FB->>FB: stage: check file, copy to RUNNER_TEMP, upload
  FB-->>AP: needs: fro-bot, output artifact-id
  AP->>AP: validate-release-target.sh (github.token)
  AP->>GH: read body (already narrated → success, stop)
  AP->>AP: no artifact ID → candidate-missing
  AP->>AP: download by ID, validate (github.token)
  AP->>GH: apply: gh release edit (FRO_BOT_PAT, this step only)
  AP->>GH: re-read, require normalized body == candidate
  RN->>GH: watch run, re-read body starts with "## What's new"
```

## Implementation Units

- [x] **Unit 1: Read-only routing for the release-notes dispatch**

**Goal:** The release-notes run checks out and runs the agent with `github.token`, and every other trigger is unchanged.

**Requirements:** R1, R7

**Dependencies:** None

**Files:**
- Modify: `.github/workflows/fro-bot.yaml`
- Test: `tests/unit/fro-bot-workflow.test.ts`

**Approach:**
- Add a `release-tag` dispatch input. In `Validate dispatch inputs`, require it, with the same tag shape `validate-release-target.sh` accepts, when `mode` is `release-notes`.
- Make the checkout `token` and the `Run Fro Bot` `github-token` conditional on the release-mode predicate. Set `response-mode: none` for release mode.
- Seed the Git identity for release mode before the agent step.
- Add `.agents/skills/release-notes-narrative/` and `scripts/release-notes-candidate.ts` to the autoheal prompt's control-surface rule.

**Patterns to follow:**
- fro-bot/agent's checkout and action-token expressions, with `ROUTING_CASES` evaluated through `compileExpression`.
- `connect.yaml` Git identity seeding.

**Test scenarios:**
- Happy path: release-notes dispatch → checkout token and `github-token` both evaluate to `github.token`, and `response-mode` evaluates to `none`.
- Happy path: `pull_request`, `issue_comment`, `schedule`, `workflow_call`, and dispatch with `mode=review` or `autoheal` → both evaluate to `secrets.FRO_BOT_PAT`, and `response-mode` is unchanged.
- Error path: release-notes dispatch with an empty or malformed `release-tag` → `Validate dispatch inputs` exits non-zero.
- Edge case: the predicate's only context roots are `github` and `inputs` (no `env`, `steps`, `secrets`, `vars`).

**Verification:**
- The routing table shows that the PAT is absent from every release-mode path and present on every other path.

- [x] **Unit 2: Candidate hand-off from the agent job**

**Goal:** One checked candidate file leaves the agent job as an artifact identified by ID.

**Requirements:** R3

**Dependencies:** Unit 1

**Files:**
- Create: `scripts/release-notes-candidate.ts` (the `stage` subcommand and the shared size cap)
- Modify: `.github/workflows/fro-bot.yaml`
- Test: `tests/unit/release-notes-candidate.test.ts`
- Test: `tests/unit/fro-bot-workflow.test.ts`

**Approach:**
- After `Run Fro Bot`, in release mode only, run the script's `stage` subcommand. It checks containment and file type, enforces the size cap, copies the file to `$RUNNER_TEMP` and records whether a candidate exists.
- Upload only the copy, named with the correlation id and run attempt, with one-day retention. Expose the artifact ID and the existence flag as `fro-bot` job outputs.

**Execution note:** Implement `stage` test-first.

**Patterns to follow:**
- `connect.yaml` symlink and regular-file checks; the repo's pinned upload-artifact SHA.

**Test scenarios:**
- Happy path: the stage and upload steps run only for release mode, and the upload `path` points outside the workspace's hidden tree.
- Edge case: `stage`, run against fixtures, rejects a symlinked candidate, a symlinked parent directory, an empty file and an oversize file, and accepts a regular file.
- Integration: the `fro-bot` job exposes the artifact-ID output that the apply job consumes.

**Verification:**
- Only one file can be uploaded, and nothing on its path is a link.

- [x] **Unit 3: Apply job, validate and apply subcommands**

**Goal:** A fresh-runner job edits the release only with a valid candidate, and the PAT appears in one step.

**Requirements:** R2, R3, R4, R5, R6

**Dependencies:** Unit 2

**Files:**
- Modify: `scripts/release-notes-candidate.ts` (the `validate` and `apply` subcommands)
- Modify: `.github/workflows/fro-bot.yaml`
- Test: `tests/unit/release-notes-candidate.test.ts`
- Test: `tests/unit/fro-bot-workflow.test.ts`
- Modify: `tests/unit/host-contract-workflow.test.ts` (only if the new script must join `HOST_CONTRACT_RUNTIME_INPUTS`)

**Approach:**
- The `apply-release-notes` job has `needs: fro-bot` with plain semantics, is gated on the release-mode predicate, and has a short timeout and minimal permissions. It checks out the default branch with `persist-credentials: false`.
- Its steps follow the order in Key Technical Decisions: target check, already-narrated check, `candidate-missing` when there is no artifact ID, download into an empty directory, `validate`, then `apply`. Only `apply` gets `GH_TOKEN: secrets.FRO_BOT_PAT`, and every earlier step uses `github.token`.
- Failure messages name the phase (`candidate-missing`, `candidate-invalid: <rule>`, `verify-mismatch`) and never echo candidate or body text.

**Execution note:** Implement `validate` test-first.

**Patterns to follow:**
- The `approval-backstop` job shape; fro-bot/agent `validateCandidate` rules and `stripCodeSpans`; the skill's Step 11 and render contract.

**Test scenarios:**
- Happy path: a valid full-body candidate on a non-narrated release → `validate` passes, `apply` makes one `gh release edit`, the normalized re-read matches, exit 0.
- Happy path: the release is already narrated and the producer reported no artifact ID → the job succeeds with no download and no edit.
- Error path: no artifact ID on a non-narrated release → `candidate-missing`, no edit.
- Error path: each rule rejects in `validate`, so `apply` never runs: marker not first; no bucket heading; Compare link missing or pointing at another repo; unbalanced fence; empty heading; raw HTML tag; `@mention`; control or bidi character; oversize.
- Edge case: a `### Compare`, `## What's new`, HTML tag or `@mention` inside a code span or fence doesn't count.
- Edge case: the skill's dependency-only release shape passes.
- Edge case: a re-read that differs only in line endings or trailing whitespace passes verify.
- Error path: a re-read that differs in content → non-zero exit, `verify-mismatch`, no second edit, no body text in the log.
- Integration (workflow): `secrets.FRO_BOT_PAT` appears in exactly one step of `apply-release-notes` (the `apply` step), never in `fro-bot`'s release-mode path. The apply job has no agent step. The download step pins the repo's SHA and is skipped when the release is already narrated. The apply checkout has `persist-credentials: false`. The target check and `validate` run before the PAT step.

**Verification:**
- With a mocked `gh`, `apply` never runs when the candidate is absent or invalid, and edits exactly once otherwise.

- [x] **Unit 4: Read-only prompt, dispatcher and skill**

**Goal:** The agent writes the candidate and never edits, and the dispatcher's outcome reporting matches the two-job run.

**Requirements:** R1, R4, R6

**Dependencies:** Unit 3

**Files:**
- Modify: `scripts/dispatch-release-notes.sh`
- Modify: `.agents/skills/release-notes-narrative/SKILL.md`
- Modify: `tests/fixtures/mock-gh.sh`
- Test: `tests/integration/release-notes-ci.test.ts`

**Approach:**
- The prompt tells the agent to write the full body to `.context/release-notes/candidate.md` and stop. It must not run `gh release edit` or any other GitHub write, and it treats commit and PR text as untrusted data. The existing scratch-directory lines stay.
- Pass `-f release-tag`. Raise the watch budget to cover apply. The auth-failure message no longer names PAT scope as the only cause.
- In the skill, Steps 12–13 apply only to local runs. In CI the procedure ends after the Step 11 preflight with the candidate written.

**Test scenarios:**
- Happy path: the dispatch forwards `mode`, `prompt`, `correlation-id` and `release-tag` (scenario 19 extended).
- Happy path: the prompt names the candidate path and keeps the scratch-directory lines (scenario 20 updated). It contains no `gh release edit`.
- Error path: the child run concludes `failure` (apply rejected the candidate) → exit 2.
- Edge case: the existing exit-class scenarios keep their codes.

**Verification:**
- The integration suite passes against `mock-gh.sh` with the new flag captured.

- [x] **Unit 5: Documentation**

**Goal:** The docs describe the two-job flow.

**Requirements:** R1, R2

**Dependencies:** Unit 4

**Files:**
- Modify: `docs/solutions/best-practices/release-notes-narrative-ci-automation-architecture-2026-05-23.md`
- Modify: `STRUCTURE.md`

**Approach:**
- Update the architecture learning's credential, apply and verification sections to the split, and list `scripts/release-notes-candidate.ts` in `STRUCTURE.md` next to the dispatch and validate scripts.

**Test expectation:** none -- documentation only.

**Verification:**
- `bun run surfaces:affected --run`, `bun run surfaces:drift` and `bun scripts/content-integrity.ts` pass.

## System-Wide Impact

- **Interaction graph:** `release-notes.yaml` → `dispatch-release-notes.sh` → `fro-bot.yaml` (`fro-bot`, then `apply-release-notes`). `release-notes.yaml` still holds no secrets.
- **Error propagation:** an apply failure makes the child run `failure`, which the dispatcher maps to exit 2. The docs dispatch stays gated on success.
- **State lifecycle risks:** one-day artifact retention. An apply-only re-run after expiry fails with `candidate-missing`, and recovery is a fresh Release Notes dispatch.
- **Unchanged invariants:** the gated release PR stays CHANGELOG-only, and the published body starts as the committed entry. Every non-release trigger keeps `FRO_BOT_PAT`.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| Isolation, read-only token reads or artifact upload behave differently on the pinned action than in source | Fail-closed before the edit: the release keeps its committed body. The first real release verifies, and recovery is a Release Notes dispatch. |
| A write collaborator dispatches `fro-bot.yaml` directly with a crafted prompt | Declined — repository write access is the trust boundary, and apply re-checks that the release App authored the release. |
| A manual body edit during generation is overwritten | Declined — no other writer edits release bodies; an already-narrated release is a no-op. |
| Narration queues behind autoheal in the shared `scheduled-agent` group | Declined — existing behavior, unchanged by this plan; deferred above. |
| The agent job's `stage` step runs the script from the agent-writable checkout, so a tampered copy could upload any file | Declined — the step holds no secret, and the apply job validates from a fresh default-branch checkout. |
| A no-write hosted canary before enabling apply | Declined — every failure before the edit leaves the committed body and is retried through Release Notes; a `verify-mismatch` after the edit has the manual recovery below. |

## Documentation / Operational Notes

- **Recovering from `verify-mismatch`.** The edit landed but the body differs from the candidate, and a retry would treat a body that starts with the marker as already narrated. Reset the body to the committed CHANGELOG entry for that version, then dispatch Release Notes for the tag.

## Sources & References

- Related issue: #1645
- Precedent: fro-bot/agent#1239, fro-bot/agent#1388
- Related past work: `docs/plans/2026-05-23-002-feat-release-notes-narrative-ci-automation-plan.md`, recorded completed. This plan replaces its PAT-holding agent edit.
- Related past work: `docs/plans/2026-10-11-004-feat-gated-release-pr-plan.md`, recorded completed. Its published-body invariant is kept.
