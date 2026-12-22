import type { AuthoringComponent, AuthoringWire } from "../../../../engine/types";
import type { CircuitDefinition } from "../../../../server/src/companion-protocol";
import { findComponent, type Draft } from "./circuit-edits";
import { boxAround, clampOffset, placedFootprint, type Point } from "./layout";
import type { Definitions } from "./subcircuit-pins";

/**
 * Components copied together with the wires whose two ends were both copied. Each component keeps its position
 * relative to the middle of the group. Placements bring the saved circuits they use, so the group can be pasted into
 * another circuit.
 */
export interface Bundle {
  components: readonly AuthoringComponent[];
  wires: readonly AuthoringWire[];
  /** Each component's origin relative to the middle of the group. */
  offsets: ReadonlyMap<string, Point>;
  definitions: Definitions;
}

/** The longest component ID the engine accepts. */
const MAX_ID_LENGTH = 32;

/** Copies components, in netlist order, with the wires between them. Undefined when none of them exist. */
export function captureBundle(draft: Draft, definitions: Definitions, ids: readonly string[]): Bundle | undefined {
  const chosen = new Set(ids.filter((id) => findComponent(draft, id)));
  if (chosen.size === 0) return undefined;
  const components = draft.netlist.components.filter(({ id }) => chosen.has(id));
  const wires = draft.netlist.wires.filter(({ from, to }) => chosen.has(from.component) && chosen.has(to.component));
  const box = boxAround(components.map(({ id }) => placedFootprint(draft, definitions, id)));
  const middle = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };
  const offsets = new Map(components.map(({ id }) => {
    const { x, y } = draft.positions.get(id)!;
    return [id, { x: x - middle.x, y: y - middle.y }];
  }));
  return { components, wires, offsets, definitions: definitionsUsedBy(components, definitions) };
}

/** The saved circuits that placements use, directly or through nested placements. */
function definitionsUsedBy(components: readonly AuthoringComponent[], definitions: Definitions): Definitions {
  const used: Record<string, CircuitDefinition> = {};
  const pending = components.flatMap((part) => (part.type === "SUBCIRCUIT" ? [part.circuitId] : []));
  for (const id of pending) {
    if (Object.hasOwn(used, id) || !Object.hasOwn(definitions, id)) continue;
    used[id] = definitions[id];
    for (const child of definitions[id].netlist.components) if (child.type === "SUBCIRCUIT") pending.push(child.circuitId);
  }
  return used;
}

/**
 * `base` while no component uses it, otherwise `base` with the next free number in place of any number it ends
 * with: a second `xor` becomes `xor2`, and a second `OUT1` becomes `OUT2`.
 */
export function uniqueId(taken: ReadonlySet<string>, base: string): string {
  if (!taken.has(base)) return base;
  const digits = /\d+$/.exec(base)?.[0] ?? "";
  const stem = base.slice(0, base.length - digits.length);
  for (let number = digits ? Number(digits) + 1 : 2; ; number++) {
    const suffix = String(number);
    const id = stem.slice(0, MAX_ID_LENGTH - suffix.length) + suffix;
    if (!taken.has(id)) return id;
  }
}

/** Where the middle of a bundle lands for a pointer at `at`: there, or just far enough in for every part to fit. */
export function bundleAnchor({ offsets }: Bundle, at: Point): Point {
  const origins = [...offsets.values()].map((offset) => ({ x: at.x + offset.x, y: at.y + offset.y }));
  const shift = clampOffset(origins, { x: 0, y: 0 });
  return { x: at.x + shift.x, y: at.y + shift.y };
}

/**
 * Adds a copy of a bundle with its middle at `at`. Each component keeps its ID unless the draft already uses it, and
 * the copied wires follow the new IDs. Returns the new draft and the IDs of the added components.
 */
export function pasteBundle(draft: Draft, bundle: Bundle, at: Point): { draft: Draft; ids: string[] } {
  const taken = new Set(draft.netlist.components.map(({ id }) => id));
  const renamed = new Map<string, string>();
  for (const { id } of bundle.components) {
    const next = uniqueId(taken, id);
    taken.add(next);
    renamed.set(id, next);
  }
  const anchor = bundleAnchor(bundle, at);
  const follow = (id: string) => renamed.get(id)!;
  const components = bundle.components.map((part): AuthoringComponent => ({ ...part, id: follow(part.id) }));
  const wires = bundle.wires.map(({ from, to }) => ({
    from: { ...from, component: follow(from.component) }, to: { ...to, component: follow(to.component) },
  }));
  const positions = new Map(draft.positions);
  for (const [id, offset] of bundle.offsets) positions.set(follow(id), { x: anchor.x + offset.x, y: anchor.y + offset.y });
  return {
    draft: {
      netlist: { ...draft.netlist, components: [...draft.netlist.components, ...components], wires: [...draft.netlist.wires, ...wires] },
      positions,
    },
    ids: [...renamed.values()],
  };
}
