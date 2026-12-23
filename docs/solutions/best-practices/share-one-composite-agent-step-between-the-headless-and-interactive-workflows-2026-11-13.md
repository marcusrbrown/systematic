---
title: Run a headless and an interactive agent step through one composite action, and pin what each caller must pass
date: 2026-11-13
last_updated: 2026-12-22
category: best-practices
module: ce-connect
problem_type: best_practice
component: development_workflow
severity: medium
applies_when:
  - "A second workflow runs the same action as an existing, proven agent step"
  - "An action input that is left out falls back to a default that runs without any error"
  - "A workflow file is tested by reading its parsed YAML"
symptoms:
  - "The first scheduled dispatch ran the parent agent on the action's default model because the step passed no `model:` input"
  - "Nothing failed: the run ended green and posted a report"
root_cause: missing_validation
resolution_type: workflow_improvement
tags: [github-actions, fro-bot-agent, composite-action, workflow-tests, default-model, ce-connect, action-inputs]
last_refreshed: 2026-12-22
---

# Run a headless and an interactive agent step through one composite action, and pin what each caller must pass

## Context

`.github/workflows/connect.yaml` runs the `fro-bot/agent` action when a wrapper calls it on a schedule, and `.github/workflows/fro-bot.yaml` runs the same action for review and autoheal. The first dispatch of the scheduled workflow (run 43362146039) passed no `model:` input. The action fell back to its default model without any warning, and the run ended `Connect complete`.

The log shows the difference in one field. The `Action inputs parsed` line carried `"hasModelOverride":false` in run 43362146039 and `"hasModelOverride":true` in run 43365759373, after the fix. The default is `opencode/big-pickle` ([`execution-v2.ts`](https://github.com/fro-bot/agent/blob/1ffb6495501f12801f770fa0c0563d16450416e7/src/features/agent/execution-v2.ts#L232), `config?.model ?? DEFAULT_MODEL`; [`constants.ts`](https://github.com/fro-bot/agent/blob/1ffb6495501f12801f770fa0c0563d16450416e7/packages/runtime/src/shared/constants.ts#L51-L54), `DEFAULT_MODEL`); the model name itself showed in the Fro Bot job summary, not in the log. The `"agent":"build (default)"` field appears in both runs and is no symptom: it is the label for a `null` `agent` input ([`execution-v2.ts`](https://github.com/fro-bot/agent/blob/1ffb6495501f12801f770fa0c0563d16450416e7/src/features/agent/execution-v2.ts#L205-L206), `hasModelOverride`).

The two workflows were first kept alike by a test that compared their agent steps key by key. That guarded the model line, but it left two copies of the same setup and a test whose only job was to say they matched. Both workflows now run the action through one local composite action, so the shared setup exists once.

## Guidance

Put what the callers share in one composite action, and let tests pin what each caller must still pass.

1. **One composite owns the shared setup.** `.github/actions/fro-bot-agent/action.yml` holds the only `fro-bot/agent@` reference, its SHA pin and its `# vX.Y.Z` comment (the github-actions manager of Renovate reads that comment, and its default file patterns cover `.github/actions/**`), the `timeout: 0` input, a `repo-skills` input that defaults to `"true"` and the `OPENCODE_PROMPT_ARTIFACT` step env. Each caller bounds the step or the job itself. The Fro Bot workflow sets `repo-skills` to `"true"`, and the connect workflow sets it to `"false"` (`enables repo-skills for Fro Bot and disables it for the Connect sweep` in `tests/process/connect-workflow.test.ts`), because a connect run called from another repository must not load that repository's skills. A test keeps `timeout` and the step env off both callers (`keeps the shared settings off both callers` in `tests/process/connect-workflow.test.ts`; `owns the runtime settings both callers share` in the same file pins them in the composite).
2. **A composite cannot read `secrets` or `vars`.** The model and the credentials arrive as required inputs, and each caller reads them from its own context. The runner does not enforce `required: true` on a composite input, so a caller that leaves `model:` out still runs, on the action's default model. A test therefore pins that each caller passes `model:` from its own context, `${{ inputs.parent-model }}` for the reusable connect workflow (`runs the Connect parent agent on the parent-model input` in `tests/process/connect-workflow.test.ts`) and, for the Fro Bot workflow, an expression that picks `vars.FRO_BOT_MODEL_REVIEW`, `vars.FRO_BOT_MODEL_TRIAGE` or `vars.FRO_BOT_MODEL_IMPLEMENTATION` by event and falls back to `vars.FRO_BOT_MODEL` (`model tiers fall back to the base without crossing into another tier` in `tests/unit/fro-bot-workflow.test.ts`). Dropping `model:` from either caller fails its test.
3. **Pass every input on, by the same name, except three.** One test compares the composite's input names with the keys of its inner `with`, so an input added to one and not the other fails and names the key (`hands every input to the action under its own name, and nothing else` in `tests/process/connect-workflow.test.ts`). Each input reaches the action as `${{ inputs.<name> }}` except `s3-access-key-id` and `s3-secret-access-key`, which go to the step's `env` so that only the agent step sees them (`lets the S3 keys reach the agent step only`), and `isolate-agent`, which the step fixes at `"true"` and never reads from the input (`owns the runtime settings both callers share`). The composite's own `isolate-agent` input defaults to `"true"` and exists only so callers on older branches can still pass it; the upstream action's own default is off, so the fixed value is what keeps the agent isolated.
4. **Make an empty optional input act as an omitted one.** A composite always passes its `with` keys on, so an input a caller leaves out reaches the action as an empty string, and the runner applies an action's own default only to a key that is absent. The composite handles this two ways. It gives `response-mode`, `dedup-window` and `s3-backup` the same default as the action's `action.yaml` (`github`, `600000` and `false`), and it gives `repo-skills` the default `"true"`, where the action's own is `false`. The runner fills a composite input's default: the Fro Bot step passes no `dedup-window`, and its scheduled run 50964185620 shows `dedup-window: 600000` reaching the action. (`isolate-agent` needs no such default, because the step does not forward the input.) For the other optional inputs it relies on the action to treat an empty value as unset. `s3-prefix` defaults to empty here although the action's default is `fro-bot-state`, and an empty value falls back to that same prefix ([`settings.ts`](https://github.com/fro-bot/agent/blob/f327a8d1b21661dfd3522d7ac482894a1824887e/packages/runtime/src/object-store/settings.ts#L98), `prefix`). The action also reads `output-mode`, `systematic-version` and `trusted-head-sha` through `getInput(...).trim()` and treats an empty value as unset, and passes `brokered-push-extra-paths` to `parseBrokeredPushExtraPaths`, which drops empty entries ([`inputs.ts`](https://github.com/fro-bot/agent/blob/d2a51a03d7c22b64e0a83d26bda19e72a6bdd710/src/harness/config/inputs.ts#L208-L228), `trustedHeadSha` through `brokeredPushExtraPaths`; [`inputs.ts`](https://github.com/fro-bot/agent/blob/d2a51a03d7c22b64e0a83d26bda19e72a6bdd710/src/harness/config/inputs.ts#L304-L315), `systematicVersion` and `dedupWindow`). A test pins the defaults (`SHARED_OPTIONAL_DEFAULTS` in `tests/process/connect-workflow.test.ts`, checked by `requires the shared inputs and gives each optional input a default`). After a pin bump, read that parse code again, because a pin that stops treating an empty value as unset breaks the callers silently.
5. **Pin the connect-only inputs as a whole.** The scheduled step passes the job token, `repo-skills: "false"`, `response-mode: none`, `output-mode: working-dir`, `dedup-window: "0"`, `isolate-agent: "true"`, `agent-state-home` (the connect layout's state directory, so the helper's record and ledger stay out of the agent's own home), the resolved `systematic-version`, `trace-endpoint` and `trace-headers` (built from the trace token only when an endpoint is passed) and a fixed prompt. One test expects exactly those keys with exactly those values, so an input added to the step or dropped from it fails (`passes exactly the connect-only inputs, with their values and reasons` in `tests/process/connect-workflow.test.ts`). The Fro Bot step keeps its own values, among them `isolate-agent`, `repo-skills`, the `github-token`, `response-mode`, `model` and `output-mode` expressions, `systematic-config`, `trusted-head-sha` and `brokered-push-extra-paths`, in `tests/unit/fro-bot-workflow.test.ts` (`runs the agent through the shared local action, which holds the pin`, `routes dispatches to branch-pr except for release notes` and `passes the resolved SHA and the content paths to the agent`).
6. **Assert the shared form, not a rotating literal.** The pin is matched by pattern, never by a literal SHA, and one test lists every `uses:` in the workflows and local actions to expect the composite as the only place that names `fro-bot/agent@` (`holds the only fro-bot/agent reference in the workflows and local actions` in `tests/process/connect-workflow.test.ts`). A second reference anywhere fails it.
7. **Check out the composite where it cannot disturb the layout.** A local action is read from the checkout, and the scheduled workflow has none. The `run` job takes a sparse checkout of `.github/actions` into `.fro-bot-actions`, with `sparse-checkout-cone-mode: false`, `persist-credentials: false` and `clean: false`, before the connect layout is created (`.github/workflows/connect.yaml`, the `Check out the shared agent action` step of the `run` job). Three of those choices matter:
   - **A subdirectory, not the workspace root.** A checkout at the root makes `$GITHUB_WORKSPACE` a repository with a `.git` directory that holds `HEAD`. The helper counts that as a checkout and refuses every state root below it with `state-root-refused` and the detail `checkout` (`isGitEntry` in `src/lib/connect-config.ts`). A test runs the real `prepareStateRoot` over both layouts: with the checkout in `.fro-bot-actions` the state root is accepted, and with the checkout at the workspace root it is refused (`prepareStateRoot` in `leaves the state root acceptable to the helper` and `would be refused by the helper if the checkout were the workspace itself` in `tests/process/connect-workflow.test.ts`).
   - **Cone mode off.** Cone mode always includes the files in the repository root. Without it, the pattern `/.github/actions/` lays down only the files under `.github/actions`. A test replays the way `actions/checkout` applies a non-cone pattern in a real git repository and lists what lands in the working tree (`lay down nothing but the files under .github/actions` in `tests/process/connect-workflow.test.ts`). The git directory still holds the tree objects of the commit, which name every file in the repository; the repository is public.
   - **No credential kept.** The step takes the job token, which is the default, and `persist-credentials: false` keeps it out of `.git/config`. The agent can read the workspace.
8. **Leave a cache input out unless you need it.** An earlier draft set `skip-cache: "true"`, and it was removed. The reasoning was that sessions are named, so one workflow never restores another's. The action honours the input (`.github/actions/fro-bot-agent/action.yml` holds the pin, and Renovate moves it): it is parsed ([`inputs.ts`](https://github.com/fro-bot/agent/blob/d2a51a03d7c22b64e0a83d26bda19e72a6bdd710/src/harness/config/inputs.ts#L297-L298), `skipCache`) and `restoreCache` ORs it with the `SKIP_CACHE` environment variable ([`restore.ts`](https://github.com/fro-bot/agent/blob/d2a51a03d7c22b64e0a83d26bda19e72a6bdd710/src/services/cache/restore.ts#L339-L340), `options.skipCache`). This composite leaves it out because it passes no `skip-cache`. A test keeps it absent (`leaves the action session cache alone and delivers nothing` in `tests/process/connect-workflow.test.ts`).
9. **Check the first dispatch's log.** After any dispatch that changes the agent step, read the `Action inputs parsed` line:

   ```bash
   gh run view <run-id> --log | grep 'Action inputs parsed'
   ```

   `"hasModelOverride":true` means the step's `model:` reached the action.

## Why This Matters

A missing `model:` ran green on the wrong model. With one composite there is no second copy to forget it in, and the tests name the two things a composite cannot do for its callers: pass the model, and pass the connect-only values. The tests do not catch a value that is wrong in both callers.

The composite is read from the checkout of the job that calls it. In the Fro Bot workflow that is the pull request head for pull request runs, except for a pull request authored by `fro-bot`, which checks out the base commit, and the job already runs `bun install` on that checkout before the agent step, except for that same pull request.

## When to Apply

- A workflow adds a second step that runs an action another workflow already runs in production.
- An action's defaults are valid but wrong for your use (a model, a provider, a cache or a timeout).
- A workflow test would otherwise assert one literal per input, and so break on every pin bump.

## Examples

Before, the scheduled step ran the action directly and passed no model:

```yaml
uses: fro-bot/agent@<sha> # v0.140.2
with:
  auth-json: ${{ secrets.OPENCODE_AUTH_JSON }}
  opencode-config: ${{ secrets.OPENCODE_CONFIG }}
```

After, it runs the composite and passes the parent model. The connect workflow reads it from its `parent-model` input, which the wrapper fills from the same `FRO_BOT_MODEL` variable the Fro Bot step falls back to:

```yaml
uses: ./.fro-bot-actions/.github/actions/fro-bot-agent
with:
  auth-json: ${{ secrets.OPENCODE_AUTH_JSON }}
  model: ${{ inputs.parent-model }}
  opencode-config: ${{ secrets.OPENCODE_CONFIG }}
```

Each of these mutations fails a named test (checked by making the change, running `bun test tests/process/connect-workflow.test.ts tests/unit/fro-bot-workflow.test.ts`, and restoring the file): dropping `model:` from either caller, dropping `timeout: 0` or `OPENCODE_PROMPT_ARTIFACT` from the composite, adding a second `fro-bot/agent@` reference to a workflow, removing `persist-credentials: false`, turning cone mode on, moving the checkout to the workspace root, and moving the checkout after the layout step.

## Not verified

- Whether the post step of the nested `fro-bot/agent` action runs after the caller step's `timeout-minutes` cuts the step off. Only a live run can show it.

## Related

- [`release-workflow-test-pins-action-sha-2026-10-14.md`](../test-failures/release-workflow-test-pins-action-sha-2026-10-14.md): assert the shared form, never a literal that Renovate rotates.
- [`fro-bot-agent-action-runtime-differs-from-a-plain-runner-2026-11-13.md`](../integration-issues/fro-bot-agent-action-runtime-differs-from-a-plain-runner-2026-11-13.md): the `.git` directory the action leaves in the workspace, and why the layout lives under it.
- #1386 (workflow), #1390 (the step comparison this replaces).
- [`called-workflow-github-context-is-the-callers-use-job-workflow-and-inputs-2026-11-20.md`](called-workflow-github-context-is-the-callers-use-job-workflow-and-inputs-2026-11-20.md): the connect workflow is now a `workflow_call` callee, so its checkout of this composite names its own repository through `job.workflow_*`.
