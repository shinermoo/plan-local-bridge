import {
  DEFAULT_MODEL,
  OPENAI_MODELS,
  OPENAI_RESPONSES,
  UNSUPPORTED_FIELDS,
  resolveSelectedModel,
} from "./constants.js";

export function normalizeVisibleModels(data) {
  const source = Array.isArray(data?.models) ? data.models : [];
  return source
    .filter((m) => m && m.visibility === "list" && typeof m.slug === "string")
    .map((m) => ({ slug: m.slug, display_name: m.display_name || m.slug }));
}

export async function checkExactModel(accessToken, { fetchImpl = fetch, model = DEFAULT_MODEL } = {}) {
  const selectedModel = resolveSelectedModel(model);
  const response = await fetchImpl(OPENAI_MODELS, {
    headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`models_http_${response.status}:${data.error?.code || data.error || "unknown"}`);
  const visible = normalizeVisibleModels(data);
  return { exact: visible.some((item) => item.slug === selectedModel), model: selectedModel, visible };
}

export function buildPlanInferenceBody(input, { model = DEFAULT_MODEL } = {}) {
  const selectedModel = resolveSelectedModel(model);
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("invalid_payload");
  for (const key of UNSUPPORTED_FIELDS) {
    if (Object.hasOwn(input, key)) throw new Error(`unsupported_field:${key}`);
  }
  if (input.model !== selectedModel) throw new Error(`exact_model_required:${selectedModel}`);
  if (input.store !== false) throw new Error("store_false_required");
  if (input.stream !== true) throw new Error("stream_true_required");
  if (!Array.isArray(input.input)) throw new Error("input_array_required");
  if (typeof input.instructions !== "string" || !input.instructions.trim()) throw new Error("instructions_required");
  if (input.reasoning?.effort !== "low" || Object.keys(input.reasoning || {}).length !== 1) throw new Error("reasoning_low_required");
  return {
    model: selectedModel,
    instructions: input.instructions,
    input: input.input,
    store: false,
    stream: true,
    reasoning: { effort: "low" },
  };
}

export async function streamResponse(accessToken, body, { fetchImpl = fetch, onDelta = () => {}, model = DEFAULT_MODEL } = {}) {
  const selectedModel = resolveSelectedModel(model);
  const outbound = buildPlanInferenceBody(body, { model: selectedModel });
  const response = await fetchImpl(OPENAI_RESPONSES, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json",
      accept: "text/event-stream",
    },
    body: JSON.stringify(outbound),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`responses_http_${response.status}:${text.slice(0, 180)}`);
  }
  if (!response.body) throw new Error("responses_stream_missing");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let completed = null;
  let output = "";
  let terminalFailure = null;

  const consume = (event) => {
    const type = event?.type;
    if (type === "response.output_text.delta" && typeof event.delta === "string") {
      output += event.delta;
      onDelta(event.delta);
      return;
    }
    if (type === "response.completed") completed = event.response || {};
    else if (type === "response.failed" || type === "response.incomplete" || type === "error") terminalFailure = event;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    while (true) {
      const match = /\r?\n\r?\n/.exec(buffer);
      if (!match) break;
      const boundary = match.index;
      const frame = buffer.slice(0, boundary).replace(/\r/g, "");
      buffer = buffer.slice(boundary + match[0].length);
      const dataLines = frame.split("\n").filter((line) => line.startsWith("data:"));
      if (!dataLines.length) continue;
      const raw = dataLines.map((line) => line.slice(5).trimStart()).join("\n");
      if (!raw || raw === "[DONE]") continue;
      let event;
      try { event = JSON.parse(raw); } catch { throw new Error("responses_stream_invalid_json"); }
      consume(event);
      if (terminalFailure) break;
    }
    if (terminalFailure) break;
  }

  if (terminalFailure) {
    const code = terminalFailure?.response?.error?.code || terminalFailure?.error?.code || terminalFailure?.type || "response_failed";
    throw new Error(`response_terminal_failure:${code}`);
  }
  if (!completed) throw new Error("stream_ended_without_response_completed");
  const actualModel = completed.model || selectedModel;
  if (actualModel !== selectedModel) throw new Error(`response_model_mismatch:${actualModel}`);
  const usage = completed?.usage && typeof completed.usage === "object" ? {
    input_tokens: Number(completed.usage.input_tokens || 0),
    output_tokens: Number(completed.usage.output_tokens || 0),
  } : { input_tokens: 0, output_tokens: 0 };
  return { text: output, response: completed, model: actualModel, usage };
}
