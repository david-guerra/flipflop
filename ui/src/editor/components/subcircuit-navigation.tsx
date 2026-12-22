import { Fragment, useState } from "react";
import { followsParentInputs } from "../model/editor-model";
import { draftName } from "../workspace/use-workspace-navigation";
import { CircuitDialog, NameCircuitDialog, type DialogRef } from "./circuit-dialog";
import { useEditor, useEditorView } from "./editor-context";
import { Button } from "./ui/button";
import { WorkspaceIcon } from "./workspace-icon";

/** The last two ancestors fit on a wide header. The full path is also in the circuit menu. */
export function CircuitBreadcrumbs({ path }: { path: DialogRef }) {
  const { workspace: { parents, back, companion } } = useEditorView();
  if (!parents.length) return null;
  return (
    <nav aria-label="Parent circuits" className="flex min-w-0 items-center text-muted-foreground max-sm:shrink-0">
      {parents.length > 2 && <Button variant="ghost" size="icon-sm" className="max-lg:hidden"
        aria-label="Show circuit path" aria-haspopup="dialog" onClick={() => path.current?.showModal()}>…</Button>}
      {parents.slice(-2).map(({ draft }, i, visible) => {
        const index = parents.length - visible.length + i;
        const name = draftName(draft);
        const label = index ? `${parents[index - 1].placement} · ${name}` : name;
        const last = index === parents.length - 1;
        return (
          <Fragment key={index}>
            <Button variant="ghost" id={last ? "subcircuit-back" : undefined}
              className={`h-8 min-w-0 max-w-44 shrink px-1.5 text-sm font-normal ${last ? "max-sm:size-11 max-sm:shrink-0" : "max-lg:hidden"}`}
              aria-label={`Back to ${name}`} title={`Back to ${label}`} disabled={!companion} onClick={() => back(index)}>
              {last && <span className="sm:hidden"><WorkspaceIcon name="back" /></span>}
              <span className="truncate max-sm:hidden">{label}</span>
            </Button>
            <span className={`shrink-0 ${last ? "max-sm:hidden" : "max-lg:hidden"}`}><WorkspaceIcon name="next" size={14} /></span>
          </Fragment>
        );
      })}
    </nav>
  );
}

const barAction = "gap-1 px-1.5 text-xs font-medium text-action has-[>svg]:px-1.5 max-sm:h-11";

/** The path identifies a particular placement. Usage counts refer to the shared saved circuit. */
export function SubcircuitNavigation({ path, usage }: { path: DialogRef; usage: DialogRef }) {
  const { workspace: { active, navigationError, parents, placement, back, companion } } = useEditorView();
  const placements = active.placements ?? [];
  const count = placements.reduce((total, parent) => total + parent.count, 0);
  const where = placements.map(({ parentName, count }) => `${parentName} (${count})`).join(", ");
  const name = draftName(active);
  return (
    <>
      {(placement || navigationError) && (
        <section id="subcircuit-navigation" aria-label="Subcircuit navigation"
          className="flex min-h-9 flex-wrap items-center gap-x-3 border-b bg-chrome px-3 text-xs">
          {placement && <span className="max-w-[35%] truncate font-medium lg:hidden" title={placement}>{placement}</span>}
          {placement && active.placements && <div role="status" className="text-muted-foreground"
            title={where ? `Used in ${where}. Saved changes also reach dependent circuits.` : undefined}>
            {count ? <Button variant="ghost" size="sm" className="gap-1 px-1 text-xs font-normal has-[>svg]:px-1 max-sm:h-11"
              aria-haspopup="dialog" onClick={() => usage.current?.showModal()}>
              {count === 1 ? "1 placement · Saving changes every use" : `${count} placements · Saving changes all of them`}
              <WorkspaceIcon name="chevron" size={14} />
            </Button> : "No saved placements yet"}
          </div>}
          {placement && <PlacementInputs placement={placement} />}
          {placement && companion && <MakeIndependent />}
          {navigationError && <p role="alert" className="report-error [overflow-wrap:anywhere]">{navigationError}</p>}
        </section>
      )}
      {placement && <CircuitDialog dialog={path} title="Circuit path">
        {parents.map(({ draft }, index) => (
          <Button key={index} variant="ghost" disabled={!companion}
            className="h-auto min-h-10 w-full justify-start whitespace-normal text-left font-normal [overflow-wrap:anywhere] max-sm:min-h-11"
            onClick={() => { path.current?.close(); back(index); }}>
            <WorkspaceIcon name="back" />
            {index ? `${parents[index - 1].placement} · ` : ""}{draftName(draft)}
          </Button>
        ))}
        <p aria-current="page" className="px-3 py-2 font-semibold">{placement} · {name}</p>
      </CircuitDialog>}
      {count > 0 && <CircuitDialog dialog={usage} title="Used by">
        <p className="mb-3 text-muted-foreground">Saving {name} updates these direct placements and the circuits that use them.</p>
        <ul className="divide-y">
          {placements.map(({ parentId, parentName, count }) => (
            <li key={parentId} className="flex justify-between gap-3 py-2">
              <span>{parentName}</span>
              <span className="shrink-0 text-muted-foreground">{count} {count === 1 ? "placement" : "placements"}</span>
            </li>
          ))}
        </ul>
      </CircuitDialog>}
    </>
  );
}

/** Whether the open circuit reads what its placement receives. After a local change, one button brings that back. */
function PlacementInputs({ placement }: { placement: string }) {
  const { model } = useEditorView();
  const following = useEditor(followsParentInputs);
  if (following === undefined) return null;
  if (following) return <span className="truncate text-muted-foreground max-sm:hidden">Inputs from {placement}</span>;
  return (
    <Button variant="ghost" size="sm" className={barAction} title={`Read the inputs from ${placement} again`}
      onClick={() => void model.resetSimulation()}>
      Restore inputs
    </Button>
  );
}

/** Offers to edit only the placement the author followed, by giving it a saved copy of this circuit. */
function MakeIndependent() {
  const { workspace: { active, companion, isActiveDirty, makeIndependent, nameForCopy, parents } } = useEditorView();
  const [suggested, setSuggested] = useState<string>();
  const name = draftName(active);
  const { draft, placement } = parents.at(-1)!;
  const parent = draftName(draft);
  /** The placement of the parent, when the path goes further up. */
  const above = parents.at(-2)?.placement;
  return (
    <>
      <Button variant="ghost" size="sm" className={`${barAction} ml-auto`} title="Edit only this placement"
        onClick={() => void nameForCopy(companion!, name).catch(() => `${name} copy`).then(setSuggested)}>
        <WorkspaceIcon name="duplicate" size={14} />Make independent
      </Button>
      {suggested !== undefined && (
        <NameCircuitDialog title="Make independent" label="Copy name" action="Create copy" suggested={suggested}
          onSave={(copyName) => makeIndependent(companion!, copyName)} onClose={() => setSuggested(undefined)}>
          <p>{placement} in {parent} gets its own copy of {name}. Other placements keep the original.</p>
          {isActiveDirty() && <p>Your unsaved changes move to the copy.</p>}
          <p>
            {above
              ? `Next, save ${parent} to use the copy everywhere ${parent} is used, or choose Make independent there to change only ${above}.`
              : `Next, save ${parent} to keep the new link.`}
          </p>
        </NameCircuitDialog>
      )}
    </>
  );
}
