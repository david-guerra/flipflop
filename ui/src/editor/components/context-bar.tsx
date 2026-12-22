import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import type { SavedCircuitSummary } from "../../../../server/src/companion-protocol";
import { attachTypes, componentCount, widthOf } from "../model/editor-model";
import type { Point } from "../model/layout";
import { pinsFor, type Definitions } from "../model/subcircuit-pins";
import { dockMenus, partOf, parts, PartIcon, type DockMenu, type PartKind } from "./component-choices";
import { useEditor, useEditorView } from "./editor-context";
import { bits, SelectionActions, widthChoices } from "./selection-actions";
import { useSavedChoices } from "./use-saved-choices";
import { WorkspaceIcon } from "./workspace-icon";

const field = "touch-target h-[30px] rounded-md border border-input bg-background px-1.5 text-xs text-foreground";
const choice = "flex min-h-9 items-center gap-1.5 rounded-[7px] px-2.5 text-xs font-medium outline-none hover:bg-accent "
  + "focus-visible:outline-2 focus-visible:outline-ring max-sm:min-h-11";

function Dismiss({ label, onClick }: { label: string; onClick(): void }) {
  return (
    <Button variant="ghost" size="icon-sm" className="touch-target size-[31px]" aria-label={label} title={label} onClick={onClick}>
      <WorkspaceIcon name="close" size={16} />
    </Button>
  );
}

/** A dock menu's parts. Arrow keys move between them and Esc closes the menu. */
function MenuChoices({ menu, onChoose, onClose }: {
  menu: DockMenu;
  onChoose(kind: PartKind, event: MouseEvent): void;
  onClose(): void;
}) {
  const group = useRef<HTMLDivElement>(null);
  const { name, parts: choices } = dockMenus[menu];
  function move(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = [...group.current!.querySelectorAll<HTMLButtonElement>("button")];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (step === undefined || index < 0) return;
    event.preventDefault();
    buttons[(index + step + buttons.length) % buttons.length].focus();
  }
  return (
    <>
      <div ref={group} role="group" aria-label={name} onKeyDown={move}
        className="grid grid-cols-3 gap-0.5 sm:flex">
        {choices.map((part) => (
          <button key={part.kind} type="button" data-choice={part.kind} onClick={(event) => onChoose(part.kind, event)}
            className={choice}>
            <PartIcon part={part} size={18} />{part.label}
          </button>
        ))}
      </div>
      <Dismiss label="Close menu" onClick={onClose} />
      {menu === "wiring" && (
        <p className="w-full pb-0.5 text-center text-xs text-muted-foreground">
          Set bus width on <b className="font-semibold text-foreground">Input</b> and <b className="font-semibold text-foreground">Output</b>.
        </p>
      )}
    </>
  );
}

/**
 * What the part being placed is called, its width where it has one, and how to place it. A placement started from
 * the keyboard takes focus to the width, and Enter there places the part where its preview waits.
 */
function PlacementBar({ keyboard }: { keyboard: boolean }) {
  const { model } = useEditorView();
  const placing = useEditor((state) => state.interaction.kind === "placing" ? state.interaction : undefined);
  const select = useRef<HTMLSelectElement>(null);
  /** Where the placement focused last started. A width change keeps the same start, and focus stays put. */
  const focusedFor = useRef<Point>(undefined);
  const start = placing?.at;
  useLayoutEffect(() => {
    if (!start || !keyboard || focusedFor.current === start) return;
    focusedFor.current = start;
    select.current?.focus();
  }, [start, keyboard]);
  if (!placing) return null;
  const { part, context } = placing;
  const known = parts.find(({ kind }) => kind === part.type);
  const label = part.type === "SUBCIRCUIT" ? context?.definitions[part.circuitId]?.name ?? "saved circuit" : known?.label ?? part.type;
  const resizable = ["INPUT", "OUTPUT", "SPLIT", "JOIN"].includes(part.type);
  return (
    <>
      <strong className="mx-1 max-w-48 truncate text-xs font-semibold">Place {label}</strong>
      {resizable && (
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Width
          <select ref={select} id="placement-width" className={field} value={widthOf(part)}
            onChange={(event) => void model.setPlacementWidth(Number(event.currentTarget.value))}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              void model.placePreview(placing.at);
            }}>
            {widthChoices(part.type).map((width) => <option key={width} value={width}>{bits(width)}</option>)}
          </select>
        </label>
      )}
      <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
      <span className="text-xs text-muted-foreground">{keyboard ? "Press Enter to place" : <ToPlace />}</span>
      <Dismiss label="Cancel placement" onClick={() => model.backOut()} />
      {known?.hint && <p className="w-full pb-0.5 text-center text-xs text-muted-foreground">{known.hint}</p>}
    </>
  );
}

/** How to place what waits on the pointer. Shift repeats a placement with a mouse. */
function ToPlace() {
  return (
    <>
      <span className="pointer-coarse:hidden max-sm:hidden">Click</span><span className="hidden pointer-coarse:inline max-sm:inline">Tap</span> to place
      <span className="pointer-coarse:hidden max-sm:hidden"> · Shift to repeat</span>
    </>
  );
}

/** How many copied components wait to be placed, and how to place or cancel them. */
function PasteBar() {
  const { model } = useEditorView();
  const count = useEditor((state) => state.interaction.kind === "pasting" ? state.interaction.bundle.components.length : 0);
  return (
    <>
      <strong className="mx-1 text-xs font-semibold">Place {componentCount(count)}</strong>
      <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
      <span className="text-xs text-muted-foreground"><ToPlace /></span>
      <Dismiss label="Cancel paste" onClick={() => model.backOut()} />
    </>
  );
}

/**
 * The parts that can end a wire released on empty canvas, at the wire's width: an Output or Input, a Split or Join for
 * a bus, and each saved circuit pin that fits. The chosen part arrives connected where the wire was released.
 */
function AttachBar() {
  const { model, workspace: { companion } } = useEditorView();
  const attaching = useEditor((state) => state.interaction.kind === "attaching" ? state.interaction : undefined);
  const { circuits, rootId } = useSavedChoices(attaching?.at);
  /** The saved circuits' definitions, for their pins, with the list they were resolved for. */
  const [resolved, setResolved] = useState<{ circuits: SavedCircuitSummary[]; definitions: Definitions }>();
  useEffect(() => {
    if (!companion || circuits.length === 0) return;
    let active = true;
    companion.resolveSubcircuits(circuits.map(({ id }) => id), rootId).then(
      (definitions) => { if (active) setResolved({ circuits, definitions }); },
      () => undefined,
    );
    return () => { active = false; };
  }, [companion, circuits, rootId]);
  if (!attaching) return null;
  const { direction, width } = attaching;
  const definitions = resolved?.circuits === circuits ? resolved.definitions : {};
  const savedPins = circuits.flatMap(({ id, name }) => {
    if (!Object.hasOwn(definitions, id)) return [];
    const side = pinsFor({ id: "", type: "SUBCIRCUIT", circuitId: id }, definitions[id]).filter((pin) => pin.direction !== direction);
    // A circuit with one pin on that side needs only its name.
    return side.filter((pin) => pin.width === width)
      .map((pin) => ({ value: JSON.stringify([id, pin.id]), label: side.length > 1 ? `${name} · ${pin.id}` : name }));
  });
  return (
    <>
      <strong className="mx-1 text-xs font-semibold">Connect {bits(width)}</strong>
      <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border" />
      <div role="group" aria-label="Parts that fit this wire" className="flex flex-wrap gap-0.5">
        {attachTypes(attaching).map((type) => {
          const part = partOf(type);
          return (
            <button key={type} type="button" data-attach={type} className={choice} onClick={() => void model.attach({ type })}>
              <PartIcon part={part} size={18} />{part.label}
            </button>
          );
        })}
      </div>
      {savedPins.length > 0 && (
        <select id="attach-saved" aria-label="Connect a saved circuit" className={field} value=""
          onChange={(event) => {
            const [circuitId, pin] = JSON.parse(event.currentTarget.value) as [string, string];
            void model.attach({ type: "SUBCIRCUIT", circuitId, pin, definitions, rootId });
          }}>
          <option value="">Saved circuit…</option>
          {savedPins.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
      )}
      <span className="text-xs text-muted-foreground">Choose a part to end this wire.</span>
      <Button variant="ghost" className="touch-target text-xs" aria-label="Cancel wire" onClick={() => model.backOut()}>Cancel wire</Button>
    </>
  );
}

/**
 * The bar above the dock: a dock menu's parts, the part or copies being placed, the parts that can end a released
 * wire, or the selection's settings and actions. It shows one of them at a time and hides while it has nothing to show.
 */
export function ContextBar({ menu, keyboardPlacement, onChoose, onCloseMenu }: {
  menu: DockMenu | undefined;
  keyboardPlacement: boolean;
  onChoose(kind: PartKind, event: MouseEvent): void;
  onCloseMenu(): void;
}) {
  const placing = useEditor((state) => state.interaction.kind === "placing");
  const pasting = useEditor((state) => state.interaction.kind === "pasting");
  const attaching = useEditor((state) => state.interaction.kind === "attaching");
  const wiring = useEditor((state) => state.interaction.kind === "wiring" ? `${state.interaction.anchor.component}.${state.interaction.anchor.pin}` : undefined);
  const direction = useEditor((state) => state.interaction.kind === "wiring" ? state.interaction.direction : undefined);
  const { model } = useEditorView();
  const selected = useEditor((state) => state.interaction.kind === "idle" && state.selection !== undefined);
  const content = menu ? "menu" : placing ? "placing" : pasting ? "pasting" : attaching ? "attaching" : wiring ? "wiring" : selected ? "selection" : undefined;
  return (
    <div id="context-bar" hidden={!content} data-content={content}
      className="absolute bottom-[94px] left-1/2 z-20 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 flex-wrap items-center justify-center gap-1.5 rounded-[13px] border bg-background px-[7px] py-1.5 shadow-float max-sm:bottom-[84px] max-h-[calc(100%-160px)] group-data-[stacked-controls]/canvas:max-h-[calc(100%-220px)] overflow-y-auto">
      {content === "menu" && <MenuChoices menu={menu!} onChoose={onChoose} onClose={onCloseMenu} />}
      {content === "placing" && <PlacementBar keyboard={keyboardPlacement} />}
      {content === "pasting" && <PasteBar />}
      {content === "attaching" && <AttachBar />}
      {content === "wiring" && <>
        <strong className="max-w-full px-1 text-xs [overflow-wrap:anywhere]">Connect {wiring}</strong>
        <span className="text-xs text-muted-foreground">Choose a matching {direction === "output" ? "input" : "output"} pin, or empty canvas to add a part.</span>
        <Button variant="ghost" className="touch-target text-xs" aria-label="Cancel wire" onClick={() => model.backOut()}>Cancel wire</Button>
      </>}
      {content === "selection" && <SelectionActions />}
    </div>
  );
}
