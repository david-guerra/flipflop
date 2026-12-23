import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { useEditor, useEditorView } from "./editor-context";
import { useOverlayPosition } from "./use-overlay-position";

const NOTICE_MS = 6000;

export function CanvasHint() {
  const { model, viewport, workspace: { camera } } = useEditorView();
  const notice = useEditor((state) => state.notice);
  const hint = useRef<HTMLParagraphElement>(null);

  useOverlayPosition(hint, notice && (({ width, height }, project) => {
    if (!notice.at) return { x: (viewport.current!.clientWidth - width) / 2, y: camera.covered.top };
    const { x, y } = project(notice.at);
    const field = document.getElementById("rename");
    if (field && !field.hidden && viewport.current) {
      const below = field.offsetTop + field.offsetHeight + 6;
      const above = field.offsetTop - height - 6;
      return { x: x - width / 2, y: below + height <= viewport.current.clientHeight - 4 ? below : above };
    }
    return { x: x - width / 2, y: y + 16 };
  }));
  useEffect(() => {
    if (!notice) return;
    const startTimer = () => setTimeout(() => model.dismissNotice(notice.id), NOTICE_MS);
    if (document.querySelector("dialog[open]")) document.addEventListener("close", startTimer, { capture: true, once: true });
    else startTimer();
  }, [model, notice]);

  return (
    <p
      ref={hint} id="canvas-hint" role="status" hidden={!notice} data-tone={notice?.tone}
      className={cn(
        "pointer-events-none absolute z-10 m-0 w-max max-w-[min(280px,calc(100cqw-8px))] [overflow-wrap:anywhere] rounded-md border border-l-[3px] border-[var(--ink-strong)]",
        "bg-background px-2.5 py-1.5 text-xs shadow-float",
        notice?.tone === "info" && "border-l border-border-strong text-muted-foreground",
      )}
    >
      {notice?.message}
    </p>
  );
}
