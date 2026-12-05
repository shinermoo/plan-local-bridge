import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createAuthorizationAttempt, exchangeAuthorizationCode, requireGrantedScopes, validateIdToken } from "../src/oauth.js";
import { DYNAMIC_CLIENT_ID, OPENAI_ISSUER, REQUIRED_SCOPES } from "../src/constants.js";
import { loadCredentials } from "../src/storage.js";

function b64json(value) { return Buffer.from(JSON.stringify(value)).toString("base64url"); }
function signedIdToken({ clientId, nonce, subject = "sub-test" } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" }); jwk.kid = "test-key"; jwk.alg = "RS256"; jwk.use = "sig";
  const now = Math.floor(Date.now() / 1000);
  const h = b64json({ alg: "RS256", kid: jwk.kid, typ: "JWT" });
  const p = b64json({ iss: OPENAI_ISSUER, aud: clientId, sub: subject, nonce, email: "owner@example.test", iat: now, exp: now + 300 });
  const input = `${h}.${p}`;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  return { token: `${input}.${signature}`, jwks: { keys: [jwk] } };
}

test("authorization attempt uses dynamic client, fixed app name, scopes, resource, 127 callback, fresh state/nonce", () => {
  const callbackUri = "http://127.0.0.1:17654/auth/callback";
  const one = createAuthorizationAttempt({ callbackUri, hostId: "urn:uuid:11111111-1111-4111-8111-111111111111" });
  const two = createAuthorizationAttempt({ callbackUri, hostId: "urn:uuid:11111111-1111-4111-8111-111111111111" });
  const url = new URL(one.authorizationUrl);
  assert.equal(url.searchParams.get("client_id"), DYNAMIC_CLIENT_ID);
  assert.equal(url.searchParams.get("agent_name_hint"), "plan-local-bridge");
  assert.equal(url.searchParams.get("redirect_uri"), callbackUri);
  assert.equal(url.searchParams.get("resource"), "https://api.openai.com/v1");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  for (const scope of REQUIRED_SCOPES) assert.ok(url.searchParams.get("scope").split(" ").includes(scope));
  assert.notEqual(one.pending.state, two.pending.state);
  assert.notEqual(one.pending.nonce, two.pending.nonce);
});

test("localhost callback is rejected", () => {
  assert.throws(() => createAuthorizationAttempt({ callbackUri: "http://localhost:17654/auth/callback", hostId: "urn:uuid:x" }), /127_0_0_1/);
});

test("ID token verifies signature, issuer, audience, expiry and nonce", async () => {
  const clientId = "oaiapp_test";
  const { token, jwks } = signedIdToken({ clientId, nonce: "nonce-1" });
  const payload = await validateIdToken(token, { clientId, nonce: "nonce-1", jwks });
  assert.equal(payload.sub, "sub-test");
  await assert.rejects(() => validateIdToken(token, { clientId, nonce: "wrong", jwks }), /nonce_mismatch/);
  await assert.rejects(() => validateIdToken(token, { clientId: "oaiapp_wrong", nonce: "nonce-1", jwks }), /audience_invalid/);
});

test("direct plan scope is mandatory", () => {
  assert.throws(() => requireGrantedScopes("openid profile email offline_access resource.invoke"), /chatgpt.tokens.use.direct/);
});

test("code exchange persists issued client id, never dynamic client, and 0600 tokens", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-bridge-oauth-"));
  const issued = "oaiapp_issued_test";
  const nonce = "nonce-test";
  const { token, jwks } = signedIdToken({ clientId: issued, nonce });
  const scope = REQUIRED_SCOPES.join(" ");
  const fetchImpl = async (url) => {
    assert.equal(String(url), "https://auth.openai.com/api/accounts/oauth/token");
    return new Response(JSON.stringify({
      access_token: "access-secret",
      refresh_token: "refresh-secret",
      id_token: token,
      token_type: "Bearer",
      expires_in: 3600,
      scope,
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  await exchangeAuthorizationCode({
    code: "code",
    issuedClientId: issued,
    pending: {
      nonce,
      verifier: "v".repeat(64),
      callbackUri: "http://127.0.0.1:17654/auth/callback",
      requestedClientId: DYNAMIC_CLIENT_ID,
      existingSubject: null,
    },
    fetchImpl,
    jwks,
    configDir: dir,
  });
  const saved = await loadCredentials(dir);
  assert.equal(saved.client_id, issued);
  assert.notEqual(saved.client_id, DYNAMIC_CLIENT_ID);
  assert.equal(saved.access_token, "access-secret");
  const stat = await fs.stat(path.join(dir, "credentials.json"));
  assert.equal(stat.mode & 0o777, 0o600);
});
