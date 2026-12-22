import { statusText } from "../model/editor-model";
import { useEditor } from "./editor-context";

/**
 * The editor's status, read out to screen readers. Sighted authors read the same state from the canvas, so the footer
 * shows only a problem: a paused simulation or a failed command.
 */
export function StatusBar() {
  const status = useEditor(statusText);
  const failed = useEditor(({ simulationProblem, simulationError, announcement }) =>
    Boolean(simulationProblem || simulationError || announcement?.startsWith("Could not")));
  return (
    <footer className={failed ? "border-t bg-background px-4 py-1.5 text-xs" : "sr-only"}>
      <div id="status" className="[overflow-wrap:anywhere]">
        <p aria-live="polite" hidden={failed}>{status}</p>
        <p role="alert" className="report-error">{failed ? status : null}</p>
      </div>
    </footer>
  );
}
