import type { Point } from "../shapes/pins";

/**
 * The direction a wire leaves a pin in. Today every output faces right and every input faces left. A part turned a
 * quarter would turn its pins, so the router takes the facing as an input instead of assuming it.
 */
export type Facing = "left" | "right" | "up" | "down";

/** A pin a wire starts or ends on. */
export interface RouteEnd extends Point { facing: Facing }

export interface Box { x: number; y: number; width: number; height: number }

/** One output pin and the input pins it drives, with the components a detour must clear. */
export interface NetRequest {
  source: RouteEnd;
  sourceBox?: Box;
  targets: readonly { key: string; end: RouteEnd; box?: Box }[];
}

export interface RoutedNet {
  /** Each target's route from the source pin: the corners of a line whose segments are horizontal or vertical. */
  paths: Map<string, Point[]>;
  /** The points where the net's wires branch apart. A crossing with another net never appears here. */
  junctions: Point[];
}

/** Preferred straight run from a pin before the first turn. */
export const ROUTE_STUB = 12;
/** The distance between the vertical runs of two nets, where there is room, so neither seems to join the other. */
export const TRACK_SPACING = 8;
/** Runs of two nets closer than this read as one line. */
const INDISTINCT_GAP = TRACK_SPACING / 2;

/** What the router avoids, worst first: running through a body, sharing a line with another net, crossing a wire. */
const COST = { obstacle: 16, overlap: 8, crossing: 1, crowding: 0.4, hugging: 0.3 } as const;
const CELL = 64;

interface Segment { x1: number; y1: number; x2: number; y2: number; /** The last search that visited it. */ seen?: number }
const horizontal = ({ y1, y2 }: Segment) => y1 === y2;
const segmentsOf = (points: readonly Point[]): Segment[] =>
  points.slice(1).map((point, index) => ({ x1: points[index].x, y1: points[index].y, x2: point.x, y2: point.y }));

/**
 * The segments already routed, filed by the grid cells they pass through so a nearby search stays short. Routing runs
 * on every layout change, including each frame of a drag on the dense sheet, so searches allocate nothing.
 */
class SegmentIndex {
  private cells = new Map<number, Segment[]>();
  private search = 0;
  add(segment: Segment) {
    this.visitCells(segment, (key) => {
      const list = this.cells.get(key);
      if (list) list.push(segment);
      else this.cells.set(key, [segment]);
    });
  }
  /** Calls back once for each routed segment near one. */
  near(segment: Segment, visit: (other: Segment) => void) {
    const search = ++this.search;
    this.visitCells(segment, (key) => {
      for (const other of this.cells.get(key) ?? []) {
        if (other.seen === search) continue;
        other.seen = search;
        visit(other);
      }
    });
  }
  private visitCells({ x1, y1, x2, y2 }: Segment, visit: (key: number) => void) {
    const pad = TRACK_SPACING;
    const right = Math.floor((Math.max(x1, x2) + pad) / CELL);
    const bottom = Math.floor((Math.max(y1, y2) + pad) / CELL);
    for (let column = Math.floor((Math.min(x1, x2) - pad) / CELL); column <= right; column++) {
      for (let row = Math.floor((Math.min(y1, y2) - pad) / CELL); row <= bottom; row++) visit(column * 1_000_003 + row);
    }
  }
}

/** How long an interval (a1, a2) shares with another, in either order of ends. Positive when they overlap. */
const shared = (a1: number, a2: number, b1: number, b2: number) =>
  Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
const overlaps = (a1: number, a2: number, b1: number, b2: number) => shared(a1, a2, b1, b2) > 0;
/** Runs this long alongside another net cost one more overlap, so a run that cannot avoid one keeps it short. */
const OVERLAP_LENGTH = 32;
const between = (value: number, a: number, b: number) => Math.min(a, b) < value && value < Math.max(a, b);

/** Whether a horizontal or vertical segment passes through a box's inside. Running along its edge does not count. */
function entersBox(segment: Segment, box: Box) {
  const { x1, y1, x2, y2 } = segment;
  if (horizontal(segment)) return between(y1, box.y, box.y + box.height) && overlaps(x1, x2, box.x, box.x + box.width);
  return between(x1, box.x, box.x + box.width) && overlaps(y1, y2, box.y, box.y + box.height);
}

/**
 * How badly a new segment sits against one already routed: a crossing, or a run so close alongside that the two would
 * seem one line. A longer run alongside costs more.
 */
function conflict(segment: Segment, other: Segment) {
  const flat = horizontal(segment);
  if (flat !== horizontal(other)) {
    const [across, along] = flat ? [other, segment] : [segment, other];
    return between(across.x1, along.x1, along.x2) && between(along.y1, across.y1, across.y2) ? COST.crossing : 0;
  }
  const apart = Math.abs(flat ? segment.y1 - other.y1 : segment.x1 - other.x1);
  if (apart >= TRACK_SPACING) return 0;
  const length = flat ? shared(segment.x1, segment.x2, other.x1, other.x2)
    : shared(segment.y1, segment.y2, other.y1, other.y2);
  if (length <= 0) return 0;
  if (apart >= INDISTINCT_GAP) return COST.crowding;
  return COST.overlap * (1 - apart / INDISTINCT_GAP) * (1 + length / OVERLAP_LENGTH);
}

const STEP: Record<Facing, Point> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, up: { x: 0, y: -1 }, down: { x: 0, y: 1 } };
const stub = ({ x, y, facing }: RouteEnd, length = ROUTE_STUB): Point => ({ x: x + STEP[facing].x * length, y: y + STEP[facing].y * length });

/** Drops repeated corners and corners that do not turn, so a route is as few segments as its shape needs. */
function simplify(points: Point[]): Point[] {
  const result: Point[] = [];
  for (const { x, y } of points) {
    const point = { x, y };
    const last = result.at(-1);
    if (last && last.x === point.x && last.y === point.y) continue;
    const before = result.at(-2);
    if (before && last && ((before.x === last.x && last.x === point.x) || (before.y === last.y && last.y === point.y))) result.pop();
    result.push(point);
  }
  return result;
}

/** A source facing right that reaches a left-facing target ahead of it, with room for a vertical run between. */
const isForward = (source: RouteEnd, end: RouteEnd) =>
  source.facing === "right" && end.facing === "left" && end.x - source.x >= 4;

/** Allow a shorter first run when the usual stub would meet another pin's wire in a narrow gap. */
const STUBS = [ROUTE_STUB, TRACK_SPACING, 2 * TRACK_SPACING, INDISTINCT_GAP];
/** Only search for gaps within a component row of the two ends. */
const DETOUR_REACH = 96;

/** The cost of a route's segments against component bodies and the wires already routed. */
function routeCost(segments: Segment[], obstacles: readonly Box[], placed: SegmentIndex, limit = Infinity) {
  let cost = 0;
  for (const segment of segments) {
    if (segment.x1 === segment.x2 && segment.y1 === segment.y2) continue;
    for (const box of obstacles) if (entersBox(segment, box)) cost += COST.obstacle;
    placed.near(segment, (other) => { cost += conflict(segment, other); });
    if (cost >= limit) break;
  }
  return cost;
}

/** Leave both pins horizontally and look for a clear row between or just beyond the components. */
function detour(
  source: RouteEnd, end: RouteEnd, sourceBox: Box | undefined, box: Box | undefined, obstacles: readonly Box[], placed: SegmentIndex,
): Point[] {
  const outs = STUBS.map((step) => source.x + step);
  const ins = STUBS.map((step) => end.x - step);
  const left = Math.min(...ins, ...outs);
  const right = Math.max(...ins, ...outs);
  const top = Math.min(sourceBox?.y ?? source.y - 24, box?.y ?? end.y - 24);
  const bottom = Math.max(sourceBox ? sourceBox.y + sourceBox.height : source.y + 24, box ? box.y + box.height : end.y + 24);
  const across = obstacles.filter((other) => other.x < right && left < other.x + other.width
    && other.y < bottom + DETOUR_REACH && top - DETOUR_REACH < other.y + other.height);
  // Consider gaps between parts too. Going above or below the entire stack can double a feedback wire's length.
  const outside = [top - ROUTE_STUB, bottom + ROUTE_STUB];
  const rows = new Set(outside);
  for (const other of across) {
    for (const gap of [INDISTINCT_GAP, TRACK_SPACING, ROUTE_STUB]) rows.add(other.y - gap).add(other.y + other.height + gap);
  }

  const clear = [...rows].filter((y) => y >= top - DETOUR_REACH && y <= bottom + DETOUR_REACH
    && !across.some((other) => between(y, other.y, other.y + other.height)));
  const allRows = clear.length ? clear : outside;
  const route = (turn: number, out: number, into: number) =>
    [source, { x: out, y: source.y }, { x: out, y: turn }, { x: into, y: turn }, { x: into, y: end.y }, end];
  // Stop scoring a candidate once it cannot beat the best route so far.
  const cheapest = (values: number[], pathFor: (value: number) => Point[]) => {
    let [best, bestCost] = [values[0], Infinity];
    for (const value of values) {
      const next = detourCost(pathFor(value), across, placed, bestCost);
      if (next === 0) return value;
      if (next < bestCost) [best, bestCost] = [value, next];
    }
    return best;
  };
  // Settle one coordinate at a time, then the row again, rather than trying every combination.
  let turn = cheapest(allRows, (row) => route(row, outs[0], ins[0]));
  const out = cheapest(outs, (x) => route(turn, x, ins[0]));
  const into = cheapest(ins, (x) => route(turn, out, x));
  if (out !== outs[0] || into !== ins[0]) turn = cheapest(allRows, (row) => route(row, out, into));
  return route(turn, out, into);
}

/** Charge one crossing for each extra stub out and back, so a clear but distant row isn't always best. */
function detourCost(points: Point[], obstacles: readonly Box[], placed: SegmentIndex, limit = Infinity) {
  const segments = segmentsOf(points);
  const start = points[0], end = points.at(-1)!;
  const direct = Math.abs(end.x - start.x) + Math.abs(end.y - start.y);
  let length = 0;
  for (const { x1, y1, x2, y2 } of segments) length += Math.abs(x2 - x1) + Math.abs(y2 - y1);
  const extra = (length - direct) / (2 * ROUTE_STUB);
  if (extra >= limit) return extra;
  return extra + routeCost(segments, obstacles, placed, limit - extra);
}

/** Joins two pins facing any way: straight out of each, then across with at most two more corners. */
function connect(source: RouteEnd, end: RouteEnd): Point[] {
  const start = stub(source);
  const finish = stub(end);
  const across = (facing: Facing) => facing === "left" || facing === "right";
  let middle: Point[];
  if (across(source.facing) && across(end.facing)) {
    const x = Math.round((start.x + finish.x) / 2);
    middle = [{ x, y: start.y }, { x, y: finish.y }];
  } else if (!across(source.facing) && !across(end.facing)) {
    const y = Math.round((start.y + finish.y) / 2);
    middle = [{ x: start.x, y }, { x: finish.x, y }];
  } else middle = [across(source.facing) ? { x: finish.x, y: start.y } : { x: start.x, y: finish.y }];
  return [source, start, ...middle, finish, end];
}

/** The corners where a net's wires branch: points where its segments leave in three or four directions. */
function junctionsOf(paths: Iterable<Point[]>): Point[] {
  const segments = [...paths].flatMap(segmentsOf);
  const corners = new Map<string, Point>();
  for (const { x1, y1, x2, y2 } of segments) {
    corners.set(`${x1},${y1}`, { x: x1, y: y1 });
    corners.set(`${x2},${y2}`, { x: x2, y: y2 });
  }
  const junctions: Point[] = [];
  for (const point of corners.values()) {
    const directions = new Set<string>();
    for (const segment of segments) {
      const { x1, y1, x2, y2 } = segment;
      if (horizontal(segment) ? y1 !== point.y || point.x < Math.min(x1, x2) || point.x > Math.max(x1, x2)
        : x1 !== point.x || point.y < Math.min(y1, y2) || point.y > Math.max(y1, y2)) continue;
      if (horizontal(segment)) {
        if (Math.min(x1, x2) < point.x) directions.add("left");
        if (Math.max(x1, x2) > point.x) directions.add("right");
      } else {
        if (Math.min(y1, y2) < point.y) directions.add("up");
        if (Math.max(y1, y2) > point.y) directions.add("down");
      }
    }
    if (directions.size >= 3) junctions.push(point);
  }
  return junctions.sort((a, b) => a.x - b.x || a.y - b.y);
}

/**
 * Routes every net at right angles from pin positions alone. A net's wires to targets ahead of its source share one
 * vertical trunk, chosen to stay out of the obstacles (component bodies), off other nets' tracks, and across as few
 * other wires as it can, near the middle of the gap. Targets behind the source get a detour around both components.
 *
 * Nets are routed in order of their source pin, so each net's route depends on the circuit, not on the list order.
 */
export function routeNets(nets: readonly NetRequest[], obstacles: readonly Box[]): RoutedNet[] {
  const placed = new SegmentIndex();
  const results: RoutedNet[] = new Array(nets.length);
  const order = nets.map((net, index) => ({ net, index, tie: net.targets.map(({ key }) => key).join("\n") }))
    .sort((a, b) => a.net.source.x - b.net.source.x || a.net.source.y - b.net.source.y || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0));

  for (const { net, index } of order) {
    const { source } = net;
    const paths = new Map<string, Point[]>();
    const forward = net.targets.filter(({ end }) => isForward(source, end));
    if (forward.length) {
      const { trunk, nearby } = chooseTrunk(source, forward.map(({ end }) => end), obstacles, placed);
      for (const { key, end, box } of forward) {
        let points = zRoute(source, end, trunk);
        // Try going around a body or another signal only when the shared trunk is costly.
        const cost = routeCost(segmentsOf(points), nearby, placed);
        if (cost >= COST.overlap) {
          const around = detour(source, end, net.sourceBox, box, obstacles, placed);
          if (detourCost(around, obstacles, placed) < cost) points = around;
        }
        paths.set(key, simplify(points));
      }
    }
    for (const { key, end, box } of net.targets) {
      if (paths.has(key)) continue;
      const across = source.facing === "right" && end.facing === "left";
      paths.set(key, simplify(across ? detour(source, end, net.sourceBox, box, obstacles, placed) : connect(source, end)));
    }
    const ordered = new Map(net.targets.map(({ key }) => [key, paths.get(key)!]));
    for (const points of ordered.values()) for (const segment of segmentsOf(points)) placed.add(segment);
    results[index] = { paths: ordered, junctions: junctionsOf(ordered.values()) };
  }
  return results;
}

const zRoute = (source: Point, end: Point, x: number) => [source, { x, y: source.y }, { x, y: end.y }, end];

/** The x of the vertical run shared by a net's wires to the targets ahead of its source, and the bodies near the net. */
function chooseTrunk(source: RouteEnd, ends: RouteEnd[], obstacles: readonly Box[], placed: SegmentIndex): { trunk: number; nearby: Box[] } {
  const nearest = Math.min(...ends.map(({ x }) => x));
  // In a narrow gap the trunk may come closer to a pin than a full stub, at a small cost.
  const reach = Math.min(INDISTINCT_GAP, Math.floor((nearest - source.x) / 2));
  const low = source.x + reach;
  const high = nearest - reach;
  const preferred = Math.round((source.x + nearest) / 2);
  const ys = [source.y, ...ends.map(({ y }) => y)];
  const top = Math.min(...ys);
  const bottom = Math.max(...ys);
  const far = Math.max(...ends.map(({ x }) => x));
  const nearby = obstacles.filter((box) => box.x < far && source.x < box.x + box.width && box.y < bottom && top < box.y + box.height);
  if (top === bottom) return { trunk: preferred, nearby };

  const candidates = new Set([preferred, low, high]);
  for (const box of nearby) candidates.add(box.x - TRACK_SPACING).add(box.x + box.width + TRACK_SPACING);
  placed.near({ x1: low, y1: top, x2: high, y2: bottom }, (other) => {
    if (horizontal(other)) return;
    for (const step of [-TRACK_SPACING, -INDISTINCT_GAP, INDISTINCT_GAP, TRACK_SPACING]) candidates.add(other.x1 + step);
  });
  candidates.add(source.x + ROUTE_STUB).add(nearest - ROUTE_STUB);

  let best = preferred;
  let bestCost = Infinity;
  for (const raw of candidates) {
    const x = Math.round(raw);
    if (x < low || x > high) continue;
    const segments = [
      { x1: source.x, y1: source.y, x2: x, y2: source.y },
      { x1: x, y1: top, x2: x, y2: bottom },
      ...ends.map((end) => ({ x1: x, y1: end.y, x2: end.x, y2: end.y })),
    ].filter(({ x1, y1, x2, y2 }) => x1 !== x2 || y1 !== y2);
    const hugging = (x - source.x < ROUTE_STUB ? COST.hugging : 0) + (nearest - x < ROUTE_STUB ? COST.hugging : 0);
    const cost = Math.abs(x - preferred) / (high - low + 1) + hugging + routeCost(segments, nearby, placed);
    if (cost < bestCost || (cost === bestCost && x < best)) {
      best = x;
      bestCost = cost;
    }
  }
  return { trunk: best, nearby };
}

/** SVG path data for a route. */
export function pathData(points: readonly Point[]): string {
  let d = `M ${points[0].x},${points[0].y}`;
  for (let index = 1; index < points.length; index++) {
    const [before, point] = [points[index - 1], points[index]];
    d += before.y === point.y ? ` H ${point.x}` : before.x === point.x ? ` V ${point.y}` : ` L ${point.x},${point.y}`;
  }
  return d;
}

/** The point halfway along a route's length. */
export function routeMidpoint(points: readonly Point[]): Point {
  const lengths = points.slice(1).map((point, index) => Math.hypot(point.x - points[index].x, point.y - points[index].y));
  let remaining = lengths.reduce((total, length) => total + length, 0) / 2;
  for (let index = 0; index < lengths.length; index++) {
    if (remaining <= lengths[index] && lengths[index] > 0) {
      const [from, to] = [points[index], points[index + 1]];
      const share = remaining / lengths[index];
      return { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share };
    }
    remaining -= lengths[index];
  }
  return points.at(-1)!;
}
