# Trace Queries

Every recipe here was run against the stores on 2026-11-27, except L8 and L9 (2026-12-05). Replace the bracketed parts. Times are UTC.

## Attribute Names

Use the standard name when one exists. Private names are marked.

| Meaning | Tempo span attribute | Standard |
|---|---|---|
| Kind of span | `span.gen_ai.operation.name`: `chat`, `invoke_agent`, `execute_tool` | Yes |
| Agent | `span.gen_ai.agent.name` | Yes |
| Tool | `span.gen_ai.tool.name` | Yes |
| Model, provider | `span.gen_ai.request.model`, `span.gen_ai.provider.name` | Yes |
| Tokens | `span.gen_ai.usage.input_tokens`, `.output_tokens`, `.cache_read.input_tokens`, `.cache_write.input_tokens` | Yes |
| Error recorded | `status` (`error` or `unset`; `unset` means no error was recorded) | Yes. Prefer it to the private `span.fro_bot.outcome` |
| Why it failed | `span.error.type`: `tool.execution`, `permission.rejected`, `plugin.reuse-guard`, `unknown` | Yes |
| Session | `span.gen_ai.conversation.id` | Yes |
| Primary or subagent | `span.fro_bot.agent.role`: `root`, `child` | Private |
| Repository, trigger, run | `span.langfuse.trace.metadata.repository`, `.trigger`, `.run_id` | Private |
| Sender | `resource.sender.group`, for example `fro-bot`, `marcusrbrown`, `workstation`, `canary` | Private |
| Service | `resource.service.name` | Yes |

In Langfuse, each span attribute is a metadata key named `attributes.<name>`, for example
`attributes.gen_ai.agent.name`. The trace fields `repository`, `trigger`, `run_id` and `job` are plain metadata keys.

Exclude the canary in every query: `resource.service.name != "health-reporter-canary"` in Tempo, and
`environment = default` in Langfuse.

## Tempo Recipes

Call `query_tempo_metrics` with `datasourceUid: "tempo"`, `type: "instant"`, and a window of at most 24 h. Use one
UTC day per call (`start: [day]T00:00:00Z`, `end: [next day]T00:00:00Z`), and clip the first and last call to the
window you were asked about. Each call returns one value per series. Add the slices up with a script.

**T1. Tool calls by agent, tool and status**

```traceql
{ span.gen_ai.operation.name = "execute_tool" && resource.service.name != "health-reporter-canary" } | count_over_time() by (span.gen_ai.agent.name, span.gen_ai.tool.name, status)
```

A series with no agent label is a call that recorded no agent. Report it as its own row. On 2026-11-27 these were
all refused `subagent` resumes. Read one (L4) to see what they are now.

Some names are not tools the agent was offered. Those seen so far are a stray word joined to a real tool name
(`large_shell`, `hat_shell`, `kingdom_read`, `afraid_grep`), sometimes ending `_placeholder`.
L4 shows `No tool named "..." is currently available`. They are part of the recorded errors, not a separate
total. Show how many of an agent's errors they are. The test is L3: a name that agent's offered list lacks. Do
not judge by how the name looks; `session_read` is a real tool.

**T2. Failures by error type and tool**

```traceql
{ span.gen_ai.operation.name = "execute_tool" && status = error && resource.service.name != "health-reporter-canary" } | count_over_time() by (span.error.type, span.gen_ai.tool.name)
```

**T3. Model calls by agent**

```traceql
{ span.gen_ai.operation.name = "chat" && resource.service.name != "health-reporter-canary" } | count_over_time() by (span.gen_ai.agent.name)
```

Add `span.gen_ai.request.model` to the `by` list to split by model.

**T4. A token total by agent**

Run both and multiply, per agent and per day, then add the days. Do not use `sum_over_time` here: with only the
operation filter it undercounts.

```traceql
{ span.gen_ai.operation.name = "chat" && span.gen_ai.usage.cache_read.input_tokens >= 0 && resource.service.name != "health-reporter-canary" } | avg_over_time(span.gen_ai.usage.cache_read.input_tokens) by (span.gen_ai.agent.name)
```

```traceql
{ span.gen_ai.operation.name = "chat" && span.gen_ai.usage.cache_read.input_tokens >= 0 && resource.service.name != "health-reporter-canary" } | count_over_time() by (span.gen_ai.agent.name)
```

T3 minus the second count is the number of calls that lack the attribute. Report that share. The sender omits
`cache_read`, `cache_write` and `reasoning` keys when the value is zero, so a call that reports `input_tokens`
and lacks the key had none. The average is therefore per call that had any, not per call. For the per-call figure,
divide the total by the number of calls that report usage: the second query with
`span.gen_ai.usage.input_tokens >= 0` in place of the cache-read condition. T3 minus that number is the calls
with no usage reported. Give it as the unknown share and leave those calls out of the average.

T4 costs two calls per day, a third (T3) for the share that lacks the attribute, and a fourth for the calls that report usage, so four per day for the per-call figure. L2 costs one call per agent for the whole window and is exact. For a token total, use whichever is
cheaper for the window, and check the fleet sum against one unfiltered L2 call. L2 does not count the calls that
report usage, so the per-call figure needs T4's four queries.

**T5. Agent runs by role**

```traceql
{ span.gen_ai.operation.name = "invoke_agent" && resource.service.name != "health-reporter-canary" } | count_over_time() by (span.gen_ai.agent.name, span.fro_bot.agent.role)
```

T5 counts agent runs. The `subagent` rows of T1 count dispatch attempts by parent, refused ones included. Keep
the two apart. Some spans carry no role. Report those agents' role as unknown.

**T6. Where the calls came from**

```traceql
{ span.gen_ai.operation.name = "execute_tool" && resource.service.name != "health-reporter-canary" } | count_over_time() by (resource.sender.group, span.langfuse.trace.metadata.repository)
```

To narrow any recipe, add a condition such as `span.langfuse.trace.metadata.repository = "[owner/repo]"`,
`resource.sender.group = "[group]"` or `span.gen_ai.agent.name = "[agent]"`.

**T7. Find example spans**

Call `search_tempo_traces` (window up to 168 h) with a small `limit`:

```traceql
{ span.gen_ai.tool.name = "[tool]" && status = error && resource.service.name != "health-reporter-canary" } | select(span.gen_ai.agent.name, span.error.type, span.langfuse.trace.metadata.repository)
```

**When a recipe returns nothing, or one sender's rows drop out:** call `list_tempo_attribute_names` with
`scope: "span"` for that day. A sender may have renamed an attribute. Say so in Coverage.

## Langfuse Recipes

Call `queryMetrics` with `view: "observations"`, `fromTimestamp` and `toTimestamp`. Split a window longer than 15
days into several calls.

**L0. Which days hold data**

Add `"timeDimension": {"granularity": "day"}`. Rows come back per day and type: `TOOL` (tool calls), `GENERATION`
(model calls), `AGENT` (agent runs). Query Tempo first for the days that hold the type you need. A day L0 shows
without that type, or as one zero-count row with a blank type, is *empty in Langfuse*. L0 says nothing about
Tempo: a day you did not query there is *not checked in Tempo*, and the totals cover only the days you queried
in both stores.

```json
{
  "dimensions": [{"field": "type"}],
  "metrics": [{"measure": "count", "aggregation": "count"}],
  "filters": [{"column": "environment", "operator": "=", "value": "default", "type": "string"}]
}
```

**L1. Cross-check the Tempo totals**

Tool calls and recorded errors, for the same window as the Tempo slices. `ERROR` should equal T1's
`status = error` total, and the sum should equal T1's total. Add `"timeDimension": {"granularity": "day"}` to
get the figures per day, which shows which slice a gap is in:

```json
{
  "dimensions": [{"field": "level"}],
  "metrics": [{"measure": "count", "aggregation": "count"}],
  "filters": [
    {"column": "type", "operator": "=", "value": "TOOL", "type": "string"},
    {"column": "environment", "operator": "=", "value": "default", "type": "string"}
  ]
}
```

**L2. Token totals, for the fleet or one agent**

Rows come back as `input`, `output`, `input_cached_tokens`, `input_cache_creation`, `output_reasoning_tokens` and
`total`. `input_cached_tokens` is cache read. `total` already includes the other rows, so never add it to them.
Drop the metadata filter for the fleet total. The fleet total minus the per-agent totals you ran is usage
*outside the queried agents*. Do not call it usage with no agent name. L2 sums what was reported. It can't show how many calls reported nothing; T4's two counts can.

```json
{
  "dimensions": [{"field": "usageType"}],
  "metrics": [{"measure": "usageByType", "aggregation": "sum"}],
  "filters": [
    {"column": "type", "operator": "=", "value": "GENERATION", "type": "string"},
    {"column": "environment", "operator": "=", "value": "default", "type": "string"},
    {"column": "metadata", "key": "attributes.gen_ai.agent.name", "operator": "=", "value": "[agent]", "type": "stringObject"}
  ]
}
```

**L3. Tools offered to an agent**

One row per offered tool, with the number of model calls that offered it. Compare with the tools T1 shows the agent
calling. Unequal counts mean the offered list changed between runs. A name missing here is a lead, not proof the
tool was never offered. For one failed call, read the model call that asked for it (L6). For a claim about the
whole window, compare each tool's count with the agent's model-call count (T3).

```json
{
  "dimensions": [{"field": "toolNames"}],
  "metrics": [{"measure": "count", "aggregation": "count"}],
  "filters": [
    {"column": "type", "operator": "=", "value": "GENERATION", "type": "string"},
    {"column": "environment", "operator": "=", "value": "default", "type": "string"},
    {"column": "metadata", "key": "attributes.gen_ai.agent.name", "operator": "=", "value": "[agent]", "type": "stringObject"}
  ],
  "orderBy": [{"field": "count_count", "direction": "desc"}],
  "config": {"row_limit": 200}
}
```

On 2026-11-27 the `calledToolNames`, `toolCalls` and skill dimensions were empty for every sender, so the skills
offered to an agent were not recorded. Say that; do not report a skill as never offered or never loaded.

**L4. Read tool calls**

Call `listObservations` with `type: "TOOL"`, `environment: "default"`, a window of at most 14 days, and
`name: "[tool]"`. A page that includes `input` or `output` holds 50 rows. Add
`level: "ERROR"` for failures. Ask for `fields: ["id", "traceId", "name", "startTime", "statusMessage", "input"]`.
`statusMessage` holds the error text. Add `"output"` for what the tool returned.

To filter by agent, add
`filter: [{"column": "metadata", "key": "attributes.gen_ai.agent.name", "operator": "=", "value": "[agent]", "type": "stringObject"}]`.

Ask for `"metadata"` only when you need the repository or run. It is about 30 keys per row.

A failed `subagent` call is worth reading in full: its `input` holds the prompt the parent sent, which often
states what went wrong with the child's earlier answer.

**L5. Skill loads**

L4 with `name: "systematic_skill"` (bundled skills) or `name: "skill"`. The `input` is `{"name":"[skill]"}`. Count
by paging to the end, in slices of at most 14 days. These are load attempts; `level` says whether an error was recorded.

**L6. Read one run**

Call `listObservations` with `traceId: "[id]"`, a window around its start time, and
`fields: ["id", "parentObservationId", "type", "name", "startTime", "level", "statusMessage"]` to see the shape.
Then call `getObservation` on the observations you need with `fields: ["input", "output"]`, plus `traceId`,
`fromStartTime` and `toStartTime` around that observation's own start time. A GENERATION's `input` is the prompt
the model saw. Its `output` is what the model said and the tool calls it asked for.

An AGENT observation has no `output`. An agent's final answer is the `output` of its last GENERATION child:
list with `parentObservationId: "[agent observation id]"` and `type: "GENERATION"`.

**L7. Size of the tool definitions offered on one model call**

Tempo does not hold the definitions, and no span records their size. Langfuse keeps them inside the GENERATION's
`input` as `{"messages": [...], "tools": [{"type", "name", "description", "parameters"}, ...]}`.

1. Find one model call for the agent. In Langfuse, call `listObservations` with `type: "GENERATION"`,
   `environment: "default"`, a window of at most 14 days, the agent filter from L4, and
   `fields: ["id", "traceId", "startTime"]`. Leave out `name`: it filters by the observation's name, not by the
   tools offered. In Tempo, `search_tempo_traces` with a `select(...)` of the span ID and start time works too.
2. Call `getObservation` with that ID as `observationId`, its `traceId`, a window around its start time, and
   `fields: ["id", "input", "usageDetails", "providedModelName"]`. The reply is often about 80 KB.
3. Measure each entry of `input.tools` as the length of its JSON text, with an inline `node -e` script over the saved
   tool output. Report characters per tool and the total, with chars/4 as an estimated token count, and say it is an
   estimate.

The offered set varies with the model and the sender version, so measure one call per set you report. `input_tokens`
includes cached tokens, so give the cache-read share from `usageDetails` next to any cost claim. That share is for the
whole call: it does not say which definitions were cached or what removing one tool would save.

**L8. Cost and latency by model**

Calls, cost and latency (ms) per model for one repository. Langfuse cannot group GENERATIONs by agent (`traceName`
is null on them), so agent × model comes from T3. A model with no price in Langfuse shows cost 0: that is not zero
spend. Run 2026-12-05 for 2026-11-28 to 2026-12-05 and `marcusrbrown/systematic`: three rows, 5,491 calls.

```json
{
  "dimensions": [{"field": "providedModelName"}],
  "metrics": [
    {"measure": "count", "aggregation": "count"},
    {"measure": "totalCost", "aggregation": "sum"},
    {"measure": "latency", "aggregation": "p50"},
    {"measure": "latency", "aggregation": "p95"}
  ],
  "filters": [
    {"column": "type", "operator": "=", "value": "GENERATION", "type": "string"},
    {"column": "environment", "operator": "=", "value": "default", "type": "string"},
    {"column": "metadata", "key": "repository", "operator": "=", "value": "[owner/repo]", "type": "stringObject"}
  ],
  "orderBy": [{"field": "count_count", "direction": "desc"}]
}
```

**L9. Cache-read share**

L2's usage rows for one repository. Cache-read share = `input_cached_tokens` ÷ (`input_cached_tokens` + `input` +
`input_cache_creation`). `input` excludes cached tokens; `total` and the output rows stay out of the formula. It is a
whole-call share, not per tool definition. `input_cache_creation` is unknown, not zero, before the deploy that added
it. Run 2026-12-05 for the same window and repository: six rows, share 91.5%.

```json
{
  "dimensions": [{"field": "usageType"}],
  "metrics": [{"measure": "usageByType", "aggregation": "sum"}],
  "filters": [
    {"column": "type", "operator": "=", "value": "GENERATION", "type": "string"},
    {"column": "environment", "operator": "=", "value": "default", "type": "string"},
    {"column": "metadata", "key": "repository", "operator": "=", "value": "[owner/repo]", "type": "stringObject"}
  ]
}
```

## Standard Sweep Set

Run L0 first. For each day that holds data: T1, T2, T3, T5. Run once for the window: L1 per day, L2 for the
fleet, and L5. Run L2 and L3 per agent for the five busiest agents and for any agent a lead involves. Run T4 for
per-call averages on the busiest day only, and label them as that day's figures.

Spend about half your calls on this set and half on reading content. Numbers without a cause are not candidates.

Look for:

- A tool with a high failure share for one agent (T1), and what the failures say (L4).
- Calls to names the agent was not offered (T1 against L3, confirmed with L4).
- Tools offered on every call and never called (L3 against T1).
- A high per-call cache read for an agent that does little (T4).
- An agent that makes most of its calls through one tool.
- Which skills load, how often, and for which agent (L5).
- Dispatch attempts that did not become runs (T1 `subagent` rows against T5).

## Routing Scorecard

Compares two windows for one repository, before and after a model-routing change. Run the recipes once per window,
in this order, with the repository filter in both stores. The Tempo recipes (T1, T2, T3, T4, T5) cap at 24 h, so run
each per UTC day and add the days within a window before comparing. L0 reads Langfuse only: a Tempo day you did not
query is *not checked*, not empty.

1. L0: days with data, per store.
2. T3 with `span.gen_ai.request.model` added: model calls by agent × model.
3. T1 and T2: tool calls and recorded errors by agent, error types.
4. L1: totals must equal T1. The L8 counts must add up to T3.
5. T5: child and root runs, with the count of runs that have no role.
6. L2 per agent, for the busiest agents. For tokens per call, take input tokens as `input` + `input_cached_tokens` +
   `input_cache_creation` (L2/L9; the `input` row excludes cached tokens) and divide by the calls that report usage
   (T4's `span.gen_ai.usage.input_tokens >= 0` count) for the same agent and window. Mark the figure incomplete if a
   component is unknown. Give the unknown share (T3 minus that count) beside it. L2 sums reported usage only; T3
   counts every call.
7. L8 and L9.
8. GitHub: `gh run list` takes `--repo <owner/repo>`; the `gh api` calls name the repository in the endpoint path.
   - Reviews: fetch once for both windows. List pull requests (`gh api --paginate "repos/<owner/repo>/pulls?state=all&sort=updated&direction=desc&per_page=100"`), keep those updated on or after the earlier window's start, then `gh api --paginate repos/<owner/repo>/pulls/<n>/reviews`. Keep reviews by `fro-bot`, bucket by `submitted_at`, count by `state`. If a page fails or pagination stops early, report the review counts as incomplete.
   - Runs, per window: `gh run list --repo <owner/repo> -w fro-bot.yaml --created <from>..<to> --limit 1000 --json conclusion,status,createdAt,startedAt,updatedAt` (`--created` takes a date or a `from..to` range; check `gh run list --help`). The range is inclusive by date, so use the last included UTC date as `<to>` (the window's exclusive end date minus one day), then keep only runs with `start <= createdAt < end` before counting or timing. A result of exactly `--limit` rows is incomplete: report it, and do not read missing runs as zero. Drop `skipped`. Take duration as `updatedAt` minus `startedAt` for completed runs only, and only when both timestamps are valid and `updatedAt` is not before `startedAt`.

Comparison rules:

- Use whole UTC days and a 7-day window on each side, so every weekday appears once. A shorter window is a
  snapshot, not a comparison.
- Report a rate for a cell only when both windows hold at least 200 calls in it (model calls, or tool calls for
  error rates). Below that, give counts only. The 200 is a judgment, not a published rule.
- Normalize per call (errors ÷ tool calls, tokens ÷ calls that report usage, cache-read share) and per non-skipped run
  (duration). Runs per day vary several-fold, so never compare raw counts or per-day figures.
- Give a 95% Wilson interval on every error rate.
- Report Tempo against Langfuse for each window: T1 against L1, T3 against the L8 counts. A disagreement is a finding.
- Never divide Langfuse `subagent` tool calls by T5 runs: attempts are not runs.
- Mark a cache-write or session-id cell unknown when its window starts before the deploy that added the attribute.
- Tempo keeps 30 days. Save the earlier window's figures before it expires.
