import type { AuthoredSnapshot, AuthoringCircuit, AuthoringComponent, CircuitValues, Resolution } from "../../../../engine/types";
import { checkWireCandidates, createSimulator } from "../../../../engine/simulator";
import type { CircuitEngine, Levels, RefreshResult } from "./circuit-engine";

type SimulatorHandle = ReturnType<typeof createSimulator>;

/** The engine's answers, computed synchronously. The worker and the in-page engine both serve these. */
export type EngineCore = { [K in keyof Omit<CircuitEngine, "dispose">]: (...args: Parameters<CircuitEngine[K]>) =>
  Awaited<ReturnType<CircuitEngine[K]>> } & { dispose(): void };

/** The engine's reason for an error, as the editor shows it. */
export function reasonOf(error: unknown) {
  // Engine messages number wires by index, which means little on a canvas.
  return explainWidthMismatch((error instanceof Error ? error.message : String(error)).replace(/^wire \d+: /, ""));
}

const bits = (count: string) => `${count} ${count === "1" ? "bit" : "bits"}`;

/** Turns the engine's width check into a sentence that says which component resolves it. */
function explainWidthMismatch(reason: string) {
  const match = /^width mismatch from (\S+) \((\d+) bits\) to (\S+) \((\d+) bits\)$/.exec(reason);
  if (!match) return reason;
  const [, from, fromBits, to, toBits] = match;
  const fix = toBits === "1" ? `Use a Split bus to break ${from} into single bits`
    : fromBits === "1" ? `Use a Join bus to combine single bits into ${bits(toBits)} for ${to}`
    : `Use a Split bus and a Join bus to build ${bits(toBits)} for ${to}`;
  return `Bus width mismatch: ${from} carries ${bits(fromBits)} but ${to} takes ${bits(toBits)}. ${fix}, or connect pins of the same width.`;
}

const levelsOf = ({ signals, pin_signals = {} }: AuthoredSnapshot): Levels => ({ signals, pins: pin_signals });

/** Answers the engine's questions for the active circuit and retains paused parent runs. */
export function createEngineCore(): EngineCore {
  let running: SimulatorHandle | undefined;
  const suspended: (typeof running)[] = [];

  function clearSuspendedRuns() {
    for (const run of suspended) run?.free();
    suspended.length = 0;
  }

  function update(changes: CircuitValues, advanceClock: boolean) {
    if (!running) throw new Error("there is no circuit to simulate");
    const simulator = running;
    try {
      return levelsOf(JSON.parse(simulator.update(JSON.stringify(changes), advanceClock)) as AuthoredSnapshot);
    } catch (error) {
      throw new Error(reasonOf(error));
    }
  }

  function load(netlist: AuthoringCircuit, inputs: CircuitValues, resolution?: Resolution, preserveRun = false): RefreshResult {
    // An empty canvas has nothing to simulate. Rust validates every nonempty netlist.
    if (netlist.components.length === 0) {
      running?.free();
      running = undefined;
      return { levels: { signals: {}, pins: {} }, preservedRun: false };
    }
    let candidate: SimulatorHandle | undefined;
    try {
      // Carried inputs are already present when the simulator records its initial clock levels.
      const components = netlist.components.map((part): AuthoringComponent => {
        if (part.type !== "INPUT" || !Object.hasOwn(inputs, part.id)) return part;
        const initial = inputs[part.id];
        if ("width" in part) {
          if (typeof initial === "string") return { ...part, initial };
        } else if (initial === 0 || initial === 1 || initial === "X") {
          return { ...part, initial };
        }
        throw new Error(`INPUT ${part.id} expects a ${"width" in part ? part.width : 1}-bit value.`);
      });
      candidate = createSimulator({ ...netlist, components }, resolution);
      const retained = preserveRun && running?.same_graph(candidate) ? running : undefined;
      const simulator = retained ?? candidate;
      const levels = levelsOf(JSON.parse(simulator.snapshot()) as AuthoredSnapshot);
      if (!retained) {
        running?.free();
        running = simulator;
        candidate = undefined;
      }
      return { levels, preservedRun: retained !== undefined };
    } catch (error) {
      throw new Error(reasonOf(error));
    } finally {
      candidate?.free();
    }
  }

  return {
    load: (...params) => load(...params).levels,
    refresh: (netlist, inputs, resolution) => load(netlist, inputs, resolution, true),
    suspendRun() {
      suspended.push(running);
      running = undefined;
    },
    resumeRun() {
      running?.free();
      running = suspended.pop();
    },
    clearSuspendedRuns,
    checkWires(netlist, wires, resolution) {
      try {
        return checkWireCandidates(netlist, wires, resolution).map((reason) => reason === null ? null : reasonOf(reason));
      } catch (error) {
        const reason = reasonOf(error);
        return wires.map(() => reason);
      }
    },
    setInputs: (changes) => update(changes, false),
    stepClock: () => update({}, true),
    dispose() {
      clearSuspendedRuns();
      running?.free();
      running = undefined;
    },
  };
}

/**
 * Serves an engine core on the page's own thread. Answers arrive on a later task, as they would from a worker,
 * so callers see the same ordering either way.
 */
export function createLocalEngine(core: EngineCore): CircuitEngine {
  let queue = Promise.resolve();
  function call<T>(work: () => T): Promise<T> {
    const answer = queue.then(() => new Promise<T>((resolve, reject) => {
      setTimeout(() => {
        try {
          resolve(work());
        } catch (error) {
          reject(error);
        }
      });
    }));
    queue = answer.then(() => undefined, () => undefined);
    return answer;
  }
  return {
    load: (...params) => call(() => core.load(...params)),
    refresh: (...params) => call(() => core.refresh(...params)),
    suspendRun: () => call(core.suspendRun),
    resumeRun: () => call(core.resumeRun),
    clearSuspendedRuns: () => call(core.clearSuspendedRuns),
    checkWires: (...params) => call(() => core.checkWires(...params)),
    setInputs: (changes) => call(() => core.setInputs(changes)),
    stepClock: () => call(() => core.stepClock()),
    dispose: () => core.dispose(),
  };
}
