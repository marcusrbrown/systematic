---
title: On a host pin bump, assert each host version's behaviour and do not relax the assertion
date: 2026-12-18
last_updated: 2027-01-01
category: best-practices
module: opencode-v2-integration-tests
problem_type: best_practice
component: testing_framework
severity: medium
applies_when:
  - "A bump of a pinned OpenCode version makes a real-host test fail"
  - "The failure is a host behaviour change between pins, not a plugin defect"
  - "The suite supports an older host than the pin, so behaviour differs by version"
  - "A test covers behaviour that only a host newer than the pin has"
symptoms:
  - "A handful of real-host tests fail on the new pin and pass on the old one, every run"
related_components:
  - tooling
  - dependencies
tags:
  - opencode-host-pin
  - version-gate
  - real-host-tests
  - integration-tests
  - pin-bump
  - v2-floor
  - harnesses
environment: "OpenCode v2 hosts from the supported floor to the pin; Bun test"
---

# On a host pin bump, assert each host version's behaviour and do not relax the assertion

## Context

The real-host integration tests run against the OpenCode versions in `scripts/opencode-host-pins.json`: a pin and a supported floor for each host line. Moving a pin is mechanical: the pin file, the dev dependencies and the host lock.

Moving the v2 pin across a minor release left four tests failing on the new host. None was a plugin defect. The host had changed three behaviours:

- **Step limit.** The older hosts send `tool_choice: none` on the last step. The newer host sends no such field, refuses the calls itself and words its closing message differently. The cap holds on both.
- **Tool reach inside `execute`.** On the newer host a Code Mode script can call a tool by name when the same request offers that tool directly, even if the tool is kept out of the catalog. On the older hosts the call answers `Unknown tool`.
- **Subagent depth.** The default depth went from 1 to 2, so a child can start a grandchild.

The quick repair is to make each assertion accept both outcomes. That turns a test of host behaviour into a test that passes on anything.

## Guidance

Gate the assertion on the targeted host version and assert the exact outcome on each side.

1. **Compute the gate from the targeted pin.** A test file that imports `EXACT_OPENCODE_VERSION` from `tests/integration/fixtures/opencode-host.ts` compares it with the first version that has the new behaviour. A file that always targets one host line reads the pin through `resolveTargetOpencodePin` in `scripts/lib/opencode-availability.ts`.
2. **Name the gate for the behaviour**, not for the version.
3. **Assert the exact outcome in both branches**, including what must not happen.
4. **Never skip by version.** Register every test on every host and branch inside its body. The `Host Contract` check fails on any skipped test in the v2 profile, even when every shard passes: `scripts/host-contract-guard.ts` compares each skipped case with `PROFILE_EXEMPT_SKIPS`, and the `v2` entry is empty. `skipIf` is for a missing host, an unsupported platform, an unbuilt `dist/` or an opt-in test.
5. **Run both sides on a real host.** Run the suite on the new pin and on the floor, and run the changed files on the previous pin. CI runs the pin only. No job runs the v2 floor, so a local run is the only evidence for the old side of a gate. The gates read the pin from `scripts/opencode-host-pins.json`, not the binary's version, so a run on a newer host needs a scratch copy with the pin changed as well as that binary.
6. **Run the guard on the logs, not only the tests.** A passing `bun test` run does not apply the guard's rules. A skip count on the pin is a failure for v2.
7. **Move the gate above the pin and watch the test fail.** A gate that can move without a failure is not selecting anything.
8. **Update the records that name a version.** `HARNESSES.md` rows say which versions each observation was made on, not "the pin". The `osv-scanner.toml` reasons that name an OpenCode package version move with the pin.

One exception is allowed and must be justified each time. An assertion may accept either form when another test pins the property that matters. The step-limit tests accept either request shape and either closing message, because a separate test in `tests/integration/sketcher-probe.test.ts` asserts on every host that a tool call on the limit step is dropped and no further request is made. The host's wording is not something the plugin depends on.

## Why This Matters

A skipped branch is the same hole as a relaxed assertion. Tests for behaviour that only a newer host has were first wrapped in version-keyed `describe.skipIf` blocks. A local run on the pin reported nine skips and no failures, and that was read as expected. In CI every shard passed and the required `Host Contract` check failed with `Unexpected skipped test(s) (not in the known-exempt set)`. The repair made each test assert what the older host does as well, which also pins that the plugin changes nothing there:

```ts
if (HOST_CHECKS_OPENCODE_API) {
  expect(run.post).toContain('Permission denied: opencode_api')
} else {
  expect(control.post).toContain(ROUTE_OFF) // 'opencode:// URLs are off'
  expect(run.post).toBe(control.post)
}
```

A relaxed assertion cannot detect a regression in either direction: the floor could start behaving like the pin, or the pin like the floor, and the test would pass.

A version gate has two sides, and CI exercises one. The side nobody runs is untested code that reads as coverage. An earlier break had exactly this cause: a test assumed a host feature that the floor did not have, and nothing ran the floor until the test was run there by hand.

An automated dependency PR moves the pin and nothing else. When the host has changed behaviour, that PR fails, and the working path is a pin change made together with the gates.

## When to Apply

- A pin or floor change fails a real-host test and the plugin is behaving correctly.
- A new test asserts host behaviour that differs between the floor and the pin.

Do not apply it when the plugin is wrong. Fix the plugin.

## Examples

A gate and its two exact branches, from `tests/integration/sketcher.test.ts`:

```ts
const HOST_ALLOWS_GRANDCHILD =
  Bun.semver.order(EXACT_OPENCODE_VERSION, '2.6.0') >= 0

if (HOST_ALLOWS_GRANDCHILD) {
  expect(childAnswer).toContain('GRANDCHILD-9 ran')
  expect(grandchildren).toHaveLength(1)
  expect(grandchildren[0]?.parentID).toBe(childID)
} else {
  expect(childAnswer).toStartWith('ERR ')
  expect(grandchildren).toEqual([])
  expect(host.requestsFor('c9b')).toEqual([])
}
```

The relaxed form to avoid:

```ts
expect(childAnswer).toMatch(/GRANDCHILD-9 ran|^ERR /)
```

Running the guard as CI does, with a built `dist/` and the host binary for the pin. The launcher has no `PATH` fallback, so the binary must be named:

```bash
set -o pipefail
export SYSTEMATIC_OPENCODE_HOST=v2 SYSTEMATIC_REQUIRE_OPENCODE_V2=1
export SYSTEMATIC_OPENCODE_V2_BIN=/absolute/path/to/opencode
failed=0
for s in 1 2 3 4; do
  bun test $(bun scripts/host-contract-guard.ts files --profile v2) \
    --shard=$s/4 --reporter=junit --reporter-outfile=junit-$s.xml 2>&1 | tee log-$s.txt || failed=1
done
bun scripts/host-contract-guard.ts --profile v2 \
  junit-1.xml log-1.txt junit-2.xml log-2.txt junit-3.xml log-3.txt junit-4.xml log-4.txt || failed=1
exit $failed
```

The guard checks file coverage, skips and the pass floor. It does not check for failed assertions, so each shard's own exit status has to be kept, as CI keeps it. Without `pipefail` the loop reports the status of `tee`.

Success prints `host-contract skip/pass guard passed for v2.`

A trap in this repository: `tests/unit/opencode-pin.test.ts` fails when any `.ts` file under `scripts/` or `tests/` contains a pinned version as a literal, comments included (the test `no pinned version (a current pin or a floor) appears under scripts/ or tests/`). A comment that named the range between two pins failed it. Word a comment by the threshold ("below the version that introduced it"), and check that a gate's threshold literal does not equal a current pin or floor. When a later pin lands on a threshold, keep the boundary and change only how it is written: moving the threshold would select the wrong assertion on the first version that has the behaviour.

The rule only knows the versions now in the pin file, so a version that is about to become the pin passes today and fails on the bump. Six comments named the next pin in full while the gates beside them were already safe:

```ts
// 2.7 removed the `webfetch` tool.
const HOST_HAS_WEBFETCH =
  Bun.semver.order(resolveTargetOpencodePin(HOST), [2, 7, 0].join('.')) < 0
```

The automated bump would have gone red on comments its diff does not contain. In comments, name a version that can become a pin as major.minor or by capability ("a host without the `webfetch` tool"). Before a bump, set the next version in the pin file in a scratch copy and run the host contract and the unit tier there. The host contract does not run this rule, and the unit tier does not run the host.

## Related

- `docs/solutions/workflow-issues/host-contract-evidence-is-ci-owned-2026-09-04.md`: CI proves the current pin. It does not prove the floor or the old side of a gate.
- `docs/solutions/workflow-issues/real-host-ci-catches-what-offline-gates-cannot-2026-09-06.md`: what only a real host shows.
- `docs/solutions/test-failures/release-workflow-test-pins-action-sha-2026-10-14.md`: a copy of a rotating pin in a test is the anti-pattern. A fixed behaviour threshold is a different thing.
- PR #1776 moved the v2 pin with these gates. PR #1747 fixed the earlier floor break. Issue #1737 records the decision not to add a floor job.
- PR #1885 replaced version-keyed skips with per-host assertions. PR #1892 reworded the comments that named the next pin.
- [A host namespace is not proof of an MCP tool, so a read-only role ran host session tools](../security-issues/read-only-role-ran-host-session-tools-through-a-grant-2027-01-02.md): re-read host namespaces on every pin bump.
