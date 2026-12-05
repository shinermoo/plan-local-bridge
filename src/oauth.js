import crypto from "node:crypto";
import {
  APP_NAME,
  DYNAMIC_CLIENT_ID,
  OPENAI_AUTHORIZE,
  OPENAI_DISCOVERY,
  OPENAI_ISSUER,
  OPENAI_RESOURCE,
  OPENAI_TOKEN,
  REQUIRED_SCOPES,
} from "./constants.js";
import { getOrCreateHostId, loadCredentials, saveCredentials } from "./storage.js";
import { pkcePair, randomSecret } from "./security.js";

function scopeSet(value) {
  return new Set(String(value || "").split(/\s+/).filter(Boolean));
}

export function requireGrantedScopes(value) {
  const scopes = scopeSet(value);
  const missing = REQUIRED_SCOPES.filter((s) => !scopes.has(s));
  if (missing.length) throw new Error(`required_oauth_scope_missing:${missing.join(",")}`);
  return [...scopes].sort();
}

export function createAuthorizationAttempt({ callbackUri, hostId, saved = null } = {}) {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/.test(callbackUri || "")) {
    throw new Error("callback_must_use_127_0_0_1_auth_callback");
  }
  const { verifier, challenge } = pkcePair();
  const state = randomSecret(24);
  const nonce = randomSecret(24);
  const clientId = saved?.client_id || DYNAMIC_CLIENT_ID;
  const params = new URLSearchParams({
    client_id: clientId,
    response_type: "code",
    redirect_uri: callbackUri,
    scope: REQUIRED_SCOPES.join(" "),
    resource: OPENAI_RESOURCE,
    state,
    nonce,
    code_challenge_method: "S256",
    code_challenge: challenge,
    ext_agent_host_id: hostId,
  });
  if (clientId === DYNAMIC_CLIENT_ID) params.set("agent_name_hint", APP_NAME);
  else {
    if (saved?.id_token) params.set("id_token_hint", saved.id_token);
    if (saved?.email) params.set("login_hint", saved.email);
  }
  return {
    authorizationUrl: `${OPENAI_AUTHORIZE}?${params.toString()}`,
    pending: { state, nonce, verifier, callbackUri, requestedClientId: clientId, existingSubject: saved?.subject || null },
  };
}

export async function oidcDiscovery(fetchImpl = fetch) {
  const response = await fetchImpl(OPENAI_DISCOVERY, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`oidc_discovery_http_${response.status}`);
  const data = await response.json();
  if (data.issuer !== OPENAI_ISSUER || !data.jwks_uri) throw new Error("oidc_discovery_invalid");
  return data;
}

function decodeJsonSegment(segment, label) {
  try { return JSON.parse(Buffer.from(segment, "base64url").toString("utf8")); }
  catch { throw new Error(`${label}_invalid`); }
}

async function loadPublishedJwks(fetchImpl) {
  const discovery = await oidcDiscovery(fetchImpl);
  const response = await fetchImpl(discovery.jwks_uri, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`jwks_http_${response.status}`);
  const data = await response.json();
  if (!Array.isArray(data?.keys)) throw new Error("jwks_invalid");
  return data;
}

export async function validateIdToken(idToken, { clientId, nonce = undefined, fetchImpl = fetch, jwks = null, now = Date.now() } = {}) {
  if (!idToken || !clientId || clientId === DYNAMIC_CLIENT_ID) throw new Error("id_token_validation_input_invalid");
  const parts = String(idToken).split(".");
  if (parts.length !== 3) throw new Error("id_token_compact_invalid");
  const header = decodeJsonSegment(parts[0], "id_token_header");
  const payload = decodeJsonSegment(parts[1], "id_token_payload");
  if (header.alg !== "RS256" || !header.kid) throw new Error("id_token_algorithm_unsupported");
  const keyset = jwks || await loadPublishedJwks(fetchImpl);
  const jwk = (keyset.keys || []).find((key) => key.kid === header.kid && key.kty === "RSA");
  if (!jwk) throw new Error("id_token_signing_key_missing");
  const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  const verified = crypto.verify(
    "RSA-SHA256",
    Buffer.from(`${parts[0]}.${parts[1]}`),
    key,
    Buffer.from(parts[2], "base64url")
  );
  if (!verified) throw new Error("id_token_signature_invalid");
  if (payload.iss !== OPENAI_ISSUER) throw new Error("id_token_issuer_invalid");
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(clientId)) throw new Error("id_token_audience_invalid");
  const nowSec = Math.floor(now / 1000);
  if (!Number.isFinite(Number(payload.exp)) || Number(payload.exp) <= nowSec) throw new Error("id_token_expired");
  if (payload.nbf !== undefined && Number(payload.nbf) > nowSec) throw new Error("id_token_not_yet_valid");
  if (nonce !== undefined && payload.nonce !== nonce) throw new Error("id_token_nonce_mismatch");
  if (!payload.sub) throw new Error("id_token_subject_missing");
  return payload;
}

export async function exchangeAuthorizationCode({ code, issuedClientId, pending, fetchImpl = fetch, jwks = null, configDir } = {}) {
  if (!code || !pending) throw new Error("oauth_callback_incomplete");
  if (!issuedClientId || issuedClientId === DYNAMIC_CLIENT_ID) throw new Error("issued_client_id_missing");
  if (pending.requestedClientId !== DYNAMIC_CLIENT_ID && issuedClientId !== pending.requestedClientId) {
    throw new Error("issued_client_id_mismatch");
  }
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: issuedClientId,
    code,
    code_verifier: pending.verifier,
    redirect_uri: pending.callbackUri,
    resource: OPENAI_RESOURCE,
  });
  const response = await fetchImpl(OPENAI_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`oauth_token_http_${response.status}:${data.error || "unknown"}`);
  const scopes = requireGrantedScopes(data.scope);
  const identity = await validateIdToken(data.id_token, { clientId: issuedClientId, nonce: pending.nonce, fetchImpl, jwks });
  if (pending.existingSubject && identity.sub !== pending.existingSubject) throw new Error("oauth_identity_changed");
  if (!data.access_token || !data.refresh_token || !data.id_token) throw new Error("oauth_token_set_incomplete");
  const credentials = {
    version: 1,
    email: identity.email || null,
    issuer: OPENAI_ISSUER,
    subject: identity.sub,
    client_id: issuedClientId,
    ext_agent_host_id: await getOrCreateHostId(configDir),
    id_token: data.id_token,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: data.token_type || "Bearer",
    expires_in: Number(data.expires_in || 3600),
    earliest_refresh_at: data.earliest_refresh_at || null,
    scopes,
    saved_at: new Date().toISOString(),
  };
  await saveCredentials(credentials, configDir);
  return { email: credentials.email, subject: credentials.subject, client_id: credentials.client_id, scopes: credentials.scopes, expires_in: credentials.expires_in };
}

function expiresAtMs(credentials) {
  return Date.parse(credentials.saved_at || 0) + Math.max(1, Number(credentials.expires_in || 3600)) * 1000;
}

export async function ensureAccessToken({ fetchImpl = fetch, configDir, skewMs = 90_000, jwks = null } = {}) {
  const current = await loadCredentials(configDir);
  if (!current) throw new Error("not_signed_in");
  requireGrantedScopes((current.scopes || []).join(" "));
  if (Date.now() + skewMs < expiresAtMs(current)) return current.access_token;
  if (!current.refresh_token || !current.client_id || current.client_id === DYNAMIC_CLIENT_ID) throw new Error("refresh_unavailable");

  const form = new URLSearchParams({
    grant_type: "refresh_token",
    client_id: current.client_id,
    refresh_token: current.refresh_token,
    resource: OPENAI_RESOURCE,
  });
  const response = await fetchImpl(OPENAI_TOKEN, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`oauth_refresh_http_${response.status}:${data.error || "unknown"}`);
  const scopes = requireGrantedScopes(data.scope || (current.scopes || []).join(" "));
  if (!data.access_token || !data.refresh_token) throw new Error("oauth_refresh_incomplete");
  let idToken = data.id_token || current.id_token;
  if (data.id_token) {
    const identity = await validateIdToken(data.id_token, { clientId: current.client_id, fetchImpl, jwks });
    if (identity.sub !== current.subject) throw new Error("oauth_refresh_identity_changed");
  }
  const next = {
    ...current,
    id_token: idToken,
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    token_type: data.token_type || current.token_type || "Bearer",
    expires_in: Number(data.expires_in || 3600),
    earliest_refresh_at: data.earliest_refresh_at || null,
    scopes,
    saved_at: new Date().toISOString(),
  };
  await saveCredentials(next, configDir);
  return next.access_token;
}

export async function beginAuthorization({ callbackUri, configDir } = {}) {
  const saved = await loadCredentials(configDir);
  const hostId = await getOrCreateHostId(configDir);
  return createAuthorizationAttempt({ callbackUri, hostId, saved });
}
