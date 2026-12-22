import {
  useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type AriaAttributes, type KeyboardEvent, type RefObject,
} from "react";
import type { LeftOutFile, ResolvedSavedCircuit, SavedCircuitSummary } from "../../../../server/src/companion-protocol";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { drawPreview } from "../renderer/svg-renderer";
import { placementCenter } from "../model/layout";
import { DEFAULT_BUS_WIDTH } from "../model/subcircuit-pins";
import { inventory, partMatches, PartIcon, type Part, type PartKind } from "./component-choices";
import { useEditor, useEditorView } from "./editor-context";
import { useSavedChoices } from "./use-saved-choices";
import { draftName, draftsWithoutRow, rowKey, type DraftKey } from "../workspace/use-workspace-navigation";
import { WorkspaceIcon } from "./workspace-icon";

export type LibraryTab = "components" | "saved";

const choiceId = (kind: string) => `choice-${kind}`;

/** A circuit's row in the Saved circuits tab. */
const row = "flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-medium hover:bg-accent max-sm:min-h-11";

/** What a row says about its draft, under the circuit's name. */
const rowStatus = "block text-[11px] font-normal text-muted-foreground";

const searchField = "h-8 bg-chrome pr-8 pl-8 max-sm:h-11 md:text-[13px]";

function SearchField({ value, label, shortcut, onChange, onKeyDown, inputRef, ...aria }: {
  value: string;
  label: string;
  shortcut: string;
  onChange(value: string): void;
  onKeyDown?(event: KeyboardEvent<HTMLInputElement>): void;
  inputRef: RefObject<HTMLInputElement | null>;
} & AriaAttributes & { role?: string }) {
  return (
    <div className="relative mx-3 mb-2 text-muted-foreground">
      <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2"><WorkspaceIcon name="search" size={15} /></span>
      <Input ref={inputRef} type="search" aria-label={label} placeholder={label} autoComplete="off" spellCheck={false}
        value={value} onChange={(event) => onChange(event.target.value)} onKeyDown={onKeyDown}
        className={cn(searchField, "peer [&::-webkit-search-cancel-button]:hidden")} {...aria} />
      {/* The hint names the key that reaches this field, until the field is in use. */}
      <Kbd aria-hidden="true" className="absolute top-1/2 right-2 -translate-y-1/2 peer-focus:hidden peer-[:not(:placeholder-shown)]:hidden max-sm:hidden">
        {shortcut}
      </Kbd>
    </div>
  );
}

/**
 * Every component in one inventory, grouped as the dock groups them, with search. A click starts placing the part,
 * which waits in the middle of the view and follows the pointer. Enter in the search places the highlighted part at
 * once beside the selection.
 */
function ComponentsTab({ hidden, search, onPlace, onClose }: {
  hidden: boolean;
  search: RefObject<HTMLInputElement | null>;
  onPlace(kind: PartKind, keyboard: boolean): void;
  onClose(): void;
}) {
  const { model, workspace: { camera } } = useEditorView();
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const sections = inventory
    .map((group) => ({ ...group, parts: group.parts.filter((part) => partMatches(part, group.name, query)) }))
    .filter(({ parts }) => parts.length > 0);
  const results = sections.flatMap(({ parts }) => parts);
  const active: Part | undefined = results[index] ?? results[0];

  useLayoutEffect(() => {
    if (active && search.current === document.activeElement) {
      document.getElementById(choiceId(active.kind))?.scrollIntoView({ block: "nearest" });
    }
  }, [active, search]);

  function filter(value: string) {
    setQuery(value);
    setIndex(0);
  }

  /** Enter places at once beside the selection, so a keyboard can build without aiming. */
  function placeNow(part: Part) {
    camera.setHand(false);
    model.openPickerNear({ viewCenter: camera.capture().center });
    if (part.kind === "SPLIT" || part.kind === "JOIN") void model.placeBus(part.kind, DEFAULT_BUS_WIDTH);
    else void model.place(part.kind);
    filter("");
  }

  function navigate(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      if (query) filter("");
      else onClose();
    } else if (event.key === "Enter" && active) {
      placeNow(active);
    } else if (event.key.startsWith("Arrow") && results.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      setIndex((index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
    } else return;
    event.preventDefault();
    event.stopPropagation();
  }

  return (
    <div id="library-components" role="tabpanel" aria-labelledby="library-tab-components" hidden={hidden}
      className="flex min-h-0 flex-1 flex-col">
      <SearchField inputRef={search} value={query} label="Find a component" shortcut="A" onChange={filter}
        onKeyDown={navigate} role="combobox" aria-expanded aria-controls="component-results"
        aria-activedescendant={active && choiceId(active.kind)} aria-autocomplete="list" />
      {!active && (
        <div role="status" className="px-4 py-2 text-xs text-muted-foreground">
          No matching components.{" "}
          <button type="button" id="clear-component-search" className="font-medium text-foreground underline underline-offset-2" onClick={() => {
            filter("");
            search.current?.focus();
          }}>Clear search</button>
        </div>
      )}
      <div role="listbox" id="component-results" aria-label="Components"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-2.5">
        {sections.map(({ id, name, parts }) => (
          <div key={id} role="group" aria-labelledby={`library-group-${id}`} className="border-t py-2 first:border-t-0 first:pt-0">
            <h3 id={`library-group-${id}`} className="px-1.5 py-1.5 text-xs font-medium text-muted-foreground">{name}</h3>
            <div className="grid grid-cols-2 gap-x-1 gap-y-1">
              {parts.map((part) => (
                <button key={part.kind} type="button" role="option" tabIndex={-1} id={choiceId(part.kind)}
                  aria-selected={part === active} title={part.hint ?? part.label}
                  onClick={(event) => {
                    filter("");
                    onPlace(part.kind, event.detail === 0);
                  }}
                  className="flex h-10 min-w-0 items-center gap-2 rounded-md px-2 text-left text-[13px] font-medium last:odd:col-span-2 hover:bg-accent max-sm:h-11
                    [aside:focus-within_&]:aria-selected:bg-accent [aside:focus-within_&]:aria-selected:shadow-[inset_2px_0_var(--action)]">
                  <span className="text-muted-foreground"><PartIcon part={part} size={20} /></span>
                  <span className="truncate">{part.label}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <p className="border-t px-3.5 py-2.5 text-xs text-muted-foreground">Choose a component to place.</p>
    </div>
  );
}

/** Show the saved layout, with readable pin names and widths available even for a dense drawing. */
function SavedPreview({ resolved }: { resolved: ResolvedSavedCircuit }) {
  const drawing = useRef<SVGSVGElement>(null);
  const { circuit: { netlist, positions }, definitions } = resolved;
  useLayoutEffect(() => {
    const root = drawing.current;
    if (!root) return;
    root.replaceChildren();
    drawPreview(root, netlist, new Map(Object.entries(positions)), definitions);
    const { x, y, width, height } = root.getBBox();
    root.setAttribute("viewBox", `${x - 12} ${y - 12} ${width + 24} ${height + 24}`);
  }, [netlist, positions, definitions]);

  const ports = (type: "INPUT" | "OUTPUT") => netlist.components.filter((part) => part.type === type)
    .map((part) => "width" in part && part.width > 1 ? `${part.id} (${part.width} bits)` : part.id);
  const inputs = ports("INPUT");
  const outputs = ports("OUTPUT");
  return (
    <>
      {Object.keys(positions).length > 0 && <svg ref={drawing} role="img" aria-label="Circuit preview"
        className="saved-preview h-[clamp(64px,12dvh,108px)] w-full rounded-md bg-chrome p-1" />}
      <details className="text-xs">
        <summary className="cursor-pointer rounded-sm py-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring max-sm:py-3.5">
          {inputs.length} {inputs.length === 1 ? "input" : "inputs"} · {outputs.length} {outputs.length === 1 ? "output" : "outputs"}
        </summary>
        <dl className="mt-1 grid gap-1 [overflow-wrap:anywhere]" aria-label="Saved circuit pins">
          <div><dt className="font-medium text-muted-foreground">Inputs</dt><dd>{inputs.join(", ") || "None"}</dd></div>
          <div><dt className="font-medium text-muted-foreground">Outputs</dt><dd>{outputs.join(", ") || "None"}</dd></div>
        </dl>
      </details>
    </>
  );
}

/**
 * Saved circuits in the paired workspace, below the unsaved drafts that have no row there. Open edits one as its own
 * draft, keeping this draft available. Place adds it here as a linked subcircuit, which the companion allows only for
 * circuits without a clock or flip-flop that do not contain this circuit.
 */
function SavedTab({ hidden, search, onClose, onStarted }: {
  hidden: boolean;
  search: RefObject<HTMLInputElement | null>;
  onClose(): void;
  /** Placement or another circuit's draft has started, which closes a sheet over the canvas. */
  onStarted(): void;
}) {
  const { model, workspace } = useEditorView();
  const { companion, saved, active, inactiveDrafts, camera } = workspace;
  const dirty = useSyncExternalStore(model.subscribe, workspace.isActiveDirty);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string>();
  const [all, setAll] = useState<{ circuits?: SavedCircuitSummary[]; leftOut?: LeftOutFile[]; error?: string }>({});
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const draftRootId = useEditor((state) => state.rootId);
  const loaded = useEditor((state) => state.definitions);
  const eligible = useSavedChoices(!hidden && companion ? "library" : undefined);

  const listRequest = useMemo(() => ({ companion, hidden, revision, generation: workspace.savedGeneration }),
    [companion, hidden, revision, workspace.savedGeneration]);
  const [listedFor, setListedFor] = useState<typeof listRequest>();
  useEffect(() => {
    if (hidden || !companion) return;
    let current = true;
    void Promise.all([companion.list(), companion.listLeftOut()]).then(
      ([circuits, leftOut]) => { if (current) { setAll({ circuits, leftOut }); setListedFor(listRequest); } },
      (error: Error) => { if (current) { setAll({ error: error.message }); setListedFor(listRequest); } },
    );
    return () => { current = false; };
  }, [listRequest, hidden, companion]);
  const term = query.trim().toLowerCase();
  const listing = listedFor === listRequest ? all : {};
  const circuits = (listing.circuits ?? []).filter(({ name }) => name.toLowerCase().includes(term));
  const selected = circuits.find(({ id }) => id === chosen) ?? circuits[0];
  const detailRequest = useMemo(() => ({ listRequest, id: selected?.id, revision: selected?.revision }),
    [listRequest, selected?.id, selected?.revision]);
  const [detail, setDetail] = useState<{ request: typeof detailRequest; resolved?: ResolvedSavedCircuit; error?: string }>();
  useEffect(() => {
    if (hidden || !companion || !detailRequest.id) return;
    let current = true;
    void companion.openResolved(detailRequest.id).then(
      (resolved) => { if (current) setDetail({ request: detailRequest, resolved,
        error: resolved.circuit.revision !== detailRequest.revision ? "Saved revision changed. Reload to check placement." : undefined }); },
      (error: Error) => { if (current) setDetail({ request: detailRequest, error: error.message }); },
    );
    return () => { current = false; };
  }, [companion, hidden, detailRequest]);
  const details = detail?.request === detailRequest ? detail : undefined;
  const rootId = saved?.id ?? draftRootId;
  const reason = useMemo(() => {
    const resolved = details?.resolved;
    if (!resolved || details.error) return;
    const sheets = [resolved.circuit.netlist, ...Object.values(resolved.definitions).map(({ netlist }) => netlist)];
    if (rootId && sheets.some(({ components }) => components.some((part) => part.type === "SUBCIRCUIT" && part.circuitId === rootId)))
      return "Can’t place: this would create a cycle because it contains this circuit, directly or through nested subcircuits.";
    if (sheets.some(({ components }) => components.some(({ type }) => type === "CLOCK" || type === "DFF")))
      return "Can’t place: it contains a clock or flip-flop, directly or in a nested subcircuit. Open it to edit or step it.";
  }, [details, rootId]);

  // Until the list arrives, nothing shows which drafts have a row of their own.
  const known = !companion || listing.error ? [] : listing.circuits;
  const drafts = known ? draftsWithoutRow(inactiveDrafts, known)
    .filter(([, { draft }]) => !companion || draftName(draft).toLowerCase().includes(term)) : [];
  /** A row's draft can be discarded beside it. */
  const discardButton = (key: DraftKey, name: string) => (
    <Button variant="ghost" size="sm" className="shrink-0 px-2 text-xs text-muted-foreground max-sm:h-11"
      title={`Discard the draft of ${name}`} onClick={() => workspace.workspaceDialog.current?.discard(key)}>
      Discard
    </Button>
  );
  const unsavedDrafts = drafts.length > 0 && (
    <section aria-labelledby="library-drafts-title" className="mb-1.5 border-b px-2.5 pb-1.5">
      <h3 id="library-drafts-title" className="px-2 py-1 text-xs font-medium text-muted-foreground">Unsaved drafts</h3>
      <ul>
        {drafts.map(([key, { draft }]) => (
          <li key={rowKey(key)} className="flex items-center">
            <button type="button" onClick={() => workspace.openFromLibrary({ key }, onStarted)}
              title={`Open ${draftName(draft)}`} className={row}>
              <span className="text-muted-foreground"><WorkspaceIcon name="chip" size={16} /></span>
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                {draftName(draft)}
                {draft.conflict && <span className={rowStatus}>Save conflict</span>}
              </span>
            </button>
            {discardButton(key, draftName(draft))}
          </li>
        ))}
      </ul>
    </section>
  );

  if (!companion) {
    return (
      <div id="library-saved" role="tabpanel" aria-labelledby="library-tab-saved" hidden={hidden} className="min-h-0 overflow-y-auto">
        {unsavedDrafts}
        <div className="grid gap-3 px-4 py-2">
          <p className="text-xs text-muted-foreground">Connect a circuit workspace to open and place saved circuits.</p>
          <Button variant="outline" size="sm" className="justify-self-start max-sm:h-11"
            onClick={() => workspace.workspaceDialog.current?.connect()}>
            Connect…
          </Button>
        </div>
      </div>
    );
  }

  const current = selected && selected.id === rootId;
  const placeable = selected && eligible.circuits.some(({ id }) => id === selected.id);
  // Place reuses definitions already in this draft, including dependencies shared with another part.
  const preview = details?.error ? undefined : details?.resolved;
  const changed = (id: string, revision: string) => loaded[id] && loaded[id].revision !== revision;
  const stale = preview && !current && !reason && (changed(preview.circuit.id, preview.circuit.revision)
    || Object.entries(preview.definitions).some(([id, definition]) => changed(id, definition.revision)));
  const blocked = !selected ? undefined : current ? "Can’t place a circuit inside itself. This is the circuit you are editing."
    : listing.error || eligible.error ? `Placement unavailable: ${listing.error ?? eligible.error}`
    : details?.error ? `Placement unavailable: ${details.error}`
    : !details || eligible.loading ? "Checking whether it can be placed…"
    : stale ? "The open circuit uses a different revision. Refresh before placing."
    : reason ?? (!placeable ? "Placement unavailable. Reload to check the saved circuit again." : undefined);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setProblem(undefined);
    try {
      await action();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div id="library-saved" role="tabpanel" aria-labelledby="library-tab-saved" hidden={hidden} className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      <SearchField inputRef={search} value={query} label="Find a circuit" shortcut="/" onChange={setQuery}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          event.stopPropagation();
          if (query) setQuery("");
          else onClose();
        }} />
      {/* A long list gives up its height before the selected circuit's details do. */}
      <div className="min-h-24 flex-[1_999_auto] overflow-y-auto">
        {unsavedDrafts}
        <div role="list" aria-label="Saved circuits" className="px-2.5 pb-2">
          {circuits.map(({ id, name }) => {
            const open = id === active.circuitId;
            const unsaved = open ? dirty : inactiveDrafts.has(id);
            const conflict = open ? active.conflict : inactiveDrafts.get(id)?.draft.conflict;
            return (
              <div key={id} role="listitem" className="flex items-center">
                <button type="button" data-saved-circuit={id} aria-pressed={id === selected?.id} onClick={() => setChosen(id)}
                  className={cn(row, "aria-pressed:bg-accent")}>
                  <span className="text-muted-foreground"><WorkspaceIcon name="chip" size={16} /></span>
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {name}
                    {unsaved && <span className={rowStatus}>{conflict ? "Save conflict" : "Unsaved changes"}</span>}
                  </span>
                  {id === saved?.id && <span aria-label="Open now"><WorkspaceIcon name="check" size={14} /></span>}
                </button>
                {unsaved && discardButton(id, name)}
              </div>
            );
          })}
          <p role="status" className="px-2 py-2 text-xs text-muted-foreground empty:hidden">
            {listing.error ?? (!listing.circuits ? "Loading saved circuits…" : circuits.length === 0 ? (term ? "No matching circuits" : "No saved circuits yet") : "")}
          </p>
        </div>
        {listing.leftOut && listing.leftOut.length > 0 && (
          <section aria-labelledby="library-left-out-title" className="border-t px-4.5 py-2 text-xs">
            <h3 id="library-left-out-title" className="py-1 font-medium text-muted-foreground">
              {listing.leftOut.length === 1 ? "1 file left out" : `${listing.leftOut.length} files left out`}
            </h3>
            <ul className="grid gap-1">
              {listing.leftOut.map(({ file, reason }) => (
                <li key={file} className="[overflow-wrap:anywhere]">
                  <span className="font-medium">{file}</span>
                  <span className="block text-muted-foreground">{reason}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      {selected && (
        <section aria-label="Saved circuit" className="flex max-h-[60%] min-h-28 flex-col gap-2 border-t px-3.5 py-3">
          <div className="grid min-h-0 gap-2 overflow-y-auto">
            <h3 className="text-[13px] font-semibold [overflow-wrap:anywhere]">{selected.name}</h3>
            {preview && <SavedPreview key={selected.id} resolved={preview} />}
            <p className="text-xs text-muted-foreground">{blocked ?? "Place it as a linked subcircuit, or open it to edit."}</p>
            {stale && <Button variant="outline" size="sm" className="max-sm:h-11" disabled={busy}
              onClick={() => void act(async () => {
                await model.refreshSubcircuits(companion.resolveSubcircuits, rootId);
                workspace.savedCircuitsChanged();
              })}>
              <WorkspaceIcon name="refresh" />Refresh subcircuits
            </Button>}
            {(problem ?? eligible.error) && <p role="alert" className="report-error text-xs [overflow-wrap:anywhere]">{problem ?? eligible.error}</p>}
          </div>
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" size="sm" className="flex-1 max-sm:h-11" data-action="open-saved" disabled={busy || (current && dirty)}
              onClick={() => workspace.openFromLibrary({ key: selected.id }, onStarted)}>
              Open
            </Button>
            <Button size="sm" className="flex-1 max-sm:h-11" data-action="place-saved" disabled={busy || Boolean(blocked)}
              onClick={(event) => void act(async () => {
                camera.setHand(false);
                const keyboard = event.detail === 0;
                const at = placementCenter(camera.capture().center);
                if (!keyboard) camera.reveal(at);
                onStarted();
                await eligible.placeSaved(selected.id, keyboard ? "immediate" : at);
              })}>
              <WorkspaceIcon name="add" size={15} />Place
            </Button>
          </div>
        </section>
      )}
      <div className="flex shrink-0 items-center justify-between border-t px-3.5 py-1.5 text-xs text-muted-foreground">
        <span>{eligible.opening ? "Opening saved circuit…" : ""}</span>
        <Button variant="ghost" size="sm" className="max-sm:h-11" onClick={() => {
          setRevision((value) => value + 1);
          eligible.reload();
        }}>Reload</Button>
      </div>
    </div>
  );
}

/**
 * The optional library sidebar, with Components and Saved circuits tabs. Beside a wide canvas it stays open while
 * the author works. On a phone it opens over the canvas and closes once placement starts; a press outside it only
 * closes it.
 */
export function ComponentLibrary({ open, overlay, tab, focusRequest, onTab, onClose, onPlace, onDismissSheet }: {
  open: boolean;
  overlay: boolean;
  tab: LibraryTab;
  /** Changes when a key asks for the current tab's search field. */
  focusRequest: number;
  onTab(tab: LibraryTab): void;
  onClose(returnFocus: boolean): void;
  onPlace(kind: PartKind, keyboard: boolean): void;
  /** Closes the sheet without placing anything, after a press outside it. */
  onDismissSheet(): void;
}) {
  const componentSearch = useRef<HTMLInputElement>(null);
  const savedSearch = useRef<HTMLInputElement>(null);
  const tabs = useRef<HTMLDivElement>(null);

  // Another program may have changed the folder since the library was last open.
  const { workspace } = useEditorView();
  useEffect(() => {
    if (open) workspace.savedCircuitsChanged();
  }, [open]);

  /** The last request for a search field this library answered, so switching tabs later leaves focus alone. */
  const answered = useRef(0);
  useLayoutEffect(() => {
    if (!open || focusRequest === answered.current) return;
    answered.current = focusRequest;
    const field = (tab === "components" ? componentSearch : savedSearch).current;
    field?.focus();
    field?.select();
  }, [open, tab, focusRequest]);

  function moveTab(event: KeyboardEvent<HTMLDivElement>) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next: LibraryTab = event.key === "Home" ? "components" : event.key === "End" ? "saved"
      : tab === "components" ? "saved" : "components";
    onTab(next);
    tabs.current?.querySelector<HTMLButtonElement>(`#library-tab-${next}`)?.focus();
  }

  const tabButton = (id: LibraryTab, label: string) => (
    <button type="button" role="tab" id={`library-tab-${id}`} aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
      aria-controls={`library-${id}`} onClick={() => onTab(id)}
      className="relative h-9 px-1 text-[13px] font-medium whitespace-nowrap text-muted-foreground outline-none aria-selected:text-foreground
        aria-selected:after:absolute aria-selected:after:inset-x-0 aria-selected:after:-bottom-px aria-selected:after:h-0.5
        aria-selected:after:bg-action focus-visible:outline-2 focus-visible:outline-ring max-sm:h-11">
      {label}
    </button>
  );

  return (<>
    {/* Covers the page behind the sheet, so a press there closes the sheet without acting on what lies below. */}
    {open && overlay && <div aria-hidden="true" className="absolute inset-0 z-30 bg-black/10" onClick={onDismissSheet} />}
    <aside id="component-library" aria-label="Library" hidden={!open}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.stopPropagation();
        onClose(true);
      }}
      className={cn("flex min-h-0 flex-col bg-background", overlay
        ? "absolute inset-x-2 bottom-2 z-40 max-h-[72%] rounded-xl border shadow-float"
        : "w-[246px] shrink-0 border-r")}>
      <div className="flex items-center justify-between gap-2 border-b px-3 pt-1.5">
        <div ref={tabs} role="tablist" aria-label="Library" className="flex gap-3" onKeyDown={moveTab}>
          {tabButton("components", "Components")}
          {tabButton("saved", "Saved circuits")}
        </div>
        <Button variant="ghost" size="icon-sm" className="touch-target" aria-label="Close library" title="Close library"
          onClick={() => onClose(true)}>
          <WorkspaceIcon name="close" size={16} />
        </Button>
      </div>
      <div className="h-2.5 shrink-0" />
      <ComponentsTab hidden={tab !== "components"} search={componentSearch} onPlace={onPlace} onClose={() => onClose(true)} />
      <SavedTab hidden={tab !== "saved"} search={savedSearch} onClose={() => onClose(true)}
        onStarted={() => { if (overlay) onClose(false); }} />
    </aside>
  </>);
}
