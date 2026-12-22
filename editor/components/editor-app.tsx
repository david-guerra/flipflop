import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { hasClock, type EditorModel } from "../model/editor-model";
import { selectedComponents } from "../model/selection";
import type { Point } from "../model/layout";
import { useWorkspaceNavigation, type Startup } from "../workspace/use-workspace-navigation";
import { CanvasHint } from "./canvas-hint";
import { SimulationControls, ZoomControls } from "./canvas-tools";
import { CircuitCanvas } from "./circuit-canvas";
import type { DockMenu, PartKind } from "./component-choices";
import { ComponentLibrary, type LibraryTab } from "./component-library";
import { ComponentPicker } from "./component-picker";
import { ContextBar } from "./context-bar";
import { Dock } from "./dock";
import { DraftNotices } from "./draft-notices";
import { EditorContext, placingKind, startPaste, startPlacement, type EditorView } from "./editor-context";
import { EmptyBoard } from "./empty-board";
import { InspectionTip } from "./inspection-tip";
import { isTyping } from "./keys";
import { RenameField } from "./rename-field";
import { ShortcutsDialog } from "./shortcuts-panel";
import { SignalsPanel } from "./signals-panel";
import { StatusBar } from "./status-bar";
import { TopBar } from "./top-bar";
import { isCompactLayout, useCompactLayout, useStackedCanvasControls, useWideLayout } from "./use-wide-layout";

/** What the editor's panels add to the keyboard: closing what they opened and reaching the library's searches. */
interface ShellKeys {
  /** Closes an open dock menu, or a panel open over the canvas on a phone. Returns whether one was open. */
  closeMenu(): boolean;
  findComponent(): void;
  findSavedCircuit(): void;
}

/** Keyboard shortcuts and presses outside the canvas that close or dismiss what is open. */
function useEditorShortcuts(view: EditorView, showShortcuts: () => void, shell: ShellKeys) {
  useEffect(() => {
    const { model, viewport, workspace: { camera } } = view;
    const unmodified = (event: KeyboardEvent) => !event.ctrlKey && !event.metaKey && !event.altKey;
    // Editing keys act on the circuit only while focus is on the canvas, or nowhere in particular.
    const onCanvas = (target: EventTarget | null) =>
      target === document.body || viewport.current?.contains(target as Node) === true;
    // Selection and clipboard keys also work from the dock and the bar above it, such as right after Align.
    const nearCanvas = (target: EventTarget | null) =>
      onCanvas(target) || (target instanceof Element && target.closest("#context-bar, #dock") !== null);
    const selectionKeys = new Set(["a", "c", "x", "v", "d"]);

    function onKeyDown(event: KeyboardEvent) {
      const { key, target } = event;
      if (view.workspace.navigating.current || document.querySelector("dialog[open]")) return;
      // Esc backs out of one thing at a time: a dock menu or open sheet, the Hand tool, then what the model has open.
      if (key === "Escape") {
        if (shell.closeMenu()) return;
        else if (camera.isHand()) camera.setHand(false);
        else model.backOut();
        return;
      }
      // Space held over the canvas pans like the Hand tool until it comes up.
      if (key === " " && unmodified(event) && !isTyping(target) && onCanvas(target)) {
        event.preventDefault();
        if (!event.repeat) camera.holdPan(true);
        return;
      }
      if (event.defaultPrevented || isTyping(target)) return;
      if ((event.ctrlKey || event.metaKey) && !event.altKey && (key === "z" || key === "Z")) {
        event.preventDefault();
        void (event.shiftKey ? model.redo() : model.undo());
        return;
      }
      const lower = key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.altKey && selectionKeys.has(lower) && nearCanvas(target)) {
        event.preventDefault();
        if (lower === "a") model.selectAll();
        else if (lower === "c") model.copySelection();
        else if (lower === "x") void model.cutSelection();
        else startPaste(view, lower === "v" ? "clipboard" : "selection");
        return;
      }
      if (!unmodified(event) || target instanceof HTMLSelectElement) return;
      const { selection, interaction } = model.getState();
      const selectedId = selection?.kind === "component" ? selection.id : undefined;
      if (key === "h" || key === "H") {
        if (event.repeat) return event.preventDefault();
        const hand = !camera.isHand();
        if (hand && interaction.kind !== "idle" && interaction.kind !== "moving") model.backOut();
        if (hand) shell.closeMenu();
        camera.setHand(hand);
      } else if ((key === "v" || key === "V") && camera.isHand()) camera.setHand(false);
      else if (key === "a" || key === "A") shell.findComponent();
      else if (key === "/") shell.findSavedCircuit();
      else if (lower === "f") {
        // Shift F fits the selected components, and F the whole circuit.
        const selected = selectedComponents(selection);
        if (event.shiftKey && selected.length > 0) camera.fit(selected);
        else camera.restore();
      }
      else if (key === "?") showShortcuts();
      else if (key === "c" || key === "C") void model.stepClock();
      else if (key === "p" || key === "P") model.toggleClockPlayback();
      else if (key === "r" || key === "R") void model.resetSimulation();
      else if (!onCanvas(target)) return;
      else if (key === "o" || key === "O") {
        if (!view.workspace.openSelectedSubcircuit()) return;
      } else if ((key === "t" || key === "T") && selectedId !== undefined) void model.toggleInput(selectedId);
      else if (key === "F2" && selectedId !== undefined) model.startRename(selectedId);
      else if ((key === "Delete" || key === "Backspace") && selection) void model.removeSelection();
      else return;
      event.preventDefault();
    }

    function onKeyUp(event: KeyboardEvent) {
      if (event.key === " ") camera.holdPan(false);
    }
    const release = () => camera.holdPan(false);

    // Feedback belongs to the interaction that caused it. Capturing clears it before a new press can show its own.
    function dismissNotice() {
      const { notice } = model.getState();
      if (notice) model.dismissNotice(notice.id);
    }

    function closeOutside(event: PointerEvent) {
      if (!(event.target as Element).closest?.("#component-picker")) model.closePicker();
    }

    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", release);
    document.addEventListener("pointerdown", dismissNotice, true);
    document.addEventListener("pointerdown", closeOutside);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", release);
      document.removeEventListener("pointerdown", dismissNotice, true);
      document.removeEventListener("pointerdown", closeOutside);
    };
  }, [view, showShortcuts, shell]);
}

/** Screen pixels the floating canvas navigation and the dock cover, which a fit keeps the circuit clear of. */
const COVERED_PX = { top: 52, bottom: 96 };
const COVERED_COMPACT_PX = { top: 60, bottom: 84 };
const COVERED_STACKED_PX = { top: 120, bottom: 84 };

export function EditorApp({ model, startup }: { model: EditorModel; startup: Startup }) {
  const viewport = useRef<HTMLDivElement>(null);
  const pointer = useRef<() => Point | undefined>(() => undefined);
  const workspace = useWorkspaceNavigation(model, viewport, startup);
  const view: EditorView = { model, viewport, pointer, workspace, showSignals };
  const compact = useCompactLayout();
  const wide = useWideLayout();
  const narrowControls = useStackedCanvasControls();
  const clocked = useSyncExternalStore(model.subscribe, () => hasClock(model.getState()));
  const stackedControls = compact && narrowControls && clocked;
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  /** Whether the library sidebar stays open beside the canvas, the author's choice on a larger screen. */
  const [libraryKept, setLibraryKept] = useState(false);
  /** Whether the library is open over the canvas on a phone. */
  const [librarySheet, setLibrarySheet] = useState(false);
  const [libraryTab, setLibraryTab] = useState<LibraryTab>("components");
  const [libraryFocus, setLibraryFocus] = useState(0);
  const [signalsOpen, setSignalsOpen] = useState(false);
  const [signalsTab, setSignalsTab] = useState<"live" | "history">("live");
  const [menu, setMenu] = useState<DockMenu>();
  /** Set when a menu opened from the keyboard, so its first part takes focus. */
  const menuFromKeyboard = useRef(false);
  const [keyboardPlacement, setKeyboardPlacement] = useState(false);
  const libraryOpen = compact ? librarySheet : libraryKept && (!signalsOpen || wide);
  // Once a placement ends, the next one, such as a saved circuit's, is aimed with the pointer unless it says otherwise.
  const placing = useSyncExternalStore(model.subscribe, () => model.getState().interaction.kind === "placing");
  const pasting = useSyncExternalStore(model.subscribe, () => model.getState().interaction.kind === "pasting");
  const wasPlacing = useRef(false);
  useEffect(() => {
    if (wasPlacing.current && !placing) setKeyboardPlacement(false);
    wasPlacing.current = placing;
  }, [placing]);
  // Copied components waiting to be placed take the bar above the dock from an open menu.
  useEffect(() => {
    if (pasting) setMenu(undefined);
  }, [pasting]);

  useLayoutEffect(() => {
    const { camera } = workspace;
    const covered = stackedControls ? COVERED_STACKED_PX : compact ? COVERED_COMPACT_PX : COVERED_PX;
    const sheet = compact && signalsOpen && document.getElementById("signals");
    if (!sheet) return camera.cover(covered);
    // On a phone the Signals sheet covers more than the dock, by a height that follows its content.
    const coverSheet = () => camera.cover({ ...covered,
      bottom: viewport.current!.getBoundingClientRect().bottom - sheet.getBoundingClientRect().top });
    coverSheet();
    const observer = new ResizeObserver(coverSheet);
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [compact, stackedControls, signalsOpen, workspace.camera]);

  useLayoutEffect(() => {
    if (!menu || !menuFromKeyboard.current) return;
    menuFromKeyboard.current = false;
    document.querySelector<HTMLButtonElement>("#context-bar [data-choice]")?.focus();
  }, [menu]);

  // A press anywhere but the dock and its menu closes the menu, as Esc does.
  useEffect(() => {
    if (!menu) return;
    function closeElsewhere(event: PointerEvent) {
      if (!(event.target as Element).closest?.("#dock, #context-bar")) setMenu(undefined);
    }
    document.addEventListener("pointerdown", closeElsewhere);
    return () => document.removeEventListener("pointerdown", closeElsewhere);
  }, [menu]);

  const focusDock = (item: string) => document.querySelector<HTMLElement>(`#dock [data-dock="${item}"]`)?.focus();

  function showLibrary(tab: LibraryTab, focusSearch: boolean) {
    setLibraryTab(tab);
    setMenu(undefined);
    if (isCompactLayout()) {
      setLibrarySheet(true);
      setSignalsOpen(false);
    } else {
      setLibraryKept(true);
      if (!wide) setSignalsOpen(false);
    }
    if (focusSearch) setLibraryFocus((request) => request + 1);
  }

  function closeLibrary(returnFocus: boolean) {
    if (isCompactLayout()) setLibrarySheet(false);
    else setLibraryKept(false);
    if (returnFocus) focusDock("library");
  }

  const shell: ShellKeys = {
    closeMenu() {
      if (menu) {
        setMenu(undefined);
        focusDock(menu);
      } else if (isCompactLayout() && librarySheet) closeLibrary(true);
      else if (isCompactLayout() && signalsOpen) {
        setSignalsOpen(false);
        document.getElementById("signals-toggle")?.focus();
      } else return false;
      return true;
    },
    findComponent: () => showLibrary("components", true),
    findSavedCircuit: () => showLibrary("saved", true),
  };
  useEditorShortcuts(view, () => setShortcutsOpen(true), shell);

  /** Starts placing from the dock, a dock menu, or the library. A part already waiting is put away instead. */
  function place(kind: PartKind, keyboard: boolean) {
    setMenu(undefined);
    // A fitted view refits as the sheet closes, so close it before the part goes to the middle of the view.
    if (isCompactLayout()) flushSync(() => {
      setLibrarySheet(false);
      setSignalsOpen(false);
    });
    if (placingKind(model.getState()) === kind) {
      model.backOut();
      return;
    }
    setKeyboardPlacement(keyboard);
    void startPlacement(view, kind);
  }

  function openMenu(next: DockMenu | undefined, event: MouseEvent) {
    const { interaction } = model.getState();
    if (next && interaction.kind !== "idle" && interaction.kind !== "moving") model.backOut();
    if (next) workspace.camera.setHand(false);
    menuFromKeyboard.current = event.detail === 0;
    setMenu(next);
  }

  function showSignals(tab: "live" | "history") {
    setSignalsTab(tab);
    if (tab === "live") requestAnimationFrame(() => document.getElementById("signals")?.scrollTo({ top: 0 }));
    setSignalsOpen(true);
    setMenu(undefined);
    if (isCompactLayout()) setLibrarySheet(false);
  }

  function toggleSignals() {
    const next = !signalsOpen;
    setSignalsOpen(next);
    if (next && isCompactLayout()) setLibrarySheet(false);
  }

  return (
    <EditorContext value={view}>
      {workspace.pending && <p role="status" className="absolute top-12 left-4 z-50 rounded-md border bg-background px-3 py-1 shadow-float">
        {workspace.pending}
      </p>}
      <main inert={Boolean(workspace.pending)} className="relative grid h-dvh grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto]">
        <div>
          <TopBar simulation={!compact} signalsOpen={signalsOpen} onToggleSignals={toggleSignals}
            onOpenSaved={() => showLibrary("saved", true)} onShortcuts={() => setShortcutsOpen(true)} />
          <DraftNotices />
        </div>
        <div className="relative flex min-h-0">
          <ComponentLibrary open={libraryOpen} overlay={compact} tab={libraryTab} focusRequest={libraryFocus}
            onTab={setLibraryTab} onClose={closeLibrary} onDismissSheet={() => setLibrarySheet(false)}
            onPlace={place} />
          <div data-stacked-controls={stackedControls || undefined} className="group/canvas relative min-w-0 flex-1 bg-background [container-type:size]">
            <div ref={viewport} id="canvas-scroll" className="absolute inset-0 overflow-hidden">
              <CircuitCanvas />
            </div>
            <ZoomControls className="absolute top-[15px] left-4 z-20 max-sm:top-2 max-sm:left-2" />
            {compact && <SimulationControls className={`absolute ${stackedControls ? "top-[66px]" : "top-2"} right-2 z-20 rounded-[9px] border bg-background p-0.5 shadow-xs`} />}
            <ComponentPicker />
            <RenameField />
            <CanvasHint />
            <InspectionTip />
            <EmptyBoard />
            <ContextBar menu={menu} keyboardPlacement={keyboardPlacement}
              onChoose={(kind, event) => place(kind, event.detail === 0)}
              onCloseMenu={() => {
                if (!menu) return;
                setMenu(undefined);
                focusDock(menu);
              }} />
            <Dock menu={menu} libraryOpen={libraryOpen}
              onPlace={(kind, event) => place(kind, event.detail === 0)}
              onMenu={openMenu}
              onLibrary={(event) => libraryOpen ? closeLibrary(false) : showLibrary(libraryTab, event.detail === 0)} />
            {!compact && (
              <Button variant="outline" size="icon-sm" id="shortcuts-toggle"
                className="absolute right-4 bottom-[19px] z-20 size-7 rounded-full text-xs text-muted-foreground"
                aria-haspopup="dialog" aria-controls="shortcuts" aria-keyshortcuts="?"
                aria-label="Editing shortcuts" title="Editing shortcuts (?)" onClick={() => setShortcutsOpen(true)}>
                ?
              </Button>
            )}
            <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
          </div>
          <SignalsPanel tab={signalsTab} onTab={setSignalsTab} open={signalsOpen} overlay={compact} onClose={(returnFocus) => {
            setSignalsOpen(false);
            if (returnFocus) document.getElementById("signals-toggle")?.focus();
          }} />
        </div>
        <StatusBar />
      </main>
    </EditorContext>
  );
}
