---
title: Build and publish a harness plugin from CI instead of committing it
date: 2026-07-18
last_updated: 2026-12-18
category: best-practices
module: claude-code-harness
problem_type: architecture_pattern
component: tooling
severity: high
tags:
  - claude-code
  - plugin-packaging
  - orphan-branch
  - build-from-ci
  - identifier-translation
  - release-gating
  - sha-versioning
applies_when:
  - Distributing a plugin/extension for a host that installs by copying the whole plugin directory
  - The host namespaces skills/agents differently than your canonical source
  - You want a single source of truth with no committed generated duplication
  - Publishing a build artifact that must stay in lockstep with an npm release
---

# Build and publish a harness plugin from CI instead of committing it

## Context

Systematic ships the same skills and agents to three harnesses. OpenCode and Pi load them through a runtime plugin, but Claude Code consumes a **plugin bundle**: a directory (`.claude-plugin/plugin.json` + `skills/` + `agents/` + `output-styles/` + `hooks/`) that the host copies to a cache on install. Two forces collide:

1. Claude Code namespaces plugin skills as `systematic:<skill-dir>` and subagents as `systematic:<agent-stem>` — different from Systematic's source forms: `ce:<name>` for skills and a backticked bare stem for agents.
2. The plugin files must exist at an install source (a git ref the marketplace points at), but committing 148 copied skill/agent files into `main` duplicates the source of truth and rots.

The first implementation committed the generated bundle plus a drift check. That was the wrong instinct — it put copies in `main`. The shipped pattern removes them entirely.

## Guidance

**Build to gitignored staging; never commit the bundle.** `scripts/build-claude-code-plugin.ts` generates the bundle into `claude-code/`, which is gitignored build-only staging (`.gitignore`; assert `git ls-files claude-code/` is 0 in CI/tests). There is no committed artifact, so there is no drift check — the build *is* the source of truth.

**Translate identifiers on generated output only; keep source canonical.** The build rewrites references in the *generated* bodies to the host's namespace, leaving source untouched. Source names an agent by a backticked bare stem, and no gate rule validates that stem (`checkReferenceIntegrity` does not exist; `scripts/content-integrity.ts` checks `subagent_type` values and `-<stem>` near misses only). Rules in `translateIdentifiers`, inventory-driven and boundary-aware:

- `ce:<x>` → `systematic:ce-<x>` when `skills/ce-<x>/` exists
- a single-backtick span that exactly equals a bundled agent stem → `` `systematic:<stem>` ``, outside frontmatter
- a leftover three-part `systematic:<category>:<name>` → `systematic:<name>` when the agent stem exists; source text does not use that form
- bare `systematic:<name>` is left as-is and checked by `checkGeneratedNamespace`

Candidate matching uses a boundary-aware regex (`\b(?:ce:[a-z0-9-]+|systematic:[a-z0-9-]+(?::[a-z0-9-]+)?)\b`), and each candidate is looked up in an inventory built from the real discovered components — unknown tokens are never fabricated. A generated-namespace integrity gate (`checkGeneratedNamespace`) fails the build if any untranslated `ce:` form, leftover qualified ref, or unresolvable bare id survives. This is the build-output analogue of the source reference-integrity gate.

**Don't emit facts the build can't state truthfully.** `package.json` version is a `0.0.0-semantic-release` placeholder, so the plugin manifest omits `version` entirely (Claude Code versions the plugin by the source commit SHA of the published branch), and the `SessionStart` hook emits declarative counts only — no version, no name list.

**Publish from CI to an orphan branch, gated on release.** `.github/workflows/publish-claude-code-plugin.yaml` runs on `release: published` (or a manual dispatch with a `tag`). A manual dispatch accepts only the repository's latest stable release, authored by the configured release author: the workflow sets `REQUIRE_LATEST: "true"` and `scripts/validate-release-target.sh` fails on a historical, draft or prerelease tag. `main.yaml` has no publish job; `tests/unit/main-release-workflow.test.ts` asserts that. A read-only `build` job checks out the release tag, builds the bundle, guards it and uploads it as an artifact. A separate `push` job holds the only write credential and does not check out the repository. It publishes the bundle to the orphan `claude-code-plugin` branch (bundle at the branch root) with the built-in `GITHUB_TOKEN` (`permissions: contents: write` job-scoped; no App token or PAT — and `GITHUB_TOKEN` pushes do not recursively retrigger workflows). Publication is gated on a published release.

The `push` job runs `git init` in a fresh directory, then `git ls-remote --exit-code --heads origin claude-code-plugin`. Exit 0 means the branch exists: depth-1 fetch and reset to `FETCH_HEAD`. Exit 2 means it does not: `git checkout --orphan claude-code-plugin`. Any other exit fails the job. Either way the tree is replaced with the unpacked bundle and committed only if changed; the push is never `--force`, and a guard in `build` refuses to publish an incomplete bundle.

**Point a marketplace catalog at the branch.** `.claude-plugin/marketplace.json` on `main` (tracked, not gitignored) declares the plugin with `source: { source: github, repo: marcusrbrown/systematic, ref: claude-code-plugin }`. Users install with `claude plugin marketplace add marcusrbrown/systematic` then `claude plugin install systematic@systematic`.

## Why This Matters

- **Single source of truth.** No committed duplication of 148 files; the bundle is derived, not stored.
- **npm ↔ plugin lockstep.** Gating publish on a published release means the plugin never ships a non-release commit or a release-failed state. The two publishes are separate workflows, so a failed plugin build or push can leave the plugin branch behind a successful npm publish until the latest release is re-published by manual dispatch.
- **Least-privilege, non-recursive publishing.** `GITHUB_TOKEN` scoped to one job, and its push to the orphan branch doesn't retrigger CI or Renovate.
- **No fake versioning channel.** SHA-based versioning avoids injecting npm's semantic version into a second distribution channel with its own cadence.

## When to Apply

Any time you distribute a build artifact for a plugin/extension host that (a) installs by copying the whole plugin directory, and (b) namespaces identifiers differently than your source. Build it, translate the generated output, gate the generated namespace, and publish from CI to a dedicated ref — rather than committing copies.

## Examples

Translation (generated output only):

```
source body:   see `ce:brainstorm`, then dispatch `systematic:research:repo-research-analyst`
built body:    see `systematic:ce-brainstorm`, then dispatch `systematic:repo-research-analyst`
```

Release-gated publish (`.github/workflows/publish-claude-code-plugin.yaml`, `push` job) and first-run orphan creation:

```bash
git init -q "$WORKTREE_DIR" && cd "$WORKTREE_DIR"
git remote add origin "https://github.com/${GITHUB_REPOSITORY}.git"
# authenticate with the job's GITHUB_TOKEN via a masked http extraheader
rc=0
git ls-remote --exit-code --heads origin claude-code-plugin > /dev/null || rc=$?
case "$rc" in
  0) git fetch --depth=1 origin claude-code-plugin
     git checkout -q -B claude-code-plugin FETCH_HEAD ;;
  2) git checkout -q --orphan claude-code-plugin ;;
  *) exit 1 ;;
esac
# replace tree, git add -A, commit only if changed, push (never --force)
```

## Related

- [neutral-v1 marker + migrated-set identifier gate](./neutral-v1-marker-migrated-set-identifier-gate-2026-07-17.md) — sibling gate concept. Boundary: that gate operates on source marked `neutral-v1`; this translation operates only on *generated* output. Do not extend either to rewrite canonical source IDs.
- [Bundled text names an agent by the bare stem the dispatching host resolves](./bundled-text-names-agents-by-the-bare-stem-hosts-resolve-2026-12-18.md) — the source form for agent names; the CC build prefixes the bare stem only in generated output.
- [reconciliation-sync reference integrity](../integration-issues/reconciliation-sync-reference-integrity-20260417.md) — origin of the reference-integrity checks; the source-side skill-ref gate added in this arc is its descendant.
- [OpenCode plugin named exports break the loader](../integration-issues/opencode-plugin-named-exports-break-loader-2026-05-11.md) — published-artifact shape gate; packaging precedent.
- [Typed config validation via build-time codegen](./typed-config-validation-build-time-codegen-2026-05-16.md) and [Registry drift on skill description change](../workflow-issues/registry-drift-on-skill-description-change-2026-05-20.md) — generated-artifact precedents.
- [Verify installed artifacts, not just build gates](../workflow-issues/verify-installed-artifacts-not-just-build-gates-2026-07-18.md) — the verification lesson from the same arc.
