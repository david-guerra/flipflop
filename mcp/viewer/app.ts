import { App } from "@modelcontextprotocol/ext-apps";
import type { Circuit, Signal, Signals, Snapshot } from "../../engine/types";
import { createSimulator } from "../../engine/simulator";
import { mountDiagram } from "../../ui/src/circuit-svg";
import "./styles.css";

const app = new App({ name: "Logic Circuit Simulator", version: "0.1.0" });
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const view = document.querySelector<HTMLDivElement>("#view")!;
const inputs = document.querySelector<HTMLDivElement>("#inputs")!;
const outputs = document.querySelector<HTMLDivElement>("#outputs")!;
const step = document.querySelector<HTMLButtonElement>("#step")!;
const circuitSvg = document.querySelector<SVGSVGElement>("#circuit")!;

let simulator: ReturnType<typeof createSimulator> | undefined;
let lastCircuitInput: Circuit | undefined;

function report(message: string) {
  status.textContent = message;
  status.hidden = !message;
}

function openCircuit(circuit: Circuit) {
  simulator?.free();
  simulator = undefined;
  const engine = createSimulator(circuit);
  simulator = engine;
  let snapshot = JSON.parse(engine.snapshot()) as Snapshot;
  const drawSignals = mountDiagram(circuitSvg, circuit);
  const inputParts = circuit.components.filter(({ type }) => type === "INPUT");
  const outputParts = circuit.components.filter(({ type }) => type === "OUTPUT");

  inputs.replaceChildren();
  outputs.replaceChildren();
  for (const { id } of inputParts) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "toggle";
    const value = document.createElement("strong");
    button.append(id, value);
    button.onclick = () => update({ [id]: snapshot.signals[id] === 1 ? 0 : 1 }, false);
    inputs.append(button);
  }
  for (const { id } of outputParts) {
    const label = document.createElement("span");
    const value = document.createElement("strong");
    label.className = "readout";
    label.append(id, value);
    outputs.append(label);
  }

  step.hidden = !circuit.components.some(({ type }) => type === "CLOCK");
  step.onclick = () => update({}, true);
  view.hidden = false;
  report("");
  paint();

  function paint() {
    drawSignals(snapshot.signals);
    inputParts.forEach(({ id }, index) => {
      const button = inputs.children[index];
      const signal = snapshot.signals[id];
      button.setAttribute("aria-label", `Toggle ${id}, currently ${signal}`);
      button.setAttribute("aria-pressed", signal === "X" ? "mixed" : String(signal === 1));
      setValue(button, signal);
    });
    outputParts.forEach(({ id }, index) => setValue(outputs.children[index], snapshot.outputs[id]));
  }

  function update(changes: Signals, tick: boolean) {
    try {
      snapshot = JSON.parse(engine.update(JSON.stringify(changes), tick)) as Snapshot;
      paint();
    } catch (error) {
      report(error instanceof Error ? error.message : String(error));
    }
  }
}

function setValue(element: Element, value: Signal) {
  const display = element.querySelector("strong")!;
  display.dataset.level = String(value);
  if (display.textContent !== String(value)) display.textContent = String(value);
}

app.ontoolinput = ({ arguments: args }) => {
  lastCircuitInput = args?.circuit as Circuit | undefined;
};

app.ontoolresult = ({ structuredContent, content, isError }) => {
  if (isError) {
    const message = content?.find((item) => item.type === "text")?.text;
    view.hidden = true;
    report(message ?? "The server rejected this circuit.");
    return;
  }
  const result = structuredContent as { circuit?: Circuit } | undefined;
  const circuit = result?.circuit ?? lastCircuitInput;
  if (!circuit) {
    view.hidden = true;
    report("The host did not send a circuit.");
    return;
  }
  try {
    openCircuit(circuit);
  } catch (error) {
    view.hidden = true;
    const detail = error instanceof Error ? error.message : String(error);
    report(`Could not open the circuit. ${detail}`);
  }
};

app.onteardown = async () => {
  simulator?.free();
  simulator = undefined;
  return {};
};

void app.connect().catch((error: unknown) => {
  report(error instanceof Error ? error.message : "Could not connect to the MCP App host.");
});
