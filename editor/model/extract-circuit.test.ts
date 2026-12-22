import { expect, test } from "vitest";
import type { AuthoringCircuit, AuthoringComponent, CircuitValues } from "../../engine/types";
import { createEngineCore } from "../engine/engine-core";
import type { Draft } from "./circuit-edits";
import { widthOf } from "./editor-model";
import { extractCircuit, type Extraction } from "./extract-circuit";
import { boxAround, placedFootprint } from "./layout";
import type { Definitions } from "./subcircuit-pins";

/** Parts written as "ID TYPE", with a bus width or saved circuit when needed, one below the other on the sheet. */
function sheet(parts: string[], wires: string[]): Draft {
  const components = parts.map((text) => {
    const [id, type, detail] = text.split(" ");
    if (type === "SUBCIRCUIT") return { id, type, circuitId: detail };
    return { id, type, ...(detail && { width: Number(detail) }) };
  }) as AuthoringComponent[];
  const pin = (text: string, usual: string) => {
    const [component, name = usual] = text.split(".");
    return { component, pin: name };
  };
  return {
    netlist: {
      components,
      wires: wires.map((text) => {
        const [from, to] = text.split(" ");
        return { from: pin(from, "out"), to: pin(to, "in") };
      }),
    },
    positions: new Map(components.map(({ id }, index) => [id, { x: 12 + 150 * (index % 3), y: 48 + 96 * index }])),
  };
}

const saved = (name: string, { netlist }: Draft): Definitions => ({ [name]: { name, revision: "saved", netlist } });

const halfAdder = sheet(
  ["A INPUT", "B INPUT", "xor XOR", "and AND", "Sum OUTPUT", "Carry OUTPUT"],
  ["A xor.a", "B xor.b", "A and.a", "B and.b", "xor Sum", "and Carry"],
);

function extract(draft: Draft, ids: string[], definitions: Definitions = {}): Extraction {
  const extraction = extractCircuit(draft, definitions, ids);
  if (typeof extraction === "string") throw new Error(extraction);
  return extraction;
}

/** The signal each pin of the new placement connects to in the parent, as "source > pin" or "pin > target". */
function pinWiring({ placement, linkedTo }: Extraction) {
  return linkedTo("new").netlist.wires.flatMap(({ from, to }) =>
    to.component === placement ? [`${from.component}.${from.pin} > ${to.pin}`]
      : from.component === placement ? [`${from.pin} > ${to.component}.${to.pin}`] : []).sort();
}

const ports = ({ circuit }: Extraction, type: string) =>
  circuit.netlist.components.filter((part) => part.type === type).map(({ id }) => id).sort();

/** Every output for every combination of 0, 1 and X on the inputs, bit by bit. */
function truthTable(netlist: AuthoringCircuit, definitions: Definitions) {
  const engine = createEngineCore();
  const resolution = { definitions: Object.fromEntries(Object.entries(definitions).map(([id, { netlist }]) => [id, netlist])) };
  engine.load(netlist, {}, resolution);
  const inputs = netlist.components.filter(({ type }) => type === "INPUT");
  const outputs = netlist.components.filter(({ type }) => type === "OUTPUT").map(({ id }) => id).sort();
  const bits = inputs.reduce((total, part) => total + widthOf(part), 0);
  const table = Array.from({ length: 3 ** bits }, (_, row) => {
    let word = row.toString(3).padStart(bits, "0").replaceAll("2", "X");
    const values: CircuitValues = {};
    for (const part of inputs) {
      const value = word.slice(0, widthOf(part));
      word = word.slice(widthOf(part));
      values[part.id] = "width" in part || value === "X" ? value : value === "1" ? 1 : 0;
    }
    const { signals } = engine.setInputs(values);
    return outputs.map((id) => signals[id]);
  });
  engine.dispose();
  return table;
}

const passThrough = saved("pass", sheet(["in INPUT", "word INPUT 2", "out OUTPUT", "copy OUTPUT 2", "invert NOT"],
  ["in invert", "invert out", "word copy"]));

test.each<{ what: string; draft: Draft; ids: string[]; wiring: string[]; definitions?: Definitions }>([
  {
    what: "every part of a circuit", draft: halfAdder, ids: halfAdder.netlist.components.map(({ id }) => id),
    wiring: ["A.out > A", "B.out > B", "Carry > Carry.in", "Sum > Sum.in"],
  },
  {
    what: "the middle of a chain",
    draft: sheet(["A INPUT", "n1 NOT", "n2 NOT", "n3 NOT", "Y OUTPUT"], ["A n1", "n1 n2", "n2 n3", "n3 Y"]), ids: ["n2"],
    wiring: ["OUT1 > n3.in", "n1.out > IN1"],
  },
  {
    what: "signals that fan out on both sides of the edge",
    draft: sheet(["A INPUT", "B INPUT", "src NOT", "g1 AND", "g2 OR", "far XOR", "Y OUTPUT", "Z OUTPUT"],
      ["A src", "src g1.a", "src g2.a", "src far.a", "B g1.b", "g1 g2.b", "g1 far.b", "g1 Y", "g2 Z"]),
    ids: ["g1", "g2", "B", "Y", "Z"],
    wiring: ["B.out > B", "Y > Y.in", "Y > far.b", "Z > Z.in", "src.out > IN1"],
  },
  {
    what: "parts that feed the rest and are fed by it", // the placement alone looks like a loop
    draft: sheet(["A INPUT", "B INPUT", "first XOR", "between NOT", "last AND", "Y OUTPUT"],
      ["A first.a", "B first.b", "first between", "between last.a", "A last.b", "last Y"]),
    ids: ["first", "last", "A", "B", "Y"],
    wiring: ["A.out > A", "B.out > B", "OUT1 > between.in", "Y > Y.in", "between.out > IN1"],
  },
  {
    what: "buses, with an input left unwired",
    draft: sheet(["Data INPUT 2", "split SPLIT 2", "invert NOT", "loose AND", "join JOIN 2", "outer SPLIT 2", "Word OUTPUT 2", "Bit OUTPUT"],
      ["Data split", "split.bit0 invert", "invert join.bit1", "split.bit1 loose.a", "loose join.bit0", "join Word", "join outer", "outer.bit1 Bit"]),
    ids: ["Data", "split", "invert", "loose", "join"], wiring: ["Data.out > Data", "Word > Word.in", "Word > outer.in"],
  },
  {
    what: "a nested placement beside others", definitions: passThrough,
    draft: sheet(["A INPUT", "Bus INPUT 2", "before SUBCIRCUIT pass", "nested SUBCIRCUIT pass", "after SUBCIRCUIT pass", "Y OUTPUT", "Two OUTPUT 2"],
      ["A before.in", "Bus before.word", "before.out nested.in", "before.copy nested.word", "nested.out after.in", "nested.copy after.word",
        "after.out Y", "after.copy Two"]),
    ids: ["nested"], wiring: ["before.copy > copy", "before.out > out", "copy2 > after.word", "out2 > after.in"],
  },
])("extracting $what keeps every output and gives each crossing signal one pin", ({ draft, ids, wiring, definitions = {} }) => {
  const extraction = extract(draft, ids, definitions);
  expect(pinWiring(extraction)).toEqual(wiring.sort());
  const made = { ...definitions, ...saved("made", extraction.circuit) };
  expect(truthTable(extraction.linkedTo("made").netlist, made)).toEqual(truthTable(draft.netlist, definitions));
});

test("pin names stay unique and valid beside parts and pins that already use them", () => {
  const long = "Q".repeat(32);
  const definitions = saved("named", sheet([`${long} OUTPUT`, "IN1 OUTPUT", "gate OUTPUT"], []));
  // The first six signals come from placements, whose pins repeat each other and a chosen gate. The last has no name.
  const draft = sheet(["one SUBCIRCUIT named", "two SUBCIRCUIT named", "gate NAND", "IN1 NAND", "g3 NAND", "plain NOT", "g4 NOT", "OUT1 NOT", "Y OUTPUT"],
    [`one.${long} gate.a`, `two.${long} gate.b`, "one.IN1 IN1.a", "two.IN1 IN1.b", "one.gate g3.a", "two.gate g3.b", "plain g4",
      "gate OUT1", "OUT1 Y"]);
  const extraction = extract(draft, ["gate", "IN1", "g3", "g4", "OUT1"], definitions);
  const ids = extraction.circuit.netlist.components.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ports(extraction, "INPUT"), "one for each signal that enters the selection").toHaveLength(7);
  expect(ports(extraction, "INPUT")).toContain(long);
  // The engine checks each ID, and that no pin is driven twice.
  expect(() => createEngineCore().load(extraction.circuit.netlist, {}), "the engine accepts each ID and finds no pin driven twice").not.toThrow();
});

test("an input or output names its pin, chosen or not, and the other pins number around it", () => {
  // OUT1 and IN1 are the editor's own default names, and `through` sits above the parts that carry them.
  const draft = sheet(["above NOT", "through NOT", "below NOT", "gate NOT", "IN1 INPUT", "Other OUTPUT", "OUT1 OUTPUT"],
    ["above through", "through below", "IN1 gate", "gate Other", "gate OUT1"]);
  const signals = (ids: string[]) => pinWiring(extract(draft, ids));
  expect(signals(["through", "gate"]))
    .toEqual(["IN1.out > IN1", "OUT1 > below.in", "Other > OUT1.in", "Other > Other.in", "above.out > IN2"]);
  expect(signals(["through", "gate", "OUT1"]), "the chosen one of two outputs names their pin")
    .toEqual(["IN1.out > IN1", "OUT1 > OUT1.in", "OUT1 > Other.in", "OUT2 > below.in", "above.out > IN2"]);
});

test("a chosen input keeps its starting value in the new circuit", () => {
  const draft = sheet(["A INPUT", "Word INPUT 2", "not NOT", "split SPLIT 2", "Y OUTPUT", "Z OUTPUT"], ["A not", "Word split", "not Y", "split.bit0 Z"]);
  draft.netlist.components = draft.netlist.components.map((part) => part.id === "A" ? { ...part, initial: 1 }
    : part.id === "Word" ? { ...part, initial: "10" } : part) as AuthoringComponent[];
  const { circuit } = extract(draft, ["A", "Word", "not", "split", "Y", "Z"]);
  expect(circuit.netlist.components).toEqual(expect.arrayContaining([
    { id: "A", type: "INPUT", initial: 1 }, { id: "Word", type: "INPUT", width: 2, initial: "10" },
  ]));
});

test("the new circuit and its placement stay on the sheet without parts on top of each other", () => {
  const ids = Array.from({ length: 8 }, (_, index) => `g${index}`);
  const draft = sheet(["A INPUT", ...ids.map((id) => `${id} NAND`), ...ids.map((id) => `${id}Out OUTPUT`)],
    ids.flatMap((id, index) => [`${index ? ids[index - 1] : "A"} ${id}.a`, `A ${id}.b`, `${id} ${id}Out`]));
  // The gates touch the sheet's corner and stand closer together than their pins' own rows.
  ids.forEach((id, index) => draft.positions.set(id, { x: 12 + 160 * index, y: 48 }));
  const extraction = extract(draft, ids);
  const { circuit } = extraction;
  expect([...circuit.positions.keys()].sort()).toEqual(circuit.netlist.components.map(({ id }) => id).sort());
  const boxes = circuit.netlist.components.map(({ id }) => placedFootprint(circuit, {}, id));
  const parent = extraction.linkedTo("made");
  const { x, y } = boxAround([...boxes, placedFootprint(parent, saved("made", circuit), extraction.placement)]);
  expect(Math.min(x, y)).toBeGreaterThanOrEqual(0);
  const overlaps = boxes.flatMap((a, index) => boxes.slice(index + 1).filter((b) =>
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height));
  expect(overlaps).toEqual([]);
});

const clocked = sheet(["D INPUT", "clock CLOCK", "held DFF", "invert NOT", "spare NOT", "Q OUTPUT"],
  ["D held.d", "clock held.clk", "held.q invert", "invert Q"]);

test.each([
  ["only inputs and outputs", ["D", "Q"], /gate/i],
  ["a clock", ["clock", "invert", "Q"], /clock/i],
  ["a flip-flop", ["held", "invert", "Q"], /flip-flop/i],
  ["a gate that drives nothing", ["spare", "D", "Q"], /output/i],
])("a selection with %s is refused with a reason", (_, ids, reason) => {
  expect(extractCircuit(clocked, {}, ids)).toMatch(reason);
});

test("the logic beside a clock and a flip-flop can be extracted", () => {
  expect(pinWiring(extract(clocked, ["invert", "spare", "D", "Q"]))).toEqual(["Q > Q.in", "held.q > IN1"]);
});
