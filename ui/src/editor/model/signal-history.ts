import type { Signal } from "../../../../engine/types";
import type { AuthoringCircuit, CircuitValue } from "../../../../engine/types";
import type { Levels } from "../engine/circuit-engine";

/** How many settled readings the history keeps. Older readings drop out as new ones arrive. */
export const HISTORY_LIMIT = 64;

/** What settled the circuit: the start or reset of the run, a clock step, or an input change. */
export type ReadingKind = "start" | "clock" | "input";

/** The circuit's signal levels after one settled action. */
export interface Reading {
  /** Numbers readings from the start of the run, so a reading keeps its number as older ones drop out. */
  seq: number;
  kind: ReadingKind;
  /** Clock steps since the run started, including this one. */
  step: number;
  /** "Start", "Reset", or the input change, such as "A = 1". A clock step is named by its step instead. */
  label: string;
  levels: Levels;
}

/** What D was at the rising edge that last changed Q. */
export interface EdgeSample {
  d: CircuitValue;
  step: number;
  kind: ReadingKind;
}

/** The settled readings of the current run, oldest first, and the sample that last changed each flip-flop. */
export interface SignalHistory {
  readings: readonly Reading[];
  samples: ReadonlyMap<string, EdgeSample>;
}

/** A history that starts a run, with its first settled reading. */
export function startHistory(levels: Levels, label = "Start"): SignalHistory {
  return { readings: [{ seq: 0, kind: "start", step: 0, label, levels }], samples: new Map() };
}

/**
 * Only a rising edge can change Q during a run. The new Q is the D sampled on that edge, even if D has already
 * moved on or a derived clock pulse has ended by the time the simulator settles.
 */
export function recordReading(
  history: SignalHistory, netlist: AuthoringCircuit, levels: Levels, kind: "clock" | "input", label: string,
): SignalHistory {
  const last = history.readings.at(-1)!;
  const step = last.step + (kind === "clock" ? 1 : 0);
  let samples: Map<string, EdgeSample> | undefined;
  netlist.components.forEach(({ id, type }) => {
    if (type !== "DFF" || levels.signals[id] === last.levels.signals[id]) return;
    samples ??= new Map(history.samples);
    samples.set(id, { d: levels.signals[id] as Signal, step, kind });
  });
  const readings = [...history.readings.slice(1 - HISTORY_LIMIT), { seq: last.seq + 1, kind, step, label, levels }];
  return { readings, samples: samples ?? history.samples };
}
