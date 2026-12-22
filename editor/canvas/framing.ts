import type { Point, Size } from "../model/layout";

/** Where the canvas viewport sits on the page and how large it is. */
export interface ViewportBox extends Size { top: number }

/**
 * What the canvas shows: the circuit point at the middle of the viewport and the magnification. A framing taken from
 * the canvas also records the viewport it was shown in, so showing it again in a resized viewport can adapt it.
 */
export interface Framing {
  center: Point;
  scale: number;
  viewport?: ViewportBox;
  /**
   * Set while the view still shows its last fit, with no pan or zoom since, so showing it again fits it again. A blank
   * sheet's first view refits too once parts are placed, but never zooms in, so a first part stays at its size.
   */
  fitted?: "content" | "blank";
  /** A blank sheet's zoom before a panel covered part of it, which it returns to once the panel closes. */
  uncoveredScale?: number;
}

/** The largest magnification a fit chooses, so a tiny circuit does not fill the screen. */
const MAX_FIT_SCALE = 2;

/** Clear space, in screen pixels, a fit leaves at each edge. */
const FIT_PADDING_PX = 24;

/** Clear space, in screen pixels, between a selection kept in view and the edge of the canvas. */
const REVEAL_MARGIN_PX = 48;

/**
 * The framing after the canvas viewport resizes. The zoom and the circuit point in the middle stay, so a window or
 * library width change keeps the working region in view. A selection in view then pulls the view just far enough to
 * stay as far inside each edge as it was, up to a margin. One the author panned away from stays out of view.
 *
 * When only the top or the bottom edge moves, the circuit stays still on screen instead. The row above the
 * canvas appears with a navigation problem, and the status line or an on-screen keyboard below it changes height, so
 * what the author just placed or is naming stays where it was. Only a selection the change would cover pulls the view.
 */
export function resizedFraming(framing: Framing, before: ViewportBox, after: ViewportBox, selection?: Point): Framing {
  const { center, scale } = framing;
  const topShift = after.top - before.top;
  const bottomShift = after.top + after.height - before.top - before.height;
  const oneEdgeMoves = Math.abs(after.width - before.width) < 1 && (Math.abs(topShift) < 1) !== (Math.abs(bottomShift) < 1);
  // The middle moves by half of what the edge revealed or hid, so everything else stays put.
  const kept = oneEdgeMoves ? { x: center.x, y: center.y + (topShift + bottomShift) / (2 * scale) } : center;
  const shows = (middle: Point, view: Size, at: Point) =>
    Math.abs(at.x - middle.x) * scale <= view.width / 2 && Math.abs(at.y - middle.y) * scale <= view.height / 2;
  if (!selection || !shows(center, before, selection) || (oneEdgeMoves && shows(kept, after, selection))) {
    return { center: kept, scale };
  }
  /** Moves the middle along one axis the least distance that keeps `at` as far inside each edge as it was. */
  const reach = (middle: number, next: number, at: number, length: number, nextLength: number) => {
    const offset = (at - middle) * scale;
    const lead = Math.min(REVEAL_MARGIN_PX, length / 2 + offset);
    const trail = Math.min(REVEAL_MARGIN_PX, length / 2 - offset);
    const lowest = at - (nextLength / 2 - trail) / scale;
    const highest = at + (nextLength / 2 - lead) / scale;
    // A view too small for both clearances splits the shortfall between them.
    return lowest <= highest ? Math.min(highest, Math.max(lowest, next)) : (lowest + highest) / 2;
  };
  return { scale, center: {
    x: reach(center.x, kept.x, selection.x, before.width, after.width),
    y: reach(center.y, kept.y, selection.y, before.height, after.height),
  } };
}

/** Screen pixels at the top and bottom of the view that controls float over. */
export interface Covered { top: number; bottom: number }

/**
 * Frames the drawn content in the view with clear space at the edges, between any controls floating over the top
 * and bottom of the view. An empty sheet shows its origin at 100%.
 */
export function fitFraming(content: Point & Size, view: Size, covered: Covered = { top: 0, bottom: 0 }): Framing {
  if (!content.width || !content.height) return { center: { x: view.width / 2, y: view.height / 2 }, scale: 1 };
  const height = view.height - covered.top - covered.bottom;
  const scale = Math.min(MAX_FIT_SCALE, Math.max(1, view.width - 2 * FIT_PADDING_PX) / content.width,
    Math.max(1, height - 2 * FIT_PADDING_PX) / content.height);
  return {
    // The middle of the clear space sits (bottom - top) / 2 screen pixels above the middle of the view.
    center: { x: content.x + content.width / 2, y: content.y + content.height / 2 + (covered.bottom - covered.top) / (2 * scale) },
    scale,
  };
}
