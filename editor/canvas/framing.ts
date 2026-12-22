import type { Point, Size } from "../model/layout";

export interface ViewportBox extends Size { top: number }

export interface Framing {
  center: Point;
  scale: number;
  viewport?: ViewportBox;
  fitted?: "content" | "blank";
  uncoveredScale?: number;
}

const MAX_FIT_SCALE = 2;

const FIT_PADDING_PX = 24;

const REVEAL_MARGIN_PX = 48;

export function resizedFraming(framing: Framing, before: ViewportBox, after: ViewportBox, selection?: Point): Framing {
  const { center, scale } = framing;
  const topShift = after.top - before.top;
  const bottomShift = after.top + after.height - before.top - before.height;
  const oneEdgeMoves = Math.abs(after.width - before.width) < 1 && (Math.abs(topShift) < 1) !== (Math.abs(bottomShift) < 1);
  const kept = oneEdgeMoves ? { x: center.x, y: center.y + (topShift + bottomShift) / (2 * scale) } : center;
  const shows = (middle: Point, view: Size, at: Point) =>
    Math.abs(at.x - middle.x) * scale <= view.width / 2 && Math.abs(at.y - middle.y) * scale <= view.height / 2;
  if (!selection || !shows(center, before, selection) || (oneEdgeMoves && shows(kept, after, selection))) {
    return { center: kept, scale };
  }
  const reach = (middle: number, next: number, at: number, length: number, nextLength: number) => {
    const offset = (at - middle) * scale;
    const lead = Math.min(REVEAL_MARGIN_PX, length / 2 + offset);
    const trail = Math.min(REVEAL_MARGIN_PX, length / 2 - offset);
    const lowest = at - (nextLength / 2 - trail) / scale;
    const highest = at + (nextLength / 2 - lead) / scale;
    return lowest <= highest ? Math.min(highest, Math.max(lowest, next)) : (lowest + highest) / 2;
  };
  return { scale, center: {
    x: reach(center.x, kept.x, selection.x, before.width, after.width),
    y: reach(center.y, kept.y, selection.y, before.height, after.height),
  } };
}

export interface Covered { top: number; bottom: number }

export function fitFraming(content: Point & Size, view: Size, covered: Covered = { top: 0, bottom: 0 }): Framing {
  if (!content.width || !content.height) return { center: { x: view.width / 2, y: view.height / 2 }, scale: 1 };
  const height = view.height - covered.top - covered.bottom;
  const scale = Math.min(MAX_FIT_SCALE, Math.max(1, view.width - 2 * FIT_PADDING_PX) / content.width,
    Math.max(1, height - 2 * FIT_PADDING_PX) / content.height);
  return {
    center: { x: content.x + content.width / 2, y: content.y + content.height / 2 + (covered.bottom - covered.top) / (2 * scale) },
    scale,
  };
}
