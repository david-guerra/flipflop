import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SavedCircuitSummary } from "../../../../server/src/companion-protocol";
import type { Point } from "../model/layout";
import type { Definitions } from "../model/subcircuit-pins";
import { useEditor, useEditorView } from "./editor-context";

/** Each picker opening and each library refresh gets its own eligibility check. */
export function useSavedChoices(source: Point | "library" | undefined) {
  const { model, workspace: { companion, saved, camera, savedGeneration } } = useEditorView();
  const draftRootId = useEditor(state => state.rootId);
  const rootId = saved?.id ?? draftRootId;
  const [revision, setRevision] = useState(0);
  const request = useMemo(() => ({ companion, rootId, source, revision, savedGeneration }), [companion, rootId, source, revision, savedGeneration]);
  const [list, setList] = useState<{
    request: typeof request;
    circuits?: SavedCircuitSummary[];
    error?: string;
    opening?: boolean;
  }>();
  const current = list?.request === request ? list : undefined;
  const pending = useRef<AbortController | undefined>(undefined);

  useLayoutEffect(() => {
    if (!source || !companion) return;
    let active = true;
    void companion.listSubcircuits(rootId).then(
      circuits => { if (active) setList({ request, circuits }); },
      (error: Error) => { if (active) setList({ request, error: error.message }); },
    );
    return () => {
      active = false;
      pending.current?.abort();
    };
  }, [request, companion, rootId, source]);

  async function placeSaved(id: string, mode: "picker" | Point | "immediate" = "picker") {
    const { interaction, definitions } = model.getState();
    if (!companion || !current) return;
    if (mode === "picker" && (interaction.kind !== "picking" || interaction.at !== source)) return;
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    const { signal } = controller;
    // A later gesture (including Escape or another choice) supersedes a slow lookup.
    function cancel() {
      controller.abort();
      setList({ request, circuits: current?.circuits });
    }
    try {
      let resolved: Definitions = {};
      if (!Object.hasOwn(definitions, id)) {
        setList({ request, circuits: current.circuits, opening: true });
        document.addEventListener("pointerdown", cancel, { capture: true, signal });
        document.addEventListener("keydown", cancel, { capture: true, signal });
        const { name, circuit: { netlist, revision }, definitions: dependencies } = await companion.openResolved(id);
        if (signal.aborted) return;
        resolved = { ...dependencies, [id]: { name, netlist, revision } };
      }
      setList({ request, circuits: current.circuits });
      if (model.getState().interaction !== interaction) return;
      if (mode === "immediate") model.openPickerNear({ viewCenter: camera.capture().center });
      const at = typeof mode === "object" ? mode : undefined;
      await model.placeSubcircuit(id, resolved, rootId, at);
    } catch (error) {
      if (!signal.aborted) setList({ request, circuits: current.circuits, error: error instanceof Error ? error.message : String(error) });
    } finally {
      controller.abort();
    }
  }

  return {
    circuits: current?.circuits ?? [], error: current?.error, opening: current?.opening,
    offline: !companion, loading: companion && !current, rootId,
    reload: () => setRevision(value => value + 1), placeSaved,
  };
}
