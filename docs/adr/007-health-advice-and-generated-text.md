# ADR-007: Look up health advice, and check every generated number

**Status:** accepted, 2026-12-19

## Context

The spec has an Advisory agent that writes health advice from WHO and EPA text found with pgvector. Wrong health advice can hurt someone, and the pages it would search are short: the EPA's activity guides fit on a few pages.

## Decision

**Advice is looked up, not written.** `guidance.yaml` holds the EPA's own wording for each pollutant, category and group, with its source link. `GET /v1/public/advice` and the `search_guidance` tool return that text. No model rewrites it, so there is no embedding step and pgvector isn't needed.

- The WHO is linked, not quoted, because its guideline values aren't advice for a single day.
- Urdu, Arabic and Spanish are our own translations. Each one is marked as unofficial next to the link to the English original.

**Generated text is checked before it is shown.** This covers chat answers and the optional summary in reports.

- A sentence with a number or date that no tool returned is removed, and the user is told.
- A report summary that loses more than one sentence is dropped. The fixed wording is used instead.
- With `LLM_PROVIDER=fake` a report always uses the fixed wording.

**A refusal ends the answer.** If the model declines, the user sees a plain message. There is no automatic switch to a second model, because which model answers is a deployment setting (`LLM_MODEL`), and a switch would be invisible to the user.

## Consequences

- The check proves that a number came from a tool. It can't prove that the sentence uses it correctly.
- The 20 golden questions run in CI with the scripted client. They test the tools, the checks and the wiring. They say nothing about a real model, so run `python -m veridair_api.evals` against a server with a real key before you rely on one.
- A native speaker should read the translations before a public launch.
