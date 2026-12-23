import { invoke } from "@tauri-apps/api/core";
import type { CircuitContents } from "../../format/saved-circuit";
import { SaveConflict, type CompanionClient, type SavedCircuitBase } from "./companion-client";

interface Refusal {
  error: string;
  currentRevision?: string;
}

interface OpenedFolder {
  workspaceId: string;
  path: string;
}

async function ask<T>(command: string, details?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, details);
  } catch (reason) {
    const { error = String(reason), currentRevision } = reason as Partial<Refusal>;
    throw currentRevision ? new SaveConflict(error) : new Error(error);
  }
}

function clientFor({ workspaceId, path }: OpenedFolder): CompanionClient {
  const request = <T>(command: string, details?: object, id = workspaceId) =>
    ask<T>("workspace", { workspaceId: id, request: { command, ...details } });
  return {
    workspaceId,
    folder: { path, remember: () => ask("remember_folder", { workspaceId }) },
    listSubcircuits: (rootId?: string) => request("list", { rootId }),
    resolveSubcircuits: (circuitIds: string[], rootId?: string) => request("resolveSubcircuits", { circuitIds, rootId }),
    list: () => request("list"),
    listLeftOut: () => request("listLeftOut"),
    openResolved: (id: string) => request("openResolved", { id }),
    create: (name: string, contents: CircuitContents) => request("create", { name, ...contents }),
    update: (base: SavedCircuitBase, contents: CircuitContents) =>
      request("update", { id: base.id, baseRevision: base.revision, ...contents }, base.workspaceId),
  };
}

async function open(command: "last_folder" | "choose_folder") {
  const opened = await ask<OpenedFolder | null>(command);
  return opened ? clientFor(opened) : undefined;
}

export const openLastFolder = () => open("last_folder");
export const chooseFolder = () => open("choose_folder");
