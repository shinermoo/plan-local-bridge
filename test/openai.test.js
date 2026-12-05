import test from "node:test";
import assert from "node:assert/strict";
import { buildPlanInferenceBody, checkExactModel, streamResponse } from "../src/openai.js";
import { resolveSelectedModel } from "../src/constants.js";

const base = (model = "gpt-5.6-sol") => ({
  model,
  instructions: "Private application instructions.",
  input: [{ role: "user", content: "One sentence only." }],
  store: false,
  stream: true,
  reasoning: { effort: "low" },
});

test("selected model allowlist keeps 5.6 default and permits explicit 6 and 6.2 only", () => {
  assert.equal(resolveSelectedModel("gpt-5.6-sol"), "gpt-5.6-sol");
  assert.equal(resolveSelectedModel("gpt-6-sol"), "gpt-6-sol");
  assert.equal(resolveSelectedModel("gpt-6.2-sol"), "gpt-6.2-sol");
  assert.throws(() => resolveSelectedModel("gpt-6.2"), /unsupported_exact_model/);
  assert.throws(() => resolveSelectedModel("gpt-6.2-astra"), /unsupported_exact_model/);
});

test("exact-model gate accepts only the selected visible exact slug", async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ models: [
    { slug: "gpt-5.6-sol", visibility: "list" },
    { slug: "gpt-6-sol", visibility: "list" },
    { slug: "gpt-6.2-sol", visibility: "list" },
  ]}), { status: 200, headers: { "content-type": "application/json" } });

  const five = await checkExactModel("token", { fetchImpl, model: "gpt-5.6-sol" });
  const six = await checkExactModel("token", { fetchImpl, model: "gpt-6-sol" });
  const sixTwo = await checkExactModel("token", { fetchImpl, model: "gpt-6.2-sol" });
  assert.equal(five.exact, true);
  assert.equal(six.exact, true);
  assert.equal(sixTwo.exact, true);

  const missing = await checkExactModel("token", {
    fetchImpl: async () => new Response(JSON.stringify({ models: [
      { slug: "gpt-6.2-sol", visibility: "list" },
    ]}), { status: 200, headers: { "content-type": "application/json" } }),
    model: "gpt-5.6-sol",
  });
  assert.equal(missing.exact, false);
});

test("inference body stays strict and binds to the selected exact model", () => {
  const five = buildPlanInferenceBody(base("gpt-5.6-sol"), { model: "gpt-5.6-sol" });
  const six = buildPlanInferenceBody(base("gpt-6.2-sol"), { model: "gpt-6.2-sol" });
  assert.equal(five.model, "gpt-5.6-sol");
  assert.equal(six.model, "gpt-6.2-sol");
  assert.deepEqual(Object.keys(six).sort(), ["input", "instructions", "model", "reasoning", "store", "stream"]);

  for (const forbidden of ["max_output_tokens", "previous_response_id", "tools", "temperature", "background", "conversation"]) {
    assert.equal(Object.hasOwn(six, forbidden), false);
  }

  assert.throws(
    () => buildPlanInferenceBody(base("gpt-5.6-sol"), { model: "gpt-6.2-sol" }),
    /exact_model_required:gpt-6.2-sol/
  );
  assert.throws(() => buildPlanInferenceBody({ ...base(), max_output_tokens: 128 }), /unsupported_field:max_output_tokens/);
  assert.throws(() => buildPlanInferenceBody({ ...base(), tools: [] }), /unsupported_field:tools/);
});

function sseResponse(frames) {
  const enc = new TextEncoder();
  const bytes = enc.encode(frames.join("\r\n\r\n") + "\r\n\r\n");
  return new Response(new ReadableStream({ start(c) { c.enqueue(bytes); c.close(); } }), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

test("SSE succeeds only after response.completed and exact returned model match", async () => {
  let posted;
  const deltas = [];
  const result = await streamResponse("token", base("gpt-6.2-sol"), {
    model: "gpt-6.2-sol",
    fetchImpl: async (_url, init) => {
      posted = JSON.parse(init.body);
      assert.equal(init.headers.authorization, "Bearer token");
      return sseResponse([
        `event: response.output_text.delta\r\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "hello " })}`,
        `event: response.output_text.delta\r\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "world" })}`,
        `event: response.completed\r\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", model: "gpt-6.2-sol" } })}`,
      ]);
    },
    onDelta: (d) => deltas.push(d),
  });

  assert.equal(result.text, "hello world");
  assert.equal(result.model, "gpt-6.2-sol");
  assert.deepEqual(deltas, ["hello ", "world"]);
  assert.deepEqual(posted, base("gpt-6.2-sol"));
});

test("SSE fails on returned model mismatch, failed/incomplete, or missing completed", async () => {
  await assert.rejects(() => streamResponse("token", base("gpt-6.2-sol"), {
    model: "gpt-6.2-sol",
    fetchImpl: async () => sseResponse([
      `data: ${JSON.stringify({ type: "response.completed", response: { model: "gpt-5.6-sol" } })}`,
    ]),
  }), /response_model_mismatch:gpt-5.6-sol/);

  await assert.rejects(() => streamResponse("token", base(), { fetchImpl: async () => sseResponse([
    `data: ${JSON.stringify({ type: "response.failed", response: { error: { code: "subscription_sharing_usage_limit_exceeded" } } })}`,
  ]) }), /response_terminal_failure/);

  await assert.rejects(() => streamResponse("token", base(), { fetchImpl: async () => sseResponse([
    `data: ${JSON.stringify({ type: "response.incomplete", response: {} })}`,
  ]) }), /response_terminal_failure/);

  await assert.rejects(() => streamResponse("token", base(), { fetchImpl: async () => sseResponse([
    `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "partial" })}`,
  ]) }), /without_response_completed/);
});
