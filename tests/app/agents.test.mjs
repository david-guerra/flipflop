import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { connectAgent, halfAdder, makeFolder, testAgentCases, writeCircuit } from "../agent-cases.mjs";
import {
  drawnParts, drawnWires, expectIdentity, expectNewerVersion, highlightedWires, openSaved, pressSave, smallCircuit, writeDenseWorkspace,
} from "../browser/helpers.mjs";
import { connectToApp, forgetTheTestApp, openApp, program, rememberFolder, whileVisible } from "./helpers.mjs";

const websiteServer = fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url));

beforeEach(forgetTheTestApp);
after(forgetTheTestApp);

testAgentCases("the app's MCP server", {
  connect: async (t) => connectToApp(t, { home: await makeFolder(t) }),
  openFolder: async (t, folder) => ({
    client: await connectToApp(t, { home: await makeFolder(t), folder }),
    save: (name, contents, current) => writeCircuit(folder, name, contents, current?.id),
  }),
});

async function namesInFolder(client) {
  const listed = await client.callTool({ name: "list_circuits", arguments: {} });
  assert.ok(!listed.isError, JSON.stringify(listed));
  return listed.structuredContent.circuits.map(({ name }) => name);
}

test("the app and the website's MCP server describe themselves and the same six tools with the same words", { timeout: 15_000 }, async (t) => {
  async function describe(client) {
    const { tools } = await client.listTools();
    const { resources } = await client.listResources();
    const views = await Promise.all(resources.map(({ uri }) => client.readResource({ uri })));
    return { name: client.getServerVersion().name, instructions: client.getInstructions(), tools, resources, views };
  }
  const app = await describe(await connectToApp(t, { home: await makeFolder(t) }));
  const website = await describe(await connectAgent(t, process.execPath, [websiteServer], { FLIPFLOP_PAIRING_CODE: "any" }));
  assert.deepEqual(app.tools.map(({ name }) => name),
    ["simulate", "show_circuit", "list_circuits", "inspect_circuit", "replace_wire_driver", "test_circuit"]);
  assert.deepEqual(app, website);
});

test("an AI app always gets the folder the app opened last, and can simulate and show without one", { timeout: 15_000 }, async (t) => {
  const home = await makeFolder(t);
  const [first, second] = [await writeDenseWorkspace(t, { first: smallCircuit("first") }), await writeDenseWorkspace(t, { second: smallCircuit("second") })];
  const client = await connectToApp(t, { home });
  async function expectNoFolder(reason) {
    for (const [name, args] of [["list_circuits", {}], ["inspect_circuit", { id: smallCircuit("any").id }]]) {
      const refused = await client.callTool({ name, arguments: args });
      assert.equal(refused.isError, true);
      assert.equal(refused.content[0].text, reason);
    }
    for (const [name, args] of [["simulate", { input_sequence: [{}] }], ["show_circuit", {}]]) {
      const answer = await client.callTool({ name, arguments: { circuit: halfAdder, ...args } });
      assert.ok(!answer.isError, JSON.stringify(answer));
    }
  }

  await expectNoFolder("Choose a circuit folder in the Flipflop app first.");
  await rememberFolder(first, home);
  assert.deepEqual(await namesInFolder(client), ["first"]);
  await rememberFolder(second, home);
  assert.deepEqual(await namesInFolder(client), ["second"]);
  await rm(second, { recursive: true });
  await expectNoFolder(`The folder ${second} can’t be opened. Choose it again.`);
});

test("a folder named at the start is used instead of the one the app opened last", { timeout: 15_000 }, async (t) => {
  const home = await makeFolder(t);
  await rememberFolder(await writeDenseWorkspace(t, { last: smallCircuit("last") }), home);
  const folder = await writeDenseWorkspace(t, { named: smallCircuit("named") });
  assert.deepEqual(await namesInFolder(await connectToApp(t, { home, folder })), ["named"]);
});

test("the program ends when the AI app closes the connection", { timeout: 15_000 }, async (t) => {
  const server = spawn(program, ["mcp"], { env: { HOME: await makeFolder(t) }, stdio: ["pipe", "pipe", "inherit"] });
  t.after(() => server.kill("SIGKILL"));
  const closed = once(server, "close");
  const send = (message) => server.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  send({ id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "flipflop-test", version: "1.0.0" } } });
  const [answer] = await once(server.stdout, "data");
  assert.equal(JSON.parse(answer).id, 1);
  send({ method: "notifications/initialized" });
  server.stdin.end();
  assert.deepEqual(await closed, [0, null]);
});

test("the window and an AI app work on the same circuit, also after the window is closed", { timeout: 60_000 }, async (t) => {
  const circuit = smallCircuit("first");
  const { id } = circuit;
  for (const [index, extra] of ["extra1", "extra2", "extra3"].entries()) {
    circuit.netlist.components.push({ id: extra, type: "OUTPUT" });
    circuit.positions[extra] = { x: 360, y: 240 + 120 * index };
  }
  const folder = await writeDenseWorkspace(t, { first: circuit });
  await rememberFolder(folder);
  const window = await openApp(t);
  const client = await connectToApp(t);
  const inspect = async () => (await client.callTool({ name: "inspect_circuit", arguments: { id } })).structuredContent.circuit;
  const inFile = async () => JSON.parse(await readFile(join(folder, "first.json"), "utf8"));
  async function driveOutputFrom(component) {
    const from = { component, pin: "out" };
    const to = { component: "firstOut", pin: "in" };
    const { revision } = await inspect();
    const rewired = await client.callTool({ name: "replace_wire_driver", arguments: { id, base_revision: revision, from, to } });
    assert.ok(!rewired.isError, JSON.stringify(rewired));
    const saved = await inFile();
    assert.deepEqual(saved, rewired.structuredContent.circuit);
    assert.deepEqual(saved.netlist.wires, [{ from, to }]);
    return saved;
  }

  await openSaved(window.driver, id);
  const rest = await window.deletePart("extra1");
  assert.equal(await pressSave(window), "", "the window saves");
  const fromWindow = await inspect();
  assert.notEqual(fromWindow.revision, circuit.revision);
  assert.deepEqual(fromWindow.netlist.components.map((part) => part.id).sort(), rest.sort());

  const shownWires = ["firstSpare.out → firstOut.in"];
  const { netlist: { wires } } = await driveOutputFrom("firstSpare");
  await whileVisible(window, window.driver.wait(async () => (await drawnWires(window.driver)).join() === shownWires.join(), 5000,
    "the window shows the AI app's change by itself"));
  assert.deepEqual((await highlightedWires(window.driver)).map(({ wire, visibility }) => [wire, visibility]), [["firstOut.in", "visible"]]);
  await expectIdentity(window.find, "first", "Saved");
  await window.deletePart("extra2");
  assert.equal(await pressSave(window), "", "the window saves on top of the AI app's change");
  assert.deepEqual((await inFile()).netlist.wires, wires);

  const draft = await window.deletePart("extra3");
  const fromAgent = await driveOutputFrom("firstIn");
  await whileVisible(window, expectNewerVersion(window.driver, "first"));
  assert.deepEqual(await drawnParts(window.driver), draft);
  assert.deepEqual(await drawnWires(window.driver), shownWires);
  assert.match(await pressSave(window), /Save conflict\. first changed in the workspace\. Your draft is kept\./);
  assert.deepEqual(await inFile(), fromAgent);

  await window.quit();
  await driveOutputFrom("firstSpare");
});
