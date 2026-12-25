import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createEngineCore, createLocalEngine } from "../engine/engine-core";
import type { CircuitEngine } from "../engine/circuit-engine";
import type { AuthoringCircuit, Circuit, Kind, Wire } from "../../engine/types";
import { canResetSimulation, createEditorModel, followsParent, GRID_STEP, statusText, type EditorModel } from "./editor-model";
import { extractCircuit } from "./extract-circuit";
import { componentsInBox } from "./layout";
import type { Definitions } from "./subcircuit-pins";

let model: EditorModel;
let engine: CircuitEngine;

beforeEach(() => {
  engine = createLocalEngine(createEngineCore());
  model = createEditorModel(engine);
});

afterEach(() => {
  vi.useRealTimers();
});

async function place(kind: Kind, id: string | undefined, x: number, y: number) {
  model.openPicker({ x, y });
  await model.place(kind);
  if (id) model.editName(id);
  await model.commitRename();
}

async function wire(source: string, target: string, input: string) {
  await model.startWiring({ component: source, pin: "out" }, "pointer");
  await model.finishWiring({ component: target, pin: input }, { x: 0, y: 0 });
}

async function buildHalfAdder() {
  await place("INPUT", undefined, 110, 165);
  await place("INPUT", undefined, 110, 330);
  await place("XOR", "xor", 340, 165);
  await place("AND", "and", 340, 330);
  await place("OUTPUT", "Sum", 570, 165);
  await place("OUTPUT", "Carry", 570, 330);
  await wire("A", "xor", "a");
  await wire("B", "xor", "b");
  await wire("A", "and", "a");
  await wire("B", "and", "b");
  await wire("xor", "Sum", "in");
  await wire("and", "Carry", "in");
}

const outputs = () => [model.signalOf("Sum"), model.signalOf("Carry")];

describe("placing components", () => {
  test("an input lands where the picker opened and starts low", async () => {
    model.openPicker({ x: 200, y: 160 });
    await model.place("INPUT");

    const { draft } = model.getState();
    expect(draft.netlist.components).toEqual([{ id: "A", type: "INPUT", initial: 0 }]);
    expect(draft.positions.get("A")).toEqual({ x: 146, y: 160 });
    expect(model.signalOf("A")).toBe(0);
  });

  test("a placed component opens for naming and takes the typed ID", async () => {
    model.openPicker({ x: 400, y: 160 });
    await model.place("XOR");
    expect(model.getState().interaction).toMatchObject({ kind: "renaming", id: "XOR1", text: "XOR1" });

    model.editName("xor");
    await model.commitRename();

    const { draft, interaction, selection } = model.getState();
    expect(draft.netlist.components.map(({ id }) => id)).toEqual(["xor"]);
    expect(draft.positions.has("xor")).toBe(true);
    expect(interaction.kind).toBe("idle");
    expect(selection).toEqual({ kind: "component", id: "xor" });
  });

  test("an ID the engine rejects keeps the field open with the reason", async () => {
    model.openPicker({ x: 400, y: 160 });
    await model.place("OUTPUT");
    model.editName("1st");

    expect(await model.commitRename()).toBe(false);

    const { draft, interaction, notice } = model.getState();
    expect(draft.netlist.components.map(({ id }) => id)).toEqual(["OUT1"]);
    expect(interaction).toMatchObject({ kind: "renaming", id: "OUT1", text: "1st", rejections: 1 });
    expect(notice).toMatchObject({ tone: "error", message: expect.stringMatching(/invalid component ID "1st"/) });
  });

  test("a corrected ID closes the field and hides the reason it was rejected", async () => {
    model.openPicker({ x: 400, y: 160 });
    await model.place("OUTPUT");
    model.editName("1st");
    await model.commitRename();

    model.editName("Sum");
    await model.commitRename();

    expect(model.getState().draft.netlist.components.map(({ id }) => id)).toEqual(["Sum"]);
    expect(model.getState().notice).toBeUndefined();
  });
});

describe("placing without a double-click", () => {
  test("the picker opens beside the selection, or in the middle of the view below the components there", async () => {
    await place("INPUT", undefined, 120, 165);

    model.openPickerNear({ viewCenter: { x: 480, y: 240 } });
    expect(model.getState().interaction).toEqual({ kind: "picking", at: { x: 310, y: 165 } });

    model.select(undefined);
    model.openPickerNear({ viewCenter: { x: 480, y: 240 } });
    expect(model.getState().interaction).toEqual({ kind: "picking", at: { x: 480, y: 240 } });

    model.openPickerNear({ viewCenter: { x: 130, y: 170 } });
    expect(model.getState().interaction).toEqual({ kind: "picking", at: { x: 130, y: 280 } });
  });
});

describe("wiring and simulating", () => {
  test("a new DFF declares a starting signal of 0 and wires from q to a gate and back to d", async () => {
    await place("DFF", "memory", 180, 165);
    await place("NOT", "invert", 410, 165);
    expect(model.getState().draft.netlist.components[0]).toEqual({ id: "memory", type: "DFF", initial: 0 });
    expect(model.signalOf("memory")).toBe(0);

    await model.activatePin({ component: "invert", pin: "in" });
    await model.activatePin({ component: "memory", pin: "q" });
    await wire("invert", "memory", "d");

    expect(model.getState().draft.netlist.wires).toEqual([
      { from: { component: "memory", pin: "q" }, to: { component: "invert", pin: "in" } },
      { from: { component: "invert", pin: "out" }, to: { component: "memory", pin: "d" } },
    ]);
  });

  test("a saved DFF without a declared starting signal still starts at X", async () => {
    const components: Circuit["components"] = [{ id: "memory", type: "DFF" }, { id: "clock", type: "CLOCK" }];
    await model.openDraft({
      netlist: { components, wires: [] }, positions: new Map(components.map(({ id }, index) => [id, { x: 120, y: 120 * (index + 1) }])),
    });
    expect(model.signalOf("memory")).toBe("X");
    await model.resetSimulation();
    expect(model.signalOf("memory")).toBe("X");
  });

  test("clock steps settle a flip-flop on rising edges and advance all clocks together", async () => {
    await place("CLOCK", "clock", 110, 165);
    await place("CLOCK", "other", 110, 330);
    await place("DFF", "memory", 410, 165);
    await place("NOT", "invert", 410, 330);
    await model.setInitial("memory", 0);
    await wire("clock", "memory", "clk");
    await model.activatePin({ component: "memory", pin: "q" });
    await model.activatePin({ component: "invert", pin: "in" });
    await wire("invert", "memory", "d");
    const signals = () => ["clock", "other", "memory"].map((id) => model.signalOf(id));
    const draft = model.getState().draft;

    expect(signals()).toEqual([0, 0, 0]);
    await model.stepClock();
    expect(signals()).toEqual([1, 1, 1]);
    await model.stepClock();
    expect(signals()).toEqual([0, 0, 1]);
    await model.stepClock();
    expect(signals()).toEqual([1, 1, 0]);
    expect(model.getState().draft).toBe(draft);
  });

  test("pausing a slow automatic clock step lets it finish without queuing further steps", async () => {
    await place("CLOCK", "clock", 110, 165);
    vi.useFakeTimers();
    const step = engine.stepClock;
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    const steps = vi.spyOn(engine, "stepClock").mockImplementationOnce(async () => {
      await delayed;
      return step();
    });

    model.playClock();
    await vi.advanceTimersByTimeAsync(500);
    expect(steps).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1500);
    expect(steps).toHaveBeenCalledTimes(1);
    expect(model.signalOf("clock")).toBe(0);

    model.pauseClock();
    expect(model.getState().playing).toBe(false);
    release();
    await vi.advanceTimersByTimeAsync(1500);
    await model.settled();
    expect(model.signalOf("clock")).toBe(1);
    expect(steps).toHaveBeenCalledTimes(1);

    const manual = model.stepClock();
    await vi.advanceTimersByTimeAsync(1);
    await manual;
    expect(model.signalOf("clock")).toBe(0);
    model.playClock();
    await vi.advanceTimersByTimeAsync(501);
    expect(model.signalOf("clock")).toBe(1);
    model.pauseClock();
  });

  test("pausing while a clock step waits behind a slow input change adds no step", async () => {
    await place("CLOCK", "clock", 110, 165);
    await place("INPUT", "A", 110, 330);
    vi.useFakeTimers();
    const setInputs = engine.setInputs;
    let release!: () => void;
    const delayed = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(engine, "setInputs").mockImplementationOnce(async (changes) => {
      await delayed;
      return setInputs(changes);
    });
    const steps = vi.spyOn(engine, "stepClock");

    void model.toggleInput("A");
    model.playClock();
    await vi.advanceTimersByTimeAsync(500);
    model.pauseClock();
    release();
    await vi.advanceTimersByTimeAsync(1500);
    expect(model.signalOf("A")).toBe(1);
    expect(steps).not.toHaveBeenCalled();
    expect(model.signalOf("clock")).toBe(0);
  });

  test("a netlist edit carries a renamed input at its live value without clocking a fresh flip-flop", async () => {
    await place("INPUT", "pulse", 120, 165);
    await place("INPUT", "data", 120, 330);
    await place("CLOCK", "clock", 340, 330);
    await place("DFF", "memory", 560, 165);
    await model.setInitial("data", 1);
    await model.setInitial("memory", 0);
    await wire("pulse", "memory", "clk");
    await wire("data", "memory", "d");

    await model.toggleInput("pulse");
    expect([model.signalOf("pulse"), model.signalOf("memory"), model.signalOf("clock")]).toEqual([1, 1, 0]);
    await model.stepClock();
    model.startRename("pulse");
    model.editName("renamed");
    await model.commitRename();
    expect([model.signalOf("renamed"), model.signalOf("memory"), model.signalOf("clock")]).toEqual([1, 0, 0]);

    await model.setInitial("renamed", "X");
    expect(model.signalOf("renamed")).toBe("X");
    await model.undo();
    expect(model.signalOf("renamed")).toBe(0);
    await model.redo();
    expect(model.signalOf("renamed")).toBe("X");
  });

  test("reset restores declared signals and low clocks without changing the draft or edit history", async () => {
    await place("INPUT", "data", 110, 165);
    await place("CLOCK", "clock", 110, 330);
    await place("DFF", "memory", 410, 165);
    await model.setInitial("data", 1);
    await model.setInitial("memory", 1);
    await wire("clock", "memory", "clk");
    await wire("data", "memory", "d");
    await model.setInitial("memory", 0);
    await model.stepClock();
    await model.toggleInput("data");
    const signals = () => ["data", "clock", "memory"].map((id) => model.signalOf(id));
    const draft = model.getState().draft;
    expect(signals()).toEqual([0, 1, 1]);

    await model.resetSimulation();
    expect(signals()).toEqual([1, 0, 0]);
    expect(model.getState().draft).toBe(draft);
    await model.undo();
    expect(signals()).toEqual([1, 0, 1]);
    await model.redo();
    expect(signals()).toEqual([1, 0, 0]);
  });

  test("an input driving unstable sequential feedback reports the error and keeps the previous signals", async () => {
    const components: Circuit["components"] = [
      { id: "pulse", type: "INPUT", initial: 0 },
      { id: "first", type: "DFF", initial: 0 }, { id: "second", type: "DFF", initial: 0 },
      { id: "flip_first", type: "NOT" }, { id: "flip_second", type: "NOT" },
      { id: "different", type: "XOR" }, { id: "same", type: "NOT" },
      { id: "enable_first", type: "AND" }, { id: "enable_second", type: "AND" },
    ];
    const connections: [string, Wire["from"]["pin"], string, Wire["to"]["pin"]][] = [
      ["first", "q", "flip_first", "in"], ["flip_first", "out", "first", "d"],
      ["second", "q", "flip_second", "in"], ["flip_second", "out", "second", "d"],
      ["first", "q", "different", "a"], ["second", "q", "different", "b"], ["different", "out", "same", "in"],
      ["pulse", "out", "enable_first", "a"], ["same", "out", "enable_first", "b"], ["enable_first", "out", "first", "clk"],
      ["pulse", "out", "enable_second", "a"], ["different", "out", "enable_second", "b"], ["enable_second", "out", "second", "clk"],
    ];
    await model.openDraft({
      netlist: {
        components,
        wires: connections.map(([source, output, target, input]) => ({
          from: { component: source, pin: output }, to: { component: target, pin: input },
        })),
      },
      positions: new Map(components.map(({ id }, index) => [
        id, { x: 120 * (index % 3 + 1), y: 120 * (Math.floor(index / 3) + 1) },
      ])),
    });

    await model.toggleInput("pulse");
    expect(statusText(model.getState())).toMatch(/did not stabilize/);
    expect(["pulse", "first", "second"].map((id) => model.signalOf(id))).toEqual([0, 0, 0]);
  });

  test("a half adder built on the canvas follows its truth table", async () => {
    await buildHalfAdder();
    expect(model.getState().draft.netlist.wires).toHaveLength(6);

    expect(outputs()).toEqual([0, 0]);
    await model.toggleInput("B");
    expect(outputs()).toEqual([1, 0]);
    await model.toggleInput("A");
    expect(outputs()).toEqual([0, 1]);
    await model.toggleInput("B");
    expect(outputs()).toEqual([1, 0]);
  });
});

describe("wire targets and rejected wires", () => {
  beforeEach(async () => {
    await place("INPUT", undefined, 120, 165);
    await place("INPUT", undefined, 120, 330);
    await place("XOR", "xor", 380, 165);
    await place("OUTPUT", "Sum", 650, 165);
  });

  const verdict = (id: string, pin: string) => {
    const { interaction } = model.getState();
    if (interaction.kind !== "wiring") throw new Error("no wire is being drawn");
    const target = interaction.targets.get(`${id}.${pin}`);
    return target && (target.reason === null ? "compatible" : "blocked");
  };

  test("starting a wire marks which pins could take it", async () => {
    await model.startWiring({ component: "A", pin: "out" }, "pointer");
    await model.settled();

    expect([verdict("xor", "a"), verdict("xor", "b"), verdict("Sum", "in")])
      .toEqual(["compatible", "compatible", "compatible"]);
    expect(verdict("B", "out")).toBe("blocked");
    expect(verdict("A", "out")).toBeUndefined();
  });

  test("starting from an input checks each driver independently and rejects feedback", async () => {
    await place("NOT", "invert", 540, 330);
    await wire("xor", "invert", "in");
    await model.startWiring({ component: "xor", pin: "a" }, "pointer");
    await model.settled();

    expect([verdict("A", "out"), verdict("B", "out")]).toEqual(["compatible", "compatible"]);
    const { interaction } = model.getState();
    if (interaction.kind !== "wiring") throw new Error("no wire is being drawn");
    expect(interaction.targets.get("invert.out")?.reason).toContain("combinational cycle");
  });

  test("a second driver for an input pin is rejected and leaves the circuit as it was", async () => {
    await wire("A", "xor", "a");
    const before = model.getState().draft;

    await wire("B", "xor", "a");

    const { draft, notice, interaction } = model.getState();
    expect(draft).toBe(before);
    expect(notice).toMatchObject({ tone: "error", message: "multiple drivers for xor.a" });
    expect(interaction.kind).toBe("idle");
  });

  test("a wire dropped on empty canvas is canceled", async () => {
    await model.startWiring({ component: "B", pin: "out" }, "pointer");
    await model.finishWiring(undefined, { x: 520, y: 420 });

    expect(model.getState().draft.netlist.wires).toEqual([]);
    expect(model.getState().notice).toMatchObject({ tone: "info", at: { x: 520, y: 420 } });
  });
});

describe("removing", () => {
  test("removing a gate removes its wires and leaves its output unknown", async () => {
    await buildHalfAdder();
    await model.toggleInput("A");
    await model.toggleInput("B");

    model.select({ kind: "component", id: "and" });
    await model.removeSelection();

    const { draft, selection } = model.getState();
    expect(draft.netlist.components.map(({ id }) => id)).toEqual(["A", "B", "xor", "Sum", "Carry"]);
    expect(draft.netlist.wires).toHaveLength(3);
    expect(draft.positions.has("and")).toBe(false);
    expect(selection).toBeUndefined();
    expect(outputs()).toEqual([0, "X"]);
    expect([model.signalOf("A"), model.signalOf("B")]).toEqual([1, 1]);
  });

  test("removing a wire leaves the input it drove unknown", async () => {
    await buildHalfAdder();
    const sumWire = model.getState().draft.netlist.wires.find(({ to }) => to.component === "Sum")!;

    model.select({ kind: "wire", wire: sumWire });
    await model.removeSelection();

    expect(model.getState().draft.netlist.wires).toHaveLength(5);
    expect(outputs()).toEqual(["X", 0]);
  });
});

describe("undo and redo", () => {
  const ids = () => model.getState().draft.netlist.components.map(({ id }) => id);
  const positionOf = (id: string) => model.getState().draft.positions.get(id);

  test("a drag is one step that undo puts back and redo moves again", async () => {
    await buildHalfAdder();
    const placed = positionOf("xor");

    model.dragComponent("xor", { x: 300, y: 200 });
    model.dragComponent("xor", { x: 320, y: 220 });
    model.dropComponent();
    expect(positionOf("xor")).toEqual({ x: 320, y: 220 });

    await model.undo();
    expect(positionOf("xor")).toEqual(placed);
    await model.redo();
    expect(positionOf("xor")).toEqual({ x: 320, y: 220 });
  });

  test("undo steps back through wiring and placement to an empty canvas, and redo replays it", async () => {
    await place("INPUT", undefined, 120, 165);
    await place("OUTPUT", "Y", 420, 165);
    await wire("A", "Y", "in");
    await model.toggleInput("A");
    expect(model.signalOf("Y")).toBe(1);

    await model.undo();
    expect(model.getState().draft.netlist.wires).toEqual([]);
    expect(model.signalOf("Y")).toBe("X");
    expect(model.signalOf("A")).toBe(1);
    await model.undo();
    expect(ids()).toEqual(["A"]);
    await model.undo();
    expect(ids()).toEqual([]);
    expect(model.getState().canUndo).toBe(false);

    for (let step = 0; step < 3; step++) await model.redo();
    expect(ids()).toEqual(["A", "Y"]);
    expect(model.signalOf("Y")).toBe(0);
    expect(model.getState().canRedo).toBe(false);
  });

  test("a move that ends where it started leaves nothing to undo", async () => {
    await place("OUTPUT", "Y", 420, 0);
    const placed = positionOf("Y")!;

    model.dragComponent("Y", { x: placed.x + 40, y: placed.y });
    model.dragComponent("Y", placed);
    model.dropComponent();
    model.nudgeComponent("Y", { x: 0, y: -1 });
    expect(positionOf("Y"), "it already touches the top edge of the canvas").toEqual(placed);

    await model.undo();
    expect(ids()).toEqual([]);
  });

  test("undoing a rename restores the old ID and keeps the input's value", async () => {
    await place("INPUT", undefined, 120, 165);
    await model.toggleInput("A");
    model.startRename("A");
    model.editName("In");
    await model.commitRename();
    expect([ids(), model.signalOf("In")]).toEqual([["In"], 1]);

    await model.undo();
    expect([ids(), model.signalOf("A")]).toEqual([["A"], 1]);
    await model.redo();
    expect([ids(), model.signalOf("In")]).toEqual([["In"], 1]);
  });

  test("a new edit after undo discards the steps that were undone", async () => {
    await place("INPUT", undefined, 120, 165);
    await place("INPUT", undefined, 120, 330);
    await model.undo();

    await place("OUTPUT", undefined, 420, 165);

    expect(model.getState().canRedo).toBe(false);
    expect(ids()).toEqual(["A", "OUT1"]);
  });
});

describe("a name still being typed when another action starts", () => {
  test("is kept, and the action aimed at the component before the rename still reaches it", async () => {
    model.openPicker({ x: 200, y: 160 });
    await model.place("INPUT");
    model.editName("Go");

    const settling = model.settleRename();
    const toggling = model.toggleInput("A");
    await Promise.all([settling, toggling]);

    expect(model.getState().draft.netlist.components.map(({ id }) => id)).toEqual(["Go"]);
    expect(model.signalOf("Go")).toBe(1);
    expect(model.getState().interaction.kind).toBe("idle");
  });

  test("is discarded when the engine rejects it, leaving the reason visible", async () => {
    model.openPicker({ x: 200, y: 160 });
    await model.place("INPUT");
    model.editName("9lives");

    await model.settleRename();

    const { draft, interaction, notice, selection } = model.getState();
    expect(draft.netlist.components.map(({ id }) => id)).toEqual(["A"]);
    expect(interaction.kind).toBe("idle");
    expect(selection).toEqual({ kind: "component", id: "A" });
    expect(notice?.message).toMatch(/invalid component ID "9lives"/);
  });
});

describe("keyboard editing", () => {
  beforeEach(async () => {
    await place("INPUT", undefined, 120, 165);
    await place("OUTPUT", "Y", 420, 165);
  });

  test("Enter on one pin starts a wire and Enter on another connects it", async () => {
    await model.activatePin({ component: "A", pin: "out" });
    expect(model.getState().interaction).toMatchObject({ kind: "wiring", source: "keyboard" });

    await model.activatePin({ component: "Y", pin: "in" });

    expect(model.getState().draft.netlist.wires).toEqual([
      { from: { component: "A", pin: "out" }, to: { component: "Y", pin: "in" } },
    ]);
    expect(model.signalOf("Y")).toBe(0);
  });

  test("Enter on the anchor pin again cancels the wire", async () => {
    await model.activatePin({ component: "A", pin: "out" });
    await model.activatePin({ component: "A", pin: "out" });

    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().draft.netlist.wires).toEqual([]);
    expect(model.getState().notice).toBeUndefined();
  });

  test("Esc backs out of the picker, then a pending wire, then the selection", async () => {
    model.select({ kind: "component", id: "Y" });
    model.openPicker({ x: 300, y: 300 });
    model.backOut();
    expect(model.getState().interaction.kind).toBe("idle");

    await model.activatePin({ component: "A", pin: "out" });
    model.backOut();
    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().notice?.message).toBe("Wire canceled.");

    model.select({ kind: "component", id: "Y" });
    model.backOut();
    expect(model.getState().selection).toBeUndefined();
  });

  test("an arrow key moves the component one grid step, and undo moves it back", async () => {
    const placed = model.getState().draft.positions.get("Y")!;

    model.nudgeComponent("Y", { x: 0, y: 1 });
    expect(model.getState().draft.positions.get("Y")).toEqual({ x: placed.x, y: placed.y + 12 });

    await model.undo();
    expect(model.getState().draft.positions.get("Y")).toEqual(placed);
  });
});

describe("the status line", () => {
  const status = () => statusText(model.getState());

  test("guides each step of building a circuit", async () => {
    expect(status()).toBe("Choose a part from the dock, or press A to find one.");
    model.openPicker({ x: 120, y: 165 });
    expect(status()).toBe("Choose a component to place it at the pointer.");
    await model.place("INPUT");
    expect(status()).toBe("Type an ID, then press Enter. Press Esc to keep the current ID.");
    await model.commitRename();
    expect(status()).toBe("A selected.");
    await place("OUTPUT", "Y", 420, 165);
    await model.startWiring({ component: "A", pin: "out" }, "pointer");
    expect(status()).toBe("Connect A.out to a highlighted pin. Press Esc to cancel.");
    await model.finishWiring({ component: "Y", pin: "in" }, { x: 0, y: 0 });
    expect(status()).toBe("A.out → Y.in carries 0.");
    await model.toggleInput("A");
    expect(status()).toBe("A is 1.");
    model.select(undefined);
    expect(status()).toBe("Drag a component to move it. Drag from a pin to wire it.");
  });
});

test("wires linked pins by their actual direction and keeps their output levels separate", async () => {
  const definition = {
    name: "Named pass-through",
    revision: "saved-revision",
    netlist: {
      components: [{ id: "out", type: "INPUT", initial: 1 }, { id: "reference", type: "INPUT" },
        { id: "in", type: "OUTPUT" }, { id: "zero", type: "OUTPUT" }],
      wires: [
        { from: { component: "out", pin: "out" }, to: { component: "in", pin: "in" } },
        { from: { component: "reference", pin: "out" }, to: { component: "zero", pin: "in" } },
      ],
    },
  } as const;
  const resolution = {
    pass: { ...definition, netlist: { components: [...definition.netlist.components], wires: [...definition.netlist.wires] } },
  };
  model.openPicker({ x: 290, y: 120 });
  await model.placeSubcircuit("pass", resolution);
  await model.commitRename();
  model.openPicker({ x: 520, y: 120 });
  await model.placeSubcircuit("pass", resolution);
  await model.commitRename();
  await model.undo();
  expect(model.getState().draft.netlist.components.map(({ id }) => id)).toEqual(["SUBCIRCUIT1"]);
  await model.redo();
  await place("INPUT", "high", 100, 160);
  await place("INPUT", "low", 100, 260);
  await place("OUTPUT", "value", 760, 160);
  await place("OUTPUT", "zero", 760, 260);

  await wire("high", "SUBCIRCUIT1", "out");
  await wire("low", "SUBCIRCUIT2", "reference");
  await model.toggleInput("high");
  const source = { component: "SUBCIRCUIT1", pin: "in" };
  const target = { component: "SUBCIRCUIT2", pin: "out" };
  await model.activatePin(target);
  await model.settled();
  const preview = model.getState().interaction;
  expect(preview.kind === "wiring" && preview.targets.get("SUBCIRCUIT1.in")?.reason).toBeNull();
  await model.activatePin(source);
  expect(model.getState().draft.netlist.wires).toContainEqual({ from: source, to: target });

  await model.activatePin({ component: "SUBCIRCUIT2", pin: "in" });
  await model.activatePin({ component: "value", pin: "in" });
  await model.activatePin({ component: "SUBCIRCUIT2", pin: "zero" });
  await model.activatePin({ component: "zero", pin: "in" });
  expect([model.signalOf("value"), model.signalOf("zero")]).toEqual([1, 0]);
  expect(statusText(model.getState())).toContain("SUBCIRCUIT2.zero → zero.in carries 0");
  await model.activatePin({ component: "low", pin: "out" });
  await model.settled();
  const duplicate = model.getState().interaction;
  expect(duplicate.kind === "wiring" && duplicate.targets.get("SUBCIRCUIT2.out")?.reason).toContain("multiple drivers");
});

test("redoing a component deletion clears a selected wire with the draft change", async () => {
  await place("INPUT", "source", 100, 150);
  await place("OUTPUT", "target", 300, 150);
  await wire("source", "target", "in");
  model.select({ kind: "component", id: "source" });
  await model.removeSelection();
  await model.undo();
  const restored = model.getState().draft.netlist.wires[0];
  model.select({ kind: "wire", wire: restored });
  model.subscribe(() => {
    const { draft, selection } = model.getState();
    if (selection?.kind === "wire") expect(draft.netlist.wires).toContain(selection.wire);
  });
  await model.redo();
  expect(model.getState().selection).toBeUndefined();
});

const endpoint = (component: string, pin: string) => ({ component, pin });
const link = (source: string, output: string, target: string, input: string) =>
  ({ from: endpoint(source, output), to: endpoint(target, input) });

const child: AuthoringCircuit = {
  components: [
    { id: "in", type: "INPUT" }, { id: "invert", type: "NOT" }, { id: "out", type: "OUTPUT" },
  ],
  wires: [link("in", "out", "invert", "in"), link("in", "out", "out", "in")],
};

const resolvedChild = (netlist = child, revision = "original"): Definitions =>
  ({ child: { name: "Signal driver", netlist, revision } });

const linkedParent: AuthoringCircuit = {
  components: [
    { id: "live", type: "INPUT", initial: 0 }, { id: "clock", type: "CLOCK" },
    { id: "held", type: "DFF", initial: 0 }, { id: "placement", type: "SUBCIRCUIT", circuitId: "child" },
    { id: "result", type: "OUTPUT" },
  ],
  wires: [
    link("live", "out", "held", "d"), link("clock", "out", "held", "clk"),
    link("live", "out", "placement", "in"), link("placement", "out", "result", "in"),
  ],
};

async function openLinkedParent(definitions = resolvedChild()) {
  await model.openDraft({
    netlist: linkedParent,
    positions: new Map(linkedParent.components.map(({ id }, index) => [id, { x: 100 + 120 * index, y: 120 }])),
  }, { definitions, rootId: "parent" });
}

test.each(["layout", "logic", "invalid"])("returning through a placement applies a %s refresh", async (change) => {
  await openLinkedParent();
  await model.toggleInput("live");
  await model.stepClock();
  model.nudgeComponent("placement", { x: 1, y: 0 });
  model.select({ kind: "component", id: "placement" });
  const { draft } = model.getState();
  model.playClock();

  const circuit = {
    netlist: child, positions: new Map(child.components.map(({ id }) => [id, { x: 100, y: 120 }])),
  };
  await model.openSubcircuit("placement", circuit, { definitions: {}, rootId: "child" });
  expect(model.getState()).toMatchObject({ draft: circuit, playing: false, canUndo: false });

  if (change === "layout") {
    await expect(model.returnToParent(async () => { throw new Error("Companion disconnected"); })).rejects.toThrow("Companion disconnected");
    expect(model.getState().draft).toBe(circuit);
  }
  const revised = change === "layout" ? child : change === "logic"
    ? { ...child, wires: [child.wires[0], link("invert", "out", "out", "in")] }
    : { ...child, components: child.components.filter(({ id }) => id !== "out"), wires: [child.wires[0]] };
  await model.returnToParent(async (ids, rootId) => {
    expect(ids).toEqual(["child"]);
    expect(rootId).toBe("parent");
    return resolvedChild(revised, "updated");
  });
  expect(model.getState()).toMatchObject({
    rootId: "parent", selection: { kind: "component", id: "placement" }, playing: false, canUndo: true,
  });
  expect(model.getState().draft).toBe(draft);
  expect(model.getState().definitions.child.revision).toBe("updated");
  const signals = () => ["live", "clock", "held", "result"].map((id) => model.signalOf(id));
  if (change === "layout") {
    expect(signals()).toEqual([1, 1, 1, 1]);
    await model.stepClock();
    expect(signals()).toEqual([1, 0, 1, 1]);
  } else if (change === "logic") {
    expect(signals()).toEqual([1, 0, 0, 0]);
  } else {
    expect(statusText(model.getState())).toMatch(/paused.*invalid output pin placement.out/i);
    model.select({ kind: "wire", wire: linkedParent.wires[3] });
    await model.removeSelection();
    expect(model.getState().simulationProblem).toBeUndefined();
    expect(model.signalOf("live")).toBe(1);
    await model.undo();
    expect(model.getState().draft).toBe(draft);
  }
  await model.undo();
  expect(model.getState().draft.positions.get("placement")).toEqual({ x: 460, y: 120 });
});

test("a placement receives its parent's settled buses and unknowns, even when reusing a child draft", async () => {
  const pass: AuthoringCircuit = {
    components: [
      { id: "data", type: "INPUT", width: 4, initial: "0000" },
      { id: "spare", type: "INPUT", width: 4, initial: "1111" },
      { id: "enable", type: "INPUT", initial: 1 },
      { id: "copy", type: "OUTPUT", width: 4 },
    ],
    wires: [link("data", "out", "copy", "in")],
  };
  const parent: AuthoringCircuit = {
    components: [
      { id: "source", type: "INPUT", width: 4, initial: "0000" },
      { id: "first", type: "SUBCIRCUIT", circuitId: "child" },
      { id: "second", type: "SUBCIRCUIT", circuitId: "child" },
      { id: "result", type: "OUTPUT", width: 4 },
    ],
    wires: [link("source", "out", "first", "data"), link("first", "copy", "second", "data"),
      link("second", "copy", "result", "in")],
  };
  const sheet = (netlist: AuthoringCircuit) => ({
    netlist, positions: new Map(netlist.components.map(({ id }, index) => [id, { x: 80 + 240 * index, y: 120 }])),
  });
  const definitions = resolvedChild(pass);
  const saved = sheet(pass);
  await model.openDraft(sheet(parent), { definitions, rootId: "parent" });
  await model.setInputValue("source", "10X1");
  await model.openSubcircuit("second", saved, { definitions: {}, rootId: "child" });
  const values = () => ["data", "copy", "spare", "enable"].map((id) => model.signalOf(id));
  expect(values()).toEqual(["10X1", "10X1", "XXXX", "X"]);
  await model.setInputBit("data", 1, "1");
  await model.toggleInput("enable");
  expect(values()).toEqual(["1011", "1011", "XXXX", 1]);
  await model.resetSimulation();
  expect(values()).toEqual(["10X1", "10X1", "XXXX", "X"]);
  expect(model.getState()).toMatchObject({ draft: saved, canUndo: false });

  model.nudgeComponent("copy", { x: 1, y: 0 });
  await model.setInputValue("data", "1111");
  const edited = await model.captureDraft();
  await model.returnToParent(async () => definitions);
  expect(model.signalOf("result")).toBe("10X1");
  await model.setInputValue("source", "0010");
  await model.reopenDraft(edited, async () => ({}), "child", "first");
  expect(model.getState().draft).toEqual(edited.draft);
  expect(values()).toEqual(["0010", "0010", "XXXX", "X"]);
});

test("inputs renamed or resized since opening have no parent value, and the rest still follow the parent", async () => {
  const pins: AuthoringCircuit = {
    components: [{ id: "in", type: "INPUT", initial: 0 }, { id: "enable", type: "INPUT", initial: 0 }, { id: "out", type: "OUTPUT" }],
    wires: [link("in", "out", "out", "in")],
  };
  await openLinkedParent(resolvedChild(pins));
  expect(followsParent(model.getState())).toBeUndefined();
  await model.toggleInput("live");
  const positions = new Map(pins.components.map(({ id }, index) => [id, { x: 100 + 120 * index, y: 120 }]));
  await model.openSubcircuit("placement", { netlist: pins, positions }, { definitions: {}, rootId: "child" });
  const follows = () => followsParent(model.getState());
  expect(follows()).toBe(true);

  await model.setWidth("enable", 4);
  expect(follows(), "a resized input is no longer compared").toBe(true);
  await model.toggleInput("in");
  expect(follows()).toBe(false);
  await model.resetSimulation();
  expect([model.signalOf("in"), model.signalOf("enable"), follows()]).toEqual([1, "0000", true]);

  model.startRename("in");
  model.editName("renamed");
  await model.commitRename();
  expect(follows(), "nothing left comes from the parent").toBeUndefined();
  await model.resetSimulation();
  expect(model.signalOf("renamed")).toBe(0);

  await model.returnToParent(async () => resolvedChild(pins));
  expect(follows()).toBeUndefined();
  expect([model.signalOf("live"), model.signalOf("result")]).toEqual([1, 1]);
});

test.each([true, false])("replacing an opened subcircuit with keepParents %s decides whether Back returns to the parent", async (keepParents) => {
  await openLinkedParent();
  await model.toggleInput("live");
  await model.stepClock();
  model.nudgeComponent("result", { x: 1, y: 0 });
  const parent = model.getState();
  const signals = () => ["live", "clock", "held", "result"].map((id) => model.signalOf(id));
  const running = signals();
  expect(running).toEqual([1, 1, 1, 1]);

  const saved = { netlist: child, positions: new Map(child.components.map(({ id }) => [id, { x: 100, y: 120 }])) };
  const context = { definitions: {}, rootId: "child" };
  await model.openSubcircuit("placement", saved, context);
  model.nudgeComponent("in", { x: 1, y: 0 });
  await model.toggleInput("in");
  await model.openDraft(saved, context, keepParents);
  expect(model.getState()).toMatchObject({ rootId: "child", canUndo: false, canRedo: false });
  expect(model.getState().draft).toBe(saved);
  expect(model.signalOf("out"), "only an open placement takes its input from the parent").toBe(keepParents ? 1 : "X");

  await model.returnToParent(async () => resolvedChild(), "parent");
  if (!keepParents) {
    expect(model.getState().draft).toBe(saved);
    return;
  }
  expect(model.getState()).toMatchObject({ rootId: "parent", canUndo: true });
  expect(model.getState().draft).toBe(parent.draft);
  expect(signals(), "the parent's run goes on where it was").toEqual(running);
  await model.stepClock();
  expect(signals()).toEqual([1, 0, 1, 1]);
  await model.returnToParent(async () => resolvedChild());
  expect(model.getState().draft, "there is one parent to return to").toBe(parent.draft);
});

test("live inputs and layout changes preserve playback until a netlist edit is applied", async () => {
  await openLinkedParent();
  vi.useFakeTimers();

  model.playClock();
  const toggle = model.toggleInput("live");
  model.nudgeComponent("placement", { x: 1, y: 0 });
  await vi.advanceTimersByTimeAsync(501);
  await toggle;
  expect(model.getState().playing).toBe(true);
  expect(model.getState().draft.positions.get("placement")).toEqual({ x: 472, y: 120 });
  expect(["live", "clock", "held"].map((id) => model.signalOf(id))).toEqual([1, 1, 1]);

  const edit = model.setInitial("held", 1);
  await vi.advanceTimersByTimeAsync(1);
  await edit;
  expect(model.getState().playing).toBe(false);
  await vi.advanceTimersByTimeAsync(1500);
  expect(["live", "clock", "held"].map((id) => model.signalOf(id))).toEqual([1, 0, 1]);
});

test.each(["reset", "open"])("%s stops playback and starts with a low clock", async (action) => {
  await openLinkedParent();
  const { draft, definitions } = model.getState();
  vi.useFakeTimers();

  model.playClock();
  await vi.advanceTimersByTimeAsync(501);
  expect(model.signalOf("clock")).toBe(1);
  const command = action === "reset" ? model.resetSimulation() : model.openDraft(draft, { definitions });
  await vi.advanceTimersByTimeAsync(1);
  await command;
  expect(model.getState().playing).toBe(false);
  await vi.advanceTimersByTimeAsync(1500);
  expect(model.signalOf("clock")).toBe(0);
});

test("reset cancels Play pressed before the new simulation is ready", async () => {
  await place("CLOCK", "clock", 110, 165);
  vi.useFakeTimers();

  const reset = model.resetSimulation();
  model.playClock();
  await vi.advanceTimersByTimeAsync(750);
  await reset;

  expect(model.getState().playing).toBe(false);
  expect(model.signalOf("clock")).toBe(0);
});

test("toggling playback plays a paused clock and pauses a playing one", async () => {
  await place("CLOCK", "clock", 110, 165);
  vi.useFakeTimers();

  model.toggleClockPlayback();
  expect(model.getState().playing).toBe(true);
  await vi.advanceTimersByTimeAsync(501);
  expect(model.signalOf("clock")).toBe(1);
  model.toggleClockPlayback();
  expect(model.getState().playing).toBe(false);
  await vi.advanceTimersByTimeAsync(1500);
  expect(model.signalOf("clock")).toBe(1);
});

test("reset applies only while a running circuit has an input or clock to restore", async () => {
  const status = () => statusText(model.getState());
  await place("NOT", "invert", 110, 165);
  await place("OUTPUT", "Y", 340, 165);
  await wire("invert", "Y", "in");
  model.select(undefined);
  expect(canResetSimulation(model.getState())).toBe(false);
  await model.resetSimulation();
  expect(status()).toBe("Drag a component to move it. Drag from a pin to wire it.");

  await place("CLOCK", "clock", 110, 330);
  expect(canResetSimulation(model.getState())).toBe(true);
  await model.removeSelection();
  await place("INPUT", "A", 110, 330);
  expect(canResetSimulation(model.getState())).toBe(true);
  await model.toggleInput("A");
  await model.resetSimulation();
  expect(status()).toBe("Simulation reset.");
  expect(model.signalOf("A")).toBe(0);

  await openLinkedParent({});
  expect(model.getState().simulationProblem).toBeDefined();
  expect(canResetSimulation(model.getState())).toBe(false);
  await model.resetSimulation();
  expect(status()).not.toContain("Simulation reset.");
});

test.each(["changed", "invalid"])("refresh keeps playback on an equivalent graph and stops it when the graph is %s", async (change) => {
  await openLinkedParent();
  vi.useFakeTimers();
  model.playClock();
  const equivalent = model.refreshSubcircuits(async () => resolvedChild({ ...child, wires: [...child.wires].reverse() }, "layout"));
  await vi.advanceTimersByTimeAsync(1);
  await equivalent;
  expect(model.getState().playing).toBe(true);
  const replacement = model.refreshSubcircuits(async () => change === "changed"
    ? resolvedChild({ ...child, wires: [child.wires[0], link("invert", "out", "out", "in")] }, "logic")
    : {});
  await vi.advanceTimersByTimeAsync(1);
  await replacement;
  expect(model.getState().playing).toBe(false);
  await vi.advanceTimersByTimeAsync(750);
  expect(model.signalOf("clock")).toBe(change === "changed" ? 0 : "X");
});

test("a simulation error stops playback and appears while a wire is being drawn", async () => {
  await openLinkedParent();
  await model.startWiring(endpoint("clock", "out"), "keyboard");
  await model.settled();
  vi.useFakeTimers();
  const steps = vi.spyOn(engine, "stepClock").mockRejectedValueOnce(new Error("signals did not stabilize"));

  model.playClock();
  await vi.advanceTimersByTimeAsync(1500);
  expect(model.getState().playing).toBe(false);
  expect(model.getState().interaction.kind).toBe("wiring");
  expect(statusText(model.getState())).toBe("Clock step failed: signals did not stabilize");
  expect(steps).toHaveBeenCalledTimes(1);
  model.backOut();
  model.openPicker({ x: 120, y: 240 });
  expect(statusText(model.getState())).toBe("Choose a component to place it at the pointer.");
});

test("refresh preserves a running graph and restarts a changed graph with the parent's live inputs", async () => {
  await openLinkedParent();
  await model.toggleInput("live");
  await model.stepClock();
  model.nudgeComponent("placement", { x: 1, y: 0 });
  const { draft } = model.getState();
  const signals = () => ["live", "clock", "held", "result"].map((id) => model.signalOf(id));
  expect(signals()).toEqual([1, 1, 1, 1]);

  const sameGraph: AuthoringCircuit = {
    components: [{ id: "in", type: "INPUT", initial: 1 }, child.components[2], child.components[1]],
    wires: [...child.wires].reverse(),
  };
  await model.refreshSubcircuits(async () => resolvedChild(sameGraph, "layout"));
  expect(signals()).toEqual([1, 1, 1, 1]);
  expect(model.getState().definitions.child.revision).toBe("layout");

  const changedGraph = { ...child, wires: [child.wires[0], link("invert", "out", "out", "in")] };
  await model.refreshSubcircuits(async () => resolvedChild(changedGraph, "logic"));
  expect(signals()).toEqual([1, 0, 0, 0]);
  expect(model.getState()).toMatchObject({ draft, rootId: "parent", canUndo: true });
  await model.undo();
  expect(model.getState().draft.positions.get("placement")).toEqual({ x: 460, y: 120 });
  expect(signals()).toEqual([1, 0, 0, 0]);
});

test("refresh pauses stale wires and removal repairs the draft one wire at a time", async () => {
  await openLinkedParent();
  await model.toggleInput("live");
  await model.stepClock();
  const { draft } = model.getState();
  const renamedPorts: AuthoringCircuit = {
    components: [{ id: "data", type: "INPUT" }, { id: "value", type: "OUTPUT" }],
    wires: [link("data", "out", "value", "in")],
  };
  await model.refreshSubcircuits(async () => resolvedChild(renamedPorts));
  expect(statusText(model.getState())).toMatch(/paused.*invalid input pin placement.in/i);
  expect(model.getState().draft).toBe(draft);
  await model.stepClock();
  expect(model.signalOf("clock")).toBe("X");

  model.nudgeComponent("placement", { x: 1, y: 0 });
  model.select({ kind: "wire", wire: linkedParent.wires[2] });
  await model.removeSelection();
  expect(model.getState().draft.netlist.wires).toHaveLength(3);
  expect(statusText(model.getState())).toMatch(/paused.*invalid output pin placement.out/i);
  model.select({ kind: "wire", wire: linkedParent.wires[3] });
  await model.removeSelection();
  expect(model.getState().draft.netlist.wires).toHaveLength(2);
  expect(model.getState().draft.positions.get("placement")).toEqual({ x: 472, y: 120 });
  expect(model.getState().simulationProblem).toBeUndefined();
  expect(["live", "clock", "held"].map((id) => model.signalOf(id))).toEqual([1, 0, 0]);
  await model.undo();
  expect(model.getState().draft.netlist.wires).toHaveLength(3);
  expect(model.getState().simulationProblem).toContain("invalid output pin placement.out");
  await model.redo();
  expect(model.getState().simulationProblem).toBeUndefined();
});

test("an unresolved saved draft stays visible and refresh resumes after the definition returns", async () => {
  await openLinkedParent({});
  const { draft } = model.getState();
  expect(draft.netlist).toBe(linkedParent);
  expect(statusText(model.getState())).toMatch(/missing saved circuit "child" for subcircuit placement/);

  await model.refreshSubcircuits(async () => resolvedChild());
  expect(model.signalOf("result")).toBe(0);
  await model.toggleInput("live");
  await model.refreshSubcircuits(async () => ({}));
  expect(model.getState().draft).toBe(draft);
  expect(model.signalOf("result")).toBe("X");
  await model.refreshSubcircuits(async () => resolvedChild());
  expect(model.signalOf("result")).toBe(1);
});

test("a circuit made from a selection replaces it in one step that undo and redo reverse", async () => {
  await buildHalfAdder();
  await model.toggleInput("A");
  const { draft, definitions } = model.getState();
  const extraction = extractCircuit(draft, definitions, ["xor", "and"]);
  if (typeof extraction === "string") throw new Error(extraction);
  const { circuit, placement, linkedTo } = extraction;
  await model.linkPlacement(placement, () => linkedTo("child"), resolvedChild(circuit.netlist));

  const made = model.getState().draft;
  expect(made.netlist.components.map(({ id }) => id).sort()).toEqual(["A", "B", "Carry", placement, "Sum"].sort());
  expect(model.getState()).toMatchObject({
    selection: { kind: "component", id: placement }, focus: { target: { kind: "component", id: placement } },
  });
  expect(outputs(), "the inputs keep their live values").toEqual([1, 0]);
  await model.undo();
  expect(model.getState().draft).toBe(draft);
  expect(outputs()).toEqual([1, 0]);
  await model.redo();
  expect(model.getState().draft).toBe(made);
  await model.toggleInput("B");
  expect(outputs()).toEqual([0, 1]);
});

test("refresh forgets an undone placement after another edit replaces its redo", async () => {
  model.openPicker({ x: 200, y: 120 });
  await model.placeSubcircuit("child", resolvedChild());
  await model.commitRename();
  await model.undo();
  await place("INPUT", "source", 120, 120);
  expect(model.getState().canRedo).toBe(false);
  await model.refreshSubcircuits(async () => ({}));
  expect(model.getState().definitions).not.toHaveProperty("child");
  expect(model.signalOf("source")).toBe(0);
});

test("removing a malformed linked definition resumes the rest of the draft", async () => {
  await openLinkedParent();
  model.openPicker({ x: 620, y: 240 });
  await model.placeSubcircuit("other", { other: { name: "Other", revision: "original", netlist: child } });
  await model.commitRename();
  const invalidDefinition = {
    ...child,
    components: [{ ...child.components[0], invalidField: true }, ...child.components.slice(1)],
  };
  await model.refreshSubcircuits(async () => ({
    ...resolvedChild(), other: { name: "Other", revision: "broken", netlist: invalidDefinition },
  }));
  expect(model.getState().simulationProblem).toMatch(/saved circuit "other".*untagged enum Part/);
  model.select({ kind: "component", id: "SUBCIRCUIT1" });
  await model.removeSelection();
  expect(model.getState().simulationProblem).toBeUndefined();
  expect(model.signalOf("result")).toBe(0);
  await model.undo();
  expect(model.getState().simulationProblem).toContain('saved circuit "other"');
});

test("opening a corrupt parent with an unknown wire endpoint leaves the previous draft intact", async () => {
  await openLinkedParent();
  const { draft } = model.getState();
  const corrupt = {
    ...draft,
    netlist: { ...linkedParent, wires: [link("missing", "out", "result", "in")] },
  };
  await expect(model.openDraft(corrupt, { definitions: resolvedChild() })).rejects.toThrow("unknown component missing");
  expect(model.getState().draft).toBe(draft);
});

test.each(["edit", "open", "refresh"])("an earlier refresh cannot replace a newer %s", async (action) => {
  await openLinkedParent();
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => { markStarted = resolve; });
  let respond!: (definitions: Definitions) => void;
  const response = new Promise<Definitions>((resolve) => { respond = resolve; });
  const pending = model.refreshSubcircuits(() => {
    markStarted();
    return response;
  });
  await started;
  if (action === "edit") model.nudgeComponent("placement", { x: 1, y: 0 });
  if (action === "open") await model.openDraft({
    netlist: { components: [{ id: "other", type: "INPUT", initial: 1 }], wires: [] },
    positions: new Map([["other", { x: 100, y: 120 }]]),
  });
  if (action === "refresh") await model.refreshSubcircuits(async () => resolvedChild(child, "newer"));
  const { draft, definitions } = model.getState();
  respond({});
  await pending;
  expect(model.getState().draft).toBe(draft);
  expect(model.getState().definitions).toBe(definitions);
  expect(model.getState().simulationProblem).toBeUndefined();
});

describe("following a newer saved revision", () => {
  const sheet = (netlist: AuthoringCircuit, y = 120) => ({
    netlist, positions: new Map(netlist.components.map(({ id }, index) => [id, { x: 100 + 120 * index, y }])),
  });
  const shown = sheet({
    components: [
      { id: "A", type: "INPUT", initial: 0 }, { id: "B", type: "INPUT", initial: 0 }, { id: "gate", type: "AND" },
      { id: "Y", type: "OUTPUT" }, { id: "Old", type: "OUTPUT" },
    ],
    wires: [link("A", "out", "gate", "a"), link("B", "out", "gate", "b"), link("gate", "out", "Y", "in"), link("gate", "out", "Old", "in")],
  });
  const newer = sheet({
    components: [
      { id: "A", type: "INPUT", initial: 0 }, { id: "B", type: "INPUT", initial: "X" }, { id: "gate", type: "AND" },
      { id: "Y", type: "OUTPUT" }, { id: "New", type: "OUTPUT" },
    ],
    wires: [link("A", "out", "gate", "a"), link("A", "out", "gate", "b"), link("gate", "out", "Y", "in"), link("B", "out", "New", "in")],
  }, 240);

  test("is one step that undo and redo reverse, keeps what still fits and marks the new and redriven wires", async () => {
    await model.openDraft(shown, { definitions: {}, rootId: "circuit" });
    await model.toggleInput("A");
    await model.toggleInput("B");
    model.togglePinned(endpoint("Y", "in"));
    model.togglePinned(endpoint("Old", "in"));
    const { pinned } = model.getState();
    model.selectComponents(["gate", "Old"]);

    expect(await model.followSaved(shown, newer, { definitions: {}, rootId: "circuit" })).toBe(true);
    expect(model.getState()).toMatchObject({
      selection: { kind: "component", id: "gate" }, pinned: [pinned[0]], canUndo: true, canRedo: false,
      changedWires: [link("A", "out", "gate", "b"), link("B", "out", "New", "in")],
    });
    expect(model.getState().draft).toBe(newer);
    expect(["A", "B", "Y"].map((id) => model.signalOf(id)), "only an input declared as before keeps its live value").toEqual([1, "X", 1]);

    await model.undo();
    expect(model.getState().draft).toBe(shown);
    expect(model.getState()).toMatchObject({ canUndo: false, canRedo: true });
    await model.redo();
    expect(model.getState().draft).toBe(newer);
  });

  test.each(["layout", "logic"])("with a changed %s keeps the run and playback only if the logic is the same", async (change) => {
    await openLinkedParent();
    await model.toggleInput("live");
    await model.stepClock();
    const { draft, history, levels } = model.getState();
    vi.useFakeTimers();
    model.playClock();
    const { components, wires } = linkedParent;
    const saved = sheet(change === "layout" ? { components: [...components].reverse(), wires: [...wires].reverse() }
      : { components, wires: [...wires.slice(0, 3), link("held", "q", "result", "in")] }, 240);
    const followed = model.followSaved(draft, saved, { definitions: resolvedChild(child, "newer"), rootId: "parent" });
    await vi.advanceTimersByTimeAsync(1);
    expect(await followed).toBe(true);

    const signals = () => ["live", "clock", "held"].map((id) => model.signalOf(id));
    const { playing, notice, changedWires, definitions } = model.getState();
    expect(definitions.child.revision).toBe("newer");
    if (change === "layout") {
      expect(model.getState().history).toBe(history);
      expect(model.getState().levels).toEqual(levels);
      expect([playing, notice, changedWires]).toEqual([true, undefined, []]);
      await vi.advanceTimersByTimeAsync(501);
      expect(signals(), "the clock plays on").toEqual([1, 0, 1]);
    } else {
      expect(model.getState().history.readings).toHaveLength(1);
      expect([playing, changedWires]).toEqual([false, [link("held", "q", "result", "in")]]);
      expect(notice).toMatchObject({ message: "A saved circuit changed, so stored bits went back to their starting values.", tone: "info" });
      await vi.advanceTimersByTimeAsync(1500);
      expect(signals(), "the live input stays and the clock waits").toEqual([1, 0, 0]);
    }
  });

  test("pauses the simulation at a wire that fits nothing, and the next revision resumes it", async () => {
    await openLinkedParent();
    await model.toggleInput("live");
    const { draft } = model.getState();
    const broken = sheet({ ...linkedParent, wires: [...linkedParent.wires.slice(0, 3), link("placement", "gone", "result", "in")] });
    expect(await model.followSaved(draft, broken, { definitions: resolvedChild(), rootId: "parent" })).toBe(true);
    expect(statusText(model.getState())).toMatch(/^Simulation paused.*invalid output pin placement\.gone/);
    expect(await model.followSaved(broken, draft, { definitions: resolvedChild(), rootId: "parent" })).toBe(true);
    expect(model.getState().simulationProblem).toBeUndefined();
    expect([model.signalOf("live"), model.signalOf("result")]).toEqual([1, 1]);
  });

  test("undo brings back a placement that the newer revision removed, with its circuit", async () => {
    await openLinkedParent();
    const { draft } = model.getState();
    const { components, wires } = linkedParent;
    const without = sheet({ components: components.filter(({ id }) => id !== "placement"), wires: wires.slice(0, 2) });
    await model.followSaved(draft, without, { definitions: {}, rootId: "parent" });
    expect(model.signalOf("result")).toBe("X");
    await model.undo();
    expect(model.getState().simulationProblem).toBeUndefined();
    expect(model.signalOf("result")).toBe(0);
  });

  const interruptions: Record<string, () => unknown> = {
    "an edit": () => model.nudgeComponent("gate", { x: 1, y: 0 }),
    "a drag that has not left its place": () => model.dragComponent("gate", { x: 340, y: 120 }),
    "a wire being drawn": () => model.startWiring(endpoint("A", "out"), "pointer"),
    "a rename": () => model.startRename("gate"),
  };
  test.each(Object.keys(interruptions))("changes nothing after %s", async (interruption) => {
    await model.openDraft(shown, { definitions: {}, rootId: "circuit" });
    await interruptions[interruption]();
    await model.settled();
    const state = model.getState();
    expect(await model.followSaved(shown, newer, { definitions: {}, rootId: "circuit" })).toBe(false);
    expect(model.getState()).toBe(state);
  });

  test("changes nothing when an edit asked for earlier is still on its way", async () => {
    await model.openDraft(shown, { definitions: {}, rootId: "circuit" });
    const edit = model.setInitial("A", 1);
    expect(await model.followSaved(shown, newer, { definitions: {}, rootId: "circuit" })).toBe(false);
    await edit;
    expect(model.getState().draft.netlist.components).toEqual([{ id: "A", type: "INPUT", initial: 1 }, ...shown.netlist.components.slice(1)]);
  });
});

test("edits a whole bus value without changing its initial value", async () => {
  model.openPicker({ x: 120, y: 120 });
  await model.placeBus("INPUT", 4);
  await model.commitRename();
  model.openPicker({ x: 380, y: 120 });
  await model.placeBus("OUTPUT", 4);
  await model.commitRename();
  await wire("A", "OUT1", "in");
  await model.setInputValue("A", "10X0");
  expect(model.signalOf("OUT1")).toBe("10X0");
  await model.setInputValue("A", "101");
  expect(model.signalOf("OUT1")).toBe("10X0");
  await model.setWidth("A", 2);
  expect(model.getState().draft.netlist.components[0]).toMatchObject({ width: 4, initial: "0000" });
  await model.resetSimulation();
  expect(model.signalOf("OUT1")).toBe("0000");
  model.select({ kind: "wire", wire: model.getState().draft.netlist.wires[0] });
  await model.removeSelection();
  await model.setInputValue("A", "1000");
  await model.setWidth("A", 2);
  expect(model.signalOf("A")).toBe("00");
  await model.undo();
  expect(model.signalOf("A")).toBe("0000");
});

describe("choosing a width for one input and output", () => {
  test("the width chosen while placing an input lands with the input", async () => {
    await model.place("INPUT", { x: 200, y: 160 });
    await model.setPlacementWidth(4);
    const { interaction } = model.getState();
    expect(interaction.kind === "placing" && interaction.part).toEqual({ id: "A", type: "INPUT", width: 4, initial: "0000" });
    await model.setPlacementWidth(1);
    await model.setPlacementWidth(3);
    await model.placePreview({ x: 200, y: 160 });
    await model.commitRename();
    expect(model.getState().draft.netlist.components).toEqual([{ id: "A", type: "INPUT", width: 3, initial: "000" }]);
    expect(model.signalOf("A")).toBe("000");
  });

  test("an input placed at one bit stays an ordinary input", async () => {
    await model.place("INPUT", { x: 200, y: 160 });
    await model.setPlacementWidth(4);
    await model.setPlacementWidth(1);
    await model.placePreview({ x: 200, y: 160 });
    await model.commitRename();
    expect(model.getState().draft.netlist.components).toEqual([{ id: "A", type: "INPUT", initial: 0 }]);
  });

  test("split and join keep at least two bits while placing", async () => {
    await model.placeBus("SPLIT", 4, { x: 200, y: 160 });
    await model.setPlacementWidth(1);
    await model.setPlacementWidth(9);
    let { interaction } = model.getState();
    expect(interaction.kind === "placing" && interaction.part).toEqual({ id: "SPLIT1", type: "SPLIT", width: 4 });
    await model.setPlacementWidth(2);
    ({ interaction } = model.getState());
    expect(interaction.kind === "placing" && interaction.part).toEqual({ id: "SPLIT1", type: "SPLIT", width: 2 });
  });

  test("a gate being placed has no width to choose", async () => {
    await model.place("AND", { x: 200, y: 160 });
    await model.setPlacementWidth(4);
    const { interaction } = model.getState();
    expect(interaction.kind === "placing" && interaction.part).toEqual({ id: "AND1", type: "AND" });
  });

  test("an unconnected output changes between one bit and a bus in single undo steps", async () => {
    await place("OUTPUT", "result", 380, 160);
    await model.setWidth("result", 4);
    expect(model.getState().draft.netlist.components).toEqual([{ id: "result", type: "OUTPUT", width: 4 }]);
    expect(model.signalOf("result")).toBe("XXXX");
    await model.setWidth("result", 1);
    expect(model.getState().draft.netlist.components).toEqual([{ id: "result", type: "OUTPUT" }]);
    await model.undo();
    expect(model.getState().draft.netlist.components).toEqual([{ id: "result", type: "OUTPUT", width: 4 }]);
  });

  test("a one-bit input becomes a bus input starting at zero", async () => {
    await place("INPUT", "data", 120, 160);
    await model.toggleInput("data");
    await model.setWidth("data", 4);
    expect(model.getState().draft.netlist.components).toEqual([{ id: "data", type: "INPUT", width: 4, initial: "0000" }]);
    expect(model.signalOf("data")).toBe("0000");
    await model.setWidth("data", 1);
    expect(model.getState().draft.netlist.components).toEqual([{ id: "data", type: "INPUT", initial: 0 }]);
    expect(model.signalOf("data")).toBe(0);
  });

  test("a wired one-bit input keeps its width and says why", async () => {
    await place("INPUT", "data", 120, 160);
    await place("OUTPUT", "result", 380, 160);
    await wire("data", "result", "in");
    await model.setWidth("data", 4);
    expect(model.getState().draft.netlist.components[0]).toEqual({ id: "data", type: "INPUT", initial: 0 });
    expect(model.getState().notice?.message).toBe("Disconnect the component’s wires before changing its width.");
  });

  test("a split never becomes a single bit after placement", async () => {
    model.openPicker({ x: 200, y: 160 });
    await model.placeBus("SPLIT", 4);
    await model.commitRename();
    await model.setWidth("SPLIT1", 1);
    expect(model.getState().draft.netlist.components).toEqual([{ id: "SPLIT1", type: "SPLIT", width: 4 }]);
  });
});

test("refresh keeps a mismatched bus wire visible for repair and preserves other live values", async () => {
  const childPort = (width: number): AuthoringCircuit => ({
    components: [{ id: "data", type: "INPUT", width }], wires: [],
  });
  const netlist: AuthoringCircuit = {
    components: [
      { id: "source", type: "INPUT", width: 4, initial: "0000" },
      { id: "spare", type: "INPUT", width: 2, initial: "00" },
      { id: "linked", type: "SUBCIRCUIT", circuitId: "child" },
    ],
    wires: [link("source", "out", "linked", "data")],
  };
  const positions = new Map(netlist.components.map(({ id }, index) => [id, { x: 120 + index * 160, y: 120 }]));
  await model.openDraft({ netlist, positions }, { definitions: resolvedChild(childPort(4)) });
  await model.setInputValue("source", "10X0");
  await model.refreshSubcircuits(async () => resolvedChild(childPort(2), "changed"));
  expect(model.getState().simulationProblem).toMatch(/width mismatch.*4 bits.*2 bits/);
  expect(model.getState().draft.netlist).toBe(netlist);
  model.select({ kind: "wire", wire: netlist.wires[0] });
  await model.removeSelection();
  await wire("spare", "linked", "data");
  expect(model.getState().simulationProblem).toBeUndefined();
  expect(model.getState().draft.positions).toBe(positions);
  expect(model.signalOf("source")).toBe("10X0");
  expect(model.getState().draft.netlist.wires).toEqual([link("spare", "out", "linked", "data")]);
});

test("a scalar input named constructor keeps its value in a bus circuit", async () => {
  await place("INPUT", "constructor", 110, 150);
  await model.toggleInput("constructor");
  model.openPicker({ x: 350, y: 120 });
  await model.placeBus("INPUT", 4);
  await model.commitRename();
  expect(model.signalOf("constructor")).toBe(1);
  await place("OUTPUT", "result", 610, 150);
  await wire("constructor", "result", "in");
  expect(model.signalOf("result")).toBe(1);
});

test("changing a bus initial value keeps the running simulation until reset", async () => {
  model.openPicker({ x: 120, y: 120 });
  await model.placeBus("INPUT", 4);
  await model.commitRename();
  await place("CLOCK", "clock", 210, 250);
  await model.setInputValue("A", "10X0");
  await model.stepClock();
  await model.setInitial("A", "0111");
  expect(model.signalOf("A")).toBe("10X0");
  expect(model.signalOf("clock")).toBe(1);
  await model.undo();
  expect(model.signalOf("A")).toBe("10X0");
  await model.redo();
  expect(model.signalOf("clock")).toBe(1);
  await model.resetSimulation();
  expect(model.signalOf("A")).toBe("0111");
  expect(model.signalOf("clock")).toBe(0);
});

describe("selecting several components", () => {
  const selection = () => model.getState().selection;

  test("Shift-click adds and removes components, and the last one left is a single selection", async () => {
    await buildHalfAdder();
    model.selectComponents(["A", "B"]);
    expect(selection()).toEqual({ kind: "components", ids: ["A", "B"] });
    expect(statusText(model.getState())).toBe("2 components selected.");

    model.toggleSelected("xor");
    expect(selection()).toEqual({ kind: "components", ids: ["A", "B", "xor"] });
    model.toggleSelected("A");
    model.toggleSelected("B");
    expect(selection()).toEqual({ kind: "component", id: "xor" });
    model.toggleSelected("xor");
    expect(selection()).toBeUndefined();
  });

  test("select all chooses every component in netlist order, even from a selected wire", async () => {
    await buildHalfAdder();
    model.select({ kind: "wire", wire: model.getState().draft.netlist.wires[0] });
    model.selectAll();
    expect(selection()).toEqual({ kind: "components", ids: ["A", "B", "xor", "and", "Sum", "Carry"] });
  });

  test("a box takes the components whose footprints it touches", async () => {
    await buildHalfAdder();
    const { draft, definitions } = model.getState();
    expect(componentsInBox(draft, definitions, { x: 40, y: 150, width: 60, height: 200 })).toEqual(["A", "B"]);
    expect(componentsInBox(draft, definitions, { x: 200, y: 0, width: 10, height: 600 })).toEqual([]);
  });

  test("undoing a placement drops it from the selection", async () => {
    await place("INPUT", undefined, 120, 165);
    await place("OUTPUT", "Y", 420, 165);
    model.selectComponents(["A", "Y"]);
    await model.undo();
    expect(selection()).toEqual({ kind: "component", id: "A" });
  });
});

describe("moving a selection", () => {
  const positionOf = (id: string) => model.getState().draft.positions.get(id)!;

  test("dragging a selected component moves the whole selection as one undo step", async () => {
    await buildHalfAdder();
    const before = { A: positionOf("A"), B: positionOf("B"), xor: positionOf("xor") };
    model.selectComponents(["A", "xor"]);

    model.dragComponent("xor", { x: before.xor.x + 12, y: before.xor.y + 6 });
    model.dragComponent("xor", { x: before.xor.x + 24, y: before.xor.y + 12 });
    model.dropComponent();
    expect(positionOf("A")).toEqual({ x: before.A.x + 24, y: before.A.y + 12 });
    expect(positionOf("xor")).toEqual({ x: before.xor.x + 24, y: before.xor.y + 12 });
    expect(positionOf("B")).toEqual(before.B);
    expect(model.getState().selection).toEqual({ kind: "components", ids: ["A", "xor"] });

    await model.undo();
    expect([positionOf("A"), positionOf("xor")]).toEqual([before.A, before.xor]);
    await model.redo();
    expect(positionOf("A")).toEqual({ x: before.A.x + 24, y: before.A.y + 12 });
  });

  test("dragging a component outside the selection selects and moves only that component", async () => {
    await buildHalfAdder();
    const a = positionOf("A");
    const sum = positionOf("Sum");
    model.selectComponents(["A", "xor"]);

    model.dragComponent("Sum", { x: sum.x, y: sum.y + 36 });
    model.dropComponent();
    expect(model.getState().selection).toEqual({ kind: "component", id: "Sum" });
    expect(positionOf("Sum")).toEqual({ x: sum.x, y: sum.y + 36 });
    expect(positionOf("A")).toEqual(a);
  });

  test("a selection dragged against the edge stops there and keeps its shape", async () => {
    await buildHalfAdder();
    const a = positionOf("A");
    const xor = positionOf("xor");
    model.selectComponents(["A", "xor"]);

    model.dragComponent("xor", { x: xor.x - 500, y: xor.y });
    model.dropComponent();
    expect(positionOf("A")).toEqual({ x: 12, y: a.y });
    expect(positionOf("xor")).toEqual({ x: 12 + xor.x - a.x, y: xor.y });
  });

  test("arrow keys move the selection by grid steps, one undo step each", async () => {
    await buildHalfAdder();
    const a = positionOf("A");
    const b = positionOf("B");
    model.selectComponents(["A", "B"]);

    model.nudgeSelection({ x: 1, y: 0 });
    model.nudgeSelection({ x: 0, y: 4 });
    expect(positionOf("A")).toEqual({ x: a.x + GRID_STEP, y: a.y + 4 * GRID_STEP });
    expect(positionOf("B")).toEqual({ x: b.x + GRID_STEP, y: b.y + 4 * GRID_STEP });

    await model.undo();
    expect(positionOf("B")).toEqual({ x: b.x + GRID_STEP, y: b.y });
    await model.undo();
    expect([positionOf("A"), positionOf("B")]).toEqual([a, b]);
  });
});

describe("removing a selection", () => {
  test("Delete removes every selected component and its wires in one undo step", async () => {
    await buildHalfAdder();
    model.selectComponents(["xor", "and"]);
    await model.removeSelection();

    const { draft, selection } = model.getState();
    expect(draft.netlist.components.map(({ id }) => id)).toEqual(["A", "B", "Sum", "Carry"]);
    expect(draft.netlist.wires).toEqual([]);
    expect(selection).toBeUndefined();
    expect(outputs()).toEqual(["X", "X"]);

    await model.undo();
    expect(model.getState().draft.netlist.wires).toHaveLength(6);
    expect(outputs()).toEqual([0, 0]);
  });

  test("removing every component leaves an empty canvas", async () => {
    await buildHalfAdder();
    model.selectAll();
    await model.removeSelection();
    expect(model.getState().draft.netlist).toEqual({ components: [], wires: [] });
  });
});

describe("copy, cut, paste and duplicate", () => {
  const ids = () => model.getState().draft.netlist.components.map(({ id }) => id);
  const positionOf = (id: string) => model.getState().draft.positions.get(id)!;

  test("a paste takes fresh IDs, keeps only the wires inside the copy, and lands as one undo step", async () => {
    await buildHalfAdder();
    model.selectComponents(["xor", "Sum", "A", "B"]);
    model.copySelection();
    expect(model.getState().announcement).toBe("Copied 4 components.");

    model.paste({ x: 400, y: 500 });
    expect(model.getState().interaction).toMatchObject({ kind: "pasting", at: { x: 400, y: 500 } });
    expect(statusText(model.getState())).toBe("Click or tap to place 4 components. Press Esc to cancel.");
    await model.placePaste({ x: 400, y: 600 });

    const { draft, selection, interaction } = model.getState();
    expect(ids()).toEqual(["A", "B", "xor", "and", "Sum", "Carry", "A2", "B2", "xor2", "Sum2"]);
    expect(draft.netlist.wires.slice(6)).toEqual([
      link("A2", "out", "xor2", "a"), link("B2", "out", "xor2", "b"), link("xor2", "out", "Sum2", "in"),
    ]);
    expect([positionOf("A2"), positionOf("B2"), positionOf("xor2"), positionOf("Sum2")], "centered where it was placed").toEqual([
      { x: 116, y: 516 }, { x: 116, y: 681 }, { x: 346, y: 516 }, { x: 576, y: 516 },
    ]);
    expect(interaction.kind).toBe("idle");
    expect(selection).toEqual({ kind: "components", ids: ["A2", "B2", "xor2", "Sum2"] });
    await model.toggleInput("A2");
    expect(model.signalOf("Sum2")).toBe(1);

    await model.undo();
    expect(ids()).toEqual(["A", "B", "xor", "and", "Sum", "Carry"]);
  });

  test("Shift-click keeps pasting copies until Esc, each its own undo step", async () => {
    await buildHalfAdder();
    model.selectComponents(["xor"]);
    model.copySelection();
    expect(model.getState().announcement).toBe("Copied 1 component.");

    model.paste({ x: 300, y: 500 });
    await model.placePaste({ x: 300, y: 500 }, true);
    await model.placePaste({ x: 300, y: 620 }, true);
    expect(model.getState().interaction.kind).toBe("pasting");
    model.backOut();
    expect(model.getState().interaction.kind).toBe("idle");
    expect(ids().slice(6)).toEqual(["xor2", "xor3"]);

    await model.undo();
    expect(ids().slice(6)).toEqual(["xor2"]);
  });

  test("cut removes the selection in one step, and paste brings it back with its own IDs", async () => {
    await buildHalfAdder();
    model.selectComponents(["and", "Carry"]);
    await model.cutSelection();
    expect(ids()).toEqual(["A", "B", "xor", "Sum"]);
    expect(model.getState().announcement).toBe("Cut 2 components.");

    model.paste({ x: 400, y: 330 });
    await model.placePaste({ x: 400, y: 330 });
    expect(ids()).toEqual(["A", "B", "xor", "Sum", "and", "Carry"]);
    expect(model.getState().draft.netlist.wires.at(-1)).toEqual(link("and", "out", "Carry", "in"));

    await model.undo();
    await model.undo();
    expect(ids()).toEqual(["A", "B", "xor", "and", "Sum", "Carry"]);
    expect(model.getState().draft.netlist.wires).toHaveLength(6);
  });

  test("duplicate pastes the selection and leaves the clipboard as it was", async () => {
    await buildHalfAdder();
    model.selectComponents(["A"]);
    model.copySelection();
    model.selectComponents(["xor", "and"]);
    model.duplicateSelection({ x: 300, y: 600 });
    await model.placePaste({ x: 300, y: 600 });
    expect(ids().slice(6)).toEqual(["xor2", "and2"]);

    model.paste({ x: 300, y: 700 });
    await model.placePaste({ x: 300, y: 700 });
    expect(ids().slice(8)).toEqual(["A2"]);
  });

  test("paste with nothing copied says how to start", () => {
    model.paste({ x: 0, y: 0 });
    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().announcement).toBe("Copy components first, then paste them.");
  });

  test("the engine checks a paste, and a rejected paste leaves the circuit as it was", async () => {
    const components = Array.from({ length: 200 }, (_, index) => ({ id: `out${index}`, type: "OUTPUT" as const }));
    await model.openDraft({
      netlist: { components, wires: [] }, positions: new Map(components.map(({ id }, index) => [id, { x: 12 + 2 * index, y: 48 }])),
    });
    model.selectAll();
    model.duplicateSelection({ x: 400, y: 400 });
    await model.placePaste({ x: 400, y: 400 });

    expect(ids()).toHaveLength(200);
    expect(model.getState().notice?.message).toMatch(/1–256 components/);
    expect(model.getState().canUndo).toBe(false);
  });

  test("a copied placement brings its saved circuit into another draft, but not into that saved circuit", async () => {
    await openLinkedParent();
    model.selectComponents(["placement"]);
    model.copySelection();

    await model.openDraft({ netlist: { components: [], wires: [] }, positions: new Map() }, { definitions: {}, rootId: "other" });
    model.paste({ x: 300, y: 200 });
    await model.placePaste({ x: 300, y: 200 });
    expect(ids()).toEqual(["placement"]);
    expect(model.getState().definitions.child?.name).toBe("Signal driver");

    await model.openDraft({ netlist: child, positions: new Map(child.components.map(({ id }, index) => [id, { x: 100 + 150 * index, y: 120 }])) },
      { definitions: {}, rootId: "child" });
    model.paste({ x: 300, y: 300 });
    await model.placePaste({ x: 300, y: 300 });
    expect(ids()).toEqual(["in", "invert", "out"]);
    expect(model.getState().notice?.message).toMatch(/recursive/);
  });
});

describe("placing the same part again", () => {
  test("Shift-click places the part and keeps the same part and width waiting, without naming it", async () => {
    await model.placeBus("INPUT", 4, { x: 200, y: 160 });
    await model.placePreview({ x: 200, y: 160 }, true);
    expect(model.getState().interaction).toMatchObject({
      kind: "placing", part: { id: "B", type: "INPUT", width: 4, initial: "0000" },
    });
    await model.placePreview({ x: 200, y: 280 }, true);
    await model.placePreview({ x: 200, y: 400 });
    expect(model.getState().interaction).toMatchObject({ kind: "renaming", id: "C" });
    await model.commitRename();

    const { draft } = model.getState();
    expect(draft.netlist.components).toEqual(["A", "B", "C"].map((id) => ({ id, type: "INPUT", width: 4, initial: "0000" })));
    expect(draft.positions.get("B")).toEqual({ x: 146, y: 280 });
    await model.undo();
    expect(model.getState().draft.netlist.components).toHaveLength(2);
  });
});

describe("arranging a selection", () => {
  const positionOf = (id: string) => model.getState().draft.positions.get(id)!;
  const steps = async () => {
    let count = 0;
    while (model.getState().canUndo) {
      await model.undo();
      count++;
    }
    return count;
  };

  async function scatter() {
    await place("NOT", "first", 120, 150);
    await place("NOT", "second", 400, 200);
    await place("NOT", "third", 520, 260);
    model.selectComponents(["first", "second", "third"]);
  }

  test("align in a row lines up the first pin rows halfway between the outermost, as one undo step", async () => {
    await scatter();
    model.arrangeSelection("row");
    expect([positionOf("first"), positionOf("second"), positionOf("third")])
      .toEqual([{ x: 66, y: 205 }, { x: 346, y: 205 }, { x: 466, y: 205 }]);
    await model.undo();
    expect(positionOf("second")).toEqual({ x: 346, y: 200 });
    expect(await steps()).toBe(3);
  });

  test("align in a column spreads components that would overlap, in their order, with space between", async () => {
    await scatter();
    model.arrangeSelection("column");
    expect([positionOf("first"), positionOf("second"), positionOf("third")])
      .toEqual([{ x: 266, y: 93 }, { x: 266, y: 205 }, { x: 266, y: 317 }]);
  });

  test("align in a row spreads stacked components side by side", async () => {
    await place("NOT", "top", 200, 150);
    await place("NOT", "bottom", 200, 300);
    model.selectComponents(["top", "bottom"]);
    model.arrangeSelection("row");
    expect([positionOf("top"), positionOf("bottom")]).toEqual([{ x: 68, y: 225 }, { x: 224, y: 225 }]);
  });

  test("space evenly keeps the outermost components and evens the gaps along the longer side", async () => {
    await scatter();
    model.arrangeSelection("spread");
    expect([positionOf("first"), positionOf("second"), positionOf("third")])
      .toEqual([{ x: 66, y: 150 }, { x: 266, y: 200 }, { x: 466, y: 260 }]);
  });

  test("space evenly needs three components", async () => {
    await scatter();
    model.selectComponents(["first", "second"]);
    model.arrangeSelection("spread");
    expect(positionOf("second")).toEqual({ x: 346, y: 200 });
    expect(await steps()).toBe(3);
  });
});
