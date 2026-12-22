import type { AuthoringComponent, AuthoringWire } from "../../../../engine/types";
import type { CircuitDefinition } from "../../../../server/src/companion-protocol";
import { PINS, PORT_OUT, pinY, type Point } from "../../circuit-pins";

export type Definitions = Readonly<Record<string, CircuitDefinition>>;

export const SUBCIRCUIT_WIDTH = 204;
export const SUBCIRCUIT_ROW = 18;
export const BUS_WIDTHS = [2, 3, 4, 5, 6, 7, 8] as const;
export const DEFAULT_BUS_WIDTH = 4;
export const validBusWidth = (width: number) => Number.isInteger(width) && width >= 2 && width <= 8;

export interface PinDescriptor {
  id: string;
  direction: "input" | "output";
  offset: Point;
  width: number;
  unavailable?: true;
}

/** Visible pins in drawing order, with directions from the component or its saved definition. */
export function pinsFor(part: AuthoringComponent, definition?: CircuitDefinition, wires?: readonly AuthoringWire[]): PinDescriptor[] {
  if (part.type !== "SUBCIRCUIT") {
    const input = (id: string, width: number, y = 0): PinDescriptor => ({ id, direction: "input", width, offset: { x: 0, y } });
    const output = (id: string, width: number, y = 0): PinDescriptor => ({ id, direction: "output", width, offset: { x: PORT_OUT, y } });
    if (part.type === "LOW") return [output("out", 1)];
    if ("width" in part) {
      if (!validBusWidth(part.width)) return [];
      if (part.type === "INPUT") return [output("out", part.width)];
      if (part.type === "OUTPUT") return [input("in", part.width)];
      const bit = part.type === "SPLIT" ? output : input;
      const bits = Array.from({ length: part.width }, (_, index) => bit(`bit${index}`, 1, index * SUBCIRCUIT_ROW));
      return part.type === "SPLIT" ? [input("in", part.width), ...bits] : [...bits, output("out", part.width)];
    }
    const pins = PINS[part.type].map((id) => input(id, 1, pinY(part, id)));
    if (part.type !== "OUTPUT") pins.push(output(part.type === "DFF" ? "q" : "out", 1));
    return pins;
  }
  const components = definition?.netlist.components ?? [];
  return (["INPUT", "OUTPUT"] as const).flatMap((type, side) => {
    const column = new Map<string, number | undefined>();
    for (const child of components) {
      if (child.type !== type) continue;
      const width = "width" in child ? child.width : 1;
      if (width === 1 || validBusWidth(width)) column.set(child.id, width);
    }
    // Keep a labeled endpoint for each stale wire, even when the definition is missing entirely.
    for (const wire of wires ?? []) {
      const { component, pin } = side === 0 ? wire.to : wire.from;
      if (component === part.id && !column.has(pin)) column.set(pin, undefined);
    }
    return [...column].map(([id, width], index): PinDescriptor => ({
      id, direction: side === 0 ? "input" : "output", width: width ?? 1, unavailable: width === undefined ? true : undefined,
      offset: { x: side * SUBCIRCUIT_WIDTH, y: index * SUBCIRCUIT_ROW },
    }));
  });
}

export function definitionOf(part: AuthoringComponent, definitions: Definitions) {
  return part.type === "SUBCIRCUIT" && Object.hasOwn(definitions, part.circuitId) ? definitions[part.circuitId] : undefined;
}
