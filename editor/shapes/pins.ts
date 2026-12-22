import type { Component, Kind, Wire } from "../../engine/types";

export interface Point { x: number; y: number }

export const PORT_OUT = 108;

export const PINS = {
  INPUT: [], OUTPUT: ["in"], CLOCK: [],
  AND: ["a", "b"], OR: ["a", "b"], NOT: ["in"],
  XOR: ["a", "b"], NAND: ["a", "b"], NOR: ["a", "b"],
  DFF: ["d", "clk"],
} as const satisfies Record<Kind, readonly Wire["to"]["pin"][]>;

export function pinY(part: Component, pin: string): number {
  const pins: readonly string[] = PINS[part.type];
  return pins.length < 2 ? 0 : pins.indexOf(pin) === 0 ? -9 : 9;
}
