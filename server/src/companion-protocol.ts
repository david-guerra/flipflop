import type { AuthoringCircuit, Circuit } from "../../engine/types";

export const COMPANION_HOST = "127.0.0.1";
export const COMPANION_PORT = 43167;
export const COMPANION_URL = `http://${COMPANION_HOST}:${COMPANION_PORT}`;
export const WORKSPACE_HEADER = "X-Logic-Sim-Workspace";

export interface WorkspaceIdentity {
  workspaceId: string;
}

export interface WorkspaceInfo extends WorkspaceIdentity {
  placementCounts: true;
}

export interface CircuitContents {
  netlist: AuthoringCircuit;
  positions: Record<string, { x: number; y: number }>;
}

interface SavedCircuitIdentity {
  id: string;
  revision: string;
}

export type SavedCircuit = SavedCircuitIdentity & Pick<CircuitContents, "positions"> & (
  { version: 1; netlist: Circuit } | { version: 2 | 3; netlist: AuthoringCircuit }
);

export interface SavedCircuitEntry {
  name: string;
  circuit: SavedCircuit;
}

export interface SavedCircuitSummary {
  id: string;
  name: string;
  revision: string;
}

/** A file in the circuit workspace that holds no usable circuit, with the reason in words for the author. */
export interface LeftOutFile {
  file: string;
  reason: string;
}

/** Its own route, so `/circuits` stays the plain list older editors expect. An older companion answers 404. */
export const LEFT_OUT_PATH = "/circuits/left-out";

export interface CircuitDefinition {
  name: string;
  revision: string;
  netlist: AuthoringCircuit;
}

export interface DirectPlacements {
  parentId: string;
  parentName: string;
  count: number;
}

export type ResolvedSavedCircuit = SavedCircuitEntry & {
  definitions: Record<string, CircuitDefinition>;
  placements: DirectPlacements[];
};
