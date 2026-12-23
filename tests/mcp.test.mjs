import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { companionPort } from "../scripts/companion-port.mjs";
import { connectAgent, testAgentCases } from "./agent-cases.mjs";
import { companionUrl, startCompanion } from "./companion-process.mjs";

const bundledEntry = fileURLToPath(new URL("../dist/stdio.mjs", import.meta.url));
const entry = process.env.FLIPFLOP_ENTRY ? resolve(process.env.FLIPFLOP_ENTRY) : bundledEntry;
const connect = (t, code) => connectAgent(t, process.execPath, [entry], code && { FLIPFLOP_PAIRING_CODE: code });

testAgentCases("the website's MCP server", {
  connect: (t) => connect(t),
  async openFolder(t, folder) {
    const code = await startCompanion(t, folder);
    async function save(name, { version, netlist, positions }, current) {
      const saved = await fetch(`${companionUrl}/circuits${current ? `/${current.id}` : ""}`, {
        method: current ? "PUT" : "POST",
        headers: { authorization: `Bearer ${code}`, "content-type": "application/json" },
        body: JSON.stringify({ ...(current ? { baseRevision: current.revision } : { name }), netlist, positions }),
      });
      assert.equal(saved.status, current ? 200 : 201, await saved.clone().text());
      const { circuit } = await saved.json();
      assert.equal(circuit.version, version);
      return circuit;
    }
    return { client: await connect(t, code), save };
  },
});

test("without a pairing code the website's MCP server offers only simulate and show_circuit", { timeout: 15_000 }, async (t) => {
  const { tools } = await (await connect(t)).listTools();
  assert.deepEqual(tools.map((tool) => tool.name).sort(), ["show_circuit", "simulate"]);
});

test("list_circuits works with an older companion that cannot report files left out", { timeout: 15_000 }, async (t) => {
  const circuits = [{ id: randomUUID(), name: "half-adder", revision: randomUUID() }];
  const companion = createServer((request, response) => {
    const known = request.url === "/circuits";
    response.writeHead(known ? 200 : 404, { "content-type": "application/json; charset=utf-8" });
    response.end(JSON.stringify(known ? circuits : { error: "The companion route was not found." }));
  });
  await new Promise((resolve, reject) => {
    companion.once("error", reject);
    companion.listen(companionPort, "127.0.0.1", resolve);
  });
  t.after(() => new Promise((resolve) => {
    companion.close(resolve);
    companion.closeAllConnections();
  }));
  const client = await connect(t, "older-companion-code");
  const listed = await client.callTool({ name: "list_circuits", arguments: {} });
  assert.ok(!listed.isError, JSON.stringify(listed));
  assert.deepEqual(listed.structuredContent, { circuits });
});
