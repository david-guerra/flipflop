import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { SavedCircuitEntry, SavedCircuitSummary } from "../../format/saved-circuit";
import { chooseFolder, openLastFolder } from "../workspace/app-client";
import { connectCompanion, PairingRefused, SaveConflict, type CompanionClient } from "../workspace/companion-client";
import { inApp } from "../workspace/in-app";
import {
  detachSavedCircuit, draftName, hasSavedRevision, summary, type DraftKey,
} from "../workspace/use-workspace-navigation";
import { useEditor, useEditorView } from "./editor-context";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function WorkspaceDialog({ children }: { children(actions: {
  show(): void; save(): void; copy(): void; newCircuit(): void; discard(): void; busy: boolean;
}): ReactNode }) {
  const { model, workspace } = useEditorView();
  const { companion, setCompanion, workspaceId, active, setActive, inactiveDrafts } = workspace;
  const { saved, name, conflict } = active;
  const hasComponents = useEditor((state) => state.draft.netlist.components.length > 0);
  const activeIsDirty = useSyncExternalStore(model.subscribe, workspace.isActiveDirty);
  const hasUnsavedChanges = activeIsDirty || inactiveDrafts.size > 0;
  const dialog = useRef<HTMLDialogElement>(null);
  const newDialog = useRef<HTMLDialogElement>(null);
  const discardDialog = useRef<HTMLDialogElement>(null);
  const [discarding, setDiscarding] = useState<{ key: DraftKey; saved: boolean }>();
  const nameField = useRef<HTMLInputElement>(null);
  const pairingField = useRef<HTMLInputElement>(null);
  const folderButton = useRef<HTMLButtonElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const [purpose, setPurpose] = useState<"save" | "connect">();
  const [copying, setCopying] = useState(false);
  const [copyName, setCopyName] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [circuits, setCircuits] = useState<SavedCircuitSummary[]>([]);
  const [openingLatest, setOpeningLatest] = useState(false);
  const [switchTarget, setSwitchTarget] = useState<CompanionClient>();
  const [busy, setBusy] = useState(false);
  const performing = useRef(false);
  const [feedback, setFeedback] = useState<{ kind: "success" | "error"; message: string; pairing?: boolean }>();
  const finished = useRef(false);
  useEffect(() => {
    if (feedback?.kind !== "success") return;
    const timeout = window.setTimeout(() => setFeedback(undefined), 6000);
    return () => window.clearTimeout(timeout);
  }, [feedback]);
  const updating = conflict || copying ? undefined : saved;
  const latest = conflict?.workspaceId && conflict.workspaceId === companion?.workspaceId
    ? circuits.find(({ id }) => id === conflict.id) : undefined;

  useLayoutEffect(() => {
    if (!hasUnsavedChanges) return;
    function warnBeforeLeaving(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warnBeforeLeaving);
    return () => window.removeEventListener("beforeunload", warnBeforeLeaving);
  }, [hasUnsavedChanges]);

  async function perform(action: () => Promise<void>, pending?: string) {
    if (performing.current) return;
    performing.current = true;
    if (pending) {
      workspace.navigating.current = true;
      workspace.setPending(pending);
    }
    setBusy(true);
    setFeedback(undefined);
    try {
      await action();
    } catch (error) {
      const pairing = error instanceof PairingRefused;
      if (pairing && !dialog.current?.open) dialog.current?.showModal();
      setFeedback({ kind: "error", message: error instanceof Error ? error.message : String(error), pairing });
    } finally {
      performing.current = false;
      if (pending) {
        workspace.navigating.current = false;
        workspace.setPending(undefined);
      }
      setBusy(false);
    }
  }

  useLayoutEffect(() => {
    if (workspace.pending || !(purpose || feedback?.pairing)) return;
    (pairingField.current ?? folderButton.current ?? nameField.current ?? saveButton.current)?.focus();
  }, [purpose, workspace.pending, busy, companion, feedback]);

  useLayoutEffect(() => {
    if (busy || !finished.current) return;
    finished.current = false;
    if (document.activeElement === document.body || document.activeElement?.closest("header")) model.focusSelection();
  });

  function show(purpose?: "save" | "connect", { copy = false, load = true } = {}) {
    setPurpose(purpose);
    setCopying(copy);
    setCopyName("");
    setFeedback(undefined);
    setOpeningLatest(false);
    setSwitchTarget(undefined);
    dialog.current?.showModal();
    if (companion && load) void perform(async () => setCircuits(await companion.list()));
  }

  useLayoutEffect(() => {
    workspace.workspaceDialog.current = { connect: () => inApp ? connect(chooseFolder) : show("connect"), discard: askToDiscard };
    return () => { workspace.workspaceDialog.current = undefined; };
  });

  async function activateWorkspace(client: CompanionClient, switchingWorkspaces: boolean) {
    const available = await client.list();
    await client.folder?.remember();
    if (switchingWorkspaces) {
      await workspace.resetWorkspace();
    } else if (saved && !conflict && !available.some(({ id }) => id === saved.id)) {
      setActive(detachSavedCircuit);
    }
    workspace.joinWorkspace(client.workspaceId);
    setCircuits(available);
    setCompanion(client);
    setPairingCode("");
    setSwitchTarget(undefined);
    if (!switchingWorkspaces && (!conflict || conflict.workspaceId === client.workspaceId)) {
      await model.refreshSubcircuits(client.resolveSubcircuits, (conflict ?? saved)?.id);
    }
    if (purpose === "connect" && !conflict) closeFinished();
  }

  function closeFinished() {
    dialog.current?.close();
    finished.current = true;
  }

  function disconnect() {
    setCompanion(undefined);
    setCircuits([]);
    setOpeningLatest(false);
  }

  function connect(open: () => Promise<CompanionClient | undefined>) {
    void perform(async () => {
      const client = await open();
      if (!client) return;
      const switchingWorkspaces = workspaceId.current !== undefined && workspaceId.current !== client.workspaceId;
      if (switchingWorkspaces) {
        await model.settleRename();
        if (workspace.isActiveDirty() || inactiveDrafts.size > 0) {
          setPairingCode("");
          setSwitchTarget(client);
          if (!dialog.current?.open) dialog.current?.showModal();
          return;
        }
      }
      await activateWorkspace(client, switchingWorkspaces);
    });
  }

  useEffect(() => {
    if (inApp) connect(openLastFolder);
  }, []);

  function requestSave() {
    if (busy) return;
    if (companion && saved && !conflict) save(false, true);
    else show("save");
  }

  function requestNew() {
    if (busy) return;
    void perform(async () => {
      await model.settleRename();
      if (workspace.hasDirtyUntitled()) newDialog.current?.showModal();
      else await workspace.startNewDraft();
    }, "Opening new circuit…");
  }

  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (!document.querySelector("dialog[open]") && !workspace.navigating.current && !event.repeat) requestSave();
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  });

  function save(copy = copying, closeAfter = false) {
    if (!companion || busy) return;
    void perform(async () => {
      await model.settleRename();
      const { draft } = model.getState();
      const { netlist } = draft;
      const contents = { netlist, positions: Object.fromEntries(draft.positions) };
      const target = copy ? undefined : conflict ? undefined : saved;
      const chosenName = (copy ? copyName : name).trim();
      if (!target && !chosenName) throw new Error("Enter a circuit name.");
      if (copy && (chosenName === draftName(active).trim()
        || (await companion.list()).some((circuit) => circuit.name === chosenName))) {
        throw new Error("Choose a distinct name for the copy.");
      }
      let entry: SavedCircuitEntry;
      try {
        entry = target ? await companion.update(target, contents) : await companion.create(chosenName, contents);
      } catch (error) {
        if (closeAfter && error instanceof PairingRefused) setPurpose("save");
        if (!(error instanceof SaveConflict) || !target) throw error;
        setActive({ ...active, conflict: target, name: "" });
        setOpeningLatest(false);
        setCopying(false);
        if (closeAfter) setPurpose("save");
        dialog.current?.showModal();
        setCircuits(await companion.list());
        return;
      }
      const current = summary(entry);
      if (copy) await workspace.activateCopy(entry, companion);
      else workspace.finishSave({
        circuitId: current.id, baseline: draft, saved: { ...current, workspaceId: companion.workspaceId },
        name: "", placements: target ? active.placements : undefined, exampleNetlist: active.exampleNetlist,
      });
      setOpeningLatest(false);
      setFeedback({ kind: "success", message: `Saved ${current.name}.` });
      if (closeAfter || purpose === "save") closeFinished();
      workspace.savedCircuitsChanged();
    }, closeAfter ? "Saving circuit…" : undefined);
  }

  function openLatest(id: string) {
    void perform(async () => {
      await workspace.openFromCircuits(companion, { key: id, openLatest: true });
      dialog.current?.close();
    });
  }

  function askToDiscard(key: DraftKey) {
    if (key === workspace.activeKey && hasSavedRevision(active) && !companion) {
      show();
      setFeedback({ kind: "error", message: "Going back to the last saved revision needs the circuit workspace. "
        + "Open it, then discard your changes. Your draft is kept." });
      return;
    }
    void perform(async () => {
      const draft = key === workspace.activeKey ? active : inactiveDrafts.get(key)?.draft;
      let saved = draft !== undefined && hasSavedRevision(draft);
      if (saved && companion) {
        const available = await companion.list().catch((error: unknown) => {
          if (key === workspace.activeKey) throw error;
        });
        if (available) saved = available.some(({ id }) => id === key);
      }
      setDiscarding({ key, saved });
      discardDialog.current?.showModal();
    });
  }

  function discard() {
    discardDialog.current?.close();
    if (!discarding) return;
    const { key, saved } = discarding;
    const open = key === workspace.activeKey;
    void perform(async () => {
      await workspace.discardDraft(companion, key, saved);
      if (open) dialog.current?.close();
    }, open ? "Discarding draft…" : undefined);
  }

  const report = feedback && (
    <p id={feedback.kind === "error" ? "workspace-error" : "workspace-status"} role={feedback.kind === "error" ? "alert" : "status"}
      className={feedback.kind === "error" ? "report-error break-words" : "break-words"}>
      {feedback.message}
    </p>
  );
  const discardingOpen = discarding?.key === workspace.activeKey;
  const discardingDraft = discardingOpen ? active : inactiveDrafts.get(discarding?.key)?.draft;

  return (
    <>
      {children({ show: () => show(), save: requestSave, copy: () => show("save", { copy: true }), newCircuit: requestNew,
        discard: () => askToDiscard(workspace.activeKey), busy })}
      <dialog ref={newDialog} id="new-circuit-dialog" aria-labelledby="new-circuit-title"
        className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border bg-background p-5 text-foreground shadow-float backdrop:bg-black/40">
        <h2 id="new-circuit-title" className="font-semibold">Replace your untitled circuit?</h2>
        <p className="my-3">It has changes you haven’t saved. Your other circuits stay as they are.</p>
        <div className="flex flex-wrap gap-2 [&_button]:min-h-11">
          <Button autoFocus variant="outline" onClick={() => newDialog.current?.close()}>Cancel</Button>
          <Button onClick={() => {
            newDialog.current?.close();
            void perform(async () => {
              if (active.circuitId || active.conflict) await workspace.openFromCircuits(companion, { key: undefined });
              show("save", { load: false });
              if (companion) setCircuits(await companion.list());
            }, "Opening untitled draft…");
          }}>Save first</Button>
          <Button variant="outline" onClick={() => {
            newDialog.current?.close();
            void perform(async () => { await workspace.startNewDraft(true); }, "Opening new circuit…");
          }}>Replace</Button>
        </div>
      </dialog>
      <dialog ref={discardDialog} id="discard-dialog" aria-labelledby="discard-title"
        className="fixed inset-0 m-auto w-[calc(100%-2rem)] max-w-md rounded-lg border bg-background p-5 text-foreground shadow-float backdrop:bg-black/40">
        <h2 id="discard-title" className="font-semibold [overflow-wrap:anywhere]">
          Discard your changes to {discardingDraft && draftName(discardingDraft)}?
        </h2>
        <p className="my-3">
          {discarding?.saved
            ? !discardingOpen ? "The saved circuit stays as it is."
              : active.hasNewerRevision ? "The newer version opens instead." : "The circuit goes back to its last saved revision."
            : `This draft has no saved revision to go back to${!discardingOpen ? ""
              : inactiveDrafts.has(undefined) ? ", so your untitled draft opens" : ", so a blank circuit opens"}.`}
          {" "}You can’t undo this. Your other drafts are kept.
        </p>
        <div className="flex flex-wrap gap-2 [&_button]:min-h-11">
          <Button autoFocus onClick={() => discardDialog.current?.close()}>Keep draft</Button>
          <Button variant="outline" onClick={discard}>Discard draft</Button>
        </div>
      </dialog>
      {feedback?.kind === "error" && !dialog.current?.open && (
        <div className="flex min-h-9 items-center gap-3 border-b bg-chrome px-4 py-1 text-xs">
          <p role="alert" className="report-error min-w-0 flex-1 [overflow-wrap:anywhere]">{feedback.message}</p>
          <Button variant="ghost" size="sm" className="shrink-0 max-sm:h-11" aria-label="Dismiss save message" onClick={() => setFeedback(undefined)}>×</Button>
        </div>
      )}
      {feedback?.kind === "success" && !dialog.current?.open && (
        <p role="status" className="pointer-events-none absolute top-[62px] left-1/2 z-40 w-max max-w-[min(24rem,calc(100%-2rem))] -translate-x-1/2 truncate rounded-md border bg-background px-3 py-2 text-xs shadow-float">
          {feedback.message}
        </p>
      )}
      <dialog
        id="workspace-dialog" ref={dialog} aria-labelledby="workspace-title"
        onClick={(event) => { if (event.target === event.currentTarget && !busy) event.currentTarget.close(); }}
        onCancel={(event) => { if (busy) event.preventDefault(); }}
        onClose={() => {
          setPurpose(undefined);
          setSwitchTarget(undefined);
          setFeedback((current) => current?.kind === "error" ? undefined : current);
        }}
        className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-lg border bg-background p-5 text-foreground shadow-float backdrop:bg-black/40 [&_button]:max-sm:min-h-11"
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <h2 id="workspace-title" className="text-sm font-semibold">{copying ? "Save a copy" : "Circuit workspace"}</h2>
          <Button
            variant="ghost" size="sm" id="workspace-close" disabled={busy} onClick={() => dialog.current?.close()}
          >
            Close
          </Button>
        </div>
        {conflict ? (
          <div className="mb-4 grid gap-2 rounded-md border p-3">
            <p id={feedback?.kind === "error" ? undefined : "workspace-error"} role="alert" className="report-error break-words">
              Save conflict. {conflict.workspaceId
                ? `${conflict.name} changed in the workspace.`
                : `The original workspace for ${conflict.name} could not be verified.`} {active.stored
                ? inApp ? "Your draft is kept." : "Your draft stays in this tab when you reload."
                : "Keep Flipflop open to retain your current draft."}
            </p>
            {!conflict.workspaceId && !companion && (
              <p>Pair with the updated companion to save this draft as a new circuit.</p>
            )}
            {latest ? (
              <Button variant="outline" size="sm" className="justify-self-start" disabled={busy} onClick={() => setOpeningLatest(true)}>
                Open latest saved revision
              </Button>
            ) : null}
          </div>
        ) : null}
        {switchTarget ? (
          <div className="grid gap-2">
            <p>{inApp ? "This is a different folder. Opening it" : "This companion serves a different circuit workspace. Switching"} discards
              your unsaved drafts.</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy} onClick={() => void perform(() => activateWorkspace(switchTarget, true))}>
                Discard and switch
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} autoFocus onClick={() => {
                setSwitchTarget(undefined);
                setFeedback({ kind: "success", message: companion ? "Draft kept."
                  : `Draft kept. ${inApp ? "Choose its folder" : "Reconnect to its original workspace"} to save changes.` });
              }}>
                Keep draft
              </Button>
            </div>
            {report}
          </div>
        ) : companion ? (
          <>
            {openingLatest && latest ? (
              <div className="mb-3 rounded-md border p-3">
                <p className="mb-2">Opening the latest saved revision of {latest.name} discards this recovery draft.</p>
                <Button size="sm" disabled={busy} onClick={() => openLatest(latest.id)}>Discard and open</Button>
                <Button size="sm" variant="ghost" disabled={busy} autoFocus onClick={() => setOpeningLatest(false)}>Keep editing</Button>
              </div>
            ) : null}
            <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); save(); }}>
              {updating ? (
                <p className="break-all font-medium" title={updating.id}>{updating.name}</p>
              ) : (
                <>
                  <label htmlFor="circuit-name">Circuit name</label>
                  <Input ref={nameField} id="circuit-name" maxLength={80} value={copying ? copyName : name}
                    onChange={(event) => {
                      const name = event.target.value;
                      if (copying) setCopyName(name);
                      else setActive((current) => ({ ...current, name }));
                    }} />
                </>
              )}
              {report}
              <p id="workspace-draft-status" className="text-xs text-muted-foreground" role="status">
                {activeIsDirty ? "Unsaved changes" : updating ? "Saved" : "Not saved"}
              </p>
              <Button ref={saveButton} id="workspace-save" className="justify-self-start" disabled={busy || !hasComponents || (!updating && !(copying ? copyName : name).trim())}>
                {copying ? "Save a copy" : updating ? "Save changes" : conflict ? "Save draft as new circuit" : "Save circuit"}
              </Button>
            </form>
            {companion.folder ? (
              <div className="mt-4 flex items-center justify-between gap-3 border-t pt-3">
                <p id="workspace-folder" className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]" title={companion.folder.path}>
                  Folder: {companion.folder.path.split("/").at(-1)}
                </p>
                <Button className="shrink-0" variant="ghost" size="sm" disabled={busy} onClick={() => connect(chooseFolder)}>
                  Open another folder…
                </Button>
              </div>
            ) : (
              <Button id="workspace-disconnect" className="mt-3" variant="ghost" size="sm" disabled={busy} onClick={() => {
                disconnect();
                setFeedback(undefined);
              }}>
                Disconnect
              </Button>
            )}
          </>
        ) : inApp ? (
          <div className="grid gap-3">
            <p className="text-muted-foreground">Circuits are files in a folder you choose.</p>
            {report}
            <Button ref={folderButton} id="workspace-choose" className="justify-self-start" disabled={busy} onClick={() => connect(chooseFolder)}>
              Choose folder…
            </Button>
          </div>
        ) : (
          <form className="grid gap-2" onSubmit={(event) => {
            event.preventDefault();
            connect(() => connectCompanion(pairingCode.trim(), disconnect));
          }}>
            <p className="text-muted-foreground">
              <a href="./index.html#save-circuits" target="_blank" rel="noopener" className="underline underline-offset-2">
                Save circuits to a folder (opens in a new tab)
              </a>. Paste the pairing code from your terminal. Allow Firefox to access device apps and services if prompted.
            </p>
            <label htmlFor="pairing-code">Pairing code</label>
            <Input ref={pairingField} id="pairing-code" type="password" autoComplete="off" disabled={busy} value={pairingCode}
              onChange={(event) => setPairingCode(event.target.value)} />
            {report}
            <Button id="workspace-connect" className="justify-self-start" disabled={busy || !pairingCode.trim()}>
              {busy ? "Connecting…" : "Connect"}
            </Button>
          </form>
        )}
      </dialog>
    </>
  );
}
