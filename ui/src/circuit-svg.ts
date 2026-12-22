import type { Circuit, Component, Signal, Signals } from "../../engine/types";
import { PINS, PORT_OUT, pinY, type Point } from "./circuit-pins";

const SVG_NS = "http://www.w3.org/2000/svg";
const COLUMN = 192;
const ROW = 92;
const BODY_WIDTH = 92;
const PORT_IN = 0;

export function svg<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  if (text !== undefined) element.textContent = text;
  return element;
}

function columns(circuit: Circuit): Component[][] {
  const ranks = new Map(circuit.components.map(({ id, type }) => [id, type === "DFF" ? 1 : 0]));
  const kinds = new Map(circuit.components.map(({ id, type }) => [id, type]));
  const forward = circuit.wires.filter(({ to }) => kinds.get(to.component) !== "DFF");
  // Combinational paths settle in at most one pass per node in any wire order.
  for (const _ of circuit.components) {
    let changed = false;
    for (const { from, to } of forward) {
      const next = ranks.get(from.component)! + 1;
      if (next > ranks.get(to.component)!) {
        ranks.set(to.component, next);
        changed = true;
      }
    }
    if (!changed) break;
  }
  const last = Math.max(1, ...ranks.values(), ...circuit.components
    .filter(({ type }) => type !== "OUTPUT")
    .map(({ id }) => ranks.get(id)! + 1));
  const result = Array.from({ length: last + 1 }, (): Component[] => []);
  for (const part of circuit.components) {
    result[part.type === "OUTPUT" ? last : ranks.get(part.id)!].push(part);
  }
  return result.filter((column) => column.length > 0);
}

export function drawPart(parent: SVGGElement, part: Component, point: Point) {
  const group = svg("g", { transform: `translate(${point.x},${point.y})`, "data-component": part.id });
  const { type, id } = part;
  group.append(svg("title", {}, `${id} (${type === "DFF" ? "D flip-flop" : type})`));
  const shape = type === "AND" || type === "NAND"
    ? "M 16,-19 H 58 A 19,19 0 0 1 58,19 H 16 Z"
    : type === "OR" || type === "NOR" || type === "XOR"
      ? "M 16,-19 Q 58,-22 88,0 Q 58,22 16,19 Q 36,0 16,-19 Z"
      : type === "NOT" ? "M 17,-19 L 85,0 L 17,19 Z" : null;

  if (shape) {
    group.append(svg("path", { class: "body", d: shape }));
    if (type === "XOR") group.append(svg("path", { class: "marks", d: "M 10,-19 Q 30,0 10,19" }));
  } else {
    group.append(svg("rect", { class: "body", x: 9, y: -19, width: BODY_WIDTH, height: 38, rx: 5 }));
  }

  for (const pin of PINS[type]) {
    const y = pinY(part, pin);
    const end = shape ? (type === "OR" || type === "NOR" || type === "XOR" ? 24 : 17) : 9;
    group.append(svg("path", { class: "marks", d: `M 0,${y} H ${end}` }));
    if (type === "DFF") {
      group.append(svg("text", { class: "pin-label", x: 15, y: y + 3 }, pin === "clk" ? "CLK" : "D"));
    }
  }

  if (type !== "OUTPUT") {
    const bubble = { NAND: 82, NOR: 93, NOT: 90 };
    const x = type === "NAND" || type === "NOR" || type === "NOT" ? bubble[type] : undefined;
    if (x !== undefined) group.append(svg("circle", { class: "body", cx: x, cy: 0, r: 5 }));
    const start = x !== undefined ? x + 5 : type === "AND" ? 77 : shape ? 88 : 101;
    group.append(svg("path", { class: "marks", d: `M ${start},0 H ${PORT_OUT}` }));
  }

  if (!["INPUT", "OUTPUT"].includes(type)) {
    const x = type === "NOT" ? 38 : type === "DFF" ? 63 : 53;
    group.append(svg("text", { class: "kind-label", x, y: 4, "text-anchor": "middle" }, type));
  }
  group.append(svg("text", { class: "id-label", x: 54, y: -28, "text-anchor": "middle" },
    id.length > 17 ? `${id.slice(0, 16)}…` : id));
  const value = svg("text", {
    class: "node-value", x: 54, y: shape || type === "CLOCK" || type === "DFF" ? 38 : 5,
    "text-anchor": "middle",
  });
  group.append(value);
  parent.append(group);
  return { group, value };
}

export function paintSignal(element: SVGTextElement, signal: Signal) {
  element.setAttribute("data-level", String(signal));
  element.textContent = String(signal);
}

export function mountDiagram(root: SVGSVGElement, circuit: Circuit) {
  const lanes = columns(circuit);
  const height = Math.max(...lanes.map((lane) => lane.length)) * ROW;
  const graphWidth = (lanes.length - 1) * COLUMN + PORT_OUT + 72;
  const width = Math.max(410, graphWidth);
  const inset = (width - graphWidth) / 2 + 36;
  const points = new Map<string, Point>();
  const components = new Map(circuit.components.map((part) => [part.id, part]));
  const routes = svg("g", { class: "wires" });
  const symbols = svg("g", { class: "symbols" });
  root.replaceChildren(routes, symbols);

  const columnIndex = new Map(lanes.flatMap((lane, index) => lane.map(({ id }) => [id, index] as const)));
  // Long and backward wires use tracks above the symbols. Disjoint paths can share a track.
  const occupiedTracks: { left: number; right: number }[][] = [];
  const wireTracks = circuit.wires.map(({ from, to }) => {
    const source = columnIndex.get(from.component)!;
    const target = columnIndex.get(to.component)!;
    if (target === source + 1) return null;
    const left = Math.min(source, target);
    const right = Math.max(source, target);
    const track = occupiedTracks.findIndex((segments) =>
      segments.every((segment) => right < segment.left || left > segment.right),
    );
    if (track !== -1) {
      occupiedTracks[track].push({ left, right });
      return track;
    }
    occupiedTracks.push([{ left, right }]);
    return occupiedTracks.length - 1;
  });
  const trackSpace = occupiedTracks.length ? occupiedTracks.length * 7 + 20 : 0;
  const labels = new Map<string, SVGTextElement>();
  lanes.forEach((lane, column) => {
    lane.forEach((part, row) => {
      const point = {
        x: inset + column * COLUMN,
        y: trackSpace + (height - lane.length * ROW) / 2 + (row + 0.5) * ROW + 4,
      };
      points.set(part.id, point);
      labels.set(part.id, drawPart(symbols, part, point).value);
    });
  });
  root.setAttribute("viewBox", `0 0 ${width} ${height + trackSpace + 8}`);
  root.style.minWidth = `${Math.round(width * 0.82)}px`;
  root.style.maxWidth = `${width + 48}px`;

  const paths = circuit.wires.map(({ from, to }, index) => {
    const start = points.get(from.component)!;
    const end = points.get(to.component)!;
    const x1 = start.x + PORT_OUT;
    const x2 = end.x + PORT_IN;
    const targetPinY = pinY(components.get(to.component)!, to.pin);
    const y2 = end.y + targetPinY;
    const laneOffset = Math.round(start.y / (ROW / 2)) % 5 * 9;
    let d: string;
    const track = wireTracks[index];
    if (track === null) {
      d = `M ${x1} ${start.y} H ${x1 + 18 + laneOffset} V ${y2} H ${x2}`;
    } else {
      const trackY = 13 + track * 7;
      const targetTurn = x2 - (targetPinY > 0 ? 22 : 14);
      d = `M ${x1} ${start.y} H ${x1 + 10 + laneOffset / 3} V ${trackY} H ${targetTurn} V ${y2} H ${x2}`;
    }
    const path = svg("path", { d });
    path.append(svg("title", {}, `${from.component}.${from.pin} → ${to.component}.${to.pin}`));
    routes.append(path);
    return { path, source: from.component };
  });

  return (signals: Signals) => {
    for (const { path, source } of paths) path.setAttribute("data-level", String(signals[source]));
    for (const [id, label] of labels) paintSignal(label, signals[id]);
  };
}
