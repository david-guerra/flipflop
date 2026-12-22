import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { companionPort } from "../scripts/companion-port.mjs";

export const companionUrl = `http://127.0.0.1:${companionPort}`;
const entry = fileURLToPath(new URL("../dist/stdio.mjs", import.meta.url));

export async function startCompanion(t, workspace) {
  return (await launchCompanion(t, workspace)).code;
}

export async function launchCompanion(t, workspace) {
  const child = spawn(process.execPath, [entry, "companion", workspace], { stdio: ["ignore", "pipe", "pipe"] });
  const closed = once(child, "close");
  const stop = async () => { child.kill(); await closed; };
  t.after(stop);
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    if (line.startsWith("Pairing code: ")) return { code: line.slice("Pairing code: ".length), stop };
  }
  assert.fail(`the companion did not provide a pairing code: ${stderr}`);
}
