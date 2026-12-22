import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { EditorApp } from "./components/editor-app";
import { createWorkerEngine } from "./engine/worker-engine";
import { createEditorModel } from "./model/editor-model";
import { createHalfAdderDraft } from "./model/half-adder";
import { readStoredDrafts, rememberOpenDraft } from "./workspace/draft-recovery";
import type { Startup } from "./workspace/use-workspace-navigation";
import "./editor.css";

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Whether the page was opened from a link or an address, not by a reload or by going back to it. */
function openedAnew() {
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return navigation?.type === "navigate";
}

async function mountEditor() {
  const model = createEditorModel(createWorkerEngine());
  const stored = readStoredDrafts();
  // Keep the tab associated with its original workspace, even if it opens the example first.
  const workspaceId = stored.find((draft) => draft.workspaceId)?.workspaceId;
  const drafts = stored.filter((draft) => !draft.workspaceId || draft.workspaceId === workspaceId);
  const asksForExample = new URLSearchParams(location.search).get("example") === "half-adder";
  const followedLink = asksForExample && openedAnew();
  // The example is an untitled draft, so it gives way to a stored one. A reload also returns to the draft that was open.
  const candidates = asksForExample ? drafts.filter(({ base, open }) => !base || (open && !followedLink)) : drafts;
  const startup: Startup = { workspaceId, recoveries: [] };
  for (const draft of candidates) {
    try {
      await model.openDraft(draft.draft, draft.context);
      startup.restored = draft;
      startup.heldExample = followedLink;
      break;
    } catch (error) {
      console.error("Could not restore the browser draft.", error);
      startup.error ??= draft.base ? `Could not open your draft of ${draft.base.name}. ${reasonOf(error)}`
        : `Could not open your untitled draft. ${reasonOf(error)} It stays in this tab until you start another one.`;
    }
  }
  if (!startup.restored && asksForExample) {
    try {
      await model.openDraft(createHalfAdderDraft());
      startup.example = true;
    } catch (error) {
      startup.error = `Could not open the half adder. ${reasonOf(error)}`;
    }
  }
  const { restored } = startup;
  // There is one untitled draft at a time, so one that can't be opened is listed only beside a saved circuit's draft.
  startup.recoveries = drafts.filter((draft) => draft !== restored && (draft.base || restored?.base));
  rememberOpenDraft(restored ? restored.base : null);

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <EditorApp model={model} startup={startup} />
    </StrictMode>,
  );
}

void mountEditor();
