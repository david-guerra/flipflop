import { Button } from "@/components/ui/button";
import { useEditorView } from "./editor-context";

const bar = "flex min-h-9 items-center gap-3 border-b bg-chrome px-4 py-1 text-xs [overflow-wrap:anywhere]";

export function DraftNotices() {
  const { workspace: { active, setActive, unstored } } = useEditorView();
  return (
    <>
      {unstored.length > 0 && <p role="alert" className={bar}>
        <span className="report-error">
          Flipflop couldn’t keep a copy of {unstored.join(", ")}, so closing or reloading would lose the latest changes.
          Save your work, or keep Flipflop open.
        </span>
      </p>}
      {active.heldExample && <div className={bar}>
        <p role="status" className="min-w-0 flex-1">
          This is your unsaved draft. The half adder example would have replaced it, so it didn’t open. Save or discard
          the draft to try the example.
        </p>
        <Button variant="ghost" size="sm" className="shrink-0 max-sm:h-11"
          onClick={() => setActive((draft) => ({ ...draft, heldExample: undefined }))}>Got it</Button>
      </div>}
    </>
  );
}
