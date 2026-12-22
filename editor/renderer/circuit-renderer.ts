import type { AuthoringWire } from "../../engine/types";
import type { Guide } from "../model/alignment";
import type { PinRef } from "../model/circuit-edits";
import type { EditorState, FocusTarget } from "../model/editor-model";
import type { Point, Size } from "../model/layout";

export type CanvasHit =
  | { kind: "canvas" }
  | { kind: "component"; id: string; area: "body" | "switch" | "other" }
  | { kind: "pin"; pin: PinRef }
  | { kind: "wire"; wire: AuthoringWire };

export interface CircuitRenderer {
  readonly element: Element;
  render(state: EditorState): void;
  movePreview(origin: Point): void;
  showSelectionBox(box: (Point & Size) | undefined): void;
  showGuides(guides: readonly Guide[]): void;
  contentBounds(ids?: readonly string[]): Point & Size;
  setView(view: Point & Size & { scale: number }): void;
  toCanvas(clientX: number, clientY: number): Point;
  hitAt(event: Event): CanvasHit;
  hitAtPoint(clientX: number, clientY: number): CanvasHit;
  focus(target: FocusTarget): void;
  dispose(): void;
}
