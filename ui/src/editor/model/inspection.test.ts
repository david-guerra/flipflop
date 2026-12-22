import { beforeEach, describe, expect, test } from "vitest";
import type { AuthoringWire, Kind } from "../../../../engine/types";
import { createEngineCore, createLocalEngine } from "../engine/engine-core";
import { createEditorModel, type EditorModel, type Inspection } from "./editor-model";
import { describeInspection } from "./inspection";

let model: EditorModel;

beforeEach(() => {
  model = createEditorModel(createLocalEngine(createEngineCore()));
});

const pin = (component: string, name: string) => ({ component, pin: name });
const link = (source: string, output: string, target: string, input: string): AuthoringWire =>
  ({ from: pin(source, output), to: pin(target, input) });
const describePin = (component: string, name: string) =>
  describeInspection(model.getState(), { kind: "pin", pin: pin(component, name) });
const describeWire = (wire: AuthoringWire) => describeInspection(model.getState(), { kind: "wire", wire });

async function place(kind: Kind, id: string | undefined, x: number, y: number) {
  model.openPicker({ x, y });
  await model.place(kind);
  if (id) model.editName(id);
  await model.commitRename();
}

async function wire(source: string, target: string, input: string) {
  await model.startWiring(pin(source, "out"), "pointer");
  await model.finishWiring(pin(target, input), { x: 0, y: 0 });
}

describe("inspecting a pin or wire", () => {
  beforeEach(async () => {
    await place("INPUT", undefined, 120, 165);
    await place("XOR", "xor", 380, 165);
    await place("OUTPUT", "Sum", 650, 165);
    await wire("A", "xor", "a");
    await wire("xor", "Sum", "in");
  });

  test("a pin reads its name, direction, width and live value", async () => {
    expect(describePin("A", "out")).toBe("A.out · output · 1 bit · 0");
    expect(describePin("xor", "a")).toBe("xor.a · input · 1 bit · 0");
    await model.toggleInput("A");
    expect(describePin("A", "out")).toBe("A.out · output · 1 bit · 1");
    expect(describePin("xor", "a")).toBe("xor.a · input · 1 bit · 1");
  });

  test("an input pin with no wire reads unconnected, and an output it leaves unknown reads X", () => {
    expect(describePin("xor", "b")).toBe("xor.b · input · 1 bit · unconnected");
    expect(describePin("xor", "out")).toBe("xor.out · output · 1 bit · X");
  });

  test("a wire reads its source, the input it drives, its width and live value", async () => {
    expect(describeWire(link("A", "out", "xor", "a"))).toBe("A.out → xor.a · 1 bit · 0");
    await model.toggleInput("A");
    expect(describeWire(link("A", "out", "xor", "a"))).toBe("A.out → xor.a · 1 bit · 1");
  });

  test("a pin or wire that is gone reads nothing", async () => {
    model.select({ kind: "wire", wire: model.getState().draft.netlist.wires[0] });
    await model.removeSelection();
    expect(describeWire(link("A", "out", "xor", "a"))).toBeUndefined();
    expect(describePin("xor", "a")).toBe("xor.a · input · 1 bit · unconnected");
    model.select({ kind: "component", id: "Sum" });
    await model.removeSelection();
    expect(describePin("Sum", "in")).toBeUndefined();
  });

  test("the model keeps what is inspected until it is hidden", () => {
    const shown: Inspection = { target: { kind: "pin", pin: pin("xor", "a") }, at: { x: 326, y: 156 } };
    model.inspect(shown);
    expect(model.getState().inspected).toEqual(shown);
    model.inspect(undefined);
    expect(model.getState().inspected).toBeUndefined();
  });
});

test("a bus pin and wire read their width in bits and the whole value", async () => {
  model.openPicker({ x: 120, y: 165 });
  await model.placeBus("INPUT", 4);
  model.editName("data");
  await model.commitRename();
  model.openPicker({ x: 650, y: 165 });
  await model.placeBus("OUTPUT", 4);
  model.editName("shown");
  await model.commitRename();
  await wire("data", "shown", "in");
  await model.setInputValue("data", "1010");

  expect(describePin("data", "out")).toBe("data.out · output · 4 bits · 1010");
  expect(describePin("shown", "in")).toBe("shown.in · input · 4 bits · 1010");
  expect(describeWire(link("data", "out", "shown", "in"))).toBe("data.out → shown.in · 4 bits · 1010");
});
