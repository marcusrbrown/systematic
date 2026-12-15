---
title: "fix: Restore revision stamps on five legacy ce:connect report rows"
type: fix
status: completed
date: 2026-12-14
---

# fix: Restore revision stamps on five legacy ce:connect report rows

## Overview

Five open proposals on the scheduled `ce:connect` report have stored details with no revision, so the report shows them under "No verified details" with no decision boxes. This plan adds a temporary, opt-in helper operation that stamps the missing revision onto those five stored rows, runs it once through the scheduled workflow, and then removes it.

---

## Problem Frame

The report renderer shows Promoted and Rejected boxes only for a stored row whose `revision` equals the revision of the open ledger entry. Rows stored before revisions existed have no `revision` field, and the renderer cannot borrow one from the ledger, because nothing proves which evidence the stored text describes (see `docs/solutions/logic-errors/reopen-counter-reused-after-partial-failure-bind-decisions-to-a-content-revision-2026-11-20.md`).

A later run would repair a row only by proposing the same candidate again, and an unchanged candidate is suppressed before it reaches the store. None of the 23 runs since the rows were written has proposed any of the five. The owner cannot decide them from the report.

The stored text is intact. Only the stamp is missing. The two run artifacts that produced the rows were downloaded and checked: for each of the five, the evidence in the artifact's candidate block rebuilds, through the repository's own `revisionOfCandidate`, to the revision the ledger reported for that candidate.

---

## Requirements Trace

- R1. Each of the five rows gets ordinary Promoted and Rejected boxes on the next report, bound to the ledger's current revision.
- R2. A row is stamped only when the open ledger entry's revision equals the revision verified offline for that row, and the stored row came from the verified run and attempt.
- R3. A row that fails any check is left unchanged and reported with a fixed reason.
- R4. Scheduled runs and external callers that do not opt in behave exactly as today.
- R5. No workflow permission changes.
- R6. The operation, the workflow input and the step are removed after each of the five rows is settled: restored, or skipped because its ledger entry was decided or its revision moved. Any other skip keeps the operation until the owner decides what to do with that row.

---

## Scope Boundaries

- No change to how an unchanged re-proposal is suppressed.
- No change to rows that already carry a revision, to decided entries, or to the ledger.
- No translation of old ticks into decisions. Unversioned and stale ticks stay refused.
- No artifact download inside the workflow.
- No general migration framework. The operation handles this one case.

U4, the removal, is part of this plan and ships as its own later change, after U3.

---

## Context & Research

### Relevant Code and Patterns

- `src/ce-connect-helper.ts`: `OPS`, `REQUEST_OPS`, `CE_CONNECT_USAGE`, `runHelperOp`, `prepare`, `applyTicksOp` (the closest model for a CI operation: parse request, prepare state root, call a locking library function, map busy, failed and success).
- `src/lib/connect-ci.ts`: `readPayloadStore`, `payloadFromStore`, `payloadStoreText`, `mergedPayloads`, `rowsOf`, `renderReport`, `writeFileAtomic`, `MAX_PAYLOAD_BYTES`. The payload store I/O is private to this module, and the store holds one bundle per candidate id.
- `src/lib/connect-state.ts`: `revisionOf`, `revisionOfCandidate`, `revisionOfParts`, `acquireLock`, `releaseLock`, `readLedger`.
- `.github/workflows/connect.yaml`, job `prepare`: steps "Check helper capability", "Record cache status", "Recheck cached state", "Record ticks". Values reach scripts through `env:`.
- `.github/workflows/connect-scheduled.yaml`: the wrapper; `workflow_dispatch` has no inputs today.
- Tests: `tests/process/connect-ci.test.ts` (`describe('text from before revisions')`, the `unversion` helper), `tests/helpers/connect-ci-shared.ts`, `tests/process/ce-connect-helper-ops.test.ts` (`downgradeState`), `tests/process/connect-workflow.test.ts` (`runStep`, `Box`, the pinned input lists), `tests/unit/connect-scheduled-workflow.test.ts`.

### Institutional Learnings

- `docs/solutions/logic-errors/reopen-counter-reused-after-partial-failure-bind-decisions-to-a-content-revision-2026-11-20.md`: a candidate id survives evidence changes, so text, revision, run and attempt travel as one bundle.
- `docs/solutions/integration-issues/pinned-helper-and-installed-client-skew-in-a-reusable-workflow-rollout-2026-11-20.md`: probe the installed helper for a capability before relying on it; a workflow revert does not undo a cache save or a report edit.
- `docs/solutions/logic-errors/report-rows-nobody-can-act-on-starved-the-size-cap-2026-11-20.md`: restored rows share the report's size budget with every other row.
- `docs/plans/2026-11-24-001-fix-connect-version-from-callee-changelog-plan.md`, recorded as completed: the workflow installs the release named by the callee commit's changelog, so merged code is not used until it is released.

---

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "marcusrbrown/systematic repository root: src/, src/lib/connect-*.ts, scripts/, .github/workflows/, tests/process/connect*, docs/solutions/, docs/plans/",
  "freshness": {
    "vcs_reference": "da8f5125897e083d52eadedad46bc72ec1b13f39"
  },
  "budget": {
    "max_search_passes": 5,
    "max_candidate_inspections": 12,
    "exhausted": false
  },
  "candidates": [
    {
      "path_or_symbol": "src/lib/connect-ci.ts: readPayloadStore, payloadStoreText, mergedPayloads, rowsOf, writeFileAtomic",
      "description": "Owns the ci-payloads.json read, atomic write and the rule that a stored row gets boxes only when its revision matches the ledger",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/lib/connect-state.ts: revisionOf, revisionOfCandidate, acquireLock, releaseLock, readLedger",
      "description": "Single source of the revision hash, the ledger read and the state lock",
      "disposition": "reuse"
    },
    {
      "path_or_symbol": "src/ce-connect-helper.ts: OPS, REQUEST_OPS, CE_CONNECT_USAGE, runHelperOp, applyTicksOp",
      "description": "The pattern for a CI helper operation that takes a JSON request and calls a locking library function",
      "disposition": "extend"
    },
    {
      "path_or_symbol": ".github/workflows/connect.yaml: prepare steps 'Check helper capability' and 'Record ticks'",
      "description": "A usage-string probe for an operation a released helper may lack, and a helper call from prepare with the state root exported",
      "disposition": "extend"
    },
    {
      "path_or_symbol": "src/ce-connect-helper.ts: importRun, importWrite; src/lib/connect-import.ts: verifyRecord",
      "description": "Verify a run record against local checkouts and insert ledger entries",
      "disposition": "insufficient",
      "insufficiency_reason": "Needs local checkouts that the prepare job does not have, and writes the ledger instead of the payload store"
    },
    {
      "path_or_symbol": "src/lib/connect-state.ts: decideLedgerEntry, clearLedger",
      "description": "Existing ledger-changing operations",
      "disposition": "insufficient",
      "insufficiency_reason": "They never touch ci-payloads.json, so they cannot restore hidden rows"
    }
  ]
}
```

---

## Key Technical Decisions

- **Verify offline, pass the result in.** The evidence check runs once on the maintainer's machine against the two saved artifacts. The workflow receives the result as a list of entries (candidate id, revision, run, attempt). The alternative, downloading the artifacts in `prepare`, needs `actions: read` on that job and on every caller's permission ceiling, and must run before the artifacts expire on 2026-12-20.
- **The ledger is the guard.** The operation stamps the revision that `revisionOf` returns for the open entry, and only when it equals the entry in the request. If an entry was reopened or its evidence moved, the revisions differ and the row stays hidden, which is correct.
- **Run and attempt identify the stored bundle.** Two candidate ids (`7393e7f8…` and `a6e4132f…`) appear in both old runs with different revisions. The store keeps one bundle per id, and its `runId` and `attempt` say which run wrote it. The operation requires both to equal the request entry.
- **No digest of the stored text.** Only the renderer writes a bundle, from the run named in the bundle. A text digest in the request would add a second projection that must match byte for byte, and a mismatch would only block a correct restore.
- **Patch the raw JSON.** `readPayloadStore` drops invalid rows and normalizes fields. A read and rewrite through it could change other rows before "Recheck cached state" inspects the store. The operation reads the raw file within the existing size bound, adds one key to each eligible row, and writes the rest unchanged.
- **Apply the rows that pass.** A request where some entries fail still stamps the others in one atomic write. With nothing to change, it writes nothing.
- **Per-row skips and run failures are different.** A row that fails a check is a skip. An unreadable ledger or store, a busy or failed lock, an oversized result or a failed write fails the operation, and the opted-in run with it.
- **The function lives in `src/lib/connect-ci.ts`.** The store I/O is private there, and a new module would need new exports plus codemap and module-table entries that the removal would have to undo.
- **The step runs after "Recheck cached state".** The helper is installed and the cache restored by then. The step prints the helper's answer to the public job log, so it runs after the recheck: nothing derived from the state is printed for a cache that fails the recheck. The stamp adds only a `revision` key and no repository reference, so the recheck does not need to see it. Ticks need no reordering: `applyTicks` reads the previous report body, where these rows had no boxes.
- **Opt-in by a non-empty input.** The step and its capability probe run only when the input is non-empty. A missing operation fails only an opted-in dispatch, before any agent work, and names the resolved version.

---

## Open Questions

### Resolved During Planning

- Does a run record hold everything the revision hash needs? Yes. For all nine candidates in the two artifacts, the rebuilt identity equals the recorded id.
- Does the artifact carry a revision to copy? No. None of the nine has one; it is recomputed.
- Does `render-report` keep the stamp? Yes, when the stored bundle is the one that wins for that id.
- Is a restored row counted as new? Only if `firstShown` is missing or equals the report date. The operation leaves `firstShown` alone.

### Deferred to Implementation

- The operation and input names.
- The exact skip reason strings.
- Whether the live store's five bundles carry the expected run and attempt. The cache cannot be read from outside a run; the first dispatch reports it per row.

---

## Implementation Units

### U1. Helper operation that stamps verified revisions

- [ ] U1

**Goal:** A helper operation takes a list of verified entries and stamps `revision` onto each eligible stored row.

**Requirements:** R1, R2, R3

**Dependencies:** None

**Files:**
- Modify: `src/lib/connect-ci.ts`
- Modify: `src/ce-connect-helper.ts`
- Modify: `skills/ce-connect/scripts/connect.mjs` (generated)
- Modify: `ARCHITECTURE.md`, `STRUCTURE.md`, `src/lib/AGENTS.md` (operation lists and the `connect-ci.ts` entries)
- Test: `tests/process/connect-ci.test.ts`
- Test: `tests/process/ce-connect-helper-ops.test.ts`

**Approach:**
- The request is bounded JSON: a list of entries, each with a full lowercase hex candidate id, a 12-hex revision, and run and attempt as digit strings. The helper validates the whole request before taking the lock. Exact duplicates collapse; two entries for one id that differ in any field reject the request.
- Under the state lock, for each entry, stamp only when all hold: the ledger has the id; the entry is open; `revisionOf(entry)` equals the request revision; the store has exactly one row for the id; that row has no `revision` key; its `runId` and `attempt` equal the request's.
- Skip reasons are fixed and distinct: no ledger entry, decided, revision moved, no stored row, more than one stored row, other origin, already stamped with this revision, already stamped with another.
- The answer lists stamped ids and skipped ids with reasons. A request where every entry is skipped is still an ok answer; only the run failures listed above are not. Logs carry counts and reasons, not the raw request.
- Add the operation to `OPS`, `REQUEST_OPS` and `CE_CONNECT_USAGE`, after `verify-provenance`, which keeps the pinned usage-order assertions true.

**Patterns to follow:**
- `applyTicksOp` and `parseTicksRequest` in `src/ce-connect-helper.ts`
- `renderReport` in `src/lib/connect-ci.ts` for the lock and the atomic write

**Test scenarios:**
- Happy path: a store with an unversioned row whose run and attempt match, and an open ledger entry with the request's revision -> the row gains that revision, and a following `renderReport` shows it with boxes and a manifest entry.
- Happy path: the file after the operation differs from the file before only by the added `revision` keys; an unrelated row with an invalid field is still present, byte for byte.
- Happy path: `firstShown` on the stamped row is unchanged, and the row is not counted as new on a later report date.
- Edge case: the same id with the other run's revision (the two-run candidate) -> skipped as revision moved, nothing written.
- Edge case: stored row from another run or attempt -> skipped as other origin.
- Edge case: row already stamped with the same revision -> skipped, no write; with another revision -> skipped, no write.
- Edge case: decided entry, missing entry, missing row -> each skipped with its own reason.
- Edge case: three entries, one eligible -> one stamped, two skipped, one write.
- Edge case: a second run of the same request -> all skipped as already stamped, file untouched.
- Error path: malformed request, conflicting entries for one id, uppercase or short hex, numeric run -> `invalid-request`, nothing read under lock.
- Error path: unreadable store, unreadable ledger, busy lock, result over the size bound -> failure, file untouched.
- Integration: after stamping, a tick on the restored row's box in a later report body is accepted by `applyTicks`; an unversioned tick is still refused.
- Existing tests under `describe('text from before revisions')` and "an open candidate whose report details were stored before revisions" stay unchanged and pass.

**Verification:**
- The two process test files pass, `bun run ce-connect-helper:build` leaves no drift, and the gates in `AGENTS.md` pass.
- Fixtures use real `source@<projectKey(root)>` roles and real project keys; the shared `entryOf` fixture does not.

### U2. Opt-in workflow input and step

- [ ] U2

**Goal:** A manual dispatch of the scheduled workflow can pass the verified list to the operation in `prepare`.

**Requirements:** R1, R4, R5

**Dependencies:** U1

**Files:**
- Modify: `.github/workflows/connect.yaml`
- Modify: `.github/workflows/connect-scheduled.yaml`
- Modify: `docs/src/content/docs/guides/cross-project-connections.mdx`
- Test: `tests/process/connect-workflow.test.ts`
- Test: `tests/unit/connect-scheduled-workflow.test.ts`

**Approach:**
- The wrapper gains one `workflow_dispatch` string input and forwards it; on `schedule` it forwards an empty string. The callee declares the input as an optional string with no default.
- In `prepare`, directly after "Recheck cached state", a step runs only when the input is non-empty. It first checks the installed helper's usage text for the operation and fails with the resolved version if it is absent; this check does not inherit the Systematic-caller exemption of "Check helper capability". It then runs the operation with the state root exported and fails the job on a non-ok answer.
- The step fails when the cache was not restored, because an empty store would report five misleading skips.
- "Validate configuration" reads the new input, as it does every declared input.
- Job permissions do not change.

**Patterns to follow:**
- "Check helper capability" and "Record ticks" in `.github/workflows/connect.yaml`
- The pinned `OPTIONAL_INPUTS`, `EXPECTED_INPUT_VARIABLES` and `EXPECTED_LITERAL_INPUTS` lists in the two workflow test files

**Test scenarios:**
- Happy path: with the input set and a seeded state, the step calls the operation and the store in the hand-off carries the stamp.
- Happy path: with an empty input, the step does not run and the helper is not called.
- Edge case: a caller that omits the input gets an empty string and no step.
- Error path: installed helper without the operation -> the step fails before the agent job, naming the version.
- Error path: cache miss with the input set -> the step fails.
- Error path: the operation answers not ok -> the job fails.
- Integration: the input lists, the wrapper's `with` keys and the pinned job permissions still match the tests' expectations, with the new input added and nothing else changed.

**Verification:**
- Both workflow test files pass. Every `uses:` is still pinned to a full SHA, and the workflow names no repository.

### U3. Run the recovery once

- [ ] U3

**Goal:** The five rows are stamped in the live state and show boxes on the report.

**Requirements:** R1, R2, R3

**Dependencies:** U1 and U2 merged, and a release containing U1 published and named at the top of `CHANGELOG.md` on the dispatched commit.

**Files:** None in the repository.

**Approach:**
- Build the request from the two saved artifacts with the repository's `revisionOfCandidate`, one entry per row:

| Candidate | Run | Attempt | Revision |
|---|---|---|---|
| `594f39bd…` | 44683122566 | 1 | `816deea4cb1c` |
| `6ca295dd…` | 44683122566 | 1 | `b63053229ac9` |
| `3d26fbaa…` | 44797539689 | 1 | `f4a6e4fbcc73` |
| `522b54db…` | 44797539689 | 1 | `69c78617b1ac` |
| `7393e7f8…` | 44797539689 | 1 | `2d916aeee61a` |

- Before dispatch, record the newest `connect-v1-` cache key and the report issue body.
- Confirm the published package's `connect.mjs` lists the operation.
- Dispatch the scheduled workflow with the request. Read the step's answer: stamped and skipped ids with reasons.
- After the run, confirm the new cache key was saved and that each stamped row appears on the report with unchecked boxes. The report lists open rows oldest first, and these five are among the oldest, so the size cap cuts newer rows before them. A stamped row that is cut stays stamped and appears once older rows are settled.
- No boxes are ticked on the report between the dispatch and the new report being posted. Restored older rows can push newer rows past the size cap, and a late tick on a displaced row has no box to carry forward.
- A failed run is repeated with a fresh dispatch, never by re-running failed jobs of an earlier run. A re-run reuses that run's hand-off, which predates the stamp.
- If a later job fails before the cache save, dispatch again; a repeat is safe. If rows were skipped, record the reasons and apply R6.

**Test expectation:** none -- an operational run; U1 and U2 carry the tests.

**Verification:**
- Each of the five rows is on the report with boxes and in its manifest, or is stamped and cut by the size cap, or has a recorded skip reason.
- No box is ticked to test the repair: a tick settles a real proposal. U1's test covers tick acceptance; the first real decision the owner makes confirms it live.

### U4. Remove the operation, the input and the step

- [ ] U4

**Goal:** The temporary code is gone and nothing else changes.

**Requirements:** R6

**Dependencies:** U3 complete

**Files:**
- Modify: `src/lib/connect-ci.ts`, `src/ce-connect-helper.ts`, `skills/ce-connect/scripts/connect.mjs` (generated)
- Modify: `.github/workflows/connect.yaml`, `.github/workflows/connect-scheduled.yaml`
- Modify: `ARCHITECTURE.md`, `STRUCTURE.md`, `src/lib/AGENTS.md`, `docs/src/content/docs/guides/cross-project-connections.mdx`
- Test: `tests/process/connect-ci.test.ts`, `tests/process/ce-connect-helper-ops.test.ts`, `tests/process/connect-workflow.test.ts`, `tests/unit/connect-scheduled-workflow.test.ts`

**Approach:**
- Remove the wrapper input and forwarding, the callee input, the step and its probe, the operation and its tests, in one change.
- Keep the cache key, the stored `revision` field, the renderer and the tick rules as they are.

**Test scenarios:**
- Happy path: a store holding stamped rows still renders them with boxes after the removal.
- Integration: the pinned input lists and usage-order assertions match the state before U1 and U2.

**Verification:**
- The usage text no longer lists the operation, and the process and workflow tests pass.

---

## System-Wide Impact

- **Interaction graph:** `prepare` patches the store; the existing hand-off carries it to `run` and `render`; `render-report` rewrites the store and "Save ledger cache" persists it.
- **Error propagation:** a failed opt-in step fails `prepare`, so no agent work is paid for. Scheduled runs never reach the step.
- **State lifecycle risks:** the cache save comes before report posting. A red job after the save can leave the stamp cached, and a repeat is then a no-op. A workflow revert does not undo a saved cache.
- **API surface parity:** the reusable workflow gains one optional input for the life of this plan. An external caller that passes it must drop it before U4 lands.
- **Unchanged invariants:** job permissions, cache identity, the suppression of unchanged re-proposals, and the refusal of unversioned and stale ticks.

---

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| A stored bundle is from a run other than the one verified | The run and attempt check skips it; the row stays hidden and the skip is reported |
| A ledger entry's revision moved since verification | The revision check skips it; this is the correct outcome |
| The workflow step lands before the release holding the operation | The step runs only on a non-empty input, and its probe fails that dispatch with the version |
| Restored rows push newer rows past the report size cap | Existing behaviour: open rows are listed oldest first and the rest are counted as hidden; check the posted report after U3 |
| A restored row links to a run artifact that expires on 2026-12-20 | Accepted: the row's text and boxes do not depend on the artifact; local copies are kept until U4 |
| The patch changes unrelated rows | Raw JSON patch, covered by a byte-level test |
| Tracking an in-workflow artifact download deadline | Declined — covered by offline verification; the workflow reads no artifact |
| A text digest to bind the stored row to the artifact | Declined — covered by the run and attempt check; only the renderer writes a bundle |

---

## Documentation / Operational Notes

- U1 changes the released helper, so its PR title publishes a patch release. U2 changes workflows only. U4's helper removal publishes another patch.
- Workflow changes need the maintainer's approval.
- The guide gains the input in U2 and loses it in U4.

---

## Sources & References

- Related code: `src/lib/connect-ci.ts`, `src/lib/connect-state.ts`, `src/ce-connect-helper.ts`, `.github/workflows/connect.yaml`
- Related past work: `docs/plans/2026-11-20-001-feat-reusable-connect-workflow-plan.md`, recorded as completed. It defines the wrapper and callee split this plan adds one input to.
- Related past work: `docs/plans/2026-11-24-001-fix-connect-version-from-callee-changelog-plan.md`, recorded as completed. It sets the release order U3 depends on.
- Related PRs/issues: #1468, #1717
