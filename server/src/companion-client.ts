import type { CircuitContents, LeftOutFile, ResolvedSavedCircuit, SavedCircuitEntry, SavedCircuitSummary } from "../../format/saved-circuit";
import { COMPANION_URL, LEFT_OUT_PATH } from "../../companion/protocol";

export class SaveConflict extends Error {
  constructor(readonly currentRevision: string) {
    super("Save conflict. Inspect the current saved revision before retrying the edit.");
  }
}

type CircuitUpdate = CircuitContents & { baseRevision: string };

const circuitPath = (id: string) => `/circuits/${encodeURIComponent(id)}`;

export function createWorkspaceClient(code: string) {
  async function request<T>(path: string, update?: CircuitUpdate): Promise<T> {
    let response: Response;
    try {
      response = await fetch(COMPANION_URL + path, {
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
        headers: {
          Authorization: `Bearer ${code}`,
          ...(update && { "Content-Type": "application/json" }),
        },
        ...(update && { method: "PUT", body: JSON.stringify(update) }),
      });
    } catch {
      throw new Error("Could not reach the local companion. Check that it is running and try again.");
    }
    if (response.status === 401) {
      throw new Error("Set LOGIC_SIM_PAIRING_CODE to the current companion pairing code and restart the MCP server.");
    }
    if (path === LEFT_OUT_PATH && response.status === 404) return [] as T; // An older companion can't report these.
    if (!response.ok) {
      const { error, currentRevision } = await response.json() as { error: string; currentRevision?: string };
      if (response.status === 409 && typeof currentRevision === "string") throw new SaveConflict(currentRevision);
      throw new Error(error);
    }
    return response.json() as Promise<T>;
  }

  return {
    list: () => request<SavedCircuitSummary[]>("/circuits"),
    listLeftOut: () => request<LeftOutFile[]>(LEFT_OUT_PATH),
    open: (id: string) => request<SavedCircuitEntry>(circuitPath(id)),
    openResolved: (id: string) => request<ResolvedSavedCircuit>(`${circuitPath(id)}/resolved`),
    update: (id: string, update: CircuitUpdate) => request<SavedCircuitEntry>(circuitPath(id), update),
  };
}
