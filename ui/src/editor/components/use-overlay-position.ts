import { useLayoutEffect, type RefObject } from "react";
import type { Point, Size } from "../model/layout";
import { useEditorView } from "./editor-context";

export type OverlayPlacement = (size: Size, project: (point: Point) => Point) => Point;

/** Project the anchor, keeping form controls and their offsets in screen pixels. */
export function useOverlayPosition(ref: RefObject<HTMLElement | null>, place: OverlayPlacement | undefined) {
  const { workspace: { camera }, viewport } = useEditorView();
  useLayoutEffect(() => {
    const overlay = ref.current;
    const frame = viewport.current;
    if (!overlay || !frame || !place) return;
    const position = () => {
      const width = overlay.offsetWidth;
      const height = overlay.offsetHeight;
      const { scrollLeft, scrollTop, clientWidth, clientHeight } = frame;
      const { x, y } = place({ width, height }, (point) => {
        const surface = camera.toSurface(point);
        return { x: surface.x - scrollLeft, y: surface.y - scrollTop };
      });
      overlay.style.left = `${Math.max(4, Math.min(x, clientWidth - width - 4))}px`;
      overlay.style.top = `${Math.max(4, Math.min(y, clientHeight - height - 4))}px`;
    };
    position();
    return camera.subscribe(position);
  });
}
