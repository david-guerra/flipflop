import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { on } from "node:events";
import { watch } from "node:fs";
import { chmod, copyFile, cp, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { companionUrl as url, launchCompanion, startCompanion } from "./companion-process.mjs";

const halfAdder = {
  components: [
    { id: "A", type: "INPUT", initial: 0 }, { id: "B", type: "INPUT", initial: 0 },
    { id: "xor", type: "XOR" }, { id: "and", type: "AND" },
    { id: "Sum", type: "OUTPUT" }, { id: "Carry", type: "OUTPUT" },
  ],
  wires: [
    ["A", "xor", "a"], ["B", "xor", "b"], ["A", "and", "a"],
    ["B", "and", "b"], ["xor", "Sum", "in"], ["and", "Carry", "in"],
  ].map(([from, to, pin]) => ({ from: { component: from, pin: "out" }, to: { component: to, pin } })),
};
const positions = {
  A: { x: 40, y: 120 }, B: { x: 40, y: 240 }, xor: { x: 310, y: 135 },
  and: { x: 320, y: 275 }, Sum: { x: 570, y: 120 }, Carry: { x: 570, y: 270 },
};

async function openWorkspace(t) {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-circuits-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const code = await startCompanion(t, workspace);
  const { workspaceId } = await (await fetch(`${url}/workspace`, { headers: { authorization: `Bearer ${code}` } })).json();
  const request = (path, method = "GET", data, origin = "https://david-guerra.github.io") => fetch(url + path, {
    method,
    headers: {
      origin,
      authorization: `Bearer ${code}`,
      ...(data && { "content-type": "application/json", "x-logic-sim-workspace": workspaceId }),
    },
    body: data && JSON.stringify(data),
  });
  return { workspace, request };
}

test("workspace identity survives restart and rejects a browser save to a copied workspace", { timeout: 15_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "flipflop-workspace-identity-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const workspace = join(directory, "original");
  const copy = join(directory, "copy");
  await mkdir(workspace);
  let companion = await launchCompanion(t, workspace);
  const request = (path, method = "GET", data, workspaceId) => fetch(url + path, {
    method,
    headers: {
      origin: "https://david-guerra.github.io",
      authorization: `Bearer ${companion.code}`,
      ...(data && { "content-type": "application/json" }),
      ...(workspaceId && { "x-logic-sim-workspace": workspaceId }),
    },
    body: data && JSON.stringify(data),
  });
  const identify = async () => {
    const response = await request("/workspace");
    assert.equal(response.status, 200);
    const { workspaceId } = await response.json();
    assert.equal(typeof workspaceId, "string");
    assert.ok(workspaceId && !workspaceId.includes(workspace));
    return workspaceId;
  };
  assert.equal((await fetch(`${url}/workspace`)).status, 401);
  const originalId = await identify();
  const created = await request("/circuits", "POST", { name: "half-adder", netlist: halfAdder, positions }, originalId);
  assert.equal(created.status, 201);
  const original = await created.json();
  const path = `/circuits/${original.circuit.id}`;
  const draft = { netlist: halfAdder, positions, baseRevision: original.circuit.revision };

  await companion.stop();
  await cp(workspace, copy, { recursive: true });
  companion = await launchCompanion(t, workspace);
  assert.equal(await identify(), originalId);
  await companion.stop();
  companion = await launchCompanion(t, copy);
  const copyId = await identify();
  assert.notEqual(copyId, originalId);
  assert.deepEqual(await (await request(path)).json(), original);
  const rejected = await request(path, "PUT", draft, originalId);
  assert.equal(rejected.status, 409);
  assert.match((await rejected.json()).error, /different circuit workspace/);
  assert.equal((await request(path, "PUT", draft)).status, 400);
  assert.deepEqual(await (await request(path)).json(), original);
  assert.equal((await request(path, "PUT", draft, copyId)).status, 200);

  const moved = join(directory, "moved");
  await rename(copy, moved);
  await cp(workspace, copy, { recursive: true });
  const replacementSave = await request(path, "PUT", draft, copyId);
  assert.equal(replacementSave.status, 409, "a folder replaced on disk is not written under its old identity");
  assert.match((await replacementSave.json()).error, /restart the companion/i);
  assert.equal((await request("/workspace")).status, 409);
  assert.deepEqual(JSON.parse(await readFile(join(copy, "half-adder.json"), "utf8")), original.circuit);
  await companion.stop();
  companion = await launchCompanion(t, moved);
  assert.equal(await identify(), copyId);
});

test("the companion saves and finds a half adder by ID after a file rename", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  assert.equal((await fetch(`${url}/circuits`)).status, 401);
  assert.equal((await request("/circuits", "GET", undefined, "https://example.com")).status, 403);
  const created = await request("/circuits", "POST", { name: "half-adder", netlist: halfAdder, positions });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get("access-control-allow-origin"), "https://david-guerra.github.io");
  const { circuit } = await created.json();
  assert.deepEqual(await readdir(workspace), ["half-adder.json"]);
  const file = JSON.parse(await readFile(join(workspace, "half-adder.json"), "utf8"));
  assert.deepEqual(file, { version: 1, id: circuit.id, revision: circuit.revision, netlist: halfAdder, positions });
  await rename(join(workspace, "half-adder.json"), join(workspace, "renamed.json"));
  assert.deepEqual(await (await request("/circuits")).json(), [
    { name: "renamed", id: circuit.id, revision: circuit.revision },
  ]);
  const path = `/circuits/${circuit.id}`;
  assert.deepEqual(await (await request(path)).json(), { name: "renamed", circuit });
});

test("overlapping saves from one revision commit exactly one valid change", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const created = await request("/circuits", "POST", { name: "half-adder", netlist: halfAdder, positions });
  assert.equal(created.status, 201);
  const { circuit } = await created.json();
  await rename(join(workspace, "half-adder.json"), join(workspace, "renamed.json"));
  const path = `/circuits/${circuit.id}`;
  const base = { baseRevision: circuit.revision, netlist: halfAdder, positions };
  const invalid = await request(path, "PUT", { ...base, netlist: { ...halfAdder, wires: [
    ...halfAdder.wires, halfAdder.wires[0],
  ] } });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /multiple drivers for xor\.a/);
  const moveXor = { ...base, positions: { ...positions, xor: { x: 350, y: 170 } } };
  const rewireCarry = { ...base, netlist: { ...halfAdder, wires: halfAdder.wires.map((wire) =>
    wire.to.component === "Carry" ? { ...wire, from: { component: "xor", pin: "out" } } : wire) } };
  const candidates = [moveXor, rewireCarry];
  const replies = await Promise.all(candidates.map((candidate) => request(path, "PUT", candidate)));
  assert.deepEqual(replies.map(({ status }) => status).sort(), [200, 409]);
  const winnerIndex = replies.findIndex(({ status }) => status === 200);
  const winner = await replies[winnerIndex].json();
  const conflict = await replies[1 - winnerIndex].json();
  assert.equal(winner.circuit.id, circuit.id);
  assert.notEqual(winner.circuit.revision, circuit.revision);
  assert.equal(conflict.currentRevision, winner.circuit.revision);
  assert.deepEqual(winner.circuit.positions, candidates[winnerIndex].positions);
  assert.deepEqual(winner.circuit.netlist, candidates[winnerIndex].netlist);
  assert.equal((await request(path, "PUT", base)).status, 409);
  assert.deepEqual(await (await request(path)).json(), winner);
  assert.deepEqual(await readdir(workspace), ["renamed.json"]);
});

test("a program that reads the folder during saves finds one whole file per circuit", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  let { circuit } = await (await request("/circuits", "POST", { name: "half-adder", netlist: halfAdder, positions })).json();
  const path = join(workspace, "half-adder.json");
  const before = await readFile(path, "utf8");
  const openedBefore = await open(path);
  t.after(() => openedBefore.close());

  let saving = true;
  const saves = (async () => {
    for (let count = 0; count < 20; count += 1) {
      const saved = await request(`/circuits/${circuit.id}`, "PUT", { baseRevision: circuit.revision, netlist: halfAdder, positions });
      assert.equal(saved.status, 200, await saved.clone().text());
      ({ circuit } = await saved.json());
    }
  })().finally(() => { saving = false; });
  while (saving) {
    assert.deepEqual((await readdir(workspace)).filter((name) => name.endsWith(".json")), ["half-adder.json"]);
    assert.equal(JSON.parse(await readFile(path, "utf8")).id, circuit.id);
  }
  await saves;
  assert.equal(await openedBefore.readFile("utf8"), before, "a file opened before the saves still reads whole");

  const taken = await request("/circuits", "POST", { name: "half-adder", netlist: halfAdder, positions });
  assert.equal(taken.status, 409);
  assert.deepEqual(await readdir(workspace), ["half-adder.json"], "a refused save leaves nothing behind");
});

test("a save prepares its file in a hidden folder that keeps the product's first name", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const folder = watch(workspace);
  t.after(() => folder.close());
  const changes = on(folder, "change", { signal: t.signal });
  await saveCircuit(request, "half-adder", halfAdder.components, halfAdder.wires);
  for await (const [, name] of changes) {
    if (!name.startsWith(".")) continue;
    assert.match(name, /^\.logic-sim-/);
    break;
  }
});

test("the companion saves linked circuits and resolves one saved definition per ID", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const childReply = await request("/circuits", "POST", { name: "half-adder", netlist: halfAdder, positions });
  assert.equal(childReply.status, 201);
  const { circuit: child } = await childReply.json();
  const linked = {
    netlist: {
      components: [
        { id: "h0", type: "SUBCIRCUIT", circuitId: child.id },
        { id: "h1", type: "SUBCIRCUIT", circuitId: child.id },
        { id: "result", type: "OUTPUT" },
      ],
      wires: [{ from: { component: "h0", pin: "Sum" }, to: { component: "result", pin: "in" } }],
    },
    positions: { h0: { x: 25, y: 30 }, h1: { x: 50, y: 60 }, result: { x: 200, y: 30 } },
  };
  const parentReply = await request("/circuits", "POST", { name: "parent", ...linked });
  assert.equal(parentReply.status, 201, await parentReply.clone().text());
  const { circuit: parent } = await parentReply.json();
  assert.deepEqual(JSON.parse(await readFile(join(workspace, "parent.json"), "utf8")), {
    version: 2, id: parent.id, revision: parent.revision, ...linked,
  });

  await rename(join(workspace, "half-adder.json"), join(workspace, "renamed.json"));
  const parentPath = `/circuits/${parent.id}`;
  const grandparent = await request("/circuits", "POST", {
    name: "grandparent",
    netlist: { components: [{ id: "p", type: "SUBCIRCUIT", circuitId: parent.id }], wires: [] },
    positions: { p: { x: 25, y: 60 } },
  });
  assert.equal(grandparent.status, 201);
  const { circuit: outer } = await grandparent.json();
  assert.equal((await (await request("/workspace")).json()).placementCounts, true);
  assert.deepEqual(await (await request(`${parentPath}/resolved`)).json(), {
    name: "parent", circuit: parent,
    definitions: { [child.id]: { name: "renamed", revision: child.revision, netlist: halfAdder } },
    placements: [{ parentId: outer.id, parentName: "grandparent", count: 1 }],
  });
  assert.deepEqual((await (await request(`/circuits/${child.id}/resolved`)).json()).placements, [
    { parentId: parent.id, parentName: "parent", count: 2 },
  ]);
  const base = { ...linked, baseRevision: parent.revision };
  const updated = await request(parentPath, "PUT", { ...base, positions: { ...linked.positions, h0: { x: 45, y: 30 } } });
  assert.equal(updated.status, 200);
  const saved = await updated.json();
  assert.equal(saved.circuit.version, 2);
  const stale = await request(parentPath, "PUT", base);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).currentRevision, saved.circuit.revision);
  assert.deepEqual(await (await request(parentPath)).json(), saved);

  const invalidChild = { ...halfAdder, wires: [
    { from: { component: "A", pin: "unknown" }, to: { component: "xor", pin: "a" } },
  ] };
  await writeFile(join(workspace, "renamed.json"), JSON.stringify({ ...child, netlist: invalidChild }));
  const definitions = { [child.id]: { name: "renamed", revision: child.revision, netlist: invalidChild } };
  const refresh = await request("/subcircuits/resolve", "POST", { circuitIds: [child.id, child.id], rootId: parent.id });
  assert.equal(refresh.status, 200);
  assert.deepEqual(await refresh.json(), definitions, "the compiler can diagnose an invalid but readable definition");
  assert.deepEqual((await (await request(`${parentPath}/resolved`)).json()).definitions, definitions);
  assert.equal((await request(`/circuits/${child.id}`)).status, 404);
  assert.ok(!(await (await request("/subcircuits")).json()).some(({ id }) => id === child.id));
});

test("a child cannot invalidate a saved direct dependent", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  async function create(name, components, wires) {
    const netlist = { components, wires };
    const positions = Object.fromEntries(components.map(({ id }, index) => [id, { x: index * 75, y: 120 }]));
    const reply = await request("/circuits", "POST", { name, netlist, positions });
    assert.equal(reply.status, 201, await reply.clone().text());
    return (await reply.json()).circuit;
  }
  const wire = (from, out, to, input) => ({
    from: { component: from, pin: out }, to: { component: to, pin: input },
  });
  const child = await create("child", [
    { id: "source", type: "INPUT", initial: 0 }, { id: "feedback", type: "INPUT" }, { id: "result", type: "OUTPUT" },
  ], [wire("source", "out", "result", "in")]);
  const unrelated = await create("unrelated", [{ id: "pin", type: "INPUT" }], []);
  const parent = await create("feedback-parent", [
    { id: "unrelated", type: "SUBCIRCUIT", circuitId: unrelated.id },
    { id: "placement", type: "SUBCIRCUIT", circuitId: child.id }, { id: "inverter", type: "NOT" },
  ], [wire("placement", "result", "inverter", "in"), wire("inverter", "out", "placement", "feedback")]);
  const childPath = `/circuits/${child.id}`;
  const base = { baseRevision: child.revision, netlist: child.netlist, positions: child.positions };
  const disconnect = {
    netlist: { components: child.netlist.components.with(2, { id: "renamed", type: "OUTPUT" }),
      wires: [wire("source", "out", "renamed", "in")] },
    positions: { source: child.positions.source, feedback: child.positions.feedback, renamed: child.positions.result },
  };
  const disconnected = await request(childPath, "PUT", { ...base, ...disconnect });
  assert.equal(disconnected.status, 400);
  assert.match((await disconnected.json()).error, /feedback-parent.*wire 0.*placement\.result/);
  const feedback = await request(childPath, "PUT", { ...base,
    netlist: { ...child.netlist, wires: [wire("feedback", "out", "result", "in")] },
  });
  assert.equal(feedback.status, 400);
  assert.match((await feedback.json()).error, /feedback-parent.*combinational (cycle|loop)/i);
  assert.deepEqual((await (await request(childPath)).json()).circuit, child);
  assert.deepEqual((await (await request(`/circuits/${parent.id}`)).json()).circuit, parent);

  await rm(join(workspace, "unrelated.json"));
  const masked = await request(childPath, "PUT", { ...base, ...disconnect });
  assert.equal(masked.status, 400);
  assert.match((await masked.json()).error, /feedback-parent.*wire 0.*placement\.result/);
  const maskedFeedback = await request(childPath, "PUT", { ...base,
    netlist: { ...child.netlist, wires: [wire("feedback", "out", "result", "in")] },
  });
  assert.equal(maskedFeedback.status, 400);
  assert.match((await maskedFeedback.json()).error, /feedback-parent.*combinational (cycle|loop)/i);
  const moved = await request(childPath, "PUT", { ...base, positions: { ...child.positions, source: { x: 8, y: 12 } } });
  assert.equal(moved.status, 200);
  const { circuit: updated } = await moved.json();
  const stale = await request(childPath, "PUT", base);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).currentRevision, updated.revision);
});

const placement = (id, circuitId) => ({ id, type: "SUBCIRCUIT", circuitId });
const wire = (source, output, target, input) => ({
  from: { component: source, pin: output }, to: { component: target, pin: input },
});

function circuitContents(components, wires = []) {
  return {
    netlist: { components, wires },
    positions: Object.fromEntries(components.map(({ id }, index) => [id, { x: index * 75, y: 120 }])),
  };
}

async function saveCircuit(request, name, components, wires) {
  const response = await request("/circuits", "POST", { name, ...circuitContents(components, wires) });
  assert.equal(response.status, 201, await response.clone().text());
  return (await response.json()).circuit;
}

test("a leaf edit cannot introduce feedback in an indirect saved dependent", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const child = await saveCircuit(request, "child", [
    { id: "source", type: "INPUT", initial: 0 }, { id: "feedback", type: "INPUT" }, { id: "result", type: "OUTPUT" },
  ], [wire("source", "out", "result", "in")]);
  const parent = await saveCircuit(request, "parent", [
    { id: "in", type: "INPUT" }, placement("child", child.id), { id: "out", type: "OUTPUT" },
  ], [wire("in", "out", "child", "feedback"), wire("child", "result", "out", "in")]);
  const unrelated = await saveCircuit(request, "unrelated", [{ id: "pin", type: "INPUT" }]);
  const unrelatedWrapper = await saveCircuit(request, "unrelated-wrapper", [placement("unrelated", unrelated.id)]);
  const grandparent = await saveCircuit(request, "grandparent", [
    placement("unrelated", unrelatedWrapper.id), placement("parent", parent.id), { id: "inverter", type: "NOT" },
  ], [wire("parent", "out", "inverter", "in"), wire("inverter", "out", "parent", "in")]);

  const childPath = `/circuits/${child.id}`;
  const base = { baseRevision: child.revision, positions: child.positions };
  const feedback = { ...base, netlist: { ...child.netlist, wires: [wire("feedback", "out", "result", "in")] } };
  async function expectFeedbackRejected() {
    const response = await request(childPath, "PUT", feedback);
    assert.equal(response.status, 400, await response.clone().text());
    assert.match((await response.json()).error, /Saved circuit grandparent:.*combinational cycle.*parent\//);
  }
  await expectFeedbackRejected();

  const unrelatedPath = join(workspace, "unrelated.json");
  await writeFile(unrelatedPath, JSON.stringify({ ...unrelated, netlist: {
    ...unrelated.netlist, wires: [wire("pin", "bad-pin", "pin", "in")],
  } }));
  await expectFeedbackRejected();
  await rm(unrelatedPath);
  await expectFeedbackRejected();
  await writeFile(unrelatedPath, JSON.stringify(unrelated));

  const wrapperPath = join(workspace, "unrelated-wrapper.json");
  await writeFile(wrapperPath, JSON.stringify({ ...unrelatedWrapper,
    ...circuitContents([...unrelatedWrapper.netlist.components, { id: "inverter", type: "NOT" }],
      [wire("inverter", "bad-pin", "inverter", "in")]),
  }));
  await expectFeedbackRejected();
  await writeFile(wrapperPath, JSON.stringify(unrelatedWrapper));

  const grandparentPath = join(workspace, "grandparent.json");
  await writeFile(grandparentPath, JSON.stringify({ ...grandparent,
    ...circuitContents([{ id: "oldCycle", type: "NOT" }, ...grandparent.netlist.components],
      [wire("oldCycle", "out", "oldCycle", "in"), ...grandparent.netlist.wires]),
  }));
  await expectFeedbackRejected();

  await writeFile(grandparentPath, JSON.stringify(grandparent));
  for (const circuit of [child, parent, grandparent]) {
    assert.deepEqual((await (await request(`/circuits/${circuit.id}`)).json()).circuit, circuit);
  }

  await rm(unrelatedPath);
  const validEdit = { ...base, netlist: { ...child.netlist, wires: [] } };
  const accepted = await request(childPath, "PUT", validEdit);
  assert.equal(accepted.status, 200, await accepted.clone().text());
  assert.notEqual((await accepted.json()).circuit.revision, child.revision);
});

test("repairing a linked pin is allowed when another saved wire is already invalid", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const child = await saveCircuit(request, "child", [{ id: "a", type: "INPUT" }]);
  const parent = await saveCircuit(request, "parent", [
    { id: "source", type: "INPUT" }, placement("child", child.id), { id: "inverter", type: "NOT" },
  ]);
  await writeFile(join(workspace, "parent.json"), JSON.stringify({ ...parent, netlist: {
    ...parent.netlist, wires: [wire("source", "out", "child", "b"), wire("child", "result", "inverter", "bad-pin")],
  } }));
  const repair = await request(`/circuits/${child.id}`, "PUT", {
    baseRevision: child.revision, ...circuitContents([
      ...child.netlist.components, { id: "b", type: "INPUT" }, { id: "result", type: "OUTPUT" },
    ]),
  });
  assert.equal(repair.status, 200, await repair.clone().text());
});

test("a malformed circuit does not hide what an edit breaks elsewhere in the same dependent", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const child = await saveCircuit(request, "child", [{ id: "a", type: "INPUT" }]);
  const other = await saveCircuit(request, "other", [{ id: "pin", type: "INPUT" }]);
  await saveCircuit(request, "parent", [
    { id: "source", type: "INPUT" }, placement("other", other.id), placement("child", child.id),
  ], [wire("source", "out", "child", "a")]);
  await writeFile(join(workspace, "other.json"), JSON.stringify({ ...other, netlist: {
    components: [{ id: "pin", type: "NO SUCH TYPE" }], wires: [],
  } }));
  const renamed = await request(`/circuits/${child.id}`, "PUT", {
    baseRevision: child.revision, ...circuitContents([{ id: "renamed", type: "INPUT" }]),
  });
  assert.equal(renamed.status, 400);
  assert.match((await renamed.json()).error, /Saved circuit parent:.*child\.a/);
});

test("a child can gain a gate where a dependent wires it after an old loop", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const child = await saveCircuit(request, "child", [{ id: "a", type: "INPUT" }, { id: "q", type: "OUTPUT" }], [wire("a", "out", "q", "in")]);
  const parent = await saveCircuit(request, "parent", [{ id: "loop", type: "NOT" }, placement("child", child.id)],
    [wire("loop", "out", "child", "a")]);
  await writeFile(join(workspace, "parent.json"), JSON.stringify({ ...parent, netlist: {
    ...parent.netlist, wires: [wire("loop", "out", "loop", "in"), ...parent.netlist.wires],
  } }));
  const rewired = await request(`/circuits/${child.id}`, "PUT", {
    baseRevision: child.revision, ...circuitContents([...child.netlist.components, { id: "inverter", type: "NOT" }],
      [wire("a", "out", "inverter", "in"), wire("inverter", "out", "q", "in")]),
  });
  assert.equal(rewired.status, 200, await rewired.clone().text());
});

test("removing or renaming a clock is refused once a parent has wired it", { timeout: 15_000 }, async (t) => {
  const { request } = await openWorkspace(t);
  const clocked = (name) => circuitContents([{ id: name, type: "CLOCK" }, { id: "bit", type: "DFF", initial: 0 }], [wire(name, "out", "bit", "clk")]);
  const { netlist } = clocked("clock");
  const bit = await saveCircuit(request, "bit", netlist.components, netlist.wires);
  const update = (baseRevision, contents) => request(`/circuits/${bit.id}`, "PUT", { baseRevision, ...contents });

  await saveCircuit(request, "unwired", [placement("placed", bit.id)]);
  const renamed = await update(bit.revision, clocked("tick"));
  assert.equal(renamed.status, 200, await renamed.clone().text());
  const { circuit: current } = await renamed.json();

  await saveCircuit(request, "wired", [{ id: "source", type: "INPUT" }, placement("placed", bit.id)], [wire("source", "out", "placed", "tick")]);
  for (const contents of [clocked("clock"), circuitContents([{ id: "bit", type: "DFF", initial: 0 }])]) {
    const refused = await update(current.revision, contents);
    assert.equal(refused.status, 400);
    assert.match((await refused.json()).error, /Saved circuit wired:.*placed\.tick/);
  }
  assert.deepEqual((await (await request(`/circuits/${bit.id}`)).json()).circuit, current);
});

test("placement choices leave out only the open circuit and the circuits that contain it", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const leaf = await saveCircuit(request, "leaf", [{ id: "pin", type: "INPUT" }]);
  const parent = await saveCircuit(request, "parent", [placement("leaf", leaf.id)]);
  const grandparent = await saveCircuit(request, "grandparent", [placement("parent", parent.id)]);
  const clock = await saveCircuit(request, "clock", [{ id: "clock", type: "CLOCK" }]);
  const broken = circuitContents([placement("clock", clock.id)]);
  const brokenId = randomUUID();
  await writeFile(join(workspace, "stateful-wrapper.json"), JSON.stringify({
    ...broken, id: brokenId, revision: randomUUID(), version: 2,
  }));

  const choices = async (root) => (await (await request(`/subcircuits?rootId=${root}`)).json()).map(({ name }) => name);
  assert.deepEqual(await choices(leaf.id), ["clock", "stateful-wrapper"]);
  assert.deepEqual(await choices(parent.id), ["clock", "leaf", "stateful-wrapper"]);
  assert.deepEqual(await choices(grandparent.id), ["clock", "leaf", "parent", "stateful-wrapper"]);
  assert.deepEqual(await choices(clock.id), ["grandparent", "leaf", "parent"]);

  const recursive = await request(`/circuits/${leaf.id}`, "PUT", {
    baseRevision: leaf.revision, ...circuitContents([placement("grandparent", grandparent.id)]),
  });
  assert.equal(recursive.status, 400);
  assert.match((await recursive.json()).error, /recursive subcircuit reference.*grandparent\/parent\/leaf/);
  const itself = await request(`/circuits/${leaf.id}`, "PUT", {
    baseRevision: leaf.revision, ...circuitContents([placement("leaf", leaf.id)]),
  });
  assert.equal(itself.status, 400);
  assert.match((await itself.json()).error, /recursive subcircuit reference/);
  const stateful = await request("/circuits", "POST", {
    name: "nested-clock", ...circuitContents([placement("wrapper", brokenId)]),
  });
  assert.equal(stateful.status, 201, await stateful.clone().text());
});

test("repeated nested placements count toward a saved dependent's expansion limit", { timeout: 15_000 }, async (t) => {
  const { request } = await openWorkspace(t);
  const inputs = Array.from({ length: 62 }, (_, index) => ({ id: `i${index}`, type: "INPUT" }));
  const leaf = await saveCircuit(request, "leaf", inputs);
  const copies = (count, id) => Array.from({ length: count }, (_, index) => placement(`p${index}`, id));
  const parent = await saveCircuit(request, "parent", copies(4, leaf.id));
  const grandparent = await saveCircuit(request, "grandparent", copies(4, parent.id));

  const expandedLeaf = await request(`/circuits/${leaf.id}`, "PUT", {
    baseRevision: leaf.revision, ...circuitContents([...inputs, { id: "extra", type: "INPUT" }]),
  });
  assert.equal(expandedLeaf.status, 400, "one more input is 16 more expanded components, on top of 1,012");
  assert.match((await expandedLeaf.json()).error, /Saved circuit grandparent: expanded circuit exceeds 1,024 components/);
  assert.deepEqual((await (await request(`/circuits/${leaf.id}`)).json()).circuit, leaf);

  const oversized = await request(`/circuits/${grandparent.id}`, "PUT", {
    baseRevision: grandparent.revision, ...circuitContents(copies(5, parent.id)),
  });
  assert.equal(oversized.status, 400);
  assert.match((await oversized.json()).error, /expanded circuit exceeds 1,024 components/);
});

test("a child width change cannot break a saved bus connection", { timeout: 15_000 }, async (t) => {
  const { request } = await openWorkspace(t);
  const child = await saveCircuit(request, "child", [{ id: "data", type: "INPUT", width: 4 }]);
  const parent = await saveCircuit(request, "parent", [
    { id: "source", type: "INPUT", width: 4 }, placement("child", child.id),
  ], [wire("source", "out", "child", "data")]);
  const wrapper = await saveCircuit(request, "wrapper", [
    { id: "source", type: "INPUT", width: 4 }, placement("parent", parent.id),
  ], [wire("source", "out", "parent", "source")]);
  const response = await request(`/circuits/${child.id}`, "PUT", {
    baseRevision: child.revision, ...circuitContents([{ id: "data", type: "INPUT", width: 2 }]),
  });
  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /Saved circuit .*width mismatch.*4 bits.*2 bits/);
  for (const saved of [child, parent, wrapper]) {
    assert.deepEqual((await (await request(`/circuits/${saved.id}`)).json()).circuit, saved);
  }
});

const listCircuits = async (request) => {
  const response = await request("/circuits");
  assert.equal(response.status, 200, await response.clone().text());
  return response.json();
};

async function expectLeftOut(request, expected) {
  const response = await request("/circuits/left-out");
  assert.equal(response.status, 200, await response.clone().text());
  const files = await response.json();
  assert.deepEqual(files, expected.map(([file], index) => ({ file, reason: files[index]?.reason })));
  for (const [index, [file, ...meanings]] of expected.entries()) {
    for (const meaning of meanings) assert.match(files[index].reason, meaning, file);
  }
}

async function expectNotFound(response, ...meanings) {
  assert.equal(response.status, 404, await response.clone().text());
  const { error } = await response.json();
  for (const meaning of meanings) assert.match(error, meaning);
}

const inputFile = (id = randomUUID()) => ({ version: 1, id, revision: randomUUID(), ...circuitContents([{ id: "A", type: "INPUT" }]) });

test("files the companion cannot use are reported by name and reason, and never overwritten", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const good = await saveCircuit(request, "good", [{ id: "A", type: "INPUT" }]);
  await expectLeftOut(request, []);
  assert.equal((await fetch(`${url}/circuits/left-out`)).status, 401);
  assert.equal((await request("/circuits/left-out", "GET", undefined, "https://example.com")).status, 403);

  const limit = 256 * 1024;
  const atLimit = inputFile();
  const rejected = { ...inputFile(), netlist: { components: [{ id: "A", type: "INPUT" }], wires: [wire("A", "missing", "A", "in")] } };
  const newer = { ...inputFile(), version: 4 };
  const text = {
    "atlimit.json": JSON.stringify(atLimit).padEnd(limit),
    "big.json": JSON.stringify(inputFile()).padEnd(limit + 1),
    "empty.json": "",
    "list.json": "[]",
    "newer.json": JSON.stringify(newer),
    "newshape.json": JSON.stringify({ version: 12, id: randomUUID(), sheets: [] }),
    "rejected.json": JSON.stringify(rejected),
    "torn.json": JSON.stringify(inputFile()).slice(0, -20),
    "unplaced.json": JSON.stringify({ ...inputFile(), positions: {} }),
  };
  for (const [file, contents] of Object.entries(text)) await writeFile(join(workspace, file), contents);

  assert.deepEqual(await listCircuits(request), [
    { name: "atlimit", id: atLimit.id, revision: atLimit.revision }, { name: "good", id: good.id, revision: good.revision },
  ]);
  assert.deepEqual((await (await request(`/circuits/${good.id}`)).json()).circuit, good);
  await expectNotFound(await request(`/circuits/${rejected.id}`), /rejected\.json/, /damaged/i);
  await expectNotFound(await request(`/circuits/${newer.id}`));
  await expectLeftOut(request, [
    ["big.json", /too large/i], ["empty.json", /damaged/i], ["list.json", /damaged/i],
    ["newer.json", /newer version/i], ["newshape.json", /newer version/i],
    ["rejected.json", /damaged/i], ["torn.json", /damaged/i], ["unplaced.json", /damaged/i],
  ]);

  for (const [file, contents] of Object.entries(text)) {
    const taken = await request("/circuits", "POST", { name: file.replace(".json", ""), ...circuitContents([{ id: "B", type: "INPUT" }]) });
    assert.equal(taken.status, 409, file);
    assert.match((await taken.json()).error, /already in use/);
    assert.equal(await readFile(join(workspace, file), "utf8"), contents, `${file} keeps its contents`);
  }
});

test("circuit names use letters of any language, and a refused name says the rule", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const save = (name) => request("/circuits", "POST", { name, ...circuitContents([{ id: "A", type: "INPUT" }]) });
  const names = ["Addierer für Größe", "加算器 2", "полусумматор_1", "अर्ध-योजक", "Cafe\u0301"];
  for (const name of names) {
    const saved = await save(name);
    assert.equal(saved.status, 201, `${name}: ${await saved.clone().text()}`);
    assert.equal((await saved.json()).name, name.normalize("NFC"));
  }
  assert.deepEqual((await listCircuits(request)).map(({ name }) => name).sort(), names.map((name) => name.normalize("NFC")).sort());
  for (const same of ["Caf\u00e9", "Cafe\u0301"]) {
    const taken = await save(same);
    assert.equal(taken.status, 409, "an accent typed as one or two code points is the same name");
    assert.match((await taken.json()).error, /already in use/);
  }

  const files = (await readdir(workspace)).sort();
  for (const name of ["", "   ", "---", "...", "_adder", "-adder", "\u0301a", "half/adder", "../adder", "half.adder", "half\nadder", "🙂", "a".repeat(81)]) {
    const refused = await save(name);
    assert.equal(refused.status, 400, `${JSON.stringify(name)} is refused`);
    const { error } = await refused.json();
    for (const part of [/80/, /letters/, /numbers/, /spaces/, /hyphens/, /underscores/, /start/i]) assert.match(error, part);
  }
  assert.deepEqual((await readdir(workspace)).sort(), files);
});

async function expectSaveRefused(request, circuit, ...reasons) {
  const reply = await saveAgain(request, circuit);
  assert.ok(reply.status >= 400, "the save is refused");
  const { error } = await reply.json();
  for (const reason of reasons) assert.match(error, reason);
  assert.doesNotMatch(error, /[0-9a-f]{8}-[0-9a-f]{4}-/i, "the author never meets a circuit ID");
}
const saveAgain = (request, { id, revision, netlist, positions }) =>
  request(`/circuits/${id}`, "PUT", { baseRevision: revision, netlist, positions });
const damagedFiles = (circuit) => [JSON.stringify(circuit).slice(0, -20), "",
  JSON.stringify({ ...circuit, netlist: { ...circuit.netlist, wires: [wire("A", "missing", "A", "in")] } })];

test("saving a circuit whose file is damaged or copied names the file and offers a copy", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const adder = await saveCircuit(request, "adder", [{ id: "A", type: "INPUT" }]);
  const file = join(workspace, "adder.json");
  const bytes = await readFile(file, "utf8");
  for (const damaged of damagedFiles(adder)) {
    await writeFile(file, damaged);
    await expectSaveRefused(request, adder, /adder\.json/, /Save a copy/);
    assert.equal(await readFile(file, "utf8"), damaged, "the damaged file is left for the author to repair");
  }
  await writeFile(file, bytes);
  await copyFile(file, join(workspace, "adder copy.json"));
  await expectSaveRefused(request, adder, /adder( copy)?\.json/, /Save a copy/);
  await rm(join(workspace, "adder copy.json"));
  assert.equal((await saveAgain(request, adder)).status, 200, "one good file can be saved again");
});

test("saving a circuit that places one with a damaged or copied file says which one", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const child = await saveCircuit(request, "child", [{ id: "A", type: "INPUT" }]);
  const parent = await saveCircuit(request, "parent", [placement("part", child.id)]);
  const file = join(workspace, "child.json");
  await copyFile(file, join(workspace, "child copy.json"));
  await expectSaveRefused(request, parent, /child( copy)?\.json/);
  await rm(join(workspace, "child copy.json"));
  const [torn, empty, badlyWired] = damagedFiles(child);
  for (const unreadable of [torn, empty]) {
    await writeFile(file, unreadable);
    await expectSaveRefused(request, parent, /\bpart\b/, /child\.json/);
  }
  await writeFile(file, badlyWired);
  await expectSaveRefused(request, parent, /\bpart\b/);
  await rm(file);
  await expectSaveRefused(request, parent, /\bpart\b/, /not found/);
});

test("only .json files count as circuits", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const good = await saveCircuit(request, "half-adder", halfAdder.components, halfAdder.wires);
  for (const copy of ["half-adder.json.bak", "half-adder", "half-adder.txt"]) {
    await copyFile(join(workspace, "half-adder.json"), join(workspace, copy));
  }
  await writeFile(join(workspace, "notes.md"), "Remember the carry.");
  const shouted = inputFile();
  await writeFile(join(workspace, "SHOUTED.JSON"), JSON.stringify(shouted));
  await writeFile(join(workspace, "TORN.JSON"), "{");
  assert.deepEqual(await listCircuits(request), [
    { name: "half-adder", id: good.id, revision: good.revision }, { name: "SHOUTED", id: shouted.id, revision: shouted.revision },
  ]);
  await expectLeftOut(request, [["TORN.JSON", /damaged/i]]);
});

test("a copied circuit file takes out only the circuit it copies until one copy is removed", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const twin = await saveCircuit(request, "twin", halfAdder.components, halfAdder.wires);
  const other = await saveCircuit(request, "other", [{ id: "A", type: "INPUT" }]);
  const parent = await saveCircuit(request, "parent", [placement("adder", twin.id), placement("other", other.id)]);
  await copyFile(join(workspace, "twin.json"), join(workspace, "twin copy.json"));
  const bytes = await readFile(join(workspace, "twin.json"), "utf8");

  const otherPath = `/circuits/${other.id}`;
  const opened = await request(otherPath);
  assert.equal(opened.status, 200, await opened.clone().text());
  assert.deepEqual(await opened.json(), { name: "other", circuit: other });
  assert.equal((await request(`${otherPath}/resolved`)).status, 200);
  const edit = { baseRevision: other.revision, ...circuitContents([{ id: "A", type: "INPUT" }, { id: "B", type: "INPUT" }]) };
  const saved = await request(otherPath, "PUT", edit);
  assert.equal(saved.status, 200, await saved.clone().text());
  const { circuit: edited } = await saved.json();
  const stale = await request(otherPath, "PUT", edit);
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).currentRevision, edited.revision);
  const added = await saveCircuit(request, "added", [placement("other", other.id)]);

  const summary = (name, { id, revision }) => ({ name, id, revision });
  const others = [summary("added", added), summary("other", edited), summary("parent", parent)];
  assert.deepEqual(await listCircuits(request), others);
  assert.deepEqual(await (await request("/subcircuits")).json(), others);
  const linked = await request(`/circuits/${parent.id}/resolved`);
  assert.equal(linked.status, 200, "a circuit that places the copied one still opens");
  assert.deepEqual(await linked.json(), {
    name: "parent", circuit: parent, placements: [],
    definitions: { [other.id]: { name: "other", revision: edited.revision, netlist: edited.netlist } },
  });
  const refreshed = await request("/subcircuits/resolve", "POST", { circuitIds: [other.id, twin.id] });
  assert.equal(refreshed.status, 200);
  assert.deepEqual(Object.keys(await refreshed.json()), [other.id], "neither copy is picked as the definition");

  const twinPath = `/circuits/${twin.id}`;
  const update = { baseRevision: twin.revision, netlist: twin.netlist, positions: twin.positions };
  for (const attempt of [request(twinPath), request(`${twinPath}/resolved`), request(twinPath, "PUT", update)]) {
    await expectNotFound(await attempt, /twin( copy)?\.json/, /same circuit as/i);
  }
  await expectLeftOut(request, [
    ["twin copy.json", /same circuit as .*twin\.json/i], ["twin.json", /same circuit as .*twin copy\.json/i],
  ]);
  for (const file of ["twin.json", "twin copy.json"]) assert.equal(await readFile(join(workspace, file), "utf8"), bytes);

  await rm(join(workspace, "twin copy.json"));
  assert.deepEqual(await listCircuits(request), [...others, summary("twin", twin)]);
  assert.deepEqual(await (await request(twinPath)).json(), { name: "twin", circuit: twin });
  await expectLeftOut(request, []);
});

test("three files with one circuit ID name each other, and the last one left is available again", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const first = inputFile();
  const files = { "first.json": first, "second.json": inputFile(first.id), "third.json": inputFile(first.id) };
  for (const [file, circuit] of Object.entries(files)) await writeFile(join(workspace, file), JSON.stringify(circuit));
  assert.deepEqual(await listCircuits(request), []);
  await expectLeftOut(request, [
    ["first.json", /same circuit as/i, /second\.json/, /third\.json/],
    ["second.json", /same circuit as/i, /first\.json/, /third\.json/],
    ["third.json", /same circuit as/i, /first\.json/, /second\.json/],
  ]);
  await rm(join(workspace, "second.json"));
  assert.deepEqual(await listCircuits(request), []);
  await expectLeftOut(request, [
    ["first.json", /same circuit as (?!.*second).*third\.json/i], ["third.json", /same circuit as (?!.*second).*first\.json/i],
  ]);
  await rm(join(workspace, "third.json"));
  assert.deepEqual(await listCircuits(request), [{ name: "first", id: first.id, revision: first.revision }]);
  await expectLeftOut(request, []);
});

test("a valid file wins over a damaged one with the same circuit ID, whichever comes first", { timeout: 15_000 }, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  for (const [damagedName, validName] of [["a", "b"], ["d", "c"]]) {
    const valid = inputFile();
    const damaged = JSON.stringify({ ...valid, netlist: { ...valid.netlist, wires: [wire("A", "missing", "A", "in")] } });
    await writeFile(join(workspace, `${damagedName}.json`), damaged);
    await writeFile(join(workspace, `${validName}.json`), JSON.stringify(valid));
    const path = `/circuits/${valid.id}`;
    assert.deepEqual(await (await request(path)).json(), { name: validName, circuit: valid });
    const moved = await request(path, "PUT", { baseRevision: valid.revision, netlist: valid.netlist, positions: { A: { x: 8, y: 12 } } });
    assert.equal(moved.status, 200, await moved.clone().text());
    assert.equal((await moved.json()).name, validName);
    assert.equal(await readFile(join(workspace, `${damagedName}.json`), "utf8"), damaged);
  }
  assert.deepEqual((await listCircuits(request)).map(({ name }) => name), ["b", "c"]);
  await expectLeftOut(request, [["a.json", /damaged/i], ["d.json", /damaged/i]]);

  await copyFile(join(workspace, "b.json"), join(workspace, "e.json"));
  assert.deepEqual((await listCircuits(request)).map(({ name }) => name), ["c"], "a damaged file never stands in for two valid copies");
  await expectLeftOut(request, [
    ["a.json", /damaged/i], ["b.json", /same circuit as .*e\.json/i], ["d.json", /damaged/i], ["e.json", /same circuit as .*b\.json/i],
  ]);
});

test("a circuit file that cannot be opened does not affect the others", {
  timeout: 15_000, skip: process.getuid?.() === 0 && "root can open every file",
}, async (t) => {
  const { workspace, request } = await openWorkspace(t);
  const good = await saveCircuit(request, "good", [{ id: "A", type: "INPUT" }]);
  const locked = await saveCircuit(request, "locked", [{ id: "A", type: "INPUT" }]);
  await chmod(join(workspace, "locked.json"), 0o000);
  assert.deepEqual(await listCircuits(request), [{ name: "good", id: good.id, revision: good.revision }]);
  assert.deepEqual((await (await request(`/circuits/${good.id}`)).json()).circuit, good);
  await expectNotFound(await request(`/circuits/${locked.id}`));
  await expectLeftOut(request, [["locked.json", /can.t be opened/i]]);
  await chmod(join(workspace, "locked.json"), 0o600);
  assert.deepEqual((await (await request(`/circuits/${locked.id}`)).json()).circuit, locked);
  await expectLeftOut(request, []);
});
