import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { busNumbers, sameSignal, type SignalRef } from "../model/signals";
import { BusValueField } from "./bus-value-field";
import { useEditor, useEditorView } from "./editor-context";
import { WorkspaceIcon } from "./workspace-icon";

export function Bits({ value }: { value: string }) {
  return (
    <b className="signal-bits" data-level={value}>
      {value.includes("X") ? [...value].map((bit, lane) => bit === "X"
        ? <span key={lane} className="signal-unknown">X</span> : bit) : value}
    </b>
  );
}

/** A bus value as hexadecimal and decimal numbers, or the bits that are unknown. Nothing for a single bit. */
export function BusNumbers({ value, className }: { value: string; className?: string }) {
  if (value.length < 2 || !/^[01X]+$/.test(value)) return null;
  return <span className={cn("bus-numbers font-sans text-[11px] text-muted-foreground", className)}>{busNumbers(value)}</span>;
}

/** Pins a signal to watch it in Live and History, or unpins it. */
export function PinButton({ signal, name }: { signal: SignalRef; name: string }) {
  const { model } = useEditorView();
  const pinned = useEditor((state) => state.pinned.some((candidate) => sameSignal(candidate, signal)));
  return (
    <Button variant="ghost" size="icon-xs" className="touch-target text-muted-foreground aria-pressed:text-action"
      aria-pressed={pinned} aria-label={`Pin ${name}`} title={pinned ? `Unpin ${name}` : `Pin ${name}`}
      onClick={() => model.togglePinned(signal)}>
      <WorkspaceIcon name="pin" size={14} />
    </Button>
  );
}

export function LiveInput({ id, width, value }: { id: string; width: number; value: string }) {
  const { model } = useEditorView();
  const [editing, setEditing] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const bus = width > 1;
  const unavailable = value === "—";
  return (
    <div className="flex shrink-0 items-center">
      <button ref={button} type="button" disabled={unavailable}
        aria-label={bus ? `Edit ${id}, ${width} bits, ${value}` : `Toggle input ${id}`}
        aria-pressed={bus || unavailable ? undefined : value === "X" ? "mixed" : value === "1"}
        className="flex min-w-0 items-center gap-2 rounded-md border border-border-strong bg-chrome px-2 py-1 enabled:hover:border-action enabled:hover:bg-action-tint touch-target"
        onClick={() => bus ? setEditing(true) : void model.toggleInput(id)}>
        <span className="truncate" title={id}>{id}</span>
        {bus && <small className="shrink-0">{width} bits</small>}
        {!editing && <Bits value={value} />}
      </button>
      {editing && <BusValueField label={`${id}, ${width}-bit value`} value={value}
        onCommit={word => model.setInputValue(id, word)}
        onClose={restore => {
          setEditing(false);
          if (restore) button.current?.focus();
        }} />}
    </div>
  );
}
