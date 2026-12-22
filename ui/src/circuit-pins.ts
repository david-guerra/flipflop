import type { Component, Kind, Wire } from "../../engine/types";

/** A position in canvas units. */
export interface Point { x: number; y: number }

/** Where a component's output pin sits, relative to its first input pin. */
export const PORT_OUT = 108;

/** The input pins of each component type, from top to bottom. */
export const PINS = {
  INPUT: [], OUTPUT: ["in"], CLOCK: [],
  AND: ["a", "b"], OR: ["a", "b"], NOT: ["in"],
  XOR: ["a", "b"], NAND: ["a", "b"], NOR: ["a", "b"],
  DFF: ["d", "clk"],
} as const satisfies Record<Kind, readonly Wire["to"]["pin"][]>;

/** The vertical offset of an input pin from the component's origin. */
export function pinY(part: Component, pin: string): number {
  const pins: readonly string[] = PINS[part.type];
  return pins.length < 2 ? 0 : pins.indexOf(pin) === 0 ? -9 : 9;
}
