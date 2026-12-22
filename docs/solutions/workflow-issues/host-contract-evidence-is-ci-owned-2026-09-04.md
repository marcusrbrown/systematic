---
title: "Host-contract evidence is CI-owned: nobody re-runs the suite by hand"
module: ".github/workflows/main.yaml host-contract jobs + scripts/host-contract-guard.ts + scripts/lib/opencode-pin.ts"
date: 2026-09-04
last_updated: 2026-12-18
problem_type: workflow_issue
component: testing_framework
severity: medium
tags:
  - renovate
  - opencode-ai
  - bunx
  - host-contract
  - skip-vs-fail
  - systematic-require-opencode
  - ci-gate
  - evidence-pin
applies_when:
  - "Renovate opens an OpenCode bump PR (a CLI pin in scripts/opencode-host-pins.json, or the @opencode-ai/* or @opencode/* devDependencies that move with it)"
  - "Deciding whether a pin bump needs a manual suite re-run before merge"
  - "An OpenCode-gated integration test skips unexpectedly and the job still looks green"
  - "Reviewing whether host-coverage evidence for a claim is still valid at the current pin"
---

# Host-contract evidence is CI-owned: nobody re-runs the suite by hand

## Context

[`version-pinned-evidence-must-be-reproven-2026-08-16.md`](version-pinned-evidence-must-be-reproven-2026-08-16.md)
established the invariant this doc keeps: evidence gathered against one pinned
OpenCode version is not evidence at another. That invariant survives unchanged.
What it prescribed as the *mechanism* — a human bumping the pin, then manually
running `bun test tests/integration/eval-runner.test.ts tests/integration/eval-artifact.test.ts
tests/integration/eval-fixture.test.ts` as a tracked background process and
recording the pass count in a doc — no longer exists. It was replaced by a
required CI job across four PRs: #916, #928, #930, #931 (plus three real-host
fixes the job itself caught: #932, #933, #936).

The pins live in exactly one file, `scripts/opencode-host-pins.json`: `v2` (the
`@opencode/cli` release), `v2Floor` (the oldest v2 release the package
supports), `v1` (the current `opencode-ai` release) and `v1Floor` (the oldest v1
release the package supports). `readOpencodeHostPins()` reads
them and rejects anything that is not an exact version
(`scripts/lib/opencode-pin.ts:169-189`). Each CLI pin is tied to the SDK and
plugin devDependencies in `package.json` that move with it, and
`tests/unit/opencode-pin.test.ts` fails when the two sides differ. A Renovate
regex manager bumps `v2` and `v1` and never a floor
(`.github/renovate.json5`). The ce:connect host-support rows in
`src/lib/connect-config.ts` are floors: the lowest version where the
researcher's limits were observed. They do not follow the pins, no Renovate
manager reads them and no test compares a row with a pin. The host jobs on a
pin PR re-prove the limits at the new version, and a release where that proof
fails goes on the known-bad list in the same file. `readOpencodeSdkPin()` returns the v1
current pin (`scripts/lib/opencode-pin.ts:204-206`). `EXACT_OPENCODE_VERSION` is resolved
from the pin file for the host line the run targets
(`EXACT_OPENCODE_VERSION` in `tests/integration/fixtures/opencode-host.ts`), not hand-edited (#916).

The v1 host is launched through `bunx opencode-ai@<pin>`, never a bare
`opencode` on `PATH` and never `npx` (#928). The v2 host is not launched through
`bunx`: CI installs the committed lock in `scripts/host-locks/opencode-v2` with
`npm ci --ignore-scripts`, runs the locked platform package's binary by absolute
path, checks that `opencode --version` reports the pin, and hands that path to
the suite as `SYSTEMATIC_OPENCODE_V2_BIN` (the `Install the OpenCode v2 CLI at
its pin` step in `.github/workflows/main.yaml`; HARNESSES.md `OC2-HOST`). A v2 run
with no binary configured throws (`opencodeLauncherArgv`).
`probeOpencodeAvailability()`
(`scripts/lib/opencode-availability.ts:275-355`) runs the launcher with
`--version` under a caller-built, isolated env and classifies the result as
`available`, `mismatch`, or `unavailable` — it never throws and never
memoizes. Every fixture-consuming suite wraps it in a memoizing
`isOpencodeAvailable()` (`tests/integration/fixtures/opencode-host.ts`).

The evidence itself is five job kinds in `.github/workflows/main.yaml`:

- `host-contract-gate` runs the path filter and exposes its verdict as the
  output `run`.
- `host-contract-shard` is a four-way matrix named `Host Contract v2 shard N/4`.
  Each shard sets `SYSTEMATIC_OPENCODE_HOST=v2` and
  `SYSTEMATIC_REQUIRE_OPENCODE_V2=1`, runs the v2 profile's files
  (`bun scripts/host-contract-guard.ts files --profile v2`) with
  `--shard=N/4 --timings=tests/integration/host-contract-timings.json` and a
  JUnit reporter, and uploads its report and log.
- `host-contract-v1-floor` (`Host Contract v1 floor`) and
  `host-contract-v1-current` (`Host Contract v1 current`) each run the v1
  smoke subset on one v1 pin through `bunx`, with
  `SYSTEMATIC_REQUIRE_OPENCODE_V1=1`, unsharded. The current job also runs the
  eval runner suite.
- `host-contract`, named `Host Contract`, is the aggregator. It always runs
  (`if: always()`) and judges all of the above.

`Host Contract` is a required status check in the `main` ruleset and in the
classic branch protection (`.github/settings.yml`), so a red `host-contract`
job blocks the merge of any pull request, including the release PR. For pull
requests the gate runs the suite only when a file the host jobs depend on changes, via its "Detect relevant path changes" step (`filters` in `.github/workflows/main.yaml`). The earlier filter listed `tests/**`, `registry/**` and `.github/**` whole, so a pull request that touched only a unit test, the Renovate config or a docs page ran the full suite (#1398). The current filter is the dependency closure of the host jobs' integration files plus their runtime inputs, and a unit test fails when the filter misses a closure file or carries an entry no closure file needs (`hostContractDependencyClosure` in `tests/unit/host-contract-workflow.test.ts`). On push to `main`
the suite does not run and the gate reports it as not required: the release
gate reads the check runs on the release PR's head
(`scripts/release/gate-decide.ts`), and the strict up-to-date merge policy
(`.github/settings.yml`) means `main` receives a tree that was already tested.
A Renovate OpenCode-group bump touches `package.json`, so it always triggers
the suite.

## Guidance

**A Renovate OpenCode bump is proven at the pin it proposes when the required
`host-contract` job is green on that PR. Nothing else re-proves that, and
nothing else needs to.** There is no follow-up command to run, no pass count to
transcribe into a doc, and no background process to babysit — the job already
did that, against the exact pin the PR proposes, on a clean checkout.

CI proves the current pin only. The host jobs run the v1 floor, the current v1
pin and the current v2 pin; no job runs the v2 floor. The v2 floor, and the
older side of an assertion gated on a host version, are checked by a local run
(see [`assert-per-host-version-on-a-pin-bump-2026-12-18.md`](../best-practices/assert-per-host-version-on-a-pin-bump-2026-12-18.md)).

**Green is evidence only when the suite actually ran.** A skipped required
check reads as passing, so the aggregator always runs, and it states its own
verdict. It fails unless the gate succeeded. When the gate says the suite was
not required (a docs-only PR the path filter excludes, or a push to `main`),
it reports success with a notice. When the suite was required, it fails unless
every host job and every shard succeeded; a skipped or cancelled job is not a pass. A green
check on an unrelated PR is not host evidence; it is the aggregator correctly
declining to require the suite. This never undermines a Renovate OpenCode bump
specifically: the path filter includes `package.json`, which a pin bump always
touches (and `bun.lock`, which it touches in practice), so that PR's
`host-contract` green always means the suite ran. The qualifier matters for
any other PR whose green check might be mistaken for host coverage.

### Skip-vs-fail is the mechanism that makes this safe

The same fail-closed/fail-open split applies in both environments, but the
consequence differs by design:

- **Locally**, a missing or version-mismatched host (`bunx opencode-ai@<pin>`
  for v1, the configured `SYSTEMATIC_OPENCODE_V2_BIN` for v2) is a
  **named skip**. `isOpencodeAvailable()` returns `false`,
  `describe.skipIf(!isOpencodeAvailable())` skips the suite, and the skip
  reason names the classification and captured stderr
  (`opencodeAvailabilityReason()`). `bun test tests/unit` and the required
  `test` job never spawn the launcher at all, so nothing about local
  development requires a live host.
- **In CI**, the require flag is set only by the host jobs:
  `SYSTEMATIC_REQUIRE_OPENCODE_V2=1` by the v2 shards and
  `SYSTEMATIC_REQUIRE_OPENCODE_V1=1` by the two v1 jobs. (The unsuffixed
  `SYSTEMATIC_REQUIRE_OPENCODE=1` requires whichever host the run targets.)
  Every fixture-consuming suite calls `requireOpencodeAvailable()`
  (`scripts/lib/opencode-availability.ts:376-385`) at module scope right after
  `isOpencodeAvailable()`. When the classification is not `available`, that
  call throws — a module-scope throw fails the file to load, Bun reports it as
  a suite error, that job goes red, the aggregator goes red with it, and the
  required `Host Contract` check blocks the merge. There is no path where a missing host quietly skips in CI.

That module-scope throw covers a missing or mismatched host, but not a
narrower failure: a single `test.skipIf(...)` inside an otherwise-loaded file
skipping for an unrelated reason while the job still reports green. The
aggregator closes that gap by running `scripts/host-contract-guard.ts`, a
standalone, unit-tested script (extracted from an inline heredoc in #949) — not
YAML. It runs once per profile (`v2`, `v1-floor`, `v1-current`) in three steps,
"Guard v2 / v1 floor / v1 current skipped tests and pass floor"
(`.github/workflows/main.yaml`), each under `!cancelled()`, so a failed job still gets its diagnosis and one red profile
does not hide another. For the v2 profile it reads all four shards' reports and
logs as alternating `<junit> <log>` arguments and merges them with
`mergeEvidence()`: the union of produced files, every skipped case, and the
summed pass count. Each v1 profile is the one-shard case of the same rule. A shard whose log has no `<N> pass` line makes the
sum unknown, which fails as `no-pass-line`, and a missing or unreadable shard
report is a violation of its own. The guard parses the JUnit output
(`parseJUnitXml()`) and fails the job — `evaluate()` returns one or more
violations, and the script's CLI wrapper exits non-zero — on any of five
independent conditions over the merged evidence:

1. `missing-files` — an integration test file on the profile's list
   (`scripts/host-contract-guard.ts`'s `PROFILE_SUITE_FILES`; the union of the
   lists is `EXPECTED_SUITE_FILES`) produced no `<testsuite>` entry in any
   report, meaning `bun test` never actually ran it.
2. `unexpected-skips` — a skipped test case is outside the profile's exempt
   set. The v2 profile exempts nothing.
3. `missing-exempt-skips` — a known-exempt case did **not** skip. The
   exempt set (`scripts/host-contract-guard.ts`'s `EXEMPT_SKIPS`, today
   exactly one entry: the mixed-version test, which stays opt-in because
   running it would put a fetch of a published `@fro.bot/systematic` release
   on the path that gates publishing the next one) applies to the two v1
   profiles only, because that release loads only on a v1 host. It is
   bidirectional: it both permits that skip and asserts it happens. A future change that enables
   the mixed-version test without pruning the exempt set trips this branch
   instead of silently passing.
4. `no-pass-line` — no `<N> pass` summary line could be parsed from a shard's
   captured log. This fails independently of the floor below; a sum with an
   unreadable term never reaches the floor comparison.
5. `below-pass-floor` — the summed pass count is below the profile's floor in
   `PROFILE_PASS_FLOORS` (`scripts/host-contract-guard.ts`).

The combination — module-scope throw for "no host at all", five-way merged
guard for every shape of "host present but the run didn't actually cover
what it claims to" — is why "green with everything skipped" is not a
reachable state for this job. The bidirectional exempt check (condition 3)
makes that stronger than a permission list would: it is not enough for an
unexpected skip to be absent, the one expected skip must also be present, so
an exempt-set entry that silently stops applying is itself a red job.
Widening the exempt set or lowering the floor means editing
`scripts/host-contract-guard.ts`, a reviewed diff with its own unit tests
(`tests/unit/host-contract-guard.test.ts`), not a silent loosening.

## Why This Matters

The prior mechanism asked a person to notice a version bump, remember the
three-file command, run it as a tracked background process (the suite ran
long enough that the agent harness's ~7-minute foreground timeout couldn't
hold it), and transcribe a pass count into a doc by hand. Every one of those
steps could be forgotten or done against a stale checkout without anything
turning red. The new mechanism removes the person from the loop entirely: the
job runs on the PR that proposes the bump, against the exact proposed pin, on
a fresh checkout, and its own guard — not a human reading a summary line —
decides whether the count and skip set are acceptable.

The four PRs that shipped this surfaced three failure modes that only a real
host, not a mock, could catch: `opencode run` hanging on stdin EOF under
`bunx` (#932, fixed with `stdio: 'ignore'`), `process.emit('SIGINT', ...)`
reaching the test runner's own process instead of only the child under test
(#933), and the launcher's reported pid differing from the in-process pid
under `bunx` on Linux — because `bunx` execs in place on macOS but not
uniformly on Linux (#936). None of these would have been caught by a suite
that mocked the host, and none of them would have been caught by a person
running the old three-file command from memory instead of from a job
definition that pins the exact environment.

## When to Apply

- Reviewing a Renovate `OpenCode` group PR and deciding whether it is safe to
  merge.
- Writing or reviewing a doc that claims OpenCode host coverage at a specific
  version — check that the claim points at a `host-contract` job run, not at
  a hand-run command.
- An integration test unexpectedly skips in CI and `host-contract` is still
  green — that should not happen; if it does, the guard step or its exempt
  set is the first thing to inspect.
- Adding a new suite that reaches a real OpenCode host — it needs its own
  module-scope `isOpencodeAvailable()` + `requireOpencodeAvailable()` pair to
  inherit fail-closed behavior, and its file name needs adding to the
  profile list or lists that should run it in
  `scripts/host-contract-guard.ts` (every file under `tests/integration/` must
  be on at least one list, which `tests/unit/host-contract-guard.test.ts`
  checks). A file on the v2 list also belongs in the timings file; only the v2
  shards use it. Take its per-file times from CI: use each file's top-level suite time
  from the JUnit reports of the final green run, which each shard uploads
  as the `host-contract-v2-shard-N` artifact (the `Upload shard results` step in `.github/workflows/main.yaml`);
  test-case sums omit fixture setup and teardown and can record 0.
  Local times are a fallback for a file that has no CI run yet, and a CI value
  replaces them once one exists. A loaded local run skewed the times and
  reordered the files, which the shard split uses; an idle local run was not
  compared. If you must refresh
  locally, run `bun test` on the files from
  `bun scripts/host-contract-guard.ts files --profile v2` with
  `--timings=tests/integration/host-contract-timings.json --update-timings`,
  and set `SYSTEMATIC_OPENCODE_HOST=v2`, `SYSTEMATIC_OPENCODE_V2_BIN` and
  `SYSTEMATIC_REQUIRE_OPENCODE_V2=1`, on an idle machine. CI never writes it.
- Shard times drifting apart — one shard running well past the others means
  the committed timings no longer match the suite; refresh them from CI the
  same way. One shard cannot run shorter than the largest single file, so
  moving other files stops helping once that file sits alone in its shard.

## Examples

### Wrong: treat a pin bump like the old doc still describes

```bash
# Superseded — do not do this as the recovery for a Renovate OpenCode bump.
bun test tests/integration/eval-runner.test.ts \
         tests/integration/eval-artifact.test.ts \
         tests/integration/eval-fixture.test.ts
# ...then hand-transcribe "N pass" into a doc.
```

This suite no longer exists in this shape (Unit 3 deleted the no-op
host-version matrix test and replaced the hosted-model path with a scripted
provider), and even if it did, running it by hand duplicates work the
required job already does on every relevant PR.

### Right: let the required job be the evidence

Open the Renovate PR, wait for `Host Contract` to report a conclusion. Green
means the bump is proven at the new pin, not at the v2 floor or on the older side
of a version-gated assertion (a local run checks those); red means the guard, the
module-scope throw, or a real test assertion caught something, and the PR is
not ready to merge until it is fixed.

## Related

- [`docs/solutions/workflow-issues/version-pinned-evidence-must-be-reproven-2026-08-16.md`](version-pinned-evidence-must-be-reproven-2026-08-16.md) — superseded by this doc; the invariant it stated survives, the manual mechanism it prescribed does not.
- [`docs/solutions/integration-issues/availability-guards-must-check-executability-2026-08-16.md`](../integration-issues/availability-guards-must-check-executability-2026-08-16.md) — the same "report the real underlying condition, not a proxy" discipline `probeOpencodeAvailability()` follows.
- `docs/plans/2026-09-04-001-refactor-ci-owned-host-contract-suite-plan.md` — the plan that shipped this mechanism across Units 1-5.
- PRs: #916 (pin from `package.json`), #928 (bunx launcher + availability gate), #930 (scripted provider replaces hosted model), #931 (required `host-contract` job), #932/#933/#936 (real-host fixes the job caught), #1161 (four timed shards behind an always-running aggregator).
