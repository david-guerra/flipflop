import { useSyncExternalStore } from "react";

/** A phone: the library and Signals open over the canvas. Matches Tailwind's `sm` breakpoint. */
const compactLayout = "(max-width: 39.99rem)";
/** Wide enough for the library and Signals to sit on either side of the canvas at once. */
const wideLayout = "(min-width: 66.25rem)";

function useMedia(query: string) {
  return useSyncExternalStore((onChange) => {
    const media = matchMedia(query);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, () => matchMedia(query).matches);
}

/**
 * Whether panels open over the canvas now. An event handler reads this rather than a rendered value, which can lag a
 * window resize by a frame.
 */
export const isCompactLayout = () => matchMedia(compactLayout).matches;

/** Whether panels open over the canvas instead of beside it. */
export function useCompactLayout() {
  return useMedia(compactLayout);
}

/** Whether the library stays beside the canvas while Signals is open. */
export function useWideLayout() {
  return useMedia(wideLayout);
}

/** Below this width, clock playback and navigation need separate rows with 44 px targets. */
export function useStackedCanvasControls() {
  return useMedia("(width < 29rem)");
}
