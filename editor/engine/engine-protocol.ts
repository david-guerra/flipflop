import type { EngineCore } from "./engine-core";

export type EngineMethod = keyof Omit<EngineCore, "dispose">;

export type EngineRequest = {
  [M in EngineMethod]: { id: number; method: M; params: Parameters<EngineCore[M]> };
}[EngineMethod];

export type EngineResponse = { id: number; result: unknown } | { id: number; error: string };
