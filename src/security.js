import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export function base64url(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

export function randomSecret(bytes = 32) {
  return base64url(randomBytes(bytes));
}

export function pkcePair() {
  const verifier = randomSecret(48);
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ""));
  const right = Buffer.from(String(b ?? ""));
  if (left.length !== right.length || left.length === 0) return false;
  return timingSafeEqual(left, right);
}

export function makePairCode() {
  return randomSecret(18);
}

export function redactString(value) {
  let text = String(value ?? "");
  text = text.replace(/Bearer\s+[A-Za-z0-9._~+\/-]+/gi, "Bearer [REDACTED]");
  text = text.replace(/(?:access|refresh|id)[_-]?token\s*[:=]\s*[^\s,}]+/gi, "$&".replace(/[^:=]+$/, "[REDACTED]"));
  text = text.replace(/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[JWT REDACTED]");
  return text;
}

export function safeLog(logger, event, meta = {}) {
  const allowed = {};
  for (const [key, value] of Object.entries(meta)) {
    if (["authorization", "body", "instructions", "input", "message", "token", "access_token", "refresh_token", "id_token"].includes(key)) continue;
    allowed[key] = typeof value === "string" ? redactString(value).slice(0, 300) : value;
  }
  logger(`${event} ${JSON.stringify(allowed)}`);
}

export function exactOriginAllowed(origin, allowedOrigin) {
  if (!allowedOrigin) return false;
  try {
    return new URL(origin).origin === new URL(allowedOrigin).origin && origin === new URL(allowedOrigin).origin;
  } catch {
    return false;
  }
}

export function corsHeaders(origin, allowedOrigin, { privateNetwork = false } = {}) {
  if (!exactOriginAllowed(origin, allowedOrigin)) return {};
  const headers = {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, x-plan-bridge-code",
    "access-control-max-age": "600",
    "vary": "Origin, Access-Control-Request-Private-Network",
  };
  if (privateNetwork) headers["access-control-allow-private-network"] = "true";
  return headers;
}
