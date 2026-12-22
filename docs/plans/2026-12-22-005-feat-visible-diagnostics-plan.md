---
title: "feat: Show Systematic diagnostics as TUI toasts on OpenCode v1 and v2"
type: feat
status: completed
date: 2026-12-22
origin: docs/brainstorms/2026-12-22-visible-diagnostics-requirements.md
---

# feat: Show Systematic diagnostics as TUI toasts on OpenCode v1 and v2

## Overview

Systematic reports problems with `console.error` and `console.warn`. On OpenCode v2 the host discards that output, so nobody sees it. On OpenCode v1 it is written raw over the TUI screen and never reaches the log.

This plan gives every diagnostic a classification where it is raised, and gives each host a sink that acts on it. A diagnostic the person can fix, or one that says a feature stopped working, becomes a toast. On v1 the screen stays clean and the full line goes to the host log. On v2 a TUI-side part of the package shows the toasts and a command that lists the full lines.

The work ships in two phases. Phase 1 is v1 and needs only the server plugin. Phase 2 is v2 and adds a second package entry point.

## Problem Frame

See the origin document. Two facts found during planning sharpen it:

- A v1 toast sent during plugin start is lost, and the call reports success either way. A toast sent about 1 s or more after start is shown (observed on 1.19.6, three runs).
- An invalid user config is thrown, not logged. On v1 the person sees nothing. On v2 the host shows its own "Plugin failed" toast and does not load Systematic's TUI part. The owner chose to leave this as it is and document it.

## Requirements Trace

Carried from the origin document:

- R1. A diagnostic the person can fix becomes a toast.
- R2. A diagnostic that says a feature stopped working, for a reason the person did not choose, becomes a toast.
- R3. Any other diagnostic does not.
- R4. Every v1 and v2 diagnostic is classified, and the classification is recorded where a contributor adding one will find it.
- R5. A qualifying diagnostic appears as a toast in an attached TUI on both hosts.
- R6. A toast adds nothing to the transcript or to any model request.
- R7. A qualifying diagnostic raised when no TUI can show it is held and shown once one can.
- R8. Each distinct diagnostic toasts at most once per server process. Different projects are distinct.
- R9. Several waiting diagnostics become one summary toast: the count, the first, and where the rest are.
- R10. Showing a toast never fails or delays the work that raised it.
- R11. On v2 every diagnostic is still written to standard error.
- R12. In an interactive v1 TUI session nothing is written over the screen.
- R13. On v1 every diagnostic is written to the host log.
- R14. On v1, `opencode run` and `opencode serve` keep writing to standard error.
- R15. On v2 a TUI command shows the full line of each diagnostic raised since the server started, from a bounded in-memory list.
- R16. A toast shows whatever helps the person fix the problem.
- R17. A toast is short enough to read in the time the host shows it.
- R18. A toast says where the full line is.

Decided during planning (owner rulings, 2026-12-22):

- D1. R1 to R3 are read this way. A partial loss, where the feature still works with less detail, does not toast. A failure the person already saw, because they just ran the command, does not toast again. The catch-all `<label> failed` message is classified per call site. A failed installer toasts. A request-time failure toasts only when that request went out without something Systematic promised (the bootstrap was not applied, or Sketcher's limits were not applied); its toast says "not applied", as a short text given at that site. A failure in bookkeeping around a request (a usage line, cleanup, a tracker) does not toast.
- D2. "Distinct" (R8) is the diagnostic's kind, the project directory, and its subject. The subject is the setting or name involved, plus the config file that declared it when there is one. It is never the rendered text.
- D3. On v1, held toasts are sent once, 5 s after the first plugin start in the process, without waiting for a prompt. This is a timing choice, not a readiness signal, and it narrows R7 on v1: a TUI that attaches to `opencode serve` after the send sees no startup toast, and the line is in the host log. Another plugin's startup toast at the same moment can replace ours; that is accepted.
- D4. On v1, `--mini` gets the clean screen and the host log, and no toast.
- D5. On v1, `opencode serve` also sends toasts. An attached TUI shows them.
- D6. An invalid user config stays fatal on both hosts. The guides say what the person sees.
- D7. On v2, each TUI shows a project's toast once for itself. Two TUIs on one server both show it, and a TUI that is closed and reopened shows it again. This narrows R8 on v2 to at most once per TUI per server process. A TUI that started in a project without Systematic gets no toasts or command until it is restarted in one that has it.
- D8. Auth-file contents and auth-derived values never appear in a toast. No current diagnostic line carries them, and a toast is built from the line.
- D9. Every toast on both hosts has the title "Systematic". A fixable problem uses the warning style and a feature that stopped uses the error style. A summary uses the more serious style of what it holds.
- D10. A summary names the most serious waiting problem: a feature that stopped comes before a fixable problem, and within a kind the first raised. This replaces "the first" in R9.

## Scope Boundaries

- Pi and Claude Code are unchanged, and so is the CLI's output.
- No diagnostic's standard-error wording changes. No new diagnostic is added.
- No setting turns toasts off. Systematic writes no log file.
- No notice is written into the transcript when a toast cannot be shown.
- On v1 there is no command that lists diagnostics.
- An invalid user config is not caught or downgraded (D6).
- No server-side record of which TUI showed which toast (D7).
- On v1, no resend for a TUI that attaches after the toasts were sent (D3).

### Deferred to Separate Tasks

- None for the `sketcher.extra_tools` reports: #1813 merged before this work started, so its two reports (a named tool that is not offered, and a removed direct-only MCP server) are classified in Unit 5 with the other v2 diagnostics. Both are `fixable`.
- A v2 floor CI job: not planned (#1737 is closed). Floor runs here are local.

## Context & Research

### Relevant Code and Patterns

- `src/lib/config.ts`: `LoadConfigOptions.warningSink` is the one injectable seam for config-load warnings. It takes a string and defaults to `console.warn`. The loader already holds, replays and caps warnings. `noticeSkippedProjectConfig` dedupes per process with a module-level `Set`.
- `src/lib/bootstrap.ts`: two bare `console.error` calls in the bootstrap readers, with no injectable reporter. `BootstrapCompositionOptions` is where one would go. Pi calls these readers directly.
- `src/lib/opencode-v2.ts`: `reportDiagnostic` and `DIAGNOSTIC_PREFIX` write the `systematic: ` line. Installers receive it as `V2InstallInput.report`. `createSafeGuard` has its own `reportFailure` for the `<label> failed: <error>` message. `setupOpenCodeV2` returns early when the asset plan fails, before any installer runs. Four call sites write to `console` directly.
- `src/lib/opencode-v1.ts`: no reporter. It loads config without a sink and calls `client.app.log` in two places for info lines. `src/lib/config-handler.ts` and `src/lib/slim-preflight.ts` write to `console` directly.
- `src/lib/opencode-v2-sketcher.ts`: `oncePerSession` and `oncePerSessionAndName` are per-session dedupe wrappers over `report`.
- `src/lib/pi-delegate-tool.ts`: `ctx.ui.notify` is the one existing case of a notice sent to a UI instead of into an answer.
- `package.json`: `exports` has only `"."`. The build is `bun build` over `src/index.ts` and `src/cli.ts` with `--splitting`, then `src/pi.ts` separately.
- `tests/process/package-exports.test.ts`: scans every `.js` under `dist/` for runtime imports of the OpenCode packages, and checks the main entry's default-only shape and an isolated install.

Host facts (source reading at v1 1.19.6 and 1.18.29, v2 2.6.4 and 2.4.2, unless marked observed):

- v1 `client.tui.showToast({ body: { title?, message, variant, duration? }, query?: { directory? } })` and `client.app.log({ body: { service, level, message, extra? } })` have the same signatures at the pin and the floor. `app.log` reached `opencode.log` in every mode (observed, 1.19.6).
- v1: the local TUI runs the server in a worker, so `Bun.isMainThread` is `false` there and `true` under `run`, `serve` and `--mini` (observed). `--mini` has `--mini` in `process.argv` (observed). Plugin `console` output lands on the screen in the TUI and in `--mini` (observed).
- v1: a new toast replaces the one on screen. The default duration is 5 s. The TUI filters toasts by workspace only.
- v2: `ctx.rpc.register` accepts a plain object with JSON Schema and returns an event emitter. Events are not replayed. A call fails with `rpc.unavailable` until that location's plugin has registered. The registry is per location, and events reach every subscriber with `event.location`.
- v2: the TUI part is loaded from `exports["./tui"]` when the server plugin is active in the TUI's default location. It needs a default export with a string `id` and a `setup` function. `ui.toast.show`, `ui.dialog.alert`, `keymap.layer` and `client.rpc` exist at the floor.
- v1's `opencode plugin` install command writes a `tui.json` entry for a package that has `exports["./tui"]`, and a v1 TUI plugin's default export is `{ id?, tui }`.

Research files, outside the repository: `~/.cache/systematic-scratch/freehand/visible-diagnostics-research.md` (sections A to G) and `~/.cache/systematic-scratch/freehand/diagnostics-inventory.md` (the 54 v2 and 23 v1 templates with a first classification).

### Institutional Learnings

- `docs/solutions/integration-issues/opencode-plugin-hook-silent-defect-swallow-2026-05-19.md`: a throw inside a hook can vanish on v1 and can break a request on v2. Reporting must never throw, and the v2 safe guard's never-throw contract must hold when its reporter fails.
- `docs/solutions/best-practices/attribute-diagnostics-to-the-declaration-that-emitted-them-2026-11-05.md`: names collide across config layers, so a warning keeps the identity of the declaration that raised it. Dedupe must not use rendered text (D2). Warnings withheld from forwarded replies for trust reasons stay withheld.
- `docs/solutions/integration-issues/opencode-plugin-factory-duplicate-registration-2026-05-04.md`: v1 module state is shared across plugin loads and directories. A process-wide dedupe key must include the directory, and must not make plugin registration a singleton.
- `docs/solutions/integration-issues/isolated-opencode-subprocess-fixtures-2026-05-14.md`: prove a packaged entry through a packed, isolated install and a real host, with positive assertions. A host can catch a plugin load failure and still exit zero.
- `docs/solutions/best-practices/pi-extension-warnings-once-per-process-2026-10-22.md`: the Pi once-per-process claim uses `globalThis` under a registered symbol, because a module-level `Set` is not process-wide when a module is loaded twice.
- Project rule: an externalized optional peer must never be a runtime import in emitted `dist/*.js`.

### External References

- AFT 0.74.0 and Magic Context 0.49.154, v1 path: both send the startup toast un-awaited behind an unref'd 5 s timer. Magic Context sends ordinary notices through a queue to a TUI-side plugin.

## Prior-Art Survey

```json
{
  "schema_version": 2,
  "verdict": "extend",
  "scope": "src/, scripts/, skills/, .opencode/, .agents/ of the systematic repository",
  "freshness": { "vcs_reference": "1044056c842d7a4f9f5f84ed92b36ce70136b844" },
  "budget": { "max_search_passes": 5, "max_candidate_inspections": 14, "exhausted": false },
  "candidates": [
    { "path_or_symbol": "src/lib/opencode-v2.ts:reportDiagnostic / V2InstallInput.report", "description": "Writes one `systematic:`-prefixed diagnostic line to server stderr; installers receive it as `report`.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/opencode-v2.ts:createSafeGuard / reportFailure", "description": "Never-throw wrapper for installers and registered callbacks; reports `<label> failed: <message>` to console.error.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/config.ts:LoadConfigOptions.warningSink", "description": "Injectable sink for config load warnings, with held, buffered and capped delivery; default console.warn.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/opencode-v1.ts:client.app.log", "description": "Writes `service: systematic` entries to the host log; today only two info lines.", "disposition": "extend" },
    { "path_or_symbol": "src/lib/config.ts:noticeSkippedProjectConfig", "description": "Warns once per process per project file and reason (`skippedProjectNotices`).", "disposition": "insufficient", "insufficiency_reason": "Covers one message, holds state at module scope, and delivers only to the warning sink." },
    { "path_or_symbol": "src/pi.ts:claimPackagedWarnings", "description": "Once-per-process claim on globalThis under a registered symbol for packaged-persona warnings.", "disposition": "insufficient", "insufficiency_reason": "Pi only, one boolean for a fixed pair of messages, writes to stderr." },
    { "path_or_symbol": "src/lib/pi-delegate-tool.ts:ctx.ui.notify", "description": "Shows a `routingNotice` in the Pi UI after a delegate call.", "disposition": "insufficient", "insufficiency_reason": "Pi tool context only; informational routing, with no buffer or read-back." },
    { "path_or_symbol": "src/lib/opencode-v2-commands.ts:buildCommand", "description": "Refused or failed command is reported and thrown to the invoker.", "disposition": "insufficient", "insufficiency_reason": "Reaches the person only for a command they just ran." },
    { "path_or_symbol": "src/lib/opencode-v2-sketcher.ts:oncePerSession", "description": "Bounded per-session report dedupe.", "disposition": "insufficient", "insufficiency_reason": "Keyed by session, not by distinct problem per process; no delivery of its own." },
    { "path_or_symbol": "src/cli.ts:loadSearchSettingsForCli / config show", "description": "Reloads config from a terminal and prints loader warnings and search state.", "disposition": "insufficient", "insufficiency_reason": "Recomputes load-time problems only; cannot show what the running process raised." },
    { "path_or_symbol": "src/lib/search-tool.ts:executeSearch", "description": "Returns a `config unreadable` note and warnings inside the tool reply.", "disposition": "insufficient", "insufficiency_reason": "Delivered through the conversation, which the concern excludes." },
    { "path_or_symbol": "src/lib/opencode-v2-skills.ts:createDurableSkillOutputs", "description": "Bounded records in the host's plugin storage (`ctx.storage`).", "disposition": "insufficient", "insufficiency_reason": "Stores skill outputs, not problems, and nothing reads it from a UI." }
  ],
  "excluded_scopes": [
    { "scope": "OpenCode host and TUI source", "reason": "Outside this workspace; host channels are covered in Context & Research." },
    { "scope": "tests/ and docs/", "reason": "They verify or describe handlers and do not handle the concern." }
  ]
}
```

## Key Technical Decisions

- **Classify where the diagnostic is raised.** Each emit site passes a notice class (`fixable`, `degraded` or `none`) and an identity (a kind plus the setting or name involved) with its line. On v2 the class is a required argument of the reporter, so a new diagnostic cannot be added without choosing one. This is the R4 record a contributor meets. A short section in `src/lib/AGENTS.md` states the three classes and the D1 readings.
- **Extend the existing seams; add no parallel path.** `warningSink` gains an optional second argument that carries the class and identity. A sink that reads only the string behaves as before, so the CLI, Pi and the default `console.warn` are unchanged. The bootstrap readers gain an optional reporter. The remaining bare `console` calls on OpenCode paths move onto the host's reporter.
- **One host-neutral core, two host sinks.** A small core module owns the diagnostic record, identity and once-per-process dedupe. The v1 sink and the v2 store each use it. The core imports nothing from a host.
- **Dedupe key is kind + subject + project directory (D2).** The subject includes the declaring config file when there is one, so the same key in the user file and the project file is two problems. Rendered text and error text are never part of the key. The catch-all failure message uses its label as the subject. The dedupe state is process-wide through `globalThis` under a registered symbol, as Pi's claim is, because a module-level value is not reliably process-wide. It is bounded: past a fixed number of keys, new problems are logged and not toasted.
- **Existing upstream dedupe is audited, not trusted.** `noticeSkippedProjectConfig` and the v1 read-only-agent notice suppress by file or name before the sink sees a second project's occurrence. Each is changed to key by directory as well. Their suppression stays in place, so a sink that reads only the string (the CLI, Pi) receives exactly what it does today.
- **Toast text comes from the line.** A toast is titled "Systematic" (D9). Its message is the diagnostic's line without its prefix, with home and project paths abbreviated, flattened to one line and cut to a fixed length, followed by the pointer to the full line. An emit site gives a short text only when its line, with a realistic path, would lose the setting, the name or the remedy at the cut; a test over the longest templates decides which sites those are. The D1 "not applied" sites also give one. No other per-diagnostic toast copy is written.
- **Reporting is detached and guarded.** No toast, log or RPC call is awaited on the path that raised the diagnostic. Each call is wrapped so a synchronous throw, a rejection or a call that never settles has no effect on the caller or on the other channels. A failure inside reporting is dropped, never reported through the same reporter.
- **v1 mode test.** The screen is kept clean when `Bun.isMainThread` is `false` (the local TUI) or `process.argv` has `--mini`. In every other case standard error is written as today. The host log is written in every mode. Both inputs are read through one small function with injectable values, so tests can set them.
- **Toast pacing, both hosts.** Qualifying diagnostics queue per project directory. A diagnostic is flushed after a short coalescing delay, and never sooner than one toast duration after the previous flush for that directory, so Systematic does not replace its own toast while it is on screen. A flush with one waiting diagnostic sends it; a flush with several sends the summary (D10).
- **v1 toast timing (D3).** Nothing is flushed before an unref'd timer fires 5 s after the first plugin start in the process. A project whose plugin starts later than that follows the pacing rule alone. Toasts are sent in every mode; `run` and `--mini` show none.
- **v2 server part keeps a bounded list and answers a pull.** Per location, the server part keeps the distinct qualifying notices, each with its own full line, and the last 200 emitted lines (every diagnostic, toast or not) with a count of dropped older ones. A notice's line is kept with the notice, so it outlives the 200-line window. The notice list has its own fixed bound. One RPC method returns everything for one location with a server epoch; the caller passes the location explicitly (Unit 4). One event says "changed" and carries no content. The RPC is registered first in setup, before the asset plan, so the "nothing installs" diagnostic can be fetched. If registration fails, standard error is still written and nothing else changes.
- **v2 TUI part reconciles by pulling.** It subscribes to "changed" first, then pulls for the project the person is viewing. It pulls again on every "changed" whose location is the viewed project, on every connect and reconnect of the host's data stream, and when the command runs. Nothing fires when the viewed project changes (Unit 4), so a project the person switches to shows its waiting notices at its next diagnostic or when the command runs; this is a stated limit. The first toast is sent no sooner than 1 s after the TUI part starts, because an earlier one is lost on the floor. After each pull it toasts the notices it has not shown for that server epoch and location. A pull that answers `rpc.unavailable` is retried at a slow, capped interval and does not give up while the TUI is open. A new epoch means the server restarted, so its notices toast again. Nothing is awaited in a way that can block the TUI, and no handler may throw, because a rejection there prints over the screen.
- **The v2 command is `/systematic-diagnostics`.** It is a slash command and a palette entry labelled "Systematic: diagnostics". It opens the scrolling select dialog with one row per entry: the distinct notices first, then the recent lines, newest first, with the dropped count. A row is cut at the dialog edge, so choosing a row opens that entry's full line in the alert dialog, which wraps. It is registered from `setup` (Unit 4).
- **One `./tui` module valid on both hosts.** The default export is `{ id, tui, setup }`. `setup` is the v2 part. `tui` is a v1 no-op, present only because v1's installer registers the entry. It is built on its own, with no shared chunk with the server entry and no runtime import from a host package.
- **Phase 2 starts with a mechanics proof.** Four v2 facts were read in source and not run: auto-loading `./tui` from a packed install, registering a command from `setup`, `rpc.*` events on the data stream, and whether the alert dialog scrolls. Unit 4 runs them in a live TUI before any v2 code is designed around them.

## Open Questions

### Resolved During Planning

- How late a v1 toast must be sent: about 1 s or later is shown; 5 s is used (D3).
- Telling a v1 TUI from `run` and `serve`: the worker-thread test, plus `--mini` in the arguments.
- Whether `app.log` works from plugin start on v1: yes, in every mode (observed on the pin).
- What makes two diagnostics the same: D2.
- How the v2 TUI part learns of earlier diagnostics: it pulls on start.
- List size on v2: 200 lines, oldest dropped, with a dropped count shown.
- Which messages toast: the classification table committed in Unit 1 (shared and v1) and Unit 5 (v2), drawn from the planning inventory with the D1 readings.

### Deferred to Implementation

- The exact toast length and duration on each host. Start from 200 characters and the host default; settle it in the live checks (Units 3 and 8).
- The v1 coalescing delay. Start from 1 s.
- Whether v2 locations share one module instance. The `globalThis` dedupe state makes the answer not matter for dedupe; the store is per location either way.
- Whether the v1 worker test holds on 1.18.29 for `serve`, `attach` and `--mini`, which were not run. Unit 3 runs them.

## High-Level Technical Design

> *This illustrates the intended approach and is directional guidance for review, not implementation specification. The implementing agent should treat it as context, not code to reproduce.*

What each v1 mode does with one diagnostic:

| v1 mode | How it is recognised | Standard error | Host log | Toast |
|---|---|---|---|---|
| Local TUI | not the main thread | no | yes | sent; shown |
| `--mini` | main thread, `--mini` in arguments | no | yes | sent; not shown |
| `run` | main thread | yes | yes | sent; nobody to show it |
| `serve` | main thread | yes | yes | sent; an attached TUI shows it |

The v2 flow:

```mermaid
sequenceDiagram
    participant E as Emit site
    participant S as Server part (per location)
    participant T as TUI part
    participant P as Person
    E->>S: line, class, identity
    S->>S: write stderr (unchanged); append to list; dedupe notice
    S-->>T: event "changed" (no content)
    T->>S: pull
    S->>T: epoch, notices with their lines, recent lines, dropped count
    T->>P: one toast, or one summary toast
    P->>T: runs the diagnostics command
    T->>S: pull (all)
    T->>P: dialog with the full lines
```

A TUI that attaches late, or reconnects, starts at the pull. It filters out what it has already shown.

## Implementation Units

### Phase 1: OpenCode v1

- [x] **Unit 1: Classification seam and the shared and v1 emit sites**

**Goal:** Every diagnostic raised on a v1 path carries a class and an identity, with no change to what any host or tool prints.

**Requirements:** R1, R2, R3, R4, D1, D2

**Dependencies:** None

**Files:**
- Create: `src/lib/diagnostics.ts`
- Modify: `src/lib/config.ts`, `src/lib/bootstrap.ts`, `src/lib/config-handler.ts`, `src/lib/slim-preflight.ts`, `src/lib/opencode-v1.ts`
- Modify: `ARCHITECTURE.md`, `src/lib/AGENTS.md`
- Test: `tests/unit/diagnostics.test.ts`, `tests/unit/config.test.ts`, `tests/unit/bootstrap.test.ts`, `tests/unit/config-handler.test.ts`, `tests/unit/slim-preflight.test.ts`

**Approach:**
- The core module defines the record (line, class, identity), the dedupe key, and the process-wide once-per-key claim.
- `warningSink` takes an optional second argument. Every warning the loader emits passes one. The held, replayed and capped paths carry it through unchanged.
- The bootstrap readers and the v1 `console` call sites take a reporter. With none given they print exactly as today.
- Classify the 19 shared and 4 v1-only templates, applying D1. The suppression-count lines (a count of omitted warnings) are `none` and are not counted as a problem in a summary.
- Key the two upstream dedupes named in Key Technical Decisions by directory, keeping their suppression.
- `src/lib/AGENTS.md` gains the three classes, the D1 readings, the rule that every new diagnostic passes a class, and a table of each shared and v1 diagnostic with its class. The planning inventory is outside the repository; this table is the committed record.

**Execution note:** Add characterization tests for the current printed output of each touched emit site before changing it.

**Patterns to follow:**
- `LoadConfigOptions.warningSink` and its held-warning handling in `src/lib/config.ts`
- `claimPackagedWarnings` in `src/pi.ts` for the process-wide claim

**Test scenarios:**
- Happy path: a config with an ignored key loads with a recording sink -> the sink receives the unchanged line plus class `fixable` and an identity naming the key and the source file.
- Happy path: each classified shared and v1 template, raised through its real code path -> the expected class.
- Edge case: the same key ignored in the user file and in the project file -> two different identities.
- Edge case: two aliases of one declaration -> one identity.
- Edge case: the same warning raised for two project directories -> the once-per-key claim allows each once.
- Edge case: a held warning that is replayed, and one dropped by the 20-item cap -> the class and identity survive; the count line is `none`.
- Error path: a sink or reporter that throws -> the load or read completes and returns the same value as without it.
- Integration: the CLI's `config show`, and Pi's use of the config and bootstrap readers, with no second argument consumed -> byte-identical output to before.

**Verification:**
- No test that asserts printed text on the CLI, Pi or Claude Code paths changes.
- The module table and codemap entries for the new module pass the content gate.

- [x] **Unit 2: v1 delivery: clean screen, host log, held toasts**

**Goal:** On v1, diagnostics go to the host log, stay off an interactive screen, and qualifying ones toast once per project per process.

**Requirements:** R5, R6, R7, R8, R9, R10, R12, R13, R14, R16, R17, R18, D3, D4, D5, D8

**Dependencies:** Unit 1

**Files:**
- Create: `src/lib/opencode-v1-diagnostics.ts`
- Modify: `src/lib/opencode-v1.ts`, `src/lib/config-handler.ts`, `src/lib/slim-preflight.ts`
- Modify: `ARCHITECTURE.md`, `src/lib/AGENTS.md`
- Test: `tests/unit/opencode-v1-diagnostics.test.ts`, `tests/unit/opencode-v1-golden.test.ts`, `tests/integration/opencode-v1.test.ts`

**Approach:**
- The v1 sink is built in `createOpenCodeV1Hooks`, which holds `client`, and is passed to the config load, the config handler, the preflight and the bootstrap readers.
- For each diagnostic: write the host log entry (service `systematic`, level from the class); write standard error unless the mode test says the screen is interactive; queue a toast when the class qualifies and the once-per-key claim succeeds.
- The toast queue and timers follow the timing decision. Timers are unref'd. The toast call passes the project directory.
- A single toast is the trimmed line plus a pointer that names the OpenCode log and the search term `service=systematic`. A summary says how many problems, gives the most serious (D10), and has the same pointer. Title and style follow D9.
- The diagnostics that fire both at plugin start and in the `config` hook produce two log entries and one toast.
- The golden client stub has only `app.log`, so the sink tolerates a client with no `tui`.

**Execution note:** Implement test-first. The real-host scenario comes first, because it fixes the contract the unit tests then cover in detail.

**Patterns to follow:**
- The existing guarded `client.app.log` calls in `src/lib/opencode-v1.ts` for the call shape only; they await, and this sink must not.
- `bounded` in `src/lib/child-control.ts` if a deadline helper is needed.

**Test scenarios:**
- Happy path (AE6): TUI mode, one `fixable` diagnostic at start -> no standard-error write, one log entry with the full line, one toast after the first flush carrying the name involved and the log pointer.
- Happy path (AE11): three ignored keys at start -> one summary toast with the count 3 and the first key; three log entries.
- Happy path (D10): an ignored key raised before a feature-stopped diagnostic -> the summary names the stopped feature and uses the error style.
- Happy path (D9): a single fixable toast -> title "Systematic", warning style.
- Happy path (AE10): a `none` diagnostic in TUI mode -> log entry only.
- Happy path (AE5): `run` or `serve` mode -> the unchanged standard-error line and a log entry.
- Happy path (D4): `--mini` in the arguments on the main thread -> no standard-error write, a log entry.
- Edge case (AE3): the same diagnostic raised five times, including once at start and once in the `config` hook -> one toast, five log entries.
- Edge case: the same diagnostic for two project directories -> two toasts, each sent with its own directory.
- Edge case: a diagnostic raised 2 s after a toast was flushed -> its toast is sent no sooner than one toast duration after the previous one.
- Edge case: three diagnostics arriving over two seconds after the first flush -> one summary, not three replacing toasts.
- Edge case: a line longer than the limit, and one with a newline and a long path -> one line, paths abbreviated, cut, pointer still present.
- Edge case: each of the longest templates with a realistic home-directory path -> the toast still shows the setting or name and the remedy, from the line or from the site's short text.
- Edge case: a project whose plugin starts 30 s into the process -> its toast follows the pacing rule and does not wait a further 5 s.
- Edge case: no diagnostics -> no toast call and no timer left running that holds the process open.
- Error path (AE9): `showToast` throws synchronously, rejects, or never settles, during plugin start and inside a hook -> the hook returns the same value at the same time; the log entry is still written.
- Error path: `app.log` throws, rejects or never settles -> the toast is still sent; nothing is printed in TUI mode.
- Error path: a client with no `tui` or no `app` -> no throw.
- Integration (real host, `serve`): a project with an ignored config key -> the SDK event stream shows one `tui.toast.show` for the directory after the delay, the server's standard error still has the line, and `opencode.log` has it.
- Integration: the golden tests record the new `app.log` calls and no `console` call in TUI mode.

**Verification:**
- The v1 real-host file passes on the pin and on the floor.
- No hook registered on v1 changes its return value or its key list.

- [x] **Unit 3: v1 guides, evidence and a live TUI check**

**Goal:** The docs say where v1 diagnostics go, and a live TUI run on the pin and the floor is recorded.

**Requirements:** R5, R12, R13, R17, D4, D5, D6

**Dependencies:** Unit 2

**Files:**
- Modify: `HARNESSES.md`, `ARCHITECTURE.md`
- Modify: `docs/src/content/docs/guides/architecture.mdx`, `docs/src/content/docs/guides/search.mdx`, `docs/src/content/docs/reference/configuration.mdx`, `docs/src/content/docs/guides/native-orchestration.mdx`, `docs/src/content/docs/guides/skills-as-commands.mdx`, `docs/src/content/docs/guides/v3-migration.mdx`, `docs/src/content/docs/guides/model-profiles.mdx`, `docs/src/content/docs/guides/cross-project-connections.mdx`

**Approach:**
- One place in the architecture guide states the v1 channels per mode (the table above), where the host log is and the `service=systematic` search term, what an invalid user config shows (D6), and the two D3 limits (a late `attach`, and another plugin's toast at the same moment). Another guide is edited only where it names a channel that is now wrong.
- Run the packed build in a real v1 TUI in a pseudo-terminal, as the planning spike did, on 1.19.6 and 1.18.29: local TUI, `--mini`, and `serve` with `attach`. Record what was seen as `HARNESSES.md` rows, with versions.
- Settle the toast length and duration from that run.

**Test expectation:** none -- documentation and a recorded manual run; behavior is covered in Unit 2.

**Verification:**
- The live run shows a toast after about 5 s with no prompt sent, no Systematic text on the screen, and the line in `opencode.log`, on both versions.
- `bun run docs:verify` passes.

### Phase 2: OpenCode v2

- [x] **Unit 4: Prove the v2 TUI mechanics** (observed 2026-12-22 on 2.6.4 and 2.4.2; results below, evidence rows land with Unit 8)

**Goal:** The four unrun v2 facts are observed on the pin and the floor before any v2 code depends on them.

**Requirements:** R5, R7, R15 (feasibility)

**Dependencies:** None (can run during Phase 1)

**Files:**
- Modify: `HARNESSES.md` (rows for what was observed)

**Approach:**
- A throwaway package with a server plugin and a `./tui` entry, packed and installed into an isolated OpenCode home, driven in a pseudo-terminal on 2.6.4 and 2.4.2.
- Observe: the TUI part loads with no user config; a command can be registered and run (from `setup`, and from a rendered slot if that fails); a server event arrives through the data stream after the TUI part starts, and after a server restart; a pull before the server plugin registers answers `rpc.unavailable` and later succeeds; a dialog shows 200 lines usably; what a second TUI and a second project directory receive.
- Also observe: whether the TUI part can learn that the viewed project changed; whether a toast replaces or stacks; whether the dialog wraps a long line or cuts it; and how the host's resolver reports the `./tui` entry.
- If a fact fails on the floor only, bring the owner the choice between a degraded floor behavior and raising the floor. If the TUI part cannot load from the package at all, stop Phase 2 and return to the owner.

**Observed (both versions unless noted):**
- The TUI part loads from the installed package's `./tui` export with no TUI config, from global or project-only plugin config.
- A call with no location goes to the server's root directory, and can answer `rpc.unavailable` forever when the plugin is listed only for another project. The working call passes the project location explicitly. A method with no input is called with `null`.
- "changed" arrives on both subscription routes. Each payload carries the location's directory, and every TUI receives every location's events.
- After a server restart the TUI reconnects by itself, both subscriptions fire again, and a pull returns a new epoch. An event emitted while disconnected is not replayed.
- `keymap.layer` from `setup` works and does not throw; the command runs by slash name and from the palette.
- The alert dialog wraps a long line and does not scroll. The select dialog scrolls and cuts a long row.
- A second toast replaces the first; each stays about 5 s. A toast sent at setup time was lost on 2.4.2 and shown on 2.6.4.
- The viewed project can be read on demand from the router. Nothing fires when it changes.
- v1 1.19.6: installing the package writes a `tui.json` entry, the TUI starts cleanly, and the `tui` function is called once.
- Not determined: toast variant colours; why `opencode plugin list` printed nothing while the TUI part was active.

**Test expectation:** none -- a recorded probe; nothing ships from this unit except evidence rows.

**Verification:**
- Each observation listed in Approach has a result on both versions, or a stated blocker.

- [x] **Unit 5: v2 server part: classified reporter, list and pull**

**Goal:** On v2, every diagnostic carries a class, is kept in a bounded per-location list, and can be pulled over the plugin RPC, with standard error unchanged.

**Requirements:** R1, R2, R3, R4, R8, R10, R11, R15, D1, D2, D8

**Dependencies:** Units 1 and 4

**Files:**
- Create: `src/lib/opencode-v2-diagnostics.ts`
- Modify: `src/lib/opencode-v2.ts` and each v2 installer that calls `report` (`src/lib/opencode-v2-sketcher.ts`, `src/lib/opencode-v2-commands.ts`, `src/lib/opencode-v2-skills.ts`, `src/lib/opencode-v2-skill-access.ts`, `src/lib/opencode-v2-tool-guard.ts`, `src/lib/search-tool.ts`, and the others the inventory lists)
- Modify: `ARCHITECTURE.md`, `src/lib/AGENTS.md`
- Test: `tests/unit/opencode-v2-diagnostics.test.ts`, `tests/unit/opencode-v2.test.ts`, `tests/integration/opencode-v2.test.ts`

**Approach:**
- `report` takes a required class and identity. Classify the 35 v2-only templates with D1, and add them to the table in `src/lib/AGENTS.md`. The safe guard's failure reporter takes the class from its caller: installer registration is `degraded`; a request-time callback is `degraded` only where D1 says the request lost something promised (the bootstrap put, the Sketcher request limit), and `none` otherwise. The table names each request-time site and its class.
- The four bare `console` call sites and the loader warnings on the v2 path go through the reporter, with the same printed text.
- The store and the RPC registration happen first in setup. The store is created even when registration fails.
- The pull answers for the location the caller names. The event carries no line.
- Per-session reporters (`oncePerSession`) stay as they are for standard error; the notice dedupe is the core's.

**Execution note:** Implement test-first, starting with the real-host pull.

**Patterns to follow:**
- `reportDiagnostic` and `createSafeGuard` in `src/lib/opencode-v2.ts`
- The RPC definition shape observed in Unit 4

**Test scenarios:**
- Happy path (AE1, AE12): a diagnostic raised during setup -> standard error has the unchanged line; a pull returns it as a line and, when qualifying, as a notice with a sequence number.
- Happy path (AE8): a `none` diagnostic -> in the lines, not in the notices.
- Happy path (AE2): an installer that fails to register -> a `degraded` notice naming the feature.
- Edge case (AE3): the same diagnostic five times -> five lines, one notice.
- Edge case: the catch-all failure for one label with five different error texts -> one notice.
- Edge case: line 201 -> the oldest is dropped and the dropped count is 1; a notice whose line left the window is still returned with its full line.
- Edge case: a request-time bootstrap failure, and a request-time usage-line failure -> the first is a notice, the second is not.
- Edge case: more distinct notices than the notice bound -> the list stops growing and the pull says how many were not kept.
- Edge case: two locations in one server -> each pull returns only its own lines and notices.
- Error path: the asset plan fails -> the RPC is registered and the pull returns the "nothing installs" line.
- Error path: `ctx.rpc` is absent, or `register` throws -> setup completes, standard error is written, no throw.
- Error path (AE9): the event emit throws or never settles inside a request hook -> the request is unchanged and on time.
- Error path: the reporter throws inside the safe guard's catch -> the guard still does not throw.
- Integration (real host): an SDK client stands in for the TUI part, pulls, receives a "changed" event after a later diagnostic, and pulls again.

**Verification:**
- Every existing test that asserts v2 standard-error text passes unchanged.
- The real-host file passes on the pin and, run locally, on the floor.

- [x] **Unit 6: The `./tui` entry point and its packaging**

**Goal:** The package ships a TUI entry that both hosts accept and that the packaging checks cover.

**Requirements:** R5, R6

**Dependencies:** Unit 4

**Files:**
- Create: `src/tui.ts`
- Modify: `package.json` (the `./tui` export and the build script), `STRUCTURE.md`, `ARCHITECTURE.md`
- Test: `tests/process/package-exports.test.ts`, `tests/unit/tui-entry.test.ts`

**Approach:**
- The entry is built on its own, so it shares no chunk with the server entry, and has type-only imports from host packages.
- Default export `{ id, tui, setup }`; `tui` is the v1 no-op.
- The main entry's default-only rule is unchanged.

**Test scenarios:**
- Happy path: the built `./tui` module's exports -> only `default`, with a string `id` and functions `tui` and `setup`.
- Happy path: a packed, isolated install -> `import('<pkg>/tui')` resolves with no host package installed.
- Edge case: the built file -> no runtime import of a host package and no import of a server chunk.
- Edge case: the v1 `tui` function called with a fake v1 TUI context -> returns without calling anything on it.
- Integration: the host's own resolver (`Host.resolve(dir).tui`, as Unit 4 found it) resolves the entry from the packed install.
- Integration: the published file list contains the built entry and its types.

**Verification:**
- `bun run build` then the packaging process tests pass.
- The main entry's exports and the isolated-install test are unchanged.

- [x] **Unit 7: v2 TUI part: toasts and the diagnostics command**

**Goal:** A v2 TUI shows each project notice once per server start, one summary when several wait, and a command that lists the full lines.

**Requirements:** R5, R6, R7, R8, R9, R10, R15, R16, R17, R18, D7

**Dependencies:** Units 5 and 6

**Files:**
- Modify: `src/tui.ts`
- Create: `src/lib/tui-diagnostics.ts`
- Modify: `ARCHITECTURE.md`, `src/lib/AGENTS.md`
- Test: `tests/unit/tui-diagnostics.test.ts`

**Approach:**
- The behavior lives in a module with no host import, driven by a small interface (pull, on-changed, toast, register command, show dialog), so it runs under test with fakes. `src/tui.ts` adapts the host context to that interface in the way Unit 4 found to work.
- Subscribe, then pull, and pull again on each trigger named in Key Technical Decisions. Shown notices are remembered in the TUI's memory per server epoch and location.
- Toast text, title, style, summary and pacing as on v1, with the pointer naming `/systematic-diagnostics`.
- The command pulls for the location the person is viewing and shows the notices first, then the recent lines, newest first, with the dropped count. It has distinct states for no diagnostics and for a server that does not answer.
- Every host call is guarded; no handler rejects.

**Execution note:** Implement test-first against the interface.

**Test scenarios:**
- Happy path (AE1): one notice waiting at setup -> one toast with the key name and the command name.
- Happy path (AE11): three waiting -> one summary with the count and the first.
- Happy path (AE12): the command with two lines, one raised before the TUI part started -> both shown; after a new epoch with none, the empty state.
- Happy path: a "changed" event for this location -> a pull and a toast for the new notice only.
- Edge case: a "changed" event for another location -> no pull.
- Edge case: the first pulls answer `rpc.unavailable` -> retries back off and stop after a bounded number (about two minutes); the next connect, "changed" or command run starts them again, and the notices toast once a pull succeeds.
- Edge case: a notice raised between subscribing and the first pull, and one raised while the data stream is disconnected -> each is toasted after the next pull.
- Edge case: the viewed project changes to one with a waiting notice, then a "changed" event for it arrives, or the command runs -> a pull for that project and a toast for the waiting notice.
- Edge case: a notice waiting when the TUI part starts -> its toast is sent no sooner than 1 s after start.
- Happy path: the command's list, then choosing a row -> the select dialog shows notices first; the alert dialog shows the chosen entry's full line.
- Edge case: the command when a notice's line has left the 200-line window -> the notice's full line is shown.
- Edge case: the same notice returned by two pulls -> one toast.
- Edge case (AE4): a new server epoch with the same notice -> it toasts again.
- Edge case: three notices arriving over two seconds -> not three replacing toasts.
- Edge case: a dropped count above zero -> the dialog says so.
- Error path: pull, toast, dialog or command registration throws or rejects -> no rejection escapes, and later events still work.
- Error path: the event stream is unavailable -> the setup pull and the command still work.

**Verification:**
- The module's tests pass with fakes; `src/tui.ts` contains only the adaptation.

- [x] **Unit 8: v2 guides, evidence and a live TUI check**

**Goal:** The docs say where v2 diagnostics go, and a live run on the pin and the floor is recorded.

**Requirements:** R5, R15, R17, R18, D6, D7

**Dependencies:** Unit 7

**Files:**
- Modify: `HARNESSES.md`, `ARCHITECTURE.md`, `STRUCTURE.md`
- Modify: `docs/src/content/docs/guides/architecture.mdx`, `docs/src/content/docs/guides/sketcher.mdx`, `docs/src/content/docs/guides/search.mdx`, `docs/src/content/docs/getting-started/installation.mdx`

**Approach:**
- The architecture guide's channel section gains v2: standard error as before, toasts, the command, the 200-line limit, loss on restart, and the two limits from D6 and D7.
- The Sketcher guide's sentence that reports are visible only from `opencode serve` is replaced.
- A live run of the packed build on 2.6.4 and 2.4.2 in a pseudo-terminal: an ignored config key toasts with no user config for the TUI part; the command lists it; a second TUI shows it too; a restart with the key fixed shows none. Settle the v2 toast length and duration from this run.
- Install the packed build with v1's `opencode plugin` command on 1.19.6 and 1.18.29. Confirm the `tui.json` entry loads in a real TUI with no error and no screen output, and that v1 toasts still work. Record the rows.

**Test expectation:** none -- documentation and a recorded manual run.

**Verification:**
- The live run matches AE1, AE11 and AE12 on both v2 versions, the v1 install check passes on both v1 versions, and the rows are in `HARNESSES.md`.
- `bun run docs:verify` passes.

## System-Wide Impact

- **Interaction graph:** the config loader (shared with the CLI, Pi and the Claude Code search bin's neighbours), the bootstrap readers (shared with Pi), every v1 hook that can raise a diagnostic, v2 setup and every v2 installer, and the package's export map.
- **Error propagation:** a diagnostic never becomes an error. A reporting failure is dropped. Fatal config validation stays fatal (D6).
- **State lifecycle risks:** process-wide dedupe state on `globalThis`; per-directory toast queues and timers on v1 (unref'd, so `run` exits); a per-location list on v2 that is bounded and lost on restart.
- **API surface parity:** the `warningSink` second argument is additive. Pi, the CLI and Claude Code ignore it.
- **Integration coverage:** a v1 `serve` host observed through the SDK event stream; a v2 host with an SDK client standing in for the TUI part; a packed isolated install of `./tui`. Rendering, the palette, and the worker-thread test in a real TUI are covered only by the recorded live runs in Units 3, 4 and 8.
- **Unchanged invariants:** the main entry exports only `default`; no runtime import of a host package in `dist/`; v1 registers the same hook keys; standard-error wording and, outside an interactive v1 screen, its presence; the CLI, Pi and Claude Code output; tool replies that carry their own warnings.

## Risks & Dependencies

| Risk | Mitigation |
|------|------------|
| The v1 5 s toast is a timing guess; on a slow start it could be sent before the TUI can show it | The line is always in the host log. Unit 3 runs it on both versions. |
| Another plugin's startup toast replaces ours on v1, or a TUI attaches to `serve` after the send | Accepted (D3). The guide states both, and the line is in the host log. |
| The v1 worker-thread test is wrong on some version or client, so lines land on a screen or leave `run` output | One injectable function; Unit 3 runs TUI, `--mini`, `serve` and `attach` on the pin and floor. A wrong "interactive" answer still leaves the line in the log. |
| A v2 TUI mechanic read in source does not work | Unit 4 runs all four before v2 design is fixed, with a stated stop. |
| Adding `./tui` breaks a v1 install that registers it | The entry carries a v1 no-op and a test calls it with a fake v1 context; Unit 8 installs the packed build in a real v1 TUI on the pin and the floor. |
| A TUI-side handler rejects and prints over the v2 screen | Every handler is guarded, and the error-path tests assert no rejection escapes. |
| Toast noise from per-skill or per-field diagnostics | Once per key per process, one summary when several wait, and `none` for count lines. |
| A changed dedupe scope hides a second project's warning | The two upstream dedupes are audited in Unit 1 with a two-directory test. |
| A hung host call holds memory | Declined -- covered by the bounded queues and list; no call is awaited and nothing retries without a bound. |
| A user config value shown in a toast is sensitive | Declined -- the toast is the person's own TUI and shows what the line already prints (owner ruling); auth data is excluded by D8. |

## Phased Delivery

### Phase 1
- Units 1 to 3, one PR. It fixes the v1 screen and adds v1 toasts, with no package shape change.

### Phase 2
- Unit 4 first, and it may run during Phase 1. Units 5 to 8 follow as one PR, or two (server part, then TUI part) if review size calls for it. The server part alone changes nothing a person can see.

## Documentation / Operational Notes

- Phase 1 is a user-visible change on v1 and releases as a minor version. Phase 2 does the same on v2.
- The Phase 2 release adds a package entry point. A person who installed with v1's `opencode plugin` command before that release has no `tui.json` entry and needs none.
- Until Phase 2 ships, the `sketcher.extra_tools` reports stay visible only from `opencode serve`.

## Sources & References

- **Origin document:** `docs/brainstorms/2026-12-22-visible-diagnostics-requirements.md`. This path is not tracked in the repository; the requirements are carried in full in Requirements Trace above.
- Related code: `src/lib/config.ts` (`warningSink`), `src/lib/opencode-v2.ts` (`reportDiagnostic`, `createSafeGuard`), `src/lib/opencode-v1.ts`, `src/lib/bootstrap.ts`
- Related past work: `docs/plans/2026-05-09-004-feat-auth-aware-source-model-resolution-plan.md`, recorded completed. It assumed v1 shows plugin output in the TUI or a log; this plan replaces that assumption and keeps its rule that auth data stays out of diagnostics.
- Related past work: `docs/plans/2026-10-27-001-feat-opencode-v2-support-plan.md`, recorded completed. It left a v2 TUI part out of scope; this plan adds one and keeps its default-only main entry.
- Related PRs/issues: #1813 (`sketcher.extra_tools`), #1737 (v2 floor CI, closed)
