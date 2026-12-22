import { useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import { useEditorView } from "./editor-context";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { WorkspaceIcon } from "./workspace-icon";

export type DialogRef = RefObject<HTMLDialogElement | null>;

export function CircuitDialog({ dialog, title, busy = false, onClose, children }: {
  dialog: DialogRef; title: string; busy?: boolean; onClose?(): void; children: ReactNode;
}) {
  return (
    <dialog ref={dialog} aria-label={title} onClose={onClose} onCancel={(event) => { if (busy) event.preventDefault(); }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) event.currentTarget.close();
      }} className="fixed inset-0 m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-sm overflow-auto rounded-lg border bg-background p-0 text-sm text-foreground shadow-float backdrop:bg-black/40">
      <div className="p-4 [overflow-wrap:anywhere]">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="font-semibold">{title}</h2>
          <Button variant="ghost" size="icon-sm" className="touch-target" aria-label="Close" disabled={busy} onClick={() => dialog.current?.close()}>
            <WorkspaceIcon name="close" />
          </Button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

/**
 * Asks for the name of a circuit about to be saved. It opens as it mounts, and stays open with the reason when saving
 * fails. A `refusal` takes the place of the question.
 */
export function NameCircuitDialog({ title, label, action, suggested = "", refusal, onSave, onClose, children }: {
  title: string; label: string; action: string; suggested?: string; refusal?: string;
  onSave(name: string): Promise<void>; onClose(): void; children?: ReactNode;
}) {
  const { model } = useEditorView();
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState(suggested);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useLayoutEffect(() => {
    dialog.current!.showModal();
    field.current?.focus();
    field.current?.select();
  }, []);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onSave(name.trim());
      dialog.current?.close();
      model.focusSelection();
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }

  return (
    <CircuitDialog dialog={dialog} title={title} busy={busy} onClose={onClose}>
      {refusal ? <p>{refusal}</p> : (
        <form className="grid gap-3" onSubmit={(event) => void save(event)}>
          <label className="grid gap-1.5">
            {label}
            <Input ref={field} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          {children}
          {error && <p role="alert" className="report-error">{error}</p>}
          <Button className="justify-self-start max-sm:min-h-11" disabled={busy || !name.trim()}>{action}</Button>
        </form>
      )}
    </CircuitDialog>
  );
}
