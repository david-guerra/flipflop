import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { copyFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";

export async function connectAgent(t, command, args, env) {
  const client = new Client({ name: "flipflop-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command, args, env, cwd: tmpdir() }));
  return client;
}

export async function makeFolder(t) {
  const folder = await mkdtemp(join(tmpdir(), "flipflop-mcp-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

export async function writeCircuit(folder, name, contents, id = randomUUID()) {
  const circuit = { id, revision: randomUUID(), ...contents };
  await writeFile(join(folder, `${name}.json`), JSON.stringify(circuit));
  return circuit;
}

const wires = (...links) => links.map(([source, output, target, input]) => ({
  from: { component: source, pin: output }, to: { component: target, pin: input },
}));

const drawn = (version, components, wires) => ({
  version,
  netlist: { components, wires },
  positions: Object.fromEntries(components.map(({ id }, index) => [id, { x: index * 100, y: 80 }])),
});

export const halfAdder = {
  components: [
    { id: "A", type: "INPUT", initial: 0 },
    { id: "B", type: "INPUT", initial: 0 },
    { id: "xor", type: "XOR" },
    { id: "and", type: "AND" },
    { id: "Sum", type: "OUTPUT" },
    { id: "Carry", type: "OUTPUT" },
  ],
  wires: wires(
    ["A", "out", "xor", "a"], ["B", "out", "xor", "b"],
    ["A", "out", "and", "a"], ["B", "out", "and", "b"],
    ["xor", "out", "Sum", "in"], ["and", "out", "Carry", "in"],
  ),
};

async function expectInstructionsToNameEveryTool(client) {
  const listed = (await client.listTools()).tools.map(({ name }) => name);
  const named = client.getInstructions().match(/\w+/g).filter((word) => word.includes("_") || listed.includes(word));
  assert.deepEqual([...new Set(named)].sort(), listed.sort(), "the instructions name the tools the server lists, and no other");
}

export function testAgentCases(server, { connect, openFolder }) {
  test(`${server} simulates and shows a half adder`, { timeout: 15_000 }, async (t) => {
    const client = await connect(t);
    assert.equal(client.getServerVersion().name, "flipflop");
    await expectInstructionsToNameEveryTool(client);
    const { tools } = await client.listTools();
    const show = tools.find((tool) => tool.name === "show_circuit");
    const uri = show._meta.ui.resourceUri;
    assert.equal(uri, "ui://flipflop/index.html");
    assert.ok(show.inputSchema.properties.circuit.properties.wires);

    const sim = await client.callTool({
      name: "simulate",
      arguments: {
        circuit: halfAdder,
        input_sequence: [{}, { B: 1 }, { A: 1, B: 0 }, { B: 1 }, { A: "X" }],
      },
    });
    assert.ok(!sim.isError, JSON.stringify(sim));
    assert.deepEqual(sim.structuredContent.trace, [
      { step: 0, outputs: { Sum: 0, Carry: 0 } },
      { step: 1, outputs: { Sum: 1, Carry: 0 } },
      { step: 2, outputs: { Sum: 1, Carry: 0 } },
      { step: 3, outputs: { Sum: 0, Carry: 1 } },
      { step: 4, outputs: { Sum: "X", Carry: "X" } },
    ]);
    assert.deepEqual(JSON.parse(sim.content[0].text), sim.structuredContent);

    const shown = await client.callTool({
      name: "show_circuit", arguments: { circuit: halfAdder },
    });
    assert.ok(!shown.isError, JSON.stringify(shown));
    assert.deepEqual(shown.structuredContent.circuit, halfAdder);
    assert.deepEqual(shown.structuredContent.initial, {
      outputs: { Sum: 0, Carry: 0 }, signals: { A: 0, B: 0, xor: 0, and: 0, Sum: 0, Carry: 0 },
    });
    assert.equal(shown.content[0].text, "Circuit with 6 components and 6 wires. Initial outputs: Carry = 0, Sum = 0.");

    const input = { id: "A", type: "INPUT" };
    const unknown = { components: [input, { id: "Q", type: "OUTPUT" }], wires: wires(["A", "out", "Q", "in"]) };
    for (const [circuit, summary] of [[unknown, /Q = X\.$/], [{ components: [input], wires: [] }, /no OUTPUT components\.$/]]) {
      const { content } = await client.callTool({ name: "show_circuit", arguments: { circuit } });
      assert.match(content[0].text, summary);
    }

    const invalid = await client.callTool({
      name: "show_circuit",
      arguments: { circuit: { ...halfAdder, wires: [...halfAdder.wires, halfAdder.wires[0]] } },
    });
    assert.equal(invalid.isError, true);
    assert.match(invalid.content[0].text, /multiple drivers for xor\.a/);

    const invalidInput = await client.callTool({
      name: "simulate",
      arguments: { circuit: halfAdder, input_sequence: [{}, { Sum: 1 }] },
    });
    assert.equal(invalidInput.isError, true);
    assert.match(invalidInput.content[0].text, /input_sequence\[1\].*not an INPUT/);

    const invalidShape = await client.callTool({
      name: "show_circuit", arguments: { circuit: { components: [], wires: [] } },
    });
    assert.equal(invalidShape.isError, true);
    assert.match(invalidShape.content[0].text, /components/);

    const { contents: [view] } = await client.readResource({ uri });
    assert.equal(view.mimeType, "text/html;profile=mcp-app");
    assert.match(view.text, /<svg[\s>]/);
    assert.match(view.text, /data:application\/wasm;base64,AGFzbQ/);
    assert.doesNotMatch(view.text, /<script[^>]+src=/);
    assert.doesNotMatch(view.text, /__reactFiber|react\.(transitional\.)?element/, "the viewer carries no React");
  });

  test(`${server} answers an unknown tool or resource with a protocol error`, { timeout: 15_000 }, async (t) => {
    const client = await connect(t);
    await assert.rejects(client.callTool({ name: "delete_circuit", arguments: {} }), /Tool delete_circuit not found/);
    await assert.rejects(client.readResource({ uri: "ui://flipflop/other.html" }), /Resource not found: ui:\/\/flipflop\/other\.html/);
  });

  test(`${server} simulates a flat sheet at the component limit with every input set`, { timeout: 15_000 }, async (t) => {
    const client = await connect(t);
    const inputs = Array.from({ length: 255 }, (_, index) => ({ id: `In${index}`, type: "INPUT" }));
    const circuit = {
      components: [...inputs, { id: "Last", type: "OUTPUT" }],
      wires: wires(["In254", "out", "Last", "in"]),
    };
    const input_sequence = [Object.fromEntries(inputs.map(({ id }) => [id, 1]))];
    const result = await client.callTool({ name: "simulate", arguments: { circuit, input_sequence } });
    assert.deepEqual(result.structuredContent?.trace, [{ step: 0, outputs: { Last: 1 } }], JSON.stringify(result));

    const { tools } = await client.listTools();
    for (const name of ["simulate", "show_circuit"]) {
      const { inputSchema } = tools.find((tool) => tool.name === name);
      assert.equal(inputSchema.properties.circuit.properties.components.maxItems, 256);
      assert.equal(inputSchema.properties.circuit.properties.wires.maxItems, 512);
    }
  });

  test(`${server} lists, inspects, tests, and rewires a saved circuit after its file is renamed`, { timeout: 15_000 }, async (t) => {
    const folder = await makeFolder(t);
    const { client, save } = await openFolder(t, folder);
    await expectInstructionsToNameEveryTool(client);
    const circuit = await save("half-adder", drawn(1, halfAdder.components, halfAdder.wires));
    const { id, revision } = circuit;

    const listed = await client.callTool({ name: "list_circuits", arguments: {} });
    assert.ok(!listed.isError, JSON.stringify(listed));
    assert.deepEqual(listed.structuredContent, { circuits: [{ id, revision, name: "half-adder" }] });

    await rename(join(folder, "half-adder.json"), join(folder, "renamed.json"));
    const inspect = () => client.callTool({ name: "inspect_circuit", arguments: { id } });
    const inspected = await inspect();
    assert.ok(!inspected.isError, JSON.stringify(inspected));
    assert.deepEqual(inspected.structuredContent, { name: "renamed", circuit });

    const input_sequence = [{}, { B: 1 }, { A: 1, B: 0 }, { B: 1 }];
    const expected_outputs = [{ Sum: 0, Carry: 0 }, { Sum: 1, Carry: 0 }, { Sum: 1, Carry: 0 }, { Sum: 0, Carry: 1 }];
    const testCircuit = (expectations) => client.callTool({
      name: "test_circuit", arguments: { id, input_sequence, expected_outputs: expectations },
    });
    const passed = await testCircuit(expected_outputs);
    assert.ok(!passed.isError, JSON.stringify(passed));
    assert.deepEqual(passed.structuredContent, {
      id, revision, passed: true, failed_steps: [],
      trace: expected_outputs.map((expected, step) => ({ step, actual: expected, expected, passed: true })),
    });

    const wrong = { Carry: 1 };
    const failed = await testCircuit([expected_outputs[0], wrong, ...expected_outputs.slice(2)]);
    assert.ok(!failed.isError, JSON.stringify(failed));
    assert.deepEqual(failed.structuredContent, {
      id, revision, passed: false, failed_steps: [1],
      trace: passed.structuredContent.trace.with(1, { step: 1, actual: { Sum: 1, Carry: 0 }, expected: wrong, passed: false }),
    });
    assert.deepEqual(JSON.parse(failed.content[0].text), failed.structuredContent);

    const short = await testCircuit(expected_outputs.slice(0, 3));
    assert.equal(short.isError, true);
    assert.match(short.content[0].text, /one.*per input step/i);
    const unknownOutput = await testCircuit([{ A: 0 }, ...expected_outputs.slice(1)]);
    assert.equal(unknownOutput.isError, true);
    assert.match(unknownOutput.content[0].text, /expected_outputs\[0\].*A.*not an OUTPUT/);
    assert.deepEqual((await inspect()).structuredContent, inspected.structuredContent);

    const carryEdit = (component, base_revision) => ({
      id, base_revision, from: { component, pin: "out" }, to: { component: "Carry", pin: "in" },
    });
    const rewire = (args) => client.callTool({ name: "replace_wire_driver", arguments: args });
    const undrivenPin = { component: "Carry", pin: "out" };
    for (const [edit, problem] of [
      [carryEdit("Sum", revision), /invalid output pin Sum\.out/],
      [{ ...carryEdit("xor", revision), to: undrivenPin }, /No wire drives Carry\.out/],
    ]) {
      const refused = await rewire(edit);
      assert.equal(refused.isError, true);
      assert.match(refused.content[0].text, problem);
    }
    assert.deepEqual((await inspect()).structuredContent, inspected.structuredContent);

    const rewired = await rewire(carryEdit("xor", inspected.structuredContent.circuit.revision));
    assert.ok(!rewired.isError, JSON.stringify(rewired));
    const edited = rewired.structuredContent.circuit;
    assert.notEqual(edited.revision, revision);
    assert.deepEqual(edited, {
      ...circuit,
      revision: edited.revision,
      netlist: { ...halfAdder, wires: halfAdder.wires.with(5, {
        from: { component: "xor", pin: "out" }, to: { component: "Carry", pin: "in" },
      }) },
    });

    const rewiredTest = await testCircuit(expected_outputs);
    assert.ok(!rewiredTest.isError, JSON.stringify(rewiredTest));
    assert.equal(rewiredTest.structuredContent.revision, edited.revision);
    assert.deepEqual(rewiredTest.structuredContent.failed_steps, [1, 2, 3]);
    assert.deepEqual(rewiredTest.structuredContent.trace[1], {
      step: 1, actual: { Sum: 1, Carry: 1 }, expected: { Sum: 1, Carry: 0 }, passed: false,
    });

    const staleEdit = carryEdit("and", revision);
    const conflict = await rewire(staleEdit);
    assert.equal(conflict.isError, true);
    assert.deepEqual(conflict.structuredContent, {
      code: "save_conflict",
      error: "Save conflict. Inspect the current saved revision before retrying the edit.",
      current_revision: edited.revision,
      rejected_edit: staleEdit,
    });
    assert.deepEqual(JSON.parse(conflict.content[0].text), conflict.structuredContent);
    const staleEditOfNoWire = await rewire({ ...staleEdit, to: undrivenPin });
    assert.equal(staleEditOfNoWire.structuredContent?.code, "save_conflict", JSON.stringify(staleEditOfNoWire));
    const reviewed = await inspect();
    assert.deepEqual(reviewed.structuredContent, rewired.structuredContent);

    const restored = await rewire({ ...conflict.structuredContent.rejected_edit, base_revision: reviewed.structuredContent.circuit.revision });
    assert.ok(!restored.isError, JSON.stringify(restored));
    const restoredRevision = restored.structuredContent.circuit.revision;
    assert.notEqual(restoredRevision, edited.revision);
    assert.deepEqual(restored.structuredContent, { name: "renamed", circuit: { ...circuit, revision: restoredRevision } });
    const restoredTest = await testCircuit(expected_outputs);
    assert.ok(!restoredTest.isError, JSON.stringify(restoredTest));
    assert.deepEqual(restoredTest.structuredContent, { ...passed.structuredContent, revision: restoredRevision });

    const competingEdits = [carryEdit("xor", restoredRevision), carryEdit("A", restoredRevision)];
    const replies = await Promise.all(competingEdits.map(rewire));
    const winner = replies.find((reply) => !reply.isError);
    const loser = replies.findIndex((reply) => reply.isError);
    assert.ok(winner && loser !== -1, JSON.stringify(replies));
    assert.equal(replies[loser].structuredContent.code, "save_conflict");
    assert.equal(replies[loser].structuredContent.current_revision, winner.structuredContent.circuit.revision);
    assert.deepEqual(replies[loser].structuredContent.rejected_edit, competingEdits[loser]);
    assert.deepEqual((await inspect()).structuredContent, winner.structuredContent);
  });

  test(`${server} names the files left out beside the saved circuits`, { timeout: 15_000 }, async (t) => {
    const folder = await makeFolder(t);
    const write = async (name) => {
      const { id, revision } = await writeCircuit(folder, name, drawn(1, [{ id: "A", type: "INPUT" }], []));
      return { id, name, revision };
    };
    const good = await write("good");
    const twin = await write("twin");
    await copyFile(join(folder, "twin.json"), join(folder, "twin copy.json"));
    await writeFile(join(folder, "torn.json"), "{");
    const { client } = await openFolder(t, folder);
    const list = () => client.callTool({ name: "list_circuits", arguments: {} });

    const listed = await list();
    assert.ok(!listed.isError, JSON.stringify(listed));
    const files = listed.structuredContent.left_out_files;
    assert.deepEqual(listed.structuredContent, { circuits: [good], left_out_files: files });
    assert.deepEqual(files?.map(({ file }) => file), ["torn.json", "twin copy.json", "twin.json"]);
    for (const [index, meaning] of [/damaged/i, /same circuit as .*twin\.json/i, /same circuit as .*twin copy\.json/i].entries()) {
      assert.match(files[index].reason, meaning);
    }
    assert.deepEqual(JSON.parse(listed.content[0].text), listed.structuredContent);
    const inspected = await client.callTool({ name: "inspect_circuit", arguments: { id: twin.id } });
    assert.equal(inspected.isError, true);
    assert.match(inspected.content[0].text, /twin( copy)?\.json[\s\S]*same circuit as/i);

    await rm(join(folder, "twin copy.json"));
    await rm(join(folder, "torn.json"));
    const repaired = await list();
    assert.deepEqual(repaired.structuredContent, { circuits: [good, twin] });
    assert.deepEqual(JSON.parse(repaired.content[0].text), repaired.structuredContent);
  });

  test(`${server} tests a linked circuit using the current saved child revision`, { timeout: 15_000 }, async (t) => {
    const folder = await makeFolder(t);
    const { client, save } = await openFolder(t, folder);
    const child = await save("half-adder", drawn(1, halfAdder.components, halfAdder.wires));
    const parent = await save("parent", drawn(2, [
      { id: "A", type: "INPUT" }, { id: "B", type: "INPUT" },
      { id: "adder", type: "SUBCIRCUIT", circuitId: child.id }, { id: "Result", type: "OUTPUT" },
    ], wires(["A", "out", "adder", "A"], ["B", "out", "adder", "B"], ["adder", "Sum", "Result", "in"])));

    const inspect = () => client.callTool({ name: "inspect_circuit", arguments: { id: parent.id } });
    assert.deepEqual((await inspect()).structuredContent, { name: "parent", circuit: parent });
    const run = (expected) => client.callTool({ name: "test_circuit", arguments: {
      id: parent.id, input_sequence: [{ A: 1, B: 1 }], expected_outputs: [{ Result: expected }],
    } });
    async function expectTrace(revision, result) {
      const reply = await run(result);
      assert.ok(!reply.isError, JSON.stringify(reply));
      assert.deepEqual(reply.structuredContent, {
        id: parent.id, revision: parent.revision, dependency_revisions: { [child.id]: revision },
        passed: true, failed_steps: [], trace: [{ step: 0, actual: { Result: result }, expected: { Result: result }, passed: true }],
      });
    }
    await expectTrace(child.revision, 0);
    const edited = await save("half-adder", drawn(1, halfAdder.components, halfAdder.wires.map((wire) =>
      wire.to.component === "Sum" ? { ...wire, from: { component: "and", pin: "out" } } : wire)), child);
    assert.notEqual(edited.revision, child.revision);
    await expectTrace(edited.revision, 1);

    const from = { component: "adder", pin: "Carry" };
    const to = { component: "Result", pin: "in" };
    const rewired = await client.callTool({ name: "replace_wire_driver", arguments: {
      id: parent.id, base_revision: parent.revision, from, to,
    } });
    assert.ok(!rewired.isError, JSON.stringify(rewired));
    assert.notEqual(rewired.structuredContent.circuit.revision, parent.revision);
    const resultWire = rewired.structuredContent.circuit.netlist.wires.find(({ to }) => to.component === "Result");
    assert.deepEqual(resultWire, { from, to });

    const childPath = join(folder, "half-adder.json");
    await writeFile(childPath, JSON.stringify({
      ...edited, version: 2,
      netlist: { ...edited.netlist, components: [...edited.netlist.components,
        { id: "recursive", type: "SUBCIRCUIT", circuitId: parent.id }] },
      positions: { ...edited.positions, recursive: { x: 100, y: 240 } },
    }));
    const recursive = await run(1);
    assert.equal(recursive.isError, true);
    assert.match(recursive.content[0].text, /recursive subcircuit reference.*adder\/recursive/);

    await rm(childPath);
    const unavailable = await run(1);
    assert.equal(unavailable.isError, true);
    assert.match(unavailable.content[0].text, /missing saved circuit.*for subcircuit adder/);
    assert.deepEqual((await inspect()).structuredContent, rewired.structuredContent);
  });

  test(`${server} tests a flip-flop circuit alone and placed twice, and rewires a clock pin of a placement`, { timeout: 15_000 }, async (t) => {
    const folder = await makeFolder(t);
    const part = await writeCircuit(folder, "t-flip-flop", drawn(1, [
      { id: "T", type: "INPUT", initial: 0 }, { id: "Clock", type: "CLOCK" }, { id: "Flip", type: "XOR" },
      { id: "Bit", type: "DFF", initial: 0 }, { id: "Q", type: "OUTPUT" },
    ], wires(["T", "out", "Flip", "a"], ["Bit", "q", "Flip", "b"], ["Flip", "out", "Bit", "d"], ["Clock", "out", "Bit", "clk"], ["Bit", "q", "Q", "in"])));
    const parent = await writeCircuit(folder, "two-bits", drawn(2, [
      { id: "Count", type: "INPUT", initial: 0 }, { id: "Clock", type: "CLOCK" },
      { id: "Bit0", type: "SUBCIRCUIT", circuitId: part.id }, { id: "Bit1", type: "SUBCIRCUIT", circuitId: part.id },
      { id: "Q0", type: "OUTPUT" }, { id: "Q1", type: "OUTPUT" },
    ], wires(["Count", "out", "Bit0", "T"], ["Count", "out", "Bit1", "T"], ["Clock", "out", "Bit0", "Clock"], ["Clock", "out", "Bit1", "Clock"],
      ["Bit0", "Q", "Q0", "in"], ["Bit1", "Q", "Q1", "in"])));
    const { client } = await openFolder(t, folder);
    async function expectOutputs(id, input, expected, revisions) {
      const result = await client.callTool({ name: "test_circuit", arguments: {
        id, input_sequence: expected.map((_, step) => step === 0 ? input : {}), expected_outputs: expected,
      } });
      assert.ok(!result.isError, JSON.stringify(result));
      const { trace, ...report } = result.structuredContent;
      assert.deepEqual(trace.map(({ actual }) => actual), expected);
      assert.deepEqual(report, { id, ...revisions, passed: true, failed_steps: [] });
    }
    const bits = (...steps) => steps.map(([Q1, Q0]) => ({ Q0, Q1 }));

    await expectOutputs(part.id, { T: 1 }, [{ Q: 1 }, { Q: 1 }, { Q: 0 }, { Q: 0 }, { Q: 1 }], { revision: part.revision });
    const dependency_revisions = { [part.id]: part.revision };
    await expectOutputs(parent.id, { Count: 1 }, bits([1, 1], [1, 1], [0, 0], [0, 0], [1, 1]), { revision: parent.revision, dependency_revisions });

    const from = { component: "Bit0", pin: "Q" };
    const to = { component: "Bit1", pin: "Clock" };
    const rewired = await client.callTool({ name: "replace_wire_driver", arguments: {
      id: parent.id, base_revision: parent.revision, from, to,
    } });
    assert.ok(!rewired.isError, JSON.stringify(rewired));
    const { circuit } = rewired.structuredContent;
    assert.notEqual(circuit.revision, parent.revision);
    assert.deepEqual(circuit.netlist.wires, parent.netlist.wires.map((wire) =>
      wire.to.component === "Bit1" && wire.to.pin === "Clock" ? { from, to } : wire));
    await expectOutputs(parent.id, { Count: 1 }, bits([1, 1], [1, 1], [1, 0], [1, 0], [0, 1]), { revision: circuit.revision, dependency_revisions });
  });

  test(`${server} rewires and tests bus values by width`, { timeout: 15_000 }, async (t) => {
    const { client, save } = await openFolder(t, await makeFolder(t));
    const netlist = {
      components: [{ id: "A", type: "INPUT", width: 4, initial: "0000" }, { id: "Result", type: "OUTPUT", width: 4 }],
      wires: wires(["A", "out", "Result", "in"]),
    };
    const positions = { A: { x: 120, y: 120 }, Result: { x: 420, y: 120 } };
    const circuit = await save("bus", { version: 3, netlist, positions });
    const { id } = circuit;
    const inspected = await client.callTool({ name: "inspect_circuit", arguments: { id } });
    assert.deepEqual(inspected.structuredContent.circuit, { ...circuit, netlist, positions });
    const run = (input_sequence, expected_outputs) => client.callTool({
      name: "test_circuit", arguments: { id, input_sequence, expected_outputs },
    });
    const trace = await run([{ A: "0111" }, { A: "10X0" }, {}], [{ Result: "0111" }, { Result: "10X0" }, { Result: "0000" }]);
    assert.ok(!trace.isError, JSON.stringify(trace));
    assert.deepEqual(trace.structuredContent.failed_steps, [2]);
    assert.deepEqual(trace.structuredContent.trace.map(({ actual }) => actual.Result), ["0111", "10X0", "10X0"]);
    for (const [result, place] of [
      [await run([{ A: "101" }], [{}]), /input_sequence\[0\].*A.*4-bit/],
      [await run([{}], [{ Result: "001" }]), /expected_outputs\[0\].*Result.*4-bit/],
    ]) {
      assert.equal(result.isError, true);
      assert.match(result.content[0].text, place);
    }
    for (const [name, args] of [["show_circuit", { circuit: netlist }], ["simulate", { circuit: netlist, input_sequence: [{}] }]]) {
      assert.equal((await client.callTool({ name, arguments: args })).isError, true);
    }

    const joined = await save("joined bus", drawn(3, [
      { id: "A", type: "INPUT", initial: 0 }, { id: "B", type: "INPUT", initial: 1 },
      { id: "join", type: "JOIN", width: 2 }, { id: "Result", type: "OUTPUT", width: 2 },
    ], wires(["A", "out", "join", "bit0"], ["join", "out", "Result", "in"])));
    const rewired = await client.callTool({ name: "replace_wire_driver", arguments: {
      id: joined.id, base_revision: joined.revision,
      from: { component: "B", pin: "out" }, to: { component: "join", pin: "bit0" },
    } });
    assert.ok(!rewired.isError, JSON.stringify(rewired));
    const joinedResult = await client.callTool({ name: "test_circuit", arguments: {
      id: joined.id, input_sequence: [{}], expected_outputs: [{ Result: "X1" }],
    } });
    assert.ok(joinedResult.structuredContent?.passed, JSON.stringify(joinedResult));
  });
}
