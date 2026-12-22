import type { AuthoringWire } from "../../engine/types";
import type { CanvasView } from "./canvas-view";
import { alignmentFor, type Alignment } from "../model/alignment";
import { bundleAnchor } from "../model/clipboard";
import type { Follow } from "../model/command-queue";
import type { EditorModel, EditorState } from "../model/editor-model";
import { componentsInBox, pinLocation, pinNear, placementCenter, placementOrigin, wireMidpoint, type Point } from "../model/layout";
import { selectedComponents, type Selection } from "../model/selection";
import type { CanvasHit, CircuitRenderer } from "../renderer/circuit-renderer";
import { TouchGestures } from "./touch-gestures";

/** Pointer travel that turns a press into a drag. */
const DRAG_THRESHOLD_PX = 4;

/** A finger is broad, so a touch this many pixels from a pin still reaches it: a 44 px target. */
const TOUCH_REACH_PX = 22;

/** How far, in screen pixels, a press beside a pin or on the end of its wire still reaches the nearest pin at any zoom. */
const PIN_REACH_PX = 10;

/** How long a finger rests on empty canvas before it draws a selection box instead of panning. */
const HOLD_MS = 430;

/** How many grid steps an arrow key moves the selection with Shift held. */
const SHIFT_ARROW_STEPS = 4;

/** How close, in screen pixels, a dragged part comes to lining up with another before it snaps to it. */
const SNAP_REACH_PX = 7;

const arrowSteps: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
};

export interface CanvasController {
  /** The pointer's last position over the canvas, where keyboard placement goes. */
  pointer(): Point | undefined;
  dispose(): void;
}

/** A pointer press that may turn into a drag once it travels far enough. */
interface Press {
  pointer: number;
  pressedAt: Point;
  dragging: boolean;
}

/**
 * A press on empty canvas, which draws a selection box once it becomes a drag. `initial` holds the components a
 * Shift-drag adds to, and `before` the selection to put back if a pinch takes the finger.
 */
interface BoxPress extends Press {
  start: Point;
  initial: readonly string[];
  before: Selection | undefined;
  /** The components the box last chose, so moving within the same ones selects nothing new. */
  chosen?: string;
}

/** Whether copied components or a part wait on the pointer to be placed. */
const waitsToPlace = ({ interaction }: EditorState) => interaction.kind === "placing" || interaction.kind === "pasting";

const pinOf = (hit: CanvasHit) => (hit.kind === "pin" ? hit.pin : undefined);

function selectionOf(hit: CanvasHit): Selection | undefined {
  if (hit.kind === "component") return { kind: "component", id: hit.id };
  if (hit.kind === "pin") return { kind: "component", id: hit.pin.component };
  if (hit.kind === "wire") return { kind: "wire", wire: hit.wire };
  return undefined;
}

/** Marks a press as a drag once the pointer has travelled past the threshold. Returns whether it is a drag. */
function travel(press: Press, point: Point) {
  press.dragging ||= Math.hypot(point.x - press.pressedAt.x, point.y - press.pressedAt.y) > DRAG_THRESHOLD_PX;
  return press.dragging;
}

/**
 * Turns pointer and keyboard gestures on the canvas into editor commands. It knows the canvas only through the
 * renderer's hit tests, so it works with any renderer.
 */
export function attachCanvasController(model: EditorModel, renderer: CircuitRenderer, camera: CanvasView): CanvasController {
  const root = renderer.element;
  /**
   * A press on a component's body or switch, which moves the component once it becomes a drag. `follow` reaches the
   * component if a name still being typed when the press began gives it a new ID.
   */
  let componentPress: (Press & {
    id: string; follow: Follow; origin: Point; offset: Point; onSwitch: boolean;
    /** Set for a Shift-press on an unselected component, which a drag adds to the selection before moving it. */
    adds: boolean;
    /** Lines the dragged component up with the parts that stay put, prepared when the drag starts. */
    align?: (id: string, origin: Point, reach: number) => Alignment;
  }) | undefined;
  let boxPress: BoxPress | undefined;
  /** A finger resting on empty canvas, which becomes a selection box unless it moves first. */
  let hold: ReturnType<typeof setTimeout> | undefined;
  /**
   * A press on a pin that started a wire. A drag drops the wire on release. A click leaves it on the pointer. A press on
   * a wire holds the wire as `branch` until it becomes a drag, which starts a new wire from it. A click selects it.
   */
  let wirePress: (Press & { branch?: AuthoringWire; start?: Point }) | undefined;
  let pan: { pointer: number; last: Point } | undefined;
  /** Fingers on empty canvas pan the view, and a second finger pinches it, whatever the first finger touched. */
  const touches = new TouchGestures(DRAG_THRESHOLD_PX);
  const screen = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY });
  let pointerOnCanvas: Point | undefined;
  /** Set when a pointer gesture already handled the press, so the click that follows does not select. */
  let clickHandled = false;
  /** What Space was pressed on, which it activates when it comes up unless the view panned meanwhile. */
  let spacePress: CanvasHit | undefined;
  /** The element the pointer last rested on, so the pin or wire it shows changes only when the pointer moves on. */
  let hovered: EventTarget | null = null;

  const at = (event: MouseEvent) => renderer.toCanvas(event.clientX, event.clientY);
  /**
   * What a pointer is aimed at, from its position, which stays right while the canvas captures the pointer. A press on
   * empty canvas or a label within a few screen pixels of pins reaches the nearest one, so pins stay easy to hit when
   * zoomed out. A finger reaches further, and also through the end of a wire. A mouse on a wire, or any press on a body
   * or a switch, hits that.
   */
  function aimedAt(event: PointerEvent): CanvasHit {
    const hit = renderer.hitAtPoint(event.clientX, event.clientY);
    const touch = event.pointerType === "touch";
    const beside = hit.kind === "canvas" || (hit.kind === "wire" && touch) || (hit.kind === "component" && hit.area === "other");
    if (!beside) return hit;
    const reach = touch && hit.kind !== "wire" ? TOUCH_REACH_PX : PIN_REACH_PX;
    const { draft, definitions } = model.getState();
    const pin = pinNear(draft, definitions, at(event), reach / camera.zoomLevel());
    return pin ? { kind: "pin", pin } : hit;
  }
  const wiring = () => {
    const { interaction } = model.getState();
    return interaction.kind === "wiring" ? interaction : undefined;
  };
  /** The pin a pending wire would end on: a pin, or the source of a wire whose signal a wire seeking an output joins. */
  function targetOf(hit: CanvasHit) {
    if (hit.kind === "pin") return hit.pin;
    if (hit.kind === "wire" && wiring()?.direction === "input") return hit.wire.from;
  }
  const targetUnder = (event: PointerEvent) => targetOf(aimedAt(event));

  /** Ends the pending wire where it was let go: on a pin or wire it can take, on empty canvas, or elsewhere to cancel. */
  function endWire(hit: CanvasHit, point: Point) {
    const target = targetOf(hit);
    if (!target && hit.kind === "canvas") void model.dropWire(point);
    else void model.finishWiring(target, point);
  }

  function endComponentPress() {
    if (componentPress?.dragging) model.dropComponent();
    componentPress = undefined;
    renderer.showGuides([]);
  }

  /** Shows the pin or wire under a resting pointer. Pins and wires show only while nothing else is under way. */
  function hover(event: PointerEvent) {
    if (event.target === hovered) return;
    hovered = event.target;
    const hit = renderer.hitAt(event);
    if (hit.kind === "pin") {
      const { draft, definitions } = model.getState();
      model.inspect({ target: hit, at: pinLocation(draft, definitions, hit.pin) });
    } else model.inspect(hit.kind === "wire" ? { target: hit, at: at(event) } : undefined);
  }

  function stopInspecting() {
    hovered = null;
    model.inspect(undefined);
  }

  /** Draws the selection box to a canvas point and selects what it touches, with any components it adds to. */
  function drawBox(press: BoxPress, to: Point) {
    const { start } = press;
    const box = { x: Math.min(start.x, to.x), y: Math.min(start.y, to.y), width: Math.abs(to.x - start.x), height: Math.abs(to.y - start.y) };
    renderer.showSelectionBox(box);
    const { draft, definitions } = model.getState();
    const ids = [...press.initial, ...componentsInBox(draft, definitions, box)];
    const chosen = ids.join("\n");
    if (chosen === press.chosen) return;
    press.chosen = chosen;
    model.selectComponents(ids);
  }

  function endBox() {
    if (!boxPress) return;
    // A box drawn is not also a click that clears the selection.
    if (boxPress.dragging) clickHandled = true;
    if (root.hasPointerCapture(boxPress.pointer)) root.releasePointerCapture(boxPress.pointer);
    boxPress = undefined;
    renderer.showSelectionBox(undefined);
  }

  function cancelHold() {
    clearTimeout(hold);
    hold = undefined;
  }

  /** A finger held still on empty canvas draws a selection box. Moving first pans instead. */
  function holdForBox(event: PointerEvent) {
    cancelHold();
    const pointer = event.pointerId;
    const pressedAt = screen(event);
    const start = at(event);
    hold = setTimeout(() => {
      hold = undefined;
      if (!touches.claim(pointer)) return;
      void model.settleRename();
      boxPress = { pointer, pressedAt, dragging: true, start, initial: [], before: model.getState().selection };
      drawBox(boxPress, start);
    }, HOLD_MS);
  }

  /** A second finger turns the first finger's press into a pinch, so whatever that press started is undone. */
  function cancelPress() {
    if (componentPress) {
      const { dragging, id, follow, origin } = componentPress;
      componentPress = undefined;
      renderer.showGuides([]);
      if (dragging) {
        model.dragComponent(follow(id), origin);
        model.dropComponent();
      }
    }
    if (wirePress) {
      // A press on a wire that has not moved yet started nothing.
      const started = !wirePress.branch;
      wirePress = undefined;
      if (started) model.backOut();
    }
    cancelHold();
    if (boxPress) {
      const { before } = boxPress;
      boxPress.dragging = false;
      endBox();
      model.select(before);
    }
  }

  /**
   * Gives a finger to the view when it lands on empty canvas, joins another finger, or meets the Pan tool or a
   * placement preview. One that does not move still taps: it places, ends a waiting wire, or selects. Returns whether
   * the view took the finger.
   */
  function viewTakesTouch(event: PointerEvent, hit: CanvasHit) {
    const state = model.getState();
    const onCanvas = camera.pans() || waitsToPlace(state) || hit.kind === "canvas";
    const role = touches.press(event.pointerId, screen(event), onCanvas ? "canvas" : "circuit");
    if (role === "editor") return false;
    if (role === "pinch") cancelPress();
    else if (hit.kind === "canvas" && !camera.pans() && (state.interaction.kind === "idle" || state.interaction.kind === "renaming")) {
      holdForBox(event);
    }
    return true;
  }

  /**
   * Enter or Space on the canvas: places the preview, works a pin or a switch, or selects what has focus. With
   * `again`, the same part or copy waits to be placed once more.
   */
  function activate(hit: CanvasHit, again = false) {
    const { interaction } = model.getState();
    if (interaction.kind === "placing") {
      const center = pointerOnCanvas ? placementCenter(renderer.toCanvas(pointerOnCanvas.x, pointerOnCanvas.y)) : interaction.at;
      camera.reveal(center);
      void model.placePreview(center, again);
    } else if (interaction.kind === "pasting") {
      const center = pointerOnCanvas ? renderer.toCanvas(pointerOnCanvas.x, pointerOnCanvas.y) : interaction.at;
      camera.reveal(center);
      void model.placePaste(center, again);
    } else if (hit.kind === "pin") void model.activatePin(hit.pin);
    else if (interaction.kind === "attaching") model.backOut();
    else if (hit.kind === "component" && hit.area === "switch") void model.toggleInput(hit.id);
    else model.select(selectionOf(hit));
  }

  function followPointer() {
    const { interaction } = model.getState();
    if (!pointerOnCanvas) return;
    const at = renderer.toCanvas(pointerOnCanvas.x, pointerOnCanvas.y);
    if (interaction.kind === "placing") renderer.movePreview(placementOrigin(interaction.part.type, at));
    else if (interaction.kind === "pasting") renderer.movePreview(bundleAnchor(interaction.bundle, at));
  }
  const unsubscribe = camera.subscribe(followPointer);

  const listeners: { [K in keyof HTMLElementEventMap]?: (event: HTMLElementEventMap[K]) => void } = {
    pointerdown(event) {
      if (event.isPrimary) clickHandled = false;
      stopInspecting();
      const hit = aimedAt(event);
      if (event.pointerType === "touch" && viewTakesTouch(event, hit)) return;
      if (!event.isPrimary || pan) return;
      if (event.button === 1 || (camera.pans() && event.button === 0)) {
        event.preventDefault();
        clickHandled = true;
        // Panning with Space held is not also a press of Space on the focused item.
        spacePress = undefined;
        pan = { pointer: event.pointerId, last: screen(event) };
        root.setPointerCapture(event.pointerId);
        root.setAttribute("data-panning", "");
        return;
      }
      if (event.button !== 0) return;
      if (waitsToPlace(model.getState())) {
        event.preventDefault();
        return;
      }
      // A press while parts are offered for a released wire puts the wire away.
      if (model.getState().interaction.kind === "attaching") {
        clickHandled = true;
        model.backOut();
        return;
      }
      // A name still being typed is kept, and the press then acts on the renamed component.
      void model.settleRename();
      const point = at(event);
      if (wirePress || wiring()) {
        // A wire following the pointer, or started from the keyboard, ends on the next press wherever it lands.
        clickHandled = true;
        wirePress = undefined;
        endWire(hit, point);
        return;
      }
      if (hit.kind === "pin") {
        clickHandled = true;
        wirePress = { pointer: event.pointerId, pressedAt: screen(event), dragging: false };
        root.setPointerCapture(event.pointerId);
        void model.startWiring(hit.pin, "pointer");
        return;
      }
      if (hit.kind === "wire") {
        // Capturing on the wire keeps a click that never moves aimed at it, so it selects the wire.
        wirePress = { pointer: event.pointerId, pressedAt: screen(event), dragging: false, branch: hit.wire, start: point };
        (event.target as Element).setPointerCapture(event.pointerId);
        return;
      }
      if (hit.kind === "canvas") {
        const { selection } = model.getState();
        boxPress = {
          pointer: event.pointerId, pressedAt: screen(event), dragging: false, start: point,
          initial: event.shiftKey ? selectedComponents(selection) : [], before: selection,
        };
        root.setPointerCapture(event.pointerId);
        return;
      }
      if (hit.kind !== "component" || hit.area === "other") return;
      const { draft, selection } = model.getState();
      const origin = draft.positions.get(hit.id);
      if (!origin) return;
      componentPress = {
        pointer: event.pointerId, pressedAt: screen(event), dragging: false, id: hit.id, follow: model.followRenames(),
        origin, offset: { x: point.x - origin.x, y: point.y - origin.y }, onSwitch: hit.area === "switch",
        adds: event.shiftKey && !selectedComponents(selection).includes(hit.id),
      };
      // Capturing on the pressed element keeps the following click and dblclick aimed at the component.
      (event.target as Element).setPointerCapture(event.pointerId);
    },
    pointermove(event) {
      pointerOnCanvas = screen(event);
      if (event.pointerType === "touch") {
        const step = touches.move(event.pointerId, pointerOnCanvas);
        if (touches.handles(event.pointerId)) {
          if (step) camera.followFingers(step);
          return;
        }
      }
      if (pan?.pointer === event.pointerId) {
        camera.panBy(pan.last.x - event.clientX, pan.last.y - event.clientY);
        pan.last = pointerOnCanvas;
        return;
      }
      if (waitsToPlace(model.getState())) return followPointer();
      const point = at(event);
      if (boxPress?.pointer === event.pointerId) {
        if (travel(boxPress, screen(event))) drawBox(boxPress, point);
        return;
      }
      if (wirePress?.pointer === event.pointerId) {
        const dragged = travel(wirePress, screen(event));
        if (wirePress.branch) {
          // Dragging from a wire draws a new wire from its source, which joins the same signal.
          if (!dragged) return;
          void model.branchFrom(wirePress.branch, "pointer", wirePress.start);
          wirePress.branch = undefined;
        }
        model.aimWiring(point, targetUnder(event));
        return;
      }
      const pending = wiring();
      if (pending) {
        // A keyboard wire follows the focused pin, not the mouse.
        if (pending.source === "pointer" && !wirePress) model.aimWiring(point, targetUnder(event));
        return;
      }
      if (componentPress?.pointer !== event.pointerId) {
        if (!boxPress && !pan && event.pointerType !== "touch" && !camera.pans()) hover(event);
        return;
      }
      if (!travel(componentPress, screen(event))) return;
      const { id, follow, offset } = componentPress;
      const current = follow(id);
      if (!componentPress.align) {
        // The parts that move together stay out of the alignment: the selection, with the pressed part.
        const { draft, definitions, selection } = model.getState();
        const selected = selectedComponents(selection);
        const moving = componentPress.adds || selected.includes(current) ? [...selected, current] : [current];
        componentPress.align = alignmentFor(draft, definitions, moving);
      }
      if (componentPress.adds) {
        // A Shift-drag on an unselected component adds it, then moves the whole selection.
        componentPress.adds = false;
        model.toggleSelected(current);
      }
      const wanted = { x: point.x - offset.x, y: point.y - offset.y };
      // Alt drags freely, without lining up.
      const { origin, guides } = event.altKey ? { origin: wanted, guides: [] } : componentPress.align(current, wanted, SNAP_REACH_PX / camera.zoomLevel());
      renderer.showGuides(guides);
      model.dragComponent(current, origin);
    },
    pointerup(event) {
      if (event.pointerType === "touch") {
        cancelHold();
        const handled = touches.handles(event.pointerId);
        // A pan or pinch is not also a tap.
        if (touches.release(event.pointerId)) clickHandled = true;
        if (handled) return;
      }
      if (boxPress?.pointer === event.pointerId) {
        endBox();
        return;
      }
      if (componentPress?.pointer === event.pointerId) {
        const { onSwitch, dragging, id, follow } = componentPress;
        // A drag already selected what it moved, so the click that follows selects nothing else.
        if (dragging) clickHandled = true;
        else if (onSwitch && !event.shiftKey) {
          // A press that stays put on the switch toggles the input and leaves the selection alone.
          clickHandled = true;
          void model.toggleInput(follow(id));
        }
        endComponentPress();
        return;
      }
      if (wirePress?.pointer !== event.pointerId) return;
      if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
      const { dragging } = wirePress;
      wirePress = undefined;
      // A press and release on a pin leaves the wire on the pointer until the next press. One on a wire selects it.
      if (!dragging) return;
      clickHandled = true;
      endWire(aimedAt(event), at(event));
    },
    pointercancel(event) {
      cancelHold();
      touches.release(event.pointerId);
      if (boxPress?.pointer === event.pointerId) endBox();
    },
    lostpointercapture(event) {
      if (boxPress?.pointer === event.pointerId) endBox();
      if (pan?.pointer === event.pointerId) {
        pan = undefined;
        root.removeAttribute("data-panning");
      }
      if (event.pointerId === componentPress?.pointer) endComponentPress();
    },
    pointerleave() {
      pointerOnCanvas = undefined;
      stopInspecting();
    },
    click(event) {
      if (clickHandled) return;
      const { interaction } = model.getState();
      if (interaction.kind === "placing") {
        // Shift-click places the part and keeps the same part waiting for another.
        const center = placementCenter(at(event));
        camera.reveal(center);
        void model.placePreview(center, event.shiftKey);
      } else if (interaction.kind === "pasting") {
        const center = at(event);
        camera.reveal(center);
        void model.placePaste(center, event.shiftKey);
      } else if (interaction.kind === "wiring") {
        // A mouse press ends a waiting wire. A finger on empty canvas may pan instead, so its tap ends the wire here.
        void model.dropWire(at(event));
      } else if (interaction.kind === "attaching") {
        model.backOut();
      } else {
        const hit = renderer.hitAt(event);
        // Shift-click adds a component to the selection or takes it out, and leaves the rest of the selection alone.
        if (!event.shiftKey) model.select(selectionOf(hit));
        else if (hit.kind === "component") model.toggleSelected(hit.id);
      }
    },
    dblclick(event) {
      if (camera.pans()) return;
      const hit = renderer.hitAt(event);
      if (hit.kind === "canvas") model.openPicker(at(event));
      // Quick repeated toggles are not a request to rename.
      else if (hit.kind === "component" && hit.area !== "switch") model.startRename(hit.id);
    },
    contextmenu(event) {
      event.preventDefault();
      // A finger held for a selection box is not also asking for the picker.
      if (boxPress || hold) return;
      const hit = renderer.hitAt(event);
      if (hit.kind === "canvas") model.openPicker(at(event));
      else model.select(selectionOf(hit));
    },
    keydown(event) {
      const hit = renderer.hitAt(event);
      const modified = event.ctrlKey || event.metaKey || event.altKey;
      if (event.key === " ") {
        // Space also pans while held, so a press of the focused item waits for the key to come up without a pan.
        event.preventDefault();
        if (!event.repeat) spacePress = hit;
      } else if (event.key === "Enter") {
        event.preventDefault();
        activate(hit, event.shiftKey);
      } else if ((event.key === "t" || event.key === "T") && !modified && hit.kind === "component" && hit.area === "switch") {
        event.preventDefault();
        void model.toggleInput(hit.id);
      } else if (Object.hasOwn(arrowSteps, event.key) && !modified) {
        // Arrows move the focused component, or the selection it belongs to. Shift moves further.
        const scale = event.shiftKey ? SHIFT_ARROW_STEPS : 1;
        const steps = { x: arrowSteps[event.key].x * scale, y: arrowSteps[event.key].y * scale };
        const selected = selectedComponents(model.getState().selection);
        const focused = hit.kind === "component" && hit.area === "body" ? hit.id : undefined;
        if (focused !== undefined && !selected.includes(focused)) model.nudgeComponent(focused, steps);
        else if (focused !== undefined || (hit.kind === "canvas" && selected.length > 0)) model.nudgeSelection(steps);
        else return;
        event.preventDefault();
      }
    },
    keyup(event) {
      if (event.key !== " " || !spacePress) return;
      const hit = spacePress;
      spacePress = undefined;
      activate(hit, event.shiftKey);
    },
    focusin(event) {
      const hit = renderer.hitAt(event);
      const pin = pinOf(hit);
      const { draft, definitions } = model.getState();
      // Keyboard wiring previews the wire to whichever pin has focus.
      if (pin && wiring()?.source === "keyboard") model.aimWiring(pinLocation(draft, definitions, pin), pin);
      // The focused pin or wire shows its value, as one the pointer rests on does.
      if (pin) model.inspect({ target: { kind: "pin", pin }, at: pinLocation(draft, definitions, pin) });
      else if (hit.kind === "wire") {
        const middle = wireMidpoint(draft, definitions, hit.wire);
        model.inspect(middle && { target: hit, at: middle });
      } else model.inspect(undefined);
    },
    focusout(event) {
      if (!root.contains(event.relatedTarget as Node | null)) model.inspect(undefined);
    },
  };

  for (const [type, listener] of Object.entries(listeners)) root.addEventListener(type, listener as EventListener);
  return {
    pointer: () => pointerOnCanvas && renderer.toCanvas(pointerOnCanvas.x, pointerOnCanvas.y),
    dispose() {
      cancelHold();
      unsubscribe();
      for (const [type, listener] of Object.entries(listeners)) root.removeEventListener(type, listener as EventListener);
    },
  };
}
