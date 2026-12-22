import type { AuthoringComponent, CircuitValue } from "../../../../engine/types";
import type { Levels } from "../engine/circuit-engine";
import { findComponent, pinKey, type Draft, type PinRef } from "./circuit-edits";
import { definitionOf, pinsFor, type Definitions } from "./subcircuit-pins";

const unknown = (width: number) => width === 1 ? "X" as const : "X".repeat(width);

export function componentValue(levels: Levels, part: AuthoringComponent): CircuitValue {
  const value = part.type === "JOIN" ? levels.pins[`${part.id}.out`] : levels.signals[part.id];
  return value ?? unknown("width" in part ? part.width : 1);
}

export function outputValue(levels: Levels, part: AuthoringComponent, pin: PinRef, width = 1): CircuitValue {
  if (part.type !== "SUBCIRCUIT" && part.type !== "SPLIT" && part.type !== "JOIN") return componentValue(levels, part);
  return levels.pins[pinKey(pin)] ?? unknown(width);
}

/**
 * A signal the Signals panel can show, pin, record, and explain: an output pin, or an OUTPUT's `in` pin, which
 * shows the value the OUTPUT reads.
 */
export type SignalRef = PinRef;

/** The signals a component offers: its output pins, or the one value an OUTPUT reads. */
export function signalsOf(part: AuthoringComponent, definitions: Definitions): SignalRef[] {
  if (part.type === "OUTPUT") return [{ component: part.id, pin: "in" }];
  return pinsFor(part, definitionOf(part, definitions))
    .filter(({ direction, unavailable }) => direction === "output" && !unavailable)
    .map(({ id }) => ({ component: part.id, pin: id }));
}

/** The bits a signal carries, or undefined when its component or pin is gone. */
export function signalWidth({ netlist }: Draft, definitions: Definitions, { component, pin }: SignalRef): number | undefined {
  const part = netlist.components.find(({ id }) => id === component);
  if (!part) return;
  if (part.type === "OUTPUT") return pin === "in" ? ("width" in part ? part.width : 1) : undefined;
  const descriptor = pinsFor(part, definitionOf(part, definitions))
    .find(({ id, direction, unavailable }) => id === pin && direction === "output" && !unavailable);
  return descriptor?.width;
}

/** A signal's value in a set of levels, or undefined when its component or pin is gone. */
export function signalValue(draft: Draft, definitions: Definitions, levels: Levels, signal: SignalRef): CircuitValue | undefined {
  const width = signalWidth(draft, definitions, signal);
  if (width === undefined) return;
  const part = findComponent(draft, signal.component)!;
  return part.type === "OUTPUT" ? componentValue(levels, part) : outputValue(levels, part, signal, width);
}

/** A signal's name: the component's ID, or the pin's key when the component has several outputs. */
export function signalName(draft: Draft, signal: SignalRef): string {
  const part = findComponent(draft, signal.component);
  return part?.type === "SUBCIRCUIT" || part?.type === "SPLIT" ? pinKey(signal) : signal.component;
}

export const sameSignal = (a: SignalRef | undefined, b: SignalRef | undefined) =>
  a?.component === b?.component && a?.pin === b?.pin;

/**
 * A bus value as numbers: hexadecimal and unsigned decimal, such as "Hex 2A · Decimal 42". A value with unknown bits
 * names them instead, numbered from bit 0, the rightmost.
 */
export function busNumbers(value: string): string {
  const unknown = [...value].flatMap((bit, index) => (bit === "X" ? [value.length - 1 - index] : []));
  if (unknown.length) return `Unknown ${unknown.length === 1 ? "bit" : "bits"} ${unknown.join(", ")}`;
  const number = parseInt(value, 2);
  return `Hex ${number.toString(16).toUpperCase().padStart(Math.ceil(value.length / 4), "0")} · Decimal ${number}`;
}

/** The value with one bit, numbered from bit 0 on the right, set to 0, 1, or X. */
export function withBit(value: string, bit: number, level: "0" | "1" | "X") {
  if (!Number.isInteger(bit) || bit < 0 || bit >= value.length) return value;
  const index = value.length - 1 - bit;
  return value.slice(0, index) + level + value.slice(index + 1);
}
