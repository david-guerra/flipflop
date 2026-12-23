import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthoringCircuit } from "../../engine/types";
import { createEngineCore, createLocalEngine } from "../engine/engine-core";
import { createEditorModel, type EditorModel } from "./editor-model";
import { explainSignal } from "./explain";
import { signalValue } from "./signals";
import type { Definitions } from "./subcircuit-pins";

let model: EditorModel;
beforeEach(() => {
  model = createEditorModel(createLocalEngine(createEngineCore()));
});
afterEach(() => {
  model.pauseClock();
  vi.useRealTimers();
});

const pin = (component: string, pin = "out") => ({ component, pin });
const wire = (source: string, target: string, input: string, output = "out") =>
  ({ from: pin(source, output), to: pin(target, input) });

async function open(netlist: AuthoringCircuit, definitions: Definitions = {}) {
  const positions = new Map(netlist.components.map(({ id }, index) => [id, { x: 100 + 150 * index, y: 120 }]));
  await model.openDraft({ netlist, positions }, { definitions });
  expect(model.getState().simulationProblem).toBeUndefined();
}

const register: AuthoringCircuit = {
  components: [
    { id: "data", type: "INPUT", initial: 0 }, { id: "clock", type: "CLOCK" },
    { id: "held", type: "DFF", initial: 0 }, { id: "result", type: "OUTPUT" },
  ],
  wires: [wire("data", "held", "d"), wire("clock", "held", "clk"), wire("held", "result", "in", "q")],
};

test("readings hold settled values, count only clock steps and survive undoing a move", async () => {
  await open(register);
  await model.toggleInput("data");
  await model.stepClock();
  await model.setInputBit("data", 0, "X");
  await model.stepClock();
  await model.stepClock();
  model.nudgeComponent("held", { x: 1, y: 0 });
  await model.undo();
  const { draft, definitions, history } = model.getState();
  expect(history.readings.map(({ kind, step, levels }) =>
    [kind, step, signalValue(draft, definitions, levels, pin("result", "in"))])).toEqual([
    ["start", 0, 0], ["input", 0, 0], ["clock", 1, 1], ["input", 1, 1], ["clock", 2, 1], ["clock", 3, "X"],
  ]);
  expect(history.samples.get("held")).toEqual({ d: "X", kind: "clock", step: 3 });
  await model.resetSimulation();
  expect(model.getState().history.readings).toMatchObject([{ kind: "start", step: 0, seq: 0 }]);
  expect(model.getState().history.samples.size).toBe(0);
  expect(model.signalOf("result")).toBe(0);
});

test("changing playback speed replaces the pending tick and pausing leaves the latest 64 readings", async () => {
  await open(register);
  vi.useFakeTimers();
  model.setClockInterval(1000);
  model.playClock();
  await vi.advanceTimersByTimeAsync(800);
  expect(model.getState().history.readings).toHaveLength(1);
  model.setClockInterval(100);
  await vi.advanceTimersByTimeAsync(350);
  model.pauseClock();
  await vi.advanceTimersByTimeAsync(2000);
  expect(model.getState().history.readings.at(-1)?.step).toBe(3);
  vi.useRealTimers();
  for (let i = 0; i < 64; i++) await model.stepClock();
  const { readings } = model.getState().history;
  expect(readings).toHaveLength(64);
  expect(readings.map(({ step }) => step)).toEqual(Array.from({ length: 64 }, (_, i) => i + 4));
});

test("a flip-flop remembers the input-driven edge that changed Q after D moves on", async () => {
  await open({
    components: [{ id: "pulse", type: "INPUT", initial: "X" }, { id: "memory", type: "DFF", initial: 0 }],
    wires: [wire("pulse", "memory", "d"), wire("pulse", "memory", "clk")],
  });
  await model.toggleInput("pulse");
  expect(model.getState().history.samples.size, "X to 1 is not a known rising edge").toBe(0);
  await model.toggleInput("pulse");
  await model.toggleInput("pulse");
  await model.toggleInput("pulse");
  expect(model.signalOf("pulse")).toBe(0);
  expect(model.getState().history.samples.get("memory")).toEqual({ d: 1, kind: "input", step: 0 });
});

test("another rising edge with the same D leaves the last Q change at its original step", async () => {
  await open(register);
  await model.toggleInput("data");
  await model.stepClock();
  await model.stepClock();
  await model.stepClock();
  await model.toggleInput("data");
  expect(model.signalOf("result")).toBe(1);
  expect(model.getState().history.samples.get("held")).toEqual({ d: 1, kind: "clock", step: 1 });
});

test("a clock pulse that ends during settling still records the D that changed Q", async () => {
  await open({
    components: [
      { id: "clock", type: "CLOCK" }, { id: "memory", type: "DFF", initial: 0 },
      { id: "enable", type: "NOT" }, { id: "pulse", type: "AND" },
    ],
    wires: [
      wire("memory", "enable", "in", "q"), wire("clock", "pulse", "a"), wire("enable", "pulse", "b"),
      wire("pulse", "memory", "clk"), wire("enable", "memory", "d"),
    ],
  });
  await model.stepClock();
  expect(["memory", "pulse", "enable"].map((id) => model.signalOf(id)), "Q going high shuts off the pulse in the same step").toEqual([1, 0, 0]);
  expect(model.getState().history.samples.get("memory")).toEqual({ d: 1, kind: "clock", step: 1 });
});

test("rapid bit edits change only their own lane and record each new value once", async () => {
  await open({
    components: [{ id: "data", type: "INPUT", width: 4, initial: "0101" }, { id: "result", type: "OUTPUT", width: 4 }],
    wires: [wire("data", "result", "in")],
  });
  await Promise.all([
    model.setInputBit("data", 3, "1"), model.setInputBit("data", 1, "X"),
    model.setInputBit("data", 0, "0"), model.setInputBit("data", 0, "0"),
  ]);
  const { draft, definitions, history, canUndo } = model.getState();
  expect(history.readings.map(({ levels }) => signalValue(draft, definitions, levels, pin("result", "in"))))
    .toEqual(["0101", "1101", "11X1", "11X0"]);
  expect(canUndo).toBe(false);
});

test("pinned lanes are distinct, follow a rename and drop out when the part is gone", async () => {
  await open({
    components: [{ id: "data", type: "INPUT", width: 4, initial: "0001" }, { id: "split", type: "SPLIT", width: 4 }],
    wires: [wire("data", "split", "in")],
  });
  model.togglePinned(pin("split", "bit0"));
  model.togglePinned(pin("split", "bit3"));
  await model.setInputValue("data", "X010");
  const { draft, definitions, history, pinned } = model.getState();
  expect(history.readings.map(({ levels }) => pinned.map((lane) => signalValue(draft, definitions, levels, lane))))
    .toEqual([[1, 0], [0, "X"]]);
  await model.resetSimulation();
  expect(model.getState().pinned).toEqual([pin("split", "bit0"), pin("split", "bit3")]);
  model.togglePinned(pin("split", "bit0"));
  model.startRename("split");
  model.editName("lanes");
  await model.commitRename();
  expect(model.getState().pinned).toEqual([pin("lanes", "bit3")]);
  model.select({ kind: "component", id: "lanes" });
  await model.removeSelection();
  expect(model.getState().pinned).toEqual([]);
});

test("an explanation crosses linked placements to the deciding input or an open pin", async () => {
  const child: AuthoringCircuit = {
    components: [
      { id: "left", type: "INPUT" }, { id: "right", type: "INPUT" },
      { id: "gate", type: "AND" }, { id: "answer", type: "OUTPUT" },
    ],
    wires: [wire("left", "gate", "a"), wire("right", "gate", "b"), wire("gate", "answer", "in")],
  };
  await open({
    components: [
      { id: "enable", type: "INPUT", initial: 0 }, { id: "data", type: "INPUT", initial: 1 },
      { id: "inner", type: "SUBCIRCUIT", circuitId: "child" }, { id: "outer", type: "SUBCIRCUIT", circuitId: "child" },
      { id: "result", type: "OUTPUT" },
    ],
    wires: [
      wire("enable", "inner", "left"), wire("data", "outer", "left"),
      wire("inner", "outer", "right", "answer"), wire("outer", "result", "in", "answer"),
    ],
  }, { child: { name: "Mask", revision: "original", netlist: child } });
  const trace = () => explainSignal(model.getState(), pin("result", "in"))!;
  expect(model.signalOf("result")).toBe(0);
  expect(trace().components).toEqual(new Set(["enable", "inner", "outer", "result"]));
  expect(trace().wires).toEqual(new Set(["inner.left", "outer.right", "result.in"]));
  expect(trace().openPins.size).toBe(0);
  await model.toggleInput("enable");
  expect(model.signalOf("result")).toBe("X");
  expect(trace().openPins).toEqual(new Set(["inner.right"]));
  expect(trace().reasons.map(({ subject }) => subject)).toContain("inner.right");
});

describe("explaining a placed flip-flop", () => {
  const flip: AuthoringCircuit = {
    components: [
      { id: "T", type: "INPUT" }, { id: "Clock", type: "CLOCK" }, { id: "Flip", type: "XOR" }, { id: "Bit", type: "DFF", initial: 0 },
      { id: "Q", type: "OUTPUT" }, { id: "Tick", type: "OUTPUT" },
    ],
    wires: [
      wire("T", "Flip", "a"), wire("Bit", "Flip", "b", "q"), wire("Flip", "Bit", "d"), wire("Clock", "Bit", "clk"),
      wire("Bit", "Q", "in", "q"), wire("Clock", "Tick", "in"),
    ],
  };
  const pair: AuthoringCircuit = {
    components: [
      { id: "Clock", type: "CLOCK" }, { id: "Count", type: "INPUT" },
      { id: "Bit0", type: "SUBCIRCUIT", circuitId: "flip" }, { id: "Bit1", type: "SUBCIRCUIT", circuitId: "flip" },
      { id: "Q", type: "OUTPUT" }, { id: "Tick", type: "OUTPUT" },
    ],
    wires: [
      wire("Count", "Bit0", "T"), wire("Bit0", "Bit1", "T", "Q"), wire("Clock", "Bit0", "Clock"), wire("Clock", "Bit1", "Clock"),
      wire("Bit1", "Q", "in", "Q"), wire("Bit1", "Tick", "in", "Tick"),
    ],
  };
  const definitions: Definitions = {
    flip: { name: "T flip-flop", revision: "original", netlist: flip }, pair: { name: "Pair", revision: "original", netlist: pair },
  };
  const parent: AuthoringCircuit = {
    components: [
      { id: "One", type: "INPUT", initial: 1 }, { id: "Main", type: "CLOCK" },
      { id: "Bit1", type: "SUBCIRCUIT", circuitId: "flip" }, { id: "Pair", type: "SUBCIRCUIT", circuitId: "pair" },
      { id: "Loose", type: "SUBCIRCUIT", circuitId: "flip" },
    ],
    wires: [
      wire("One", "Bit1", "T"), wire("Main", "Bit1", "Clock"), wire("One", "Pair", "Count"), wire("Main", "Pair", "Clock"),
      wire("One", "Loose", "T"),
    ],
  };
  const why = (component: string, output: string) => explainSignal(model.getState(), pin(component, output))!;
  const step = async (times: number) => {
    for (let i = 0; i < times; i++) await model.stepClock();
  };

  test("names the path, the stored bit and the step it changed", async () => {
    await open(parent, definitions);
    expect(why("Bit1", "Q").reasons).toEqual([
      { subject: "Bit1 / Bit · Q = 0", text: "Q hasn’t changed since this run started. D is 1 now." },
    ]);
    await step(4);
    expect(why("Bit1", "Q").reasons).toEqual([
      { subject: "Bit1 / Bit · Q = 0", text: "Q last changed at step 3. The rising edge sampled D = 0. D has moved on to 1." },
    ]);
    expect(why("Pair", "Q").reasons).toEqual([
      { subject: "Pair / Bit1 / Bit · Q = 1", text: "Q last changed at step 3. The rising edge sampled D = 1." },
    ]);
    await model.openSubcircuit("Pair", { netlist: pair, positions: new Map(pair.components.map(({ id }, index) => [id, { x: 150 * index, y: 120 }])) },
      { definitions: { flip: definitions.flip }, rootId: "pair" });
    expect(why("Bit1", "Q").reasons, "an opened part starts a run of its own from the parent's bit").toEqual([
      { subject: "Bit1 / Bit · Q = 1", text: "Q hasn’t changed since this run started. D is 1 now." },
    ]);
    await model.returnToParent(async () => definitions);
    expect(why("Pair", "Q").reasons[0].text).toContain("at step 3");
    await model.resetSimulation();
    expect(why("Pair", "Q").reasons[0]).toEqual(
      { subject: "Pair / Bit1 / Bit · Q = 0", text: "Q hasn’t changed since this run started. D is 0 now." });
  });

  test("follows a linked clock out to the parent's wire, or to the open pin", async () => {
    await open(parent, definitions);
    await step(3);
    const nested = why("Pair", "Tick");
    expect(nested.reasons).toEqual([{ subject: "Main = 1", text: "Clock level after step 3." }]);
    expect(nested.wires).toEqual(new Set(["Pair.Clock"]));
    expect(nested.components).toEqual(new Set(["Pair", "Main"]));
    const loose = why("Loose", "Tick");
    expect(loose.reasons).toEqual([{ subject: "Loose.Clock", text: "Nothing is connected, so it reads X." }]);
    expect(loose.openPins).toEqual(new Set(["Loose.Clock"]));
  });
});

test("a split lane follows only its own join pin inside a nested linked circuit", async () => {
  const pair: AuthoringCircuit = {
    components: [
      { id: "data", type: "INPUT" }, { id: "join", type: "JOIN", width: 2 },
      { id: "word", type: "OUTPUT", width: 2 },
    ],
    wires: [wire("data", "join", "bit0"), wire("join", "word", "in")],
  };
  const wrapper: AuthoringCircuit = {
    components: [
      { id: "source", type: "INPUT" }, { id: "pair", type: "SUBCIRCUIT", circuitId: "pair" },
      { id: "word", type: "OUTPUT", width: 2 },
    ],
    wires: [wire("source", "pair", "data"), wire("pair", "word", "in", "word")],
  };
  await open({
    components: [
      { id: "enable", type: "INPUT", initial: 1 }, { id: "box", type: "SUBCIRCUIT", circuitId: "wrapper" },
      { id: "lanes", type: "SPLIT", width: 2 },
    ],
    wires: [wire("enable", "box", "source"), wire("box", "lanes", "in", "word")],
  }, {
    pair: { name: "Pair", revision: "original", netlist: pair },
    wrapper: { name: "Wrapper", revision: "original", netlist: wrapper },
  });
  const state = model.getState();
  const low = explainSignal(state, pin("lanes", "bit0"))!;
  const high = explainSignal(state, pin("lanes", "bit1"))!;
  expect(low.wires).toEqual(new Set(["lanes.in", "box.source"]));
  expect(low.reasons.map(({ subject }) => subject)).toEqual(["enable = 1"]);
  expect(high.wires).toEqual(new Set(["lanes.in"]));
  expect(high.reasons.map(({ subject }) => subject)).toEqual(["box / pair / join.bit1"]);
});

test("submitting the displayed bus word again leaves History unchanged", async () => {
  await open({ components: [{ id: "data", type: "INPUT", width: 4, initial: "0000" }], wires: [] });
  await model.setInputValue("data", "10X1");
  await model.setInputValue("data", "10X1");
  expect(model.getState().history.readings.map(({ kind }) => kind)).toEqual(["start", "input"]);
});

test("a long explanation still names the unconnected pin inside a linked circuit", async () => {
  const gates = Array.from({ length: 24 }, (_, i) => ({ id: `stage${i}`, type: "NOT" as const }));
  const inverters: AuthoringCircuit = {
    components: [...gates, { id: "result", type: "OUTPUT" }],
    wires: gates.map(({ id }, i) => wire(id, gates[i + 1]?.id ?? "result", "in")),
  };
  await open({
    components: [{ id: "chain", type: "SUBCIRCUIT", circuitId: "inverters" }, { id: "shown", type: "OUTPUT" }],
    wires: [wire("chain", "shown", "in", "result")],
  }, { inverters: { name: "Inverters", revision: "original", netlist: inverters } });
  expect(model.signalOf("shown")).toBe("X");
  const trace = explainSignal(model.getState(), pin("shown", "in"))!;
  expect(trace.reasons.map(({ subject }) => subject)).toContain("chain / stage0.in");
});
