import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export function defaultConfigDir() {
  return process.env.PLAN_BRIDGE_CONFIG_DIR || path.join(os.homedir(), ".config", "plan-local-bridge");
}

async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700).catch(() => {});
}

export async function writeProtectedJson(file, value) {
  const dir = path.dirname(file);
  await ensureDir(dir);
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await fs.chmod(tmp, 0o600);
  await fs.rename(tmp, file);
  await fs.chmod(file, 0o600);
}

export async function readJson(file) {
  try {
    const raw = await fs.readFile(file, "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

export async function removeFile(file) {
  await fs.rm(file, { force: true });
}

export function credentialPath(dir = defaultConfigDir()) {
  return path.join(dir, "credentials.json");
}

export function hostPath(dir = defaultConfigDir()) {
  return path.join(dir, "host.json");
}

export async function getOrCreateHostId(dir = defaultConfigDir()) {
  const file = hostPath(dir);
  const existing = await readJson(file);
  if (existing?.ext_agent_host_id?.startsWith("urn:uuid:")) return existing.ext_agent_host_id;
  const ext_agent_host_id = `urn:uuid:${crypto.randomUUID()}`;
  await writeProtectedJson(file, { version: 1, ext_agent_host_id });
  return ext_agent_host_id;
}

export async function saveCredentials(credentials, dir = defaultConfigDir()) {
  await writeProtectedJson(credentialPath(dir), credentials);
}

export async function loadCredentials(dir = defaultConfigDir()) {
  return readJson(credentialPath(dir));
}

export async function clearCredentials(dir = defaultConfigDir()) {
  await removeFile(credentialPath(dir));
}
