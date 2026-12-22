import type { Point } from "../model/layout";

/** Where a finger lands: on empty canvas, or on the circuit drawn there, which the editor handles. */
export type TouchTarget = "canvas" | "circuit";

/** How a touch changes the view: scroll by an offset, then zoom by a factor around an anchor. In client pixels. */
export interface ViewStep {
  scrollBy: Point;
  zoom: number;
  anchor: Point;
}

const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/**
 * Reads fingers on the canvas as view gestures. A lone finger on empty canvas pans once it travels past the tap
 * slop. A second finger takes over from whatever the first started and pinches: the view zooms by the change
 * in distance between the fingers and follows their midpoint.
 */
export class TouchGestures {
  /** @param tapSlop Travel, in pixels, past which a lone finger pans instead of tapping. */
  constructor(private readonly tapSlop: number) {}

  /** Every finger down on the canvas, at its last position. */
  private readonly fingers = new Map<number, Point>();
  /** A lone finger the editor handles, followed in case a second finger turns it into a pinch. */
  private editorFinger?: number;
  /** Set once the view has moved or a second finger has landed, so lifting the fingers is not a tap. */
  private gesture = false;

  press(id: number, at: Point, target: TouchTarget): "pan" | "pinch" | "editor" {
    this.fingers.set(id, at);
    if (this.fingers.size > 1) {
      this.editorFinger = undefined;
      this.gesture = true;
      return "pinch";
    }
    this.gesture = false;
    if (target === "canvas") return "pan";
    this.editorFinger = id;
    return "editor";
  }

  /**
   * Hands a lone finger that has not moved the view to the editor, such as one held still to draw a selection box.
   * The editor then follows it as one that landed on the circuit. Returns whether the editor took it.
   */
  claim(id: number) {
    if (!this.fingers.has(id) || this.fingers.size > 1 || this.gesture || this.editorFinger !== undefined) return false;
    this.editorFinger = id;
    return true;
  }

  /** Whether the view handles this finger, so the editor must leave it alone. */
  handles(id: number) {
    return this.fingers.has(id) && id !== this.editorFinger;
  }

  /** Follows a finger. Returns how the view moves, if it does. Call it for the editor's finger too. */
  move(id: number, at: Point): ViewStep | undefined {
    const last = this.fingers.get(id);
    if (!last) return undefined;
    if (id === this.editorFinger) {
      this.fingers.set(id, at);
      return undefined;
    }
    if (this.fingers.size === 1) {
      // Until the finger travels far enough, it may still be a tap, so the view stays put.
      if (!this.gesture && distance(at, last) <= this.tapSlop) return undefined;
      this.gesture = true;
      this.fingers.set(id, at);
      return { scrollBy: { x: last.x - at.x, y: last.y - at.y }, zoom: 1, anchor: at };
    }
    const [first, second] = [...this.fingers.keys()];
    if (id !== first && id !== second) {
      // A further finger only takes part once a pinching finger lifts.
      this.fingers.set(id, at);
      return undefined;
    }
    const before = [this.fingers.get(first)!, this.fingers.get(second)!] as const;
    this.fingers.set(id, at);
    const after = [this.fingers.get(first)!, this.fingers.get(second)!] as const;
    const from = midpoint(...before);
    const to = midpoint(...after);
    const spread = distance(...before);
    return { scrollBy: { x: from.x - to.x, y: from.y - to.y }, zoom: spread ? distance(...after) / spread : 1, anchor: to };
  }

  /** Lifts a finger. Returns whether it took part in a pan or pinch, so the press is not also a tap. */
  release(id: number) {
    if (!this.fingers.delete(id)) return false;
    if (id === this.editorFinger) {
      this.editorFinger = undefined;
      return false;
    }
    const gesture = this.gesture;
    if (!this.fingers.size) this.gesture = false;
    return gesture;
  }
}
