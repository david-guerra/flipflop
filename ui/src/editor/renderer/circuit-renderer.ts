import type { AuthoringWire } from "../../../../engine/types";
import type { Guide } from "../model/alignment";
import type { PinRef } from "../model/circuit-edits";
import type { EditorState, FocusTarget } from "../model/editor-model";
import type { Point, Size } from "../model/layout";

/**
 * What a pointer or keyboard event on the canvas is aimed at. A component's `area` says which part of it: the body
 * that drags it, an INPUT's switch, or any other part, such as a label outside the body.
 */
export type CanvasHit =
  | { kind: "canvas" }
  | { kind: "component"; id: string; area: "body" | "switch" | "other" }
  | { kind: "pin"; pin: PinRef }
  | { kind: "wire"; wire: AuthoringWire };

/**
 * Draws the circuit canvas from the editor state and answers what the user points at. The canvas
 * code depends only on this interface, so a Canvas or WebGL renderer can replace the SVG one. Such a renderer
 * keeps focusable elements for the keyboard, screen readers, and the browser tests.
 */
export interface CircuitRenderer {
  /** The element that receives the canvas's pointer, keyboard, and focus events. */
  readonly element: Element;
  /**
   * Brings the drawing up to date with the state. Call it after every state change. It redraws only what changed,
   * so moving a component or toggling an input keeps every other element in place.
   */
  render(state: EditorState): void;
  /** Moves the placement or paste preview so its origin sits at a canvas point. */
  movePreview(origin: Point): void;
  /** Draws the box being dragged to select components, in canvas coordinates, or hides it. */
  showSelectionBox(box: (Point & Size) | undefined): void;
  /** Draws the guides a dragged part lines up with, in canvas coordinates. None hides them. */
  showGuides(guides: readonly Guide[]): void;
  /** The canvas area the drawn components cover: all of them, or only those listed. */
  contentBounds(ids?: readonly string[]): Point & Size;
  setView(view: Point & Size & { scale: number }): void;
  /** Converts viewport coordinates, such as a pointer event's, to canvas coordinates. */
  toCanvas(clientX: number, clientY: number): Point;
  /**
   * What a pointer, keyboard, or focus event on the canvas is aimed at. A renderer that draws on a single element
   * can answer pointer events from their coordinates and keyboard events from its focusable elements.
   */
  hitAt(event: Event): CanvasHit;
  /** What is drawn at a viewport point. Use it while the canvas captures the pointer. */
  hitAtPoint(clientX: number, clientY: number): CanvasHit;
  focus(target: FocusTarget): void;
  dispose(): void;
}
