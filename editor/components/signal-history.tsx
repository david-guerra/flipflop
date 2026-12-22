import type { Signal } from "../../engine/types";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { pinKey } from "../model/circuit-edits";
import { canRunClock, hasClock } from "../model/editor-model";
import type { Reading } from "../model/signal-history";
import { signalName, signalsOf, signalValue, signalWidth, type SignalRef } from "../model/signals";
import { useEditor, useEditorView } from "./editor-context";
import { Bits, BusNumbers, PinButton } from "./signal-values";
import { WorkspaceIcon } from "./workspace-icon";

/** The playback paces on offer, as milliseconds between clock steps. */
const CLOCK_PACES_MS = [1000, 500, 250, 100];

/** The timing view's width in its own units, shared out among the readings it shows. */
const PLOT_WIDTH = 240;

/**
 * The signals the History tab follows: the clocks, the pinned signals, the selected one, and the outputs. A circuit
 * without a clock adds its inputs, whose changes drive it.
 */
function useFollowedSignals(selected: SignalRef | undefined): SignalRef[] {
  const netlist = useEditor((state) => state.draft.netlist);
  const definitions = useEditor((state) => state.definitions);
  const pinned = useEditor((state) => state.pinned);
  return useMemo(() => {
    const signals = new Map<string, SignalRef>();
    const add = (signal: SignalRef | undefined) => {
      if (signal && !signals.has(pinKey(signal))) signals.set(pinKey(signal), signal);
    };
    const ofType = (type: string) => netlist.components.filter((part) => part.type === type);
    const clocks = ofType("CLOCK");
    for (const part of clocks) add(signalsOf(part, definitions)[0]);
    pinned.forEach(add);
    add(selected);
    for (const output of ofType("OUTPUT")) add(signalsOf(output, definitions)[0]);
    if (!clocks.length) for (const input of ofType("INPUT")) add(signalsOf(input, definitions)[0]);
    return [...signals.values()];
  }, [netlist, definitions, pinned, selected]);
}

/** A reading's name: "Start", "Reset", the step with the clock's edge, or the input change. */
function readingTitle({ kind, step, label }: Reading, edge: string) {
  return kind === "clock" ? `Step ${step}${edge}` : label;
}

/** A signal's values over the readings shown, drawn as a timing diagram. Each column is one reading. */
function Wave({ values, slots, cursor }: { values: string[]; slots: number; cursor: number }) {
  const column = PLOT_WIDTH / slots;
  let line = "";
  let previous: number | undefined;
  const marks: ReactNode[] = [];
  values.forEach((value, index) => {
    const x = index * column;
    if (value.length > 1) {
      marks.push(
        <path key={`bus${index}`} className={value.includes("X") ? "wave-bus wave-unknown" : "wave-bus"}
          d={`M${x + 1} 14l3 -9h${column - 8}l3 9-3 9h-${column - 8}z`} />,
        <text key={`text${index}`} x={x + column / 2} y="17.5">{value}</text>,
      );
      previous = undefined;
    } else if (value === "X") {
      marks.push(
        <path key={`x${index}`} className="wave-unknown" d={`M${x} 14h${column}`} />,
        <text key={`text${index}`} x={x + column / 2} y="10">X</text>,
      );
      previous = undefined;
    } else {
      const y = value === "1" ? 5 : 23;
      line += `M${x} ${previous ?? y}V${y}h${column}`;
      previous = y;
    }
  });
  return (
    <svg viewBox={`0 0 ${PLOT_WIDTH} 28`} className="wave" aria-hidden="true">
      {slots > 1 && <rect className="wave-cursor" x={cursor * column} y="0" width={column} height="28" />}
      <path className="wave-line" d={line} />
      {marks}
    </svg>
  );
}

/** Play, Pause, Step, and the playback pace, for a circuit with a clock. */
function ClockPlayback() {
  const { model } = useEditorView();
  const playing = useEditor((state) => state.playing);
  const canClock = useEditor(canRunClock);
  const interval = useEditor((state) => state.clockInterval);
  return (
    <div role="group" aria-label="Clock playback" className="flex flex-wrap items-center gap-1 px-2.5 py-2">
      <Button variant={playing ? "default" : "ghost"} size="sm" className="touch-target h-7 px-2 text-xs" disabled={!canClock}
        onClick={() => model.toggleClockPlayback()}>
        <WorkspaceIcon name={playing ? "pause" : "play"} size={15} />{playing ? "Pause" : "Play"}
      </Button>
      <Button variant="ghost" size="sm" className="touch-target h-7 px-2 text-xs" disabled={!canClock || playing}
        title={playing ? "Pause to step the clock" : "Step clock"} onClick={() => void model.stepClock()}>
        <WorkspaceIcon name="step" size={15} />Step
      </Button>
      <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
        Speed
        <select aria-label="Clock speed" value={interval} onChange={(event) => model.setClockInterval(Number(event.currentTarget.value))}
          className="touch-target h-7 rounded-md border border-input bg-background px-1 text-xs text-foreground">
          {CLOCK_PACES_MS.map((pace) => <option key={pace} value={pace}>{1000 / pace} {pace === 1000 ? "step" : "steps"}/s</option>)}
        </select>
      </label>
    </div>
  );
}

/**
 * The History tab: the settled readings of the current run as a timing view of the followed signals. Choosing an
 * earlier reading shows its values here while the canvas stays live. Playing the clock returns to the latest.
 */
export function HistoryTab({ selected }: { selected?: SignalRef }) {
  const { model } = useEditorView();
  const history = useEditor((state) => state.history);
  const draft = useEditor((state) => state.draft);
  const definitions = useEditor((state) => state.definitions);
  const clocked = useEditor(hasClock);
  const signals = useFollowedSignals(selected);
  const [reviewed, setReviewed] = useState<number>();
  useEffect(() => {
    setReviewed(undefined);
  }, [history]);

  const { readings } = history;
  const last = readings.length - 1;
  const index = Math.min(reviewed ?? last, last);
  const reading = readings[index];
  const widest = Math.max(1, ...signals.map((signal) => signalWidth(draft, definitions, signal) ?? 1));
  const slots = Math.min(readings.length, widest > 1 ? Math.max(3, Math.floor(PLOT_WIDTH / (6 * widest + 14))) : 12);
  const start = Math.max(0, Math.min(index - Math.floor(slots / 2), readings.length - slots));
  const shown = readings.slice(start, start + slots);
  const clock = draft.netlist.components.find(({ type }) => type === "CLOCK")?.id;
  const edgeOf = ({ kind, levels }: Reading) => kind !== "clock" || clock === undefined ? ""
    : { 1: " ↑", 0: " ↓", X: "" }[levels.signals[clock] as Signal];
  const read = (signal: SignalRef, at: Reading) => String(signalValue(draft, definitions, at.levels, signal) ?? "X");

  function review(next: number) {
    const target = Math.max(0, Math.min(last, next));
    if (target === last) setReviewed(undefined);
    else {
      model.pauseClock();
      setReviewed(target);
    }
  }

  return (
    <div className="grid grid-cols-1">
      {clocked && <ClockPlayback />}
      <section className="border-y px-2.5 py-2" aria-label="Reading">
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="icon-xs" className="touch-target" aria-label="Previous reading" title="Previous reading"
            disabled={index === 0} onClick={() => review(index - 1)}>
            <WorkspaceIcon name="back" size={15} />
          </Button>
          <strong id="history-reading" aria-live="polite" className="min-w-0 [overflow-wrap:anywhere] px-1 text-[13px] font-semibold">
            {readingTitle(reading, edgeOf(reading))}
          </strong>
          <Button variant="ghost" size="icon-xs" className="touch-target" aria-label="Next reading" title="Next reading"
            disabled={index === last} onClick={() => review(index + 1)}>
            <WorkspaceIcon name="next" size={15} />
          </Button>
          <span className="flex-1" />
          {index < last
            ? <Button variant="outline" size="sm" className="touch-target h-7 px-2 text-xs" onClick={() => review(last)}>Latest</Button>
            : <span className="px-2 text-xs text-muted-foreground">Latest</span>}
        </div>
        <input type="range" aria-label="Review reading" min={0} max={last} value={index} disabled={last === 0}
          onChange={(event) => review(Number(event.currentTarget.value))} className="touch-target mt-1 w-full accent-[var(--action)]" />
        {index < last && <p id="history-review-note" className="text-xs text-muted-foreground">Earlier reading. The canvas shows the latest.</p>}
      </section>
      {signals.length > 0 && (<div className="grid gap-1 px-2.5 py-2">
        <dl id="signal-history" aria-label="Signal history" className="grid gap-1">
          {signals.map((signal) => {
            const name = signalName(draft, signal);
            const value = read(signal, reading);
            return (
              <div key={pinKey(signal)} className="grid">
                <div className="flex min-h-7 items-center gap-2 px-1 font-mono text-xs">
                  <dt className="min-w-0 flex-1 truncate">{name}</dt>
                  <dd className="signal-value"><Bits value={value} /></dd>
                  <dd><PinButton signal={signal} name={name} /></dd>
                </div>
                <dd className="px-1"><BusNumbers value={value} /></dd>
                <dd className="cursor-pointer px-1" onClick={(event) => {
                  const { left, width } = event.currentTarget.getBoundingClientRect();
                  review(start + Math.min(slots - 1, Math.floor(((event.clientX - left) / width) * slots)));
                }}>
                  <Wave values={shown.map((at) => read(signal, at))} slots={slots} cursor={index - start} />
                </dd>
              </div>
            );
          })}
        </dl>
        <div aria-hidden="true" className="grid px-1 font-mono text-[10px] text-muted-foreground"
            style={{ gridTemplateColumns: `repeat(${slots}, minmax(0, 1fr))` }}>
            {shown.map((at) => (
              <span key={at.seq} className={at === reading ? "text-center font-semibold text-foreground" : "text-center"}>
                {at.kind === "clock" ? at.step : at.kind === "start" ? (slots > 1 ? "S" : "Start") : clocked ? "·" : at.seq}
              </span>
            ))}
        </div>
      </div>)}
      <p className="px-3.5 pb-3 text-xs text-muted-foreground">
        {!signals.length ? "Pin a signal to see its history."
          : last === 0 ? (clocked ? "Step or play the clock to begin." : "Change an input to begin.")
          : clocked ? "↑ rising edge, ↓ falling edge, · input change. Each column is one settled reading."
          : "Each column is one settled reading."}
      </p>
    </div>
  );
}
