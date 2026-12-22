import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SimulationControls } from "./canvas-tools";
import { useEditor, useEditorView } from "./editor-context";
import { MOD_KEY } from "./keys";
import { draftName } from "../workspace/use-workspace-navigation";
import { CircuitBreadcrumbs, SubcircuitNavigation } from "./subcircuit-navigation";
import { WorkspaceDialog } from "./workspace-dialog";
import { WorkspaceIcon } from "./workspace-icon";

const button = "h-8 gap-1.5 px-2 text-xs has-[>svg]:px-2 max-sm:h-11 aria-expanded:bg-accent";
const iconButton = `${button} w-8 max-sm:w-11 shrink-0`;
const menuButton = "h-auto min-h-9 w-full justify-start gap-2.5 whitespace-normal px-2.5 py-2 text-left text-[13px] font-normal max-sm:min-h-11";
const hint = (key: string) => <kbd aria-hidden="true" className="ml-auto font-sans text-xs text-muted-foreground">{key}</kbd>;
const rule = <span aria-hidden="true" className="mx-1 h-5 w-px shrink-0 bg-border" />;

/** Circuit actions stay together in the title menu; simulation and Signals keep their own positions. */
export function TopBar({ simulation, signalsOpen, onToggleSignals, onOpenSaved, onShortcuts }: {
  simulation: boolean; signalsOpen: boolean; onToggleSignals(): void; onOpenSaved(): void; onShortcuts(): void;
}) {
  const { model, workspace: { active, companion, placement, saved, isActiveDirty } } = useEditorView();
  const path = useRef<HTMLDialogElement>(null);
  const usage = useRef<HTMLDialogElement>(null);
  const canUndo = useEditor((state) => state.canUndo);
  const canRedo = useEditor((state) => state.canRedo);
  const components = useEditor((state) => state.draft.netlist.components);
  const dirty = useSyncExternalStore(model.subscribe, isActiveDirty);
  const status = active.conflict ? "Save conflict" : dirty ? "Unsaved changes" : saved ? "Saved" : "Unsaved draft";
  const name = draftName(active);
  return (
    <WorkspaceDialog>{(actions) => (<>
      <header className="flex h-[54px] items-center gap-1 border-b bg-background px-3 max-sm:h-[52px] max-sm:gap-0 max-sm:px-1">
        <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg text-action max-sm:hidden">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7"><path d="M7 5h5a7 7 0 0 1 0 14H7zM2 9h5m-5 6h5m12-3h3" /></svg>
        </span>
        <CircuitBreadcrumbs path={path} />
        {placement && <span className="max-w-32 truncate rounded bg-accent px-1.5 py-0.5 text-xs font-medium max-lg:hidden"
          title={placement}>{placement}</span>}
        <h1 className="sr-only">{name}</h1>
        <CircuitMenu name={name} dirty={dirty}>
          {placement && <Button variant="ghost" className={menuButton} aria-haspopup="dialog"
            onClick={() => path.current?.showModal()}><WorkspaceIcon name="back" />Circuit path</Button>}
          {Boolean(active.placements?.length) && <Button variant="ghost" className={menuButton} aria-haspopup="dialog"
            onClick={() => usage.current?.showModal()}><WorkspaceIcon name="link" />Used by…</Button>}
          <Button variant="ghost" className={menuButton} disabled={actions.busy} onClick={actions.newCircuit}><WorkspaceIcon name="add" size={16} />New circuit</Button>
          <Button variant="ghost" className={menuButton} disabled={actions.busy} onClick={actions.save}><WorkspaceIcon name="save" size={16} />Save circuit{hint(`${MOD_KEY} S`)}</Button>
          <Button variant="ghost" className={menuButton} disabled={actions.busy} onClick={actions.copy}><WorkspaceIcon name="chip" size={16} />Save a copy</Button>
          <Button variant="ghost" className={menuButton} disabled={actions.busy} onClick={onOpenSaved}><WorkspaceIcon name="books" size={16} />Open saved circuit{hint("/")}</Button>
          <Button variant="ghost" className={menuButton} onClick={onShortcuts}><WorkspaceIcon name="help" size={16} />Editing shortcuts{hint("?")}</Button>
          <div className="my-1 border-t" />
          <Button variant="ghost" id="workspace-toggle" className={menuButton} disabled={actions.busy} onClick={actions.show}><WorkspaceIcon name="library" size={16} />Circuit workspace</Button>
          {dirty && <Button variant="ghost" className={menuButton} disabled={actions.busy} onClick={actions.discard}><WorkspaceIcon name="trash" size={16} />Discard draft</Button>}
          <a href="./index.html" className="flex min-h-9 items-center gap-2.5 rounded-md px-2.5 py-2 text-[13px] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring max-sm:min-h-11"><WorkspaceIcon name="link" size={16} />Setup</a>
          {companion && components.some(({ type }) => type === "SUBCIRCUIT") && <Button variant="ghost" className={menuButton} id="refresh-subcircuits"
            disabled={actions.busy} title="Load the latest saved subcircuit definitions"
            onClick={() => void model.refreshSubcircuits(companion.resolveSubcircuits, saved?.id)}><WorkspaceIcon name="refresh" size={16} />Refresh subcircuits</Button>}
        </CircuitMenu>
        {/* The save state is read out here. Only a conflict shows on screen; a dirty draft shows as the dot by the name. */}
        <p role="status" className={active.conflict ? "min-w-0 truncate px-1 text-xs font-semibold text-[var(--error-text)]" : "sr-only"}>{status}</p>
        <Button variant="ghost" className={iconButton} aria-label="New circuit" title="New circuit" disabled={actions.busy} onClick={actions.newCircuit}>
          <WorkspaceIcon name="add" />
        </Button>
        {rule}
        <nav className="flex shrink-0 items-center gap-0.5 max-sm:gap-0" aria-label="Editor">
          <Button variant="ghost" className={iconButton} disabled={!canUndo || actions.busy} aria-label="Undo" aria-keyshortcuts="Control+Z Meta+Z" title={`Undo (${MOD_KEY}+Z)`} onClick={() => void model.undo()}><WorkspaceIcon name="undo" /></Button>
          <Button variant="ghost" className={iconButton} disabled={!canRedo || actions.busy} aria-label="Redo" aria-keyshortcuts="Shift+Control+Z Shift+Meta+Z" title={`Redo (Shift+${MOD_KEY}+Z)`} onClick={() => void model.redo()}><WorkspaceIcon name="redo" /></Button>
        </nav>
        {dirty && <Button className={`${button} shrink-0 max-sm:w-11 max-sm:px-0`} aria-label="Save circuit" aria-keyshortcuts="Control+S Meta+S" title={`Save circuit (${MOD_KEY}+S)`} disabled={actions.busy} onClick={actions.save}>
          <WorkspaceIcon name="save" /><span className="max-sm:sr-only">Save</span>
        </Button>}
        <div className="min-w-0 flex-1" />
        {simulation && <SimulationControls className="shrink-0 border-r pr-2" />}
        <Button variant="ghost" className={`${button} shrink-0 max-lg:w-8 max-sm:w-11 aria-pressed:bg-action-tint aria-pressed:text-action`} id="signals-toggle" aria-label="Signals" aria-pressed={signalsOpen} aria-controls="signals" title="Signals" onClick={onToggleSignals}><WorkspaceIcon name="signals" /><span className="max-lg:sr-only">Signals</span></Button>
      </header>
      <SubcircuitNavigation path={path} usage={usage} />
    </>)}</WorkspaceDialog>
  );
}

function CircuitMenu({ name, dirty, children }: { name: string; dirty: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  return <div ref={root} className="relative min-w-0 shrink" onBlur={(event) => {
    // Some browsers blur buttons before an inside pointer click without focusing its target.
    // Outside pointer presses already dismiss the menu; only a known focus destination proves departure.
    if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
  }} onKeyDown={(event) => {
    if (event.key === "Escape" && open) { event.stopPropagation(); close(); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => {
        const items = Array.from(root.current?.querySelectorAll<HTMLElement>("#circuit-menu button:not(:disabled), #circuit-menu a") ?? []);
        const index = items.indexOf(document.activeElement as HTMLElement);
        const down = event.key === "ArrowDown";
        const next = index < 0 ? (down ? 0 : items.length - 1)
          : (index + (down ? 1 : -1) + items.length) % items.length;
        items[next]?.focus();
      });
    }
  }}>
    <Button ref={trigger} variant="ghost" aria-label={name} title={name} aria-expanded={open} aria-controls="circuit-menu"
      className="h-11 max-w-full min-w-0 justify-start gap-1.5 px-2 text-left text-sm font-semibold tracking-tight" onClick={(event) => { event.currentTarget.focus(); setOpen(!open); }}>
      <span className="truncate">{name}{dirty && <span aria-hidden="true"> •</span>}</span><WorkspaceIcon name="chevron" size={14} />
    </Button>
    {open && <div id="circuit-menu" aria-label="Circuit actions" className="absolute top-full left-0 z-50 max-sm:fixed max-sm:top-[52px] max-sm:left-2 grid max-h-[calc(100dvh-64px)] w-60 max-w-[calc(100vw-16px)] overflow-auto rounded-lg border bg-popover p-1 shadow-float"
      onClick={(event) => {
        // Return focus before the action opens a dialog so native modal focus restoration finds the title.
        if ((event.target as Element).closest("button,a")) close();
      }} onClickCapture={(event) => {
        if ((event.target as Element).closest("button,a")) trigger.current?.focus();
      }}>{children}</div>}
  </div>;
}
