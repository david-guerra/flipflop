import { useRef } from "react";
import { describeInspection } from "../model/inspection";
import { useEditor } from "./editor-context";
import { useOverlayPosition } from "./use-overlay-position";

/**
 * The pin or wire the pointer or keyboard focus rests on: its name, direction, width, and live value. It shows only
 * while nothing else is under way, above the pin or where the pointer met the wire.
 */
export function InspectionTip() {
  const tip = useRef<HTMLParagraphElement>(null);
  const inspected = useEditor((state) => (state.interaction.kind === "idle" ? state.inspected : undefined));
  const text = useEditor((state) => state.interaction.kind === "idle" && state.inspected
    ? describeInspection(state, state.inspected.target) : undefined);

  useOverlayPosition(tip, inspected && text !== undefined ? (({ width, height }, project) => {
    const { x, y } = project(inspected.at);
    return { x: x - width / 2, y: y - height - 12 };
  }) : undefined);

  return (
    <p
      ref={tip} id="inspection" role="tooltip" hidden={text === undefined}
      className="pointer-events-none absolute z-10 m-0 w-max max-w-[min(320px,calc(100cqw-8px))] [overflow-wrap:anywhere] rounded-md border border-border-strong bg-background px-2 py-1 font-mono text-xs shadow-float"
    >
      {text}
    </p>
  );
}
