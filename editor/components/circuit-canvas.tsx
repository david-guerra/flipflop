import { useEffect, useRef } from "react";
import { attachCanvasController } from "../canvas/canvas-controller";
import type { EditorState } from "../model/editor-model";
import { canvasSize, selectionPoint } from "../model/layout";
import { createSvgRenderer } from "../renderer/svg-renderer";
import { useEditorView } from "./editor-context";

export function CircuitCanvas() {
  const { model, viewport, pointer, workspace: { camera } } = useEditorView();
  const canvas = useRef<SVGSVGElement>(null);

  useEffect(() => {
    const renderer = createSvgRenderer(canvas.current!, viewport.current!);
    const controller = attachCanvasController(model, renderer, camera);
    pointer.current = controller.pointer;
    let sizedFor: EditorState | undefined;
    let focusRequest: number | undefined;

    function sizeSheet() {
      const scroller = viewport.current;
      if (!scroller) return;
      const viewSize = { width: scroller.clientWidth, height: scroller.clientHeight };
      const { draft, definitions, simulationProblem } = model.getState();
      camera.resizeSheet(canvasSize(draft, definitions, viewSize, simulationProblem !== undefined));
    }

    function draw() {
      const state = model.getState();
      if (state.interaction.kind !== "moving" && (state.draft !== sizedFor?.draft || state.definitions !== sizedFor?.definitions)) {
        sizedFor = state;
        sizeSheet();
      }
      renderer.render(state);
      if (state.focus && state.focus.id !== focusRequest) {
        focusRequest = state.focus.id;
        renderer.focus(state.focus.target);
      }
    }

    draw();
    const unsubscribe = model.subscribe(draw);
    const detach = camera.attach(viewport.current!, renderer, () => {
      const { draft, definitions, selection } = model.getState();
      return selectionPoint(draft, definitions, selection);
    });
    return () => {
      detach();
      unsubscribe();
      controller.dispose();
      renderer.dispose();
      pointer.current = () => undefined;
    };
  }, [model, viewport, pointer, camera]);

  return (
    <svg
      ref={canvas} id="circuit" tabIndex={0} aria-label="Circuit canvas" aria-describedby="status" aria-keyshortcuts="A F"
    />
  );
}
