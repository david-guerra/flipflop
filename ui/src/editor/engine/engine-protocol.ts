import type { EngineCore } from "./engine-core";

export type EngineMethod = keyof Omit<EngineCore, "dispose">;

/** A call from the page to the engine worker. Each call has a new `id`. */
export type EngineRequest = {
  [M in EngineMethod]: { id: number; method: M; params: Parameters<EngineCore[M]> };
}[EngineMethod];

/** The worker's answer to the request with the same `id`. */
export type EngineResponse = { id: number; result: unknown } | { id: number; error: string };
