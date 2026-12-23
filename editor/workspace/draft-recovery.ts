import type { AuthoringCircuit } from "../../engine/types";
import type { SavedCircuitSummary } from "../../format/saved-circuit";
import type { Draft } from "../model/circuit-edits";
import type { DefinitionContext } from "../model/editor-model";
import type { Point } from "../model/layout";
import { inApp } from "./in-app";

const storage = () => inApp ? localStorage : sessionStorage;

const legacyKey = "logic-sim-conflicting-draft-v1";
const draftPrefix = "logic-sim-conflicting-draft-v2:";
const openKey = "logic-sim-open-draft";

export interface RecoveryBase extends SavedCircuitSummary {
  workspaceId?: string;
}

export interface DraftOrigin {
  base?: RecoveryBase;
  conflict?: boolean;
  name?: string;
  example?: boolean;
  workspaceId?: string;
}

export interface RecoveredDraft extends DraftOrigin {
  conflict: boolean;
  name: string;
  example: boolean;
  open: boolean;
  draft: Draft;
  context: DefinitionContext;
}

interface StoredDraft extends DraftOrigin {
  netlist: AuthoringCircuit;
  positions: Record<string, Point>;
  definitions?: DefinitionContext["definitions"];
}

function storageKey(base?: RecoveryBase) {
  return draftPrefix + (base ? JSON.stringify([base.workspaceId, base.id, base.revision]) : "untitled");
}

const workspaceOf = (id: unknown) => typeof id === "string" && id.trim() ? id : undefined;

function decodeDraft(stored: string | null): Omit<RecoveredDraft, "open"> | undefined {
  try {
    if (!stored) return;
    const { base, conflict, name, example, workspaceId, netlist, positions, definitions } = JSON.parse(stored) as StoredDraft;
    if (base && (typeof base.id !== "string" || typeof base.name !== "string" || typeof base.revision !== "string")) return;
    const layout = new Map(Object.entries(positions));
    if (!Array.isArray(netlist.wires) || !netlist.components.every(({ id }) => {
      const point = layout.get(id);
      return point && Number.isFinite(point.x) && Number.isFinite(point.y);
    })) return;
    const workspace = workspaceOf(base ? base.workspaceId : workspaceId);
    return {
      base: base && { ...base, workspaceId: workspace },
      conflict: base !== undefined && conflict !== false,
      name: typeof name === "string" ? name : "",
      example: example === true,
      workspaceId: workspace,
      draft: { netlist, positions: layout },
      context: { definitions: definitions ?? {}, rootId: workspace && base?.id },
    };
  } catch {
    return undefined;
  }
}

export function readStoredDrafts(): RecoveredDraft[] {
  const drafts = new Map<string, RecoveredDraft>();
  try {
    const open = storage().getItem(openKey);
    const legacy = decodeDraft(storage().getItem(legacyKey));
    if (legacy?.base) drafts.set(storageKey(legacy.base), { ...legacy, open: false });
    for (let index = 0; index < storage().length; index += 1) {
      const key = storage().key(index);
      if (!key?.startsWith(draftPrefix)) continue;
      const draft = decodeDraft(storage().getItem(key));
      if (draft && storageKey(draft.base) === key) drafts.set(key, { ...draft, open: key === open });
    }
  } catch {}
  return [...drafts.values()].sort((a, b) => Number(b.open) - Number(a.open));
}

export function storeDraft(
  origin: DraftOrigin, { draft: { netlist, positions }, definitions }: { draft: Draft } & DefinitionContext,
): boolean {
  try {
    const stored: StoredDraft = {
      ...origin, conflict: Boolean(origin.conflict), netlist, positions: Object.fromEntries(positions), definitions,
    };
    storage().setItem(storageKey(origin.base), JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

export function clearStoredDraft(base?: RecoveryBase) {
  try {
    const key = storageKey(base);
    const legacy = decodeDraft(storage().getItem(legacyKey));
    if (legacy?.base && storageKey(legacy.base) === key) storage().removeItem(legacyKey);
    storage().removeItem(key);
  } catch {}
}

export function rememberOpenDraft(base?: RecoveryBase | null) {
  try {
    if (base === null) storage().removeItem(openKey);
    else storage().setItem(openKey, storageKey(base));
  } catch {}
}
