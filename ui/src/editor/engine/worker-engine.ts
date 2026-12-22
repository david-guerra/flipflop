import type { CircuitEngine } from "./circuit-engine";
import type { EngineMethod, EngineRequest, EngineResponse } from "./engine-protocol";
import EngineWorker from "./engine.worker?worker&inline";

/**
 * Runs the Rust engine in a Web Worker. The worker is inlined into the page, so the editor stays a single static
 * file and needs no cross-origin isolation headers.
 */
export function createWorkerEngine(): CircuitEngine {
  const worker = new EngineWorker({ name: "circuit-engine" });
  const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
  let calls = 0;

  worker.addEventListener("message", ({ data }: MessageEvent<EngineResponse>) => {
    const call = pending.get(data.id);
    if (!call) return;
    pending.delete(data.id);
    if ("error" in data) call.reject(new Error(data.error));
    else call.resolve(data.result);
  });
  worker.addEventListener("error", (event) => {
    const error = new Error(`The circuit engine stopped: ${event.message}`);
    for (const call of pending.values()) call.reject(error);
    pending.clear();
  });

  function call<T>(method: EngineMethod, params: EngineRequest["params"]): Promise<T> {
    const id = ++calls;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
      worker.postMessage({ id, method, params } as EngineRequest);
    });
  }

  return {
    load: (...params) => call("load", params),
    refresh: (...params) => call("refresh", params),
    suspendRun: () => call("suspendRun", []),
    resumeRun: () => call("resumeRun", []),
    clearSuspendedRuns: () => call("clearSuspendedRuns", []),
    checkWires: (...params) => call("checkWires", params),
    setInputs: (changes) => call("setInputs", [changes]),
    stepClock: () => call("stepClock", []),
    dispose: () => worker.terminate(),
  };
}
