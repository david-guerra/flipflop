import { useSyncExternalStore, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { canResetSimulation, canRunClock, hasClock } from "../model/editor-model";
import { useEditor, useEditorView } from "./editor-context";
import { WorkspaceIcon } from "./workspace-icon";

/**
 * A simulation button whose shortcut shows in its tooltip. While `unavailableReason` is set, the button stays focusable,
 * ignores presses, reads as dimmed and dashed, and shows the reason as its tooltip.
 */
function SimulationButton({ shortcut, unavailableReason, title, onClick, className, children, ...props }:
  ComponentProps<typeof Button> & { shortcut: string; unavailableReason?: string }) {
  const unavailable = unavailableReason !== undefined;
  return (
    <Button variant="ghost" size="sm" aria-keyshortcuts={shortcut} aria-disabled={unavailable || undefined}
      title={unavailableReason ?? title} onClick={unavailable ? undefined : onClick}
      className={cn("touch-target border border-transparent aria-disabled:cursor-not-allowed aria-disabled:border-dashed "
        + "aria-disabled:border-current aria-disabled:opacity-50 aria-disabled:hover:bg-transparent", className)}
      {...props}>
      {children}
    </Button>
  );
}

/**
 * Clock controls for a circuit with a CLOCK, and Reset while the circuit has an input or clock to restore. A circuit
 * without a clock runs live, which the group says in words beside Reset.
 */
export function SimulationControls({ className }: { className: string }) {
  const { model, showSignals } = useEditorView();
  const clocked = useEditor(hasClock);
  const canClock = useEditor(canRunClock);
  const canReset = useEditor(canResetSimulation);
  const playing = useEditor((state) => state.playing);
  const steps = useEditor((state) => state.history.readings.at(-1)?.step ?? 0);
  const live = useEditor((state) => state.draft.netlist.components.length > 0 && !state.simulationProblem);
  if (!clocked && !canReset) return null;
  const unavailableReason = canClock ? undefined : "Simulation unavailable";
  return (
    <div role="group" aria-label="Simulation" className={cn("flex items-center gap-0.5", className)}>
      {clocked ? (
        <>
          <SimulationButton id="clock-playback" shortcut="P" variant={playing ? "default" : "ghost"}
            className="justify-start xl:min-w-[5.75rem]" title={playing ? "Pause clock (P)" : "Play clock (P)"}
            unavailableReason={unavailableReason} onClick={() => model.toggleClockPlayback()}>
            <WorkspaceIcon name={playing ? "pause" : "play"} />
            <span className="max-xl:sr-only">{playing ? "Pause" : "Play"}</span>
          </SimulationButton>
          <SimulationButton id="step-clock" shortcut="C" title="Step clock (C)"
            unavailableReason={unavailableReason ?? (playing ? "Pause to step the clock" : undefined)}
            onClick={() => void model.stepClock()}>
            <WorkspaceIcon name="step" /><span className="max-xl:sr-only">Step clock</span>
          </SimulationButton>
        </>
      ) : live && (
        <span className="flex items-center gap-1.5 px-2 text-xs font-medium max-sm:sr-only" title="Signals update as you edit">
          <i aria-hidden="true" className="size-1.5 rounded-full bg-[var(--highlight)]" />Live
        </span>
      )}
      {clocked && <button type="button" className="touch-target rounded-md px-1 text-xs tabular-nums text-muted-foreground hover:bg-accent" title="Open signal history" aria-label={`${steps} clock steps · Open History`} onClick={() => showSignals("history")}>{steps} <span className="max-lg:sr-only">steps</span></button>}
      {canReset && (
        <SimulationButton id="reset-simulation" shortcut="R" title="Reset simulation (R)"
          onClick={() => void model.resetSimulation()}>
          <WorkspaceIcon name="reset" /><span className="sr-only">Reset simulation</span>
        </SimulationButton>
      )}
    </div>
  );
}

const zoomButton = "inline-flex h-[27px] min-w-[27px] items-center justify-center rounded-md px-[5px] text-[11.5px] "
  + "font-medium text-muted-foreground tabular-nums outline-none hover:bg-accent hover:text-foreground "
  + "focus-visible:outline-2 focus-visible:outline-ring max-sm:h-11 max-sm:min-w-11";

/**
 * Canvas navigation: the Hand tool beside zoom and fit. The Hand tool pans on a press anywhere, even over a
 * component, without moving or toggling it. H turns it on or off, and Esc or V turns it off.
 */
export function ZoomControls({ className }: { className: string }) {
  const { model, workspace: { camera } } = useEditorView();
  const scale = useSyncExternalStore(camera.subscribe, camera.zoomLevel);
  const hand = useSyncExternalStore(camera.subscribe, camera.isHand);
  const rule = <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border-strong" />;
  return (
    <div role="group" aria-label="Canvas navigation"
      className={cn("flex items-center rounded-[9px] border bg-background p-0.5 shadow-xs", className)}>
      <button type="button" id="hand-tool" className={cn(zoomButton, "aria-pressed:bg-action-tint aria-pressed:text-action")}
        aria-label="Hand tool" aria-pressed={hand} aria-keyshortcuts="H"
        title={hand ? "Exit hand tool (H or Esc)" : "Hand tool · Pan canvas (H)"}
        onClick={() => {
          const { interaction } = model.getState();
          if (!hand && interaction.kind !== "idle" && interaction.kind !== "moving") model.backOut();
          camera.setHand(!hand);
        }}>
        <WorkspaceIcon name="hand" size={17} />
      </button>
      {rule}
      <button type="button" className={zoomButton} aria-label="Zoom out" title="Zoom out" onClick={() => camera.zoom(scale / 1.25)}>
        <WorkspaceIcon name="minus" size={16} />
      </button>
      <button type="button" className={cn(zoomButton, "w-11")} aria-label="Reset zoom to 100%" title="Reset zoom to 100%"
        onClick={() => camera.zoom(1)}>{Math.round(scale * 100)}%</button>
      <button type="button" className={zoomButton} aria-label="Zoom in" title="Zoom in" onClick={() => camera.zoom(scale * 1.25)}>
        <WorkspaceIcon name="add" size={16} />
      </button>
      {rule}
      <button type="button" className={zoomButton} aria-label="Fit circuit" title="Fit circuit (F)" aria-keyshortcuts="F"
        onClick={() => camera.restore()}><WorkspaceIcon name="fit" size={16} /></button>
    </div>
  );
}
