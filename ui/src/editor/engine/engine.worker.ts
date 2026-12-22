import type { Levels, RefreshResult } from "./circuit-engine";
import { createEngineCore, reasonOf } from "./engine-core";
import type { EngineRequest, EngineResponse } from "./engine-protocol";

const core = createEngineCore();

function answer({ method, params }: EngineRequest): Levels | RefreshResult | (string | null)[] | void {
  switch (method) {
    case "load": return core.load(...params);
    case "refresh": return core.refresh(...params);
    case "suspendRun": return core.suspendRun();
    case "resumeRun": return core.resumeRun();
    case "clearSuspendedRuns": return core.clearSuspendedRuns();
    case "checkWires": return core.checkWires(...params);
    case "setInputs": return core.setInputs(...params);
    case "stepClock": return core.stepClock(...params);
  }
}

addEventListener("message", ({ data }: MessageEvent<EngineRequest>) => {
  let response: EngineResponse;
  try {
    response = { id: data.id, result: answer(data) };
  } catch (error) {
    response = { id: data.id, error: reasonOf(error) };
  }
  postMessage(response);
});
