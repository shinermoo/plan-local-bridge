import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeProtectedJson, getOrCreateHostId } from "../src/storage.js";

test("credential-like JSON is owner-only and atomic target is 0600", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-bridge-storage-"));
  const file = path.join(dir, "credentials.json");
  await writeProtectedJson(file, { access_token: "secret" });
  const stat = await fs.stat(file);
  assert.equal(stat.mode & 0o777, 0o600);
  const dirStat = await fs.stat(dir);
  // mkdtemp may begin at 0700; writeProtectedJson enforces containing dir to 0700.
  assert.equal(dirStat.mode & 0o077, 0);
});

test("host id is stable and UUID-based", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "plan-bridge-host-"));
  const a = await getOrCreateHostId(dir);
  const b = await getOrCreateHostId(dir);
  assert.equal(a, b);
  assert.match(a, /^urn:uuid:[0-9a-f-]{36}$/i);
});
