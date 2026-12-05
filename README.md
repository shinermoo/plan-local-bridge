# plan-local-bridge

A loopback-only, open-source bridge for **Sign in with ChatGPT / ChatGPT plan usage**. It performs the OAuth flow locally, stores tokens only on the local machine, checks the selected account's `/v1/models` catalog, and streams an eligible Responses API request through `response.completed`.

It is intentionally **not** a public service and has no fallback provider.

## Requirements

- Node.js 22+
- A ChatGPT account eligible for plan usage through Sign in with ChatGPT
- A system browser

Official protocol references:

- https://developers.openai.com/siwc/token-sharing-open-source
- https://developers.openai.com/siwc/token-sharing-open-source/sign-in
- https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference
- https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations

## Install

```bash
npm install
npm test
```

## Start

The default exact model remains:

```text
gpt-5.6-sol
```

To run against a different explicitly supported exact model, set `PLAN_BRIDGE_MODEL` at process start. The current bridge allowlist is intentionally small:

- `gpt-5.6-sol`
- `gpt-6-sol`
- `gpt-6.2-sol`

No alias, model substitution, or fallback is performed.

For local standalone use:

```bash
npm start
```

For an explicit GPT-6 Sol test:

```bash
PLAN_BRIDGE_MODEL="gpt-6-sol" \
PLAN_BRIDGE_MAX_CALLS=1 \
npm start
```

For an explicit GPT-6.2 Sol test:

```bash
PLAN_BRIDGE_MODEL="gpt-6.2-sol" \
PLAN_BRIDGE_MAX_CALLS=1 \
npm start
```

For integration with one HTTPS browser Origin:

```bash
PLAN_BRIDGE_MODEL="gpt-6.2-sol" \
PLAN_BRIDGE_ALLOWED_ORIGIN="https://example.invalid" \
PLAN_BRIDGE_MAX_CALLS=1 \
npm start
```

On macOS, if your default `~/.config` location is not writable, use an owner-only application directory:

```bash
PLAN_BRIDGE_CONFIG_DIR="$HOME/Library/Application Support/plan-local-bridge" \
PLAN_BRIDGE_MODEL="gpt-6.2-sol" \
PLAN_BRIDGE_ALLOWED_ORIGIN="https://example.invalid" \
PLAN_BRIDGE_MAX_CALLS=1 \
npm start
```

The process prints:

- the loopback address (`127.0.0.1` only),
- the selected exact model,
- a high-entropy pairing code,
- the local test page URL.

Paste the pairing code only into the browser session that is allowed to use the bridge. Do not place it in source code.

## Sign in

Open the printed local test page, enter the pairing code, and select **Continue with ChatGPT**.

The first registration uses:

- `client_id=dynamic_agent_client`
- `agent_name_hint=plan-local-bridge`
- a stable per-host `ext_agent_host_id`
- `127.0.0.1` loopback callback
- Authorization Code + PKCE S256
- fresh `state` and OIDC `nonce`
- scopes `openid profile email offline_access resource.invoke chatgpt.tokens.use.direct`
- resource `https://api.openai.com/v1`

The callback's issued `client_id` is saved. `dynamic_agent_client` is never saved as the issued ID.

Credentials live under `~/.config/plan-local-bridge/` by default, or the explicitly configured `PLAN_BRIDGE_CONFIG_DIR`. The directory is `0700`; credential and host files are `0600`. Access, refresh and ID tokens are never returned to browser APIs.

## Exact model gate

`GET /api/models` calls the official `https://api.openai.com/v1/models` endpoint with the current OAuth access token. The bridge reports whether the **selected exact slug** exists.

`POST /api/llm` validates that the request itself names the same selected exact model, repeats the account-specific exact-model check, and only then counts the one permitted inference attempt. Missing exact model means fail closed.

## Responses request

The bridge accepts only a strict payload shape and rebuilds the outbound request as:

```json
{
  "model": "<selected exact model>",
  "instructions": "...",
  "input": [{"role":"user","content":"..."}],
  "store": false,
  "stream": true,
  "reasoning": {"effort":"low"}
}
```

Preview-unsupported fields such as `max_output_tokens`, `previous_response_id`, `background`, conversation state fields, temperature controls and hosted tools are rejected rather than forwarded.

Inference is considered successful only after the OpenAI SSE stream contains `response.completed`, and the returned model must equal the selected exact model. `response.failed`, `response.incomplete`, explicit error events, a model mismatch, or a stream that ends without `response.completed` are failures.

## Browser integration security

When `PLAN_BRIDGE_ALLOWED_ORIGIN` is set:

- CORS allows exactly that Origin, never `*`.
- Private Network Access preflight is answered only for that Origin.
- The browser must send `X-Plan-Bridge-Code` with the process-local pairing code.
- Pairing codes are not persisted by the bridge.
- Use browser `sessionStorage`, not `localStorage`, if an integrating UI retains the pairing code for the current tab/session.

## Refresh

The bridge refreshes near access-token expiry using the saved issued `client_id`, rotating refresh token, `grant_type=refresh_token`, and the same OpenAI resource. Refresh is performed only by the local process. A missing required scope fails closed.

## Logging

The bridge logs only request method/path, selected exact model, and limited error metadata. It does not log Authorization headers, tokens, prompt bodies, instructions, or input text.

## Tests

```bash
npm test
```

Tests cover PKCE/state/nonce, ID-token verification, protected file modes, exact Origin/PNA/pairing, explicit model selection, exact-model gating, unsupported field rejection, successful `response.completed`, failed/incomplete streams, loopback binding, call limits, and log redaction.

See [THREAT_MODEL.md](./THREAT_MODEL.md).

## License

MIT
