import { describe, expect, test } from "vitest";
import { pathData, routeMidpoint, routeNets, TRACK_SPACING, type Box, type NetRequest, type RouteEnd } from "./wire-routes";
import type { SavedCircuit } from "../../format/saved-circuit";
import { pinKey } from "./circuit-edits";
import { pinLocation, routeKey, routeLayout, type Point } from "./layout";

const out = (x: number, y: number): RouteEnd => ({ x, y, facing: "right" });
const into = (x: number, y: number): RouteEnd => ({ x, y, facing: "left" });

/** Every segment of a route runs horizontally or vertically. */
function expectRightAngles(points: Point[]) {
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1], points[index]];
    expect(a.x === b.x || a.y === b.y, `segment ${index} from ${JSON.stringify(a)} to ${JSON.stringify(b)}`).toBe(true);
  }
}

/** Whether a segment passes through a box's inside. Touching its edge does not count. */
function enters([a, b]: [Point, Point], box: Box) {
  const [left, right] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
  const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  if (a.y === b.y) return box.y < a.y && a.y < box.y + box.height && Math.max(left, box.x) < Math.min(right, box.x + box.width);
  return box.x < a.x && a.x < box.x + box.width && Math.max(top, box.y) < Math.min(bottom, box.y + box.height);
}
const segments = (points: Point[]) => points.slice(1).map((point, index): [Point, Point] => [points[index], point]);

/** A crossing or a shared branch is fine. Different signals must not run along the same line. */
function expectSeparateTracks(paths: { source: string; points: Point[] }[]) {
  const runs = paths.flatMap(({ source, points }) => segments(points).map(([a, b]) => {
    const vertical = a.x === b.x;
    const [start, end] = vertical ? [a.y, b.y] : [a.x, b.x];
    return { source, vertical, line: vertical ? a.x : a.y, low: Math.min(start, end), high: Math.max(start, end) };
  }));
  for (const [index, run] of runs.entries()) {
    const conflict = runs.slice(index + 1).find(other => other.source !== run.source
      && other.vertical === run.vertical && other.line === run.line
      && Math.max(other.low, run.low) < Math.min(other.high, run.high));
    expect(conflict, `overlap with ${JSON.stringify(run)}`).toBeUndefined();
  }
}

const route = (net: NetRequest, obstacles: Box[] = []) => routeNets([net], obstacles)[0];

describe("routing a wire at right angles", () => {
  test("a target level with its source and ahead of it gets a straight wire", () => {
    const { paths, junctions } = route({ source: out(108, 40), targets: [{ key: "y", end: into(300, 40) }] });
    expect(paths.get("y")).toEqual([{ x: 108, y: 40 }, { x: 300, y: 40 }]);
    expect(junctions).toEqual([]);
  });

  test("a target at another height gets one vertical run between two horizontal ones, ending exactly on both pins", () => {
    const points = route({ source: out(108, 40), targets: [{ key: "y", end: into(300, 121) }] }).paths.get("y")!;
    expect(points).toHaveLength(4);
    expect(points[0]).toEqual({ x: 108, y: 40 });
    expect(points.at(-1)).toEqual({ x: 300, y: 121 });
    expectRightAngles(points);
    expect(points[1].y).toBe(40);
    expect(points[2].y).toBe(121);
    expect(points[1].x).toBeGreaterThan(108);
    expect(points[1].x).toBeLessThan(300);
  });

  test("a wire leaves and enters each pin in the direction the pin faces", () => {
    const points = route({ source: out(0, 0), targets: [{ key: "y", end: { x: 80, y: 120, facing: "up" } }] }).paths.get("y")!;
    expectRightAngles(points);
    expect(points[1].y).toBe(0);
    expect(points[1].x).toBeGreaterThan(0);
    const [before, end] = points.slice(-2);
    expect(end).toEqual({ x: 80, y: 120 });
    expect(before.x).toBe(80);
    expect(before.y).toBeLessThan(120);
  });

  test("a target behind its source gets a detour that clears both components", () => {
    const source = { x: 300, y: 0, width: 108, height: 44 };
    const target = { x: 100, y: 10, width: 108, height: 44 };
    const points = route({
      source: out(408, 22), sourceBox: source, targets: [{ key: "d", end: into(100, 23), box: target }],
    }).paths.get("d")!;
    expect(points[0]).toEqual({ x: 408, y: 22 });
    expect(points.at(-1)).toEqual({ x: 100, y: 23 });
    expectRightAngles(points);
    for (const segment of segments(points)) {
      expect(enters(segment, source), JSON.stringify(segment)).toBe(false);
      expect(enters(segment, target), JSON.stringify(segment)).toBe(false);
    }
  });

  test("the vertical run steps around a component standing between the pins", () => {
    const blocker = { x: 150, y: -20, width: 108, height: 200 };
    const points = route({ source: out(108, 0), targets: [{ key: "y", end: into(400, 150) }] }, [blocker]).paths.get("y")!;
    expectRightAngles(points);
    expect(points[1].x < 150 || points[1].x > 258).toBe(true);
  });
});

describe("routing a net with several destinations", () => {
  const fanOut: NetRequest = {
    source: out(108, 0),
    targets: [{ key: "top", end: into(300, -60) }, { key: "middle", end: into(300, 30) }, { key: "bottom", end: into(300, 90) }],
  };

  test("its wires share one trunk, so they leave the source together", () => {
    const { paths } = route(fanOut);
    const trunks = new Set([...paths.values()].map((points) => points[1].x));
    expect(trunks.size).toBe(1);
    for (const points of paths.values()) expectRightAngles(points);
  });

  test("a junction marks each point where a branch leaves the shared path, and nowhere else", () => {
    const { paths, junctions } = route(fanOut);
    const trunk = paths.get("top")![1].x;
    expect(junctions).toEqual(expect.arrayContaining([{ x: trunk, y: 0 }, { x: trunk, y: 30 }]));
    expect(junctions).toHaveLength(2);
  });

  test("two destinations on the same side branch once, where the lower one turns off", () => {
    const { paths, junctions } = route({ source: out(108, 0), targets: [{ key: "a", end: into(300, 40) }, { key: "b", end: into(300, 80) }] });
    const trunk = paths.get("a")![1].x;
    expect(junctions).toEqual([{ x: trunk, y: 40 }]);
  });
});

describe("routing several nets together", () => {
  test("wires of different nets that cross get no junction", () => {
    const [first, second] = routeNets([
      { source: out(108, 0), targets: [{ key: "a", end: into(300, 100) }] },
      { source: out(108, 100), targets: [{ key: "b", end: into(300, 0) }] },
    ], []);
    expect(first.junctions).toEqual([]);
    expect(second.junctions).toEqual([]);
  });

  test("nets whose vertical runs would overlap get their own tracks", () => {
    const [first, second] = routeNets([
      { source: out(108, 0), targets: [{ key: "a", end: into(300, 100) }] },
      { source: out(108, 50), targets: [{ key: "b", end: into(300, 150) }] },
    ], []);
    const trunks = [first.paths.get("a")![1].x, second.paths.get("b")![1].x];
    expect(Math.abs(trunks[0] - trunks[1])).toBeGreaterThanOrEqual(TRACK_SPACING);
  });

  test("detours of different nets into one column of inputs keep apart", () => {
    // Two gates stacked at x 100, each fed from a component further right, as in a counter's feedback.
    const gate = (y: number) => ({ x: 100, y: y - 22, width: 108, height: 44 });
    const source = (y: number) => ({ x: 400, y: y - 22, width: 108, height: 44 });
    const routed = routeNets([
      { source: out(508, 0), sourceBox: source(0), targets: [{ key: "first", end: into(100, -9), box: gate(0) }] },
      { source: out(508, 72), sourceBox: source(72), targets: [{ key: "second", end: into(100, 81), box: gate(72) }] },
      { source: out(508, 150), sourceBox: source(150), targets: [{ key: "third", end: into(100, 63), box: gate(72) }] },
    ], [gate(0), gate(72), source(0), source(72), source(150)]);
    expectSeparateTracks(routed.flatMap(({ paths }) => [...paths].map(([source, points]) => ({ source, points }))));
  });

  test("a net's route does not depend on where it is listed", () => {
    const nets: NetRequest[] = [
      { source: out(108, 0), targets: [{ key: "a", end: into(300, 100) }] },
      { source: out(108, 50), targets: [{ key: "b", end: into(300, 150) }] },
    ];
    const [a, b] = routeNets(nets, []);
    const [b2, a2] = routeNets([...nets].reverse(), []);
    expect(a2.paths).toEqual(a.paths);
    expect(b2.paths).toEqual(b.paths);
  });
});

describe("wiring on the saved CPU and ALU examples", () => {
  const examples = import.meta.glob<SavedCircuit>("../../examples/4-bit-cpu/*.json", { eager: true, import: "default" });
  const definitions = Object.fromEntries(Object.entries(examples).map(([name, circuit]) => [circuit.id, { ...circuit, name }]));

  function sheet(name: string) {
    const { netlist, positions } = examples[`../../examples/4-bit-cpu/${name}.json`];
    const draft = { netlist, positions: new Map(Object.entries(positions)) };
    const { paths } = routeLayout(netlist, draft.positions, definitions);
    expect(paths.size).toBe(netlist.wires.length);
    return { draft, positions, paths };
  }

  test("Run feeds NextPC0 without looping down through the accumulator bank", () => {
    const { paths, positions } = sheet("4-bit CPU");
    const feedback = paths.get("Run.out>NextPC0.b")!;
    expectRightAngles(feedback);
    const length = segments(feedback).reduce((sum, [a, b]) => sum + Math.hypot(a.x - b.x, a.y - b.y), 0);
    const [start, end] = [feedback[0], feedback.at(-1)!];
    const direct = Math.abs(start.x - end.x) + Math.abs(start.y - end.y);
    // Allow room to go around the parts at both ends, up to a round trip of one register row.
    expect(length - direct, "a detour around both ends takes at most a round trip of one register row").toBeLessThanOrEqual(2 * (positions.Acc1.y - positions.Acc0.y));
  });

  test("each sum wire clears the AndResult gate's ID on its way to the OR gate", () => {
    const { paths, positions } = sheet("4-bit ALU");
    for (let bit = 0; bit < 4; bit++) {
      const { x, y } = positions[`AndResult${bit}`];
      // The central part of the ID above the gate, away from font-dependent edges.
      const label = { x: x + 32, y: y - 36, width: 44, height: 9 };
      const path = paths.get(`AddResult${bit}.out>Result${bit}.a`)!;
      expect(segments(path).some(segment => enters(segment, label)), `AndResult${bit}`).toBe(false);
    }
  });

  test.each(["4-bit CPU", "4-bit ALU", "CPU Program"])("%s connects saved pins on separate tracks for different signals", (name) => {
    const { draft, paths } = sheet(name);
    const routes = draft.netlist.wires.map(wire => {
      const points = paths.get(routeKey(wire))!;
      expectRightAngles(points);
      expect(points[0]).toEqual(pinLocation(draft, definitions, wire.from, "output"));
      expect(points.at(-1)).toEqual(pinLocation(draft, definitions, wire.to, "input"));
      return { source: pinKey(wire.from), points };
    });
    expectSeparateTracks(routes);
  });
});

describe("reading a route", () => {
  test("the midpoint lies halfway along the route's length", () => {
    expect(routeMidpoint([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 30 }, { x: 40, y: 30 }])).toEqual({ x: 10, y: 25 });
  });

  test("path data draws straight segments through each corner", () => {
    expect(pathData([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 30 }])).toBe("M 0,0 H 10 V 30");
  });
});
