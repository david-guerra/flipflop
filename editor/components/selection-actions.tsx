import { useState } from "react";
import { BusValueField } from "./bus-value-field";
import { Button } from "@/components/ui/button";
import { findComponent, pinKey, wireKey } from "../model/circuit-edits";
import { componentCount, widthOf, wireValue } from "../model/editor-model";
import { extractCircuit, type Extraction } from "../model/extract-circuit";
import { NameCircuitDialog } from "./circuit-dialog";
import { startPaste, useEditor, useEditorView } from "./editor-context";
import { MOD_KEY } from "./keys";
import { WorkspaceIcon } from "./workspace-icon";

export const barButton = "h-[31px] gap-1.5 rounded-[7px] px-2.5 text-xs font-medium touch-target";
const field = "touch-target h-7 rounded-md border border-input bg-background px-1 text-xs text-foreground";
const rule = <span aria-hidden="true" className="mx-0.5 h-5 w-px bg-border max-sm:hidden" />;

/** The widths an INPUT or OUTPUT can take, and the wider widths a SPLIT or JOIN can take. */
export function widthChoices(type: string) {
  return Array.from({ length: 8 }, (_, index) => index + 1).filter((width) => width > 1 || type === "INPUT" || type === "OUTPUT");
}

export const bits = (width: number) => `${width} bit${width === 1 ? "" : "s"}`;

const iconButton = "touch-target size-[31px]";
const toolbar = "flex max-w-full flex-wrap items-center justify-center gap-1.5 max-sm:gap-1";

/** Delete and Clear selection, which every bar ends with. They wrap together, so × never has a row to itself. */
function EndActions({ label, title }: { label: string; title: string }) {
  const { model } = useEditorView();
  return (
    <span className="flex shrink-0 gap-1.5 max-sm:gap-1">
      <Button variant="ghost" size="icon-sm" className={iconButton} data-action="delete" aria-keyshortcuts="Delete" title={title}
        aria-label={label} onClick={() => void model.removeSelection()}>
        <WorkspaceIcon name="trash" size={16} />
      </Button>
      <Button variant="ghost" size="icon-sm" className={iconButton} aria-label="Clear selection"
        title="Clear selection (Esc)" onClick={() => {
          model.select(undefined);
          model.focusCanvas();
        }}>
        <WorkspaceIcon name="close" size={16} />
      </Button>
    </span>
  );
}

/** Asks what to call the circuit made from the selection, listing the pins its placement will have. */
function CreateCircuit({ ids }: { ids: readonly string[] }) {
  const { model, workspace: { companion, saveExtraction, workspaceDialog } } = useEditorView();
  const [extraction, setExtraction] = useState<Extraction | string>();
  const refusal = typeof extraction === "string" ? extraction : undefined;
  const plan = typeof extraction === "object" ? extraction : undefined;
  const pins = (type: "INPUT" | "OUTPUT") => plan?.circuit.netlist.components.filter((part) => part.type === type)
    .map((part) => widthOf(part) === 1 ? part.id : `${part.id} (${bits(widthOf(part))})`).join(", ") || "None";
  function start() {
    if (!companion) return workspaceDialog.current?.connect();
    const { draft, definitions, simulationProblem } = model.getState();
    setExtraction(simulationProblem ? `Repair this circuit first. ${simulationProblem}` : extractCircuit(draft, definitions, ids));
  }
  return (
    <>
      <Button variant="ghost" className={`${barButton} bg-action-tint text-action`} data-action="create-circuit"
        title="Save the selected components as a circuit you can reuse" onClick={start}>
        <WorkspaceIcon name="chip" size={16} />Create circuit
      </Button>
      {extraction !== undefined && (
        <NameCircuitDialog title="Create circuit" label="Circuit name" action="Create" refusal={refusal}
          onSave={(name) => saveExtraction(companion!, name, plan!)} onClose={() => setExtraction(undefined)}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <dt className="text-muted-foreground">Inputs</dt><dd>{pins("INPUT")}</dd>
            <dt className="text-muted-foreground">Outputs</dt><dd>{pins("OUTPUT")}</dd>
          </dl>
          <p>
            Saves {componentCount(plan?.count ?? 0)} in the Library and puts one linked placement here instead. This
            sheet keeps its own inputs and outputs.
          </p>
        </NameCircuitDialog>
      )}
    </>
  );
}

/** Arranges, copies, frames, reuses, or removes several selected components together. */
function SeveralSelected({ ids }: { ids: readonly string[] }) {
  const view = useEditorView();
  const { model, workspace: { camera } } = view;
  const count = ids.length;
  return (
    <div id="selection-actions" role="toolbar" aria-label="Selection actions" className={toolbar}>
      <strong id="selection-count" className="px-1 text-xs font-semibold">{count} selected</strong>
      <CreateCircuit ids={ids} />
      {rule}
      <Button variant="ghost" size="icon-sm" className={iconButton} data-action="duplicate" aria-label="Duplicate"
        aria-keyshortcuts="Control+D Meta+D" title={`Duplicate (${MOD_KEY} D)`} onClick={() => startPaste(view, "selection")}>
        <WorkspaceIcon name="duplicate" size={16} />
      </Button>
      <Button variant="ghost" size="icon-sm" className={iconButton} data-action="align-row" aria-label="Align in a row"
        title="Align in a row" onClick={() => model.arrangeSelection("row")}>
        <WorkspaceIcon name="alignRow" size={17} />
      </Button>
      <Button variant="ghost" size="icon-sm" className={iconButton} data-action="align-column" aria-label="Align in a column"
        title="Align in a column" onClick={() => model.arrangeSelection("column")}>
        <WorkspaceIcon name="alignColumn" size={17} />
      </Button>
      {count > 2 && (
        <Button variant="ghost" size="icon-sm" className={iconButton} data-action="space-evenly" aria-label="Space evenly"
          title="Space evenly" onClick={() => model.arrangeSelection("spread")}>
          <WorkspaceIcon name="spaceEvenly" size={17} />
        </Button>
      )}
      <Button variant="ghost" size="icon-sm" className={iconButton} data-action="fit-selection" aria-label="Fit selection"
        aria-keyshortcuts="Shift+F" title="Fit selection (Shift F)" onClick={() => camera.fit(ids)}>
        <WorkspaceIcon name="fit" size={16} />
      </Button>
      <EndActions label={`Delete ${count} components`} title="Delete (Delete)" />
    </div>
  );
}

/**
 * Edits the selection from the context bar while nothing else is under way. A component or wire shows its value,
 * width and initial signal, and the actions that rename, open, or remove it. A wired component shows its width with
 * the reason it cannot change. Several components show how many there are and the actions that work on all of them.
 */
export function SelectionActions() {
  const selection = useEditor((state) => state.selection);
  if (selection?.kind === "components") return <SeveralSelected ids={selection.ids} />;
  return <OneSelected />;
}

function OneSelected() {
  const view = useEditorView();
  const { model, showSignals, workspace: { companion, openSelectedSubcircuit } } = view;
  // Reading the draft only while idle keeps this panel still during drags and wiring.
  const draft = useEditor((state) => (state.interaction.kind === "idle" && state.selection ? state.draft : undefined));
  const levels = useEditor((state) => state.levels);
  const selection = useEditor((state) => state.selection);
  const wireValueText = useEditor((state) => state.interaction.kind === "idle" && state.selection?.kind === "wire"
    ? String(wireValue(state, state.selection.wire).value) : undefined);
  const part = draft && selection?.kind === "component" ? findComponent(draft, selection.id) : undefined;
  const wire = draft && selection?.kind === "wire" ? selection.wire : undefined;
  if (!part && !wire) return null;

  const resizable = part && ["INPUT", "OUTPUT", "SPLIT", "JOIN"].includes(part.type) ? part : undefined;
  const busInput = part?.type === "INPUT" && "width" in part ? part : undefined;
  const busValue = busInput && levels.signals[busInput.id] as string | undefined;
  const connected = resizable && draft!.netlist.wires.some(({ from, to }) => from.component === resizable.id || to.component === resizable.id);
  const initialPart = !busInput && (part?.type === "INPUT" || part?.type === "DFF") ? part : undefined;

  return (
    <div id="selection-actions" role="toolbar" aria-label="Selection actions" className={toolbar}>
      {part ? (
        <strong className="max-w-40 truncate px-1 font-mono text-xs max-sm:max-w-max max-sm:min-w-9 max-sm:flex-1" title={part.id}>{part.id}</strong>
      ) : (
        <strong className="flex min-w-0 max-w-full flex-wrap items-center justify-center gap-1 px-1 font-mono text-xs [overflow-wrap:anywhere]">
          {pinKey(wire!.from)}<WorkspaceIcon name="next" size={12} />{wireKey(wire!)}
          <code className="ml-1 rounded bg-accent px-1.5">{wireValueText}</code>
        </strong>
      )}
      {resizable && (connected ? (
        <span className="flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-xs font-medium" id="width-locked"
          title="Disconnect wires to change width">
          {bits(widthOf(resizable))}<WorkspaceIcon name="link" size={13} />
          <span className="sr-only">. Disconnect wires to change width</span>
        </span>
      ) : (
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Width
          <select id="selection-width" className={field} value={widthOf(resizable)}
            onChange={(event) => void model.setWidth(resizable.id, Number(event.currentTarget.value))}>
            {widthChoices(resizable.type).map((width) => <option key={width} value={width}>{bits(width)}</option>)}
          </select>
        </label>
      ))}
      {busInput && (
        <>
          <BusValueField key={`${busInput.id}-live`} label="Value" value={typeof busValue === "string" ? busValue : "X".repeat(busInput.width)}
            onCommit={(value) => model.setInputValue(busInput.id, value)} />
          <BusValueField key={`${busInput.id}-initial`} label="Initial value" value={busInput.initial ?? "X".repeat(busInput.width)}
            onCommit={(value) => model.setInitial(busInput.id, value)} />
        </>
      )}
      {initialPart && (
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Initial
          <select aria-label="Initial signal" className={field} value={initialPart.initial ?? "X"}
            onChange={(event) => {
              const { value } = event.currentTarget;
              void model.setInitial(initialPart.id, value === "X" ? "X" : value === "1" ? 1 : 0);
            }}>
            <option value="0">0</option>
            <option value="1">1</option>
            <option value="X">X</option>
          </select>
        </label>
      )}
      {rule}
      <Button variant="ghost" className={barButton} data-action="inspect" title="Inspect" onClick={() => showSignals("live")}>
        <WorkspaceIcon name="signals" size={16} /><span className="max-sm:sr-only">Inspect</span>
      </Button>
      {companion && part?.type === "SUBCIRCUIT" && (
        <Button variant="ghost" className={barButton} data-action="open-saved-circuit"
          aria-keyshortcuts="O" title="Open saved circuit (O)" onClick={openSelectedSubcircuit}>
          Open saved circuit
        </Button>
      )}
      {part?.type === "INPUT" && !busInput && (
        <Button variant="ghost" className={barButton} data-action="toggle" aria-keyshortcuts="T" title="Toggle (T)"
          onClick={() => void model.toggleInput(part.id)}>
          Toggle
        </Button>
      )}
      {part && (
        <Button variant="ghost" className={barButton} data-action="rename" aria-keyshortcuts="F2" title="Rename (F2)"
          onClick={() => model.startRename(part.id)}>
          Rename
        </Button>
      )}
      {part && <Button variant="ghost" size="icon-sm" className={iconButton} data-action="duplicate" aria-label="Duplicate"
        aria-keyshortcuts="Control+D Meta+D" title={`Duplicate (${MOD_KEY} D)`} onClick={() => startPaste(view, "selection")}>
        <WorkspaceIcon name="duplicate" size={16} />
      </Button>}
      {wire && (
        <Button variant="ghost" size="icon-sm" className={iconButton} data-action="branch" aria-label="Branch" title="Branch from this signal"
          onClick={(event) => void model.branchFrom(wire, event.detail === 0 ? "keyboard" : "pointer")}>
          <WorkspaceIcon name="branch" size={16} />
        </Button>
      )}
      <EndActions label={part ? `Delete ${part.id}` : `Disconnect wire ${pinKey(wire!.from)} → ${wireKey(wire!)}`}
        title={part ? "Delete (Delete)" : "Disconnect wire (Delete)"} />
    </div>
  );
}
