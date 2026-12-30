---
title: Release notes narrative CI automation architecture
date: 2026-05-23
last_updated: 2026-12-29
category: best-practices
module: release-pipeline
problem_type: best_practice
component: tooling
severity: medium
applies_when:
  - Designing post-publish hooks that dispatch an LLM agent to enrich a just-shipped artifact
  - Running post-publish automation in its own `release: published` workflow (originally wired through `@semantic-release/exec`)
  - Dispatching a `workflow_call`-enabled GitHub Actions workflow from inside another workflow and waiting on the result
  - Splitting CI failure modes into narrative-not-applied (exit 2) and security-relevant (exit 1) classes
  - Identifying a dispatched workflow run reliably when the agent has multi-minute bootstrap time
  - Reasoning about `${...}` collisions between Lodash template rendering and bash parameter expansion
tags:
  - semantic-release
  - github-actions
  - workflow-call
  - workflow-dispatch
  - llm-in-ci
  - fail-soft
  - lodash-template
  - shell-extraction
  - run-identification
  - timestamp-polling
  - fro-bot
---

# Release notes narrative CI automation architecture

## Context

The v1 `release-notes-narrative` skill (shipped in v2.22.0) produces qualitatively-good release notes when an operator remembers to invoke it. v2.22.0's release cycle proved the manual-invocation gap inside its own publish: the initial auto-generated body was a one-liner, and the narrative version landed only after a manual skill run against the just-published tag. The fix needed to be automatic dispatch on every successful publish from `main`, without any operator-in-the-loop step.

Two architectural constraints shaped the design. First, `@semantic-release/github` does NOT publish in draft mode by default in this repo (no `draftRelease: true` in `.releaserc.yaml`), so the GitHub release is live the moment semantic-release finishes. Any post-publish narrative rewrite is editing an already-public artifact. Second, `release: published` event handlers fire AFTER the body is already visible, so a separate-workflow trigger creates a "bare-body blip" between publish and rewrite. v2.23.x accepted that by hooking `@semantic-release/exec`'s `successCmd` inside the Release job, but a non-zero exit there could not mark the publish as failed and fail-soft outcomes exited 0, so a release could keep its raw notes with a green run (issue #1089). The narrative now runs in its own `release-notes.yaml` workflow on `release: published`, accepting the blip in exchange for a visible, retryable result.

The v1 skill's procedure (`.agents/skills/release-notes-narrative/SKILL.md`) is the canonical implementation for both manual and CI runs. v2 does not fork the procedure or introduce a CI-specific render path. The skill stays the single source of truth; CI just dispatches it.

## Architecture

The narrative runs in its own workflow, triggered by the `release: published` event that semantic-release's publish causes. It is not part of the publish job, so a failed narrative is a red `release-notes.yaml` run rather than a failure buried in (or hidden from) the publish job. All coordination still happens through GitHub-native primitives (no external queues, no broker, no shared state):

```
.github/workflows/release.yaml: publish job (after the approved release PR merges; npm OIDC only)
  └─ npx --no-install semantic-release (gated config; the approved CHANGELOG.md entry is the notes)
      ├─ @semantic-release/commit-analyzer
      ├─ @semantic-release/exec (notes = approved entry; fails unless the version matches)
      ├─ @semantic-release/npm (publishes to npm)
      ├─ @semantic-release/github (creates GitHub release; body is live)
      └─ semantic-release-export-data (emits final outputs)

.github/workflows/release-notes.yaml (release: published, or workflow_dispatch with a tag)
  └─ narrate job (contents: read + actions: write; references no secrets, uses github.token)
      ├─ check release author (vars.RELEASE_AUTHOR_LOGIN || 'systematic-release[bot]'); mismatch ends cleanly on release, fails on dispatch
      ├─ validate tag shape (and, on dispatch, an existing published release)
      ├─ checkout (persist-credentials: false)
      ├─ scripts/dispatch-release-notes.sh "$TAG":
      │   ├─ RELEASE_VERSION = $1
      │   ├─ validate against semver regex          ← reject malformed tags
      │   ├─ already narrated (body starts with ## What's new)? exit 0, no dispatch
      │   ├─ CORRELATION_ID = $(uuidgen)            ← unique per dispatch
      │   ├─ DISPATCH_EPOCH = $(date +%s)           ← captured BEFORE dispatch
      │   ├─ gh workflow run --ref main fro-bot.yaml \
      │   │     -f prompt=<release-notes-narrative-prompt> \
      │   │     -f correlation-id=$CORRELATION_ID
      │   ├─ poll up to 180s: gh run list --event=workflow_dispatch \
      │   │     | jq 'createdAt > $DISPATCH_EPOCH' | newest wins
      │   ├─ timeout 3000 gh run watch $RUN_ID   ← no --exit-status; the outcome comes from the run conclusion
      │   ├─ fetch conclusion + log (ANSI-stripped); security checks
      │   └─ re-read release body: exit 0 only if it starts with ## What's new
      └─ gh workflow run docs.yaml --ref main -f tag="$LATEST"   ← latest release, not $TAG; only if the script exited 0

fro-bot.yaml (workflow_dispatch, mode=release-notes; two jobs)
  ├─ fro-bot job (github.token, read-only; no PAT)
  │   ├─ validate dispatch inputs (correlation-id and release-tag shape)
  │   ├─ checkout main with github.token; seed github-actions[bot] Git identity
  │   ├─ fro-bot/agent action (isolate-agent, response-mode: none, github-token: github.token)
  │   │   ├─ idempotency check: if existing body starts with ## What's new, write nothing
  │   │   ├─ load .agents/skills/release-notes-narrative/SKILL.md
  │   │   ├─ run skill Steps 1-11 against the target tag, ending at the preflight
  │   │   └─ write the full body to .context/release-notes/candidate.md (no release edit)
  │   ├─ stage: bun scripts/release-notes-candidate.ts stage   ← copy to $RUNNER_TEMP
  │   └─ upload-artifact (retention-days: 1) → job output candidate-artifact-id
  └─ apply-release-notes job (needs: fro-bot; fresh runner; github.token except the last step)
      ├─ checkout default branch; scripts/validate-release-target.sh (tag, published, release author)
      ├─ narrated: body starts with ## What's new? job succeeds, nothing else runs
      ├─ no candidate-artifact-id? fail `candidate-missing`
      ├─ download by artifact ID into an empty directory
      ├─ validate (no token): bun scripts/release-notes-candidate.ts validate
      └─ apply (FRO_BOT_PAT, this step only): validate again, gh release edit --notes-file,
         re-read the body, require it to equal the candidate (normalized)
```

The shell logic lives in `scripts/dispatch-release-notes.sh`, invoked from `release-notes.yaml`. See "External script for shell logic" in Key Design Decisions for why the logic is not inlined. The script originally ran from `@semantic-release/exec`'s `successCmd` inside the publish job; it moved to its own workflow so that its exit status is visible and the docs rebuild can be gated on a verified narrative. The candidate checks and the release edit live in `scripts/release-notes-candidate.ts` (subcommands `stage`, `narrated`, `validate`, `apply`), which is unit-tested and needs only Bun and `gh`.

## Key Design Decisions

### Exit 0 only when the narrative landed; 2 for not-applied; 1 for security

**Supersedes the original fail-soft design**, where narrative-generation failures exited 0 and only security-class failures exited 1. A green run with an untouched raw body (the v3.21.7 case, where the agent was denied writes to `/tmp/opencode` and gave up) made the failure invisible.

The script exits 0 ONLY when the release body, re-read at the end, starts with `## What's new`. That covers both an already-narrated release (checked before dispatch, so no run is spent) and a successful rewrite. The old `BODY_LEN >= 200` heuristic is gone; the marker replaces it.

Every other non-security outcome logs `::error::narrative-not-applied: <reason>` and exits 2: dispatch failure, run not found, timeout, `cancelled`, generic `failure` conclusion without security signals, unknown future conclusion values, and a `success`/`neutral` conclusion whose body is unchanged or lacks the marker.

Security-relevant failures exit 1 with `::error::`: an unexpected `gh run watch` exit, HTTP 401/403, "Bad credentials", "Resource not accessible", "permission denied", `action_required` conclusion (policy gate), `skipped` conclusion (branch protection blocked dispatch).

The split between 1 and 2 keeps security signals distinguishable from "the narrative just did not land". Because `release-notes.yaml` triggers the docs rebuild only after this script exits 0, both classes leave the run red and skip the docs dispatch. The release itself has already shipped to npm and GitHub, so a red run never affects publishing; re-narrate with a manual dispatch of `release-notes.yaml` for the tag.

The agent is told a single scratch directory, `.context/release-notes` at the repository root of its checkout, that it may write to. `fro-bot.yaml` runs the agent with `isolate-agent: true`. In that sandbox `$RUNNER_TEMP` is read-only, so the earlier `$RUNNER_TEMP/fro-bot-response/release-notes` path failed the narration: the agent reported "scratch directory is on a read-only filesystem" and changed nothing (run 43789455290, dispatched run 43789463447). The `fro-bot-response` directory is also created only for `file-convention` delivery, and `workflow_dispatch` uses `model-gh` delivery, so that path was not writable in either mode (read from fro-bot/agent at `637173d4`, not run live). The checkout is writable in both modes and needs no `external_directory` allowance, and `.context/` is already gitignored, so nothing dirties the tree. The agent runs on a different runner than the dispatcher, so the prompt names the path relative to the repository root and tells the agent to resolve the absolute path with `git rev-parse --show-toplevel` before using file tools, which need absolute paths. The dispatcher creates nothing; the agent runs `mkdir -p`. A scratch path outside the checkout fails the narration with "file-edit access to the required scratch directory was denied" or a read-only-filesystem error.

### Only the apply step holds `FRO_BOT_PAT`

Release-notes generation holds no write credential. One predicate, `workflow_dispatch` with `inputs.mode == 'release-notes'`, selects `github.token` for both the `fro-bot` job's checkout and the `fro-bot/agent` `github-token` input, and sets `response-mode: none`. The predicate reads only `github.event_name` and the dispatch inputs, so no earlier step can flip it. The agent can read but cannot edit a release, and the prompt tells it to write the candidate and stop. Every other trigger of `fro-bot.yaml` keeps `secrets.FRO_BOT_PAT`.

In the `apply-release-notes` job every step uses `github.token` (`contents: read`) except `apply`, whose `GH_TOKEN` is `secrets.FRO_BOT_PAT`. The job runs no agent and no code from the release or the agent job: it checks out the default branch on a fresh runner, and the candidate is untrusted data until `validate` passes. The workflow-level `permissions: contents: read` applies to the auto-generated `GITHUB_TOKEN` only; it does NOT block `gh release edit` calls that explicitly use the PAT, which is why the edit uses the PAT. `FRO_BOT_PAT` needs `releases: write` (or `contents: write`); v2.22.0's manual `gh release edit` showed write success under it.

The `release-notes.yaml` workflow itself references no secrets: it uses `github.token` with `contents: read` and `actions: write` only, to dispatch `fro-bot.yaml` and `docs.yaml` and read their runs. `fro-bot.yaml`'s `workflow_dispatch` path has no actor restriction, so `GITHUB_TOKEN` can dispatch it.

### Candidate hand-off between the two jobs

- **The agent writes a full candidate body.** The agent keeps the skill's whole-body contract and writes `.context/release-notes/candidate.md`; it never edits the release.
- **`stage` moves the file out of the hidden scratch tree.** `.context/` is a hidden path, and upload-artifact skips hidden files by default. `stage` checks that the candidate is a regular, non-empty file under the size cap with no symlink anywhere on its path, copies it to `$RUNNER_TEMP`, and only the copy is uploaded. A missing or rejected candidate sets `exists=false` and does not fail the agent job; the apply job decides.
- **Hand off by artifact ID.** The upload step's artifact ID is the `fro-bot` job output `candidate-artifact-id`. The apply job downloads by that ID into an empty directory beside the checkout and requires exactly the expected file. The artifact name carries the correlation id and run attempt, and retention is one day. An apply-only re-run keeps the producer's output until the artifact expires.
- **The dispatcher passes `release-tag`.** `dispatch-release-notes.sh` sends the tag as a dispatch input, `Validate dispatch inputs` requires a valid tag shape in release mode, and the apply job reads the tag from the input and the target check, never from the prompt. The tag reaches every script through `env`, never inline in `run:`.
- **Step order in the apply job.** Target check (`validate-release-target.sh` with `EVENT_NAME=workflow_dispatch`, `INPUT_TAG`, `REQUIRE_LATEST=false`; an ineligible release fails the job); `narrated` (an already-narrated release is a success and every later step skips, even when no candidate exists); `candidate-missing` when the agent job produced no artifact ID; download; `validate` with no token; `apply` with the PAT.
- **Outcomes.** Already narrated: success, no download. Missing or invalid candidate: the job fails with `candidate-missing` or `candidate-invalid: <rule>` and the release keeps its committed CHANGELOG body. Edit or re-read failure: `edit-failed` or `verify-failed`. Body differs after the edit: `verify-mismatch`. A failing apply job makes the child run conclude `failure`, which the dispatcher maps to exit 2. Failure messages name a rule or phase and never echo candidate or body text to the log.

### Timestamp-based polling with a run-name title match

**Supersedes the original "Correlation-token-based polling" design.** The first draft of v2 polled `gh run view --log` on each candidate run for a correlation token Fro Bot was instructed to echo as its first log line. This was production-tested in v2.23.3 and proven structurally unworkable: Fro Bot's OpenCode agent has a multi-minute bootstrap sequence (runner spin-up → full checkout → `bun install --frozen-lockfile` → model/auth setup → MCP server startup → OpenCode CLI launch) before any prompt-derived content reaches the run's logs. A 90-second log-scan budget (the budget at the time) completes long before the token ever appears in the logs. Mock-based integration tests with `mock-gh.sh` returned canned log content instantly, so the failure mode was invisible to the test suite — production caught what mocks could not.

The replacement design (landed in PR #434, verified on v2.23.4):

1. Capture `DISPATCH_EPOCH=$(date +%s)` IMMEDIATELY before `gh workflow run`.
2. Dispatch the workflow with the correlation UUID as a structured `-f correlation-id=$UUID` field (and embedded in the prompt as a secondary audit anchor).
3. Poll `gh run list --workflow=fro-bot.yaml --branch=main --event=workflow_dispatch --json databaseId,createdAt,displayTitle`.
4. Filter candidates with jq: `[.[] | . + {epoch: (.createdAt | fromdateiso8601)}] | map(select(.epoch > $cutoff and ((.displayTitle // "") | contains($cid)))) | sort_by(.epoch) | reverse | .[0].databaseId // empty`.
5. The first match is the dispatched run. `gh run list` reflects run-CREATION time, not first-log time, so the run is visible to the API as soon as registered — typically within 1–5 seconds.

The correlation id is what identifies the run. `fro-bot.yaml` sets `run-name` to `Fro Bot narrative <correlation-id>`, and the poll above matches the run's `displayTitle` on the id. The id is also still passed to `gh workflow run`, still declared on `fro-bot.yaml` as an optional input on both `workflow_dispatch:` and `workflow_call:` blocks (PR #433 added that declaration; without it, the API rejects the dispatch with `HTTP 422: Unexpected inputs provided: ["correlation-id"]` — the called workflow's input schema is validated at dispatch time regardless of whether the workflow body uses the value). The run object returned by the API has no `inputs` field, so the id cannot be read back from run inputs; the run title is the only place it appears.

This eliminates the bootstrap-time race entirely. Production runs see the dispatched run identified within 1–5 seconds of `gh workflow run` returning; the 180-second poll budget (raised from 90s) exists for GitHub backend hiccups, not for agent boot time. Same-second collisions in this repo's single-dispatcher topology are not a concern — `release-notes.yaml` is the only caller. If more dispatchers were to share `fro-bot.yaml`, the title match plus the epoch cutoff is the mechanism to harden.

### Lodash template, then bash

**Historical:** this applied while the script ran from `@semantic-release/exec`'s `successCmd`. The script now runs from `release-notes.yaml` with the tag passed through an `env:` var, so there is no Lodash surface; keep this in mind only if a semantic-release exec hook is reintroduced.

`@semantic-release/exec` resolves `${nextRelease.gitTag}` (and other context keys like `${nextRelease.version}`) via Lodash templating BEFORE handing the resulting string to the shell. After resolution, the bash block sees a literal value like `v2.23.0` — no shell variable expansion is happening at that point.

The implementer must use `${...}` for Lodash-template context keys and `$VAR` for runtime bash variables. Mixing the two in the same expression is a common source of bugs. The successCmd documents this in a header comment, and the integration test verifies it by substituting `${nextRelease.gitTag}` with a bash env var (`${RELEASE_VERSION:-v2.23.0}`) when writing the extracted script to a temp file. Production runs and tests exercise different substitution paths but produce equivalent semantic-release-style and bash-style behavior.

### External script for shell logic

(The `successCmd` details below are historical; the extracted script is now invoked from `release-notes.yaml`.)

**Supersedes the original "Inline successCmd" decision.** Two consecutive production releases (v2.23.0 and v2.23.1) failed with `SyntaxError: Unexpected token ':'` from bash `${VAR:-default}` parameter expansion being consumed by Lodash's template renderer before the string reached the shell.

The root cause: `@semantic-release/exec` passes the entire `successCmd` YAML value through Lodash's `_.template()` with default interpolation settings (`${...}` delimiters). Lodash evaluates EVERY `${...}` occurrence as a JavaScript expression — including bash parameter expansions like `${VAR:-default}`, `${VAR:+value}`, and `${#VAR}`. The "escape as `\${VAR}`" workaround was attempted and empirically verified to fail: `template('\\${VAR}')({})` throws `ReferenceError: VAR is not defined` because Lodash's default template settings have no escape-sequence support for `${...}`.

The fix: extract all bash logic to `scripts/dispatch-release-notes.sh` and reduce the YAML `successCmd:` to a single line containing only the one genuine Lodash interpolation:

```yaml
successCmd: 'scripts/dispatch-release-notes.sh "${nextRelease.gitTag}"'
```

After Lodash rendering, the shell sees `scripts/dispatch-release-notes.sh "v2.23.2"`. The script receives the tag as `$1` and is otherwise an ordinary shell script with no Lodash surface. The Lodash template surface shrinks from ~170 lines to one trivial line containing only the interpolation we WANT Lodash to perform.

### Skill stays the single source of truth, with optional CI escape hatches

The v1 skill at `.agents/skills/release-notes-narrative/SKILL.md` is the procedure both manual and CI runs follow. CI-specific concerns (correlation token, scratch directory, timeout escape hatches for tests) live in v2 infrastructure (`release-notes.yaml`, `scripts/dispatch-release-notes.sh`, `RELEASE_NOTES_TEST_*` env vars), not in the skill body. If a procedure gap surfaces during CI runs that does NOT apply to manual runs, the fix lands in v2 infrastructure. If the gap applies to both modes, it lands in the skill.

This split was clarified in document review. The earlier draft insisted on "skill stays the only canonical source" without acknowledging that CI mode has constraints (no operator-in-the-loop, hard timeouts, non-interactive auth) that don't apply to manual runs. The current contract allows v2 to evolve its CI-specific affordances without bloating the skill body, while preserving the skill as the procedure description.

## Failure Modes and Detection

The script classifies all observable outcomes from `gh run watch` + `gh run view` into three exit classes: 0 (narrative present), 2 (`narrative-not-applied`), and 1 (security-relevant). The integration test (`tests/integration/release-notes-ci.test.ts`) covers each path with deterministic mock fixtures.

| Outcome | Exit | Annotation | Class |
|---------|------|------------|-------|
| Body already starts with `## What's new` before dispatch | 0 | none | Idempotent skip (no dispatch) |
| `success` + body now starts with `## What's new` | 0 | none | Happy path |
| `neutral` + body starts with `## What's new` | 0 | none | Idempotent short-circuit |
| `success`/`neutral` + body unchanged or lacking the marker | 2 | `::error::narrative-not-applied` | Narrative not applied (the v3.21.7 case) |
| `failure` + auth keyword in log (including the apply job's fixed `auth-failed` code) | 1 | `::error::` | Auth failure |
| `failure` + no security signals | 2 | `::error::narrative-not-applied` | Generic narrative failure, including an apply-job rejection (`candidate-missing`, `candidate-invalid`, `verify-mismatch`) |
| `cancelled` | 2 | `::error::narrative-not-applied` | Narrative failure (transient) |
| `timeout` (WATCH_EXIT=124, 3000s) | 2 | `::error::narrative-not-applied` | Narrative failure (slow Fro Bot); the watch covers both jobs |
| Unexpected `gh run watch` exit | 1 | `::error::` | Runner crash / gh bug / signal |
| `action_required` | 1 | `::error::` | Policy gate |
| `skipped` | 1 | `::error::` | Branch protection block |
| Unknown future conclusion | 2 | `::error::narrative-not-applied` | Not applied (forward-compat default) |
| `gh workflow run` fails | 2 | `::error::narrative-not-applied` | Dispatch failure |
| Dispatched run not found within 180s | 2 | `::error::narrative-not-applied` | Dispatch rejected/never started |

The auth-keyword check looks for any of: `HTTP 401`, `HTTP 403`, `Bad credentials`, `Resource not accessible`, `requires authentication`, `permission denied`. The scan runs on the log with ANSI escape codes stripped (`sed 's/\x1b\[[0-9;]*m//g'`). The post-write check re-reads `gh release view <tag> --json body --jq '.body'` after Fro Bot reports `success` or `neutral` and requires the body to start with `## What's new`.

### What bounds the dispatched run

The agent job can't edit a release: its token is read-only and the agent runs isolated. What can reach a release is the `apply` step, bounded by these checks:

- **Target check.** The apply job re-runs `validate-release-target.sh` before the PAT step, so a direct dispatch of `fro-bot.yaml` can't edit a release the release App didn't author. Repository write access remains the trust boundary for who may dispatch.
- **Candidate validation.** `validate` (no token) and `apply` (again, before the edit) enforce the skill's Step 11 preflight and render contract: the marker is the first line, at least one bucket heading or the skill's dependency-only section, a `### Compare` link into this repository, balanced fences, no empty headings. They add a 20,000-character cap (matching fro-bot/agent), a ban on control and bidi characters, and a rejection of raw HTML tags and `@mentions` outside code. Headings, tags and mentions inside code spans or fences don't count. Links are not allowlisted.
- **One edit, then a normalized verify.** `apply` edits once and re-reads the body, which must equal the candidate after normalizing line endings and trailing whitespace. Nothing is rolled back.
- **Write scope.** `apply` runs `gh release edit` on the one tag it was given. `FRO_BOT_PAT` itself is repository-wide and can't be narrowed to one release.

The prompt wording is not an authorization boundary, and a run log is not a record of the agent's commands, so the dispatcher doesn't scan the log for edits to other releases.

The forward-compat default for unknown conclusions emits `::error::narrative-not-applied` and exits 2. New GitHub Actions conclusion values added in future API versions would fall into this bucket — the log message captures the actual conclusion string so the gap is visible in CI history, and a future iteration can tighten the classifier when needed.

## What We Did NOT Do

Several alternatives were explicitly rejected during planning or document review:

- **A dedicated narrative-agent workflow** instead of reusing `fro-bot.yaml` via `workflow_call`. Extraction is a meaningful surface-area cost for marginal coupling reduction. (The dispatching script now lives in its own `release-notes.yaml`; the agent run and the apply job still live in `fro-bot.yaml`.) The accepted coupling risk is documented: if `fro-bot/agent` changes how `inputs.prompt` is consumed, v2 may need to update the prompt format. Detection is the first release after the action upgrade.
- **Auto-issue-creation on Fro Bot failure.** A red `release-notes.yaml` run plus the dispatched run's own status is the visibility surface. Auto-creating issues for every transient failure would pollute the issue tracker; release frequency is low enough that operator review of failed Actions runs is sufficient.
- **A fallback LLM provider when Fro Bot is unavailable.** On narrative failure the release keeps its auto-generated body and the run goes red, and the operator can manually invoke the skill against an alternative provider if narrative quality matters for that specific release.
- **Backfill of historical releases on the v2 PR.** v1 already retroactively patched v2.20.5, v2.20.6, v2.21.0, and v2.22.0. v2 fires on each NEW release going forward; older releases remain patchable via manual skill invocation if needed.
- **An end-to-end synthetic test of the full chain** (`workflow_dispatch` → agent candidate → apply job → `gh release edit`). The chain cannot be fully exercised before a real release ships. The smoke test covers the prompt construction, polling, watch handling, classification, and annotation paths — everything the script controls. The end-to-end behavior is validated by the first real release after merge. **In practice, the first release was not enough**: four consecutive production releases (v2.23.0–v2.23.3) each surfaced a different contract violation invisible to mock-based tests. See the Production Verification section below.
- **Cancellation of the Fro Bot run on narrate job interrupt.** If the operator cancels the `release-notes.yaml` run mid-way, the dispatched Fro Bot run continues to completion. This is acceptable because (a) the release changes only in the apply job's single `gh release edit`, and (b) the narrated no-op handles re-runs cleanly.

## Production Verification

The v2 automation took five releases to reach a stable green pipeline. Each step in the chain surfaced a contract violation that mock-based integration tests could not detect. The pattern is worth preserving as a check-list for future automation that bridges semantic-release, GitHub Actions workflow dispatch, and agent-driven runs.

| PR | Tag | Failure | Root cause |
|----|-----|---------|------------|
| #430 | v2.23.0 | `SyntaxError: Unexpected token ':'` from `@semantic-release/exec` | Inline `successCmd` YAML scalar contained `${VAR:-default}` bash parameter expansion, eaten by Lodash template renderer |
| #431 | v2.23.1 | Same SyntaxError, this time from the comment block in the YAML | `\${VAR}` escape attempt; Lodash default settings have no backslash-escape semantics. Verified locally: `template('\\${VAR}')({})` throws `VAR is not defined` |
| #432 | v2.23.2 | `HTTP 422: Unexpected inputs provided: ["correlation-id"]` at dispatch | `fro-bot.yaml` did not declare `correlation-id` as a `workflow_dispatch:` / `workflow_call:` input. GitHub validates input names against the called workflow's schema at dispatch time, regardless of body usage |
| #433 | v2.23.3 | Polling timed out after 90s scanning logs for correlation token | Fro Bot's OpenCode agent takes several minutes to bootstrap before emitting any prompt-derived log content. Log-scan-based identification cannot win against multi-minute boot times |
| #434 | v2.23.4 | **SUCCESS** — auto-narrative end-to-end | Timestamp-based identification via `gh run list --json createdAt` filtering. `gh run list` reflects run-creation time, visible to the API within 1–5 seconds of dispatch |

The structural lesson: **mock-based integration tests cover everything the dispatching script controls, but cannot model real-world Lodash rendering, GitHub API contract validation, or agent runtime characteristics.** Any new automation in this class needs either:

1. A staging environment where the actual remote contracts can be exercised before merge to `main`, OR
2. Explicit acceptance of the "first N releases catch contract violations" pattern, with the automation running after publish, so the release still ships even when the automation fails (originally fail-soft; now a visible red run, see the exit-code section above).

This automation chose option 2. Because the narrative runs after publish, npm and GitHub release publishing stayed fully functional across all four failed attempts, so the only operational impact was missing prose in four release bodies (later patched manually using the v1 skill procedure).

(The `@semantic-release/exec` hook has since been removed from `.releaserc.yaml`; the check below exits 0 when no exec plugin is configured.) For the next class of automation that bridges these systems, consider adding a one-line local Lodash render check as a pre-push gate. Requires `bun add -d lodash-es js-yaml` (this repo already has both as transitive dependencies of `@semantic-release/exec` and `@semantic-release/release-notes-generator`).

```bash
bun -e "
import yaml from 'js-yaml';
import { readFileSync } from 'node:fs';
const { default: template } = await import('lodash-es/template.js');
const config = yaml.load(readFileSync('.releaserc.yaml', 'utf8'));
const exec = config.plugins.find(p => Array.isArray(p) && p[0] === '@semantic-release/exec');
if (!exec) process.exit(0);
const rendered = template(exec[1].successCmd)({ nextRelease: { gitTag: 'v0.0.0' } });
console.log('OK:', rendered);
"
```

If this throws `ReferenceError: VAR is not defined`, the YAML has a Lodash collision before any release runs. The local check would have caught PRs #430 and #431 before merge.

## Operational Considerations

- **Retry semantics.** Re-run the failed `release-notes.yaml` run from the Actions UI, or dispatch it manually with the tag. The script first checks the release body: if it already starts with `## What's new`, it exits 0 without dispatching. The dispatched prompt repeats the check and the apply job's `narrated` step repeats it again, so a release narrated in the meantime is a successful no-op. The script accepts `success` or `neutral` only if the re-read body carries the marker.
- **Recovering from `verify-mismatch`.** The edit landed but the body differs from the candidate, and a retry would treat a body that starts with the marker as already narrated. Reset the body to the committed CHANGELOG entry for that version, then dispatch Release Notes for the tag.
- **Expired candidate.** The artifact is kept one day. An apply-only re-run after expiry fails with `candidate-missing`; recovery is a fresh Release Notes dispatch.
- **PAT rotation.** If `FRO_BOT_PAT` is rotated while a release is in flight, the `apply` step fails with `edit-failed` (`gh` stderr is not logged), the child run concludes `failure`, and the dispatcher exits 2, so the `release-notes.yaml` run goes red. The operator restores the token and dispatches Release Notes again; the release still has its committed body, so the retry applies normally. No leaked-token incident response is defined here; that belongs in a separate security runbook.
- **Release author gate.** `release-notes.yaml` only acts on releases authored by `vars.RELEASE_AUTHOR_LOGIN` (default `systematic-release[bot]`); on a `release` event any other author ends the run cleanly with a notice and no dispatch, while on a manual dispatch it fails the job. Releases are created by the dedicated release App, not a personal or shared bot account. A manual dispatch is for re-narrating an existing published tag and is validated against the tag shape, the release's draft/prerelease state and its author.
- **GitHub Actions conclusion taxonomy drift.** New conclusion values added by GitHub fall into the forward-compat default branch with `::error::narrative-not-applied` and exit 2. Tighten the classifier when a new value appears in production logs.

## Related

- [`docs/solutions/best-practices/release-notes-narrative-procedure-2026-05-23.md`](release-notes-narrative-procedure-2026-05-23.md) — the v1 procedure compound doc; v2 inherits its render contract and idempotency definition verbatim
- [`.agents/skills/release-notes-narrative/SKILL.md`](../../.agents/skills/release-notes-narrative/SKILL.md) — the canonical 13-step procedure both manual and CI runs follow
- [`docs/solutions/developer-experience/semantic-release-body-ingestion-myth-2026-05-17.md`](../developer-experience/semantic-release-body-ingestion-myth-2026-05-17.md) — the original lesson establishing that `gh release edit` is the only mechanism for narrative release notes
- [`docs/brainstorms/2026-05-23-release-notes-narrative-ci-automation-requirements.md`](../../brainstorms/2026-05-23-release-notes-narrative-ci-automation-requirements.md) — v2 requirements (gitignored, local-only) [if reading from a checkout]
- [`docs/plans/2026-05-23-002-feat-release-notes-narrative-ci-automation-plan.md`](../../plans/2026-05-23-002-feat-release-notes-narrative-ci-automation-plan.md) — v2 implementation plan
- [`docs/plans/2026-12-06-001-feat-release-notes-two-phase-narration-plan.md`](../../plans/2026-12-06-001-feat-release-notes-two-phase-narration-plan.md) — the two-job generate/apply split
