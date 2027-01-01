---
title: Renovate prPriority does not bypass PR limits, and minimumGroupSize parks a partly current group
date: 2027-01-01
category: integration-issues
module: dependencies
problem_type: integration_issue
component: dependencies
symptoms:
  - "With six other Renovate PRs open, the Systematic group was listed as rate-limited despite prPriority 10"
  - "With minimumGroupSize 3 and only the workflow pin behind, Renovate closed the existing PR"
  - "The update was listed under Group Size Not Met on the Dependency Dashboard"
root_cause: config_error
resolution_type: config_change
severity: medium
related_components:
  - development_workflow
tags:
  - renovate
  - prpriority
  - prconcurrentlimit
  - minimumgroupsize
  - grouping
  - rate-limit
  - dependency-dashboard
  - dry-run
environment: "Renovate 44.264.1 in fro-bot/agent, with no scheduled runs"
---

# Renovate prPriority does not bypass PR limits, and minimumGroupSize parks a partly current group

## Problem

Each `@fro.bot/systematic` release should reach `fro-bot/agent` as one auto-merged Renovate PR, opened straight after the release. The PR covers two npm pins and the `marcusrbrown/systematic` workflow pin in `connect.yaml`. `minimumGroupSize` and the PR limits each stopped that PR from opening.

## Symptoms

- With `minimumGroupSize: 3`, the npm pins current and only the workflow pin behind, Renovate closed the open PR and listed the update under "Group Size Not Met".
- With `prPriority: 10` and six other Renovate PRs open, the dashboard listed the update as rate-limited.

## What Didn't Work

- **`minimumGroupSize: 3`.** It was meant to stop a partial PR while the new version was not yet visible to every datasource. It counts only pending updates, so a member that is already current never counts toward the size.
- **`prPriority: 10`.** It orders branches. It does not exempt a branch from the concurrent or hourly limits.
- **A lookup dry run.** It confirmed grouping and titles. It stops before the limit check.

## Solution

The rule in `fro-bot/agent`'s `.github/renovate.json5` groups both package names, has no `minimumGroupSize`, and removes the limits for this rule only:

```json5
{
  matchPackageNames: ['@fro.bot/systematic', 'marcusrbrown/systematic'],
  groupName: 'Systematic',
  commitMessageTopic: 'Systematic',
  semanticCommitType: 'build',
  automerge: true,
  platformAutomerge: true,
  prPriority: 10,
  // 0 means no limit
  prConcurrentLimit: 0,
  branchConcurrentLimit: 0,
  prHourlyLimit: 0,
}
```

Renovate then opened and merged `fro-bot/agent#2810`, "build(deps): update Systematic to v3.48.0", with all three pins.

`fro-bot/agent`'s Renovate workflow has no schedule. The `notify-fro-bot-agent` job in this repository's `.github/workflows/docs.yaml` starts it after a release. The job is non-blocking, and its App token is limited to `actions: write` on `fro-bot/agent`:

```yaml
run: gh workflow run renovate.yaml --repo fro-bot/agent --ref main
```

## Why This Works

Renovate computes limits per branch. If any upgrade on a branch sets a limit to `0`, that limit is off for the whole branch. Otherwise the lowest value applies. A per-rule `0` therefore lets the Systematic branch open while other updates stay limited. This was read in the 44.264.1 source and then seen on the next release.

## Prevention

- To let one package skip the queue, set its per-rule limits to `0`. Do not rely on `prPriority`.
- Do not set `minimumGroupSize` on a group whose members can already be current.
- Do not treat a lookup dry run as evidence about limits. Read the limit code, then confirm on a real run.
- Expect a partial PR to be possible. For v3.48.0 the GitHub release was published at 07:47:25Z, the first dispatch started at 07:48:21Z, and the npm registry timestamp was 07:50:31Z. A second dispatch at 07:51:29Z followed the docs rebuild and lets Renovate complete the branch.
- Check the commit type on a grouped rule. This rule comes after the workflow-file `ci` rule, so an action-only update is typed `build`, and merging it cuts a patch release of `fro-bot/agent`.
- The tests under `docs workflow fro-bot/agent Renovate dispatch` in `tests/unit/docs-workflow.test.ts` pin the notify job, including "the App token is scoped to fro-bot/agent with actions: write only".

## Related Issues

- `docs/solutions/integration-issues/renovate-parallel-runs-duplicate-prs-2026-10-19.md`: GitHub Actions run concurrency, which is separate from Renovate's branch and PR limits.
- `docs/solutions/integration-issues/green-job-is-not-proof-of-publication-2026-08-18.md`: verify the effect, not the job.
- `fro-bot/agent` PRs #2804, #2808, #2809 and #2810; `marcusrbrown/systematic` PR #1881.
