import { beforeEach, describe, expect, test } from "vitest";
import type { AuthoringCircuit, AuthoringComponent } from "../../engine/types";
import { createEngineCore, createLocalEngine } from "../engine/engine-core";
import type { Draft } from "./circuit-edits";
import { createEditorModel, followsParent, statusText, type EditorModel } from "./editor-model";
import { pinsFor, SUBCIRCUIT_ROW, SUBCIRCUIT_WIDTH, type Definitions } from "./subcircuit-pins";

let model: EditorModel;

beforeEach(() => {
  model = createEditorModel(createLocalEngine(createEngineCore()));
});

const pin = (text: string) => {
  const [component, pin] = text.split(".");
  return { component, pin };
};

const netlist = (components: AuthoringComponent[], wires: string[]): AuthoringCircuit => ({
  components,
  wires: wires.map((text) => {
    const [from, to] = text.split(" ");
    return { from: pin(from), to: pin(to) };
  }),
});

const drawn = (circuit: AuthoringCircuit): Draft => ({
  netlist: circuit,
  positions: new Map(circuit.components.map(({ id }, index) => [id, { x: 48 + 144 * index, y: 120 }])),
});

const placed = (id: string, circuitId: string): AuthoringComponent => ({ id, type: "SUBCIRCUIT", circuitId });
const saved = (circuits: Record<string, AuthoringCircuit>, revision = "original"): Definitions =>
  Object.fromEntries(Object.entries(circuits).map(([id, netlist]) => [id, { name: id, revision, netlist }]));

const flip = netlist([
  { id: "T", type: "INPUT", initial: 0 }, { id: "Clock", type: "CLOCK" }, { id: "Flip", type: "XOR" },
  { id: "Bit", type: "DFF", initial: 0 }, { id: "Q", type: "OUTPUT" },
], ["T.out Flip.a", "Bit.q Flip.b", "Flip.out Bit.d", "Clock.out Bit.clk", "Bit.q Q.in"]);

const counter = netlist([
  { id: "Count", type: "INPUT", initial: 0 }, { id: "Clock", type: "CLOCK" }, placed("Bit0", "flip"), placed("Bit1", "flip"),
  { id: "Q0", type: "OUTPUT" }, { id: "Q1", type: "OUTPUT" },
], ["Count.out Bit0.T", "Bit0.Q Bit1.T", "Clock.out Bit0.Clock", "Clock.out Bit1.Clock", "Bit0.Q Q0.in", "Bit1.Q Q1.in"]);

const top = netlist([
  { id: "Run", type: "INPUT", initial: 1 }, { id: "Main", type: "CLOCK" }, placed("Low", "counter"), placed("High", "counter"),
  { id: "Shown", type: "OUTPUT" },
], ["Run.out Low.Count", "Main.out Low.Clock", "Low.Q1 High.Count", "Main.out High.Clock", "High.Q0 Shown.in"]);

const circuits = { flip, counter };
const definitions = saved(circuits);

async function step(times: number) {
  for (let i = 0; i < times; i++) await model.stepClock();
}

const enter = (placement: string, id: keyof typeof circuits) =>
  model.openSubcircuit(placement, drawn(circuits[id]), { definitions: id === "counter" ? saved({ flip }) : {}, rootId: id });
const back = (levels?: number, revised = definitions) => model.returnToParent(async () => revised, undefined, levels);
const read = (...ids: string[]) => ids.map((id) => model.signalOf(id)).join("");
const follows = () => followsParent(model.getState());
const stored = () => model.getState().levels.stored;
const status = () => statusText(model.getState());
const notice = () => model.getState().notice;

const RESTARTED = "A saved circuit changed, so stored bits went back to their starting values.";

test("clock pins come after the inputs and are marked, wherever the CLOCK stands in the netlist", () => {
  const part = netlist([
    { id: "Q", type: "OUTPUT" }, { id: "Clock", type: "CLOCK" }, { id: "D", type: "INPUT", width: 4 },
    { id: "Tick", type: "CLOCK" }, { id: "Load", type: "INPUT" }, { id: "Bit", type: "DFF" },
  ], []);
  const pins = pinsFor(placed("part", "part"), saved({ part }).part);
  expect(pins.map(({ id, direction, clock = false, offset }) => [id, direction, clock, offset.x, offset.y / SUBCIRCUIT_ROW])).toEqual([
    ["D", "input", false, 0, 0], ["Load", "input", false, 0, 1], ["Clock", "input", true, 0, 2], ["Tick", "input", true, 0, 3],
    ["Q", "output", false, SUBCIRCUIT_WIDTH, 0],
  ]);
});

test("a placed T flip-flop toggles once its clock pin is wired", async () => {
  await model.openDraft(drawn(netlist([{ id: "One", type: "INPUT", initial: 1 }, { id: "Clock", type: "CLOCK" }], [])));
  model.openPicker({ x: 480, y: 240 });
  await model.placeSubcircuit("flip", saved({ flip }));
  model.editName("Bit0");
  await model.commitRename();
  for (const [from, to] of [["One.out", "Bit0.T"], ["Clock.out", "Bit0.Clock"]]) {
    await model.startWiring(pin(from), "keyboard");
    await model.settled();
    const { interaction } = model.getState();
    expect(interaction.kind === "wiring" && interaction.targets.get(to)).toMatchObject({ reason: null });
    await model.finishWiring(pin(to), { x: 0, y: 0 });
  }
  const bits = [];
  for (let i = 0; i < 5; i++) {
    bits.push(stored()["Bit0/Bit"]);
    await step(1);
  }
  expect(bits).toEqual([0, 1, 1, 0, 0]);
});

test.each([["high", 5], ["low", 6]] as const)("with the clock %s, placements one and two levels deep open on their own bits without an edge", async (level, steps) => {
  const clock = level === "high" ? 1 : 0;
  await model.openDraft(drawn(top), { definitions, rootId: "top" });
  await step(steps);
  const parent = model.getState();
  expect(stored()).toEqual({ "Low/Bit0/Bit": 1, "Low/Bit1/Bit": 1, "High/Bit0/Bit": 1, "High/Bit1/Bit": 0 });
  expect(follows()).toBeUndefined();

  await enter("Low", "counter");
  const expectLow = () => {
    expect([read("Count", "Clock", "Q0", "Q1"), follows()]).toEqual([`1${clock}11`, true]);
    expect(stored()).toEqual({ "Bit0/Bit": 1, "Bit1/Bit": 1 });
    expect(model.getState().history.readings.map(({ step }) => step)).toEqual([0]);
  };
  expectLow();
  const low = model.getState();

  await enter("Bit1", "flip");
  expect([read("T", "Clock", "Flip", "Bit", "Q"), follows()]).toEqual([`1${clock}011`, true]);
  await step(2);
  expect([read("Clock", "Bit"), follows()], "one rising edge toggles the private copy").toEqual([`${clock}0`, false]);
  await back();
  expect(model.getState()).toMatchObject({ draft: low.draft, levels: low.levels, received: low.received });
  expectLow();

  await step(1);
  await model.toggleInput("Count");
  expect(follows()).toBe(false);
  await model.resetSimulation();
  expectLow();
  await step(2);
  await enter("Bit0", "flip");
  expect([read("T", "Clock", "Bit"), follows()], "deeper placements read the open copy").toEqual([`1${clock}0`, true]);

  await back(2);
  expect(model.getState().history, "the parent keeps its steps and readings").toBe(parent.history);
  expect(model.getState().levels).toEqual(parent.levels);
  expect(status()).toBe("Low selected.");
  await enter("High", "counter");
  expect(read("Count", "Clock", "Q0", "Q1"), "the other placement of the same circuit has its own bits").toBe(`1${clock}10`);
  await back();
  await step(2);
  expect(stored()).toEqual({ "Low/Bit0/Bit": 0, "Low/Bit1/Bit": 0, "High/Bit0/Bit": 0, "High/Bit1/Bit": 1 });
  expect(model.getState().history.readings.at(-1)?.step).toBe(steps + 2);
});

test.each([["the parent has not wired", "Clock", []], ["an unsaved draft renamed", "Tick", ["Main.out Part.Clock"]]])(
  "a clock that %s starts at 0 inside and can be stepped, while the parent keeps its values", async (_, clock, wires) => {
    await model.openDraft(drawn(netlist([
      { id: "One", type: "INPUT", initial: 1 }, { id: "Main", type: "CLOCK" }, placed("Part", "flip"),
    ], ["One.out Part.T", ...wires])), { definitions, rootId: "top" });
    await step(3);
    const parent = model.getState();
    expect([read("Main"), stored()]).toEqual(["1", { "Part/Bit": 0 }]);
    const inside = netlist(flip.components.map((part) => part.id === "Clock" ? { id: clock, type: "CLOCK" } : part), [
      "T.out Flip.a", "Bit.q Flip.b", "Flip.out Bit.d", `${clock}.out Bit.clk`, "Bit.q Q.in",
    ]);
    await model.openSubcircuit("Part", drawn(inside), { definitions: {}, rootId: "flip" });
    const values = () => [read("T", clock, "Bit"), follows()];
    expect(values()).toEqual(["100", true]);
    await step(1);
    expect(values()).toEqual(["111", false]);
    await model.resetSimulation();
    expect(values()).toEqual(["100", true]);
    await back();
    expect(model.getState().levels).toEqual(parent.levels);
    expect(model.getState().history).toBe(parent.history);
    await step(2);
    expect(stored(), "only a wired clock pin steps the part").toEqual({ "Part/Bit": wires.length });
  });

test("a different clock level alone offers the parent's values", async () => {
  await model.openDraft(drawn(top), { definitions, rootId: "top" });
  await step(5);
  await enter("High", "counter");
  await enter("Bit1", "flip");
  expect([read("T", "Clock", "Bit"), follows()]).toEqual(["110", true]);
  await step(1);
  expect([read("T", "Clock", "Bit"), follows()], "a falling edge changes no bit").toEqual(["100", false]);
  await model.resetSimulation();
  expect([read("T", "Clock", "Bit"), follows()]).toEqual(["110", true]);
});

test("without an INPUT and a CLOCK left inside, a changed bit offers no parent's values", async () => {
  await model.openDraft(drawn(top), { definitions, rootId: "top" });
  await step(5);
  await enter("Low", "counter");
  await enter("Bit0", "flip");
  for (const [id, following] of [["T", false], ["Clock", undefined]] as const) {
    model.select({ kind: "component", id });
    await model.removeSelection();
    expect([read("Bit"), follows()], `without ${id}`).toEqual(["0", following]);
  }
});

test("a flip-flop renamed or added in an unsaved draft starts from its declared initial signal, and the others from the parent", async () => {
  const pair = netlist([
    { id: "Clock", type: "CLOCK" }, { id: "D", type: "INPUT" },
    { id: "A", type: "DFF", initial: 0 }, { id: "B", type: "DFF", initial: 0 },
  ], ["D.out A.d", "D.out B.d", "Clock.out A.clk", "Clock.out B.clk"]);
  await model.openDraft(drawn(netlist([
    { id: "One", type: "INPUT", initial: 1 }, { id: "Main", type: "CLOCK" }, placed("Pair", "pair"),
  ], ["One.out Pair.D", "Main.out Pair.Clock"])), { definitions: saved({ pair }), rootId: "top" });
  await step(1);
  expect(stored()).toEqual({ "Pair/A": 1, "Pair/B": 1 });
  await model.openSubcircuit("Pair", drawn(pair), { definitions: {}, rootId: "pair" });

  model.openPicker({ x: 480, y: 360 });
  await model.place("DFF");
  model.editName("Added");
  await model.commitRename();
  await model.setInitial("Added", 1);
  model.startRename("B");
  model.editName("Renamed");
  await model.commitRename();
  expect(read("Clock", "A", "Renamed", "Added"), "an edit restarts the open circuit").toBe("0001");
  expect(follows()).toBe(false);
  await model.resetSimulation();
  expect([read("Clock", "A", "Renamed", "Added"), follows()]).toEqual(["1101", true]);

  const draft = await model.captureDraft();
  await model.returnToParent(async () => saved({ pair }));
  expect(stored(), "the unsaved draft leaves the parent alone").toEqual({ "Pair/A": 1, "Pair/B": 1 });
  await model.reopenDraft(draft, async () => ({}), "pair", "Pair");
  expect([read("Clock", "A", "Renamed", "Added"), follows()]).toEqual(["1101", true]);

  await model.undo();
  await model.resetSimulation();
  expect(read("Clock", "A", "B", "Added"), "undoing the rename finds the parent's bit again").toBe("1111");
});

describe("a change to a saved circuit", () => {
  const pass = netlist([{ id: "In", type: "INPUT" }, { id: "Not", type: "NOT" }, { id: "Out", type: "OUTPUT" }], ["In.out Not.in", "Not.out Out.in"]);
  const withOtherGate = (circuit: AuthoringCircuit) => ({
    ...circuit, components: circuit.components.map((part) => part.type === "XOR" ? { ...part, type: "OR" as const }
      : part.type === "NOT" ? { ...part, type: "NOR" as const } : part),
    wires: circuit.wires.map((wire) => wire.to.component === "Not" ? { ...wire, to: { ...wire.to, pin: "a" } } : wire),
  });
  const changes = {
    layout: ({ components, wires }: AuthoringCircuit) => ({ components: [...components].reverse(), wires: [...wires].reverse() }),
    logic: withOtherGate,
    pins: (circuit: AuthoringCircuit) => netlist([{ id: "Other", type: "INPUT" }, ...circuit.components.slice(1)], []),
    withoutBit: ({ components, wires }: AuthoringCircuit) => ({
      components: components.filter(({ id }) => id !== "Bit"),
      wires: wires.filter(({ from, to }) => from.component !== "Bit" && to.component !== "Bit"),
    }),
  };
  const run: AuthoringComponent[] = [{ id: "Run", type: "INPUT", initial: 0 }, { id: "Main", type: "CLOCK" }];
  const parents = {
    nested: { part: flip, netlist: netlist([...run, placed("Part", "part")], ["Run.out Part.T", "Main.out Part.Clock"]) },
    own: {
      part: pass, netlist: netlist([...run, placed("Part", "part"), { id: "Held", type: "DFF", initial: 0 }],
        ["Run.out Part.In", "Run.out Held.d", "Main.out Held.clk"]),
    },
    none: { part: pass, netlist: netlist([...run, placed("Part", "part")], ["Run.out Part.In"]) },
  };
  const bits = () => Object.values(stored());

  async function open(holds: keyof typeof parents, first = (circuit: AuthoringCircuit) => circuit) {
    const { part, netlist } = parents[holds];
    await model.openDraft(drawn(netlist), { definitions: saved({ part: first(part) }), rootId: "parent" });
    await model.toggleInput("Run");
    await step(1);
  }

  async function apply(how: string, holds: keyof typeof parents, change: keyof typeof changes) {
    const revised = async () => saved({ part: changes[change](parents[holds].part) }, "revised");
    if (how === "Refresh") return model.refreshSubcircuits(revised);
    await model.openSubcircuit("Part", drawn(parents[holds].part), { definitions: {}, rootId: "part" });
    await model.returnToParent(revised);
  }

  describe.each([["Refresh", "Subcircuits refreshed."], ["Back", "Part selected."]])("reached by %s", (how, usual) => {
    const expectRestartNotice = (rows: number) => {
      const below = { x: 336 + SUBCIRCUIT_WIDTH / 2, y: 120 + (rows - 1) * SUBCIRCUIT_ROW + 15 };
      expect(notice()).toMatchObject({ message: RESTARTED, tone: "info", at: how === "Back" ? below : { x: 24, y: 24 } });
      expect(status()).toBe(usual);
    };
    const expectNoNotice = () => expect([notice(), status()]).toEqual([undefined, usual]);

    test.each(["nested", "own", "none"] as const)("keeps the run when only the layout changed, with %s bits", async (holds) => {
      await open(holds);
      const { history, levels } = model.getState();
      await apply(how, holds, "layout");
      expect(model.getState().definitions.part.revision).toBe("revised");
      expect(model.getState().history).toBe(history);
      expect(model.getState().levels).toEqual(levels);
      expectNoNotice();
    });

    test.each([["nested", 2], ["own", 1], ["none", undefined]] as const)(
      "restarts the run when the logic changed and says so only when bits were lost, with %s bits", async (holds, rows) => {
        await open(holds);
        expect([read("Run", "Main"), bits()]).toEqual(["11", holds === "none" ? [] : [1]]);
        await apply(how, holds, "logic");
        expect([read("Run", "Main"), bits()], "live inputs stay").toEqual(["10", holds === "none" ? [] : [0]]);
        expect(model.getState().history.readings).toHaveLength(1);
        if (rows) expectRestartNotice(rows);
        else expectNoNotice();
      });

    test("says nothing about bits when a part gains its first flip-flop", async () => {
      await open("nested", changes.withoutBit);
      expect([read("Run", "Main"), bits()]).toEqual(["11", []]);
      await apply(how, "nested", "layout");
      expect([read("Run", "Main"), bits()]).toEqual(["10", [0]]);
      expectNoNotice();
    });

    test("says that bits were lost when a part loses its last flip-flop", async () => {
      await open("nested");
      expect([read("Run", "Main"), bits()]).toEqual(["11", [1]]);
      await apply(how, "nested", "withoutBit");
      expect([read("Run", "Main"), bits()]).toEqual(["10", []]);
      expectRestartNotice(2);
    });

    test.each([["nested", "Part.T"], ["own", "Part.In"]] as const)(
      "says why the simulation paused instead when a wired pin is gone, with %s bits", async (holds, gone) => {
        await open(holds);
        await apply(how, holds, "pins");
        expect(status()).toMatch(/^Simulation paused\. /);
        expect(status()?.endsWith(`invalid input pin ${gone}`)).toBe(true);
        expect(notice()).toBeUndefined();
      });

    test.each(["nested", "own"] as const)("says nothing about bits when the simulation was paused before, with %s bits", async (holds) => {
      await open(holds, changes.pins);
      expect(status()).toMatch(/^Simulation paused/);
      await apply(how, holds, "layout");
      expect(model.getState().simulationProblem).toBeUndefined();
      expect(bits()).toEqual([0]);
      expectNoNotice();
    });
  });

  test("two levels down restarts each circuit above it on the way back", async () => {
    const revised = saved({ flip: withOtherGate(flip), counter }, "revised");
    for (const placements of [["Bit1", "Low"], ["Low"]]) {
      await model.openDraft(drawn(top), { definitions, rootId: "top" });
      await step(5);
      await enter("Low", "counter");
      await enter("Bit1", "flip");
      for (const placement of placements) {
        await back(placements.length === 1 ? 2 : 1, revised);
        expect(new Set(bits())).toEqual(new Set([0]));
        expect([status(), notice()?.message]).toEqual([`${placement} selected.`, RESTARTED]);
      }
      expect(read("Run", "Main")).toBe("10");
    }
  });

  test("restarts an open placement too, which then offers its parent's values again", async () => {
    await model.openDraft(drawn(top), { definitions, rootId: "top" });
    await step(5);
    await enter("Low", "counter");
    await model.refreshSubcircuits(async () => saved({ flip: changes.layout(flip) }, "layout"));
    expect([read("Count", "Clock", "Q0", "Q1"), follows(), notice()]).toEqual(["1111", true, undefined]);
    await model.refreshSubcircuits(async () => saved({ flip: withOtherGate(flip) }, "logic"));
    expect([read("Count", "Clock", "Q0", "Q1"), follows(), notice()?.message]).toEqual(["1000", false, RESTARTED]);
    await model.resetSimulation();
    expect([read("Count", "Clock", "Q0", "Q1"), follows()]).toEqual(["1111", true]);
  });
});
