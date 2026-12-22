import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { AuthoringWire, Kind } from "../../engine/types";
import { createEngineCore, createLocalEngine } from "../engine/engine-core";
import { attachTypes, createEditorModel, statusText, type EditorModel } from "./editor-model";
import { wireRoutes } from "./layout";
import type { Definitions } from "./subcircuit-pins";

let model: EditorModel;

beforeEach(() => {
  model = createEditorModel(createLocalEngine(createEngineCore()));
});

afterEach(() => {
  vi.useRealTimers();
});

const pin = (component: string, name: string) => ({ component, pin: name });
const link = (source: string, output: string, target: string, input: string): AuthoringWire =>
  ({ from: pin(source, output), to: pin(target, input) });
const wires = () => model.getState().draft.netlist.wires;
const ids = () => model.getState().draft.netlist.components.map(({ id }) => id);
const anywhere = { x: 0, y: 0 };

async function place(kind: Kind, id: string | undefined, x: number, y: number) {
  model.openPicker({ x, y });
  await model.place(kind);
  if (id) model.editName(id);
  await model.commitRename();
}

async function placeBus(kind: "INPUT" | "OUTPUT", id: string, width: number, x: number, y: number) {
  model.openPicker({ x, y });
  await model.placeBus(kind, width);
  model.editName(id);
  await model.commitRename();
}

/** Drags a new wire from a component's output pin to another component's input pin. */
async function wire(source: string, target: string, input: string) {
  await model.startWiring(pin(source, "out"), "pointer");
  await model.finishWiring(pin(target, input), anywhere);
}

function wiring() {
  const { interaction } = model.getState();
  if (interaction.kind !== "wiring") throw new Error(`no wire is being drawn (${interaction.kind})`);
  return interaction;
}

function attaching() {
  const { interaction } = model.getState();
  if (interaction.kind !== "attaching") throw new Error(`no wire waits for a part (${interaction.kind})`);
  return interaction;
}

/** The engine's verdict on ending the pending wire at a pin, once it has answered. */
async function verdict(component: string, name: string) {
  await model.settled();
  const target = wiring().targets.get(`${component}.${name}`);
  return target && (target.reason === null ? "compatible" : target.reason);
}

/**
 * Two inputs drive an XOR whose output drives Sum. Probe waits unconnected below Sum.
 * A.out sits at (174, 165), xor.a at (326, 156), xor.b at (326, 174), xor.out at (434, 165).
 */
async function buildXor() {
  await place("INPUT", undefined, 120, 165);
  await place("INPUT", undefined, 120, 330);
  await place("XOR", "xor", 380, 165);
  await place("OUTPUT", "Sum", 650, 165);
  await place("OUTPUT", "Probe", 650, 330);
  await wire("A", "xor", "a");
  await wire("B", "xor", "b");
  await wire("xor", "Sum", "in");
}

describe("branching from a wire", () => {
  beforeEach(buildXor);

  test("starts a new wire from the wire's source, and the new wire joins the same signal at a junction", async () => {
    const [aToXor, bToXor, xorToSum] = wires();
    const junctions = () => wireRoutes(model.getState().draft, model.getState().definitions).junctions.get("A.out") ?? [];
    expect(junctions()).toEqual([]);
    model.select({ kind: "wire", wire: aToXor });

    await model.branchFrom(aToXor, "pointer", { x: 250, y: 156 });

    expect(wiring()).toMatchObject({ anchor: pin("A", "out"), direction: "output", start: { x: 250, y: 156 } });
    expect(wiring().replaces).toBeUndefined();
    expect(await verdict("Probe", "in")).toBe("compatible");
    expect(await verdict("xor", "a")).toContain("multiple drivers");
    await model.finishWiring(pin("Probe", "in"), anywhere);

    expect(wires()).toEqual([aToXor, bToXor, xorToSum, link("A", "out", "Probe", "in")]);
    expect(junctions().length).toBeGreaterThan(0);
    await model.toggleInput("A");
    expect([model.signalOf("Probe"), model.signalOf("Sum")]).toEqual([1, 1]);

    await model.undo();
    expect(wires()).toEqual([aToXor, bToXor, xorToSum]);
    expect(model.signalOf("Probe")).toBe("X");
    expect(model.signalOf("Sum")).toBe(1);
  });

  test("from the keyboard focuses the source pin, and Enter on another pin connects the branch", async () => {
    const [aToXor] = wires();
    model.select({ kind: "wire", wire: aToXor });

    await model.branchFrom(aToXor, "keyboard");

    expect(wiring()).toMatchObject({ anchor: pin("A", "out"), source: "keyboard" });
    expect(model.getState().focus?.target).toEqual({ kind: "pin", pin: pin("A", "out") });
    await model.activatePin(pin("Probe", "in"));
    expect(wires()).toContainEqual(link("A", "out", "Probe", "in"));
    expect(wires()).toContainEqual(aToXor);
  });

  test("never picks up the selected wire, even though it starts on the wire's source pin", async () => {
    const sumWire = wires()[2];
    model.select({ kind: "wire", wire: sumWire });

    await model.branchFrom(sumWire, "pointer");
    await model.finishWiring(pin("Probe", "in"), anywhere);

    expect(wires()).toEqual(expect.arrayContaining([sumWire, link("xor", "out", "Probe", "in")]));
    expect(wires()).toHaveLength(4);
  });
});

describe("reconnecting a wire by one end", () => {
  beforeEach(buildXor);

  test("a press on a driven input pin picks up that wire's end and keeps its source as the anchor", async () => {
    const [aToXor] = wires();

    await model.startWiring(pin("xor", "a"), "pointer");

    expect(wiring()).toMatchObject({ anchor: pin("A", "out"), direction: "output", replaces: aToXor });
    expect(statusText(model.getState())).toMatch(/reconnect/i);
    // The picked-up wire no longer counts, so its own pin is free again, while other driven inputs stay blocked.
    expect(await verdict("xor", "a"), "the picked-up wire no longer counts").toBe("compatible");
    expect(await verdict("Probe", "in")).toBe("compatible");
    expect(await verdict("xor", "b")).toContain("multiple drivers");
  });

  test("dropping the picked-up end on another pin moves it there as one undo step, keeping the wire's place", async () => {
    const [aToXor, bToXor, xorToSum] = wires();

    await model.startWiring(pin("xor", "a"), "pointer");
    await model.finishWiring(pin("Probe", "in"), anywhere);

    expect(wires()).toEqual([link("A", "out", "Probe", "in"), bToXor, xorToSum]);
    expect(model.getState().selection).toEqual({ kind: "wire", wire: wires()[0] });
    expect(model.getState().interaction.kind).toBe("idle");
    await model.toggleInput("A");
    expect([model.signalOf("Probe"), model.signalOf("Sum")]).toEqual([1, "X"]);

    await model.undo();
    expect(wires()).toEqual([aToXor, bToXor, xorToSum]);
    expect([model.signalOf("Probe"), model.signalOf("Sum")]).toEqual(["X", 1]);
    await model.redo();
    expect(wires()).toEqual([link("A", "out", "Probe", "in"), bToXor, xorToSum]);
  });

  test("dropping the picked-up end back on its own pin changes nothing and adds no undo step", async () => {
    const { draft } = model.getState();

    await model.startWiring(pin("xor", "a"), "pointer");
    await model.finishWiring(pin("xor", "a"), anywhere);

    expect(model.getState().draft).toBe(draft);
    expect(model.getState().notice?.tone).not.toBe("error");
    // The last step in the history is still the wire to Sum.
    await model.undo();
    expect(wires(), "the last undo step is still the wire to Sum").toEqual(draft.netlist.wires.slice(0, 2));
  });

  test("a rejected pin leaves the wire as it was and says why", async () => {
    const { draft } = model.getState();

    await model.startWiring(pin("Sum", "in"), "pointer");
    expect(wiring()).toMatchObject({ anchor: pin("xor", "out"), replaces: link("xor", "out", "Sum", "in") });
    await model.finishWiring(pin("xor", "b"), anywhere);

    expect(model.getState().draft).toBe(draft);
    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().notice).toMatchObject({ tone: "error", message: expect.stringContaining("xor.b") });
  });

  test("a reconnection that would close a combinational loop is rejected and the wire stays", async () => {
    await place("NOT", "invert", 650, 480);
    await wire("xor", "invert", "in");
    const { draft } = model.getState();
    model.select({ kind: "wire", wire: wires()[0] });

    // Picking up A's end of A → xor.a seeks a new driver for xor.a. NOT's output is fed by xor, so it would loop.
    await model.startWiring(pin("A", "out"), "pointer");
    expect(await verdict("invert", "out")).toContain("combinational cycle");
    await model.finishWiring(pin("invert", "out"), anywhere);

    expect(model.getState().draft).toBe(draft);
    expect(model.getState().notice).toMatchObject({ tone: "error", message: expect.stringContaining("cycle") });
  });

  test("released on no pin, on empty canvas, or with Esc, a picked-up wire is kept as it was", async () => {
    const { draft } = model.getState();

    await model.startWiring(pin("xor", "a"), "pointer");
    await model.finishWiring(undefined, { x: 520, y: 420 });
    expect(model.getState().draft).toBe(draft);
    expect(model.getState().notice).toMatchObject({ tone: "info", message: expect.stringMatching(/^Wire kept as it was/) });

    await model.startWiring(pin("xor", "a"), "pointer");
    await model.dropWire({ x: 520, y: 420 });
    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().draft).toBe(draft);
    expect(model.getState().notice?.message).toMatch(/^Wire kept as it was/);

    await model.startWiring(pin("xor", "a"), "pointer");
    model.backOut();
    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().draft).toBe(draft);
    expect(model.getState().notice?.message).toBe("Wire kept as it was.");
  });

  test("the selected wire's source pin picks up its source end, checked as if the wire were gone", async () => {
    const [aToXor, bToXor, xorToSum] = wires();
    model.select({ kind: "wire", wire: xorToSum });

    await model.startWiring(pin("xor", "out"), "pointer");

    expect(wiring()).toMatchObject({ anchor: pin("Sum", "in"), direction: "input", replaces: xorToSum });
    expect(await verdict("B", "out")).toBe("compatible");
    await model.finishWiring(pin("B", "out"), anywhere);

    expect(wires()).toEqual([aToXor, bToXor, link("B", "out", "Sum", "in")]);
    await model.toggleInput("B");
    expect(model.signalOf("Sum")).toBe(1);
    await model.undo();
    expect(wires()).toEqual([aToXor, bToXor, xorToSum]);
  });

  test("a source end moved to another output replaces the input's driver instead of adding a second one", async () => {
    const [aToXor, bToXor, xorToSum] = wires();
    model.select({ kind: "wire", wire: aToXor });

    await model.startWiring(pin("A", "out"), "pointer");
    expect(await verdict("B", "out")).toBe("compatible");
    await model.finishWiring(pin("B", "out"), anywhere);

    expect(wires()).toEqual([link("B", "out", "xor", "a"), bToXor, xorToSum]);
  });

  test("a second wire dragged from an output right after the first fans the signal out", async () => {
    await place("OUTPUT", "Echo", 650, 480);
    await place("OUTPUT", "Last", 650, 600);
    // A finished wire becomes the selection, so A.out is then the selected wire's source pin.
    await wire("A", "Probe", "in");
    expect(model.getState().selection).toEqual({ kind: "wire", wire: link("A", "out", "Probe", "in") });
    await model.startWiring(pin("A", "out"), "pointer");
    expect(wiring().replaces).toBeUndefined();
    await model.finishWiring(pin("Echo", "in"), anywhere);
    expect(model.getState().notice?.tone).not.toBe("error");
    await wire("A", "Last", "in");

    expect(wires()).toEqual(expect.arrayContaining([
      link("A", "out", "xor", "a"), link("A", "out", "Probe", "in"), link("A", "out", "Echo", "in"), link("A", "out", "Last", "in"),
    ]));
  });

  test("a wire selected because it was just reconnected fans out from its source, and one clicked on is picked up", async () => {
    await model.startWiring(pin("xor", "a"), "pointer");
    await model.finishWiring(pin("Probe", "in"), anywhere);
    const moved = link("A", "out", "Probe", "in");
    expect(model.getState().selection).toEqual({ kind: "wire", wire: moved });

    await model.startWiring(pin("A", "out"), "pointer");
    expect(wiring().replaces).toBeUndefined();
    model.backOut();

    model.select({ kind: "wire", wire: wires()[0] });
    await model.startWiring(pin("A", "out"), "pointer");
    expect(wiring().replaces).toEqual(moved);
  });

  test("an output pin that is not the selected wire's source starts a new wire", async () => {
    model.select({ kind: "wire", wire: wires()[0] });

    await model.startWiring(pin("xor", "out"), "pointer");

    expect(wiring()).toMatchObject({ anchor: pin("xor", "out"), direction: "output" });
    expect(wiring().replaces).toBeUndefined();
    await model.finishWiring(pin("Probe", "in"), anywhere);
    expect(wires()).toHaveLength(4);
  });
});

describe("ending a wire on a new part", () => {
  beforeEach(buildXor);

  test("a wire released on empty canvas waits for a part, and nothing connects until one is chosen", async () => {
    const { draft } = model.getState();

    await model.startWiring(pin("A", "out"), "pointer");
    await model.dropWire({ x: 300, y: 420 });

    expect(attaching()).toMatchObject({ anchor: pin("A", "out"), direction: "output", width: 1, at: { x: 300, y: 420 } });
    expect(attachTypes(attaching())).toEqual(["OUTPUT"]);
    expect(statusText(model.getState())).toMatch(/Choose a part to end the wire/);
    expect(model.getState().draft).toBe(draft);
  });

  test("the chosen Output arrives connected where the wire was released, selected, as one undo step", async () => {
    const before = model.getState().draft;
    await model.startWiring(pin("A", "out"), "pointer");
    await model.dropWire({ x: 300, y: 420 });

    await model.attach({ type: "OUTPUT" });

    const added = ids().find((id) => !before.netlist.components.some((part) => part.id === id))!;
    expect(model.getState().draft.netlist.components.at(-1)).toEqual({ id: added, type: "OUTPUT" });
    expect(model.getState().draft.positions.get(added)).toEqual({ x: 300, y: 420 });
    expect(wires()).toEqual([...before.netlist.wires, link("A", "out", added, "in")]);
    expect(model.getState().selection).toEqual({ kind: "component", id: added });
    expect(model.getState().interaction.kind).toBe("idle");
    await model.toggleInput("A");
    expect(model.signalOf(added)).toBe(1);

    await model.undo();
    expect(model.getState().draft.netlist).toEqual(before.netlist);
    expect(model.signalOf("A")).toBe(1);
    await model.redo();
    expect(ids()).toContain(added);
    expect(wires()).toContainEqual(link("A", "out", added, "in"));
  });

  test("a part released close to the anchor's row takes that row, and one farther away stays where it was released", async () => {
    await model.startWiring(pin("A", "out"), "pointer");
    await model.dropWire({ x: 230, y: 175 });
    await model.attach({ type: "OUTPUT" });
    expect(model.getState().draft.positions.get("OUT1")).toEqual({ x: 230, y: 165 });
    await model.undo();

    await model.startWiring(pin("A", "out"), "pointer");
    await model.dropWire({ x: 230, y: 180 });
    await model.attach({ type: "OUTPUT" });
    expect(model.getState().draft.positions.get("OUT1")).toEqual({ x: 230, y: 180 });
  });

  test("a wire drawn back from an input pin ends on a new Input that drives it", async () => {
    await model.startWiring(pin("Probe", "in"), "pointer");
    await model.dropWire({ x: 420, y: 420 });

    expect(attaching()).toMatchObject({ anchor: pin("Probe", "in"), direction: "input", width: 1 });
    expect(attachTypes(attaching())).toEqual(["INPUT"]);
    await model.attach({ type: "INPUT" });

    expect(model.getState().draft.netlist.components.at(-1)).toEqual({ id: "C", type: "INPUT", initial: 0 });
    // The new input's output pin sits where the wire was released.
    expect(model.getState().draft.positions.get("C"), "its output pin sits where the wire was released").toEqual({ x: 420 - 108, y: 420 });
    expect(wires().at(-1)).toEqual(link("C", "out", "Probe", "in"));
    expect(model.signalOf("Probe")).toBe(0);
  });

  test("Esc puts the waiting wire away and leaves the circuit as it was", async () => {
    const { draft } = model.getState();
    await model.startWiring(pin("A", "out"), "pointer");
    await model.dropWire({ x: 300, y: 420 });

    model.backOut();

    expect(model.getState().interaction.kind).toBe("idle");
    expect(model.getState().notice).toMatchObject({ tone: "info", message: "Wire canceled.", at: { x: 300, y: 420 } });
    await model.attach({ type: "OUTPUT" });
    expect(model.getState().draft).toBe(draft);
  });

  const pair: Definitions = {
    pair: {
      name: "Pair",
      revision: "saved",
      netlist: {
        components: [
          { id: "x", type: "INPUT" }, { id: "y", type: "INPUT" }, { id: "both", type: "AND" }, { id: "result", type: "OUTPUT" },
        ],
        wires: [link("x", "out", "both", "a"), link("y", "out", "both", "b"), link("both", "out", "result", "in")],
      },
    },
  };

  test("a saved circuit arrives connected at the pin chosen for it, as one undo step", async () => {
    const before = model.getState().draft;
    await model.startWiring(pin("A", "out"), "pointer");
    await model.dropWire({ x: 300, y: 420 });

    await model.attach({ type: "SUBCIRCUIT", circuitId: "pair", pin: "y", definitions: pair });

    expect(model.getState().draft.netlist.components.at(-1)).toEqual({ id: "SUBCIRCUIT1", type: "SUBCIRCUIT", circuitId: "pair" });
    // Pin y is the second row of the placement, 18 below its origin.
    expect(model.getState().draft.positions.get("SUBCIRCUIT1"), "pin y, 18 below the origin, sits where the wire was released").toEqual({ x: 300, y: 402 });
    expect(wires().at(-1)).toEqual(link("A", "out", "SUBCIRCUIT1", "y"));
    expect(model.getState().definitions.pair).toBeDefined();
    expect(model.getState().selection).toEqual({ kind: "component", id: "SUBCIRCUIT1" });

    await model.undo();
    expect(model.getState().draft.netlist).toEqual(before.netlist);
  });

  test("a saved circuit's output can end a wire drawn back from an input pin", async () => {
    await model.startWiring(pin("Probe", "in"), "pointer");
    await model.dropWire({ x: 520, y: 470 });

    await model.attach({ type: "SUBCIRCUIT", circuitId: "pair", pin: "result", definitions: pair });

    expect(wires().at(-1)).toEqual(link("SUBCIRCUIT1", "result", "Probe", "in"));
    expect(model.getState().draft.positions.get("SUBCIRCUIT1")).toEqual({ x: 520 - 204, y: 470 });
    // The placement's own inputs are still unconnected, so Probe shows the unknown it now receives.
    expect(model.signalOf("Probe"), "the placement's own inputs are still unconnected").toBe("X");
  });
});

describe("a part made from a bus wire", () => {
  beforeEach(async () => {
    await placeBus("INPUT", "data", 4, 120, 165);
    await placeBus("OUTPUT", "shown", 4, 650, 330);
    await model.setInputValue("data", "1010");
  });

  test("an output bus pin offers an Output or a Split, and either takes the wire's width", async () => {
    await model.startWiring(pin("data", "out"), "pointer");
    await model.dropWire({ x: 400, y: 165 });
    expect(attaching()).toMatchObject({ direction: "output", width: 4 });
    expect(attachTypes(attaching())).toEqual(["OUTPUT", "SPLIT"]);
    await model.attach({ type: "SPLIT" });
    expect(model.getState().draft.netlist.components.at(-1)).toMatchObject({ id: "SPLIT1", type: "SPLIT", width: 4 });
    expect(wires().at(-1)).toEqual(link("data", "out", "SPLIT1", "in"));
    await model.undo();

    await model.startWiring(pin("data", "out"), "pointer");
    await model.dropWire({ x: 400, y: 165 });
    await model.attach({ type: "OUTPUT" });
    expect(model.getState().draft.netlist.components.at(-1)).toMatchObject({ id: "OUT1", type: "OUTPUT", width: 4 });
    expect(model.signalOf("OUT1")).toBe("1010");
  });

  test("an input bus pin offers an Input or a Join, and either takes the wire's width", async () => {
    await model.startWiring(pin("shown", "in"), "pointer");
    await model.dropWire({ x: 400, y: 330 });
    expect(attaching()).toMatchObject({ direction: "input", width: 4 });
    expect(attachTypes(attaching())).toEqual(["INPUT", "JOIN"]);
    await model.attach({ type: "JOIN" });
    expect(model.getState().draft.netlist.components.at(-1)).toMatchObject({ id: "JOIN1", type: "JOIN", width: 4 });
    expect(wires().at(-1)).toEqual(link("JOIN1", "out", "shown", "in"));
    await model.undo();

    await model.startWiring(pin("shown", "in"), "pointer");
    await model.dropWire({ x: 400, y: 330 });
    await model.attach({ type: "INPUT" });
    expect(model.getState().draft.netlist.components.at(-1)).toMatchObject({ type: "INPUT", width: 4, initial: "0000" });
    expect(model.signalOf("shown")).toBe("0000");
  });

  test("a single bit taken from a Split offers only a one-bit Output", async () => {
    await model.startWiring(pin("data", "out"), "pointer");
    await model.dropWire({ x: 400, y: 165 });
    await model.attach({ type: "SPLIT" });

    await model.startWiring(pin("SPLIT1", "bit1"), "pointer");
    await model.dropWire({ x: 700, y: 183 });
    expect(attaching()).toMatchObject({ direction: "output", width: 1 });
    expect(attachTypes(attaching())).toEqual(["OUTPUT"]);
    await model.attach({ type: "OUTPUT" });
    expect(model.getState().draft.netlist.components.at(-1)).toEqual({ id: "OUT1", type: "OUTPUT" });
    expect(wires().at(-1)).toEqual(link("SPLIT1", "bit1", "OUT1", "in"));
  });
});

describe("undoing a layout change keeps the running simulation", () => {
  /** A CLOCK drives a DFF whose inverted output feeds back to its input, so it toggles on each rising edge. */
  async function buildToggle() {
    await place("CLOCK", "clock", 110, 165);
    await place("DFF", "memory", 410, 165);
    await place("NOT", "invert", 410, 330);
    await model.setInitial("memory", 0);
    await wire("clock", "memory", "clk");
    await model.startWiring(pin("memory", "q"), "pointer");
    await model.finishWiring(pin("invert", "in"), anywhere);
    await wire("invert", "memory", "d");
  }
  const signals = () => ["clock", "memory", "invert"].map((id) => model.signalOf(id));

  test("a stepped flip-flop keeps its state when a move is undone and redone, and the next step carries on", async () => {
    await buildToggle();
    for (let step = 0; step < 3; step++) await model.stepClock();
    expect(signals()).toEqual([1, 0, 1]);
    const placed = model.getState().draft.positions.get("invert");

    model.dragComponent("invert", { x: 300, y: 420 });
    model.dropComponent();
    model.nudgeComponent("memory", { x: 1, y: 0 });
    await model.undo();
    await model.undo();
    expect(model.getState().draft.positions.get("invert")).toEqual(placed);
    expect(signals()).toEqual([1, 0, 1]);
    await model.redo();
    expect(signals()).toEqual([1, 0, 1]);

    await model.stepClock();
    expect(signals()).toEqual([0, 0, 1]);
    await model.stepClock();
    expect(signals()).toEqual([1, 1, 0]);
  });

  test("a playing clock keeps playing through a move and its undo", async () => {
    await buildToggle();
    vi.useFakeTimers();
    model.playClock();
    for (let step = 0; step < 3; step++) await vi.advanceTimersByTimeAsync(501);
    expect(signals()).toEqual([1, 0, 1]);

    model.dragComponent("invert", { x: 300, y: 420 });
    model.dropComponent();
    const undo = model.undo();
    await vi.advanceTimersByTimeAsync(1);
    await undo;
    expect(model.getState().playing).toBe(true);
    expect(signals()).toEqual([1, 0, 1]);

    for (let step = 0; step < 2; step++) await vi.advanceTimersByTimeAsync(501);
    expect(model.getState().playing).toBe(true);
    expect(signals()).toEqual([1, 1, 0]);
    model.pauseClock();
  });

  test("an arranged selection undone in one step keeps a playing clock running", async () => {
    await buildToggle();
    vi.useFakeTimers();
    model.playClock();
    await vi.advanceTimersByTimeAsync(501);
    expect(signals()).toEqual([1, 1, 0]);

    model.selectComponents(["clock", "memory", "invert"]);
    model.arrangeSelection("row");
    const undo = model.undo();
    await vi.advanceTimersByTimeAsync(1);
    await undo;
    expect(model.getState().playing).toBe(true);
    expect(signals()).toEqual([1, 1, 0]);
    model.pauseClock();
  });
});
