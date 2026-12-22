import { findComponent, pinKey, wireKey } from "./circuit-edits";
import { outputValue, wireValue, type EditorState, type Inspection } from "./editor-model";
import { definitionOf, pinsFor } from "./subcircuit-pins";

const bits = (width: number) => `${width} bit${width === 1 ? "" : "s"}`;

/**
 * A pin or wire in words: its name, direction, width, and live value, such as "xor.a · input · 1 bit · 1". An input
 * pin carries the value of the wire that drives it, or reads "unconnected". Undefined once the pin or wire is gone.
 */
export function describeInspection(state: EditorState, target: Inspection["target"]): string | undefined {
  const { draft, definitions, levels } = state;
  const { wires } = draft.netlist;
  if (target.kind === "wire") {
    const wire = wires.find((candidate) => wireKey(candidate) === wireKey(target.wire) && pinKey(candidate.from) === pinKey(target.wire.from));
    if (!wire) return undefined;
    const { value, width } = wireValue(state, wire);
    return `${pinKey(wire.from)} → ${wireKey(wire)} · ${bits(width)} · ${value}`;
  }
  const { pin } = target;
  const part = findComponent(draft, pin.component);
  const descriptor = part && pinsFor(part, definitionOf(part, definitions), wires).find(({ id }) => id === pin.pin);
  if (!part || !descriptor) return undefined;
  let value;
  if (descriptor.direction === "output") value = outputValue(levels, part, pin, descriptor.width);
  else {
    const driver = wires.find((wire) => wireKey(wire) === pinKey(pin));
    value = driver ? wireValue(state, driver).value : "unconnected";
  }
  return [pinKey(pin), descriptor.direction, bits(descriptor.width), value].join(" · ");
}
