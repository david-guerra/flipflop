import type { Draft } from "./circuit-edits";

/** A fresh browser draft for the example, with ordinary editable components and wires. */
export function createHalfAdderDraft(): Draft {
  return {
    netlist: {
      components: [
        { id: "A", type: "INPUT", initial: 0 },
        { id: "B", type: "INPUT", initial: 0 },
        { id: "XOR", type: "XOR" },
        { id: "AND", type: "AND" },
        { id: "Sum", type: "OUTPUT" },
        { id: "Carry", type: "OUTPUT" },
      ],
      wires: [
        { from: { component: "A", pin: "out" }, to: { component: "XOR", pin: "a" } },
        { from: { component: "B", pin: "out" }, to: { component: "XOR", pin: "b" } },
        { from: { component: "A", pin: "out" }, to: { component: "AND", pin: "a" } },
        { from: { component: "B", pin: "out" }, to: { component: "AND", pin: "b" } },
        { from: { component: "XOR", pin: "out" }, to: { component: "Sum", pin: "in" } },
        { from: { component: "AND", pin: "out" }, to: { component: "Carry", pin: "in" } },
      ],
    },
    positions: new Map([
      ["A", { x: 48, y: 96 }], ["B", { x: 48, y: 192 }],
      ["XOR", { x: 244, y: 96 }], ["AND", { x: 244, y: 192 }],
      ["Sum", { x: 440, y: 96 }], ["Carry", { x: 440, y: 192 }],
    ]),
  };
}
