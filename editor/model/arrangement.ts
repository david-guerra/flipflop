import { findComponent, type Draft } from "./circuit-edits";
import { boxAround, clampOffset, placedFootprint, type Point, type Size } from "./layout";
import type { Definitions } from "./subcircuit-pins";

export type Arrangement = "row" | "column" | "spread";

const ALIGN_GAP: Point = { x: 48, y: 24 };

interface Placed { id: string; at: Point; box: Point & Size }

const sizeOf = (axis: "x" | "y") => (axis === "x" ? "width" : "height");

export function arrange(draft: Draft, definitions: Definitions, ids: readonly string[], arrangement: Arrangement): Map<string, Point> {
  const placed: Placed[] = ids.filter((id) => findComponent(draft, id)).map((id) => ({
    id, at: draft.positions.get(id)!, box: placedFootprint(draft, definitions, id),
  }));
  if (placed.length < (arrangement === "spread" ? 3 : 2)) return new Map();
  const bounds = boxAround(placed.map(({ box }) => box));
  const next = new Map(placed.map(({ id, at }) => [id, { ...at }]));

  function lay(items: Placed[], axis: "x" | "y", start: number, gap: number) {
    let cursor = start;
    for (const { id, at, box } of items) {
      next.get(id)![axis] = Math.round(at[axis] + cursor - box[axis]);
      cursor += box[sizeOf(axis)] + gap;
    }
  }

  if (arrangement === "spread") {
    const axis = bounds.width >= bounds.height ? "x" : "y";
    const size = sizeOf(axis);
    const sorted = [...placed].sort((a, b) => a.box[axis] - b.box[axis]);
    const first = sorted[0].box;
    const last = sorted.at(-1)!.box;
    const span = last[axis] + last[size] - first[axis];
    const gap = (span - sorted.reduce((total, { box }) => total + box[size], 0)) / (sorted.length - 1);
    lay(sorted, axis, first[axis], gap);
  } else {
    const axis = arrangement === "row" ? "y" : "x";
    const across = axis === "y" ? "x" : "y";
    const origins = placed.map(({ at }) => at[axis]);
    const line = Math.round((Math.min(...origins) + Math.max(...origins)) / 2);
    for (const point of next.values()) point[axis] = line;
    const sorted = [...placed].sort((a, b) => a.box[across] - b.box[across]);
    const size = sizeOf(across);
    if (sorted.some(({ box }, index) => index > 0 && box[across] < sorted[index - 1].box[across] + sorted[index - 1].box[size])) {
      const total = sorted.reduce((sum, { box }) => sum + box[size], 0) + ALIGN_GAP[across] * (sorted.length - 1);
      lay(sorted, across, bounds[across] + bounds[size] / 2 - total / 2, ALIGN_GAP[across]);
    }
  }

  const shift = clampOffset(next.values(), { x: 0, y: 0 });
  for (const point of next.values()) {
    point.x += shift.x;
    point.y += shift.y;
  }
  return new Map([...next].filter(([id, { x, y }]) => {
    const at = draft.positions.get(id)!;
    return at.x !== x || at.y !== y;
  }));
}
