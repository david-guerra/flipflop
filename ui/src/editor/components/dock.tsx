import type { MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { dockMenus, partOf, PartIcon, type DockMenu, type PartKind } from "./component-choices";
import { placingKind, useEditor } from "./editor-context";
import { WorkspaceIcon } from "./workspace-icon";

const dockButton = "flex h-[53px] min-w-[60px] flex-col items-center justify-center gap-1 rounded-xl px-2 text-[11.5px] "
  + "font-medium text-foreground outline-none hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring "
  + "aria-expanded:bg-action-tint aria-expanded:text-action aria-pressed:bg-action-tint aria-pressed:text-action max-sm:min-w-0 max-sm:flex-1";

const menuOf = (kind: PartKind | "SUBCIRCUIT" | undefined) =>
  (Object.keys(dockMenus) as DockMenu[]).find((menu) => dockMenus[menu].parts.some((part) => part.kind === kind));

/**
 * The five ways to start placing: Input, Output, the Gates and Wiring menus, and the Library. Input and Output place
 * at once, with their width chosen above the dock. A menu opens its parts above the dock.
 */
export function Dock({ menu, libraryOpen, onPlace, onMenu, onLibrary }: {
  menu: DockMenu | undefined;
  libraryOpen: boolean;
  onPlace(kind: PartKind, event: MouseEvent): void;
  onMenu(menu: DockMenu | undefined, event: MouseEvent): void;
  onLibrary(event: MouseEvent): void;
}) {
  const placing = useEditor(placingKind);
  const busy = menuOf(placing);
  const port = (kind: "INPUT" | "OUTPUT") => {
    const part = partOf(kind);
    return (
      <button type="button" data-dock={kind} className={dockButton} aria-pressed={placing === kind}
        title={`Place ${part.label.toLowerCase()}`} onClick={(event) => onPlace(kind, event)}>
        <PartIcon part={part} size={22} />{part.label}
      </button>
    );
  };
  return (
    <nav id="dock" aria-label="Place components"
      className="absolute bottom-[19px] left-1/2 z-20 flex w-max max-w-[calc(100%-24px)] -translate-x-1/2 items-center gap-0.5 rounded-[17px] border bg-background p-[5px] shadow-float max-sm:bottom-3 max-sm:w-[calc(100%-24px)]">
      {port("INPUT")}
      {port("OUTPUT")}
      {(Object.keys(dockMenus) as DockMenu[]).map((key) => {
        const { label, icon } = dockMenus[key];
        const open = menu === key;
        return (
          <button key={key} type="button" data-dock={key} aria-expanded={open} aria-controls="context-bar"
            className={cn(dockButton, busy === key && !open && "bg-accent")}
            onClick={(event) => onMenu(open ? undefined : key, event)}>
            <PartIcon part={{ icon }} size={22} />
            <span className="flex items-center gap-0.5">{label}<WorkspaceIcon name="chevron" size={10} /></span>
          </button>
        );
      })}
      <span aria-hidden="true" className="mx-[5px] h-[31px] w-px bg-border" />
      <button type="button" data-dock="library" className={dockButton} aria-expanded={libraryOpen}
        aria-controls="component-library" title="Library (A)" onClick={onLibrary}>
        <WorkspaceIcon name="books" size={22} />Library
      </button>
    </nav>
  );
}
