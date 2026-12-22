import { findComponent, type Draft } from "./circuit-edits";
import { footprint, type Point, type Size } from "./layout";
import { definitionOf, pinsFor, type Definitions } from "./subcircuit-pins";

export interface Guide { from: Point; to: Point }

export interface Alignment { origin: Point; guides: Guide[] }

interface Lines {
  box: Point & Size;
  x: number[];
  y: number[];
  inputs: number[];
  outputs: number[];
}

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
    const byDistance = [...others].sort((a, b) => Math.hypot(a.at.x - origin.x, a.at.y - origin.y) - Math.hypot(b.at.x - origin.x, b.at.y - origin.y));
    for (const other of byDistance) {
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
