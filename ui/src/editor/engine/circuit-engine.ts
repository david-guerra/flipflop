import type { AuthoringCircuit, AuthoringWire, ResolvedCircuit, CircuitValue, CircuitValues } from "../../../../engine/types";

/**
 * The settled signals: each primitive component's value by ID, and each value of a split, join or subcircuit pin by
 * `component.pin`. Anything missing is unknown.
 */
export interface Levels {
  signals: Readonly<Record<string, CircuitValue>>;
  pins: Readonly<Record<string, CircuitValue>>;
}

export interface RefreshResult {
  levels: Levels;
  preservedRun: boolean;
}

export type Resolution = Pick<ResolvedCircuit, "definitions" | "rootId">;

/**
 * The Rust engine as the editor uses it. Every call is answered in the order it was made. Rejections carry the
 * engine's reason as the error message, the same rule MCP callers see.
 */
export interface CircuitEngine {
  /**
   * Validates a netlist and replaces the running simulation with a fresh one, using `inputs` as starting values
   * for its INPUT components. An empty netlist stops the simulation. Keeps the running simulation when invalid.
   */
  load(netlist: AuthoringCircuit, inputs: CircuitValues, resolution?: Resolution): Promise<Levels>;
  /** Loads refreshed definitions, preserving the simulation when the compiled graph is equivalent. */
  refresh(netlist: AuthoringCircuit, inputs: CircuitValues, resolution?: Resolution): Promise<RefreshResult>;
  /** Sets aside the current run while the editor opens a subcircuit. */
  suspendRun(): Promise<void>;
  /** Frees the current run and restores the most recently suspended run. */
  resumeRun(): Promise<void>;
  /** Frees runs from the abandoned navigation path. */
  clearSuspendedRuns(): Promise<void>;
  /** For each candidate wire, the engine's reason for rejecting `netlist` with that wire added, or null when valid. */
  checkWires(netlist: AuthoringCircuit, wires: AuthoringWire[], resolution?: Resolution): Promise<(string | null)[]>;
  /** Sets INPUT values on the running simulation and settles it. */
  setInputs(changes: CircuitValues): Promise<Levels>;
  /** Toggles all CLOCK components and settles the running simulation. */
  stepClock(): Promise<Levels>;
  dispose(): void;
}
