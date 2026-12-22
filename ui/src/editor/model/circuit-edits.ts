import type { AuthoringCircuit, AuthoringComponent, AuthoringWire, CircuitPinRef } from "../../../../engine/types";
import type { Point } from "../../circuit-pins";
import { validBusWidth } from "./subcircuit-pins";

/** A browser draft: the netlist being edited and its layout, keyed by component ID. */
export interface Draft {
  netlist: AuthoringCircuit;
  positions: Map<string, Point>;
}

/** A component pin, such as `xor.a` or `A.out`. */
export type PinRef = CircuitPinRef;

export const pinKey = ({ component, pin }: PinRef) => `${component}.${pin}`;

/** Identifies a wire by the input pin it drives, since each input pin accepts one driver. */
export function wireKey({ to }: AuthoringWire) {
  return pinKey(to);
}

export function findComponent({ netlist }: Draft, id: string) {
  return netlist.components.find((part) => part.id === id);
}

export function defaultId({ netlist }: Draft, kind: AuthoringComponent["type"]) {
  const ids = new Set(netlist.components.map(({ id }) => id));
  if (kind === "INPUT") {
    const letter = [..."ABCDEFGH"].find((candidate) => !ids.has(candidate));
    if (letter) return letter;
  }
  const prefix = kind === "OUTPUT" ? "OUT" : kind === "INPUT" ? "IN" : kind;
  let suffix = 1;
  while (ids.has(`${prefix}${suffix}`)) suffix++;
  return `${prefix}${suffix}`;
}

/**
 * The component at another width, keeping its ID, or undefined when it cannot take that width. An INPUT or OUTPUT of
 * one bit is an ordinary one. A bus INPUT starts at zero.
 */
export function atWidth(part: Pick<AuthoringComponent, "id" | "type">, width: number): AuthoringComponent | undefined {
  const { id, type } = part;
  if (type !== "INPUT" && type !== "OUTPUT" && type !== "SPLIT" && type !== "JOIN") return;
  if (width === 1 && (type === "INPUT" || type === "OUTPUT")) return type === "INPUT" ? { id, type, initial: 0 } : { id, type };
  if (!validBusWidth(width)) return;
  return type === "INPUT" ? { id, type, width, initial: "0".repeat(width) } : { id, type, width };
}

/** The bits a component carries: its width, or one for an ordinary component. */
export const widthOf = (part: AuthoringComponent) => "width" in part ? part.width : 1;

export function addComponent({ netlist, positions }: Draft, part: AuthoringComponent, point: Point): Draft {
  return {
    netlist: { ...netlist, components: [...netlist.components, part] },
    positions: new Map(positions).set(part.id, point),
  };
}

/** Renames a component and every wire end that refers to it, keeping its position. */
export function renameComponent({ netlist, positions }: Draft, from: string, to: string): Draft {
  const rename = (id: string) => (id === from ? to : id);
  return {
    netlist: {
      components: netlist.components.map((part) => (part.id === from ? { ...part, id: to } : part)),
      wires: netlist.wires.map(({ from: source, to: target }) => ({
        from: { ...source, component: rename(source.component) },
        to: { ...target, component: rename(target.component) },
      })),
    },
    positions: new Map([...positions].map(([id, point]) => [rename(id), point])),
  };
}

/** Points a placement at another saved circuit, keeping its ID, position and wires. */
export function relinkPlacement({ netlist, positions }: Draft, id: string, circuitId: string): Draft {
  const components = netlist.components.map((part) => (part.id === id && part.type === "SUBCIRCUIT" ? { ...part, circuitId } : part));
  return { netlist: { ...netlist, components }, positions };
}

/** Removes several components together with every wire attached to any of them. */
export function removeComponents({ netlist, positions }: Draft, ids: Iterable<string>): Draft {
  const gone = new Set(ids);
  return {
    netlist: {
      components: netlist.components.filter((part) => !gone.has(part.id)),
      wires: netlist.wires.filter(({ from, to }) => !gone.has(from.component) && !gone.has(to.component)),
    },
    positions: new Map([...positions].filter(([id]) => !gone.has(id))),
  };
}

/** Puts components at new positions, keeping the netlist. */
export function moveComponents(draft: Draft, moves: ReadonlyMap<string, Point>): Draft {
  return { ...draft, positions: new Map([...draft.positions, ...moves]) };
}

export function connect({ netlist, positions }: Draft, wire: AuthoringWire): Draft {
  return { netlist: { ...netlist, wires: [...netlist.wires, wire] }, positions };
}

/** Moves an end of the wire that drives `old`'s input pin, keeping the wire's place among the others. */
export function reconnect({ netlist, positions }: Draft, old: AuthoringWire, wire: AuthoringWire): Draft {
  const key = wireKey(old);
  return { netlist: { ...netlist, wires: netlist.wires.map((candidate) => (wireKey(candidate) === key ? wire : candidate)) }, positions };
}

export function disconnect({ netlist, positions }: Draft, wire: AuthoringWire): Draft {
  const key = wireKey(wire);
  return { netlist: { ...netlist, wires: netlist.wires.filter((candidate) => wireKey(candidate) !== key) }, positions };
}
