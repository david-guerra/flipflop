import { createContext, useContext, useRef, useSyncExternalStore, type RefObject } from "react";
import type { EditorModel, EditorState } from "../model/editor-model";
import { placementCenter, type Point } from "../model/layout";
import { DEFAULT_BUS_WIDTH } from "../model/subcircuit-pins";
import type { PartKind } from "./component-choices";
import type { useWorkspaceNavigation } from "../workspace/use-workspace-navigation";

export interface EditorView {
  model: EditorModel;
  showSignals(tab: "live" | "history"): void;
  workspace: ReturnType<typeof useWorkspaceNavigation>;
  viewport: RefObject<HTMLDivElement | null>;
  pointer: RefObject<() => Point | undefined>;
}

export const EditorContext = createContext<EditorView | null>(null);

export function useEditorView() {
  const view = useContext(EditorContext);
  if (!view) throw new Error("useEditorView must be used inside an EditorContext provider");
  return view;
}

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

export function startPlacement({ model, workspace: { camera } }: EditorView, kind: PartKind) {
  camera.setHand(false);
  const at = placementCenter(camera.capture().center);
  camera.reveal(at);
  return kind === "SPLIT" || kind === "JOIN" ? model.placeBus(kind, DEFAULT_BUS_WIDTH, at) : model.place(kind, at);
}

export function startPaste({ model, workspace: { camera }, pointer }: EditorView, source: "clipboard" | "selection") {
  camera.setHand(false);
  const { x, y } = pointer.current() ?? camera.capture().center;
  const at = { x: Math.round(x), y: Math.round(y) };
  if (source === "clipboard") model.paste(at);
  else model.duplicateSelection(at);
}

export function placingKind(state: EditorState): PartKind | "SUBCIRCUIT" | undefined {
  return state.interaction.kind === "placing" ? state.interaction.part.type : undefined;
}
