#!/usr/bin/env node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { LOOPBACK_HOST, resolveSelectedModel } from "./constants.js";
import { listenBridge } from "./server.js";
import { ensureAccessToken } from "./oauth.js";
import { checkExactModel } from "./openai.js";

const execFileAsync = promisify(execFile);
const command = process.argv[2] || "serve";

async function openBrowser(url) {
  const platform = process.platform;
  if (platform === "darwin") return execFileAsync("open", [url]);
  if (platform === "win32") return execFileAsync("cmd", ["/c", "start", "", url]);
  return execFileAsync("xdg-open", [url]);
}

async function main() {
  const selectedModel = resolveSelectedModel();

  if (command === "serve" || command === "login") {
    const bridge = await listenBridge({ model: selectedModel });
    const address = bridge.server.address();
    const localUrl = `http://${LOOPBACK_HOST}:${address.port}/`;
    process.stdout.write(`plan-local-bridge listening on ${LOOPBACK_HOST}:${address.port}\n`);
    process.stdout.write(`Selected exact model: ${bridge.config.model}\n`);
    process.stdout.write(`Pairing code: ${bridge.config.pairCode}\n`);
    process.stdout.write(`Local test page: ${localUrl}\n`);
    process.stdout.write(`Allowed remote Origin: ${bridge.config.allowedOrigin || "disabled (local UI only)"}\n`);
    process.stdout.write(`Inference call limit for this process: ${bridge.config.maxCalls}\n`);
    if (command === "login") {
      process.stdout.write("Open the local test page, enter the pairing code, and choose Continue with ChatGPT.\n");
      await openBrowser(localUrl).catch(() => {});
    }
    return;
  }

  if (command === "models") {
    const token = await ensureAccessToken();
    const gate = await checkExactModel(token, { model: selectedModel });
    process.stdout.write(`${selectedModel}: ${gate.exact ? "available" : "not available"}\n`);
    process.exitCode = gate.exact ? 0 : 2;
    return;
  }

  throw new Error(`unknown command: ${command}`);
}

main().catch((error) => {
  process.stderr.write(`plan-local-bridge: ${String(error.message).slice(0, 240)}\n`);
  process.exitCode = 1;
});
