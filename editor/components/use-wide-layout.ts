import { useSyncExternalStore } from "react";

const compactLayout = "(max-width: 39.99rem)";
const wideLayout = "(min-width: 66.25rem)";

function useMedia(query: string) {
  return useSyncExternalStore((onChange) => {
    const media = matchMedia(query);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, () => matchMedia(query).matches);
}

export const isCompactLayout = () => matchMedia(compactLayout).matches;

export function useCompactLayout() {
  return useMedia(compactLayout);
}

export function useWideLayout() {
  return useMedia(wideLayout);
}

export function useStackedCanvasControls() {
  return useMedia("(width < 29rem)");
}
