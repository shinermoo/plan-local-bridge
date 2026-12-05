import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_MODEL,
  DEFAULT_PORT,
  LOOPBACK_HOST,
  MAX_REQUEST_BYTES,
  PAIR_HEADER,
  resolveSelectedModel,
} from "./constants.js";
import { beginAuthorization, ensureAccessToken, exchangeAuthorizationCode } from "./oauth.js";
import { buildPlanInferenceBody, checkExactModel, streamResponse } from "./openai.js";
import { loadCredentials } from "./storage.js";
import { corsHeaders, exactOriginAllowed, makePairCode, safeEqual, safeLog } from "./security.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, "../public");

function json(res, status, body, extra = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...extra });
  res.end(payload);
}

async function readJson(req) {
  const type = String(req.headers["content-type"] || "").split(";", 1)[0].trim().toLowerCase();
  if (type !== "application/json") throw Object.assign(new Error("application_json_required"), { status: 415 });
  let bytes = 0;
  const parts = [];
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > MAX_REQUEST_BYTES) throw Object.assign(new Error("request_too_large"), { status: 413 });
    parts.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(parts).toString("utf8") || "{}"); }
  catch { throw Object.assign(new Error("invalid_json"), { status: 400 }); }
}

function isLocalUiRequest(req) {
  const origin = req.headers.origin;
  return !origin || origin === `http://${LOOPBACK_HOST}:${req.socket.localPort}`;
}

function browserGuard(req, config) {
  const origin = String(req.headers.origin || "");
  if (!origin || !exactOriginAllowed(origin, config.allowedOrigin)) return { ok: false, status: 403, error: "origin_not_allowed" };
  if (!safeEqual(req.headers[PAIR_HEADER], config.pairCode)) return { ok: false, status: 403, error: "pair_code_required" };
  return { ok: true, origin };
}

export function createBridgeServer(options = {}) {
  const config = {
    allowedOrigin: options.allowedOrigin || process.env.PLAN_BRIDGE_ALLOWED_ORIGIN || "",
    pairCode: options.pairCode || makePairCode(),
    configDir: options.configDir,
    model: resolveSelectedModel(options.model || process.env.PLAN_BRIDGE_MODEL || DEFAULT_MODEL),
    maxCalls: Number.isInteger(options.maxCalls) ? options.maxCalls : Math.max(0, Number(process.env.PLAN_BRIDGE_MAX_CALLS || 1)),
    fetchImpl: options.fetchImpl || fetch,
    jwks: options.jwks || null,
    logger: options.logger || ((line) => process.stderr.write(line + "\n")),
  };
  let calls = 0;
  let pendingOAuth = null;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${LOOPBACK_HOST}`);
    const origin = String(req.headers.origin || "");
    safeLog(config.logger, "request", { method: req.method, path: url.pathname, origin, model: config.model });

    if (req.method === "OPTIONS") {
      const wantsPna = String(req.headers["access-control-request-private-network"] || "").toLowerCase() === "true";
      if (!exactOriginAllowed(origin, config.allowedOrigin)) return json(res, 403, { ok: false, error: "origin_not_allowed" });
      res.writeHead(204, corsHeaders(origin, config.allowedOrigin, { privateNetwork: wantsPna }));
      return res.end();
    }

    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const html = await fs.readFile(path.join(publicDir, "index.html"), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      return res.end(html);
    }

    if (req.method === "GET" && url.pathname === "/auth/callback") {
      try {
        if (!pendingOAuth) throw new Error("oauth_attempt_not_found");
        const state = url.searchParams.get("state");
        if (!safeEqual(state, pendingOAuth.state)) throw new Error("oauth_state_mismatch");
        if (url.searchParams.get("error")) throw new Error(`oauth_${url.searchParams.get("error")}`);
        const code = url.searchParams.get("code");
        const callbackClientId = url.searchParams.get("client_id");
        const issuedClientId = pendingOAuth.requestedClientId === "dynamic_agent_client" ? callbackClientId : pendingOAuth.requestedClientId;
        const info = await exchangeAuthorizationCode({
          code,
          issuedClientId,
          pending: pendingOAuth,
          fetchImpl: config.fetchImpl,
          jwks: config.jwks,
          configDir: config.configDir,
        });
        pendingOAuth = null;
        res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
        return res.end(`<main style="font-family:system-ui;max-width:46rem;margin:4rem auto"><h1>Sign in complete</h1><p>ChatGPT plan permission was validated for ${escapeHtml(info.email || "the selected account")}.</p><p>You may close this tab and return to plan-local-bridge.</p></main>`);
      } catch (error) {
        pendingOAuth = null;
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
        return res.end(`Sign in failed: ${String(error.message).slice(0, 180)}`);
      }
    }

    const localUi = isLocalUiRequest(req);
    let guard = null;
    if (!localUi) {
      guard = browserGuard(req, config);
      if (!guard.ok) return json(res, guard.status, { ok: false, error: guard.error });
    } else if (!safeEqual(req.headers[PAIR_HEADER], config.pairCode)) {
      return json(res, 403, { ok: false, error: "pair_code_required" });
    }
    const cors = !localUi ? corsHeaders(guard.origin, config.allowedOrigin) : {};

    try {
      if (req.method === "GET" && url.pathname === "/api/status") {
        const creds = await loadCredentials(config.configDir);
        return json(res, 200, {
          ok: true,
          signed_in: Boolean(creds),
          exact_model: config.model,
          calls_used: calls,
          max_calls: config.maxCalls,
          loopback_only: true,
          token_exposed: false,
        }, cors);
      }

      if (req.method === "POST" && url.pathname === "/auth/start") {
        const callbackUri = `http://${LOOPBACK_HOST}:${server.address().port}/auth/callback`;
        const attempt = await beginAuthorization({ callbackUri, configDir: config.configDir });
        pendingOAuth = attempt.pending;
        return json(res, 200, { ok: true, authorization_url: attempt.authorizationUrl }, cors);
      }

      if (req.method === "GET" && url.pathname === "/api/models") {
        const token = await ensureAccessToken({ fetchImpl: config.fetchImpl, configDir: config.configDir, jwks: config.jwks });
        const result = await checkExactModel(token, { fetchImpl: config.fetchImpl, model: config.model });
        return json(res, 200, { ok: true, exact_model: config.model, exact_model_available: result.exact }, cors);
      }

      if (req.method === "POST" && url.pathname === "/api/llm") {
        if (config.maxCalls >= 0 && calls >= config.maxCalls) {
          return json(res, 429, { ok: false, error: "local_call_limit_reached", provider_call_performed: false }, cors);
        }

        const body = await readJson(req);
        try {
          buildPlanInferenceBody(body, { model: config.model });
        } catch (error) {
          return json(res, 400, { ok: false, error: String(error.message).slice(0, 180), provider_call_performed: false }, cors);
        }

        const token = await ensureAccessToken({ fetchImpl: config.fetchImpl, configDir: config.configDir, jwks: config.jwks });
        const modelGate = await checkExactModel(token, { fetchImpl: config.fetchImpl, model: config.model });
        if (!modelGate.exact) {
          return json(res, 409, { ok: false, error: "exact_model_not_available", model: config.model, provider_call_performed: false }, cors);
        }

        calls += 1;
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive",
          "x-content-type-options": "nosniff",
          ...cors,
        });

        let terminalSent = false;
        try {
          const result = await streamResponse(token, body, {
            fetchImpl: config.fetchImpl,
            model: config.model,
            onDelta(delta) {
              res.write(`event: delta\ndata: ${JSON.stringify({ text: delta })}\n\n`);
            },
          });
          terminalSent = true;
          res.write(`event: completed\ndata: ${JSON.stringify({ ok: true, model: result.model, completed: true, usage: result.usage, provider_call_performed: true })}\n\n`);
          return res.end();
        } catch (error) {
          if (!terminalSent) {
            res.write(`event: error\ndata: ${JSON.stringify({ ok: false, error: String(error.message).slice(0, 180), provider_call_performed: true })}\n\n`);
          }
          return res.end();
        }
      }

      return json(res, 404, { ok: false, error: "not_found" }, cors);
    } catch (error) {
      safeLog(config.logger, "request_error", { path: url.pathname, error: error?.message || "unknown" });
      return json(res, Number(error?.status) || 500, { ok: false, error: String(error?.message || "bridge_error").slice(0, 180) }, cors);
    }
  });

  return { server, config, getCallCount: () => calls };
}

export async function listenBridge(options = {}) {
  const port = Number(options.port ?? process.env.PLAN_BRIDGE_PORT ?? DEFAULT_PORT);
  const bridge = createBridgeServer(options);
  await new Promise((resolve, reject) => {
    bridge.server.once("error", reject);
    bridge.server.listen(port, LOOPBACK_HOST, resolve);
  });
  return bridge;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
