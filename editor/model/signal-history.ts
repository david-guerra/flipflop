import type { CircuitValue } from "../../engine/types";
import type { Levels } from "../engine/circuit-engine";

export const HISTORY_LIMIT = 64;

export type ReadingKind = "start" | "clock" | "input";

export interface Reading {
  seq: number;
  kind: ReadingKind;
  step: number;
  label: string;
  levels: Levels;
}

export interface EdgeSample {
  d: CircuitValue;
  step: number;
  kind: ReadingKind;
}

export interface SignalHistory {
  readings: readonly Reading[];
  samples: ReadonlyMap<string, EdgeSample>;
}

export function startHistory(levels: Levels, label = "Start"): SignalHistory {
  return { readings: [{ seq: 0, kind: "start", step: 0, label, levels }], samples: new Map() };
}

export function recordReading(
  history: SignalHistory, levels: Levels, kind: "clock" | "input", label: string,
): SignalHistory {
  const last = history.readings.at(-1)!;
  const step = last.step + (kind === "clock" ? 1 : 0);
  let samples: Map<string, EdgeSample> | undefined;
  for (const [path, bit] of Object.entries(levels.stored)) {
    if (bit === last.levels.stored[path]) continue;
    samples ??= new Map(history.samples);
    samples.set(path, { d: bit, step, kind });
  }
  const readings = [...history.readings.slice(1 - HISTORY_LIMIT), { seq: last.seq + 1, kind, step, label, levels }];
  return { readings, samples: samples ?? history.samples };
}
