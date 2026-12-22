import { describe, expect, test } from "vitest";
import type { AuthoringComponent } from "../../engine/types";
import { alignmentFor } from "./alignment";
import type { Draft } from "./circuit-edits";
import type { Point } from "./layout";
import type { Definitions } from "./subcircuit-pins";

/**
 * A gate's footprint spans 108 across from its origin, its first input pin, and from 43 above it to 45 below. Its
 * edges and middle sit at x + 0, 54, 108 and y - 43, + 1, + 45. An INPUT's output row and an OUTPUT's input row sit at
 * its origin's y, and an XOR's inputs 9 above and below it.
 */
function sheet(...parts: [AuthoringComponent, Point][]): Draft {
  return {
    netlist: { components: parts.map(([part]) => part), wires: [] },
    positions: new Map(parts.map(([part, at]) => [part.id, at])),
  };
}

const REACH = 7;
const GATE = { width: 108, above: 43, below: 45 };
const XOR_INPUT_ABOVE_ORIGIN = 9;
const GUIDE_OVERHANG = 12;
const gate = (id: string, type: "NOT" | "XOR" = "NOT"): AuthoringComponent => ({ id, type });

describe("lining up a dragged part", () => {
  test("its left edges meet, with a guide that runs past both parts", () => {
    const draft = sheet([gate("still"), { x: 100, y: 100 }], [gate("moving"), { x: 400, y: 400 }]);

    const { origin, guides } = alignmentFor(draft, {}, ["moving"])("moving", { x: 104, y: 300 }, REACH);

    expect(origin).toEqual({ x: 100, y: 300 });
    // From 12 above the still part's top edge to 12 below the moving part's bottom edge.
    expect(guides).toEqual([{ from: { x: 100, y: 100 - GATE.above - GUIDE_OVERHANG }, to: { x: 100, y: 300 + GATE.below + GUIDE_OVERHANG } }]);
  });

  test("its middles meet when the parts differ in width", () => {
    const definitions: Definitions = {
      wide: { name: "Wide", revision: "saved", netlist: { components: [{ id: "in", type: "INPUT" }, { id: "out", type: "OUTPUT" }], wires: [] } },
    };
    // The placement is 204 wide, so its middle is at 100 + 102 = 202. The gate's middle is 54 past its origin.
    const draft = sheet([{ id: "block", type: "SUBCIRCUIT", circuitId: "wide" }, { x: 100, y: 100 }], [gate("moving"), { x: 0, y: 0 }]);

    const { origin, guides } = alignmentFor(draft, definitions, ["moving"])("moving", { x: 145, y: 300 }, REACH);

    expect(origin).toEqual({ x: 148, y: 300 });
    expect(guides).toHaveLength(1);
    expect(guides[0].from.x, "the middle of the 204 wide placement").toBe(202);
  });

  test("an input row meets another part's output row, so the wire between them runs straight", () => {
    const draft = sheet([{ id: "A", type: "INPUT", initial: 0 }, { x: 100, y: 100 }], [gate("xor", "XOR"), { x: 0, y: 0 }]);

    // xor.a, 9 above the origin, comes within 3 of A's output row. Its edges are 12 away.
    const { origin, guides } = alignmentFor(draft, {}, ["xor"])("xor", { x: 300, y: 112 }, REACH);

    expect(origin).toEqual({ x: 300, y: 100 + XOR_INPUT_ABOVE_ORIGIN });
    expect(guides).toHaveLength(1);
    expect([guides[0].from.y, guides[0].to.y]).toEqual([100, 100]);
  });

  test("of lines equally near, a pin row wins over an edge", () => {
    const draft = sheet([{ id: "A", type: "INPUT", initial: 0 }, { x: 100, y: 100 }], [gate("xor", "XOR"), { x: 0, y: 0 }]);

    // At 104.5, xor.a is 4.5 below A's output row, and the gate's top, middle and bottom are 4.5 below A's.
    const { origin } = alignmentFor(draft, {}, ["xor"])("xor", { x: 300, y: 104.5 }, REACH);

    expect(origin.y, "the pin rows and the edges are all 4.5 apart").toBe(100 + XOR_INPUT_ABOVE_ORIGIN);
  });

  test("a pin row lines up before a nearer part's edge that is just as near", () => {
    // Both sit 3 away: the nearer Output's top edge, and the farther Input's output row against the dragged input row.
    const draft = sheet(
      [{ id: "near", type: "OUTPUT" }, { x: 300, y: 100 }], [{ id: "A", type: "INPUT", initial: 0 }, { x: 0, y: 100 }],
      [{ id: "moving", type: "OUTPUT" }, { x: 0, y: 0 }],
    );

    const { origin, guides } = alignmentFor(draft, {}, ["moving"])("moving", { x: 350, y: 103 }, REACH);

    expect(origin, "the row and the edge are both 3 away").toEqual({ x: 350, y: 100 });
    // The guide runs along the row the wire from A would take, across A and the dragged part.
    expect(guides).toEqual([{ from: { x: -GUIDE_OVERHANG, y: 100 }, to: { x: 350 + GATE.width + GUIDE_OVERHANG, y: 100 } }]);
  });

  test("of parts equally near in line, the nearer one gives the guide", () => {
    const draft = sheet([gate("far"), { x: 100, y: 700 }], [gate("near"), { x: 100, y: 100 }], [gate("moving"), { x: 0, y: 0 }]);

    const { origin, guides } = alignmentFor(draft, {}, ["moving"])("moving", { x: 103, y: 300 }, REACH);

    expect(origin.x).toBe(100);
    expect(guides).toEqual([{ from: { x: 100, y: 100 - GATE.above - GUIDE_OVERHANG }, to: { x: 100, y: 300 + GATE.below + GUIDE_OVERHANG } }]);
  });

  test("both axes can line up at once, each with its own guide", () => {
    const draft = sheet([gate("left"), { x: 100, y: 100 }], [gate("right"), { x: 500, y: 300 }], [gate("moving"), { x: 0, y: 0 }]);

    const { origin, guides } = alignmentFor(draft, {}, ["moving"])("moving", { x: 102, y: 297 }, REACH);

    expect(origin).toEqual({ x: 100, y: 300 });
    expect(guides).toHaveLength(2);
    expect(guides.map(({ from, to }) => (from.x === to.x ? "vertical" : "horizontal")).sort()).toEqual(["horizontal", "vertical"]);
  });

  test("lines out of reach leave the part where the pointer put it, with no guide", () => {
    const draft = sheet([gate("still"), { x: 100, y: 100 }], [gate("moving"), { x: 0, y: 0 }]);

    const wanted = { x: 108, y: 300 };
    expect(alignmentFor(draft, {}, ["moving"])("moving", wanted, REACH)).toEqual({ origin: wanted, guides: [] });
    expect(alignmentFor(draft, {}, ["moving"])("moving", wanted, 8).origin).toEqual({ x: 100, y: 300 });
  });

  test("parts that move together never line up with each other", () => {
    const draft = sheet([gate("first"), { x: 100, y: 100 }], [gate("second"), { x: 400, y: 400 }]);

    const wanted = { x: 104, y: 300 };
    expect(alignmentFor(draft, {}, ["first", "second"])("second", wanted, REACH)).toEqual({ origin: wanted, guides: [] });
  });
});
