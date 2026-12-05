import test from "node:test";
import assert from "node:assert/strict";
import { buildPlanInferenceBody, checkExactModel, streamResponse } from "../src/openai.js";

const base = () => ({
  model: "gpt-5.6-sol",
  instructions: "Private application instructions.",
  input: [{ role: "user", content: "One sentence only." }],
  store: false,
  stream: true,
  reasoning: { effort: "low" },
});

test("exact-model gate accepts only visible exact slug", async () => {
  const yes = await checkExactModel("token", { fetchImpl: async () => new Response(JSON.stringify({ models: [
    { slug: "gpt-5.6", visibility: "list" },
    { slug: "gpt-5.6-sol", visibility: "list" },
  ]}), { status: 200, headers: { "content-type": "application/json" } }) });
  assert.equal(yes.exact, true);
  const no = await checkExactModel("token", { fetchImpl: async () => new Response(JSON.stringify({ models: [
    { slug: "gpt-5.6", visibility: "list" },
    { slug: "gpt-6.2-sol", visibility: "list" },
  ]}), { status: 200, headers: { "content-type": "application/json" } }) });
  assert.equal(no.exact, false);
});

test("inference body omits unsupported fields and has no fallback surface", () => {
  const built = buildPlanInferenceBody(base());
  assert.deepEqual(Object.keys(built).sort(), ["input", "instructions", "model", "reasoning", "store", "stream"]);
  assert.equal(built.model, "gpt-5.6-sol");
  for (const forbidden of ["max_output_tokens", "previous_response_id", "tools", "temperature", "background", "conversation"]) {
    assert.equal(Object.hasOwn(built, forbidden), false);
  }
  assert.throws(() => buildPlanInferenceBody({ ...base(), model: "gpt-6.2-sol" }), /exact_model_required/);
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

test("SSE succeeds only after response.completed and returns exact model", async () => {
  let posted;
  const deltas = [];
  const result = await streamResponse("token", base(), {
    fetchImpl: async (_url, init) => {
      posted = JSON.parse(init.body);
      assert.equal(init.headers.authorization, "Bearer token");
      return sseResponse([
        `event: response.output_text.delta\r\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "hello " })}`,
        `event: response.output_text.delta\r\ndata: ${JSON.stringify({ type: "response.output_text.delta", delta: "world" })}`,
        `event: response.completed\r\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", model: "gpt-5.6-sol" } })}`,
      ]);
    },
    onDelta: (d) => deltas.push(d),
  });
  assert.equal(result.text, "hello world");
  assert.equal(result.model, "gpt-5.6-sol");
  assert.deepEqual(deltas, ["hello ", "world"]);
  assert.deepEqual(posted, base());
});

test("SSE failed/incomplete and missing completed fail closed", async () => {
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
