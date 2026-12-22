import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { DirectPlacements, ResolvedSavedCircuit, SavedCircuitEntry, SavedCircuitSummary } from "../../../../server/src/companion-protocol";
import { findComponent, relinkPlacement, type Draft } from "../model/circuit-edits";
import type { DefinitionContext, DraftSession, EditorModel, EditorState } from "../model/editor-model";
import type { Extraction } from "../model/extract-circuit";
import { createHalfAdderDraft } from "../model/half-adder";
import { CanvasView } from "../canvas/canvas-view";
import type { Framing } from "../canvas/framing";
import type { CompanionClient, SavedCircuitBase } from "./companion-client";
import { clearStoredDraft, rememberOpenDraft, storeDraft, type RecoveredDraft, type RecoveryBase } from "./draft-recovery";

const unverifiedDraft = Symbol("unverified recovery draft");
export type DraftKey = string | typeof unverifiedDraft | undefined;

interface DraftMetadata {
  circuitId?: string;
  /** The draft as last saved or opened. A draft restored after a reload has none, so it stays unsaved work. */
  baseline?: Draft;
  exampleNetlist?: Draft["netlist"];
  saved?: SavedCircuitBase;
  conflict?: RecoveryBase;
  /** The saved circuit this draft started from, which is no longer in the workspace. */
  missing?: SavedCircuitBase;
  name: string;
  /** Whether the browser stored the draft's latest changes, or refused them. Unset while nothing is stored. */
  stored?: boolean;
  /** The half adder link opened this untitled draft instead of a fresh example. */
  heldExample?: boolean;
  placements?: DirectPlacements[];
}

interface InactiveDraft {
  draft: DraftMetadata;
  session: DraftSession;
  definitions: DefinitionContext["definitions"];
}

/** Every draft the tab holds. */
interface Drafts {
  active: DraftMetadata;
  /** The drafts with unsaved work that are not open. */
  inactive: ReadonlyMap<DraftKey, InactiveDraft>;
}

/** What the editor found when the page loaded. */
export interface Startup {
  /** The workspace this tab's stored drafts belong to. */
  workspaceId?: string;
  /** The stored draft that is open. */
  restored?: RecoveredDraft;
  /** The other stored drafts. */
  recoveries: RecoveredDraft[];
  /** The half adder example is open. */
  example?: boolean;
  /** The half adder link opened the stored untitled draft instead. */
  heldExample?: boolean;
  error?: string;
}

interface PendingView {
  framing?: Framing;
  focused?: HTMLElement | SVGElement;
  focusInput?: string;
  /** The same drawing stays on screen, so its view stays as it is. */
  keepView?: boolean;
}

export interface DraftTarget {
  key: DraftKey;
  openLatest?: boolean;
}

function draftKey(draft: DraftMetadata): DraftKey {
  return draft.circuitId ?? (draft.conflict ? unverifiedDraft : undefined);
}

function recoveredMetadata({ base, conflict, name, example }: RecoveredDraft): DraftMetadata {
  // Without a workspace, nothing shows which folder the base circuit was in, so the draft can't be saved to it.
  const saved = base?.workspaceId && !conflict ? { ...base, workspaceId: base.workspaceId } : undefined;
  return {
    circuitId: base?.workspaceId && base.id, name, saved, conflict: saved ? undefined : base, stored: true,
    exampleNetlist: example ? createHalfAdderDraft().netlist : undefined,
  };
}

/** The saved circuit a draft started from. An untitled draft has none. */
function baseOf({ conflict, saved, missing }: DraftMetadata) {
  return conflict ?? saved ?? missing;
}

/** Removes the stored copy of a draft that was saved or discarded. */
function forgetDraft(draft: DraftMetadata) {
  if (draft.stored !== undefined) clearStoredDraft(baseOf(draft));
}

/** Whether the draft started from a known saved circuit, which discarding it can go back to while that circuit exists. */
export function hasSavedRevision({ saved, conflict }: DraftMetadata) {
  return Boolean(saved || conflict?.workspaceId);
}

/** What the editor calls a draft: its saved circuit's name. A name typed for a first save counts once that save succeeds. */
export function draftName({ saved, conflict, missing, exampleNetlist }: DraftMetadata) {
  return (saved ?? conflict ?? missing)?.name ?? (exampleNetlist ? "Half adder" : "Untitled circuit");
}

/** The drafts that no listed circuit stands for, such as an untitled one. */
export function draftsWithoutRow(inactive: Drafts["inactive"], circuits: SavedCircuitSummary[]) {
  return Array.from(inactive).filter(([, { draft }]) => !circuits.some(({ id }) => id === draft.circuitId));
}

/** Tells the rows of those drafts apart. */
export const rowKey = (key: DraftKey) => typeof key === "string" ? key : key ? "unverified" : "untitled";

export function summary({ name, circuit: { id, revision } }: SavedCircuitEntry) {
  return { name, id, revision };
}

function openedCircuit({ circuit, definitions }: ResolvedSavedCircuit) {
  return {
    draft: { netlist: circuit.netlist, positions: new Map(Object.entries(circuit.positions)) },
    context: { definitions, rootId: circuit.id },
  };
}

const contentsOf = ({ netlist, positions }: Draft) => ({ netlist, positions: Object.fromEntries(positions) });

function draftIsDirty(active: DraftMetadata, draft: Draft) {
  return Boolean(active.conflict) || draft !== active.baseline;
}

export function pristineBlankDraft({ draft, interaction, canUndo, canRedo }: EditorState) {
  if (interaction.kind === "idle" && !canUndo && !canRedo && draft.netlist.components.length === 0) return draft;
}

function newDraft(baseline: Draft, example = false): DraftMetadata {
  return { baseline, name: "", exampleNetlist: example ? baseline.netlist : undefined };
}

export function detachSavedCircuit(draft: DraftMetadata) {
  if (!draft.saved || draft.conflict) return draft;
  return {
    ...draft, name: draft.name || draft.saved.name, missing: draft.saved,
    saved: undefined, baseline: undefined, placements: undefined,
  };
}

function savedDraft(entry: ResolvedSavedCircuit, client: CompanionClient, baseline: Draft): DraftMetadata {
  return {
    circuitId: entry.circuit.id, baseline, name: "", placements: entry.placements,
    saved: { ...summary(entry), workspaceId: client.workspaceId },
  };
}

export function useWorkspaceNavigation(
  model: EditorModel, viewport: RefObject<HTMLDivElement | null>, startup: Startup,
) {
  const [camera] = useState(() => new CanvasView(viewport));
  const [companion, setCompanion] = useState<CompanionClient>();
  const workspaceId = useRef(startup.workspaceId);
  /** What the library asks of the workspace dialog. */
  const workspaceDialog = useRef<{ connect(): void; discard(key: DraftKey): void }>(undefined);
  const [savedGeneration, setSavedGeneration] = useState(0);
  const [drafts, showDrafts] = useState<Drafts>(() => ({
    active: startup.restored
      ? { ...recoveredMetadata(startup.restored), heldExample: startup.heldExample }
      : newDraft(model.getState().draft, startup.example),
    inactive: new Map(startup.recoveries.map((recovery) => {
      const metadata = recoveredMetadata(recovery);
      return [draftKey(metadata), {
        draft: metadata, definitions: recovery.context.definitions,
        session: { draft: recovery.draft, selection: undefined, inputs: {}, undoSteps: [], redoSteps: [] },
      }];
    })),
  }));
  /** The drafts as of now, which an edit may need before React shows them. */
  const latest = useRef(drafts);
  const { active, inactive: inactiveDrafts } = drafts;
  const [parents, setParents] = useState<{ draft: DraftMetadata; placement: string }[]>([]);
  const [pending, setPending] = useState<string>();
  const [navigationError, setNavigationError] = useState(startup.error);
  const [canvasView, setCanvasView] = useState<PendingView>();
  /**
   * The pan and zoom each browser draft had when the editor last left it, kept while the tab stays in this circuit
   * workspace. A draft without one fits its circuit when it opens. Views are never saved or recovered.
   */
  const draftFramings = useRef(new Map<DraftKey, Framing>());
  /** The model has another draft than `latest` says, until the drafts change. */
  const changingDraft = useRef(false);
  const navigating = useRef(false);

  useLayoutEffect(() => {
    if (pending || !canvasView) return;
    if (canvasView.focusInput) model.focusInput(canvasView.focusInput);
    else if (canvasView.focused?.isConnected) canvasView.focused.focus({ preventScroll: true });
    else model.focusSelection();
    if (!canvasView.keepView) camera.restore(canvasView.framing);
    setCanvasView(undefined);
  }, [canvasView, model, pending, camera]);

  function isActiveDirty() {
    return draftIsDirty(active, model.getState().draft);
  }

  function updateDrafts(changes: Partial<Drafts>, storeAll = false) {
    latest.current = { ...latest.current, ...changes };
    changingDraft.current = false;
    storeDrafts(storeAll);
    showDrafts(latest.current);
  }

  function setActive(next: DraftMetadata | ((current: DraftMetadata) => DraftMetadata)) {
    updateDrafts({ active: typeof next === "function" ? next(latest.current.active) : next });
  }

  /** Stores one draft while it has unsaved work, and removes its stored copy once it has none. */
  function keepStored(metadata: DraftMetadata, draft: Draft, definitions: DefinitionContext["definitions"]): DraftMetadata {
    let stored: boolean | undefined;
    if (draftIsDirty(metadata, draft) && (draftKey(metadata) !== undefined || draft.netlist.components.length > 0)) {
      stored = storeDraft({
        base: baseOf(metadata), conflict: Boolean(metadata.conflict), name: metadata.name,
        example: Boolean(metadata.exampleNetlist), workspaceId: workspaceId.current,
      }, { draft, definitions });
    } else forgetDraft(metadata);
    return stored === metadata.stored ? metadata : { ...metadata, stored };
  }

  /** Stores the open draft, and those the browser refused before. With `all`, stores every draft again. */
  function storeDrafts(all = false) {
    const { draft, definitions } = model.getState();
    const active = keepStored(latest.current.active, draft, definitions);
    rememberOpenDraft(active.stored ? baseOf(active) : null);
    let { inactive } = latest.current;
    for (const [key, view] of inactive) {
      if (!all && view.draft.stored !== false) continue;
      const metadata = keepStored(view.draft, view.session.draft, view.definitions);
      if (metadata !== view.draft) inactive = new Map(inactive).set(key, { ...view, draft: metadata });
    }
    if (active !== latest.current.active || inactive !== latest.current.inactive) latest.current = { active, inactive };
  }

  // Drafts are stored as the author edits, so a page that crashes keeps them too. A drag is stored where it ends.
  useLayoutEffect(() => {
    let { draft, definitions } = model.getState();
    return model.subscribe(() => {
      const state = model.getState();
      if (changingDraft.current || state.interaction.kind === "moving") return;
      if (state.draft === draft && state.definitions === definitions) return;
      ({ draft, definitions } = state);
      storeDrafts();
      showDrafts(latest.current);
    });
  }, [model]);

  /** Opens another draft in the model. The caller then says which one it is, and until then nothing is stored. */
  async function changeDraft(action: () => Promise<void>) {
    changingDraft.current = true;
    try {
      await action();
    } catch (error) {
      changingDraft.current = false;
      throw error;
    }
  }

  /** Makes the open draft an edit of the circuit it was just saved as. */
  function finishSave(next: DraftMetadata) {
    forgetDraft(latest.current.active);
    setActive(next);
  }

  /** Associates the tab's drafts with the workspace the editor paired with. */
  function joinWorkspace(id: string) {
    workspaceId.current = id;
    updateDrafts({}, true);
  }

  async function resetWorkspace() {
    await changeDraft(() => model.openDraft({ netlist: { components: [], wires: [] }, positions: new Map() }));
    const { active, inactive } = latest.current;
    for (const draft of [active, ...Array.from(inactive.values(), (view) => view.draft)]) forgetDraft(draft);
    updateDrafts({ active: newDraft(model.getState().draft), inactive: new Map() });
    draftFramings.current.clear();
    setCanvasView({});
    setParents([]);
    setNavigationError(undefined);
  }

  /** Keeps the active draft and its view so the editor can return to them. */
  async function captureActive(): Promise<InactiveDraft> {
    draftFramings.current.set(draftKey(active), camera.capture());
    const session = await model.captureDraft();
    const { definitions } = model.getState();
    return { draft: latest.current.active, session, definitions };
  }

  function activateDraft(next: DraftMetadata, previous: InactiveDraft) {
    const previousKey = draftKey(previous.draft);
    const nextKey = draftKey(next);
    const keepPrevious = previousKey !== nextKey && draftIsDirty(previous.draft, previous.session.draft);
    const inactive = new Map(latest.current.inactive);
    const replaced = previousKey === nextKey ? previous : inactive.get(nextKey);
    // A draft that is only reopened keeps its stored copy.
    if (replaced && next.stored === undefined) forgetDraft(replaced.draft);
    if (keepPrevious) inactive.set(previousKey, previous);
    inactive.delete(nextKey);
    updateDrafts({ active: next, inactive });
  }

  async function openFromCircuits(client: CompanionClient | undefined, { key, openLatest = false }: DraftTarget) {
    const previous = await captureActive();
    const retained = openLatest ? undefined : key === draftKey(active)
      ? (draftIsDirty(active, previous.session.draft) ? previous : undefined)
      : inactiveDrafts.get(key);
    if (retained) {
      const { conflict, circuitId } = retained.draft;
      const resolve = client && (!conflict || conflict.workspaceId === client.workspaceId)
        ? client.resolveSubcircuits : async () => retained.definitions;
      // Only a list loaded now shows that the saved circuit was deleted. Without one, the draft stays tied to it.
      const circuits = retained.draft.saved ? await client?.list().catch(() => undefined) : undefined;
      const missing = circuits !== undefined && !circuits.some(({ id }) => id === circuitId);
      await changeDraft(() => model.reopenDraft(retained.session, resolve, circuitId));
      activateDraft(missing ? detachSavedCircuit(retained.draft) : retained.draft, previous);
    } else {
      if (!client || typeof key !== "string") return;
      const entry = await client.openResolved(key);
      const { draft, context } = openedCircuit(entry);
      await changeDraft(() => model.openDraft(draft, context, openLatest));
      activateDraft(savedDraft(entry, client, model.getState().draft), previous);
    }
    // The latest saved revision replaces the discarded draft where it was open, and opens fitted.
    if (openLatest) draftFramings.current.delete(key);
    else setParents([]);
    setNavigationError(undefined);
    setCanvasView({ framing: draftFramings.current.get(key) });
  }

  function hasDirtyUntitled() {
    return draftKey(active) === undefined ? isActiveDirty() : inactiveDrafts.has(undefined);
  }

  /** Replaces only the single untitled slot after its explicit discard confirmation. */
  async function startNewDraft(discardUntitled = false) {
    await model.settleRename();
    if (hasDirtyUntitled() && !discardUntitled) return false;
    const previous = await captureActive();
    await changeDraft(() => model.openDraft({ netlist: { components: [], wires: [] }, positions: new Map() }));
    activateDraft(newDraft(model.getState().draft), previous);
    draftFramings.current.delete(undefined);
    setParents([]);
    setNavigationError(undefined);
    setCanvasView({});
    return true;
  }

  /** Discards one draft. The open one goes back to its last saved revision with `goBack`, or else to an untitled circuit. */
  async function discardDraft(client: CompanionClient | undefined, key: DraftKey, goBack: boolean) {
    if (key === draftKey(active)) {
      if (goBack) return openFromCircuits(client, { key, openLatest: true });
      if (key === undefined) return void await startNewDraft(true);
      if (inactiveDrafts.has(undefined)) await openFromCircuits(client, { key: undefined });
      else await startNewDraft();
    }
    const inactive = new Map(latest.current.inactive);
    const discarded = inactive.get(key);
    if (!discarded) return;
    // Removing an ancestor abandons the whole path, including the worker's paused runs.
    if (parents.some(({ draft }) => draftKey(draft) === key)) {
      await model.clearParents();
      setParents([]);
    }
    inactive.delete(key);
    draftFramings.current.delete(key);
    forgetDraft(discarded.draft);
    updateDrafts({ inactive });
  }

  /** A copy gets a new identity while the original dirty draft stays available. */
  async function activateCopy(entry: SavedCircuitEntry, client: CompanionClient) {
    const previous = await captureActive();
    const { definitions } = model.getState();
    await changeDraft(() => model.openDraft(previous.session.draft, { definitions, rootId: entry.circuit.id }));
    activateDraft({ circuitId: entry.circuit.id, baseline: model.getState().draft, name: "",
      saved: { ...summary(entry), workspaceId: client.workspaceId } }, previous);
    setParents([]);
    setNavigationError(undefined);
    setCanvasView({ keepView: true });
  }

  /** Runs a navigation that resolves to the view to show, or none to fit. A failure returns to the current view. */
  function navigate(message: string, action: () => Promise<Framing | undefined>, focusInput?: string) {
    if (navigating.current) return false;
    navigating.current = true;
    const focused = document.activeElement;
    const view = {
      framing: camera.capture(),
      focused: focused instanceof HTMLElement || focused instanceof SVGElement ? focused : undefined,
    };
    setPending(message);
    setNavigationError(undefined);
    void action().then((framing) => {
      setCanvasView({ framing, focusInput });
    }, (error: unknown) => {
      setCanvasView(view);
      setNavigationError(error instanceof Error ? error.message : String(error));
    }).finally(() => {
      navigating.current = false;
      setPending(undefined);
    });
    return true;
  }

  /** Opens a circuit from the library, which leaves the canvas in reach, so editing waits until it is open. */
  function openFromLibrary(target: DraftTarget, onOpened: () => void) {
    navigate("Opening circuit…", async () => {
      await openFromCircuits(companion, target);
      onOpened();
      return draftFramings.current.get(target.key);
    });
  }

  function canOpenHalfAdder(draft: Draft | undefined) {
    return draft !== undefined && !active.circuitId && !draftIsDirty(active, draft);
  }

  function openHalfAdder() {
    if (!canOpenHalfAdder(pristineBlankDraft(model.getState()))) return false;
    return navigate("Opening half adder…", async () => {
      await changeDraft(() => model.openDraft(createHalfAdderDraft()));
      setActive(newDraft(model.getState().draft, true));
      return undefined;
    }, "A");
  }

  function openSelectedSubcircuit() {
    const { draft, selection, interaction } = model.getState();
    if (!companion || selection?.kind !== "component" || interaction.kind !== "idle") return false;
    const placement = findComponent(draft, selection.id);
    if (placement?.type !== "SUBCIRCUIT") return false;
    return navigate("Opening saved circuit…", async () => {
      model.pauseClock();
      if (active.circuitId === placement.circuitId || parents.some(({ draft }) => draft.circuitId === placement.circuitId)) {
        throw new Error("This circuit is already open in the current path. Use Back to return to its draft.");
      }
      const previous = await captureActive();
      const entry = await companion.openResolved(placement.circuitId);
      const retained = inactiveDrafts.get(placement.circuitId);
      let opened: DraftMetadata;
      if (retained) {
        await changeDraft(() => model.reopenDraft(retained.session, companion.resolveSubcircuits, placement.circuitId, placement.id));
        opened = { ...retained.draft, placements: entry.placements };
      } else {
        const { draft, context } = openedCircuit(entry);
        await changeDraft(() => model.openSubcircuit(placement.id, draft, context));
        opened = savedDraft(entry, companion, model.getState().draft);
      }
      activateDraft(opened, previous);
      setParents((path) => [...path, { draft: previous.draft, placement: placement.id }]);
      // Every placement of a saved circuit shares its draft, so they share its view too.
      return draftFramings.current.get(draftKey(opened));
    });
  }

  async function returnTo(client: CompanionClient, index: number) {
    const parent = parents[index].draft;
    const previous = await captureActive();
    await changeDraft(() => model.returnToParent(client.resolveSubcircuits, parent.saved?.id, parents.length - index));
    activateDraft(parent, previous);
    setParents((path) => path.slice(0, index));
    return draftFramings.current.get(draftKey(parent));
  }

  function back(index = parents.length - 1) {
    if (!companion || !parents[index]) return;
    navigate("Returning to parent circuit…", () => returnTo(companion, index));
  }

  /** A free name for a copy of a saved circuit: "Lights copy", then "Lights copy 2". */
  async function nameForCopy(client: CompanionClient, name: string) {
    const [circuits, leftOut] = await Promise.all([client.list(), client.listLeftOut()]);
    // A file the workspace can't read still holds its name.
    const taken = new Set([...circuits.map(({ name }) => name), ...leftOut.map(({ file }) => file.replace(/\.json$/i, ""))]
      .map((name) => name.toLowerCase()));
    // A file renamed outside the editor may have a name that a new circuit can't, such as "Lights (1)".
    const allowed = name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, " ").replace(/^[^\p{L}\p{N}]+/u, "");
    const base = `${allowed.slice(0, 70).trimEnd()} copy`.trimStart();
    let copy = base;
    for (let number = 2; taken.has(copy.toLowerCase()); number++) copy = `${base} ${number}`;
    return copy;
  }

  /**
   * Gives the placement the author followed a copy of its circuit, so an edit stays out of the other placements. The
   * copy takes the unsaved changes. The parent changes its link as one undo step, which saving the parent keeps.
   */
  async function makeIndependent(client: CompanionClient, name: string) {
    await model.settleRename();
    const { draft: parent, placement } = parents.at(-1)!;
    const { circuit: { id } } = await client.create(name, contentsOf(model.getState().draft));
    const definitions = await client.resolveSubcircuits([id], parent.saved?.id);
    navigate("Returning to parent circuit…", async () => {
      const framing = await returnTo(client, parents.length - 1);
      const inactive = new Map(latest.current.inactive);
      const moved = inactive.get(draftKey(active));
      if (moved) forgetDraft(moved.draft);
      inactive.delete(draftKey(active));
      updateDrafts({ inactive });
      await model.linkPlacement(placement, (draft) => relinkPlacement(draft, placement, id), definitions);
      savedCircuitsChanged();
      return framing;
    });
  }

  /** Saves part of the open draft as a circuit of its own, then puts a placement of it in the draft. */
  async function saveExtraction(client: CompanionClient, name: string, { circuit, placement, linkedTo }: Extraction) {
    const { circuit: { id } } = await client.create(name, contentsOf(circuit));
    const definitions = await client.resolveSubcircuits([id], active.saved?.id);
    await model.linkPlacement(placement, () => linkedTo(id), definitions);
    savedCircuitsChanged();
  }

  function savedCircuitsChanged() {
    setSavedGeneration((value) => value + 1);
  }

  return {
    camera, companion, setCompanion, workspaceId, joinWorkspace, finishSave, workspaceDialog, savedGeneration,
    savedCircuitsChanged, active, setActive, saved: active.saved, navigating,
    isActiveDirty, inactiveDrafts, activeKey: draftKey(active) as DraftKey,
    unstored: [active, ...Array.from(inactiveDrafts.values(), (view) => view.draft)].filter((draft) => draft.stored === false).map(draftName),
    openFromCircuits, openFromLibrary, discardDraft, resetWorkspace, openSelectedSubcircuit, back, nameForCopy, makeIndependent, saveExtraction, pending, setPending, navigationError,
    canOpenHalfAdder, openHalfAdder, hasDirtyUntitled, startNewDraft, activateCopy,
    parents, placement: parents.at(-1)?.placement,
  };
}
