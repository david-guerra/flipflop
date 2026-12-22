import { useMemo, useState } from "react";
import type { AuthoringComponent } from "../../../../engine/types";
import { Button } from "@/components/ui/button";
import { findComponent, pinKey, wireKey, type Draft, type PinRef } from "../model/circuit-edits";
import { explanationOf, storedValue } from "../model/explain";
import { pinLocation } from "../model/layout";
import { wireValue, type EditorState, type Selection } from "../model/editor-model";
import { sameSignal, signalName, signalsOf, signalValue, type SignalRef } from "../model/signals";
import { definitionOf, type Definitions } from "../model/subcircuit-pins";
import { useEditor, useEditorView } from "./editor-context";
import { Bits, BusNumbers, PinButton } from "./signal-values";
import { WorkspaceIcon } from "./workspace-icon";

const kinds: Partial<Record<AuthoringComponent["type"], string>> = {
  INPUT: "Input", OUTPUT: "Output", CLOCK: "Clock", DFF: "D flip-flop", LOW: "Constant 0", SPLIT: "Split", JOIN: "Join",
};

/** The selection to inspect: one component or wire, while nothing else is under way. */
const inspected = ({ selection, interaction }: EditorState) =>
  interaction.kind === "idle" && selection?.kind !== "components" ? selection : undefined;

/** What the selected component or wire is, and the signals it offers. */
function describe(selection: Selection | undefined, draft: Draft, definitions: Definitions) {
  if (!selection || selection.kind === "components") return;
  if (selection.kind === "wire") {
    return { title: `${pinKey(selection.wire.from)} → ${wireKey(selection.wire)}`, kind: "Wire",
      wire: selection.wire, part: undefined, signals: [selection.wire.from] };
  }
  const part = findComponent(draft, selection.id);
  if (!part) return;
  const width = "width" in part ? ` · ${part.width} bits` : "";
  const kind = part.type === "SUBCIRCUIT" ? `${definitionOf(part, definitions)?.name ?? "Saved circuit"} · linked` : `${kinds[part.type] ?? part.type}${width}`;
  return { title: part.id, kind, part, wire: undefined, signals: signalsOf(part, definitions) };
}

/** Both tabs follow the same output when the user chooses one on a splitter or linked circuit. */
export function useSignalSelection() {
  const selection = useEditor(inspected);
  const draft = useEditor((state) => state.draft);
  const definitions = useEditor((state) => state.definitions);
  const subject = useMemo(() => describe(selection, draft, definitions), [selection, draft, definitions]);
  const [chosen, choose] = useState<SignalRef>();
  const signal = subject?.signals.find((pin) => sameSignal(pin, chosen)) ?? subject?.signals[0];
  return { subject, signal, choose };
}

/** The live value, bit controls and explanation for the selected component or wire. */
export function SignalInspector({ subject, signal, choose }: ReturnType<typeof useSignalSelection>) {
  const { model, workspace: { camera } } = useEditorView();
  const draft = useEditor((state) => state.draft);
  const definitions = useEditor((state) => state.definitions);
  const levels = useEditor((state) => state.levels);
  const unavailable = useEditor((state) => Boolean(state.simulationProblem || state.simulationError));
  // Topology changes only with the drawing or selection, never with clock playback.
  const connections = useMemo(() => {
    if (!subject) return [];
    if (subject.wire) return [
      { label: "Source", pin: subject.wire.from, local: subject.wire.to, direction: "output" as const },
      { label: "Destination", pin: subject.wire.to, local: subject.wire.from, direction: "input" as const },
    ];
    return draft.netlist.wires.flatMap<{ label: string; pin: PinRef; local: PinRef; direction: "input" | "output" }>((wire) => {
      if (wire.to.component === subject.part?.id)
        return [{ label: "Source", pin: wire.from, local: wire.to, direction: "output" as const }];
      if (wire.from.component === subject.part?.id && sameSignal(wire.from, signal))
        return [{ label: "Destination", pin: wire.to, local: wire.from, direction: "input" as const }];
      return [];
    });
  }, [draft.netlist.wires, subject, signal]);
  if (!subject) return null;
  const read = (target: SignalRef) => unavailable ? "—" : String(signalValue(draft, definitions, levels, target) ?? "—");
  const value = signal ? read(signal) : "—";
  const { part } = subject;
  const explainable = !unavailable && signal && part?.type !== "INPUT" && part?.type !== "CLOCK" && part?.type !== "LOW";

  return (
    <section id="signal-inspector" aria-labelledby="signal-inspector-title" className="border-b px-2.5 py-2.5">
      <h3 id="signal-inspector-title" className="flex items-baseline gap-2 px-1 pb-1">
        <span className="min-w-0 truncate font-mono text-[13px] font-semibold" title={subject.title}>{subject.title}</span>
        {subject.title.toLowerCase() !== subject.kind.toLowerCase() && <span className="max-w-[65%] truncate text-xs font-normal text-muted-foreground" title={subject.kind}>{subject.kind}</span>}
      </h3>
      {subject.signals.length > 1 && (
        <div role="group" aria-label="Outputs" className="grid font-mono text-xs">
          {subject.signals.map((candidate) => (
            <button key={pinKey(candidate)} type="button" aria-pressed={candidate === signal}
              onClick={() => {
                choose(candidate);
                // An open explanation moves to the chosen output.
                if (model.getState().explaining) model.explain(candidate);
              }}
              className="touch-target flex min-h-7 items-center gap-2 rounded-md px-2 text-left hover:bg-accent aria-pressed:bg-action-tint">
              <span className="min-w-0 flex-1 truncate">{candidate.pin}</span><Bits value={read(candidate)} />
            </button>
          ))}
        </div>
      )}
      {signal && (
        <div className="flex min-h-8 items-center gap-2 px-2 font-mono text-xs">
          <span className="min-w-0 flex-1 truncate font-sans text-muted-foreground">
            {subject.signals.length > 1 ? signalName(draft, signal) : "Value"}
          </span>
          <span className="signal-value"><Bits value={value} /></span>
          <PinButton signal={signal} name={signalName(draft, signal)} />
        </div>
      )}
      <BusNumbers value={value} className="block px-2 pb-1" />
      {part?.type === "INPUT" && <BitEditor id={part.id} value={value} />}
      {!unavailable && part?.type === "DFF" && <FlipFlop id={part.id} q={value} />}
      {connections.length > 0 && <div role="group" aria-label="Connections" className="grid gap-1 border-t pt-2 text-xs">
        {connections.map(({ label, pin, local, direction }, index) => <button key={`${label}-${pinKey(pin)}-${index}`} type="button"
          aria-label={`Follow ${label.toLowerCase()} ${pinKey(pin)}`} title={`Select and reveal ${pinKey(pin)} in this drawing`}
          className="touch-target grid gap-0.5 rounded-md px-2 py-1 text-left hover:bg-accent [overflow-wrap:anywhere]"
          onClick={() => {
            model.select({ kind: "component", id: pin.component });
            choose(pin);
            camera.reveal(pinLocation(draft, definitions, pin, direction));
          }}>
          <span className="text-muted-foreground">{label} · {local.pin}</span>
          <span className="font-mono">{pinKey(pin)}</span>
        </button>)}
      </div>}
      {explainable && <Why signal={signal} onToggle={(open) => model.explain(open ? signal : undefined)} />}
    </section>
  );
}

/** Sets each bit of an input to 0, 1, or X, from bit 0 on the right. A single-bit input has one row. */
function BitEditor({ id, value }: { id: string; value: string }) {
  const { model } = useEditorView();
  const unavailable = !/^[01X]+$/.test(value);
  const bits = [...value].map((level, index) => ({ level, bit: value.length - 1 - index }));
  return (
    <div className="grid gap-0.5 pt-1" role="group" aria-label={`${id} bits`}>
      {bits.map(({ level, bit }) => {
        const name = value.length > 1 ? `bit ${bit}` : "";
        return (
          <div key={bit} role="group" aria-label={value.length > 1 ? `Bit ${bit}` : "Live value"}
            className="flex min-h-8 items-center gap-2 px-2 text-xs">
            <span className="flex-1 text-muted-foreground">{value.length > 1 ? `Bit ${bit}` : "Live value"}</span>
            <span className="flex rounded-md border bg-chrome p-0.5 font-mono">
              {(["0", "1", "X"] as const).map((next) => (
                <button key={next} type="button" disabled={unavailable} aria-pressed={level === next}
                  aria-label={`Set ${id}${name && ` ${name}`} to ${next}`} title={`Set ${id}${name && ` ${name}`} to ${next}`}
                  onClick={() => void model.setInputBit(id, bit, next)}
                  className="touch-target h-6 rounded-[5px] sm:min-w-7 px-1.5 font-semibold text-muted-foreground hover:text-foreground
                    aria-pressed:bg-primary aria-pressed:text-primary-foreground disabled:opacity-50">
                  {next}
                </button>
              ))}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** A flip-flop's D, CLK, and Q now, and the D its last rising clock edge stored in Q, even if D has moved on. */
function FlipFlop({ id, q }: { id: string; q: string }) {
  const sample = useEditor((state) => state.history.samples.get(id));
  const wires = useEditor((state) => state.draft.netlist.wires);
  const incoming = useMemo(() => ["d", "clk"].map((pin) => wires.find(({ to }) => to.component === id && to.pin === pin)), [wires, id]);
  const inputs = useEditor((state) => incoming.map((wire) => wire ? String(wireValue(state, wire).value) : "X").join(""));
  const [d, clock] = inputs;
  return (
    <div className="px-2 pt-1 text-xs">
      <dl className="flex gap-3 font-mono">
        {[["D", d], ["CLK", clock], ["Q", q]].map(([name, level]) => (
          <div key={name} className="flex items-center gap-1.5"><dt className="font-sans text-muted-foreground">{name}</dt><dd><Bits value={level} /></dd></div>
        ))}
      </dl>
      <p id="flip-flop-sample" className="pt-1.5 text-muted-foreground">{storedValue(sample, d)}</p>
    </div>
  );
}

/** "Why this value?": the readings that settle the signal, while the canvas dims everything else. */
function Why({ signal, onToggle }: { signal: SignalRef; onToggle(open: boolean): void }) {
  const explanation = useEditor((state) => (sameSignal(state.explaining, signal) ? explanationOf(state) : undefined));
  const open = Boolean(explanation);
  return (
    <div className="pt-1.5">
      <Button variant="ghost" size="sm" className="touch-target w-full justify-between px-2 text-xs aria-expanded:bg-action-tint"
        aria-expanded={open} aria-controls="signal-explanation" onClick={() => onToggle(!open)}>
        Why this value?<WorkspaceIcon name={open ? "chevron" : "next"} size={14} />
      </Button>
      {explanation && (
        <ol id="signal-explanation" aria-label="Why this value" className="grid gap-1.5 px-2 pt-1.5 text-xs">
          {explanation.reasons.map(({ subject, text }, index) => (
            <li key={index} className="border-l-2 border-border-strong pl-2">
              <strong className="block font-mono font-semibold [overflow-wrap:anywhere]">{subject}</strong>
              <span className="text-muted-foreground">{text}</span>
            </li>
          ))}
          {explanation.truncated && <li className="text-muted-foreground">Some intermediate gates are omitted. All signal sources are shown.</li>}
        </ol>
      )}
    </div>
  );
}
