import type { AuthoringComponent, AuthoringWire } from "../../engine/types";
import type { CircuitDefinition } from "../../format/saved-circuit";
import type { Point } from "../shapes/pins";
import { PINS, PORT_OUT } from "../shapes/pins";
import { findComponent, pinKey, wireKey, type Draft, type PinRef } from "./circuit-edits";
import type { Selection } from "./selection";
import { definitionOf, pinsFor, SUBCIRCUIT_WIDTH, validBusWidth, type Definitions, type PinDescriptor } from "./subcircuit-pins";
import { routeMidpoint, routeNets, type Facing, type NetRequest, type RouteEnd } from "./wire-routes";

export type { Point };

export interface Size { width: number; height: number }

export const MIN_CANVAS: Size = { width: 960, height: 480 };

export function bodyCenterX(type: AuthoringComponent["type"]) {
  return type === "SUBCIRCUIT" ? SUBCIRCUIT_WIDTH / 2 : 54;
}

export function labelOffset(type: AuthoringComponent["type"]): Point {
  const y = { INPUT: -23, OUTPUT: -23, CLOCK: -23, LOW: -22, DFF: -30, SPLIT: -12, JOIN: -12, SUBCIRCUIT: -33 } as Partial<Record<typeof type, number>>;
  return { x: bodyCenterX(type), y: y[type] ?? -27 };
}

export const HANDLE_TOP = -43;

export function canDrawDraft({ netlist: { components, wires }, positions }: Draft): boolean {
  const parts = new Map(components.map((part) => [part.id, part]));
  if (parts.size !== components.length || components.some((part) => !positions.has(part.id)
    || ("width" in part && !validBusWidth(part.width))
    || (part.type !== "SUBCIRCUIT" && part.type !== "LOW" && !Object.hasOwn(PINS, part.type)
      && part.type !== "SPLIT" && part.type !== "JOIN"))) return false;
  const drawable = ({ component, pin }: PinRef, direction: PinDescriptor["direction"]) => {
    const part = parts.get(component);
    return part && (part.type === "SUBCIRCUIT"
      || pinsFor(part).some((descriptor) => descriptor.id === pin && descriptor.direction === direction));
  };
  return wires.every(({ from, to }) => drawable(from, "output") && drawable(to, "input"));
}

export function pinLocation(
  draft: Draft, definitions: Definitions, { component, pin }: PinRef, direction?: PinDescriptor["direction"],
): Point {
  const part = findComponent(draft, component)!;
  const { offset } = pinsFor(part, definitionOf(part, definitions), direction && draft.netlist.wires)
    .find((descriptor) => descriptor.id === pin && (!direction || descriptor.direction === direction))!;
  const { x, y } = draft.positions.get(component)!;
  return { x: x + offset.x, y: y + offset.y };
}

export function pinNear(draft: Draft, definitions: Definitions, point: Point, reach: number): PinRef | undefined {
  let nearest: PinRef | undefined;
  let distance = reach;
  for (const part of draft.netlist.components) {
    const at = draft.positions.get(part.id);
    if (!at) continue;
    for (const { id: pin, offset, unavailable } of pinsFor(part, definitionOf(part, definitions), draft.netlist.wires)) {
      const away = Math.hypot(at.x + offset.x - point.x, at.y + offset.y - point.y);
      if (unavailable || away > distance) continue;
      nearest = { component: part.id, pin };
      distance = away;
    }
  }
  return nearest;
}

const ORIGIN_MIN: Point = { x: 12, y: 48 };

export function clampPosition({ x, y }: Point): Point {
  return { x: Math.max(ORIGIN_MIN.x, x), y: Math.max(ORIGIN_MIN.y, y) };
}

export function clampOffset(origins: Iterable<Point>, offset: Point): Point {
  let { x, y } = offset;
  for (const origin of origins) {
    x = Math.max(x, ORIGIN_MIN.x - origin.x);
    y = Math.max(y, ORIGIN_MIN.y - origin.y);
  }
  return { x, y };
}

export function footprint(part: AuthoringComponent, definition?: CircuitDefinition, wires?: AuthoringWire[]): Point & Size {
  const primitive = part.type !== "SUBCIRCUIT" && part.type !== "LOW" && !("width" in part);
  const rows = primitive ? [] : pinsFor(part, definition, wires).map(({ offset }) => offset.y);
  const bottom = primitive ? 45 : Math.max(0, ...rows) + 15;
  return { x: 0, y: HANDLE_TOP, width: part.type === "SUBCIRCUIT" ? SUBCIRCUIT_WIDTH : PORT_OUT, height: bottom - HANDLE_TOP };
}

export function placedFootprint(draft: Draft, definitions: Definitions, id: string): Point & Size {
  const part = findComponent(draft, id)!;
  const box = footprint(part, definitionOf(part, definitions), draft.netlist.wires);
  const { x, y } = draft.positions.get(id)!;
  return { ...box, x: x + box.x, y: y + box.y };
}

export function boxAround(boxes: Iterable<Point & Size>): Point & Size {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y, width, height } of boxes) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x + width);
    bottom = Math.max(bottom, y + height);
  }
  return left === Infinity ? { x: 0, y: 0, width: 0, height: 0 } : { x: left, y: top, width: right - left, height: bottom - top };
}

export function componentsInBox(draft: Draft, definitions: Definitions, box: Point & Size): string[] {
  return draft.netlist.components.filter(({ id }) => {
    const area = placedFootprint(draft, definitions, id);
    return area.x <= box.x + box.width && box.x <= area.x + area.width
      && area.y <= box.y + box.height && box.y <= area.y + area.height;
  }).map(({ id }) => id);
}

export function placementOrigin(type: AuthoringComponent["type"], at: Point) {
  return clampPosition({ x: at.x - bodyCenterX(type), y: at.y });
}

export function placementCenter(point: Point): Point {
  const origin = placementOrigin("INPUT", point);
  return { x: origin.x + bodyCenterX("INPUT"), y: origin.y };
}

export function canvasSize(draft: Draft, definitions: Definitions, viewport: Size, paused: boolean): Size {
  let right = MIN_CANVAS.width;
  let bottom = MIN_CANVAS.height;
  for (const part of draft.netlist.components) {
    const { x, y } = draft.positions.get(part.id)!;
    const pins = part.type === "SUBCIRCUIT" || part.type === "SPLIT" || part.type === "JOIN"
      ? pinsFor(part, definitionOf(part, definitions), paused ? draft.netlist.wires : undefined) : [];
    right = Math.max(right, x + (part.type === "SUBCIRCUIT" ? SUBCIRCUIT_WIDTH + 72 : 180));
    bottom = Math.max(bottom, y + 90, ...pins.map(({ offset }) => y + offset.y + 48));
  }
  return { width: Math.max(viewport.width, right), height: Math.max(viewport.height, bottom) };
}

export function pinFacing({ direction }: Pick<PinDescriptor, "direction">): Facing {
  return direction === "output" ? "right" : "left";
}

export const routeKey = (wire: AuthoringWire) => `${pinKey(wire.from)}>${wireKey(wire)}`;

export interface WireRoutes {
  paths: ReadonlyMap<string, Point[]>;
  junctions: ReadonlyMap<string, Point[]>;
}

export function routeLayout(
  { components, wires }: { components: readonly AuthoringComponent[]; wires: readonly AuthoringWire[] },
  positions: ReadonlyMap<string, Point>, definitions: Definitions,
): WireRoutes {
  const placed = new Map<string, { pins: PinDescriptor[]; box: Point & Size; at: Point }>();
  for (const part of components) {
    const at = positions.get(part.id);
    if (!at) continue;
    const definition = definitionOf(part, definitions);
    const pins = pinsFor(part, definition, wires);
    const bottom = Math.max(part.type === "SUBCIRCUIT" ? 14 : 22, ...pins.map(({ offset }) => offset.y + 14));
    const width = part.type === "SUBCIRCUIT" ? SUBCIRCUIT_WIDTH : PORT_OUT;
    const box = { x: at.x, y: at.y + HANDLE_TOP, width, height: bottom - HANDLE_TOP };
    placed.set(part.id, { pins, box, at });
  }
  const end = ({ component, pin }: PinRef, direction: PinDescriptor["direction"]): RouteEnd | undefined => {
    const layout = placed.get(component);
    const descriptor = layout?.pins.find((candidate) => candidate.id === pin && candidate.direction === direction);
    return layout && descriptor && { x: layout.at.x + descriptor.offset.x, y: layout.at.y + descriptor.offset.y, facing: pinFacing(descriptor) };
  };
  const nets = new Map<string, NetRequest & { targets: NetRequest["targets"][number][] }>();
  for (const wire of wires) {
    const source = end(wire.from, "output");
    const target = end(wire.to, "input");
    if (!source || !target) continue;
    const key = pinKey(wire.from);
    let net = nets.get(key);
    if (!net) nets.set(key, net = { source, sourceBox: placed.get(wire.from.component)!.box, targets: [] });
    net.targets.push({ key: routeKey(wire), end: target, box: placed.get(wire.to.component)!.box });
  }
  const routed = routeNets([...nets.values()], [...placed.values()].map(({ box }) => box));
  const paths = new Map<string, Point[]>();
  const junctions = new Map<string, Point[]>();
  [...nets.keys()].forEach((key, index) => {
    for (const [wire, points] of routed[index].paths) paths.set(wire, points);
    junctions.set(key, routed[index].junctions);
  });
  return { paths, junctions };
}

const routed = new WeakMap<Draft["positions"], { netlist: Draft["netlist"]; definitions: Definitions; routes: WireRoutes }>();

export function wireRoutes(draft: Draft, definitions: Definitions): WireRoutes {
  const cached = routed.get(draft.positions);
  if (cached?.netlist === draft.netlist && cached.definitions === definitions) return cached.routes;
  const routes = routeLayout(draft.netlist, draft.positions, definitions);
  routed.set(draft.positions, { netlist: draft.netlist, definitions, routes });
  return routes;
}

export function wireMidpoint(draft: Draft, definitions: Definitions, wire: AuthoringWire): Point | undefined {
  const points = wireRoutes(draft, definitions).paths.get(routeKey(wire));
  return points && routeMidpoint(points);
}

export function selectionPoint(draft: Draft, definitions: Definitions, selection: Selection | undefined): Point | undefined {
  if (selection?.kind === "wire") return wireMidpoint(draft, definitions, selection.wire);
  if (selection?.kind === "components") {
    const { x, y, width, height } = boxAround(selection.ids.filter((id) => findComponent(draft, id))
      .map((id) => placedFootprint(draft, definitions, id)));
    return width ? { x: x + width / 2, y: y + height / 2 } : undefined;
  }
  const part = selection && findComponent(draft, selection.id);
  const at = part && draft.positions.get(part.id);
  return at && { x: at.x + bodyCenterX(part.type), y: at.y };
}
