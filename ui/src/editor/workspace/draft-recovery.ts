import type { AuthoringCircuit } from "../../../../engine/types";
import type { SavedCircuitSummary } from "../../../../server/src/companion-protocol";
import type { Draft } from "../model/circuit-edits";
import type { DefinitionContext } from "../model/editor-model";
import type { Point } from "../model/layout";

// Unsaved drafts live in this tab's session storage, one entry each. The keys date from when only drafts with a save
// conflict were stored, and stay so that those written by an older editor still come back.
const legacyKey = "logic-sim-conflicting-draft-v1";
const draftPrefix = "logic-sim-conflicting-draft-v2:";
/** Holds the key of the stored draft that is open, if there is one. */
const openKey = "logic-sim-open-draft";

export interface RecoveryBase extends SavedCircuitSummary {
  workspaceId?: string;
}

/** What a stored draft keeps besides the circuit itself. */
export interface DraftOrigin {
  /** The saved circuit and revision the draft started from. An untitled draft has none. */
  base?: RecoveryBase;
  /** The base revision has been replaced, so the draft can only be saved as a new circuit. */
  conflict?: boolean;
  /** The name typed for the circuit but not saved yet. */
  name?: string;
  /** The draft started as the half adder example. */
  example?: boolean;
  /** The circuit workspace of an untitled draft, whose placements refer to circuits there. */
  workspaceId?: string;
}

export interface RecoveredDraft extends DraftOrigin {
  conflict: boolean;
  name: string;
  example: boolean;
  /** This draft was the open one. */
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
      // Older editors stored only conflicts and did not say so.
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

/** The drafts stored in this tab, with the one that was open first. A damaged entry is left out. */
export function readStoredDrafts(): RecoveredDraft[] {
  const drafts = new Map<string, RecoveredDraft>();
  try {
    const open = sessionStorage.getItem(openKey);
    const legacy = decodeDraft(sessionStorage.getItem(legacyKey));
    if (legacy?.base) drafts.set(storageKey(legacy.base), { ...legacy, open: false });
    for (let index = 0; index < sessionStorage.length; index += 1) {
      const key = sessionStorage.key(index);
      if (!key?.startsWith(draftPrefix)) continue;
      const draft = decodeDraft(sessionStorage.getItem(key));
      if (draft && storageKey(draft.base) === key) drafts.set(key, { ...draft, open: key === open });
    }
  } catch {
    // The tab may have storage disabled.
  }
  return [...drafts.values()].sort((a, b) => Number(b.open) - Number(a.open));
}

/** Stores a draft in place of its earlier copy. Returns false when the browser refuses. */
export function storeDraft(
  origin: DraftOrigin, { draft: { netlist, positions }, definitions }: { draft: Draft } & DefinitionContext,
): boolean {
  try {
    // The linked definitions let the draft come back before the editor pairs with the companion again.
    const stored: StoredDraft = {
      ...origin, conflict: Boolean(origin.conflict), netlist, positions: Object.fromEntries(positions), definitions,
    };
    sessionStorage.setItem(storageKey(origin.base), JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

/** Removes a stored draft: the one started from `base`, or the untitled one. */
export function clearStoredDraft(base?: RecoveryBase) {
  try {
    const key = storageKey(base);
    const legacy = decodeDraft(sessionStorage.getItem(legacyKey));
    if (legacy?.base && storageKey(legacy.base) === key) sessionStorage.removeItem(legacyKey);
    sessionStorage.removeItem(key);
  } catch {
    // The tab may have storage disabled.
  }
}

/** Records which stored draft is open: the one started from `base`, the untitled one, or none of them for null. */
export function rememberOpenDraft(base?: RecoveryBase | null) {
  try {
    if (base === null) sessionStorage.removeItem(openKey);
    else sessionStorage.setItem(openKey, storageKey(base));
  } catch {
    // The tab may have storage disabled or full. The draft still comes back, listed with the others.
  }
}
