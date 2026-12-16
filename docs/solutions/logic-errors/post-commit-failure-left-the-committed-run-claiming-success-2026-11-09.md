---
title: A failure after the commit point left the committed run claiming success, and a failed step could leave the lock held
date: 2026-11-09
category: logic-errors
module: ce-connect
problem_type: logic_error
component: tooling
symptoms:
  - "The committed digest and run record said `Outcome: complete` while the reply said `Connect degraded` because the ledger could not be written"
  - "A ledger that grew past 16 MiB was written successfully and then could not be read back"
  - "A degraded run that could not read one project dropped that project's coverage records, so the sweep repeated work"
  - "An invalid `validate` request left the run's lock held, and the next `begin` answered busy until `ledger unlock`"
root_cause: logic_error
resolution_type: code_fix
severity: high
tags: [ce-connect, two-phase-publish, commit-point, post-commit-failure, lock-release, ledger, truthful-artifacts]
---

# A failure after the commit point left the committed run claiming success, and a failed step could leave the lock held

## Problem

`publish` commits a run by renaming `runs/<id>.tmp/` to `runs/<id>/`, then rewrites the ledger, then releases the lock. Everything after the rename can fail, and the first version had no way back to the artifact it had already committed. The run directory is what a person reads later, so it must not say `complete` when bookkeeping failed. The same family of mistake in a neighbouring path left the lock held.

## Symptoms

- With the ledger write failing after the rename, the helper's reply said `Connect degraded` with the reason `ledger-write-failed`. The committed `digest.md` said `Outcome: complete`, and `run.json` had `"outcome": "complete"`.
- The ledger was written without checking its size against the 16 MiB limit that the reader enforces (`MAX_LEDGER_BYTES`). Once it crossed the limit, `publish` reported success and every later read failed, and `ledger clear` was the only way out, which discards the history.
- A run that could not inventory one project published a partial rule index. The coverage update then dropped every coverage record that was absent from that index, including the unreadable project's, so when the project came back its rules looked new.
- An invalid `validate` request (a body that parsed, with `batches: 'not-a-list'`, for example) returned `invalid-request`. The lock taken at `begin` stayed held, and the next `begin` returned `busy`.

## What Didn't Work

- **Changing only the reply.** The first version set the final outcome to `degraded` after a ledger failure and rendered the summary from the model it had built before the commit. The reply and the files disagreed, and the files are what stay on disk.

## Solution

**Rewrite the committed artifacts to say what happened.** `commitRun` publishes, then if the ledger was not written it adds the degrade reason `ledger-write-failed`, rebuilds both files from the same model with the outcome `degraded`, and replaces them in place (`src/ce-connect-helper.ts:2422-2536`). The replacement is `rewriteRunFiles`: each file is written to a temporary name inside the run directory and renamed over the original, owner-only, and only for names already in the run (`src/lib/connect-state.ts:1927-1954`). The reply also carries `runRecordCurrent: false` if even the rewrite failed, so the caller knows the run directory may be stale. `import` does the same: the plan it hands to `insertImportRun` carries the replacement files, and `insertImportRun` rewrites the committed run while it still holds the lock (`src/lib/connect-state.ts:2072-2129`; the plan is built in `importWrite`, `src/ce-connect-helper.ts:3320-3397`). The import answer stays a `ledger-write-failed` failure, and carries `runRecordCurrent: false` if the rewrite failed.

**Check the size before replacing the ledger.** `writeLedger` serializes first and throws if the text is over the limit the reader accepts, so the file on disk stays the one that can be read (`src/lib/connect-state.ts:1213-1219`). `publishRun` turns that into `ledger: { written: false }`, which the step above reports. A `decide` that would grow the ledger past the limit fails with `write-failed` and keeps the old file.

**Prune coverage only where the run saw everything.** The coverage update carries three fields: the projects that were inventoried in full (`prunable`), rules whose files were skipped or changed (`retain`), and whether records with no project key may be dropped (`pruneUnattributed`). Ordinary pruning drops a record only if its rule is absent from a project that was read in full, and keeps records of incompletely inventoried projects. Records with no project key follow `pruneUnattributed`. If coverage exceeds its cap (`MAX_COVERAGE`, 20,000), the oldest records of any selection are still evicted first, and only the coverage the run has just recorded is exempt (`applyCoverage`, `src/lib/connect-state.ts:1682-1748`; the scope is built in `scanAll`, `src/ce-connect-helper.ts:1169-1214`). A truncated inventory, or skipped files that cannot all be named, make a project not prunable.

**Say whether the lock was released, on every failure.** `releaseAndFail` releases the lock and puts `lockReleased` in the reply (`src/ce-connect-helper.ts:1103-1117`). A `validate` request that cannot be used but still names a valid lock handle goes through `refuseValidate`, which releases that lock (`src/ce-connect-helper.ts:2152-2175`). When the handle itself cannot be read, or the run or nonce is not the caller's, the reply says `lockReleased: false`. The skill acts on that field: it runs `ledger unlock` for its own run only when a failed `validate` does not confirm release (`skills/ce-connect/SKILL.md:192`, `skills/ce-connect/references/headless-and-outcomes.md:141`).

## Why This Works

A committed artifact is a statement to a later reader. Once it is committed, the only honest options are to make it true or to say it is unreliable, and the rewrite makes it true. The size check makes the write a precondition and not a hope: an operation that succeeds into a state its own reader rejects has failed, whatever it reports. Coverage pruning needs a reason to forget, and "the run did not see it" is not one. The lock reply turns an invisible state into a field a model can act on without guessing.

## Prevention

- **Break the step after the commit and read the files.** The test makes the ledger path a directory after the rename, runs `publish`, and then reads the committed `digest.md` and `run.json`: both must show `degraded` and `ledger-write-failed`, the reply summary must say so, and the directory must hold exactly the two files with mode 0600 and no temporary file (`leaves the committed digest and run record showing the final outcome` and `rewrites both files in place, owner-only, with no temporary file left`, in the group `a ledger write that fails after the run committed` in `tests/process/ce-connect-helper-ops.test.ts`).
- **Break the same step in `import`.** The import test makes the ledger path a directory after the rename, then reads the committed `digest.md` and `run.json`: both must show `degraded` and `ledger-write-failed`, and a second case removes the digest first and expects `runRecordCurrent: false` (the group `a ledger write that fails after the import run committed` in `tests/process/connect-import.test.ts`, and `says the run directory may be stale when the rewrite fails too` in it).
- **Make the limit testable.** A test helper that writes a ledger near the limit lets the tests assert that a publish and a decision that would cross it fail and leave the old file byte for byte (`refuses a publish that would grow the ledger past the limit and keeps the old file` and `refuses a decision that would grow the ledger past the limit and keeps the old file`, in the group `the ledger size limit` in `tests/process/ce-connect-helper-ops.test.ts`).
- **Test recovery, not just loss.** The coverage test renames a project's `.git` away, runs, and asserts that the coverage of the unreadable project survives, restores it, and asserts it is still there. A companion case asserts that coverage for a learning deleted from a healthy project is still dropped (the group `coverage kept across runs that could not read everything` in `tests/process/ce-connect-helper-ops.test.ts`, with `keeps the coverage of a project that failed to inventory, until it recovers` and `still drops the coverage of a learning that was removed from a healthy project`).
- **Give each failure path a lock assertion.** The three `validate` failures each assert the `lockReleased` value, and the one with an unreadable handle asserts that the next `begin` is `busy` until `ledger unlock` (the group `a validate request that cannot be used` in `tests/process/ce-connect-helper-ops.test.ts`, with `says the lock was not released when the handle cannot be read, and the next begin is busy until unlock`).
- **Design rule.** For any two-phase publish, write down the failure of each step after the commit and name the artifact that will tell the truth about it. If a step can fail and the lock is held, the reply must say whether it was released.

## Related Issues

- [Run state for a model-invoked helper](../best-practices/run-state-for-a-model-invoked-helper-2026-11-09.md): the lock and the rename-as-commit design this builds on.
- [A fail-closed component reports its own state, not the failure that caused it](../workflow-issues/fail-closed-components-report-their-own-state-2026-08-23.md): the same instinct, applied to a dependency.
