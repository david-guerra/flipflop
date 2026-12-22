import { Button } from "@/components/ui/button";
import { pristineBlankDraft } from "../workspace/use-workspace-navigation";
import { partOf, PartIcon } from "./component-choices";
import { useEditor, useEditorView } from "./editor-context";
import { WorkspaceIcon } from "./workspace-icon";

const and = partOf("AND");

/** What a blank draft says: start from a part in the dock, or try the half adder. */
export function EmptyBoard() {
  const view = useEditorView();
  const canTryExample = view.workspace.canOpenHalfAdder(useEditor(pristineBlankDraft));
  const empty = useEditor((state) => state.draft.netlist.components.length === 0 && state.interaction.kind === "idle");
  return (
    <div id="empty-board" hidden={!empty}
      className="pointer-events-none absolute inset-x-0 top-0 bottom-24 grid place-content-center justify-items-center gap-2 p-4 text-center">
      <span className="text-muted-foreground"><PartIcon part={and} size={37} /></span>
      <h2 className="text-[15px] font-semibold tracking-tight">Start with a component</h2>
      <p className="max-w-64 text-xs text-muted-foreground">
        <span className="pointer-coarse:hidden max-sm:hidden">Choose a part below, then click anywhere on the canvas to place it.</span>
        <span className="hidden pointer-coarse:inline max-sm:inline">Choose a part below, then tap the canvas to place it.</span>
      </p>
      {canTryExample && (
        <Button id="try-half-adder" type="button" variant="ghost" size="sm" className="pointer-events-auto touch-target text-action hover:text-action"
          onClick={view.workspace.openHalfAdder}>
          Explore the half adder <WorkspaceIcon name="next" size={14} />
        </Button>
      )}
    </div>
  );
}
