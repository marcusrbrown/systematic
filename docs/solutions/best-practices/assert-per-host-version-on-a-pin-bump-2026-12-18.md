---
title: On a host pin bump, assert each host version's behaviour and do not relax the assertion
date: 2026-12-18
category: best-practices
module: opencode-v2-integration-tests
problem_type: best_practice
component: testing_framework
severity: medium
applies_when:
  - "A bump of a pinned OpenCode version makes a real-host test fail"
  - "The failure is a host behaviour change between pins, not a plugin defect"
  - "The suite supports an older host than the pin, so behaviour differs by version"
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
4. **Run both sides on a real host.** Run the suite on the new pin and on the floor, and run the changed files on the previous pin. CI runs the pin only. No job runs the v2 floor, so a local run is the only evidence for the old side of a gate.
5. **Move the gate above the pin and watch the test fail.** A gate that can move without a failure is not selecting anything.
6. **Update the records that name a version.** `HARNESSES.md` rows say which versions each observation was made on, not "the pin". The `osv-scanner.toml` reasons that name an OpenCode package version move with the pin.

One exception is allowed and must be justified each time. An assertion may accept either form when another test pins the property that matters. The step-limit tests accept either request shape and either closing message, because a separate test in `tests/integration/sketcher-probe.test.ts` asserts on every host that a tool call on the limit step is dropped and no further request is made. The host's wording is not something the plugin depends on.

## Why This Matters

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

A trap in this repository: `tests/unit/opencode-pin.test.ts` fails when any `.ts` file under `scripts/` or `tests/` contains a pinned version as a literal, comments included. A comment that named the range between two pins failed it. Word a comment by the threshold ("below the version that introduced it"), and check that a gate's threshold literal does not equal a current pin or floor. When a later pin lands on a threshold, keep the boundary and change only how it is written: moving the threshold would select the wrong assertion on the first version that has the behaviour.

## Related

- `docs/solutions/workflow-issues/host-contract-evidence-is-ci-owned-2026-09-04.md`: CI proves the current pin. It does not prove the floor or the old side of a gate.
- `docs/solutions/workflow-issues/real-host-ci-catches-what-offline-gates-cannot-2026-09-06.md`: what only a real host shows.
- `docs/solutions/test-failures/release-workflow-test-pins-action-sha-2026-10-14.md`: a copy of a rotating pin in a test is the anti-pattern. A fixed behaviour threshold is a different thing.
- PR #1776 moved the v2 pin with these gates. PR #1747 fixed the earlier floor break. Issue #1737 records the decision not to add a floor job.
