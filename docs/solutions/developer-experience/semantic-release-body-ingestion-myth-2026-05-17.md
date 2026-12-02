---
title: The release pipeline has two stages with opposite commit-body ingestion
module: .releaserc.yaml + release-pipeline
date: 2026-05-17
last_updated: 2026-08-17
problem_type: developer_experience
component: tooling
severity: medium
tags:
  - semantic-release
  - release-notes
  - changelog
  - gh-cli
  - conventional-commits
  - ci-automation
applies_when:
  - A release needs an audience-facing narrative (deprecation cycle, migration steps, breaking changes) beyond the auto-generated commit-subject bullets
  - Authoring a squash-commit message body intending for it to appear in the GitHub release notes
  - Validating release-notes content after a semantic-release publish
  - Writing any commit subject, commit body, or PR description that will land between two releases
---

> **Note (2026-05-23):** The manual `gh release edit` workflow described here is now automated for this repo. As of v2.23.4, `scripts/dispatch-release-notes.sh` (run from `.github/workflows/release-notes.yaml` on `release: published`, or a manual `workflow_dispatch` with a `tag`) dispatches the `release-notes-narrative` skill for each published release. See [`docs/solutions/best-practices/release-notes-narrative-ci-automation-architecture-2026-05-23.md`](../best-practices/release-notes-narrative-ci-automation-architecture-2026-05-23.md) for the v2 CI automation architecture and [`docs/solutions/best-practices/release-notes-narrative-procedure-2026-05-23.md`](../best-practices/release-notes-narrative-procedure-2026-05-23.md) for the v1 manual procedure both modes inherit. Manual `gh release edit` is still the right answer when the automation fails-soft or for backfilling historical releases.
>
> **Correction (2026-08-17):** The 2026-05-23 note above originally ended "The myth itself — that release-notes-generator ignores commit bodies — remains true." That is true of the *plugin* and false of the *pipeline*, and the difference is not academic — see [Stage 2 reversed the ingestion rule](#stage-2-reversed-the-ingestion-rule-2026-08-17) below. Reading only the original claim leads to "commit bodies are internal," which published internal planning vocabulary to a real release.

# The release pipeline has two stages with opposite commit-body ingestion

## Context

Systematic's release pipeline uses `@semantic-release/release-notes-generator` with the `conventionalcommits` preset. `.releaserc.yaml` keeps it only for the release-PR preview. The plugin reads the conventional-commits in the release range and groups commit SUBJECT lines under section headers configured in `presetConfig.types[]` (`Features`, `Bug Fixes`, `Build System`, etc.). The gated publish drops it (`scripts/release/gated-config.ts`) and uses the approved `CHANGELOG.md` entry as the release notes, which `@semantic-release/github` writes to the GitHub release body.

The common mistaken assumption — held by this author across multiple session arcs before being empirically falsified — is that the BODY of each conventional-commit also flows into the release notes. It does not. Only the subject line plus PR/commit links is included.

The subject line carries a second, separate responsibility: `@semantic-release/commit-analyzer` reads it to decide whether a release happens at all, and at what level. A type that appears in `presetConfig.types` gets a changelog section but does not necessarily trigger a release — see the companion doc linked below.

This matters when a release ships an audience-facing narrative — a deprecation announcement, a migration guide, a breaking-change explanation. Authoring that narrative inside the squash-commit body looks right (the body IS in git history, and it survives the squash), but the GitHub release notes show only:

```
### Features

* **skills:** deprecation surface + mark orchestrating-swarms and claude-permissions-optimizer (#401) (402ef5c)
```

The detailed `## Deprecations` section in the commit body never reaches users browsing the v2.19.0 release page or the npm release notes.

## Guidance

**`@semantic-release/release-notes-generator` (conventionalcommits preset) does NOT ingest commit body text into release notes. It emits only the commit subject lines grouped by section.** When a release needs an audience-facing narrative, plan to post-process the release body via `gh release edit --notes-file <file>` immediately after the release publishes.

The release-pipeline polling should NOT exit until the release notes are reviewed and patched if narrative is needed. Surface this as an explicit step in the release flow, not a hope.

Mechanics that make this clean:

1. **Author the narrative once**, in a temp file. The same content can be used for the PR body (reviewer context), the squash-commit body (git history), and the patched release notes (audience-facing).
2. **Let semantic-release auto-generate the initial release notes** — that gives you the correctly-linked commit bullets grouped by section.
3. **Patch with `gh release edit <tag> --notes-file <file>`** — prepend the narrative above the auto-generated bullets and preserve the bullets verbatim below.

Alternatives considered and rejected:

- `@semantic-release/release-notes-generator`'s `writerOpts.transform` to inject body content. This is a `.releaserc.yaml` config change with broader semver implications across all future releases. Too heavy for the narrative-once-in-a-while case.
- Hand-authoring the narrative in `CHANGELOG.md`. `CHANGELOG.md` is tracked and is the release PR's only change (see `RELEASING.md`); the publish uses its entry as the notes. Narrative edits belong in the post-publish patch, not the rendered entry.

## Why This Matters

A release without its narrative is a release that doesn't communicate. Users browsing v2.19.0 on GitHub see only "deprecation surface + mark orchestrating-swarms and claude-permissions-optimizer" with no indication that:

- The skills remain functional for v2.19.x
- The migration path is v2.18.x downgrade if v3.0.0 breaks something
- The v3.0.0 deletion has no committed timeline
- What replacement is planned for each

The detailed PR body is reviewer-facing, not audience-facing. The squash-commit body is git-history-facing, not audience-facing. The GitHub release page IS the audience-facing surface. Without a post-publish patch, the audience sees nothing.

The cost of the patch is small: a `gh release edit` call after the release-pipeline run completes. The cost of skipping it is users hitting v3.0.0 surprised, opening issues, and the maintainer linking them to a commit body they didn't know existed.

## Stage 2 reversed the ingestion rule (2026-08-17)

The pipeline has two stages, and they ingest different things. Conflating them is
what makes this doc's original framing dangerous rather than merely incomplete.

| Stage | Mechanism | Reads |
|---|---|---|
| 1 | `@semantic-release/release-notes-generator` (release-PR preview; publish uses the approved `CHANGELOG.md` entry) | commit **subjects** only |
| 2 | `release-notes-narrative` skill via `release-notes.yaml` | commit **bodies** (`%b`) and PR descriptions |

Stage 2 is dispatched by `scripts/dispatch-release-notes.sh` on every successful
publish and pulls the full body of every commit in the range:

```bash
# .agents/skills/release-notes-narrative/SKILL.md
git log "${PREV}..${TARGET}" --pretty=format:'%H%x1f%s%x1f%b%x1e'
```

It also reads the PR description when a commit body is thin. So the practical
answer to "does my commit body reach the published release notes?" is **yes** —
via stage 2 — even though the plugin in stage 1 never touches it.

### Non-releasing commits are not private commits

Two settings in `.releaserc.yaml` answer different questions, and only one of
them is scope-aware:

| Setting | Question | Scope-aware |
|---|---|---|
| `releaseRules` | Does this commit trigger a release? | **Yes** — `docs` releases only for `readme`/`skill`/`skills`/`agents`/`commands` |
| `presetConfig.types` | Which notes section does it get? | **No** — `docs` → "Documentation", unconditionally |

A `docs(plans)` commit therefore triggers nothing and still earns a Documentation
section in whatever release does fire. Stage 2 then expands that section into
prose.

That is not hypothetical. The v3.11.0 notes opened their Documentation section
with "Plan item I5 is marked complete." `I5` is an initiative label from an
internal planning document. It reached the public record from commit `3463491`,
subject `docs(plans): mark I5 complete and scope its residual to reference
integrity (#801)` — the only commit in `v3.10.2..v3.11.0` mentioning it, and a
non-releasing one.

The reasoning that failed was: *`docs(plans)` publishes nothing, so its wording is
internal.* Both halves were individually correct about stage 1 and wrong about the
pipeline.

### What this means for writing commits

Treat every commit subject, commit body, and PR description that lands between two
releases as **public prose**. This repo squash-merges with
`squash_merge_commit_title=COMMIT_OR_PR_TITLE`, so a PR title becomes a commit
subject, and a PR body becomes stage 2 input.

Before committing or opening a PR, check for internal vocabulary:

```bash
git log -1 --format='%B' | grep -nEi \
  'plan item|initiative|\bI[0-9]+\b|wedge|phase [0-9]|unit [0-9]|persona|entry gate'
```

The fix is not to stop writing informative bodies — stage 2 exists precisely to use
them. The fix is to write them in the vocabulary of someone who has never read the
plan: describe the change and its consequence, not the plan coordinate it occupies.

```text
# Leaks planning taxonomy
docs(plans): mark I5 complete and scope its residual to reference integrity

# Same commit, public vocabulary
docs(plans): record model-routing retirement as complete
```

## When to Apply

- Whenever a release ships a deprecation cycle, a migration step, a breaking change, or any other audience-facing narrative
- When validating any release that has more substance than a routine bugfix or dependency bump
- During release-pipeline monitoring: after the workflow reports success, check `gh release view <tag> --json body --jq '.body'` and verify the narrative is present
- Before writing any commit subject, body, or PR description — stage 2 will read it if it lands in a release range

## Examples

### Wrong: assume the commit body makes it into the release notes

```bash
# Squash-commit body carries the Deprecations narrative.
gh pr merge 401 --squash --body-file deprecations-narrative.md

# Wait for release-pipeline. Assume the narrative is in v2.19.0 release notes.
# It is not. The release body has only the bullet summary.
```

### Right: patch release notes after publish

```bash
# 1. Author the narrative once.
RELEASE_FILE=$(mktemp -t v2.19.0-release-XXXXXX.md)
cat > "$RELEASE_FILE" <<'EOF'
## [2.19.0](.../compare/v2.18.0...v2.19.0) (2026-05-18)

### Deprecations

Two bundled skills are now marked deprecated with removal: v3.0.0 ...

[full narrative here, including migration guidance]

### Features

* **skills:** deprecation surface + mark orchestrating-swarms and claude-permissions-optimizer (#401) (402ef5c)
EOF

# 2. Squash-merge normally (commit body still lands in git history).
gh pr merge 401 --squash --body-file "$RELEASE_FILE"

# 3. Wait for release-pipeline to publish v2.19.0.
# (poll the workflow until status=completed conclusion=success)

# 4. Patch release notes with the narrative-first version.
gh release edit v2.19.0 --notes-file "$RELEASE_FILE"

# 5. Verify.
gh release view v2.19.0 --json body --jq '.body | length'
# Should be substantially longer than the auto-generated bullet-only version.

rm -f "$RELEASE_FILE"
```

### Release-monitoring checklist

Add this step to release-pipeline monitoring for any narrative-bearing release:

```bash
# After workflow success, check the body length.
# Threshold rationale: a typical bullet-only release body for this repo
# (3-5 conventional-commit subjects + section headers + the compare-link
# header) lands in the ~600-1000 char range. A narrative-bearing release
# (Deprecations section + migration guidance + feature explanation) should
# clear 1500+. Calibrate to your own release history if this is reused.
RELEASE_BODY_LEN=$(gh release view v2.19.0 --json body --jq '.body | length')
if [ "$RELEASE_BODY_LEN" -lt 1500 ]; then
  echo "WARN: release body is short ($RELEASE_BODY_LEN chars). Did the narrative land?"
  echo "Run: gh release edit v2.19.0 --notes-file <narrative.md>"
fi
```

## Related

- `docs/solutions/developer-experience/gh-api-heredoc-backtick-escape-2026-05-17.md` — sibling lesson from the same release; both involve `gh` CLI body content
- [`docs/solutions/workflow-issues/pr-title-selects-release-type-under-squash-merge-2026-08-16.md`](../workflow-issues/pr-title-selects-release-type-under-squash-merge-2026-08-16.md) — the subject line's other job: selecting the release type, and which types publish nothing
- `.releaserc.yaml` — the source of truth for the plugin chain and section mapping
- PR #401 / v2.19.0 — where this lesson was empirically verified
- `.agents/skills/release-notes-narrative/SKILL.md` — formalized procedure for the post-publish patch recommended above
