import { CircuitSimulator, initSync } from "../../engine/pkg/engine.js";
import wasmUrl from "../../engine/pkg/engine_bg.wasm?inline";
import type { AuthoringCircuit, AuthoringWire } from "../../engine/types";

import type { Resolution } from "./editor/engine/circuit-engine";

let initialized = false;

function initialize() {
  if (!initialized) {
    // Both browser entry points use inline bytes, including in the MCP sandbox.
    const encoded = wasmUrl.slice(wasmUrl.indexOf(",") + 1);
    const bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
    initSync({ module: bytes });
    initialized = true;
  }
}

export function createSimulator(circuit: AuthoringCircuit, resolution?: Resolution) {
  initialize();
  if (resolution) return CircuitSimulator.from_resolved(JSON.stringify({ root: circuit, ...resolution }));
  return new CircuitSimulator(JSON.stringify(circuit));
}

export function checkWireCandidates(circuit: AuthoringCircuit, wires: AuthoringWire[], resolution?: Resolution): (string | null)[] {
  initialize();
  const hierarchy = { root: circuit, definitions: {}, ...resolution };
  return JSON.parse(CircuitSimulator.check_wires(JSON.stringify(hierarchy), JSON.stringify(wires)));
}
