import type { AuthoringCircuit, AuthoringComponent } from "../../../../engine/types";
import { PINS } from "../../circuit-pins";
import { pinKey, type PinRef } from "./circuit-edits";
import type { EditorState } from "./editor-model";
import type { EdgeSample } from "./signal-history";
import { signalValue, type SignalRef } from "./signals";
import { definitionOf, type Definitions } from "./subcircuit-pins";

/** One step of an explanation: what a part reads, such as "and: 0 AND 1 = 0", and why that settles the value. */
export interface Reason {
  subject: string;
  text: string;
}

/**
 * Why a signal has its value: the readings that settle it, from the signal back to live inputs, stored values, and
 * unconnected pins, and the parts of the drawn circuit they pass through.
 */
export interface Explanation {
  reasons: readonly Reason[];
  /** Whether the trace found more readings than it lists. */
  truncated: boolean;
  /** Components on the canvas whose value settles the signal. */
  components: ReadonlySet<string>;
  /** Wires on the canvas, by the input pin each one drives. */
  wires: ReadonlySet<string>;
  /** Unconnected input pins on the canvas whose X reaches the signal. */
  openPins: ReadonlySet<string>;
}

/** Limit intermediate calculations on large circuits, but always name the sources, including open pins. */
const REASON_LIMIT = 20;

type Bit = "0" | "1" | "X";

/** One sheet of the circuit: the drawn circuit, or a linked placement's saved circuit, with its values. */
interface Sheet {
  /** Prefixes names inside a placement, such as "adder / ". Empty for the drawn circuit. */
  label: string;
  parts: ReadonlyMap<string, AuthoringComponent>;
  /** The output pin driving each connected input pin, by the input pin's key. */
  drivers: ReadonlyMap<string, PinRef>;
  /** The value on an output pin, or an OUTPUT's value, as bits from the highest down, such as "0101". */
  read(pin: PinRef): string;
  /** The value wired into an input pin, or X at every bit when nothing drives it. */
  input(component: string, pin: string, width: number): string;
  /** The placement this sheet sits inside, in its parent sheet. */
  outer?: { sheet: Sheet; placement: string };
  child(placement: AuthoringComponent): Sheet | undefined;
}

const invert = (bit: Bit): Bit => (bit === "0" ? "1" : bit === "1" ? "0" : "X");

/** A gate's output from its inputs, by the engine's three-state rules. */
function gate(type: string, a: Bit, b: Bit): Bit {
  if (type === "NOT") return invert(a);
  if (type === "XOR") return a === "X" || b === "X" ? "X" : a === b ? "0" : "1";
  const control: Bit = type === "AND" || type === "NAND" ? "0" : "1";
  const result: Bit = a === control || b === control ? control : a === "X" || b === "X" ? "X" : invert(control);
  return type === "NAND" || type === "NOR" ? invert(result) : result;
}

const widthOf = (part: AuthoringComponent) => ("width" in part ? part.width : 1);
const unknown = (width: number) => "X".repeat(width);
/** Bit `bit` of a value, numbered from 0 on the right. */
const bitOf = (value: string, bit: number) => (value[value.length - 1 - bit] ?? "X") as Bit;

function sheetOf(
  netlist: AuthoringCircuit, definitions: Definitions, label: string, outer: Sheet["outer"], read?: Sheet["read"],
): Sheet {
  const parts = new Map(netlist.components.map((part) => [part.id, part]));
  const drivers = new Map(netlist.wires.map(({ from, to }) => [pinKey(to), from]));
  const children = new Map<string, Sheet | undefined>();
  const values = new Map<string, string>();
  const input = (component: string, pin: string, width: number) => {
    const from = drivers.get(pinKey({ component, pin }));
    return from ? sheet.read(from) : unknown(width);
  };
  /** Settles a linked placement's value from its inputs. Saved circuits used as placements have no stored state. */
  function evaluate({ component, pin }: PinRef): string {
    const part = parts.get(component);
    if (!part) return "X";
    switch (part.type) {
      case "INPUT": return outer ? outer.sheet.input(outer.placement, part.id, widthOf(part)) : unknown(widthOf(part));
      case "OUTPUT": return input(part.id, "in", widthOf(part));
      case "LOW": return "0";
      case "SPLIT": return bitOf(input(part.id, "in", part.width), Number(pin.slice(3)));
      case "JOIN": return Array.from({ length: part.width }, (_, index) => input(part.id, `bit${part.width - 1 - index}`, 1)).join("");
      case "SUBCIRCUIT": return sheet.child(part)?.read({ component: pin, pin: "in" }) ?? "X";
      case "CLOCK": case "DFF": return "X";
      default: {
        const [a, b]: readonly string[] = PINS[part.type];
        return gate(part.type, input(part.id, a, 1) as Bit, (b ? input(part.id, b, 1) : "X") as Bit);
      }
    }
  }
  const sheet: Sheet = {
    label, parts, drivers, outer, input,
    read: read ?? ((pin) => {
      const key = pinKey(pin);
      let value = values.get(key);
      if (value === undefined) {
        // A placeholder breaks any loop the engine would have refused.
        values.set(key, "X");
        value = evaluate(pin);
        values.set(key, value);
      }
      return value;
    }),
    child(placement) {
      if (placement.type !== "SUBCIRCUIT") return;
      if (!children.has(placement.id)) {
        const definition = definitionOf(placement, definitions);
        children.set(placement.id, definition && sheetOf(
          definition.netlist, definitions, `${label}${placement.id} / `, { sheet, placement: placement.id },
        ));
      }
      return children.get(placement.id);
    },
  };
  return sheet;
}

const pinList = (pins: readonly string[]) => (pins.length > 1 ? "Either input" : `Input ${pins[0]}`);

/**
 * Traces why a signal settles where it does. Each gate follows the inputs that decide its output: the input holding
 * an AND low, the unknown inputs behind an X, or every input when all of them count. The trace stops at live inputs,
 * clocks, and flip-flops, and reaches through linked placements into their saved circuits and back out of them.
 */
export function explainSignal({ draft, definitions, levels, history }: EditorState, signal: SignalRef): Explanation | undefined {
  const top = sheetOf(draft.netlist, definitions, "", undefined, (pin) => String(signalValue(draft, definitions, levels, pin) ?? "X"));
  if (!top.parts.has(signal.component)) return;
  const reasons: Reason[] = [];
  const components = new Set<string>();
  const wires = new Set<string>();
  const openPins = new Set<string>();
  const seen = new Set<string>();
  let truncated = false;
  const steps = history.readings.at(-1)?.step ?? 0;

  function say(subject: string, text: string) {
    reasons.push({ subject, text });
  }

  function calculation(subject: string, text: string) {
    if (reasons.length < REASON_LIMIT) say(subject, text);
    else truncated = true;
  }

  /** Follows the wire into an input pin back to its source, or reports the pin as unconnected. */
  function follow(sheet: Sheet, component: string, pin: string, bit?: number) {
    const key = pinKey({ component, pin });
    const from = sheet.drivers.get(key);
    if (!from) {
      say(`${sheet.label}${key}`, "Nothing is connected, so it reads X.");
      if (sheet === top) openPins.add(key);
      return;
    }
    if (sheet === top) wires.add(key);
    walk(sheet, from, bit);
  }

  function walk(sheet: Sheet, pin: PinRef, bit?: number) {
    const visit = `${sheet.label}${pinKey(pin)}:${bit ?? ""}`;
    if (seen.has(visit)) return;
    seen.add(visit);
    const part = sheet.parts.get(pin.component);
    if (!part) return;
    if (sheet === top) components.add(part.id);
    const value = sheet.read(pin);
    const shown = bit === undefined ? value : bitOf(value, bit);
    const several = part.type === "SUBCIRCUIT" || part.type === "SPLIT";
    const name = `${sheet.label}${several ? pinKey(pin) : part.id}${bit !== undefined && value.length > 1 ? ` bit ${bit}` : ""}`;
    switch (part.type) {
      case "INPUT":
        // A saved circuit's input takes the value wired to the placement's pin in the parent.
        if (sheet.outer) return follow(sheet.outer.sheet, sheet.outer.placement, part.id, bit);
        return say(`${name} = ${shown}`, shown.includes("X") ? "The live input is unknown." : "Live input value.");
      case "CLOCK": return say(`${name} = ${shown}`, `Clock level after step ${steps}.`);
      case "LOW": return say(`${name} = 0`, "Constant 0.");
      case "DFF": return say(`${name} · Q = ${shown}`, storedValue(history.samples.get(part.id), sheet.input(part.id, "d", 1)));
      case "OUTPUT": return follow(sheet, part.id, "in", bit);
      case "SPLIT": return follow(sheet, part.id, "in", Number(pin.pin.slice(3)));
      case "JOIN": {
        if (bit !== undefined) return follow(sheet, part.id, `bit${bit}`);
        const bits = Array.from({ length: part.width }, (_, index) => part.width - 1 - index);
        const open = bits.filter((index) => bitOf(value, index) === "X");
        calculation(`${name} = ${value}`, open.length ? `Unknown ${open.length === 1 ? "bit" : "bits"} ${open.join(", ")}.` : "Each input sets its numbered bit.");
        for (const index of open.length ? open : bits) follow(sheet, part.id, `bit${index}`);
        return;
      }
      case "SUBCIRCUIT": {
        const child = sheet.child(part);
        if (!child) return say(name, "Its saved circuit is not loaded.");
        return walk(child, { component: pin.pin, pin: "in" }, bit);
      }
      default: {
        const pins: readonly string[] = PINS[part.type];
        const inputs = pins.map((input) => sheet.input(part.id, input, 1));
        const control = part.type === "AND" || part.type === "NAND" ? "0" : part.type === "OR" || part.type === "NOR" ? "1" : undefined;
        const decisive = pins.filter((_, index) => inputs[index] === control);
        const open = pins.filter((_, index) => inputs[index] === "X");
        const chosen = decisive.length ? decisive : value === "X" ? open : pins;
        const formula = part.type === "NOT" ? `NOT ${inputs[0]}` : `${inputs[0]} ${part.type} ${inputs[1]}`;
        const why = decisive.length ? `${pinList(decisive)} alone sets the output.`
          : value === "X" ? `${open.length > 1 ? "Unknown inputs leave" : `Input ${open[0]} is unknown, which leaves`} the output unknown.`
          : part.type === "NOT" ? "The input is inverted." : "Both inputs set the output.";
        calculation(`${sheet.label}${part.id}: ${formula} = ${value}`, why);
        for (const input of chosen) follow(sheet, part.id, input);
      }
    }
  }

  walk(top, signal);
  return { reasons, truncated, components, wires, openPins };
}

/** What a flip-flop's stored value says about the rising edge that last changed Q. */
export function storedValue(sample: EdgeSample | undefined, d: string): string {
  if (!sample) return `Q still holds its initial value. D is ${d} now.`;
  const when = sample.kind === "clock" ? `at step ${sample.step}` : "on an input change";
  const now = String(sample.d) === d ? "" : ` D has moved on to ${d}.`;
  return `Q last changed ${when}. The rising edge sampled D = ${sample.d}.${now}`;
}

let cached: { state: Pick<EditorState, "draft" | "definitions" | "levels" | "history" | "explaining">; result: Explanation | undefined } | undefined;

/**
 * The explanation for the signal the user asked about, while they keep it open. It is worked out once per change of
 * the circuit, its values, or the signal, so the canvas and the Signals panel share one.
 */
export function explanationOf(state: EditorState): Explanation | undefined {
  const { draft, definitions, levels, history, explaining } = state;
  if (!explaining || state.simulationProblem || state.simulationError) {
    cached = undefined;
    return;
  }
  const last = cached?.state;
  if (last && last.draft.netlist === draft.netlist && last.definitions === definitions && last.levels === levels
    && last.history.samples === history.samples && last.explaining === explaining) return cached!.result;
  const result = explainSignal(state, explaining);
  cached = { state: { draft, definitions, levels, history, explaining }, result };
  return result;
}
