import type { AuthoringWire } from "../../../../engine/types";
import { PORT_OUT } from "../../circuit-pins";
import {
  addComponent, atWidth, connect, defaultId, findComponent, moveComponents, pinKey, removeComponents, type Draft,
} from "./circuit-edits";
import { uniqueId } from "./clipboard";
import { boxAround, clampOffset, clampPosition, footprint, pinLocation, placedFootprint } from "./layout";
import { definitionOf, pinsFor, type Definitions } from "./subcircuit-pins";

/** Part of a draft as a circuit of its own, and the draft with one placement of that circuit in its place. */
export interface Extraction {
  /** The chosen components with their wires, and an INPUT or OUTPUT for each signal that crossed into or out of them. */
  circuit: Draft;
  /** How many components move into the circuit. */
  count: number;
  /** The ID of the placement that takes their place. */
  placement: string;
  /** The draft that uses the circuit once it is saved under `circuitId`. */
  linkedTo(circuitId: string): Draft;
}

/** Canvas units between the extracted components and the column of inputs or outputs beside them, and between its rows. */
const PORT_GAP = 72;
const PORT_ROW = 96;

/**
 * Turns the chosen components into a circuit of their own, or says why they can't be one. Chosen INPUT and OUTPUT
 * components stay in the draft. A pin connected to an INPUT or OUTPUT takes its name.
 */
export function extractCircuit(draft: Draft, definitions: Definitions, ids: readonly string[]): Extraction | string {
  const { components, wires } = draft.netlist;
  const members = components.filter(({ id, type }) => ids.includes(id) && type !== "INPUT" && type !== "OUTPUT");
  if (members.length === 0) return "Select the gates or saved circuits that should become a circuit.";
  if (members.some(({ type }) => type === "CLOCK" || type === "DFF")) {
    return "A circuit with a clock or flip-flop can’t be placed inside another one. Select only the logic between them.";
  }
  const inside = new Set(members.map(({ id }) => id));
  const locate = (pin: AuthoringWire["from"], direction: "input" | "output") => pinLocation(draft, definitions, pin, direction).y;

  // Every signal that crosses gets one pin, however many wires carry it, from top to bottom.
  const crossing = new Map<string, AuthoringWire[]>();
  for (const wire of wires) {
    if (inside.has(wire.from.component) === inside.has(wire.to.component)) continue;
    const signal = pinKey(wire.from);
    crossing.set(signal, [...crossing.get(signal) ?? [], wire]);
  }
  const signals = [...crossing.values()].map((carriers) => {
    const { from } = carriers[0];
    const leaves = inside.has(from.component);
    const source = findComponent(draft, from.component)!;
    const ends = (leaves ? carriers.map(({ to }) => findComponent(draft, to.component)!) : [source])
      .filter(({ type }) => type === (leaves ? "OUTPUT" : "INPUT"));
    const y = leaves ? locate(from, "output") : Math.min(...carriers.map(({ to }) => locate(to, "input")));
    return { from, carriers, leaves, source, named: ends.find(({ id }) => ids.includes(id)) ?? ends[0], y };
  }).sort((a, b) => a.y - b.y);
  if (!signals.some(({ leaves }) => leaves)) return "Connect an output of the selection to the rest of the circuit first.";

  const box = boxAround(members.map(({ id }) => placedFootprint(draft, definitions, id)));
  const placement = defaultId(draft, "SUBCIRCUIT");
  // An INPUT or OUTPUT gives its pin its own ID, which no other component has. The other pins number around those.
  const taken = new Set([...inside, ...signals.flatMap(({ named }) => named?.id ?? [])]);
  const nextRow = { INPUT: -Infinity, OUTPUT: -Infinity };
  let circuit = removeComponents(draft, components.flatMap(({ id }) => (inside.has(id) ? [] : [id])));
  let rest = removeComponents(draft, inside);
  for (const { from, carriers, leaves, source, named, y } of signals) {
    const type = leaves ? "OUTPUT" : "INPUT";
    const id = named?.id ?? uniqueId(taken, source.type === "SUBCIRCUIT" ? from.pin : leaves ? "OUT1" : "IN1");
    taken.add(id);
    const width = pinsFor(source, definitionOf(source, definitions)).find((pin) => pin.id === from.pin && pin.direction === "output")!.width;
    const at = { x: leaves ? box.x + box.width + PORT_GAP : box.x - PORT_GAP - PORT_OUT, y: Math.max(y, nextRow[type]) };
    nextRow[type] = at.y + PORT_ROW;
    circuit = addComponent(circuit, named ?? atWidth({ id, type }, width)!, at);
    const outer = { component: placement, pin: id };
    if (leaves) {
      circuit = connect(circuit, { from, to: { component: id, pin: "in" } });
      for (const { to } of carriers) rest = connect(rest, { from: outer, to });
    } else {
      for (const { to } of carriers) circuit = connect(circuit, { from: { component: id, pin: "out" }, to });
      rest = connect(rest, { from, to: outer });
    }
  }

  // The new circuit starts at the sheet's top left. Its placement goes where the middle of the components was.
  const shift = clampOffset(circuit.positions.values(), { x: -Infinity, y: -Infinity });
  circuit = moveComponents(circuit, new Map([...circuit.positions].map(([id, { x, y }]) => [id, { x: x + shift.x, y: y + shift.y }])));
  const part = (circuitId: string) => ({ id: placement, type: "SUBCIRCUIT" as const, circuitId });
  const size = footprint(part(""), { name: "", revision: "", netlist: circuit.netlist });
  const at = clampPosition({
    x: Math.round(box.x + (box.width - size.width) / 2), y: Math.round(box.y + (box.height - size.height) / 2 - size.y),
  });
  return { circuit, count: members.length, placement, linkedTo: (circuitId) => addComponent(rest, part(circuitId), at) };
}
