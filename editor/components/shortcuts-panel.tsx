import { Fragment, useEffect, useRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { MOD_KEY } from "./keys";
import { WorkspaceIcon } from "./workspace-icon";

const keys = (...names: string[]) => names.map((name, index) => <Fragment key={name}>{index > 0 && " "}<Kbd>{name}</Kbd></Fragment>);

/** What each shortcut does and how to reach it. Every entry works in the editor today. */
const shortcuts: [string, ReactNode][] = [
  ["Select several", <>Drag a box or <Kbd>Shift</Kbd>-click</>],
  ["Select on touch", "Hold, then drag a box"],
  ["Select all", keys(MOD_KEY, "A")],
  ["Move the selection", <>{keys("Arrows")} · <Kbd>Shift</Kbd> for larger steps</>],
  ["Copy, cut, paste", <>{keys(MOD_KEY, "C")} · {keys(MOD_KEY, "X")} · {keys(MOD_KEY, "V")}</>],
  ["Duplicate", keys(MOD_KEY, "D")],
  ["Place another", <><Kbd>Shift</Kbd>-click while placing</>],
  ["Place what waits in view", keys("Enter")],
  ["Delete the selection", keys("Delete")],
  ["Ignore alignment guides", <><Kbd>Alt</Kbd> + drag</>],
  ["Start a branch", "Drag from a wire"],
  ["Reconnect a wire", "Drag its input end, or select it and drag its output end"],
  ["Add a part on a wire's end", "Release the wire on empty canvas"],
  ["Fit all / selection", <><Kbd>F</Kbd> / <Kbd>Shift</Kbd> <Kbd>F</Kbd></>],
  ["Hand tool", <><Kbd>H</Kbd> · <Kbd>Esc</Kbd> or <Kbd>V</Kbd> to exit</>],
  ["Pan", <><Kbd>Space</Kbd> + drag or middle mouse</>],
  ["Pan and zoom on touch", "Drag empty canvas · pinch"],
  ["Add a component at the pointer", "Double-click the canvas"],
  ["Find a component", keys("A")],
  ["Find a saved circuit", keys("/")],
  ["Select, toggle or wire what has focus", <><Kbd>Enter</Kbd> or <Kbd>Space</Kbd></>],
  ["Toggle the selected input", keys("T")],
  ["Rename the selected component", keys("F2")],
  ["Open the selected subcircuit's circuit", keys("O")],
  ["Step clock · play or pause · reset", <><Kbd>C</Kbd> · <Kbd>P</Kbd> · <Kbd>R</Kbd></>],
  ["Save circuit", keys(MOD_KEY, "S")],
  ["Undo / redo", <>{keys(MOD_KEY, "Z")} / {keys("Shift", MOD_KEY, "Z")}</>],
  ["Cancel or clear the selection", keys("Esc")],
  ["Show these shortcuts", keys("?")],
];

/** How the canvas draws each signal level: heavy for 1, thin for 0, dashed for X. */
const levels = [["1", "1 High"], ["0", "0 Low"], ["X", "X Unknown"]] as const;

function ShortcutList() {
  return (
    <dl className="m-0 grid gap-1.5">
      {shortcuts.map(([task, how]) => (
        <div key={task} className="flex items-baseline justify-between gap-4 text-xs">
          <dt>{task}</dt>
          <dd className="m-0 text-right text-muted-foreground">{how}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The editing shortcuts in a dialog. Esc, Close, or a press outside it closes it. */
export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (open && !element?.open) element?.showModal();
    else if (!open && element?.open) element.close();
  }, [open]);
  return (
    <dialog
      id="shortcuts" ref={dialog} aria-labelledby="shortcuts-title" onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-lg border bg-background p-0 text-foreground shadow-float backdrop:bg-black/40"
    >
      <div className="p-5">
        <div className="mb-3 flex items-center justify-between gap-4">
          <h2 id="shortcuts-title" className="text-sm font-semibold">Editing shortcuts</h2>
          <Button variant="ghost" size="icon-sm" className="touch-target" aria-label="Close" title="Close (Esc)"
            onClick={() => dialog.current?.close()}>
            <WorkspaceIcon name="close" size={16} />
          </Button>
        </div>
        <ShortcutList />
        <h3 className="mt-4 mb-2 text-xs font-semibold">Signal levels</h3>
        <div className="legend flex flex-wrap gap-3.5 text-[11px] leading-none font-medium" aria-label="Signal legend">
          {levels.map(([level, label]) => (
            <span key={level} data-level={level} className="inline-flex items-center gap-1.5 text-foreground">
              <svg viewBox="0 0 24 8" className="h-2 w-6" aria-hidden="true"><path d="M1 4H23" /></svg>
              {label}
            </span>
          ))}
        </div>
      </div>
    </dialog>
  );
}
