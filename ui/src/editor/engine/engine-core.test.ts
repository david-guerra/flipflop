import { expect, test } from "vitest";
import type { AuthoringCircuit } from "../../../../engine/types";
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
