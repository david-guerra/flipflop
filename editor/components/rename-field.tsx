import { useLayoutEffect, useRef } from "react";
import { Input } from "@/components/ui/input";
import { useEditor, useEditorView } from "./editor-context";
import { useOverlayPosition } from "./use-overlay-position";

/** The longest component ID the engine accepts. */
const MAX_ID_LENGTH = 32;

/** Edits a component's ID on the canvas, in place of the component's label. */
export function RenameField() {
  const { model } = useEditorView();
  const renaming = useEditor((state) => (state.interaction.kind === "renaming" ? state.interaction : undefined));
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useOverlayPosition(form, renaming && (({ width, height }, project) => {
    const { x, y } = project(renaming.label);
    return { x: x - width / 2, y: y + 3 - height };
  }));
  // Opening the field, or a rejected ID, selects the text so typing replaces it.
  useLayoutEffect(() => {
    if (!renaming) return;
    input.current?.focus();
    input.current?.select();
  }, [renaming?.id, renaming?.label, renaming?.rejections]);

  return (
    <form
      ref={form} id="rename" hidden={!renaming} className="absolute z-10"
      onSubmit={(event) => {
        event.preventDefault();
        void model.commitRename();
      }}
    >
      <Input
        ref={input} id="component-id" type="text" aria-label="Component ID" spellCheck={false} autoComplete="off" maxLength={MAX_ID_LENGTH}
        value={renaming?.text ?? ""}
        onChange={(event) => model.editName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          model.cancelRename();
        }}
        onBlur={() => void model.settleRename()}
        className="touch-target h-auto w-[124px] rounded-[5px] border-primary bg-background px-1.5 py-[3px] text-center font-mono text-xs
          leading-[1.4] font-semibold shadow-[0_0_0_3px_var(--hover)] focus-visible:ring-0 focus-visible:outline-none
          md:text-xs"
      />
    </form>
  );
}
