import type { AuthoringCircuit, AuthoringWire, CircuitValue, CircuitValues, Resolution, Signals } from "../../engine/types";

export interface Levels {
  signals: Readonly<Record<string, CircuitValue>>;
  pins: Readonly<Record<string, CircuitValue>>;
  stored: Readonly<Signals>;
}

export interface RefreshResult {
  levels: Levels;
  preservedRun: boolean;
}

export interface CircuitEngine {
  load(netlist: AuthoringCircuit, inputs: CircuitValues, resolution?: Resolution, stored?: Signals): Promise<Levels>;
  refresh(netlist: AuthoringCircuit, inputs: CircuitValues, resolution?: Resolution): Promise<RefreshResult>;
  suspendRun(): Promise<void>;
  resumeRun(): Promise<void>;
  clearSuspendedRuns(): Promise<void>;
  checkWires(netlist: AuthoringCircuit, wires: AuthoringWire[], resolution?: Resolution): Promise<(string | null)[]>;
  setInputs(changes: CircuitValues): Promise<Levels>;
  stepClock(): Promise<Levels>;
  dispose(): void;
}
