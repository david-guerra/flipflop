import type { AuthoringCircuit, AuthoringComponent, AuthoringWire } from "../../engine/types";
import type { CircuitDefinition } from "../../format/saved-circuit";
import { svg } from "../shapes/svg";
import type { Levels } from "../engine/circuit-engine";
import { pinKey, wireKey, type Draft, type PinRef } from "../model/circuit-edits";
import { bundleAnchor } from "../model/clipboard";
import { explanationOf, type Explanation } from "../model/explain";
import { componentCount, placementLabel, componentValue, outputValue, type EditorState, type FocusTarget, type Interaction } from "../model/editor-model";
import { boxAround, HANDLE_TOP, placementOrigin, routeKey, routeLayout, wireRoutes, type Point, type WireRoutes } from "../model/layout";
import { selectedComponents, type Selection } from "../model/selection";
import { definitionOf, pinsFor, SUBCIRCUIT_WIDTH, type Definitions, type PinDescriptor } from "../model/subcircuit-pins";
import { pathData, routeNets } from "../model/wire-routes";
import type { CanvasHit, CircuitRenderer } from "./circuit-renderer";
import { drawSymbol } from "./symbols";
import "./svg-renderer.css";

const CHANGE_SHOWN_MS = 4000;

interface DrawnPart {
  part: AuthoringComponent;
  definition?: CircuitDefinition;
  at: Point | undefined;
  group: SVGGElement;
  title: SVGTitleElement;
  label: SVGTextElement;
  value?: SVGTextElement;
  face?: SVGGElement;
  handle: SVGRectElement;
  toggle?: SVGGElement;
  toggleTitle?: SVGTitleElement;
  pinLayout: PinDescriptor[];
  pins: { descriptor: PinDescriptor; port: SVGCircleElement; dot: SVGCircleElement; lead?: SVGPathElement; title: SVGTitleElement }[];
}

interface DrawnWire {
  wire: AuthoringWire;
  d: string;
  label: string;
  group: SVGGElement;
  title: SVGTitleElement;
  gap: SVGPathElement;
  halo: SVGPathElement;
  line: SVGPathElement;
  hit: SVGPathElement;
  slash?: { mark: SVGPathElement; count: SVGTextElement };
}

const kindName = (part: AuthoringComponent) => (part.type === "DFF" ? "D flip-flop" : part.type);
const shortId = (id: string) => (id.length > 17 ? `${id.slice(0, 16)}…` : id);

export function drawPreview(
  root: SVGElement, netlist: Parameters<typeof routeLayout>[0], positions: ReadonlyMap<string, Point>, definitions: Definitions,
) {
  const routes = routeLayout(netlist, positions, definitions);
  for (const points of routes.paths.values()) {
    root.append(svg("path", { class: "preview-wire", d: pathData(points) }));
  }
  for (const junctions of routes.junctions.values()) {
    for (const { x, y } of junctions) root.append(svg("circle", { cx: x, cy: y, r: 4, fill: "currentColor" }));
  }
  for (const part of netlist.components) {
    const at = positions.get(part.id);
    if (!at) continue;
    const definition = definitionOf(part, definitions);
    const { group } = drawSymbol(part, definition, pinsFor(part, definition, netlist.wires));
    group.setAttribute("transform", `translate(${at.x},${at.y})`);
    root.append(group);
  }
}

function loosePath(start: Point, end: Point) {
  const [{ paths }] = routeNets([{ source: { ...start, facing: "right" }, targets: [{ key: "", end: { ...end, facing: "left" } }] }], []);
  return pathData(paths.get("")!);
}

function slashPoint(points: Point[]): Point | undefined {
  for (let index = 1; index < points.length; index++) {
    const [from, to] = [points[index - 1], points[index]];
    const length = Math.abs(to.x - from.x);
    if (from.y !== to.y || length < 24) continue;
    return { x: from.x + Math.sign(to.x - from.x) * Math.min(14, length / 2), y: from.y };
  }
  return undefined;
}

export function createSvgRenderer(root: SVGSVGElement, viewport: HTMLElement): CircuitRenderer {
  const wireLayer = svg("g", { class: "editor-wires" });
  const junctionLayer = svg("g", { class: "editor-junctions" });
  const symbolLayer = svg("g", { class: "editor-symbols" });
  const overlay = svg("g", { class: "editor-overlay" });
  root.replaceChildren(wireLayer, junctionLayer, symbolLayer, overlay);
  const marker = svg("g", { class: "placement-marker" });
  marker.append(svg("path", { d: "M -7,0 H 7 M 0,-7 V 7" }));
  marker.style.display = "none";
  overlay.append(marker);
  const preview = svg("g", { role: "img", class: "placement-preview" });
  function movePreview({ x, y }: Point) {
    preview.setAttribute("transform", `translate(${x},${y})`);
  }
  const pending = svg("path", { class: "pending-wire" });
  const selectionBox = svg("rect", { class: "selection-box" });
  const guideLayer = svg("g", { class: "alignment-guides" });
  let replaced: DrawnWire | undefined;
  let previewBundle: Extract<Interaction, { kind: "pasting" }>["bundle"] | undefined;

  let netlist: AuthoringCircuit = { components: [], wires: [] };
  let parts: DrawnPart[] = [];
  const partsById = new Map<string, DrawnPart>();
  let routes = new Map<string, DrawnWire>();
  let signalMarks = new Map<string, SVGElement[]>();
  const junctions = new Map<string, { at: string; circles: SVGCircleElement[] }>();
  let last: EditorState | undefined;
  let traced: Explanation | undefined;
  const visibility = new IntersectionObserver((entries) => {
    for (const entry of entries) entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting);
  }, { root: viewport, rootMargin: "64px" });

  function createPart(part: AuthoringComponent, definition: CircuitDefinition | undefined, pinLayout: PinDescriptor[]): DrawnPart {
    const { group, value, face, bottom } = drawSymbol(part, definition, pinLayout);
    const width = part.type === "SUBCIRCUIT" ? SUBCIRCUIT_WIDTH - 16 : 93;
    const handle = svg("rect", {
      class: "component-handle", x: 8, y: HANDLE_TOP, width, height: bottom - HANDLE_TOP, rx: 6,
      tabindex: 0, role: "button", "aria-pressed": "false",
    });
    const outlineTop = part.type === "SUBCIRCUIT" ? HANDLE_TOP - 3 : part.type === "DFF" ? HANDLE_TOP - 1 : -38;
    const outline = svg("rect", {
      class: "component-outline", x: 12, y: outlineTop, width: width - 8,
      height: bottom - outlineTop - (bottom === 45 ? 20 : 0), rx: 7,
    });
    group.append(handle, outline);
    let toggle: SVGGElement | undefined;
    let toggleTitle: SVGTitleElement | undefined;
    if (part.type === "INPUT" && !("width" in part) && face) {
      toggle = face;
      toggle.classList.add("input-switch");
      for (const [key, attribute] of Object.entries({ role: "switch", tabindex: "0", "aria-checked": "false", "aria-keyshortcuts": "Space T" })) {
        toggle.setAttribute(key, attribute);
      }
      toggle.querySelector(".io-box")!.classList.add("switch-track");
      toggleTitle = svg("title", {});
      toggle.prepend(toggleTitle);
      group.append(toggle);
    }
    const leads = new Map([...group.querySelectorAll<SVGPathElement>(".fixed-lead")]
      .map((lead) => [lead.dataset.lead, lead]));
    const pins = pinLayout.filter(({ unavailable }) => !unavailable).map((descriptor) => {
      const { id, offset: { x, y }, width } = descriptor;
      const port = svg("circle", {
        class: "editor-pin", "data-pin": id, "data-width": width, cx: x, cy: y, r: 6, tabindex: 0, role: "button", "aria-pressed": "false",
      });
      const title = svg("title", {});
      port.append(title);
      const dot = svg("circle", { class: "pin-dot", cx: x, cy: y, r: 3.5 });
      group.append(port, dot);
      return { descriptor, port, dot, lead: leads.get(id), title };
    });
    const drawn: DrawnPart = {
      part, definition, at: undefined, group, value, face, handle, toggle, toggleTitle, pins, pinLayout,
      title: group.querySelector<SVGTitleElement>(":scope > title")!,
      label: group.querySelector<SVGTextElement>(".id-label")!,
    };
    writeId(drawn, part);
    return drawn;
  }

  function writeId(drawn: DrawnPart, part: AuthoringComponent) {
    const { id } = part;
    drawn.part = part;
    drawn.group.dataset.component = id;
    drawn.title.textContent = `${id} (${drawn.definition?.name ?? kindName(part)})`;
    drawn.label.textContent = shortId(id);
    if (drawn.group.classList.contains("symbol-gate")) {
      drawn.label.style.display = id.toUpperCase().replace(/_?\d+$/, "") === part.type ? "none" : "";
    }
    drawn.handle.setAttribute("aria-label", `${id} (${drawn.definition?.name ?? part.type})`);
    if (drawn.toggle) {
      drawn.toggle.setAttribute("aria-label", `Toggle ${id}`);
      drawn.toggleTitle!.textContent = `Toggle ${id}`;
    }
    for (const { descriptor, port, title } of drawn.pins) {
      const width = descriptor.width > 1 ? `, ${descriptor.width} bits` : "";
      port.setAttribute("aria-label", `${id}.${descriptor.id} ${descriptor.direction} pin${width}`);
      title.textContent = `${id}.${descriptor.id}${width}`;
    }
  }

  function createWire(wire: AuthoringWire): DrawnWire {
    const label = `${pinKey(wire.from)} → ${wireKey(wire)}`;
    const group = svg("g", { "data-wire-to": wireKey(wire), tabindex: 0, role: "button", "aria-pressed": "false" });
    const title = svg("title", {}, label);
    const gap = svg("path", { class: "wire-gap" });
    const halo = svg("path", { class: "wire-halo" });
    const line = svg("path", { class: "wire-line" });
    const hit = svg("path", { class: "wire-hit" });
    group.append(title, gap, halo, line, hit);
    return { wire, d: "", label, group, title, gap, halo, line, hit };
  }

  function orderGroups(layer: SVGGElement, groups: SVGGElement[]) {
    let next = layer.firstChild;
    for (const group of groups) {
      if (group !== next) layer.insertBefore(group, next);
      next = group.nextSibling;
    }
  }

  function reconcile(next: AuthoringCircuit, definitions: Definitions, paused: boolean) {
    const previous = netlist;
    const nextIds = new Set(next.components.map(({ id }) => id));
    const nextParts = next.components.map((part, index) => {
      const definition = definitionOf(part, definitions);
      const pinLayout = pinsFor(part, definition, paused ? next.wires : undefined);
      const matches = (drawn: DrawnPart | undefined) => drawn?.part.type === part.type
        && drawn.definition === definition && drawn.pinLayout.length === pinLayout.length
        && drawn.pinLayout.every(({ id, direction, width, unavailable }, index) => id === pinLayout[index].id
          && direction === pinLayout[index].direction && width === pinLayout[index].width && unavailable === pinLayout[index].unavailable);
      let drawn = partsById.get(part.id);
      if (!matches(drawn)) drawn = undefined;
      if (!drawn) {
        const before = previous.components[index];
        const renamed = before && !nextIds.has(before.id) && before.type === part.type && partsById.get(before.id);
        if (renamed && matches(renamed)) drawn = renamed;
      }
      if (drawn) {
        writeId(drawn, part);
      } else {
        drawn = createPart(part, definition, pinLayout);
        visibility.observe(drawn.group);
      }
      return drawn;
    });
    const kept = new Set(nextParts);
    for (const drawn of parts) {
      if (kept.has(drawn)) continue;
      visibility.unobserve(drawn.group);
      drawn.group.remove();
    }
    parts = nextParts;
    partsById.clear();
    for (const drawn of parts) partsById.set(drawn.part.id, drawn);
    orderGroups(symbolLayer, parts.map(({ group }) => group));

    const nextRoutes = new Map<string, DrawnWire>();
    for (const wire of next.wires) nextRoutes.set(routeKey(wire), routes.get(routeKey(wire)) ?? createWire(wire));
    for (const [key, route] of routes) if (!nextRoutes.has(key)) route.group.remove();
    routes = nextRoutes;
    orderGroups(wireLayer, [...routes.values()].map(({ group }) => group));
    const connected = new Set(next.wires.flatMap(({ from, to }) => [pinKey(from), pinKey(to)]));
    signalMarks = new Map();
    for (const { part, pins } of parts) {
      for (const { descriptor, dot, lead } of pins) {
        const key = pinKey({ component: part.id, pin: descriptor.id });
        if (lead) {
          lead.removeAttribute("data-level");
          lead.removeAttribute("data-unknown");
          lead.dataset.width = String(descriptor.width);
          lead.toggleAttribute("data-connected", connected.has(key));
        }
        signalMarks.set(key, lead ? [dot, lead] : [dot]);
        dot.toggleAttribute("data-connected", connected.has(key));
        if (!connected.has(key)) {
          dot.removeAttribute("data-level");
          dot.removeAttribute("data-unknown");
        }
      }
    }
    netlist = next;
  }

  function locate({ component, pin }: PinRef, positions: Draft["positions"], direction?: PinDescriptor["direction"]) {
    const { offset } = partsById.get(component)!.pinLayout.find((descriptor) =>
      descriptor.id === pin && (!direction || descriptor.direction === direction))!;
    const { x, y } = positions.get(component)!;
    return { x: x + offset.x, y: y + offset.y };
  }

  function reposition(draft: Draft, definitions: Definitions) {
    const { positions } = draft;
    for (const drawn of parts) {
      const at = positions.get(drawn.part.id)!;
      if (at === drawn.at) continue;
      drawn.at = at;
      drawn.group.setAttribute("transform", `translate(${at.x},${at.y})`);
    }
    const routed = wireRoutes(draft, definitions);
    for (const route of routes.values()) {
      const points = routed.paths.get(routeKey(route.wire));
      const d = points ? pathData(points) : "";
      if (d === route.d) continue;
      route.d = d;
      for (const path of [route.gap, route.halo, route.line, route.hit]) path.setAttribute("d", d);
      drawSlash(route, points);
    }
    drawJunctions(routed);
  }

  function drawSlash(route: DrawnWire, points: Point[] | undefined) {
    const source = partsById.get(route.wire.from.component);
    const width = source?.pinLayout.find(({ id, direction }) => id === route.wire.from.pin && direction === "output")?.width ?? 1;
    const at = width > 1 && points ? slashPoint(points) : undefined;
    if (!at) {
      route.slash?.mark.remove();
      route.slash?.count.remove();
      route.slash = undefined;
      return;
    }
    route.slash ??= { mark: svg("path", { class: "bus-slash" }), count: svg("text", { class: "bus-width" }) };
    route.slash.mark.setAttribute("d", `M ${at.x - 3.5},${at.y + 6.5} L ${at.x + 3.5},${at.y - 6.5}`);
    route.slash.count.setAttribute("x", String(at.x + 5));
    route.slash.count.setAttribute("y", String(at.y - 6));
    route.slash.count.textContent = String(width);
    route.group.insertBefore(route.slash.mark, route.hit);
    route.group.insertBefore(route.slash.count, route.hit);
  }

  function drawJunctions(routed: WireRoutes) {
    for (const [net, drawn] of junctions) {
      if (routed.junctions.get(net)?.length) continue;
      for (const circle of drawn.circles) circle.remove();
      junctions.delete(net);
    }
    for (const [net, points] of routed.junctions) {
      if (!points.length) continue;
      const at = points.map(({ x, y }) => `${x},${y}`).join(" ");
      const drawn = junctions.get(net);
      if (drawn?.at === at) continue;
      const level = drawn?.circles[0]?.dataset.level
        ?? [...routes.values()].find(({ wire }) => pinKey(wire.from) === net)?.group.dataset.level;
      for (const circle of drawn?.circles ?? []) circle.remove();
      const circles = points.map(({ x, y }) => svg("circle", { class: "junction", cx: x, cy: y, r: 3.25 }));
      if (level !== undefined) for (const circle of circles) circle.dataset.level = level;
      junctionLayer.append(...circles);
      junctions.set(net, { at, circles });
    }
  }

  function paint(levels: Levels) {
    const drawnById = new Map(parts.map((drawn) => [drawn.part.id, drawn]));
    parts.forEach(({ part, value, face, toggle }) => {
      const signal = String(componentValue(levels, part));
      if (value && value.dataset.level !== signal) {
        value.textContent = signal;
        value.dataset.level = signal;
      }
      if (face && face.dataset.level !== signal) face.dataset.level = signal;
      if (!toggle || toggle.getAttribute("aria-checked") === (signal === "X" ? "mixed" : String(signal === "1"))) return;
      toggle.setAttribute("aria-checked", signal === "X" ? "mixed" : String(signal === "1"));
    });
    for (const { wire, group, title, label } of routes.values()) {
      const drawn = drawnById.get(wire.from.component)!;
      const width = drawn.pinLayout.find(({ id, direction }) => id === wire.from.pin && direction === "output")?.width ?? 1;
      const signal = String(outputValue(levels, drawn.part, wire.from, width));
      if (group.dataset.width !== String(width)) {
        group.dataset.width = String(width);
        group.toggleAttribute("data-bus", width > 1);
      }
      for (const pin of [wire.from, wire.to]) {
        for (const mark of signalMarks.get(pinKey(pin)) ?? []) {
          if (mark.dataset.level !== signal) {
            mark.dataset.level = signal;
            mark.toggleAttribute("data-unknown", signal.includes("X"));
          }
        }
      }
      for (const circle of junctions.get(pinKey(wire.from))?.circles ?? []) {
        if (circle.dataset.level !== signal) circle.dataset.level = signal;
      }
      if (group.dataset.level === signal) continue;
      group.toggleAttribute("data-unknown", signal.includes("X"));
      group.dataset.level = signal;
      const description = `${label}, signal ${signal}`;
      group.setAttribute("aria-label", description);
      title.textContent = description;
    }
  }

  function drawTrace(explanation: Explanation | undefined) {
    const mark = (element: Element, cause: boolean) => {
      if (element.hasAttribute("data-cause") !== cause) element.toggleAttribute("data-cause", cause);
    };
    traced = explanation;
    root.toggleAttribute("data-tracing", explanation !== undefined);
    for (const { part, group, pins } of parts) {
      mark(group, explanation?.components.has(part.id) ?? false);
      for (const { descriptor, dot } of pins) mark(dot, explanation?.openPins.has(pinKey({ component: part.id, pin: descriptor.id })) ?? false);
    }
    const nets = new Set<string>();
    for (const { wire, group } of routes.values()) {
      const cause = explanation?.wires.has(wireKey(wire)) ?? false;
      mark(group, cause);
      if (cause) nets.add(pinKey(wire.from));
    }
    for (const [net, { circles }] of junctions) for (const circle of circles) mark(circle, nets.has(net));
  }

  function drawInteraction(interaction: Interaction, positions: Draft["positions"]) {
    if (interaction.kind === "placing") {
      preview.replaceChildren();
      const { part, context } = interaction;
      const definition = definitionOf(part, context?.definitions ?? {});
      const { group } = drawSymbol(part, definition, pinsFor(part, definition));
      preview.append(group);
      group.removeAttribute("data-component");
      preview.setAttribute("aria-label", `${placementLabel(interaction)} preview`);
      overlay.append(preview);
      movePreview(placementOrigin(interaction.part.type, interaction.at));
    } else if (interaction.kind === "pasting") {
      if (interaction.bundle !== previewBundle) {
        preview.replaceChildren();
        drawPreview(preview, interaction.bundle, interaction.bundle.offsets, interaction.context.definitions);
      }
      preview.setAttribute("aria-label", `${componentCount(interaction.bundle.components.length)} preview`);
      overlay.append(preview);
      movePreview(bundleAnchor(interaction.bundle, interaction.at));
    } else preview.remove();
    previewBundle = interaction.kind === "pasting" ? interaction.bundle : undefined;
    marker.style.display = interaction.kind === "picking" ? "" : "none";
    if (interaction.kind === "picking") marker.setAttribute("transform", `translate(${interaction.at.x},${interaction.at.y})`);
    const wiring = interaction.kind === "wiring" ? interaction : undefined;
    const replacing = wiring?.replaces && routes.get(routeKey(wiring.replaces));
    if (replacing !== replaced) {
      replaced?.group.removeAttribute("data-replaced");
      replacing?.group.setAttribute("data-replaced", "");
      replaced = replacing;
    }
    for (const { part, pins } of parts) {
      for (const { descriptor: { id: pin }, port, dot } of pins) {
        const key = pinKey({ component: part.id, pin });
        const target = wiring?.targets.get(key);
        const marks = {
          "data-target": target && (target.reason === null ? "compatible" : "blocked"),
          "data-anchor": wiring !== undefined && key === pinKey(wiring.anchor) ? "" : undefined,
          "data-snapped": target && wiring?.snapped && pinKey(wiring.snapped.pin) === key ? "true" : undefined,
        };
        for (const element of [port, dot]) {
          for (const [name, mark] of Object.entries(marks)) {
            if (element.getAttribute(name) === (mark ?? null)) continue;
            if (mark === undefined) element.removeAttribute(name);
            else element.setAttribute(name, mark);
          }
        }
      }
    }
    root.toggleAttribute("data-wiring", wiring !== undefined);
    const loose = wiring ?? (interaction.kind === "attaching" ? interaction : undefined);
    if (!loose) {
      pending.remove();
      return;
    }
    const { anchor, direction } = loose;
    const start = (loose.kind === "wiring" && loose.start) || locate(anchor, positions);
    const tip = loose.kind === "attaching" ? loose.at : loose.snapped?.reason === null ? locate(loose.snapped.pin, positions) : loose.end;
    pending.setAttribute("d", direction === "output" ? loosePath(start, tip) : loosePath(tip, start));
    overlay.append(pending);
  }

  function highlightChanges(wires: readonly AuthoringWire[]) {
    const shown = { visibility: "visible", stroke: "var(--changed)", opacity: 1 };
    for (const wire of wires) {
      routes.get(routeKey(wire))?.halo.animate([shown, { ...shown, offset: 0.7 }, { ...shown, opacity: 0 }], CHANGE_SHOWN_MS);
    }
  }

  function drawPressed(selection: Selection | undefined, interaction: Interaction) {
    const anchor = interaction.kind === "wiring" ? pinKey(interaction.anchor) : undefined;
    const selectedIds = new Set(selectedComponents(selection));
    const selectedWire = selection?.kind === "wire" ? wireKey(selection.wire) : undefined;
    const renamed = interaction.kind === "renaming" ? interaction.id : undefined;
    for (const { part, group, handle, pins } of parts) {
      group.toggleAttribute("data-renaming", part.id === renamed);
      handle.setAttribute("aria-pressed", String(selectedIds.has(part.id)));
      for (const { descriptor: { id: pin }, port } of pins) port.setAttribute("aria-pressed", String(pinKey({ component: part.id, pin }) === anchor));
    }
    for (const { wire, group } of routes.values()) group.setAttribute("aria-pressed", String(wireKey(wire) === selectedWire));
  }

  function hitAtElement(target: EventTarget | null): CanvasHit {
    const element = target instanceof Element ? target : null;
    const group = element?.closest<SVGGElement>("[data-component]");
    const id = group?.dataset.component;
    if (group && id !== undefined) {
      const port = element!.closest<SVGElement>("[data-pin]");
      if (port) return { kind: "pin", pin: { component: id, pin: port.dataset.pin! } };
      const area = element!.closest(".input-switch") ? "switch" : element!.matches(".component-handle") ? "body" : "other";
      return { kind: "component", id, area };
    }
    const key = element?.closest<SVGGElement>("[data-wire-to]")?.dataset.wireTo;
    const route = key === undefined ? undefined : [...routes.values()].find(({ wire }) => wireKey(wire) === key);
    return route ? { kind: "wire", wire: route.wire } : { kind: "canvas" };
  }

  return {
    element: root,
    movePreview,
    showSelectionBox(box) {
      if (!box) {
        selectionBox.remove();
        return;
      }
      for (const key of ["x", "y", "width", "height"] as const) selectionBox.setAttribute(key, String(box[key]));
      overlay.append(selectionBox);
    },
    showGuides(guides) {
      if (!guides.length) {
        guideLayer.remove();
        return;
      }
      guideLayer.replaceChildren(...guides.map(({ from, to }) => svg("path", { d: `M ${from.x},${from.y} L ${to.x},${to.y}` })));
      overlay.append(guideLayer);
    },
    contentBounds(ids) {
      if (!ids) return symbolLayer.getBBox();
      return boxAround(ids.flatMap((id) => {
        const drawn = partsById.get(id);
        if (!drawn?.at) return [];
        const { x, y, width, height } = drawn.group.getBBox();
        return [{ x: x + drawn.at.x, y: y + drawn.at.y, width, height }];
      }));
    },
    setView({ x, y, width, height, scale }) {
      root.setAttribute("viewBox", `${-x / scale} ${-y / scale} ${width / scale} ${height / scale}`);
      root.style.width = `${width}px`;
      root.style.height = `${height}px`;
      const spacing = 24 * scale * 2 ** -Math.floor(Math.log2(scale));
      root.style.setProperty("--origin-x", `${x}px`);
      root.style.setProperty("--origin-y", `${y}px`);
      root.style.setProperty("--spacing-grid", `${spacing}px`);
      root.style.setProperty("--grid-position", `${x - spacing / 2}px ${y - spacing / 2}px`);
    },
    render(state) {
      const { draft, definitions, levels, interaction, selection, simulationProblem, changedWires } = state;
      const pinsChanged = definitions !== last?.definitions;
      const structure = pinsChanged || draft.netlist !== last?.draft.netlist;
      if (structure) reconcile(draft.netlist, definitions, simulationProblem !== undefined);
      if (structure || draft.positions !== last?.draft.positions) reposition(draft, definitions);
      if (structure || levels !== last?.levels) paint(levels);
      if (changedWires !== last?.changedWires) highlightChanges(changedWires);
      if (structure || interaction !== last?.interaction || draft.positions !== last?.draft.positions) {
        drawInteraction(interaction, draft.positions);
      }
      if (structure || selection !== last?.selection || interaction !== last?.interaction) drawPressed(selection, interaction);
      const explanation = explanationOf(state);
      if ((explanation || traced) && (explanation !== traced || structure || draft.positions !== last?.draft.positions)) drawTrace(explanation);
      last = state;
    },
    toCanvas(clientX, clientY) {
      const { x, y } = new DOMPoint(clientX, clientY).matrixTransform(root.getScreenCTM()!.inverse());
      return { x: Math.round(x), y: Math.round(y) };
    },
    hitAt: (event) => hitAtElement(event.target),
    hitAtPoint: (clientX, clientY) => hitAtElement(document.elementFromPoint(clientX, clientY)),
    focus(target: FocusTarget) {
      if (target.kind === "canvas") root.focus({ preventScroll: true });
      else if (target.kind === "component") partsById.get(target.id)?.handle.focus();
      else if (target.kind === "input") partsById.get(target.id)?.toggle?.focus();
      else if (target.kind === "pin") {
        partsById.get(target.pin.component)?.pins.find(({ descriptor }) => descriptor.id === target.pin.pin)?.port.focus({ preventScroll: true });
      } else {
        const route = [...routes.values()].find(({ wire }) => wireKey(wire) === wireKey(target.wire));
        route?.group.focus({ preventScroll: true });
      }
    },
    dispose: () => visibility.disconnect(),
  };
}
