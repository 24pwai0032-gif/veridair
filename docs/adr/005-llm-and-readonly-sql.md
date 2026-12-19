# ADR-005: LLM provider abstraction and tenant-safe SQL

**Status:** accepted, 2026-12-19

## Decision
**Provider.** Agents call a small `LLMClient` interface. Anthropic, OpenAI and Groq are adapters chosen by `LLM_PROVIDER`. A scripted fake client runs in tests and CI, so they need no key and cost nothing.

**SQL.** The Analyst agent may query three read-only views. In the spec these views had no tenant filter, so a generated query could have read another customer's data. Three separate guards now stop that:

1. The role `veridair_ro` can read those views only, with a 3-second timeout.
2. Each view returns rows only for the workspace set in `app.workspace_id`. The server sets it for the transaction; with nothing set, the views are empty.
3. The query is parsed before it runs. It must be a single `SELECT` that uses only the three views and an allow-list of functions. `set_config` isn't on the list, so a query can't switch workspace. A row limit is added.

## Consequences
- A new view or function has to be added to the allow-list on purpose.
- An integration test tries to read another workspace's rows through each route and must get nothing.
