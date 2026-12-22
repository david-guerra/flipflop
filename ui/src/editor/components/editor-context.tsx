import { createContext, useContext, useRef, useSyncExternalStore, type RefObject } from "react";
import type { EditorModel, EditorState } from "../model/editor-model";
import { placementCenter, type Point } from "../model/layout";
import { DEFAULT_BUS_WIDTH } from "../model/subcircuit-pins";
import type { PartKind } from "./component-choices";
import type { useWorkspaceNavigation } from "../workspace/use-workspace-navigation";

/** The editor model and the parts of the page that panels need to reach. */
export interface EditorView {
  model: EditorModel;
  showSignals(tab: "live" | "history"): void;
  workspace: ReturnType<typeof useWorkspaceNavigation>;
  /** The scrolling element around the canvas. */
  viewport: RefObject<HTMLDivElement | null>;
  /** Reports the pointer's last position over the canvas. The canvas sets it once it mounts. */
  pointer: RefObject<() => Point | undefined>;
}

export const EditorContext = createContext<EditorView | null>(null);

export function useEditorView() {
  const view = useContext(EditorContext);
  if (!view) throw new Error("useEditorView must be used inside an EditorContext provider");
  return view;
}

/**
 * Reads part of the editor state. The component re-renders only when the selected value changes, so a panel that
 * selects a primitive or a stable reference stays still while the pointer moves.
 */
export function useEditor<T>(select: (state: EditorState) => T): T {
  const { model } = useEditorView();
  const cache = useRef<{ state: EditorState; value: T } | null>(null);
  const snapshot = () => {
    const state = model.getState();
    if (cache.current?.state !== state) cache.current = { state, value: select(state) };
    return cache.current.value;
  };
  return useSyncExternalStore(model.subscribe, snapshot);
}

/**
 * Starts placing a part from the dock or the library: its preview waits in the middle of the view and follows the
 * pointer until a click or tap places it. Enter on the canvas places it where it waits.
 */
export function startPlacement({ model, workspace: { camera } }: EditorView, kind: PartKind) {
  camera.setHand(false);
  const at = placementCenter(camera.capture().center);
  camera.reveal(at);
  return kind === "SPLIT" || kind === "JOIN" ? model.placeBus(kind, DEFAULT_BUS_WIDTH, at) : model.place(kind, at);
}

/**
 * Starts placing copied components, or a copy of the selection: they wait at the pointer when it is over the canvas,
 * otherwise in the middle of the view, and follow the pointer until a click or tap places them.
 */
export function startPaste({ model, workspace: { camera }, pointer }: EditorView, source: "clipboard" | "selection") {
  camera.setHand(false);
  const { x, y } = pointer.current() ?? camera.capture().center;
  const at = { x: Math.round(x), y: Math.round(y) };
  if (source === "clipboard") model.paste(at);
  else model.duplicateSelection(at);
}

/** The part being placed, as the dock and the library name it. */
export function placingKind(state: EditorState): PartKind | "SUBCIRCUIT" | undefined {
  return state.interaction.kind === "placing" ? state.interaction.part.type : undefined;
}
