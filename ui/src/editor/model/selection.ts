import type { AuthoringWire } from "../../../../engine/types";

/**
 * What the user has selected: one component, several components, or one wire. A single component keeps its own kind,
 * so its settings and actions stay as they are. `components` always holds two or more IDs, in the order chosen.
 */
export type Selection =
  | { kind: "component"; id: string }
  | { kind: "components"; ids: readonly string[] }
  | { kind: "wire"; wire: AuthoringWire };

/** The IDs of the selected components, or none when a wire or nothing is selected. */
export function selectedComponents(selection: Selection | undefined): readonly string[] {
  if (selection?.kind === "component") return [selection.id];
  if (selection?.kind === "components") return selection.ids;
  return [];
}

/** Selects components: none clears the selection, one is a single selection, and more select together. */
export function componentSelection(ids: Iterable<string>): Selection | undefined {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return undefined;
  return unique.length === 1 ? { kind: "component", id: unique[0] } : { kind: "components", ids: unique };
}

/** Whether two selections choose the same components, or the same wire. */
export function sameSelection(a: Selection | undefined, b: Selection | undefined) {
  if (a === b) return true;
  if (a?.kind === "wire" || b?.kind === "wire") return false;
  const left = selectedComponents(a);
  const right = selectedComponents(b);
  return left.length === right.length && left.every((id, index) => id === right[index]);
}
