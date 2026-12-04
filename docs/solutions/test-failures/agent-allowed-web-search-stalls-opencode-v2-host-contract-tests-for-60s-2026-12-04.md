---
title: An agent-allowed web search with no provider stalls each OpenCode v2 host-contract test for 60 s
date: 2026-12-04
category: test-failures
module: opencode-v2-integration-tests
problem_type: test_failure
component: testing_framework
symptoms:
  - "CI `Host contract v2 shard 2/4` took about 14 min while the other shards took 47-105 s; every test passed and nothing hung, retried or timed out"
  - "Ten tests in `an orchestration role under a permissive session` each took 62-75 s with no log output in between"
  - "A first fix failed the guard-only test with `child is offered websearch`"
root_cause: incomplete_setup
resolution_type: test_fix
severity: medium
tags: [opencode-v2, host-contract, websearch, session-permissions, scripted-model, slow-ci, shard-timings]
---

# An agent-allowed web search with no provider stalls each OpenCode v2 host-contract test for 60 s

## Problem

The permissive orchestration-role tests in `tests/integration/opencode-v2.test.ts` each spent a silent minute on a `websearch` call. The slow cases (designer, fixer, explorer, oracle) never assert its result; the councillor and generated-seat cases assert only that the guard refuses it, and they never reached the provider form. The host asked a headless run to choose a search provider and gave up only at its own timeout, so one shard took about 14 minutes.

## Symptoms

- Host contract v2 shard 2/4 grew from about 150 s to about 825 s over two PRs that added tests to the permissive block. All tests passed.
- The slow tests clustered at 62-75 s each, one silent wait per test, with no log output during the wait.
- `tests/integration/host-contract-timings.json` still recorded `opencode-v2.test.ts` at 59,616 ms against about 811 s actual.

## What Didn't Work

- **Denying `websearch` in the shared `SESSION_ALLOW_RULES`.** The guard-only test also uses those rules and asserts that the host offers `websearch` so the plugin guard is what refuses it. The deny hid the tool and that test failed in CI with `child is offered websearch`. The same failure had appeared locally and was dismissed as one of several environmental failures; its assertion text named the cause.
- **Rebalancing shards.** `bun test --shard` balances whole files. One ~811 s file sets the floor for its shard no matter how the others are spread.
- **Summing JUnit testcase times for the timings file.** Testcase times exclude fixture setup and teardown, so a fixture-heavy file recorded 0 ms.
- **Extending the deny to the councillor and generated-seat cases as a fix.** `agents/review/councillor.md` already denies `websearch`, so the host never offers it to them and the session deny changes nothing for them. They run under the same rules, and their test asserts the guard's refusal of the scripted attempt (`not available to the read-only <agent> agent`).

## Solution

Deny `websearch` at session level only in the permissive orchestration-role block, and leave the shared rules alone (`tests/integration/opencode-v2.test.ts`, `PERMISSIVE_ROLE_SESSION_RULES`):

```ts
const PERMISSIVE_ROLE_SESSION_RULES = [
  ...SESSION_ALLOW_RULES,
  { action: 'websearch', resource: '*', effect: 'deny' },
] as const
```

`runRole` and the two automation cases in that block pass `sessionPermissions: PERMISSIVE_ROLE_SESSION_RULES`; the guard-only test keeps `SESSION_ALLOW_RULES`.

Refresh `host-contract-timings.json` from each file's top-level `<testsuite time>` in the final green run's `host-contract-v2-shard-N` JUnit artifacts, as [host-contract evidence is CI-owned](../workflow-issues/host-contract-evidence-is-ci-owned-2026-09-04.md) now says.

Result: the designer shell test went from 67.6 s to 6.9 s; CI shards ran 1m2s, 3m49s, 1m14s and 1m14s.

## Why This Works

The scripted plan (`planAttempts` in `tests/helpers/connect-delegated-proof.ts`) calls `websearch` whenever the run names a web search tool. The designer, fixer, explorer and oracle definitions allow it and the fixture configures no provider. OpenCode 2.4.3 (`@opencode/core`) then opens a provider-selection form with `forms.ask`, and the call fails only when `Effect.timeoutOrElse({ duration: "1 minute" … })` fires with `Web search cancelled`. A session deny is evaluated before the tool runs, so the call is refused at once.

## Prevention

- For a silent host-contract delay near 60 s, look for an unanswered prompt or form timeout first: search the pinned host's dist for `timeoutOrElse` and `forms.ask`.
- When a scripted plan calls a host-native tool the fixture can't back, deny it in the session rules of the cases that don't assert on it. Put the deny in a constant named for that block; before touching a shared rule set, find every test that asserts a tool is offered.
- Check both the session rules and the agent's own permission block before reasoning about whether a tool is offered.
- A local failure whose assertion names a tool or permission is a test-design signal, not environment noise.
- After adding slow tests, refresh the shard timings from CI suite times.

## Related Issues

- [OpenCode v2 session allow overrides agent deny](../integration-issues/opencode-v2-session-allow-overrides-agent-deny-2026-11-09.md): earlier observation of the minute-long `websearch` wait and the session-versus-agent permission order.
- [A scripted host test called a tool that needs `rg`](scripted-host-test-called-a-tool-needing-rg-absent-in-ci-2026-11-09.md): the same class, a scripted call to a tool the fixture can't back.
- PR #1624.
