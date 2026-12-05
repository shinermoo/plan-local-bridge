# Threat model

## Assets
- ChatGPT OAuth access, refresh, and ID tokens.
- Issued OAuth `client_id` and verified account binding.
- The user's ChatGPT plan allowance.
- Prompt/instructions sent to Responses API.

## Trust boundaries
1. OpenAI authorization and API endpoints.
2. This process bound only to `127.0.0.1`.
3. A permitted remote browser Origin, when explicitly configured.
4. The local credential directory.

## Defenses
- The HTTP server always binds `127.0.0.1`, never `0.0.0.0`.
- Cross-origin API requests are accepted only from one exact configured Origin.
- PNA preflight is acknowledged only for that exact Origin.
- Every local API action requires a high-entropy, process-local pairing code in a custom header.
- POST APIs require JSON; ordinary form POSTs are rejected.
- OAuth uses Authorization Code + PKCE S256 with fresh state and nonce.
- ID tokens are validated with OpenAI's published JWKS and issuer/audience/expiry checks; login validates nonce.
- Granted scopes must include every requested scope, including `chatgpt.tokens.use.direct`.
- Credentials are written atomically to owner-only Unix files (`0600`) under an owner-only directory (`0700`).
- OAuth tokens are never returned by `/api/status`, `/api/models`, or `/api/llm`.
- Logs intentionally omit request bodies, Authorization headers, instructions, prompt text, and tokens.
- The selected model is an explicit process-start choice from a small allowlist. Unknown models are rejected.
- `/api/llm` requires the request model to exactly equal that selected model, rebuilds a strict Responses payload, and rejects unsupported fields and hosted tools.
- The selected exact model is checked with the same access token before every inference.
- No fallback provider or alternate model substitution exists in this project.
- A per-process call limit can be set with `PLAN_BRIDGE_MAX_CALLS`; the default is 1.

## Non-goals
- This is not a public internet service.
- It does not proxy arbitrary OpenAI endpoints.
- It does not access ChatGPT conversations or account memory.
- It does not store application conversation history; an integrating application owns its own history.
