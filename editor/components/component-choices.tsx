/** A part someone can place from the dock or the library. INPUT and OUTPUT take their width while being placed. */
export type PartKind = "INPUT" | "OUTPUT" | "AND" | "OR" | "XOR" | "NOT" | "NAND" | "NOR" | "SPLIT" | "JOIN" | "LOW"
  | "CLOCK" | "DFF";

export interface Part {
  kind: PartKind;
  label: string;
  /** Other words people search for, such as "bus" for an input or output. */
  aliases: string;
  /** What the part does, for parts whose symbol does not say. */
  hint?: string;
  /** A 24-unit stroke drawing of the symbol. */
  icon: string;
}

const part = (kind: PartKind, label: string, icon: string, aliases = "", hint?: string): Part =>
  ({ kind, label, icon, aliases, hint });

/**
 * One inventory for the dock and the library. Each part appears once. Buses are inputs and outputs with a width, so
 * there is no separate bus input or output.
 */
export const inventory: { id: string; name: string; parts: Part[] }[] = [
  { id: "ports", name: "Inputs & outputs", parts: [
    part("INPUT", "Input", "M3 5h13v14H3z M16 12h6 M8 12h3", "bus multibit multi-bit source pin switch"),
    part("OUTPUT", "Output", "M2 12h5 M14.5 5a7 7 0 1 0 .01 14 7 7 0 1 0-.01-14", "bus multibit multi-bit pin result"),
  ] },
  { id: "gates", name: "Logic gates", parts: [
    part("AND", "AND", "M5 5h7a7 7 0 0 1 0 14H5z M1 9h4M1 15h4M19 12h4"),
    part("OR", "OR", "M4 5Q15 4 20 12Q15 20 4 19Q9 12 4 5ZM1 9h5M1 15h5M20 12h3"),
    part("XOR", "XOR", "M6 5Q16 4 21 12Q16 20 6 19Q11 12 6 5ZM2 5Q7 12 2 19M21 12h2", "exclusive"),
    part("NOT", "NOT", "M5 5 17 12 5 19Z M1 12h4m12 0a2 2 0 1 0 4 0 2 2 0 1 0-4 0M21 12h2", "inverter"),
    part("NAND", "NAND", "M4 5h6a7 7 0 0 1 0 14H4z M1 9h3M1 15h3M17 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M21 12h2"),
    part("NOR", "NOR", "M3 5Q13 4 17 12Q13 20 3 19Q8 12 3 5ZM1 9h4M1 15h4M17 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0M21 12h2"),
  ] },
  { id: "wiring", name: "Wiring", parts: [
    part("SPLIT", "Split bus", "M1 11h7M1 13h7M8 5v14M8 9l5-5h9M8 12h14M8 15l5 5h9", "splitter bits",
      "Expose each bit on its own wire."),
    part("JOIN", "Join bus", "M23 11h-7M23 13h-7M16 5v14M16 9l-5-5H2M16 12H2M16 15l-5 5H2", "joiner combine bits",
      "Combine individual bits into a bus."),
    part("LOW", "Zero", "M17 12h5M9 4a8 8 0 1 0 .01 16A8 8 0 0 0 9 4M9 8a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0v-4a2 2 0 0 0-2-2",
      "constant low 0 false fixed zero ground", "Always outputs 0."),
  ] },
  { id: "memory", name: "Clock & memory", parts: [
    part("CLOCK", "Clock", "M1 17h4V6h7v11h7V6h4", "", "Toggles on each clock step."),
    part("DFF", "D flip-flop", "M5 3h14v18H5zM1 8h4M1 16h4m0-3 4 3-4 3M19 8h4", "flipflop dff register memory",
      "Stores D when the clock rises from 0 to 1."),
  ] },
];

export const parts = inventory.flatMap(({ parts }) => parts);

/** The part a kind names. Every kind has one. */
export const partOf = (kind: PartKind) => parts.find((part) => part.kind === kind)!;

/** The quick picker's own order, with the letter that places each part. */
export const quickParts: [kind: Exclude<PartKind, "SPLIT" | "JOIN" | "LOW">, key: string][] = [
  ["INPUT", "I"], ["XOR", "X"], ["AND", "A"], ["OUTPUT", "O"], ["CLOCK", "C"], ["DFF", "D"], ["NOT", "N"], ["OR", "R"],
  ["NAND", "B"], ["NOR", "V"],
];

/** The dock's two menus, which open their parts above the dock. */
export const dockMenus = {
  gates: { label: "Gates", name: "Logic gates", parts: inventory[1].parts, icon: inventory[1].parts[0].icon },
  wiring: { label: "Wiring", name: "Wiring", parts: inventory[2].parts,
    icon: "M2 12h20M9 12l6-7h7M9 12l6 7h7M2 10h6M2 14h6" },
} as const;
export type DockMenu = keyof typeof dockMenus;

/** Whether a part matches a search: a word of its name, group, or aliases starts with the query. */
export function partMatches(part: Part, group: string, query: string) {
  const normalize = (text: string) => text.toLowerCase().replace(/[- ]/g, "");
  const wanted = normalize(query.trim());
  if (!wanted) return true;
  return [part.label, part.kind, group, part.aliases].some(text =>
    [text, ...text.split(/[ -]+/)].some(word => normalize(word).startsWith(wanted)));
}

export function PartIcon({ part, size = 20 }: { part: Pick<Part, "icon">; size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="shrink-0">
      <path d={part.icon} />
    </svg>
  );
}
