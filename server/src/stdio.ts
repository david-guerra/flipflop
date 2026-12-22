#!/usr/bin/env node
import { readFile } from "node:fs/promises";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { startCompanion } from "../../companion/companion";
import { createServer } from "./tools";

const view = new URL("./index.html", import.meta.url);

const [mode, workspace, ...extra] = process.argv.slice(2);
if (mode === "companion") {
  if (!workspace || extra.length || workspace === "--help") {
    console.error("Usage: logic-sim-on-steroids companion <circuit-workspace>");
    process.exitCode = workspace === "--help" && extra.length === 0 ? 0 : 1;
  } else {
    try {
      await startCompanion(workspace);
    } catch (error) {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  }
} else {
  const pairingCode = process.env.LOGIC_SIM_PAIRING_CODE?.trim();
  serveStdio(() => createServer(() => readFile(view, "utf8"), pairingCode));
}
