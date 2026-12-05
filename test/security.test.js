import test from "node:test";
import assert from "node:assert/strict";
import { corsHeaders, exactOriginAllowed, makePairCode, pkcePair, randomSecret, redactString, safeEqual } from "../src/security.js";

test("PKCE/state/nonce-grade randomness and S256 challenge shape", () => {
  const a = pkcePair();
  const b = pkcePair();
  assert.notEqual(a.verifier, b.verifier);
  assert.notEqual(a.challenge, b.challenge);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43,}$/);
  assert.match(a.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(randomSecret(24), randomSecret(24));
  assert.ok(makePairCode().length >= 20);
});

test("pair comparison is exact", () => {
  assert.equal(safeEqual("abc", "abc"), true);
  assert.equal(safeEqual("abc", "abd"), false);
  assert.equal(safeEqual("", ""), false);
});

test("CORS and PNA are exact-origin only", () => {
  const allowed = "https://top.example.test";
  assert.equal(exactOriginAllowed("https://top.example.test", allowed), true);
  assert.equal(exactOriginAllowed("https://evil.example.test", allowed), false);
  assert.deepEqual(corsHeaders("https://evil.example.test", allowed, { privateNetwork: true }), {});
  const h = corsHeaders("https://top.example.test", allowed, { privateNetwork: true });
  assert.equal(h["access-control-allow-origin"], allowed);
  assert.equal(h["access-control-allow-private-network"], "true");
  assert.equal(h["access-control-allow-headers"].includes("x-plan-bridge-code"), true);
});

test("redaction removes bearer/JWT material", () => {
  const jwt = "eyJaaaaaaaaaaaa.bbbbbbbbbbbb.cccccccccccc";
  const output = redactString(`Authorization: Bearer secret-token ${jwt}`);
  assert.equal(output.includes("secret-token"), false);
  assert.equal(output.includes(jwt), false);
});
