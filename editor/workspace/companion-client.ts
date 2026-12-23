import type { CircuitContents, CircuitDefinition, LeftOutFile, ResolvedSavedCircuit, SavedCircuitEntry, SavedCircuitSummary } from "../../format/saved-circuit";
import { COMPANION_URL, LEFT_OUT_PATH, WORKSPACE_HEADER, type WorkspaceIdentity, type WorkspaceInfo } from "../../companion/protocol";

export const UPDATE_FOR_MEMORY = "Update the companion to use circuits with a clock or flip-flop inside other circuits.";

export class SaveConflict extends Error {}

export class PairingRefused extends Error {}

export type SavedCircuitBase = SavedCircuitSummary & WorkspaceIdentity;
export type CompanionClient = Awaited<ReturnType<typeof connectCompanion>> & {
  folder?: { path: string; remember(): Promise<void> };
};

export async function connectCompanion(code: string, onRefused: () => void) {
  const updateInstructions = "Download the latest companion from the setup page, restart it, and enter its new pairing code.";

  async function request<T>(path: string, method = "GET", data?: object, workspaceId?: string): Promise<T> {
    let response: Response;
    try {
      response = await fetch(COMPANION_URL + path, {
        method,
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(30_000),
        headers: {
          Authorization: `Bearer ${code}`,
          ...(data && { "Content-Type": "application/json" }),
          ...(workspaceId && { [WORKSPACE_HEADER]: workspaceId }),
        },
        body: data && JSON.stringify(data),
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        throw new Error("The companion request timed out. Try again.");
      }
      throw new Error("Could not reach the companion. Check that it’s running and Firefox allows device access for this site, then try again.");
    }
    if (path === LEFT_OUT_PATH && response.status === 404) return [] as T;
    if (!response.ok) {
      if (path === "/workspace" && response.status === 404) throw new Error(updateInstructions);
      const { error, currentRevision } = await response.json() as { error: string; currentRevision?: string };
      if (response.status === 409 && typeof currentRevision === "string") throw new SaveConflict(error);
      if (response.status === 401) {
        onRefused();
        throw new PairingRefused(error);
      }
      throw new Error(error.includes("referenced circuits must be combinational") ? UPDATE_FOR_MEMORY : error);
    }
    return response.json() as Promise<T>;
  }

  const identity = await request<Partial<WorkspaceInfo> | null>("/workspace");
  const workspaceId = identity?.workspaceId;
  if (typeof workspaceId !== "string" || !workspaceId.trim() || identity?.placementCounts !== true) {
    throw new Error(updateInstructions);
  }

  const pathFor = (id: string) => `/circuits/${encodeURIComponent(id)}`;
  return {
    workspaceId,
    listSubcircuits: (rootId?: string) =>
      request<SavedCircuitSummary[]>(rootId ? `/subcircuits?rootId=${encodeURIComponent(rootId)}` : "/subcircuits"),
    resolveSubcircuits: (circuitIds: string[], rootId?: string) =>
      request<Record<string, CircuitDefinition>>("/subcircuits/resolve", "POST", { circuitIds, rootId }),
    list: () => request<SavedCircuitSummary[]>("/circuits"),
    listLeftOut: () => request<LeftOutFile[]>(LEFT_OUT_PATH),
    openResolved: (id: string) => request<ResolvedSavedCircuit>(`${pathFor(id)}/resolved`),
    create: (name: string, contents: CircuitContents) =>
      request<SavedCircuitEntry>("/circuits", "POST", { name, ...contents }, workspaceId),
    update: (base: SavedCircuitBase, contents: CircuitContents) =>
      request<SavedCircuitEntry>(pathFor(base.id), "PUT", { baseRevision: base.revision, ...contents }, base.workspaceId),
  };
}
