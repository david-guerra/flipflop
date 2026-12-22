import type { Point } from "../model/layout";

export type TouchTarget = "canvas" | "circuit";

export interface ViewStep {
  scrollBy: Point;
  zoom: number;
  anchor: Point;
}

const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export class TouchGestures {
  constructor(private readonly tapSlop: number) {}

  private readonly fingers = new Map<number, Point>();
  private editorFinger?: number;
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

  claim(id: number) {
    if (!this.fingers.has(id) || this.fingers.size > 1 || this.gesture || this.editorFinger !== undefined) return false;
    this.editorFinger = id;
    return true;
  }

  handles(id: number) {
    return this.fingers.has(id) && id !== this.editorFinger;
  }

  move(id: number, at: Point): ViewStep | undefined {
    const last = this.fingers.get(id);
    if (!last) return undefined;
    if (id === this.editorFinger) {
      this.fingers.set(id, at);
      return undefined;
    }
    if (this.fingers.size === 1) {
      if (!this.gesture && distance(at, last) <= this.tapSlop) return undefined;
      this.gesture = true;
      this.fingers.set(id, at);
      return { scrollBy: { x: last.x - at.x, y: last.y - at.y }, zoom: 1, anchor: at };
    }
    const [first, second] = [...this.fingers.keys()];
    if (id !== first && id !== second) {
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
