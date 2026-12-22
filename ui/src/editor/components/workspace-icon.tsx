const paths = {
  save: "M4 3h13l4 4v14H3V3zM7 3v6h10V3M7 21v-8h10v8",
  library: "M3 4h18v16H3zM10 4v16",
  undo: "M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3",
  redo: "m15 4 6 6-6 6m6-6H10a6 6 0 0 0-6 6v3",
  hand: "M6 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v6-4a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-12 5l-4-6a1.6 1.6 0 0 1 2-2l2 2z",
  minus: "M4 12h16",
  fit: "M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6",
  add: "M12 4v16M4 12h16",
  reset: "M4 10a8 8 0 1 1 1 7M4 4v6h6",
  play: "M7 5v14l11-7z",
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  step: "M5 5v14l9-7zM18 5v14",
  refresh: "M4 10a8 8 0 0 1 14-4l2 3m0-6v6h-6M20 14a8 8 0 0 1-14 4l-2-3m0 6v-6h6",
  help: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9 9a3 3 0 1 1 5 2l-2 2v1m0 3v.2",
  close: "M6 6l12 12M18 6 6 18",
  books: "M3 4h4v16H3zM10 4v16M13 5l4-1 5 15-4 1z",
  chevron: "m6 9 6 6 6-6",
  next: "m9 6 6 6-6 6",
  signals: "M2 16h5V7h10v9h5",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0M15 15l6 6",
  chip: "M5 5h14v14H5zM2 9h3M2 15h3M19 9h3M19 15h3M9 2v3M15 2v3M9 19v3M15 19v3",
  check: "m4 12 5 5L20 6",
  link: "M9 15l6-6M11 6l2-2a5 5 0 0 1 7 7l-2 2M6 11l-2 2a5 5 0 0 0 7 7l2-2",
  alignRow: "M2 12h20M6 5v14h4V5zM14 8v8h4V8z",
  alignColumn: "M12 2v20M5 6h14v4H5zM8 14h8v4H8z",
  spaceEvenly: "M3 4v16M21 4v16M8 7v10M16 7v10M3 12h18",
  duplicate: "M9 8h11v12H9zM5 16H3V3h12v2",
  branch: "M2 17h20M10 17V7h10M17 4l3 3-3 3",
  pin: "M9 3h6M10 3v6l-3 4v2h10v-2l-3-4V3M12 15v6",
  back: "m15 6-6 6 6 6",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
};

export function WorkspaceIcon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}
