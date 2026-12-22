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

const DRAG_THRESHOLD_PX = 4;

const TOUCH_REACH_PX = 22;

const PIN_REACH_PX = 10;

const HOLD_MS = 430;

const SHIFT_ARROW_STEPS = 4;

const SNAP_REACH_PX = 7;

const arrowSteps: Record<string, Point> = {
  ArrowUp: { x: 0, y: -1 }, ArrowDown: { x: 0, y: 1 }, ArrowLeft: { x: -1, y: 0 }, ArrowRight: { x: 1, y: 0 },
};

export interface CanvasController {
  pointer(): Point | undefined;
  dispose(): void;
}

interface Press {
  pointer: number;
  pressedAt: Point;
  dragging: boolean;
}

interface BoxPress extends Press {
  start: Point;
  initial: readonly string[];
  before: Selection | undefined;
  chosen?: string;
}

const waitsToPlace = ({ interaction }: EditorState) => interaction.kind === "placing" || interaction.kind === "pasting";

const pinOf = (hit: CanvasHit) => (hit.kind === "pin" ? hit.pin : undefined);

function selectionOf(hit: CanvasHit): Selection | undefined {
  if (hit.kind === "component") return { kind: "component", id: hit.id };
  if (hit.kind === "pin") return { kind: "component", id: hit.pin.component };
  if (hit.kind === "wire") return { kind: "wire", wire: hit.wire };
  return undefined;
}

function travel(press: Press, point: Point) {
  press.dragging ||= Math.hypot(point.x - press.pressedAt.x, point.y - press.pressedAt.y) > DRAG_THRESHOLD_PX;
  return press.dragging;
}

export function attachCanvasController(model: EditorModel, renderer: CircuitRenderer, camera: CanvasView): CanvasController {
  const root = renderer.element;
  let componentPress: (Press & {
    id: string; follow: Follow; origin: Point; offset: Point; onSwitch: boolean;
    adds: boolean;
    align?: (id: string, origin: Point, reach: number) => Alignment;
  }) | undefined;
  let boxPress: BoxPress | undefined;
  let hold: ReturnType<typeof setTimeout> | undefined;
  let wirePress: (Press & { branch?: AuthoringWire; start?: Point }) | undefined;
  let pan: { pointer: number; last: Point } | undefined;
  const touches = new TouchGestures(DRAG_THRESHOLD_PX);
  const screen = (event: MouseEvent) => ({ x: event.clientX, y: event.clientY });
  let pointerOnCanvas: Point | undefined;
  let clickHandled = false;
  let spacePress: CanvasHit | undefined;
  let hovered: EventTarget | null = null;

  const at = (event: MouseEvent) => renderer.toCanvas(event.clientX, event.clientY);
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
  function targetOf(hit: CanvasHit) {
    if (hit.kind === "pin") return hit.pin;
    if (hit.kind === "wire" && wiring()?.direction === "input") return hit.wire.from;
  }
  const targetUnder = (event: PointerEvent) => targetOf(aimedAt(event));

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
    if (boxPress.dragging) clickHandled = true;
    if (root.hasPointerCapture(boxPress.pointer)) root.releasePointerCapture(boxPress.pointer);
    boxPress = undefined;
    renderer.showSelectionBox(undefined);
  }

  function cancelHold() {
    clearTimeout(hold);
    hold = undefined;
  }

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
      if (model.getState().interaction.kind === "attaching") {
        clickHandled = true;
        model.backOut();
        return;
      }
      void model.settleRename();
      const point = at(event);
      if (wirePress || wiring()) {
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
          if (!dragged) return;
          void model.branchFrom(wirePress.branch, "pointer", wirePress.start);
          wirePress.branch = undefined;
        }
        model.aimWiring(point, targetUnder(event));
        return;
      }
      const pending = wiring();
      if (pending) {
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
        const { draft, definitions, selection } = model.getState();
        const selected = selectedComponents(selection);
        const moving = componentPress.adds || selected.includes(current) ? [...selected, current] : [current];
        componentPress.align = alignmentFor(draft, definitions, moving);
      }
      if (componentPress.adds) {
        componentPress.adds = false;
        model.toggleSelected(current);
      }
      const wanted = { x: point.x - offset.x, y: point.y - offset.y };
      const { origin, guides } = event.altKey ? { origin: wanted, guides: [] } : componentPress.align(current, wanted, SNAP_REACH_PX / camera.zoomLevel());
      renderer.showGuides(guides);
      model.dragComponent(current, origin);
    },
    pointerup(event) {
      if (event.pointerType === "touch") {
        cancelHold();
        const handled = touches.handles(event.pointerId);
        if (touches.release(event.pointerId)) clickHandled = true;
        if (handled) return;
      }
      if (boxPress?.pointer === event.pointerId) {
        endBox();
        return;
      }
      if (componentPress?.pointer === event.pointerId) {
        const { onSwitch, dragging, id, follow } = componentPress;
        if (dragging) clickHandled = true;
        else if (onSwitch && !event.shiftKey) {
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
        const center = placementCenter(at(event));
        camera.reveal(center);
        void model.placePreview(center, event.shiftKey);
      } else if (interaction.kind === "pasting") {
        const center = at(event);
        camera.reveal(center);
        void model.placePaste(center, event.shiftKey);
      } else if (interaction.kind === "wiring") {
        void model.dropWire(at(event));
      } else if (interaction.kind === "attaching") {
        model.backOut();
      } else {
        const hit = renderer.hitAt(event);
        if (!event.shiftKey) model.select(selectionOf(hit));
        else if (hit.kind === "component") model.toggleSelected(hit.id);
      }
    },
    dblclick(event) {
      if (camera.pans()) return;
      const hit = renderer.hitAt(event);
      if (hit.kind === "canvas") model.openPicker(at(event));
      else if (hit.kind === "component" && hit.area !== "switch") model.startRename(hit.id);
    },
    contextmenu(event) {
      event.preventDefault();
      if (boxPress || hold) return;
      const hit = renderer.hitAt(event);
      if (hit.kind === "canvas") model.openPicker(at(event));
      else model.select(selectionOf(hit));
    },
    keydown(event) {
      const hit = renderer.hitAt(event);
      const modified = event.ctrlKey || event.metaKey || event.altKey;
      if (event.key === " ") {
        event.preventDefault();
        if (!event.repeat) spacePress = hit;
      } else if (event.key === "Enter") {
        event.preventDefault();
        activate(hit, event.shiftKey);
      } else if ((event.key === "t" || event.key === "T") && !modified && hit.kind === "component" && hit.area === "switch") {
        event.preventDefault();
        void model.toggleInput(hit.id);
      } else if (Object.hasOwn(arrowSteps, event.key) && !modified) {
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
      if (pin && wiring()?.source === "keyboard") model.aimWiring(pinLocation(draft, definitions, pin), pin);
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
