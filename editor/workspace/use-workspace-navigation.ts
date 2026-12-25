import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { DirectPlacements, ResolvedSavedCircuit, SavedCircuitEntry, SavedCircuitSummary } from "../../format/saved-circuit";
import { findComponent, relinkPlacement, type Draft } from "../model/circuit-edits";
import { linkedCircuitIds, type DefinitionContext, type DraftSession, type EditorModel, type EditorState } from "../model/editor-model";
import type { Extraction } from "../model/extract-circuit";
import { createHalfAdderDraft } from "../model/half-adder";
import { CanvasView } from "../canvas/canvas-view";
import type { Framing } from "../canvas/framing";
import type { CompanionClient, SavedCircuitBase } from "./companion-client";
import { clearStoredDraft, rememberOpenDraft, storeDraft, type RecoveredDraft, type RecoveryBase } from "./draft-recovery";

const FOLDER_CHECK_MS = 1000;

const unverifiedDraft = Symbol("unverified recovery draft");
export type DraftKey = string | typeof unverifiedDraft | undefined;

interface DraftMetadata {
  circuitId?: string;
  baseline?: Draft;
  exampleNetlist?: Draft["netlist"];
  saved?: SavedCircuitBase;
  conflict?: RecoveryBase;
  missing?: SavedCircuitBase;
  hasNewerRevision?: boolean;
  name: string;
  stored?: boolean;
  heldExample?: boolean;
  placements?: DirectPlacements[];
}

interface InactiveDraft {
  draft: DraftMetadata;
  session: DraftSession;
  definitions: DefinitionContext["definitions"];
}

interface Drafts {
  active: DraftMetadata;
  inactive: ReadonlyMap<DraftKey, InactiveDraft>;
}

export interface Startup {
  workspaceId?: string;
  restored?: RecoveredDraft;
  recoveries: RecoveredDraft[];
  example?: boolean;
  heldExample?: boolean;
  error?: string;
}

interface PendingView {
  framing?: Framing;
  focused?: HTMLElement | SVGElement;
  focusInput?: string;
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
  const saved = base?.workspaceId && !conflict ? { ...base, workspaceId: base.workspaceId } : undefined;
  return {
    circuitId: base?.workspaceId && base.id, name, saved, conflict: saved ? undefined : base, stored: true,
    exampleNetlist: example ? createHalfAdderDraft().netlist : undefined,
  };
}

function baseOf({ conflict, saved, missing }: DraftMetadata) {
  return conflict ?? saved ?? missing;
}

function forgetDraft(draft: DraftMetadata) {
  if (draft.stored !== undefined) clearStoredDraft(baseOf(draft));
}

export function hasSavedRevision({ saved, conflict }: DraftMetadata) {
  return Boolean(saved || conflict?.workspaceId);
}

export function draftName({ saved, conflict, missing, exampleNetlist }: DraftMetadata) {
  return (saved ?? conflict ?? missing)?.name ?? (exampleNetlist ? "Half adder" : "Untitled circuit");
}

export function draftsWithoutRow(inactive: Drafts["inactive"], circuits: SavedCircuitSummary[]) {
  return Array.from(inactive).filter(([, { draft }]) => !circuits.some(({ id }) => id === draft.circuitId));
}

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
  const latest = useRef(drafts);
  const { active, inactive: inactiveDrafts } = drafts;
  const [parents, setParents] = useState<{ draft: DraftMetadata; placement: string }[]>([]);
  const [pending, setPending] = useState<string>();
  const [navigationError, setNavigationError] = useState(startup.error);
  const [canvasView, setCanvasView] = useState<PendingView>();
  const draftFramings = useRef(new Map<DraftKey, Framing>());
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

  async function changeDraft<T>(action: () => Promise<T>) {
    changingDraft.current = true;
    try {
      return await action();
    } catch (error) {
      changingDraft.current = false;
      throw error;
    }
  }

  function finishSave(next: DraftMetadata) {
    forgetDraft(latest.current.active);
    setActive(next);
  }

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
    if (openLatest) draftFramings.current.delete(key);
    else setParents([]);
    setNavigationError(undefined);
    setCanvasView({ framing: draftFramings.current.get(key) });
  }

  function hasDirtyUntitled() {
    return draftKey(active) === undefined ? isActiveDirty() : inactiveDrafts.has(undefined);
  }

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
    if (parents.some(({ draft }) => draftKey(draft) === key)) {
      await model.clearParents();
      setParents([]);
    }
    inactive.delete(key);
    draftFramings.current.delete(key);
    forgetDraft(discarded.draft);
    updateDrafts({ inactive });
  }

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

  async function nameForCopy(client: CompanionClient, name: string) {
    const [circuits, leftOut] = await Promise.all([client.list(), client.listLeftOut()]);
    const taken = new Set([...circuits.map(({ name }) => name), ...leftOut.map(({ file }) => file.replace(/\.json$/i, ""))]
      .map((name) => name.toLowerCase()));
    const allowed = name.replace(/[^\p{L}\p{M}\p{N}_-]+/gu, " ").replace(/^[^\p{L}\p{N}]+/u, "");
    const base = `${allowed.slice(0, 70).trimEnd()} copy`.trimStart();
    let copy = base;
    for (let number = 2; taken.has(copy.toLowerCase()); number++) copy = `${base} ${number}`;
    return copy;
  }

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

  async function saveExtraction(client: CompanionClient, name: string, { circuit, placement, linkedTo }: Extraction) {
    const { circuit: { id } } = await client.create(name, contentsOf(circuit));
    const definitions = await client.resolveSubcircuits([id], active.saved?.id);
    await model.linkPlacement(placement, () => linkedTo(id), definitions);
    savedCircuitsChanged();
  }

  function savedCircuitsChanged() {
    setSavedGeneration((value) => value + 1);
  }

  function isAuthorBusy() {
    return navigating.current || document.hidden || document.querySelector("dialog[open]") !== null
      || model.getState().interaction.kind !== "idle";
  }

  async function followFolder(client: CompanionClient) {
    const { active } = latest.current;
    const { saved, conflict } = active;
    const { draft, definitions } = model.getState();
    const rootId = baseOf(active)?.id;
    const placed = [draft, ...Object.values(definitions)].flatMap(({ netlist }) => linkedCircuitIds(netlist));
    if (isAuthorBusy() || (!saved && !placed.length)) return;
    const revisions = new Map((await client.list()).map(({ id, revision }) => [id, revision]));
    if (isAuthorBusy() || latest.current.active !== active) return;
    const changed = (id: string, known?: string) => revisions.has(id) && revisions.get(id) !== known;
    if (saved && !conflict && changed(saved.id, saved.revision)) {
      if (!draftIsDirty(active, model.getState().draft)) return followSaved(client, saved.id);
      if (!active.hasNewerRevision) setActive({ ...active, hasNewerRevision: true });
    }
    if (placed.some((id) => id !== rootId && changed(id, definitions[id]?.revision))) {
      await model.refreshSubcircuits(client.resolveSubcircuits, rootId);
      savedCircuitsChanged();
    }
  }

  async function followSaved(client: CompanionClient, id: string) {
    const { active } = latest.current;
    const entry = await client.openResolved(id);
    if (isAuthorBusy() || latest.current.active !== active) return;
    const { draft, context } = openedCircuit(entry);
    const followed = await changeDraft(() => model.followSaved(active.baseline!, draft, context));
    flushSync(() => updateDrafts(followed ? { active: savedDraft(entry, client, draft) } : {}));
    if (followed) savedCircuitsChanged();
  }

  useEffect(() => {
    if (!companion?.folder) return;
    let checking = false;
    const timer = setInterval(async () => {
      if (checking) return;
      checking = true;
      await followFolder(companion).catch(() => undefined);
      checking = false;
    }, FOLDER_CHECK_MS);
    return () => clearInterval(timer);
  }, [companion]);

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
