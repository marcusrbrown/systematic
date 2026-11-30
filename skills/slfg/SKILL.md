---
name: slfg
description: Full autonomous engineering workflow using swarm mode for parallel execution
license: MIT
argument-hint: '[feature description]'
disable-model-invocation: true
---

Swarm-enabled LFG. Run these steps in order, parallelizing where indicated. Do not stop between steps — complete every step through to the end.

## Sequential Phase

1. **Optional:** If the `ralph-loop` skill is available, run `/ralph-loop:ralph-loop "finish all slash commands" --completion-promise "DONE"`. If not available or it fails, skip and continue to step 2 immediately.
2. `/systematic:ce-plan $ARGUMENTS`
3. **Conditionally** run `/systematic:deepen-plan`
   - Run the `deepen-plan` workflow only if the plan is `Standard` or `Deep`, touches a high-risk area (auth, security, payments, migrations, external APIs, significant rollout concerns), or still has obvious confidence gaps in decisions, sequencing, system-wide impact, risks, or verification
   - If you run the `deepen-plan` workflow, confirm the plan was deepened or explicitly judged sufficiently grounded before moving on
   - If you skip it, note why and continue to step 4
4. `/systematic:ce-work` — **Use swarm mode**: Make a Task list and launch an army of agent swarm subagents to build the plan

## Parallel Phase

After work completes, launch steps 5 and 6 as **parallel swarm agents** (both only need code to be written):

5. `/systematic:ce-review mode:report-only` — spawn as a parallel Task agent
6. `/systematic:test-browser` — spawn as a parallel Task agent

Copy the active harness profile's *Dispatch results and continuation* section into each agent's brief: a dispatched agent receives no bootstrap, and `systematic:ce-review` needs that section to re-ask a reviewer.

Wait for both final reports before continuing. A launch handle is not a report: do not re-dispatch while a report is owed (see the active harness profile's *Dispatch results and continuation* section).

## Autofix Phase

7. `/systematic:ce-review mode:autofix` — run sequentially after the parallel phase so it can safely mutate the checkout, apply `safe_auto` fixes, and emit residual todos for step 8

## Finalize Phase

8. `/systematic:todos` (resolve) — resolve findings, compound on learnings, clean up completed todos
9. Output `<promise>DONE</promise>` when work is complete

Start with step 1 now.
