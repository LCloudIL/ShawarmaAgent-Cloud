Muse Spark, Wonder, and Ember are available via the official Meta Model API: set `MUSE_API_KEY` in `.env` or add a connection in the "Models and costs" interface. For ChatGPT and GitHub Copilot via subscription, see [SUBSCRIPTIONS.md](SUBSCRIPTIONS.md). The API mode is described below.

# Chat models and costs

In an existing chat, open "Models". You can use the main model right away or create a profile: set a name, a connection, and the exact ID of a model available on that account. Click "Save and select". A check mark indicates the active profile. Each chat has up to 32 profiles including the main one. To change the ID or connection, create a new profile. Only an inactive additional profile can be deleted; costs are preserved.

The choice applies **at the moment of each model request**, including queued jobs. When switching connections, the chat context may go to another provider. One job may call the model several times. Reopen the panel to refresh statistics.

## Connections

- Main: server-side `AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY`, optional `AI_BASE_URL`. Different profiles can use different models of one connection without new keys.
- For another account or provider, pass **both the API and the worker** a variable `AI_PROFILE_<PROVIDER>_<ALIAS>_API_KEY`. Allowed: `OPENAI`, `ANTHROPIC`, `GEMINI`; alias is `[A-Z][A-Z0-9_]{0,31}`. For example, the name `AI_PROFILE_ANTHROPIC_WORK_API_KEY` yields the connection `ANTHROPIC_WORK`. Aliases are visible to the owner: do not put secrets in them.
- In Docker Compose, `.env` alone is not enough: add a line `AI_PROFILE_ANTHROPIC_WORK_API_KEY: ${AI_PROFILE_ANTHROPIC_WORK_API_KEY:-}` to the shared `x-backend.environment` and recreate the API and worker. Keep the real value only in a protected environment. Do not enter keys in the chat or profile fields. For additional connections, only official APIs are used, without `AI_BASE_URL`. URLs from the interface are not accepted.
- After a variable is removed, a saved profile does not automatically switch to another key. Choose a working profile. When the server configuration changes, check prices, especially if the account changes while the model ID stays the same.

## Calculation and limit

Specify both prices in USD per million tokens (up to six decimal places), or leave both empty. Zero is an explicitly free rate. Total = `(input × input price + output × output price) / 1,000,000`. Rate changes apply only to future calls. Accounting is kept in PostgreSQL with decimal arithmetic; the log records the model, provider, profile identifier, rate, counters, total, and time, without request text or keys.

Counters are taken from the response: OpenAI `prompt_tokens` / `completion_tokens`; Anthropic `input_tokens` plus cache creation and reading / `output_tokens`; Gemini `promptTokenCount` / `totalTokenCount` minus input (if there is no total, `candidatesTokenCount` plus `thoughtsTokenCount`). No data means no substitution based on text length. Responses without prices or counters are not included in the total. This is an estimate, not the provider's bill: different cache rates, price tiers, taxes, and additional services are not modeled. Only successfully received text responses with a saved transaction are counted, not failures, timeouts, or old jobs from before installation.

The USD limit is shared across all profiles of one chat for all time. An empty field disables the check; zero stops requests. Without a limit, calls of one command may run in parallel. With a limit enabled, both prices are required. Before a request, the already-accounted total is checked; when a limit is present, calls of one chat are serialized by locking the settings row until the cost is recorded. **The last call may exceed the limit**. If, with a limit enabled, the provider did not return counters, subsequent calls are blocked: check the provider's bill, remove the limit and save, then re-enable it if needed. The accumulated total is not reset. For a hard limit, use the provider's tools.

## Checking

From `backend`: `../../v/bin/python -B -m unittest test_provider test_models_ui` (or a similar Python 3.9+ with the project dependencies). The integration test needs `pgserver`, otherwise it is skipped. The test uses a temporary PostgreSQL and mocked HTTP without paid calls.
