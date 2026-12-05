export const APP_NAME = "plan-local-bridge";
export const LOOPBACK_HOST = "127.0.0.1";
export const DEFAULT_PORT = 17654;
export const OPENAI_ISSUER = "https://auth.openai.com";
export const OPENAI_AUTHORIZE = "https://auth.openai.com/api/accounts/authorize";
export const OPENAI_TOKEN = "https://auth.openai.com/api/accounts/oauth/token";
export const OPENAI_DISCOVERY = "https://auth.openai.com/.well-known/openid-configuration";
export const OPENAI_RESOURCE = "https://api.openai.com/v1";
export const OPENAI_MODELS = "https://api.openai.com/v1/models";
export const OPENAI_RESPONSES = "https://api.openai.com/v1/responses";
export const DYNAMIC_CLIENT_ID = "dynamic_agent_client";
export const DEFAULT_MODEL = "gpt-5.6-sol";
export const ALLOWED_EXACT_MODELS = Object.freeze([
  "gpt-5.6-sol",
  "gpt-6-sol",
  "gpt-6.2-sol",
]);
export const EXACT_MODEL = DEFAULT_MODEL;

export function resolveSelectedModel(value = process.env.PLAN_BRIDGE_MODEL || DEFAULT_MODEL) {
  const model = String(value || "").trim();
  if (!ALLOWED_EXACT_MODELS.includes(model)) {
    throw new Error(`unsupported_exact_model:${model || "<empty>"}`);
  }
  return model;
}

export const REQUIRED_SCOPES = Object.freeze([
  "openid",
  "profile",
  "email",
  "offline_access",
  "resource.invoke",
  "chatgpt.tokens.use.direct",
]);
export const PAIR_HEADER = "x-plan-bridge-code";
export const MAX_REQUEST_BYTES = 256 * 1024;
export const UNSUPPORTED_FIELDS = Object.freeze([
  "background",
  "conversation",
  "max_output_tokens",
  "max_tool_calls",
  "metadata",
  "moderation",
  "multi_agent",
  "prompt",
  "prompt_cache_retention",
  "safety_identifier",
  "temperature",
  "top_logprobs",
  "top_p",
  "truncation",
  "user",
  "previous_response_id",
  "tools",
]);
