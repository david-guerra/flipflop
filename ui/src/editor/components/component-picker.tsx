import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import type { Point } from "../model/layout";
import { BUS_WIDTHS, DEFAULT_BUS_WIDTH } from "../model/subcircuit-pins";
import { useSavedChoices } from "./use-saved-choices";
import { PartIcon, partOf, quickParts } from "./component-choices";
import { useEditor, useEditorView } from "./editor-context";
import { useOverlayPosition } from "./use-overlay-position";

const itemClass = "w-full justify-start gap-2.5 rounded-[5px] pr-1.5 pl-2 text-[13px] font-medium "
  + "focus-visible:bg-accent focus-visible:shadow-[inset_2px_0_0_var(--ink-strong)] focus-visible:ring-0 "
  + "focus-visible:outline-none";

const byLetter = new Map(quickParts.map(([kind, key]) => [key.toLowerCase(), kind]));

/** The parts placed at the chosen bus width, and Zero. A bus input or output is an Input or Output with that width. */
const busParts: { place: string; kind: "INPUT" | "OUTPUT" | "SPLIT" | "JOIN" | "LOW"; label?: string }[] = [
  { place: "BUS_INPUT", kind: "INPUT", label: "Multi-bit input" },
  { place: "BUS_OUTPUT", kind: "OUTPUT", label: "Multi-bit output" },
  { place: "SPLIT", kind: "SPLIT" },
  { place: "JOIN", kind: "JOIN" },
  { place: "LOW", kind: "LOW" },
];

/** The menu of components, opened at the pointer. A choice lands where the menu opened. */
export function ComponentPicker() {
  const { model, workspace: { camera } } = useEditorView();
  const at = useEditor((state) => (state.interaction.kind === "picking" ? state.interaction.at : undefined));
  const menu = useRef<HTMLDivElement>(null);
  const [widthChoice, setWidthChoice] = useState<{ at: Point; width: number }>();
  const busWidth = widthChoice && widthChoice.at === at ? widthChoice.width : DEFAULT_BUS_WIDTH;

  const { circuits, error, placeSaved } = useSavedChoices(at);

  useLayoutEffect(() => { if (at) camera.reveal(at); }, [at, camera]);
  useOverlayPosition(menu, at && (({ height }, project) => {
    const { x, y } = project(at);
    return { x: x + 12, y: y - height / 2 };
  }));
  useLayoutEffect(() => {
    if (at) menu.current?.querySelector<HTMLButtonElement>("[data-place]")?.focus();
  }, [at]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target instanceof HTMLSelectElement && event.key !== "Tab") return;
    const items = [...menu.current!.querySelectorAll<HTMLElement>("[data-place], #picker-bus-width")];
    const index = items.indexOf(document.activeElement as HTMLElement);
    const letter = event.key.toLowerCase();
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    } else if (event.key === "Home" || event.key === "End") {
      items[event.key === "Home" ? 0 : items.length - 1].focus();
    } else if (event.key === "Enter" || event.key === " ") {
      items[Math.max(index, 0)].click();
    } else if (event.key === "Tab") {
      const next = index + (event.shiftKey ? -1 : 1);
      if (next >= 0 && next < items.length) items[next].focus();
      else model.closePicker(true);
    } else if (!event.ctrlKey && !event.metaKey && !event.altKey && byLetter.has(letter)) {
      void model.place(byLetter.get(letter)!);
    } else {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div
      ref={menu} id="component-picker" role="menu" aria-label="Add component" hidden={!at} onKeyDown={onKeyDown}
      className="absolute z-30 grid max-h-[calc(100cqh-8px)] w-[172px] overflow-y-auto rounded-lg border border-border-strong bg-popover p-1 shadow-float"
    >
      {quickParts.map(([kind, key]) => (
        <Button
          key={kind} variant="ghost" role="menuitem" data-place={kind} aria-keyshortcuts={key}
          onClick={() => void model.place(kind)}
          className={itemClass + " h-[30px] py-0 touch-target"}
        >
          <PartIcon part={partOf(kind)} />{partOf(kind).label}
          <Kbd className="ms-auto">{key}</Kbd>
        </Button>
      ))}
      <div role="group" aria-label="Buses" className="mt-1 grid border-t pt-1">
        <label className="flex items-center justify-between px-2 py-1 text-xs text-muted-foreground">
          Bus width
          <select id="picker-bus-width" className="rounded border bg-popover text-foreground" value={busWidth}
            onChange={(event) => at && setWidthChoice({ at, width: Number(event.currentTarget.value) })}>
            {BUS_WIDTHS.map((width) => <option key={width} value={width}>{width} bits</option>)}
          </select>
        </label>
        {busParts.map(({ place, kind, label = partOf(kind).label }) => (
          <Button key={place} variant="ghost" role="menuitem" data-place={place}
            onClick={() => void (kind === "LOW" ? model.place(kind) : model.placeBus(kind, busWidth))}
            className={itemClass + " h-[30px] py-0 touch-target"}>
            <PartIcon part={partOf(kind)} />{label}
          </Button>
        ))}
      </div>
      {circuits.length > 0 && (
        <div role="group" aria-labelledby="picker-saved-circuits" className="mt-1 grid border-t pt-1">
          <p id="picker-saved-circuits" className="px-2 py-1 text-xs text-muted-foreground">Saved circuits</p>
          {circuits.map(({ id, name }) => (
            <Button key={id} variant="ghost" role="menuitem" data-place={id} className={itemClass + " h-auto min-h-[30px] touch-target whitespace-normal break-all py-1 text-left"}
              onClick={() => void placeSaved(id)}>
              {name}
            </Button>
          ))}
        </div>
      )}
      {error && <p role="status" className="px-2 py-1 text-xs">{error}</p>}
    </div>
  );
}
