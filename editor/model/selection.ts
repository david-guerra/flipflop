import type { AuthoringWire } from "../../engine/types";

export type Selection =
  | { kind: "component"; id: string }
  | { kind: "components"; ids: readonly string[] }
  | { kind: "wire"; wire: AuthoringWire };

export function selectedComponents(selection: Selection | undefined): readonly string[] {
  if (selection?.kind === "component") return [selection.id];
  if (selection?.kind === "components") return selection.ids;
  return [];
}

export function componentSelection(ids: Iterable<string>): Selection | undefined {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return undefined;
  return unique.length === 1 ? { kind: "component", id: unique[0] } : { kind: "components", ids: unique };
}

export function sameSelection(a: Selection | undefined, b: Selection | undefined) {
  if (a === b) return true;
  if (a?.kind === "wire" || b?.kind === "wire") return false;
  const left = selectedComponents(a);
  const right = selectedComponents(b);
  return left.length === right.length && left.every((id, index) => id === right[index]);
}
