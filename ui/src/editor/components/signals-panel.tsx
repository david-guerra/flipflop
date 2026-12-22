import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { Button } from "@/components/ui/button";
import { pinKey } from "../model/circuit-edits";
import { componentValue } from "../model/editor-model";
import { signalName, signalValue } from "../model/signals";
import { useEditor, useEditorView } from "./editor-context";
import { HistoryTab } from "./signal-history";
import { SignalInspector, useSignalSelection } from "./signal-inspector";
import { Bits, BusNumbers, LiveInput, PinButton } from "./signal-values";
import { WorkspaceIcon } from "./workspace-icon";

type SignalsTab = "live" | "history";

/** The signals the user pinned, with their live values. */
function PinnedSignals({ unavailable }: { unavailable: boolean }) {
  const pinned = useEditor((state) => state.pinned);
  const draft = useEditor((state) => state.draft);
  const definitions = useEditor((state) => state.definitions);
  const levels = useEditor((state) => state.levels);
  if (!pinned.length) return null;
  return (
    <section className="border-b px-2.5 py-2.5">
      <h3 className="px-1 pb-1 text-xs font-semibold text-muted-foreground">Pinned</h3>
      <dl id="signal-pinned" aria-label="Pinned" className="grid grid-cols-1 font-mono text-xs">
        {pinned.map((signal) => {
          const name = signalName(draft, signal);
          const value = unavailable ? "—" : String(signalValue(draft, definitions, levels, signal) ?? "X");
          return (
            <div key={pinKey(signal)} className="flex min-h-8 flex-wrap items-center gap-x-2 px-2">
              <dt className="min-w-0 flex-1 truncate">{name}</dt>
              <dd className="signal-value"><Bits value={value} /></dd>
              <dd><PinButton signal={signal} name={name} /></dd>
              <dd className="basis-full"><BusNumbers value={value} /></dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

/** The Live tab: the selected component or wire, the pinned signals, every input to set, and every output to read. */
function LiveSignals({ unavailable }: { unavailable: boolean }) {
  const { workspace: { active } } = useEditorView();
  const netlist = useEditor((state) => state.draft.netlist);
  const levels = useEditor((state) => state.levels);
  const { inputs, outputs } = useMemo(() => {
    const ports = netlist.components.map((part) => ({ part, width: "width" in part ? part.width : 1 }));
    return { inputs: ports.filter(({ part }) => part.type === "INPUT"), outputs: ports.filter(({ part }) => part.type === "OUTPUT") };
  }, [netlist.components]);
  const read = ({ part }: typeof inputs[number]) => unavailable ? "—" : String(componentValue(levels, part));

  return (<>
    <PinnedSignals unavailable={unavailable} />
    {inputs.length > 0 && (
      <section className="border-b px-2.5 py-2.5">
        <h3 className="px-1 pb-1 text-xs font-semibold text-muted-foreground">Inputs</h3>
        <div id="signal-inputs" role="group" aria-label="Inputs" className="grid grid-cols-1 font-mono text-xs">
          {inputs.map((port) => (
            <div key={`${port.part.id}-${port.width}-${unavailable}`} className="flex flex-wrap items-center [&>div]:min-w-0 [&>div]:flex-1 [&>div>button]:w-full [&>div>button]:justify-between">
              <LiveInput id={port.part.id} width={port.width} value={read(port)} />
              <PinButton signal={{ component: port.part.id, pin: "out" }} name={port.part.id} />
              {port.width > 1 && <BusNumbers value={read(port)} className="basis-full px-2 pb-1" />}
            </div>
          ))}
        </div>
      </section>
    )}
    {outputs.length > 0 && (
      <section className="border-b px-2.5 py-2.5">
        <h3 className="px-1 pb-1 text-xs font-semibold text-muted-foreground">Outputs</h3>
        <dl id="signal-outputs" aria-label="Outputs" className="grid grid-cols-1 font-mono text-xs">
          {outputs.map((port) => (
            <div key={port.part.id} className="flex min-h-8 flex-wrap items-center gap-x-2 px-2">
              <dt className="min-w-0 flex-1 truncate">{port.part.id}</dt>
              {port.width > 1 && <dd className="font-sans text-[11px] text-muted-foreground">{port.width} bits</dd>}
              <dd className="signal-value"><Bits value={read(port)} /></dd>
              <dd><PinButton signal={{ component: port.part.id, pin: "in" }} name={port.part.id} /></dd>
              {port.width > 1 && <dd className="basis-full"><BusNumbers value={read(port)} /></dd>}
            </div>
          ))}
        </dl>
      </section>
    )}
    <p className="px-3.5 py-3 text-xs text-muted-foreground empty:hidden">
      {!inputs.length && !outputs.length ? "Add an input or output to see its live value here."
        : netlist === active.exampleNetlist && !unavailable && "Turn on A and B. Watch Sum and Carry."}
    </p>
  </>);
}

/**
 * The Signals side panel. Live lists every input to set and every output to read, with the selection and the pinned
 * signals, while the canvas keeps showing the same values on the circuit. History shows the settled readings of the
 * run as a timing view. It opens from the header and sits beside the canvas, or over it on a phone, where it scrolls
 * rather than cover the room the circuit needs above it.
 */
export function SignalsPanel({ open, overlay, onClose, tab, onTab: setTab }: { open: boolean; overlay: boolean; onClose(returnFocus: boolean): void; tab: SignalsTab; onTab(tab: SignalsTab): void }) {
  const { model } = useEditorView();
  const unavailable = useEditor((state) => Boolean(state.simulationProblem || state.simulationError));
  const panel = useRef<HTMLElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const inspection = useSignalSelection();
  // An explanation shows in Live, so closing the panel or leaving Live closes it and the canvas stops fading.
  const showingLive = open && tab === "live";
  useLayoutEffect(() => {
    if (showingLive) panel.current?.scrollTo({ top: 0 });
  }, [showingLive, inspection.subject]);
  useEffect(() => {
    if (!showingLive) model.explain(undefined);
  }, [model, showingLive]);

  function moveTab(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next: SignalsTab = event.key === "Home" ? "live" : event.key === "End" ? "history" : tab === "live" ? "history" : "live";
    setTab(next);
    tabs.current?.querySelector<HTMLButtonElement>(`#signals-tab-${next}`)?.focus();
  }

  const tabButton = (id: SignalsTab, label: string) => (
    <button type="button" role="tab" id={`signals-tab-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
      aria-controls={`signals-${id}`} onClick={() => setTab(id)}
      className="h-7 rounded-md px-2.5 text-xs font-medium whitespace-nowrap text-muted-foreground outline-none aria-selected:bg-background
        aria-selected:text-foreground aria-selected:shadow-xs focus-visible:outline-2 focus-visible:outline-ring max-sm:h-11 max-sm:min-w-11">
      {label}
    </button>
  );

  return (<>
    {open && overlay && <div aria-hidden="true" className="absolute inset-0 z-30 bg-black/10" onClick={() => onClose(false)} />}
    {/* The panel scrolls as one region, so it takes focus to scroll from the keyboard. */}
    <aside ref={panel} id="signals" aria-labelledby="signals-title" hidden={!open} tabIndex={0}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose(true);
      }}
      className={overlay
        ? "absolute inset-x-2 bottom-2 z-40 flex max-h-[55%] scroll-pt-14 flex-col overflow-y-auto rounded-xl border bg-background shadow-float outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
        : "flex w-[246px] shrink-0 flex-col overflow-y-auto border-l bg-background outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"}>
      <div className="sticky top-0 z-10 flex shrink-0 items-center gap-2 border-b bg-background py-1.5 pr-1.5 pl-3.5">
        <h2 id="signals-title" className="text-[15px] font-semibold tracking-tight">Signals</h2>
        <div ref={tabs} role="tablist" aria-label="Signals view" className="mr-auto flex gap-0.5 rounded-lg bg-accent p-0.5" onKeyDown={moveTab}>
          {tabButton("live", "Live")}
          {tabButton("history", "History")}
        </div>
        <Button variant="ghost" size="icon-sm" className="touch-target" aria-label="Close Signals" title="Close Signals"
          onClick={() => onClose(true)}>
          <WorkspaceIcon name="close" size={16} />
        </Button>
      </div>
      {unavailable && <p className="report-error border-b px-3.5 py-2 text-xs font-medium">Simulation unavailable</p>}
      <div id="signals-live" role="tabpanel" aria-labelledby="signals-tab-live" hidden={tab !== "live"}>
        {showingLive && <SignalInspector {...inspection} />}
        {tab === "live" && <LiveSignals unavailable={unavailable} />}
      </div>
      <div id="signals-history" role="tabpanel" aria-labelledby="signals-tab-history" hidden={tab !== "history"}>
        {tab === "history" && open && !unavailable && <HistoryTab selected={inspection.signal} />}
      </div>
    </aside>
  </>);
}
