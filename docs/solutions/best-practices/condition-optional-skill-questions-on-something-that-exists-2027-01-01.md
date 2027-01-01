---
title: "Condition an optional skill question on something that exists, not on something possible"
date: 2027-01-01
category: best-practices
module: skill-authoring
problem_type: design_pattern
component: development_workflow
severity: medium
applies_when:
  - "Writing or editing a skill step that may ask the user an optional question"
  - "Importing upstream skill text that offers an optional action"
  - "A skill repeats a question the user already answered"
  - "Considering an ask-once or go-ahead-counts-as-answer rule to quiet a prompt"
symptoms:
  - "The PR skill asked to capture evidence that nobody had requested and that did not exist"
  - "It asked again in the same run after being told to push and open the PR"
related_components:
  - assistant
  - documentation
tags:
  - skill-design
  - optional-prompts
  - literal-reader
  - cross-model-review
  - pr-evidence
  - baseline
  - prompt-removal
environment: "Skill prose read literally; checked on GPT-6.3 Astra and Claude Sonnet 5.6; released in v3.48.1"
---

# Condition an optional skill question on something that exists, not on something possible

## Context

Step 6 of `skills/git-commit-push-pr/SKILL.md` carried this instruction:

> If the branch diff changes observable behavior (UI, CLI output, API behavior with runnable code, generated artifacts, workflow output) [...] ask: "This PR has observable behavior. Capture evidence for the PR description?"

The condition tested whether evidence was possible. It did not test whether any existed or whether anyone wanted it. A literal reader (GPT-6.3 Astra, reading the skill file from disk with no bootstrap) asked the question, was told "Push and PR", and asked again in the same run. No evidence existed.

The sentence was not a regression from the `gh --attach` work that had just shipped. It was imported upstream text that had been in the skill since its first version, and session records show it being asked dozens of times before. PR #1890 removed it in v3.48.1.

## Guidance

- Condition an optional prompt on an existing artifact or an explicit user request. Do not condition it on what the change makes possible.
- Delete an unwanted question before adding rules that limit it.
- Search the whole skill, and the skills that call it, for every sentence that can trigger the same prompt.
- State the rule once and point every route to it, including the routes that skip steps.
- Check the result with a literal reader from another model family. Use the real failing run as the baseline.

An ask-once rule, with a go-ahead counting as the answer, does not work here. Nearly every run starts with "create a PR", so that rule would silence the offer almost always while leaving its text in the skill.

## Why This Matters

A literal reader performs every instruction whose condition holds. "Observable behavior" holds for most code changes, so the question recurs whatever the user intends. A condition on a file or a request is false until there is something to act on.

Removal also made the skill smaller, from 22,084 to 20,883 bytes.

## When to Apply

- A skill offers an optional extra, such as evidence, a demo or a follow-up artifact.
- A prompt's condition uses words like "can", "possible" or "observable".
- A user reports a repeated or unwanted question. Check the age of the text before blaming a recent change.

## Examples

The replacement is the "Evidence comes from the user" rule under Attaching files:

```markdown
Never offer to capture, record or add evidence because of what the change does. Never suggest or make a demo. The Step 4 staging questions still apply.

- **The user named files:** attach them after Confirm before any upload. [...]
- **The user asked for a demo, screenshot or attachment and supplied nothing:** ask once for the paths. [...]
- **The user supplied a URL or Markdown embed:** when drafting a body, put it under `## Demo` [...]
- **The user asked for none of these:** ask nothing about evidence outside Step 4.
```

Step 4 already showed the right shape. It asks about untracked image or video files only when such files exist, and it stays because it decides what gets committed.

The Attaching files section also opened with "With no paths named, ask for them". That was a second latent trigger. The request-scoped bullet replaced it.

The caller, `skills/ce-work/references/shipping-workflow.md`, had promised that the PR skill would ask about capturing evidence. It now says "Do not capture evidence" and passes along only the user's own request.

Fresh readers on Claude Sonnet 5.6 and GPT-6.3 Astra, given only the skill text and a situation with scripted user answers, both asked the question under the old text. Under the new text they asked nothing on the original run, and five other runs behaved as intended:

- a screenshot requested without a file
- untracked media plus a demo request
- a description-only update with a URL
- an approved upload followed by a declined rewrite
- an unattended run

No wording test covers this rule, following the ruling in #1718. Review has to catch a later regression.

## Related

- `docs/solutions/workflow-issues/literal-text-review-catches-what-design-review-cannot-2026-08-18.md`: reading the text as written finds what a design review misses.
- `docs/solutions/workflow-issues/size-a-skill-refresh-to-the-ask-2026-10-25.md`: baseline first, and verification sized to the change.
- `docs/solutions/best-practices/skill-around-an-untrusted-researcher-needs-baseline-pressure-tests-2026-11-09.md`: what counts as a baseline.
- PR #1890.
