# Interactive Decisions

Read this file in interactive mode only, on entering Phase 3, before the first decision prompt, once per run, and never in autofix mode.

### Interactive mode

Apply a clear Keep, a clear Update and a Consolidate with a clear canonical doc without asking, and list them in the report. Only ask the user when:

- The right action is genuinely ambiguous (Update vs Replace vs Consolidate vs Delete)
- You are about to Delete a document **and** the evidence is not unambiguous (see auto-delete criteria in Phase 2). When auto-delete criteria are met, proceed without asking.
- You are about to Consolidate and the choice of canonical doc is not clear-cut
- You are about to create a successor via Replace

These cases do not replace the Delete cascade's confirmation in Lifecycle Consistency (`SKILL.md`), which still applies.

Do **not** ask questions about whether code changes were intentional, whether the user wants to fix bugs in the code, or other concerns outside doc maintenance. Stay in your lane — doc accuracy.

#### Question Style

Always present choices using the platform's blocking question tool when available (`question` in OpenCode, `request_user_input` in Codex, `ask_user` in Gemini; in Pi, use the blocking-question extension if available, otherwise present numbered options in chat and wait). Otherwise, present numbered options in plain text and wait for the user's reply before proceeding.

Question rules:

- Ask **one question at a time**
- Prefer **multiple choice**
- Lead with the **recommended option**
- Explain the rationale for the recommendation in one concise sentence
- Avoid asking the user to choose from actions that are not actually plausible

#### Focused Scope

For a single artifact that needs no question, do not ask: apply the action and say what was applied. When it needs one, present:

- file path
- 2-4 bullets of evidence
- recommended action

Then ask:

```text
This [learning/pattern] looks like a [Keep/Update/Consolidate/Replace/Delete].

Why: [one-sentence rationale based on the evidence]

What would you like to do?

1. [Recommended action]
2. [Second plausible action]
3. Skip for now
```

Do not list all five actions unless all five are genuinely plausible.

#### Batch Scope

For several learnings:

1. Apply obvious **Keep** cases and list them together
2. Apply obvious **Update** cases and list them together when the fixes are straightforward
3. Apply **Consolidate** cases and list them together when the canonical doc is clear
4. Present **Replace** cases individually or in very small groups
5. Present **Delete** cases individually unless they are strong auto-delete candidates

Then ask, in stages, only about the cases that need a question:

1. Ambiguous cases
2. Then handle Consolidate groups whose canonical doc is not clear (present the candidate docs and what gets merged)
3. Then handle Replace one at a time
4. Then handle Delete one at a time unless the deletion is unambiguous and safe to auto-apply

#### Broad Scope

If the user asked for a sweeping refresh, keep the interaction incremental:

1. Narrow scope first
2. Investigate a manageable batch
3. Apply and ask as in Batch Scope
4. Ask whether to continue to the next batch

Do not front-load the user with a full maintenance queue.
