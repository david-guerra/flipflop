import { findComponent, type Draft } from "./circuit-edits";
import { footprint, type Point, type Size } from "./layout";
import { definitionOf, pinsFor, type Definitions } from "./subcircuit-pins";

/** A dashed line that shows a dragged part lining up with another, in canvas units. */
export interface Guide { from: Point; to: Point }

/** Where a dragged part lands, and the guides that show what it lined up with. */
export interface Alignment { origin: Point; guides: Guide[] }

/** A part's footprint and the lines it can align on, relative to its origin. */
interface Lines {
  box: Point & Size;
  /** Left edge, middle, and right edge. */
  x: number[];
  /** Top edge, middle, and bottom edge. */
  y: number[];
  inputs: number[];
  outputs: number[];
}

/** How far past both parts a guide reaches, in canvas units. */
const GUIDE_OVERHANG = 12;

function linesOf(draft: Draft, definitions: Definitions, id: string): Lines {
  const part = findComponent(draft, id)!;
  const definition = definitionOf(part, definitions);
  const box = footprint(part, definition, draft.netlist.wires);
  const pins = pinsFor(part, definition, draft.netlist.wires).filter(({ unavailable }) => !unavailable);
  const rows = (direction: string) => pins.filter((pin) => pin.direction === direction).map(({ offset }) => offset.y);
  return {
    box,
    x: [box.x, box.x + box.width / 2, box.x + box.width],
    y: [box.y, box.y + box.height / 2, box.y + box.height],
    inputs: rows("input"),
    outputs: rows("output"),
  };
}

/**
 * Prepares to line up a dragged part with the parts that stay put, which are every part but `moving`. A part lines up
 * when its left edges, middles, or right edges meet, when its top edges, middles, or bottom edges meet, or when one
 * part's input row meets the other's output row, so a wire between them runs straight.
 *
 * The returned function takes the dragged part, the origin the pointer would give it, and how far a line may be and
 * still snap, in canvas units. On each axis the nearest line within reach wins and gets a guide. Of lines equally
 * near, pin rows come before edges, and nearer parts before farther ones.
 */
export function alignmentFor(draft: Draft, definitions: Definitions, moving: readonly string[]) {
  const still = new Set(moving);
  const others = draft.netlist.components.flatMap(({ id }) => {
    const at = draft.positions.get(id);
    return still.has(id) || !at ? [] : [{ at, lines: linesOf(draft, definitions, id) }];
  });
  return (id: string, origin: Point, reach: number): Alignment => {
    if (!findComponent(draft, id)) return { origin, guides: [] };
    const own = linesOf(draft, definitions, id);
    const snapped = { ...origin };
    type Match = { distance: number; row: boolean; away: number; line: number; other: (typeof others)[number] };
    const best: Record<"x" | "y", Match | undefined> = { x: undefined, y: undefined };
    const nearer = (match: Match, than: Match | undefined) => !than || match.distance < than.distance
      || (match.distance === than.distance && (match.row > than.row || (match.row === than.row && match.away < than.away)));
    // Nearer parts win ties, so a guide spans as little of the sheet as it can.
    const byDistance = [...others].sort((a, b) => Math.hypot(a.at.x - origin.x, a.at.y - origin.y) - Math.hypot(b.at.x - origin.x, b.at.y - origin.y));
    for (const other of byDistance) {
      // Each pair is a line of the dragged part, the other part's line, and whether they are pin rows.
      const pairs: Record<"x" | "y", [number, number, boolean][]> = {
        x: own.x.map((line, index) => [line, other.lines.x[index], false]),
        y: [
          ...own.inputs.flatMap((row) => other.lines.outputs.map((line): [number, number, boolean] => [row, line, true])),
          ...own.outputs.flatMap((row) => other.lines.inputs.map((line): [number, number, boolean] => [row, line, true])),
          ...own.y.map((line, index): [number, number, boolean] => [line, other.lines.y[index], false]),
        ],
      };
      for (const axis of ["x", "y"] as const) {
        const across = axis === "x" ? "y" : "x";
        for (const [mine, theirs, row] of pairs[axis]) {
          const line = other.at[axis] + theirs;
          const match = { distance: Math.abs(line - (origin[axis] + mine)), row, away: Math.abs(other.at[across] - origin[across]), line, other };
          if (match.distance > reach || !nearer(match, best[axis])) continue;
          best[axis] = match;
          snapped[axis] = line - mine;
        }
      }
    }
    const guides: Guide[] = [];
    const box = { ...own.box, x: snapped.x + own.box.x, y: snapped.y + own.box.y };
    for (const axis of ["x", "y"] as const) {
      const match = best[axis];
      if (!match) continue;
      const { at, lines } = match.other;
      const theirs = { ...lines.box, x: at.x + lines.box.x, y: at.y + lines.box.y };
      // A guide crosses both parts along the other axis.
      const across = axis === "x" ? "y" : "x";
      const size = axis === "x" ? "height" : "width";
      const low = Math.min(box[across], theirs[across]) - GUIDE_OVERHANG;
      const high = Math.max(box[across] + box[size], theirs[across] + theirs[size]) + GUIDE_OVERHANG;
      guides.push(axis === "x"
        ? { from: { x: match.line, y: low }, to: { x: match.line, y: high } }
        : { from: { x: low, y: match.line }, to: { x: high, y: match.line } });
    }
    return { origin: snapped, guides };
  };
}
