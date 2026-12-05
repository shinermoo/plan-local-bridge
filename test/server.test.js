import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridgeServer } from "../src/server.js";
import { saveCredentials } from "../src/storage.js";

async function start({ fetchImpl, logger = () => {}, model = "gpt-5.6-sol" } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-bridge-server-"));
  await saveCredentials({
    version: 1,
    client_id: "oaiapp_test",
    subject: "sub",
    access_token: "super-secret-access",
    refresh_token: "super-secret-refresh",
    id_token: "super-secret-id",
    expires_in: 3600,
    saved_at: new Date().toISOString(),
    scopes: ["openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"],
  }, dir);

  const bridge = createBridgeServer({
    allowedOrigin: "https://top.example.test",
    pairCode: "pair-test-code",
    configDir: dir,
    model,
    maxCalls: 1,
    fetchImpl: fetchImpl || (async () => new Response("{}", { status: 500 })),
    logger,
  });
  await new Promise((resolve, reject) => {
    bridge.server.once("error", reject);
    bridge.server.listen(0, "127.0.0.1", resolve);
  });
  return { ...bridge, base: `http://127.0.0.1:${bridge.server.address().port}`, dir };
}

test("server is loopback-only", async (t) => {
  const bridge = await start();
  t.after(() => bridge.server.close());
  assert.equal(bridge.server.address().address, "127.0.0.1");
});

test("PNA only answers exact allowed Origin", async (t) => {
  const bridge = await start();
  t.after(() => bridge.server.close());

  const ok = await fetch(bridge.base + "/api/status", {
    method: "OPTIONS",
    headers: {
      Origin: "https://top.example.test",
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "x-plan-bridge-code",
      "Access-Control-Request-Private-Network": "true",
    },
  });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), "https://top.example.test");
  assert.equal(ok.headers.get("access-control-allow-private-network"), "true");

  const bad = await fetch(bridge.base + "/api/status", {
    method: "OPTIONS",
    headers: {
      Origin: "https://evil.example.test",
      "Access-Control-Request-Private-Network": "true",
    },
  });
  assert.equal(bad.status, 403);
  assert.equal(bad.headers.get("access-control-allow-private-network"), null);
});

test("status exposes selected exact model but never OAuth token", async (t) => {
  const bridge = await start({ model: "gpt-6.2-sol" });
  t.after(() => bridge.server.close());

  const ok = await fetch(bridge.base + "/api/status", {
    headers: { Origin: "https://top.example.test", "X-Plan-Bridge-Code": "pair-test-code" },
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.exact_model, "gpt-6.2-sol");
  assert.equal(body.token_exposed, false);
  assert.equal(JSON.stringify(body).includes("super-secret"), false);
});

test("remote browser API requires exact Origin and pairing code", async (t) => {
  const bridge = await start();
  t.after(() => bridge.server.close());

  const noPair = await fetch(bridge.base + "/api/status", { headers: { Origin: "https://top.example.test" } });
  assert.equal(noPair.status, 403);

  const badOrigin = await fetch(bridge.base + "/api/status", {
    headers: { Origin: "https://evil.example.test", "X-Plan-Bridge-Code": "pair-test-code" },
  });
  assert.equal(badOrigin.status, 403);
});

test("ordinary form-style CSRF POST is rejected", async (t) => {
  const bridge = await start();
  t.after(() => bridge.server.close());

  const r = await fetch(bridge.base + "/api/llm", {
    method: "POST",
    headers: {
      Origin: "https://top.example.test",
      "X-Plan-Bridge-Code": "pair-test-code",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: "model=gpt-5.6-sol",
  });
  assert.equal(r.status, 415);
});

test("request-model mismatch is rejected before model lookup and does not consume call", async (t) => {
  const seen = [];
  const bridge = await start({
    model: "gpt-6.2-sol",
    fetchImpl: async (url) => {
      seen.push(String(url));
      throw new Error("network must not be touched");
    },
  });
  t.after(() => bridge.server.close());

  const r = await fetch(bridge.base + "/api/llm", {
    method: "POST",
    headers: {
      Origin: "https://top.example.test",
      "X-Plan-Bridge-Code": "pair-test-code",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-5.6-sol",
      instructions: "x",
      input: [{ role: "user", content: "x" }],
      store: false,
      stream: true,
      reasoning: { effort: "low" },
    }),
  });

  assert.equal(r.status, 400);
  const body = await r.json();
  assert.equal(body.provider_call_performed, false);
  assert.equal(bridge.getCallCount(), 0);
  assert.deepEqual(seen, []);
});

test("model gate blocks inference before Responses call and no fallback occurs", async (t) => {
  const seen = [];
  const bridge = await start({
    model: "gpt-6.2-sol",
    fetchImpl: async (url) => {
      seen.push(String(url));
      if (String(url).endsWith("/v1/models")) {
        return new Response(JSON.stringify({ models: [{ slug: "gpt-5.6-sol", visibility: "list" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error("Responses endpoint must not be called");
    },
  });
  t.after(() => bridge.server.close());

  const r = await fetch(bridge.base + "/api/llm", {
    method: "POST",
    headers: {
      Origin: "https://top.example.test",
      "X-Plan-Bridge-Code": "pair-test-code",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-6.2-sol",
      instructions: "x",
      input: [{ role: "user", content: "x" }],
      store: false,
      stream: true,
      reasoning: { effort: "low" },
    }),
  });

  assert.equal(r.status, 409);
  const body = await r.json();
  assert.equal(body.provider_call_performed, false);
  assert.equal(bridge.getCallCount(), 0);
  assert.equal(seen.filter((u) => u.endsWith("/v1/responses")).length, 0);
});

test("selected 6.2 exact model can complete one streamed call", async (t) => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.output_text.delta", delta: "ok" })}\n\n`));
      controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: "response.completed", response: { model: "gpt-6.2-sol", usage: { input_tokens: 2, output_tokens: 1 } } })}\n\n`));
      controller.close();
    },
  });

  const bridge = await start({
    model: "gpt-6.2-sol",
    fetchImpl: async (url) => {
      if (String(url).endsWith("/v1/models")) {
        return new Response(JSON.stringify({ models: [{ slug: "gpt-6.2-sol", visibility: "list" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (String(url).endsWith("/v1/responses")) {
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      throw new Error("unexpected endpoint");
    },
  });
  t.after(() => bridge.server.close());

  const r = await fetch(bridge.base + "/api/llm", {
    method: "POST",
    headers: {
      Origin: "https://top.example.test",
      "X-Plan-Bridge-Code": "pair-test-code",
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-6.2-sol",
      instructions: "x",
      input: [{ role: "user", content: "x" }],
      store: false,
      stream: true,
      reasoning: { effort: "low" },
    }),
  });

  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /gpt-6\.2-sol/);
  assert.match(text, /provider_call_performed.*true/);
  assert.equal(bridge.getCallCount(), 1);
  assert.equal(text.includes("super-secret"), false);
});

test("logs never include Authorization tokens or prompt bodies", async (t) => {
  const lines = [];
  const bridge = await start({ logger: (line) => lines.push(line) });
  t.after(() => bridge.server.close());

  await fetch(bridge.base + "/api/status", {
    headers: {
      Origin: "https://top.example.test",
      "X-Plan-Bridge-Code": "pair-test-code",
      Authorization: "Bearer should-never-log",
    },
  });

  const joined = lines.join("\n");
  assert.equal(joined.includes("should-never-log"), false);
  assert.equal(joined.includes("super-secret-access"), false);
});
