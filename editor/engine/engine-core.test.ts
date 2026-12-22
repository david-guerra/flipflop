import { expect, test } from "vitest";
import type { AuthoringCircuit } from "../../engine/types";
import { createEngineCore } from "./engine-core";

test("a rejected bus wire names both widths and the bus part that resolves it", () => {
  const netlist: AuthoringCircuit = {
    components: [
      { id: "A", type: "INPUT", width: 4, initial: "0000" },
      { id: "Result", type: "OUTPUT", width: 4 },
      { id: "Pair", type: "OUTPUT", width: 2 },
      { id: "scalar", type: "OUTPUT" },
      { id: "bit", type: "INPUT", initial: 0 },
    ],
    wires: [],
  };
  const [narrowing, widening, matching, resizing] = createEngineCore().checkWires(netlist, [
    { from: { component: "A", pin: "out" }, to: { component: "scalar", pin: "in" } },
    { from: { component: "bit", pin: "out" }, to: { component: "Result", pin: "in" } },
    { from: { component: "A", pin: "out" }, to: { component: "Result", pin: "in" } },
    { from: { component: "A", pin: "out" }, to: { component: "Pair", pin: "in" } },
  ]);
  expect(narrowing).toBe("Bus width mismatch: A.out carries 4 bits but scalar.in takes 1 bit. "
    + "Use a Split bus to break A.out into single bits, or connect pins of the same width.");
  expect(widening).toBe("Bus width mismatch: bit.out carries 1 bit but Result.in takes 4 bits. "
    + "Use a Join bus to combine single bits into 4 bits for Result.in, or connect pins of the same width.");
  expect(resizing).toContain("Use a Split bus and a Join bus");
  expect(matching).toBeNull();
});

test("the wire being drawn counts toward the limit of 2,048 wires with linked circuits included", () => {
  const joins = Array.from({ length: 64 }, (_, index) => `join${index}`);
  const wires = joins.flatMap((join) => Array.from({ length: 8 }, (_, bit) =>
    ({ from: { component: "in", pin: "out" }, to: { component: join, pin: `bit${bit}` } })));
  const child = (wireCount: number): AuthoringCircuit => ({
    components: [{ id: "in", type: "INPUT" }, ...joins.map((id) => ({ id, type: "JOIN" as const, width: 8 }))],
    wires: wires.slice(0, wireCount),
  });
  const netlist: AuthoringCircuit = {
    components: [
      { id: "A", type: "INPUT" }, { id: "Q", type: "OUTPUT" },
      ...["p1", "p2", "p3", "p4"].map((id) => ({ id, type: "SUBCIRCUIT" as const, circuitId: "child" })),
    ],
    wires: [],
  };
  const drawn = [{ from: { component: "A", pin: "out" }, to: { component: "Q", pin: "in" } }];
  const check = (wireCount: number) => createEngineCore().checkWires(netlist, drawn, { definitions: { child: child(wireCount) } });
  expect(check(511)).toEqual([null]);
  expect(check(512)).toEqual(["expanded circuit exceeds 2,048 wires"]);
});
