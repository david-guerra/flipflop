import type { AuthoringComponent, BusComponent, Component, SubcircuitPlacement } from "../../../../engine/types";
import type { CircuitDefinition } from "../../../../server/src/companion-protocol";
import { PORT_OUT } from "../../circuit-pins";
import { svg } from "../../circuit-svg";
import { labelOffset } from "../model/layout";
import { SUBCIRCUIT_WIDTH, type PinDescriptor } from "../model/subcircuit-pins";

/**
 * The editor's component symbols. Each is drawn around the pins the model places: inputs at x 0, outputs at x 108
 * (204 for a subcircuit), and rows 18 apart. Bodies sit in the middle with short leads out to the pins, so saved
 * positions and the MCP viewer's pin geometry stay as they were.
 */
export interface DrawnSymbol {
  group: SVGGElement;
  /** The 0, 1, or X label, for components that show their value. */
  value?: SVGTextElement;
  /** The element whose `data-level` lets a box or circle fill with its value, such as an output showing 1. */
  face?: SVGGElement;
  /** The bottom of the drag handle, below the body. */
  bottom: number;
}

const CENTER = PORT_OUT / 2;
/** The bottom of a one-row component's drag handle. The footprint ends here too. */
const PRIMITIVE_BOTTOM = 45;

type Gate = Exclude<Component["type"], "INPUT" | "OUTPUT" | "CLOCK" | "DFF">;

/** Each gate's outline, its inverting bubble, where its input leads meet the body, and where its type sits inside. */
const GATES: Record<Gate, { body: string; extra?: string; bubble?: number; leadEnd: number; outStart: number; label: number }> = {
  AND: { body: "M 24,-19 H 61 A 23,19 0 0 1 61,19 H 24 Z", leadEnd: 24, outStart: 84, label: 51 },
  NAND: { body: "M 24,-19 H 52 A 21,19 0 0 1 52,19 H 24 Z", bubble: 77.5, leadEnd: 24, outStart: 82, label: 46 },
  OR: { body: "M 24,-19 Q 60,-20 84,0 Q 60,20 24,19 Q 40,0 24,-19 Z", leadEnd: 30, outStart: 84, label: 55 },
  XOR: { body: "M 24,-19 Q 60,-20 84,0 Q 60,20 24,19 Q 40,0 24,-19 Z", extra: "M 17,-19 Q 33,0 17,19", leadEnd: 30, outStart: 84, label: 55 },
  NOR: { body: "M 24,-19 Q 55,-20 73,0 Q 55,20 24,19 Q 40,0 24,-19 Z", bubble: 77.5, leadEnd: 30, outStart: 82, label: 51 },
  NOT: { body: "M 26,-18 L 72,0 L 26,18 Z", bubble: 76.5, leadEnd: 26, outStart: 81, label: 43 },
};

const lead = (x1: number, x2: number, y: number, extra = "", pin = "") => svg("path", { class: `marks fixed-lead${extra}`, "data-lead": pin, d: `M ${x1},${y} H ${x2}` });
const idLabel = (type: AuthoringComponent["type"]) => svg("text", { class: "id-label", ...labelOffset(type), "text-anchor": "middle" });

function start(kind: string) {
  const group = svg("g", { class: `symbol symbol-${kind}` });
  group.append(svg("title", {}));
  return group;
}

/** A box or pill holding a value, for inputs, outputs, clocks and zero. */
function face(shape: SVGElement, value: SVGTextElement) {
  const group = svg("g", { class: "io" });
  group.append(shape, value);
  return group;
}

function drawGate(type: Gate, pins: PinDescriptor[]): DrawnSymbol {
  const gate = GATES[type];
  const group = start("gate");
  group.append(svg("path", { class: "body", d: gate.body }));
  if (gate.extra) group.append(svg("path", { class: "marks gate-back", d: gate.extra }));
  if (gate.bubble) group.append(svg("circle", { class: "body", cx: gate.bubble, cy: 0, r: 4.5 }));
  for (const { id, direction, offset: { y } } of pins) {
    group.append(direction === "input" ? lead(0, gate.leadEnd, y, "", id) : lead(gate.outStart, PORT_OUT, y, "", id));
  }
  // Labels read type, then ID, then value, as screen readers and the tests met them before.
  const value = svg("text", { class: "node-value value-tag", x: 98, y: -5, "text-anchor": "middle" });
  group.append(svg("text", { class: "kind-label", x: gate.label, y: 3.5, "text-anchor": "middle" }, type), idLabel(type), value);
  return { group, value, bottom: PRIMITIVE_BOTTOM };
}

function drawFlipFlop(): DrawnSymbol {
  const group = start("dff");
  group.append(
    idLabel("DFF"),
    svg("rect", { class: "body", x: 24, y: -22, width: 60, height: 44, rx: 5 }),
    lead(0, 24, -9, "", "d"), lead(0, 24, 9, "", "clk"), lead(84, PORT_OUT, 0, "", "q"),
    svg("text", { class: "pin-label", x: 29, y: -5.5 }, "D"),
    svg("path", { class: "marks clock-mark", d: "M 24,3.5 L 30.5,9 L 24,14.5" }),
    svg("text", { class: "pin-label", x: 79, y: 3.5, "text-anchor": "end" }, "Q"),
  );
  const value = svg("text", { class: "node-value value-tag", x: 98, y: -5, "text-anchor": "middle" });
  group.append(value);
  return { group, value, bottom: PRIMITIVE_BOTTOM };
}

/** An input or clock box with its lead out to the right, or an output pill with its lead in from the left. */
function drawTerminal(type: "INPUT" | "OUTPUT" | "CLOCK", width = 1): DrawnSymbol {
  const bus = width > 1;
  const [left, size] = bus ? [12, 84] : [28, 52];
  const output = type === "OUTPUT";
  const group = start(bus ? "terminal symbol-bus-terminal" : "terminal");
  const value = svg("text", { class: bus ? "node-value bus-value" : "node-value", x: CENTER, y: 5, "text-anchor": "middle" });
  const box = svg("rect", { class: output ? "body io-box io-pill" : "body io-box", x: left, y: -15, width: size, height: 30, rx: output ? 15 : 8 });
  const terminal = face(box, value);
  if (type === "INPUT") terminal.classList.add("io-input");
  if (type === "CLOCK") {
    value.setAttribute("x", "64");
    terminal.insertBefore(svg("path", { class: "clock-wave", d: "M 35,5 H 39 V -5 H 45 V 5 H 49" }), value);
  }
  group.append(idLabel(type), terminal, output ? lead(0, left, 0, "", "in") : lead(left + size, PORT_OUT, 0, "", "out"));
  return { group, value, face: terminal, bottom: bus ? 15 : PRIMITIVE_BOTTOM };
}

function drawZero(): DrawnSymbol {
  const group = start("terminal");
  const value = svg("text", { class: "node-value", x: CENTER, y: 5, "text-anchor": "middle" });
  const terminal = face(svg("circle", { class: "body io-box", cx: CENTER, cy: 0, r: 13 }), value);
  group.append(idLabel("LOW"), terminal, lead(CENTER + 13, PORT_OUT, 0, "", "out"));
  return { group, value, face: terminal, bottom: 15 };
}

/**
 * A split fans its bus out along a heavy trunk into numbered one-bit taps. A join gathers them the other way. Without
 * a box, they read as fixed wiring rather than logic.
 */
function drawBusTap(part: BusComponent, pins: PinDescriptor[]): DrawnSymbol {
  const split = part.type === "SPLIT";
  const group = start("tap");
  const rows = pins.filter(({ id }) => id.startsWith("bit")).map(({ id, offset: { y } }) => ({ bit: id.slice(3), y }));
  const last = Math.max(0, ...rows.map(({ y }) => y));
  // Draw the split, then mirror the x positions for a join.
  const x = (value: number) => (split ? value : PORT_OUT - value);
  const trunk = 44;
  group.append(idLabel(part.type));
  group.append(svg("path", { class: "marks bus-trunk", d: `M ${x(0)},0 H ${x(trunk)} V ${Math.max(0, last - 7)}` }));
  for (const { bit, y } of rows) {
    const d = y === 0 ? `M ${x(trunk)},0 H ${x(PORT_OUT)}` : `M ${x(trunk)},${y - 7} L ${x(trunk + 7)},${y} H ${x(PORT_OUT)}`;
    group.append(
      svg("path", { class: "marks", d }),
      svg("text", { class: "pin-label bit-label", x: x(PORT_OUT - 8), y: y - 4, "text-anchor": split ? "end" : "start" }, bit),
    );
  }
  return { group, bottom: last + 15 };
}

const shortName = (name: string, limit: number) => (name.length > limit ? `${name.slice(0, limit - 1)}…` : name);

function drawSubcircuit(part: SubcircuitPlacement, definition: CircuitDefinition | undefined, pins: PinDescriptor[]): DrawnSymbol {
  const name = definition?.name ?? part.circuitId;
  const center = SUBCIRCUIT_WIDTH / 2;
  const last = Math.max(0, ...pins.map(({ offset }) => offset.y));
  const group = start("subcircuit");
  group.append(
    idLabel("SUBCIRCUIT"),
    svg("rect", { class: "body", x: 10, y: -26, width: SUBCIRCUIT_WIDTH - 20, height: last + 40, rx: 6 }),
    svg("text", { class: "kind-label circuit-name", x: center, y: -10, "text-anchor": "middle" }, shortName(name, 26)),
  );
  for (const { id, direction, offset: { x, y }, unavailable, width } of pins) {
    const input = direction === "input";
    const label = unavailable ? `${shortName(id, 17)} ?` : width > 1 ? `${shortName(id, 17)} [${width}]` : shortName(id, 17);
    group.append(
      input ? lead(x, 10, y, unavailable ? " unavailable-pin" : "", id) : lead(SUBCIRCUIT_WIDTH - 10, x, y, unavailable ? " unavailable-pin" : "", id),
      svg("text", {
        class: "pin-label linked-pin-label", x: input ? 16 : SUBCIRCUIT_WIDTH - 16, y: y + 3.5, "text-anchor": input ? "start" : "end",
      }, label),
    );
  }
  return { group, bottom: last + 15 };
}

/** Draws a component's symbol at the origin, without its pins, handle or switch. */
export function drawSymbol(part: AuthoringComponent, definition: CircuitDefinition | undefined, pins: PinDescriptor[]): DrawnSymbol {
  if (part.type === "SUBCIRCUIT") return drawSubcircuit(part, definition, pins);
  if (part.type === "LOW") return drawZero();
  if ("width" in part) {
    return part.type === "SPLIT" || part.type === "JOIN" ? drawBusTap(part, pins) : drawTerminal(part.type, part.width);
  }
  if (part.type === "DFF") return drawFlipFlop();
  if (part.type === "INPUT" || part.type === "OUTPUT" || part.type === "CLOCK") return drawTerminal(part.type);
  return drawGate(part.type, pins);
}
