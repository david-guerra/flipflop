import { usesBusFormat, type AuthoringCircuit, type AuthoringComponent, type AuthoringWire, type BusComponent, type CircuitValue, type CircuitValues, type Component, type Kind, type Resolution } from "../../engine/types";
import { type CircuitEngine, type Levels } from "../engine/circuit-engine";
import { arrange, type Arrangement } from "./arrangement";
import {
  addComponent, atWidth, connect, defaultId, disconnect, findComponent, moveComponents, pinKey, reconnect, removeComponents,
  renameComponent, widthOf, wireKey, type Draft, type PinRef,
} from "./circuit-edits";
import { captureBundle, pasteBundle, type Bundle } from "./clipboard";
import { createCommandQueue, type Follow } from "./command-queue";
import {
  bodyCenterX, canDrawDraft, clampOffset, clampPosition, HANDLE_TOP, labelOffset, placementCenter, placementOrigin, pinLocation, type Point,
} from "./layout";
import { componentSelection, sameSelection, selectedComponents, type Selection } from "./selection";
import { recordReading, startHistory, type SignalHistory } from "./signal-history";
import { componentValue, outputValue, sameSignal, signalWidth, withBit, type SignalRef } from "./signals";
import { definitionOf, pinsFor, validBusWidth, type Definitions, type PinDescriptor } from "./subcircuit-pins";

export { atWidth, widthOf } from "./circuit-edits";
export { componentValue, outputValue } from "./signals";
export type { Arrangement } from "./arrangement";
export type { Selection } from "./selection";

const validBusValue = (value: string, width: number) => value.length === width && !/[^01X]/.test(value);
const busValueError = (width: number) => `Enter ${width} bits using 0, 1, or X.`;

/** A pin a pending wire could end on, with the engine's reason for rejecting it, or null when it is valid. */
export interface WireTarget {
  pin: PinRef;
  reason: string | null;
}

/**
 * A wire being drawn from its anchor pin. A pointer wire follows the pointer. A keyboard wire follows the focused
 * pin. `end` is its loose end, `over` the pin under that end, and `targets` the engine's verdict on each other pin,
 * keyed by pin key. Targets stay empty until the engine answers.
 *
 * A wire picked up by one end `replaces` that wire: its anchor is the end that stays, and the engine checks targets
 * without it. A branch drawn from the middle of a wire starts at `start`, where it left that wire.
 */
export interface Wiring {
  anchor: PinRef;
  direction: PinDescriptor["direction"];
  source: "pointer" | "keyboard";
  end: Point;
  over?: PinRef;
  targets: Map<string, WireTarget>;
  snapped?: WireTarget;
  replaces?: AuthoringWire;
  start?: Point;
}

/** A pin or wire that the pointer or keyboard focus rests on, shown with its live value beside `at`. */
export interface Inspection {
  target: { kind: "pin"; pin: PinRef } | { kind: "wire"; wire: AuthoringWire };
  at: Point;
}

/** The parts that can end a wire released on empty canvas, taking the wire's width. */
export type AttachType = "INPUT" | "OUTPUT" | "SPLIT" | "JOIN";

/** A part to end a waiting wire: a port or bus part at the wire's width, or a saved circuit at one of its pins. */
export type AttachChoice =
  | { type: AttachType }
  | { type: "SUBCIRCUIT"; circuitId: string; pin: string; definitions: Definitions; rootId?: string };

/** The built-in parts that can end a waiting wire: an Output or Split after an output pin, an Input or Join before an input. */
export function attachTypes({ direction, width }: Pick<Extract<Interaction, { kind: "attaching" }>, "direction" | "width">): AttachType[] {
  const types: AttachType[] = direction === "output" ? ["OUTPUT", "SPLIT"] : ["INPUT", "JOIN"];
  return width > 1 ? types : types.slice(0, 1);
}

/** What the user is doing on the canvas right now. */
export type Interaction =
  | { kind: "idle" }
  /** The component picker is open. A choice lands at `at`. */
  | { kind: "picking"; at: Point }
  | { kind: "placing"; part: AuthoringComponent; at: Point; context?: DefinitionContext }
  /**
   * A component's ID is being edited on the canvas. `origin` is the component's position, known before a newly
   * placed component passes the engine's check. `text` is what has been typed so far. `rejections` counts the typed
   * IDs the engine has refused, so the field can select the text again for correction.
   */
  | { kind: "renaming"; id: string; /** Where the ID label is on the sheet. */ label: Point; text: string; rejections: number }
  | ({ kind: "wiring" } & Wiring)
  /**
   * A wire released on empty canvas waits at `at` for a part to end it. `anchor` is the pin it started from, with that
   * pin's direction and width.
   */
  | { kind: "attaching"; anchor: PinRef; direction: PinDescriptor["direction"]; width: number; at: Point }
  /**
   * A component is being dragged, with the rest of the selection when it is part of one. The drag becomes one step in
   * the edit history when it ends.
   */
  | { kind: "moving"; id: string }
  /** Copied components wait at `at` to be placed together, keeping the IDs they can. */
  | { kind: "pasting"; bundle: Bundle; at: Point; context: DefinitionContext };

/** Feedback shown beside the interaction that caused it. Each notice has a new `id`. */
export interface Notice {
  id: number;
  message: string;
  at: Point;
  tone: "error" | "info";
}

/** Where keyboard focus should go after a command, such as onto the wire just connected. */
export type FocusTarget = { kind: "canvas" } | { kind: "component"; id: string } | { kind: "input"; id: string }
  | { kind: "wire"; wire: AuthoringWire } | { kind: "pin"; pin: PinRef };

export interface DefinitionContext {
  definitions: Definitions;
  rootId?: string;
}

export interface EditorState extends DefinitionContext {
  /** The browser draft, including a linked draft awaiting repair. */
  draft: Draft;
  /** Signal levels for the draft's components, in netlist order. */
  levels: Levels;
  simulationProblem?: string;
  /** A failed simulation action that kept the previous signal levels. */
  simulationError?: string;
  playing: boolean;
  interaction: Interaction;
  selection: Selection | undefined;
  notice: Notice | undefined;
  canUndo: boolean;
  canRedo: boolean;
  /** A result to report until the selection or interaction changes, such as a toggled input's new value. */
  announcement: string | undefined;
  /** The latest request to move keyboard focus. Each request has a new `id`. */
  focus: { id: number; target: FocusTarget } | undefined;
  /** The pin or wire the pointer or keyboard focus rests on, if any. */
  inspected: Inspection | undefined;
  /** The settled readings of the current simulation run. A new run, such as after Reset or an edit, starts afresh. */
  history: SignalHistory;
  /** Signals the user pinned to watch in the Signals panel, in the order pinned. */
  pinned: readonly SignalRef[];
  /** The signal whose value the user asked to explain. It closes when the selection moves to something else. */
  explaining: SignalRef | undefined;
  /** Milliseconds between clock steps during playback. */
  clockInterval: number;
  /** What the placement this circuit was opened from receives in its parent. Unset for a circuit opened on its own. */
  parentInputs: CircuitValues | undefined;
}

/** The parent's values for the open circuit's inputs. An input that was renamed or resized since no longer has one. */
function fittingParentInputs({ draft, parentInputs = {} }: Pick<EditorState, "draft" | "parentInputs">): CircuitValues {
  return Object.fromEntries(draft.netlist.components.flatMap((part) => {
    if (part.type !== "INPUT" || !Object.hasOwn(parentInputs, part.id)) return [];
    const value = parentInputs[part.id];
    return String(value).length === widthOf(part) ? [[part.id, value]] : [];
  }));
}

/** Whether the open circuit's inputs still read what its placement receives, or undefined when nothing comes from a parent. */
export function followsParentInputs(state: EditorState): boolean | undefined {
  if (state.simulationProblem) return;
  const inputs = Object.entries(fittingParentInputs(state));
  if (inputs.length === 0) return;
  return inputs.every(([id, value]) => componentValue(state.levels, findComponent(state.draft, id)!) === value);
}

/** The value a wire carries from its source pin, and that pin's width. */
export function wireValue({ draft, definitions, levels }: EditorState, { from }: AuthoringWire): { value: CircuitValue; width: number } {
  const part = findComponent(draft, from.component)!;
  const width = pinsFor(part, definitionOf(part, definitions)).find(({ id, direction }) => id === from.pin && direction === "output")?.width ?? 1;
  return { value: outputValue(levels, part, from, width), width };
}

/** Whether the draft has a CLOCK, so it can use clock steps and clock playback. */
export function hasClock({ draft }: EditorState): boolean {
  return draft.netlist.components.some(({ type }) => type === "CLOCK");
}

export function canRunClock(state: EditorState): boolean {
  return state.simulationProblem === undefined && hasClock(state);
}

/** Whether Reset has a live input or clock to restore in a running simulation. */
export function canResetSimulation({ draft, simulationProblem }: EditorState): boolean {
  return simulationProblem === undefined && draft.netlist.components.some(({ type }) => type === "INPUT" || type === "CLOCK");
}

/** "1 component", "3 components". */
export const componentCount = (count: number) => `${count} component${count === 1 ? "" : "s"}`;

export function placementLabel({ part, context }: Extract<Interaction, { kind: "placing" }>) {
  if ("width" in part) return `${part.width}-bit ${part.type}`;
  if (part.type === "SUBCIRCUIT") return context?.definitions[part.circuitId]?.name ?? part.type;
  return part.type;
}

/** A sentence for the status line describing what the user can do next. */
export function statusText(state: EditorState): string {
  const { draft, interaction, selection, announcement, simulationProblem, simulationError } = state;
  if (simulationProblem) return `Simulation paused. ${simulationProblem}${announcement ? ` · ${announcement}` : ""}`;
  if (simulationError) return simulationError;
  if (interaction.kind === "placing") return `Click or tap to place ${placementLabel(interaction)}. Press Esc to cancel.`;
  if (interaction.kind === "pasting") {
    return `Click or tap to place ${componentCount(interaction.bundle.components.length)}. Press Esc to cancel.`;
  }
  if (interaction.kind === "picking") return "Choose a component to place it at the pointer.";
  if (interaction.kind === "renaming") return "Type an ID, then press Enter. Press Esc to keep the current ID.";
  if (interaction.kind === "wiring" && interaction.replaces) {
    return "Drop the wire’s loose end on a highlighted pin to reconnect it. Press Esc to keep the wire as it was.";
  }
  if (interaction.kind === "wiring") return `Connect ${pinKey(interaction.anchor)} to a highlighted pin. Press Esc to cancel.`;
  if (interaction.kind === "attaching") return "Choose a part to end the wire. Press Esc to cancel.";
  if (announcement) return announcement;
  if (selection?.kind === "wire") {
    return `${pinKey(selection.wire.from)} → ${wireKey(selection.wire)} carries ${wireValue(state, selection.wire).value}.`;
  }
  if (selection?.kind === "component") return `${selection.id} selected.`;
  if (selection?.kind === "components") return `${selection.ids.length} components selected.`;
  if (draft.netlist.components.length === 0) return "Choose a part from the dock, or press A to find one.";
  return "Drag a component to move it. Drag from a pin to wire it.";
}

/**
 * The browser editor without its interface: the browser draft, the selection, the current interaction, and the
 * undo history. It validates circuit edits and lets users repair unresolved drafts. It has no React or DOM
 * dependencies, so the panels and the canvas renderer only read its state and issue its commands.
 *
 * Commands that work on the draft or ask the engine run in order. Play and Pause change playback immediately.
 * Reset pauses playback immediately and waits its turn to replace the simulation.
 */
export interface EditorModel {
  getState(): EditorState;
  /** Calls `listener` after every change to the state. Returns a function that stops the calls. */
  subscribe(listener: () => void): () => void;
  /** The signal on a component's output, or X when the component is unknown. */
  signalOf(id: string): CircuitValue;
  /** Resolves once every command issued so far has finished and the engine has answered every question. */
  settled(): Promise<void>;
  /**
   * Opens a saved draft in a fresh simulation and starts a new edit history. With `keepParents`, it takes the place of
   * the open circuit, and Back still returns to that circuit's parent.
   */
  openDraft(draft: Draft, context?: DefinitionContext, keepParents?: boolean): Promise<void>;
  /** Keeps the current circuit edits and history after leaving the canvas. */
  captureDraft(): Promise<DraftSession>;
  /** Reopens a retained draft with the latest saved definitions and a fresh paused simulation. */
  reopenDraft(session: DraftSession, resolve: ResolveSubcircuits, rootId?: string, placementId?: string): Promise<void>;
  /**
   * Opens a saved circuit from a placement, keeping the parent draft and paused run available for Back. Its inputs
   * start with the values the placement receives there.
   */
  openSubcircuit(placementId: string, draft: Draft, context: DefinitionContext): Promise<void>;
  /** Returns one or more levels, resolving only the destination's draft and edit history. */
  returnToParent(resolve: ResolveSubcircuits, savedParentId?: string, levels?: number): Promise<void>;
  /** Releases the paused ancestors without interrupting the open circuit. */
  clearParents(): Promise<void>;
  /** Returns keyboard focus to the selected item or the canvas. */
  focusSelection(): void;
  focusCanvas(): void;
  focusInput(id: string): void;
  /** Resolves the latest definitions for the draft and its edit history. */
  refreshSubcircuits(resolve: ResolveSubcircuits, rootId?: string): Promise<void>;
  /**
   * Returns a function that gives the current ID of a component named now. A gesture that starts on a component
   * uses it to reach that component after a rename that was still being checked when the gesture began.
   */
  followRenames(): Follow;

  /** Opens the component picker at a canvas point, ending any rename or wire first. */
  openPicker(at: Point): void;
  /**
   * Opens the picker without a double-click, beside the selected component or at the center of the visible canvas.
   * The spot moves down past components it would cover.
   */
  openPickerNear(where: { viewCenter: Point }): void;
  /** Closes the picker. With `returnFocus`, keyboard focus goes back to the canvas. */
  closePicker(returnFocus?: boolean): void;
  /** Places the waiting part at a canvas point. With `again`, the same part and width wait to be placed again, unnamed. */
  placePreview(at: Point, again?: boolean): Promise<void>;
  /** Preview at the supplied point, or commit at the open picker when omitted. */
  place(kind: Kind | "LOW", previewAt?: Point): Promise<void>;
  placeBus(kind: BusComponent["type"], width: number, previewAt?: Point): Promise<void>;
  /** Changes the width of the INPUT, OUTPUT, SPLIT, or JOIN being placed. One bit makes an ordinary input or output. */
  setPlacementWidth(width: number): Promise<void>;
  /** Places a saved circuit using the definitions resolved for this draft. */
  placeSubcircuit(circuitId: string, definitions: Definitions, rootId?: string, previewAt?: Point): Promise<void>;

  /**
   * Applies an edit that points a placement at a newly saved circuit, as one step in the edit history, and selects the
   * placement. The simulation pauses if the placement's wires no longer fit.
   */
  linkPlacement(id: string, edit: (draft: Draft) => Draft, definitions: Definitions): Promise<void>;

  startRename(id: string): void;
  /** Records the ID typed so far. It applies at once, so a text field can show it as typed. */
  editName(text: string): void;
  /** Applies the typed ID. Resolves false and keeps the field open when the engine rejects it. */
  commitRename(): Promise<boolean>;
  /** Closes the field and keeps the current ID. */
  cancelRename(): void;
  /**
   * Ends a pending rename before another action starts. A valid ID is kept. An invalid one is discarded and its
   * reason stays visible.
   */
  settleRename(): Promise<void>;

  /**
   * Starts a wire from a pin and asks the engine which other pins could take it. A connected input pin, or the output
   * pin of a wire the user selected, picks up that wire's end instead, so the wire can move to another pin. A wire
   * selected because it was just drawn does not count, so the next wire from its output pin fans the signal out.
   */
  startWiring(anchor: PinRef, source: Wiring["source"]): Promise<void>;
  /**
   * Starts a new wire from the output pin that drives `wire`, so it joins the same signal. `start` is where a drag
   * left the wire, which the pending wire is drawn from.
   */
  branchFrom(wire: AuthoringWire, source: Wiring["source"], start?: Point): Promise<void>;
  /** Moves the loose end of the pending wire, over a pin or empty canvas. */
  aimWiring(end: Point, over?: PinRef): void;
  /**
   * Connects the pending wire to a pin, or moves a picked-up wire's end there, as one step in the edit history.
   * Without a pin, or on a pin the engine rejects, the circuit stays as it was.
   */
  finishWiring(target: PinRef | undefined, at: Point): Promise<void>;
  /**
   * Ends the pending wire on empty canvas. A new wire waits there for a part to end it. A picked-up wire keeps the
   * end it had.
   */
  dropWire(at: Point): Promise<void>;
  /**
   * Ends the waiting wire on a new part, as one step in the edit history that the engine checks. The part's pin sits
   * where the wire was released, on the anchor's row when that is close, and the part takes the wire's width. It
   * becomes the selection.
   */
  attach(choice: AttachChoice): Promise<void>;
  /** Starts a keyboard wire from a pin, finishes the pending wire there, or cancels it on its own anchor. */
  activatePin(pin: PinRef): Promise<void>;
  /** Shows a pin or wire with its live value, or hides it. */
  inspect(inspection: Inspection | undefined): void;

  /**
   * Moves a component during a drag. A component that is part of the selection takes the rest of the selection with
   * it. Any other becomes the selection. The layout needs no engine check, so the move shows at once.
   */
  dragComponent(id: string, to: Point): void;
  /** Ends a drag. */
  dropComponent(): void;
  /** Moves a component by whole grid steps, as one step in the edit history. */
  nudgeComponent(id: string, steps: Point): void;
  /** Moves the selected components by whole grid steps, as one step in the edit history. */
  nudgeSelection(steps: Point): void;
  /** Lines the selected components up, or spaces them evenly, as one step in the edit history. */
  arrangeSelection(arrangement: Arrangement): void;

  undo(): Promise<void>;
  redo(): Promise<void>;

  select(selection: Selection | undefined): void;
  /** Selects these components: one as a single selection, more together, or none to clear the selection. */
  selectComponents(ids: readonly string[]): void;
  /** Adds a component to the selection, or takes it out when it is already selected. */
  toggleSelected(id: string): void;
  /** Selects every component while nothing else is under way. */
  selectAll(): void;
  /** Removes the selected components with their wires, or the selected wire, as one step in the edit history. */
  removeSelection(): Promise<void>;

  /** Copies the selected components and the wires between them to the editor's clipboard. */
  copySelection(): void;
  /** Copies the selected components, then removes them as one step in the edit history. */
  cutSelection(): Promise<void>;
  /** Starts placing the copied components, waiting at a canvas point. */
  paste(at: Point): void;
  /** Starts placing a copy of the selected components, leaving the clipboard as it is. */
  duplicateSelection(at: Point): void;
  /**
   * Places the components waiting to be pasted, centered at a canvas point, as one step in the edit history that the
   * engine checks. They become the selection. With `again`, another copy waits to be placed.
   */
  placePaste(at: Point, again?: boolean): Promise<void>;

  /** Flips an INPUT between 0 and 1. An unknown input becomes 1. */
  toggleInput(id: string): Promise<void>;
  /** Changes the declared initial signal of an INPUT or DFF and records the edit. */
  setInitial(id: string, initial: CircuitValue): Promise<void>;
  /** Sets an INPUT's live value from its bits, such as "10X1" on a bus, or "0", "1", or "X" on a single bit. */
  setInputValue(id: string, value: string): Promise<void>;
  /** Sets one live input bit without overwriting other pending bit edits. */
  setInputBit(id: string, bit: number, level: "0" | "1" | "X"): Promise<void>;
  /**
   * Changes the width of an unconnected INPUT, OUTPUT, SPLIT, or JOIN. An INPUT or OUTPUT can become one bit, which
   * makes it an ordinary input or output. A connected component keeps its width and the notice says why.
   */
  setWidth(id: string, width: number): Promise<void>;
  /** Toggles every CLOCK once and settles the running circuit. */
  stepClock(): Promise<void>;
  /** Repeats clock steps from the current simulation state. */
  playClock(): void;
  /** Stops starting automatic clock steps, even while the engine is still answering. */
  pauseClock(): void;
  /** Pauses clock playback while it plays, and plays it otherwise. */
  toggleClockPlayback(): void;
  /**
   * Pauses playback and starts a fresh simulation when Reset applies, from the draft's declared signals or, in a
   * circuit opened from a placement, from the parent's values.
   */
  resetSimulation(): Promise<void>;
  /** Sets the time between clock steps during playback. Playback that is running keeps going at the new pace. */
  setClockInterval(milliseconds: number): void;

  /** Pins a signal to watch it in the Signals panel, or unpins it. */
  togglePinned(signal: SignalRef): void;
  /** Explains why a signal of the selection has its value, or closes the explanation. */
  explain(signal: SignalRef | undefined): void;

  /** Backs out of one thing at a time: the picker, a placement or paste, a rename, a pending wire, then the selection. */
  backOut(): void;
  /** Hides a notice once it has been shown long enough. A newer notice stays. */
  dismissNotice(id: number): void;
}

/** The distance one arrow key moves a component. */
export const GRID_STEP = 12;

/** How far from its anchor's row a part attached to a wire may land and still take that row, in canvas units. */
const ROW_SNAP_REACH = 12;

/** The time between clock steps during playback, unless the user picks another pace. */
const DEFAULT_CLOCK_INTERVAL_MS = 500;
const EMPTY: Draft = { netlist: { components: [], wires: [] }, positions: new Map() };

interface Playback {
  timer?: ReturnType<typeof setTimeout>;
}

/** A change of component ID. */
interface Rename { from: string; to: string }

/** One circuit edit in the history. `renamed` records a component whose ID the edit changed. */
interface Step {
  before: Draft;
  after: Draft;
  renamed?: Rename;
  busInitialOnly?: true;
}

export interface DraftSession {
  draft: Draft;
  selection: EditorState["selection"];
  inputs: CircuitValues;
  undoSteps: readonly Step[];
  redoSteps: readonly Step[];
}

type ResolveSubcircuits = (circuitIds: string[], rootId?: string) => Promise<Definitions>;

interface ParentDraft {
  state: EditorState;
  placementId: string;
  inputs: CircuitValues;
  undoSteps: Step[];
  redoSteps: Step[];
}

const followPin = (follow: Follow, pin: PinRef): PinRef => ({ ...pin, component: follow(pin.component) });
/** What a selection is about: one component, one wire, or several components. */
const selectionTarget = (selection: Selection | undefined) => selection?.kind === "component" ? selection.id
  : selection?.kind === "wire" ? `${pinKey(selection.wire.from)}>${wireKey(selection.wire)}` : selection?.kind;
const samePoint = (a: Point | undefined, b: Point | undefined) => a?.x === b?.x && a?.y === b?.y;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const linkedCircuitIds = (netlist: AuthoringCircuit) => netlist.components.flatMap((part) =>
  part.type === "SUBCIRCUIT" ? [part.circuitId] : []);

function draftAndHistoryCircuitIds(draft: Draft, undoSteps: readonly Step[], redoSteps: readonly Step[]) {
  const drafts = [draft, ...[...undoSteps, ...redoSteps].flatMap(({ before, after }) => [before, after])];
  return [...new Set(drafts.flatMap(({ netlist }) => linkedCircuitIds(netlist)))];
}

/** Creates the editor model for an empty canvas. `engine` validates every edit and runs the simulation. */
export function createEditorModel(engine: CircuitEngine): EditorModel {
  const initialLevels = { signals: {}, pins: {} };
  let state: EditorState = {
    draft: EMPTY, definitions: {}, levels: initialLevels, interaction: { kind: "idle" }, selection: undefined, notice: undefined,
    playing: false, canUndo: false, canRedo: false, announcement: undefined, focus: undefined, inspected: undefined,
    history: startHistory(initialLevels), pinned: [], explaining: undefined,
    clockInterval: DEFAULT_CLOCK_INTERVAL_MS, parentInputs: undefined,
  };
  const listeners = new Set<() => void>();
  const queue = createCommandQueue();
  const run = queue.run;
  let playback: Playback | undefined;
  let undoSteps: Step[] = [];
  let redoSteps: Step[] = [];
  const parents: ParentDraft[] = [];
  /** The draft before the current drag. */
  let dragStart: Draft | undefined;
  /** A component placed by the picker whose first naming is still open. Its ID joins the placement's step. */
  let naming: { id: string; step: Step } | undefined;
  /** Engine questions that only decorate the canvas, which commands need not wait for. */
  let lookups: Promise<unknown> = Promise.resolve();
  let notices = 0;
  let focusRequests = 0;
  let draftVersion = 0;
  let refreshRequests = 0;
  /** Keep live inputs available for repair while the paused canvas displays unknown values. */
  let pausedInputs: CircuitValues | undefined;
  /** The components last copied or cut. It outlasts the draft, so they can be pasted into another circuit. */
  let clipboard: Bundle | undefined;
  /**
   * The wire selection the user chose by clicking or pressing on a wire. Only that selection lets its output pin pick
   * up the wire's source end, so a wire selected just after it was drawn still fans out from the same pin.
   */
  let chosenWire: Selection | undefined;

  function update(changes: Partial<EditorState>) {
    if (changes.draft) draftVersion++;
    // An announcement lasts until the user selects or starts something else. The steps of a drag do not end it.
    const moveOn = "selection" in changes || ("interaction" in changes && changes.interaction?.kind !== "moving");
    const nextInteraction = changes.interaction?.kind;
    // A wire's pending target lookup can update the interaction after a clock step fails.
    const newInteraction = nextInteraction !== undefined && nextInteraction !== "moving" && nextInteraction !== state.interaction.kind;
    const newSelection = "selection" in changes && changes.selection !== state.selection;
    // An explanation belongs to the selected component or wire, and closes when the selection moves on.
    const retarget = newSelection && !("explaining" in changes) && selectionTarget(changes.selection) !== selectionTarget(state.selection);
    state = {
      ...state,
      ...(moveOn && { announcement: undefined }),
      ...(retarget && { explaining: undefined }),
      ...((newInteraction || newSelection || changes.announcement !== undefined) && { simulationError: undefined }),
      ...changes,
    };
    for (const listener of listeners) listener();
  }

  function playClock() {
    if (playback || !canRunClock(state)) return;
    const session: Playback = {};
    playback = session;
    scheduleClockStep(session);
    update({ playing: true, announcement: undefined, simulationError: undefined });
  }

  function pauseClock() {
    if (!playback) return;
    clearTimeout(playback.timer);
    playback = undefined;
    update({ playing: false });
  }

  function scheduleClockStep(session: Playback) {
    session.timer = setTimeout(async () => {
      // Check inside the queue too, in case Pause ran while another command held the engine.
      await run(() => {
        if (playback === session) return advanceClock();
      });
      if (playback === session) scheduleClockStep(session);
    }, state.clockInterval);
  }

  /**
   * Runs a simulation action and shows its settled levels. `reading` adds them to the history: a clock step or an
   * input change with its label, or a fresh history after Reset.
   */
  async function simulate(
    action: () => Promise<Levels>, announcement: string | undefined, failure: string,
    reading: { kind: "clock" | "input"; label: string } | "reset",
  ) {
    if (state.simulationProblem) return;
    try {
      const levels = await action();
      const history = reading === "reset" ? startHistory(levels, "Reset")
        : recordReading(state.history, state.draft.netlist, levels, reading.kind, reading.label);
      update({ levels, history, simulationError: undefined, ...(announcement !== undefined && { announcement }) });
    } catch (error) {
      pauseClock();
      update({ simulationError: `${failure}: ${messageOf(error)}` });
    }
  }

  function advanceClock(announcement?: string) {
    return simulate(() => engine.stepClock(), announcement, "Clock step failed", { kind: "clock", label: "" });
  }

  /** Apply each edit to the settled input, including any earlier bit edits still queued when it was made. */
  function changeInput(id: string, edit: (current: string) => string, failure = "Could not set") {
    return run((follow) => {
      const current = follow(id);
      const index = state.draft.netlist.components.findIndex((part) => part.id === current);
      const part = state.draft.netlist.components[index];
      if (part?.type !== "INPUT") return;
      const before = String(componentValue(state.levels, part));
      const bits = edit(before);
      if (bits === before) return;
      if (!validBusValue(bits, widthOf(part))) {
        notify(busValueError(widthOf(part)), belowNameField(current));
        return;
      }
      const value = bits === "1" ? 1 : bits === "0" ? 0 : bits;
      return simulate(() => engine.setInputs({ [current]: value }), `${current} is ${value}.`, `${failure} ${current}`,
        { kind: "input", label: `${current} = ${value}` });
    });
  }

  function carriedInputs(next: AuthoringCircuit, renamed?: Rename): CircuitValues {
    const previous = new Map(state.draft.netlist.components.map((part, index) => [part.id, { part, index }]));
    return Object.fromEntries(next.components.flatMap((part) => {
      if (part.type !== "INPUT") return [];
      const { id, initial } = part;
      const before = previous.get(id === renamed?.to ? renamed.from : id);
      if (before?.part.type !== "INPUT" || before.part.initial !== initial
        || ("width" in before.part ? before.part.width : 1) !== ("width" in part ? part.width : 1)) return [];
      const live = pausedInputs ? (Object.hasOwn(pausedInputs, before.part.id) ? pausedInputs[before.part.id] : undefined)
        : componentValue(state.levels, before.part);
      return live === undefined ? [] : [[id, live]];
    }));
  }

  async function simulateDraft(
    netlist: AuthoringCircuit,
    context: DefinitionContext,
    inputs: CircuitValues,
    { allowPaused = false, preserveRun = false } = {},
  ): Promise<Pick<EditorState, "levels" | "simulationProblem" | "simulationError"> & Partial<Pick<EditorState, "history">>> {
    const resolution = resolvedFor(netlist, context);
    try {
      const { levels, preservedRun } = preserveRun
        ? await engine.refresh(netlist, inputs, resolution)
        : { levels: await engine.load(netlist, inputs, resolution), preservedRun: false };
      if (!preservedRun) pauseClock();
      pausedInputs = undefined;
      // A run that carries on keeps its history. A new run starts one.
      return { levels, simulationProblem: undefined, simulationError: undefined, ...(!preservedRun && { history: startHistory(levels) }) };
    } catch (error) {
      const keepDraft = allowPaused && resolution !== undefined;
      if (preserveRun || keepDraft) pauseClock();
      if (!keepDraft) throw error;
      pausedInputs = inputs;
      const levels = { signals: {}, pins: {} };
      return { levels, simulationProblem: messageOf(error), simulationError: undefined, history: startHistory(levels) };
    }
  }

  /**
   * The pinned signals and the explained signal once `next` is the draft: they follow a renamed component, and a
   * signal whose component or pin is gone drops out.
   */
  function keptSignals(next: Draft, definitions: Definitions, renamed?: Rename): Partial<Pick<EditorState, "pinned" | "explaining">> {
    const keep = (signal: SignalRef) => {
      const moved = signal.component === renamed?.from ? { ...signal, component: renamed.to } : signal;
      return signalWidth(next, definitions, moved) === undefined ? undefined : moved;
    };
    const pinned = state.pinned.flatMap((signal) => keep(signal) ?? []);
    const explaining = state.explaining && keep(state.explaining);
    return {
      pinned,
      ...(explaining !== state.explaining && { explaining }),
    };
  }

  function resolvedFor(netlist: AuthoringCircuit, { definitions, rootId }: DefinitionContext): Resolution | undefined {
    const reachable = new Set(linkedCircuitIds(netlist));
    if (reachable.size === 0 && !usesBusFormat(netlist)) return;
    const used = new Map<string, AuthoringCircuit>();
    for (const id of reachable) {
      if (id === rootId || !Object.hasOwn(definitions, id)) continue;
      const { netlist: child } = definitions[id];
      used.set(id, child);
      for (const childId of linkedCircuitIds(child)) reachable.add(childId);
    }
    return { rootId, definitions: Object.fromEntries(used) };
  }

  /**
   * Makes `next` the draft. A changed netlist must first pass the engine's validation, which also restarts the
   * simulation with the current input values, following a renamed input. Returns the engine's reason on rejection.
   */
  async function applyDraft(
    next: Draft,
    renamed?: Rename,
    context: DefinitionContext = state,
    allowPaused = false,
  ): Promise<string | null> {
    if (next.netlist === state.draft.netlist) {
      update({ draft: next });
      return null;
    }
    let simulation: Awaited<ReturnType<typeof simulateDraft>>;
    try {
      simulation = await simulateDraft(next.netlist, context, carriedInputs(next.netlist, renamed), { allowPaused });
    } catch (error) {
      return messageOf(error);
    }
    if (renamed) queue.renamed(renamed.from, renamed.to);
    const selection = keptSelection(next, renamed);
    const { definitions, rootId } = context;
    update({
      draft: next, ...simulation, definitions, rootId, ...keptSignals(next, definitions, renamed),
      ...(selection !== state.selection && { selection }),
    });
    return null;
  }

  function showHistory() {
    update({ canUndo: undoSteps.length > 0, canRedo: redoSteps.length > 0 });
  }

  function record(step: Step) {
    undoSteps.push(step);
    redoSteps.length = 0;
    naming = undefined;
    showHistory();
  }

  /** Validates a circuit edit with the engine and adds it to the history. Returns the engine's reason on rejection. */
  async function commit(next: Draft, renamed?: Rename, context?: DefinitionContext, allowPaused = false): Promise<string | null> {
    const before = state.draft;
    const reason = await applyDraft(next, renamed, context, allowPaused);
    if (reason === null) record({ before, after: next, renamed });
    return reason;
  }

  /** Ends a drag, recording it when the component ended up somewhere new. */
  function drop() {
    if (state.interaction.kind !== "moving") return;
    const { id } = state.interaction;
    update({ interaction: { kind: "idle" } });
    const before = dragStart!;
    dragStart = undefined;
    if (samePoint(before.positions.get(id), state.draft.positions.get(id))) update({ draft: before });
    else record({ before, after: state.draft });
  }

  /** The selection after the draft changes, or undefined when its component or wire is gone. */
  function keptSelection(draft: Draft, renamed?: Rename): Selection | undefined {
    const { selection } = state;
    const rename = (id: string) => (id === renamed?.from ? renamed.to : id);
    if (selection?.kind === "component") {
      const id = rename(selection.id);
      if (!findComponent(draft, id)) return undefined;
      return id === selection.id ? selection : { kind: "component", id };
    }
    if (selection?.kind === "components") {
      const kept = componentSelection(selection.ids.map(rename).filter((id) => findComponent(draft, id)));
      return sameSelection(kept, selection) ? selection : kept;
    }
    if (selection?.kind === "wire") {
      const from = rename(selection.wire.from.component);
      const key = pinKey({ ...selection.wire.to, component: rename(selection.wire.to.component) });
      const wire = draft.netlist.wires.find((candidate) => candidate.from.component === from
        && candidate.from.pin === selection.wire.from.pin && wireKey(candidate) === key);
      if (!wire) return undefined;
      return wire === selection.wire ? selection : { kind: "wire", wire };
    }
    return undefined;
  }

  /**
   * Puts back the draft from one side of a step, then moves the step to the other stack. The history stays as it
   * was if the engine refuses a flat netlist. Linked history can be repaired if refreshed definitions invalidate it.
   */
  async function travel(from: Step[], to: Step[], side: "before" | "after") {
    drop();
    const step = from.at(-1);
    if (!step) return;
    update({ interaction: { kind: "idle" } });
    const renamed = step.renamed && (side === "after" ? step.renamed : { from: step.renamed.to, to: step.renamed.from });
    if (step.busInitialOnly) {
      pauseClock();
      update({ draft: step[side] });
    } else {
      const reason = await applyDraft(step[side], renamed, state, true);
      if (reason !== null) {
        notify(`The editor could not ${side === "before" ? "undo" : "redo"} the last change: ${reason}`, { x: 24, y: 24 });
        return;
      }
    }
    to.push(from.pop()!);
    naming = undefined;
    showHistory();
  }

  function focus(target: FocusTarget) {
    update({ focus: { id: ++focusRequests, target } });
  }

  function notify(message: string, at: Point, tone: Notice["tone"] = "error") {
    const { notice } = state;
    // A pointer hovering one pin keeps its notice rather than raising the same one again.
    if (notice?.message === message && notice.tone === tone && samePoint(notice.at, at)) return;
    update({ notice: { id: ++notices, message, at, tone } });
  }

  /** Just below the field that edits a component's ID. */
  function belowNameField(id: string): Point {
    const { x, y } = state.draft.positions.get(id)!;
    return { x: x + bodyCenterX(findComponent(state.draft, id)!.type), y: y + HANDLE_TOP + 21 };
  }

  const locate = (pin: PinRef) => pinLocation(state.draft, state.definitions, pin);

  function pinsOf(part: AuthoringComponent) {
    return pinsFor(part, definitionOf(part, state.definitions));
  }

  function pinFor({ component, pin }: PinRef) {
    const part = findComponent(state.draft, component);
    return part && pinsOf(part).find(({ id }) => id === pin);
  }

  function wireBetween({ anchor, direction }: Pick<Wiring, "anchor" | "direction">, target: PinRef): AuthoringWire {
    return direction === "output" ? { from: anchor, to: target } : { from: target, to: anchor };
  }

  function wiring() {
    return state.interaction.kind === "wiring" ? state.interaction : undefined;
  }

  function renaming() {
    return state.interaction.kind === "renaming" ? state.interaction : undefined;
  }

  /** Moves the loose end of the pending wire and previews the pin under it. */
  function aim(end: Point, over: PinRef | undefined) {
    const current = wiring();
    if (!current) return;
    const snapped = over && current.targets.get(pinKey(over));
    update({ interaction: { ...current, end, over, snapped } });
    if (!snapped) {
      update({ notice: undefined });
      return;
    }
    const { pin, reason } = snapped;
    const { from, to } = wireBetween(current, pin);
    notify(reason ?? `${current.replaces ? "Reconnect" : "Connect"} ${pinKey(from)} to ${pinKey(to)}`, locate(pin), reason ? "error" : "info");
  }

  /**
   * Starts a wire from a pin. Unless `fresh`, a press on a connected input pin, or on the output pin of a wire the user
   * selected, picks up that wire's end: the other end stays as the anchor.
   */
  function startWiring(pressed: PinRef, source: Wiring["source"], { fresh = false, start }: { fresh?: boolean; start?: Point } = {}) {
    const descriptor = pinFor(pressed);
    if (!descriptor || state.simulationProblem) return;
    const { selection, draft } = state;
    const replaces = fresh ? undefined : descriptor.direction === "input"
      ? draft.netlist.wires.find((wire) => wireKey(wire) === pinKey(pressed))
      : selection?.kind === "wire" && selection === chosenWire && pinKey(selection.wire.from) === pinKey(pressed) ? selection.wire : undefined;
    const started: Interaction = {
      kind: "wiring", source, end: locate(pressed), targets: new Map(), start,
      ...(replaces
        ? { anchor: descriptor.direction === "input" ? replaces.from : replaces.to, direction: descriptor.direction === "input" ? "output" : "input", replaces }
        : { anchor: pressed, direction: descriptor.direction }),
    };
    update({ interaction: started, selection: undefined, notice: undefined });
    checkTargets(started);
  }

  function checkTargets(started: Wiring) {
    const { draft } = state;
    const { anchor, replaces } = started;
    // A picked-up wire's targets are checked as if it were gone, so its own pins and its feedback do not count.
    const netlist = replaces ? disconnect(draft, replaces).netlist : draft.netlist;
    const pins = draft.netlist.components.flatMap((part) => pinsOf(part)
      .map(({ id: pin }) => ({ component: part.id, pin }))
      .filter((pin) => pinKey(pin) !== pinKey(anchor)));
    // The verdicts only decorate the pins, so other commands need not wait for them.
    const lookup = engine.checkWires(netlist, pins.map((pin) => wireBetween(started, pin)), resolvedFor(netlist, state)).then((reasons) => {
      const current = wiring();
      if (current?.anchor !== anchor || state.draft.netlist !== draft.netlist) return;
      const targets = new Map(pins.map((pin, index) => [pinKey(pin), { pin, reason: reasons[index] }]));
      update({ interaction: { ...current, targets } });
      aim(current.end, current.over);
    }, () => undefined);
    lookups = Promise.all([lookups, lookup]);
  }

  function applyRefreshedDefinitions(context: DefinitionContext, simulation: Awaited<ReturnType<typeof simulateDraft>>) {
    let interaction = state.interaction;
    const wasWiring = interaction.kind === "wiring";
    if ((interaction.kind === "placing" || interaction.kind === "pasting") && interaction.context) {
      interaction = { ...interaction, context: { ...context, definitions: { ...interaction.context.definitions, ...context.definitions } } };
    }
    if (interaction.kind === "wiring") {
      const { anchor } = interaction;
      const part = findComponent(state.draft, anchor.component);
      const direction = part && pinsFor(part, definitionOf(part, context.definitions))
        .find(({ id }) => id === anchor.pin)?.direction;
      interaction = simulation.simulationProblem || direction !== interaction.direction
        ? { kind: "idle" }
        : { ...interaction, anchor: { ...anchor }, targets: new Map(), snapped: undefined };
    }
    update({
      ...context, ...simulation, ...keptSignals(state.draft, context.definitions), interaction, ...(wasWiring && { notice: undefined }),
      announcement: simulation.simulationProblem ? undefined : "Subcircuits refreshed.",
    });
    if (interaction.kind === "wiring") checkTargets(interaction);
  }

  /**
   * Ends the pending wire on a pin. Without a valid pin the wire is canceled, or a picked-up wire keeps its old end,
   * and the circuit stays as it was.
   */
  async function finishWiring(end: PinRef | undefined, at: Point) {
    const current = wiring();
    if (!current) return;
    const { anchor, replaces } = current;
    update({ interaction: { kind: "idle" } });
    if (!end || !pinFor(end) || pinKey(end) === pinKey(anchor)) {
      notify(replaces ? "Wire kept as it was. Release on a highlighted pin to reconnect it."
        : "Wire canceled. Release on a highlighted pin to connect.", at, "info");
      return;
    }
    const wire = wireBetween(current, end);
    const unchanged = replaces && pinKey(replaces.from) === pinKey(wire.from) && wireKey(replaces) === wireKey(wire);
    if (!unchanged) {
      const reason = await commit(replaces ? reconnect(state.draft, replaces, wire) : connect(state.draft, wire));
      if (reason !== null) {
        notify(reason, locate(end));
        return;
      }
    }
    const kept = state.draft.netlist.wires.find((candidate) => wireKey(candidate) === wireKey(wire)) ?? wire;
    update({ selection: { kind: "wire", wire: kept }, notice: undefined });
    focus({ kind: "wire", wire: kept });
  }

  /** Waits for a part to end the pending wire where it was released on empty canvas. */
  function dropWire(at: Point) {
    const current = wiring();
    if (!current) return;
    const width = pinFor(current.anchor)?.width;
    if (current.replaces || width === undefined) return finishWiring(undefined, at);
    const { anchor, direction } = current;
    update({ interaction: { kind: "attaching", anchor, direction, width, at }, notice: undefined });
  }

  /** Adds the chosen part with its pin where the waiting wire was released, connected to the wire's anchor. */
  async function attach(choice: AttachChoice) {
    const attaching = state.interaction.kind === "attaching" ? state.interaction : undefined;
    if (!attaching || !pinFor(attaching.anchor)) return;
    const { anchor, direction, width, at } = attaching;
    // Keep every placement of a saved circuit on the revision already loaded in this draft.
    const context = choice.type === "SUBCIRCUIT"
      ? { definitions: { ...choice.definitions, ...state.definitions }, rootId: choice.rootId ?? state.rootId } : state;
    const id = defaultId(state.draft, choice.type);
    const part = choice.type === "SUBCIRCUIT" ? { id, type: choice.type, circuitId: choice.circuitId } : atWidth({ id, type: choice.type }, width);
    const descriptor = part && pinsFor(part, definitionOf(part, context.definitions)).find((pin) => pin.direction !== direction
      && pin.width === width && !pin.unavailable && (choice.type !== "SUBCIRCUIT" || pin.id === choice.pin));
    if (!part || !descriptor) return;
    // A pin released close to the anchor's row takes that row, so the wire runs straight.
    const row = locate(anchor).y;
    const y = Math.abs(at.y - row) <= ROW_SNAP_REACH ? row : at.y;
    const origin = clampPosition({ x: at.x - descriptor.offset.x, y: y - descriptor.offset.y });
    const wire = wireBetween(attaching, { component: id, pin: descriptor.id });
    const reason = await commit(connect(addComponent(state.draft, part, origin), wire), undefined, context);
    update({ interaction: { kind: "idle" } });
    if (reason !== null) {
      notify(reason, at);
      return;
    }
    update({ selection: { kind: "component", id }, notice: undefined });
    focus({ kind: "component", id });
  }

  function startRename(
    id: string,
    origin = state.draft.positions.get(id)!,
    type = findComponent(state.draft, id)!.type,
  ) {
    const offset = labelOffset(type);
    update({
      interaction: { kind: "renaming", id, label: { x: origin.x + offset.x, y: origin.y + offset.y }, text: id, rejections: 0 }, selection: { kind: "component", id },
    });
  }

  /** Closes the name field on a component, hiding any reason an earlier ID was rejected. */
  function closeRename(id: string) {
    naming = undefined;
    update({ interaction: { kind: "idle" }, selection: { kind: "component", id }, notice: undefined });
    focus({ kind: "component", id });
  }

  /** Applies the typed ID. Returns false and keeps the field open when the engine rejects it. */
  async function commitRename() {
    const current = renaming();
    if (!current) return true;
    const { id, text } = current;
    const to = text.trim();
    if (to !== id) {
      const next = renameComponent(state.draft, id, to);
      // The first ID typed for a placed component belongs to its placement, so one undo removes both.
      const placement = naming?.id === id && undoSteps.at(-1) === naming.step ? naming.step : undefined;
      const reason = placement ? await applyDraft(next, { from: id, to }) : await commit(next, { from: id, to });
      if (reason !== null) {
        const latest = renaming();
        if (latest?.id === id) update({ interaction: { ...latest, rejections: latest.rejections + 1 } });
        notify(reason, belowNameField(id));
        return false;
      }
      if (placement) undoSteps[undoSteps.length - 1] = { ...placement, after: next };
    }
    closeRename(to);
    return true;
  }

  async function settleRename() {
    const current = renaming();
    if (!current || await commitRename()) return;
    naming = undefined;
    update({ interaction: { kind: "idle" }, selection: { kind: "component", id: current.id } });
  }

  /**
   * Runs `then` after keeping or discarding a name still being typed. Without one, `then` runs now, so a command
   * that does not need the engine stays synchronous.
   */
  function afterRename(then: () => void | Promise<void>): void | Promise<void> {
    return renaming() ? settleRename().then(then) : then();
  }

  function primitive(kind: Kind): Component {
    const id = defaultId(state.draft, kind);
    return kind === "INPUT" ? { id, type: kind, initial: 0 } : { id, type: kind };
  }

  function openPicker(point: Point) {
    const at = placementCenter(point);
    return afterRename(() => update({ interaction: { kind: "picking", at }, selection: undefined }));
  }

  function offerPart(part: AuthoringComponent, previewAt?: Point, context?: DefinitionContext) {
    if (previewAt) {
      return afterRename(() => {
        update({ interaction: { kind: "placing", part, at: previewAt, context }, selection: undefined });
        focus({ kind: "canvas" });
      });
    }
    if (state.interaction.kind === "picking") return placePart(part, state.interaction.at, context);
  }

  async function placePart(part: AuthoringComponent, at: Point, context?: DefinitionContext) {
    const origin = placementOrigin(part.type, at);
    // Naming opens before the engine answers, so typing can start at once.
    startRename(part.id, origin, part.type);
    const reason = await commit(addComponent(state.draft, part, origin), undefined, context);
    if (reason === null) {
      if (renaming()?.id === part.id) naming = { id: part.id, step: undoSteps.at(-1)! };
      return;
    }
    if (renaming()?.id === part.id) update({ interaction: { kind: "idle" }, selection: undefined });
    notify(reason, at);
    focus({ kind: "canvas" });
  }

  /** Places a part without naming it, and leaves the same part, with a fresh ID, waiting to be placed again. */
  async function placeAnother(part: AuthoringComponent, at: Point, context?: DefinitionContext) {
    const reason = await commit(addComponent(state.draft, part, placementOrigin(part.type, at)), undefined, context);
    if (reason !== null) {
      update({ interaction: { kind: "idle" } });
      notify(reason, at);
    } else {
      update({ interaction: { kind: "placing", part: { ...part, id: defaultId(state.draft, part.type) }, at, context } });
    }
    focus({ kind: "canvas" });
  }

  /** Selects existing components. The state changes only when the selection does. */
  function selectIds(ids: Iterable<string>) {
    const next = componentSelection([...ids].filter((id) => findComponent(state.draft, id)));
    if (!sameSelection(next, state.selection)) update({ selection: next });
  }

  /** Moves components by a canvas offset from where they were in `from`, keeping all of them on the canvas. */
  function moveFrom(from: Draft, ids: readonly string[], offset: Point) {
    const present = ids.filter((id) => from.positions.has(id));
    const { x, y } = clampOffset(present.map((id) => from.positions.get(id)!), offset);
    return moveComponents(state.draft, new Map(present.map((id) => {
      const at = from.positions.get(id)!;
      return [id, { x: at.x + x, y: at.y + y }];
    })));
  }

  /** Records a change of layout alone, which needs no engine check. */
  function relayout(next: Draft) {
    const before = state.draft;
    if ([...next.positions].every(([id, at]) => samePoint(at, before.positions.get(id)))) return;
    update({ draft: next });
    record({ before, after: next });
  }

  function startPasting(bundle: Bundle, at: Point) {
    // Keep every placement of a saved circuit on the revision already loaded in this draft.
    const context = { definitions: { ...bundle.definitions, ...state.definitions }, rootId: state.rootId };
    update({ interaction: { kind: "pasting", bundle, at, context }, selection: undefined, notice: undefined });
    focus({ kind: "canvas" });
  }

  function showOpenedDraft(
    draft: Draft, { definitions, rootId }: DefinitionContext, simulation: Awaited<ReturnType<typeof simulateDraft>>,
    session?: DraftSession, parentInputs?: CircuitValues,
  ) {
    undoSteps = [...session?.undoSteps ?? []];
    redoSteps = [...session?.redoSteps ?? []];
    dragStart = undefined;
    naming = undefined;
    update({
      draft, ...simulation, definitions, rootId, interaction: { kind: "idle" }, selection: session?.selection, notice: undefined,
      canUndo: undoSteps.length > 0, canRedo: redoSteps.length > 0, focus: undefined, pinned: [], explaining: undefined,
      parentInputs,
    });
  }

  async function clearParents() {
    if (!parents.length) return;
    await engine.clearSuspendedRuns();
    parents.length = 0;
    update({ parentInputs: undefined });
  }

  /** What a placement receives in its parent, for each input of its circuit. A paused parent has no values to give. */
  function inputsReceived(parent: EditorState, placementId: string, { components }: AuthoringCircuit): CircuitValues | undefined {
    if (parent.simulationProblem) return;
    return Object.fromEntries(components.flatMap((part) => {
      if (part.type !== "INPUT") return [];
      const wire = parent.draft.netlist.wires.find(({ to }) => to.component === placementId && to.pin === part.id);
      return [[part.id, wire ? wireValue(parent, wire).value : "X".repeat(widthOf(part))]];
    }));
  }

  async function openCircuit(
    draft: Draft, context: DefinitionContext, placementId?: string, session?: DraftSession, keepParents = false,
  ) {
    const load = (parentInputs?: CircuitValues) => simulateDraft(
      draft.netlist, context, parentInputs ? fittingParentInputs({ draft, parentInputs }) : session?.inputs ?? {},
      { allowPaused: canDrawDraft(draft) },
    );
    if (placementId === undefined) {
      const kept = keepParents ? parents.at(-1) : undefined;
      const parentInputs = kept && inputsReceived(kept.state, kept.placementId, draft.netlist);
      const simulation = await load(parentInputs);
      if (!keepParents) await clearParents();
      showOpenedDraft(draft, context, simulation, session, parentInputs);
      return;
    }
    const part = findComponent(state.draft, placementId);
    if (part?.type !== "SUBCIRCUIT" || part.circuitId !== context.rootId) {
      throw new Error("The selected subcircuit placement changed.");
    }
    const parent = { state, placementId, undoSteps, redoSteps, inputs: carriedInputs(state.draft.netlist) };
    const parentInputs = inputsReceived(state, placementId, draft.netlist);
    await engine.suspendRun();
    try {
      const simulation = await load(parentInputs);
      parents.push(parent);
      showOpenedDraft(draft, context, simulation, session, parentInputs);
    } catch (error) {
      await engine.resumeRun();
      throw error;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    signalOf(id) {
      const index = state.draft.netlist.components.findIndex((part) => part.id === id);
      return index < 0 ? "X" : componentValue(state.levels, state.draft.netlist.components[index]);
    },
    settled: () => run(() => undefined).then(() => lookups).then(() => undefined),
    openDraft(draft, context = { definitions: {} }, keepParents) {
      return run(() => openCircuit(draft, context, undefined, undefined, keepParents));
    },
    captureDraft() {
      pauseClock();
      return run(async () => {
        await settleRename();
        drop();
        const { draft, selection } = state;
        return { draft, selection, inputs: carriedInputs(draft.netlist), undoSteps: [...undoSteps], redoSteps: [...redoSteps] };
      });
    },
    reopenDraft(session, resolve, rootId, placementId) {
      pauseClock();
      return run(async (follow) => {
        const { draft, undoSteps, redoSteps } = session;
        const ids = draftAndHistoryCircuitIds(draft, undoSteps, redoSteps);
        const definitions = ids.length ? await resolve(ids, rootId) : {};
        await openCircuit(draft, { definitions, rootId }, placementId === undefined ? undefined : follow(placementId), session);
      });
    },
    openSubcircuit(placementId, draft, context) {
      pauseClock();
      return run(async (follow) => {
        await settleRename();
        drop();
        await openCircuit(draft, context, follow(placementId));
      });
    },
    clearParents: () => run(clearParents),
    returnToParent(resolve, savedParentId, levels = 1) {
      return run(async () => {
        const index = parents.length - levels;
        const parent = parents[index];
        if (!parent) return;
        const { draft, simulationProblem } = parent.state;
        const rootId = savedParentId ?? parent.state.rootId;
        const ids = draftAndHistoryCircuitIds(draft, parent.undoSteps, parent.redoSteps);
        const definitions = await resolve(ids, rootId);
        const context = { definitions, rootId };
        pauseClock();
        // Resolve first so a disconnected companion leaves the entire path available for retry.
        for (let i = 0; i < levels; i++) await engine.resumeRun();
        const simulation = await simulateDraft(draft.netlist, context, parent.inputs, {
          allowPaused: true, preserveRun: simulationProblem === undefined,
        });
        parents.length = index;
        undoSteps = parent.undoSteps;
        redoSteps = parent.redoSteps;
        dragStart = undefined;
        naming = undefined;
        update({
          ...parent.state, ...context, ...simulation,
          pinned: parent.state.pinned.filter((pin) => signalWidth(draft, definitions, pin) !== undefined),
          playing: false, interaction: { kind: "idle" },
          selection: { kind: "component", id: parent.placementId }, notice: undefined, focus: undefined,
          announcement: undefined, explaining: undefined,
        });
      });
    },
    focusCanvas() { focus({ kind: "canvas" }); },
    focusSelection() {
      const { selection } = state;
      focus(!selection || selection.kind === "components" ? { kind: "canvas" } : selection);
    },
    focusInput(id) {
      focus({ kind: "input", id });
    },
    async refreshSubcircuits(resolve, rootId) {
      const request = ++refreshRequests;
      const { version, netlist, ids, root } = await run(() => {
        const { draft } = state;
        const ids = draftAndHistoryCircuitIds(draft, undoSteps, redoSteps);
        // Undoing a placement and then editing can leave a cached definition outside both histories.
        if (!ids.length && Object.keys(state.definitions).length) update({ definitions: {} });
        return { version: draftVersion, netlist: draft.netlist, ids, root: rootId ?? state.rootId };
      });
      if (ids.length === 0) return;
      try {
        const definitions = await resolve(ids, root);
        await run(async () => {
          if (request !== refreshRequests || version !== draftVersion) return;
          const context = { definitions, rootId: root };
          const simulation = await simulateDraft(netlist, context, carriedInputs(netlist), {
            allowPaused: true, preserveRun: state.simulationProblem === undefined,
          });
          applyRefreshedDefinitions(context, simulation);
        });
      } catch (error) {
        await run(() => {
          if (request !== refreshRequests || version !== draftVersion) return;
          update({ announcement: `Could not refresh subcircuits: ${messageOf(error)}` });
        });
      }
    },
    followRenames: () => queue.follower(),

    openPicker(at) {
      void run(() => openPicker(at));
    },
    openPickerNear({ viewCenter }) {
      void run(() => {
        const { selection, draft } = state;
        let at = viewCenter;
        if (selection?.kind === "component") {
          const { x, y } = draft.positions.get(selection.id)!;
          at = { x: x + bodyCenterX(findComponent(draft, selection.id)!.type) + 190, y };
        }
        const centers = draft.netlist.components.map((part) => {
          const { x, y } = draft.positions.get(part.id)!;
          return { x: x + bodyCenterX(part.type), y };
        });
        while (centers.some(({ x, y }) => Math.abs(x - at.x) < 120 && Math.abs(y - at.y) < 90)) {
          at = { x: at.x, y: at.y + 110 };
        }
        return openPicker({ x: Math.round(at.x), y: Math.round(at.y) });
      });
    },
    closePicker(returnFocus = false) {
      void run(() => {
        if (state.interaction.kind !== "picking") return;
        update({ interaction: { kind: "idle" } });
        if (returnFocus) focus({ kind: "canvas" });
      });
    },
    placePreview(at, again = false) {
      return run(() => {
        if (state.interaction.kind !== "placing") return;
        const { part, context } = state.interaction;
        return again ? placeAnother(part, at, context) : placePart(part, at, context);
      });
    },
    place(kind, previewAt) {
      return run(() => {
        const part: AuthoringComponent = kind === "LOW" ? { id: defaultId(state.draft, kind), type: kind } : primitive(kind);
        return offerPart(part, previewAt);
      });
    },
    placeBus(kind, width, previewAt) {
      return run(() => {
        if (!validBusWidth(width)) return;
        const id = defaultId(state.draft, kind);
        const part = kind === "INPUT" ? { id, type: kind, width, initial: "0".repeat(width) } : { id, type: kind, width };
        return offerPart(part, previewAt);
      });
    },
    setPlacementWidth(width) {
      return run(() => {
        const { interaction } = state;
        if (interaction.kind !== "placing" || widthOf(interaction.part) === width) return;
        const part = atWidth(interaction.part, width);
        if (part) update({ interaction: { ...interaction, part } });
      });
    },
    placeSubcircuit(circuitId, definitions, rootId, previewAt) {
      return run(() => {
        // Keep every placement of a saved circuit on the revision already loaded in this draft.
        const combined = { ...definitions, ...state.definitions };
        const id = defaultId(state.draft, "SUBCIRCUIT");
        return offerPart({ id, type: "SUBCIRCUIT", circuitId }, previewAt, { definitions: combined, rootId: rootId ?? state.rootId });
      });
    },

    linkPlacement(id, edit, definitions) {
      return run(async () => {
        const context = { definitions: { ...definitions, ...state.definitions }, rootId: state.rootId };
        const reason = await commit(edit(state.draft), undefined, context, true);
        if (reason !== null) throw new Error(reason);
        const part = findComponent(state.draft, id)!;
        update({
          selection: { kind: "component", id }, announcement: `${id} now uses ${definitionOf(part, state.definitions)?.name}.`,
        });
        focus({ kind: "component", id });
      });
    },

    startRename(id) {
      void run((follow) => {
        if (findComponent(state.draft, follow(id))) startRename(follow(id));
      });
    },
    editName(text) {
      const current = renaming();
      if (current) update({ interaction: { ...current, text } });
    },
    commitRename: () => run(commitRename),
    cancelRename() {
      void run(() => {
        const current = renaming();
        if (current) closeRename(current.id);
      });
    },
    settleRename: () => run(settleRename),

    startWiring(anchor, source) {
      return run((follow) => afterRename(() => startWiring(followPin(follow, anchor), source)));
    },
    branchFrom(wire, source, start) {
      return run((follow) => afterRename(() => {
        const anchor = followPin(follow, wire.from);
        startWiring(anchor, source, { fresh: true, start });
        if (source === "keyboard" && wiring()) focus({ kind: "pin", pin: anchor });
      }));
    },
    aimWiring(end, over) {
      void run((follow) => aim(end, over && followPin(follow, over)));
    },
    finishWiring(target, at) {
      return run((follow) => finishWiring(target && followPin(follow, target), at));
    },
    dropWire(at) {
      return run(() => dropWire(at));
    },
    attach(choice) {
      return run(() => attach(choice));
    },
    inspect(inspection) {
      const { inspected } = state;
      const key = (shown: Inspection | undefined) => shown && `${shown.target.kind === "pin" ? pinKey(shown.target.pin)
        : `${pinKey(shown.target.wire.from)}>${wireKey(shown.target.wire)}`}@${shown.at.x},${shown.at.y}`;
      if (key(inspected) !== key(inspection)) update({ inspected: inspection });
    },
    activatePin(pin) {
      return run((follow) => {
        const target = followPin(follow, pin);
        const current = wiring();
        if (!current) return afterRename(() => startWiring(target, "keyboard"));
        if (pinKey(target) === pinKey(current.anchor)) update({ interaction: { kind: "idle" } });
        else if (pinFor(target)) return finishWiring(target, locate(target));
      });
    },

    dragComponent(id, to) {
      void run((follow) => {
        const current = follow(id);
        if (!findComponent(state.draft, current)) return;
        if (state.interaction.kind !== "moving" || state.interaction.id !== current) {
          drop();
          dragStart = state.draft;
          const selected = selectedComponents(state.selection).includes(current);
          update({ interaction: { kind: "moving", id: current }, ...(!selected && { selection: { kind: "component", id: current } }) });
        }
        const from = dragStart!.positions.get(current)!;
        const offset = { x: to.x - from.x, y: to.y - from.y };
        update({ draft: moveFrom(dragStart!, selectedComponents(state.selection), offset) });
      });
    },
    dropComponent() {
      void run(drop);
    },
    nudgeComponent(id, steps) {
      void run((follow) => {
        const current = follow(id);
        const from = state.draft.positions.get(current);
        if (!from) return;
        drop();
        const to = clampPosition({ x: from.x + steps.x * GRID_STEP, y: from.y + steps.y * GRID_STEP });
        if (samePoint(from, to)) return;
        const before = state.draft;
        update({ draft: { ...before, positions: new Map(before.positions).set(current, to) } });
        record({ before, after: state.draft });
      });
    },
    nudgeSelection(steps) {
      void run(() => {
        drop();
        relayout(moveFrom(state.draft, selectedComponents(state.selection), { x: steps.x * GRID_STEP, y: steps.y * GRID_STEP }));
      });
    },
    arrangeSelection(arrangement) {
      void run(() => {
        drop();
        relayout(moveComponents(state.draft, arrange(state.draft, state.definitions, selectedComponents(state.selection), arrangement)));
      });
    },

    undo: () => run(() => travel(undoSteps, redoSteps, "before")),
    redo: () => run(() => travel(redoSteps, undoSteps, "after")),

    select(selection) {
      void run((follow) => {
        if (selection?.kind === "component") {
          update({ selection: { kind: "component", id: follow(selection.id) } });
          return;
        }
        if (selection?.kind === "wire") {
          const key = pinKey(followPin(follow, selection.wire.to));
          const wire = state.draft.netlist.wires.find((candidate) => wireKey(candidate) === key);
          chosenWire = wire && { kind: "wire", wire };
          update({ selection: chosenWire });
          return;
        }
        if (selection?.kind === "components") {
          selectIds(selection.ids.map(follow));
          return;
        }
        update({ selection: undefined });
      });
    },
    selectComponents(ids) {
      void run((follow) => selectIds(ids.map(follow)));
    },
    toggleSelected(id) {
      void run((follow) => {
        const current = follow(id);
        const selected = selectedComponents(state.selection);
        selectIds(selected.includes(current) ? selected.filter((other) => other !== current) : [...selected, current]);
      });
    },
    selectAll() {
      void run(() => {
        if (state.interaction.kind === "idle") selectIds(state.draft.netlist.components.map(({ id }) => id));
      });
    },
    removeSelection() {
      return run(async () => {
        const { selection } = state;
        if (!selection) return;
        const next = selection.kind === "wire"
          ? disconnect(state.draft, selection.wire)
          : removeComponents(state.draft, selectedComponents(selection));
        if (await commit(next, undefined, state, state.simulationProblem !== undefined) !== null) return;
        update({ selection: undefined });
        focus({ kind: "canvas" });
      });
    },

    copySelection() {
      void run(() => {
        const bundle = captureBundle(state.draft, state.definitions, selectedComponents(state.selection));
        if (!bundle) return;
        clipboard = bundle;
        update({ announcement: `Copied ${componentCount(bundle.components.length)}.` });
      });
    },
    cutSelection() {
      return run(async () => {
        const ids = selectedComponents(state.selection);
        const bundle = captureBundle(state.draft, state.definitions, ids);
        if (!bundle) return;
        if (await commit(removeComponents(state.draft, ids), undefined, state, state.simulationProblem !== undefined) !== null) return;
        clipboard = bundle;
        update({ selection: undefined });
        update({ announcement: `Cut ${componentCount(bundle.components.length)}.` });
        focus({ kind: "canvas" });
      });
    },
    paste(at) {
      void run(() => afterRename(() => {
        if (clipboard) startPasting(clipboard, at);
        else update({ announcement: "Copy components first, then paste them." });
      }));
    },
    duplicateSelection(at) {
      void run(() => afterRename(() => {
        const bundle = captureBundle(state.draft, state.definitions, selectedComponents(state.selection));
        if (bundle) startPasting(bundle, at);
      }));
    },
    placePaste(at, again = false) {
      return run(async () => {
        const pasting = state.interaction.kind === "pasting" ? state.interaction : undefined;
        if (!pasting) return;
        const { draft, ids } = pasteBundle(state.draft, pasting.bundle, at);
        const reason = await commit(draft, undefined, pasting.context);
        if (reason !== null) {
          update({ interaction: { kind: "idle" } });
          notify(reason, at);
        } else if (again) {
          update({ interaction: { ...pasting, at } });
        } else {
          update({ interaction: { kind: "idle" }, selection: componentSelection(ids) });
        }
        focus({ kind: "canvas" });
      });
    },

    toggleInput(id) {
      return changeInput(id, (value) => value.length > 1 ? value : value === "1" ? "0" : "1", "Could not toggle");
    },
    setInitial(id, initial) {
      return run((follow) => afterRename(async () => {
        const { draft } = state;
        const part = findComponent(draft, follow(id));
        if (!part || (part.type !== "INPUT" && part.type !== "DFF") || part.initial === initial) return;
        const at = belowNameField(part.id);
        let replacement: AuthoringComponent;
        if ("width" in part) {
          if (typeof initial !== "string" || !validBusValue(initial, part.width)) {
            notify(busValueError(part.width), at);
            return;
          }
          replacement = { ...part, initial };
        } else {
          if (initial !== 0 && initial !== 1 && initial !== "X") return;
          replacement = { ...part, initial };
        }
        const components = draft.netlist.components.map((candidate) => candidate === part ? replacement : candidate);
        const next = { ...draft, netlist: { ...draft.netlist, components } };
        if ("width" in part) {
          pauseClock();
          update({ draft: next });
          record({ before: draft, after: next, busInitialOnly: true });
          return;
        }
        const reason = await commit(next);
        if (reason !== null) notify(reason, at);
      }));
    },
    setInputValue(id, value) {
      return changeInput(id, () => value);
    },
    setInputBit(id, bit, level) {
      return changeInput(id, (value) => withBit(value, bit, level));
    },
    setWidth(id, width) {
      return run((follow) => afterRename(async () => {
        const { draft } = state;
        const part = findComponent(draft, follow(id));
        const replacement = part && widthOf(part) !== width ? atWidth(part, width) : undefined;
        if (!part || !replacement) return;
        const at = belowNameField(part.id);
        if (draft.netlist.wires.some(({ from, to }) => from.component === part.id || to.component === part.id)) {
          notify("Disconnect the component’s wires before changing its width.", at);
          return;
        }
        const components = draft.netlist.components.map((candidate) => candidate === part ? replacement : candidate);
        const reason = await commit({ ...draft, netlist: { ...draft.netlist, components } });
        if (reason !== null) notify(reason, at);
      }));
    },
    stepClock() {
      if (state.playing) return Promise.resolve();
      return run(() => {
        if (canRunClock(state)) return advanceClock("Clock stepped.");
      });
    },
    playClock,
    pauseClock,
    toggleClockPlayback() {
      if (playback) pauseClock();
      else playClock();
    },
    resetSimulation() {
      pauseClock();
      return run(() => {
        if (!canResetSimulation(state)) return;
        const { netlist } = state.draft;
        return simulate(async () => (await simulateDraft(netlist, state, fittingParentInputs(state))).levels, "Simulation reset.", "Simulation reset failed", "reset");
      });
    },
    setClockInterval(milliseconds) {
      if (!Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds === state.clockInterval) return;
      update({ clockInterval: milliseconds });
      if (!playback) return;
      // A new session takes over at once. A step still running for the old one ends without scheduling another.
      clearTimeout(playback.timer);
      const session: Playback = {};
      playback = session;
      scheduleClockStep(session);
    },
    togglePinned(signal) {
      void run((follow) => {
        const followed = followPin(follow, signal);
        const pinned = state.pinned.filter((candidate) => !sameSignal(candidate, followed));
        if (pinned.length < state.pinned.length) update({ pinned });
        else if (signalWidth(state.draft, state.definitions, followed) !== undefined) update({ pinned: [...state.pinned, followed] });
      });
    },
    explain(signal) {
      void run((follow) => {
        const followed = signal && followPin(follow, signal);
        if (followed && signalWidth(state.draft, state.definitions, followed) === undefined) return;
        if (!sameSignal(followed, state.explaining)) update({ explaining: followed });
      });
    },

    backOut() {
      void run(() => {
        const { interaction } = state;
        if (interaction.kind === "picking" || interaction.kind === "placing" || interaction.kind === "pasting") {
          update({ interaction: { kind: "idle" } });
          focus({ kind: "canvas" });
        } else if (interaction.kind === "renaming") {
          closeRename(interaction.id);
        } else if (interaction.kind === "wiring") {
          update({ interaction: { kind: "idle" } });
          notify(interaction.replaces ? "Wire kept as it was." : "Wire canceled.",
            interaction.replaces ? interaction.end : locate(interaction.anchor), "info");
        } else if (interaction.kind === "attaching") {
          update({ interaction: { kind: "idle" } });
          notify("Wire canceled.", interaction.at, "info");
        } else {
          update({ selection: undefined, notice: undefined });
        }
      });
    },
    dismissNotice(id) {
      if (state.notice?.id === id) update({ notice: undefined });
    },
  };
}
