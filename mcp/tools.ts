import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { McpServer } from "@modelcontextprotocol/server";
import metadata from "../package.json";
import { CircuitSimulator, initSync } from "../engine/pkg/engine.js";
import wasm from "../engine/pkg/engine_bg.wasm";
import type { AuthoringCircuit, Circuit, CircuitValue, CircuitValues, Snapshot } from "../engine/types";
import { createWorkspaceClient, SaveConflict } from "./companion-client";
import { inspectCircuitSchema, replaceWireDriverSchema, showSchema, simulateSchema, testCircuitSchema } from "./schema";

const VIEW_URI = "ui://flipflop/index.html";
const PIN_GUIDE = "Use out on INPUT, CLOCK, and gates, q on DFF, a and b on binary gates, in on NOT and OUTPUT, and d and clk on DFF. Set optional initial values on INPUT and DFF only. Signals are 0, 1, or \"X\".";
const SAVED_CIRCUITS_GUIDE = "Use list_circuits to find the user's saved circuits, then inspect_circuit to read one, test_circuit to test it, and replace_wire_driver to rewire it. ";
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const flatSimulator = (circuit: Circuit) => new CircuitSimulator(JSON.stringify(circuit));

function withSimulator<T>(simulator: CircuitSimulator, run: (simulator: CircuitSimulator) => T): T {
  try {
    return run(simulator);
  } finally {
    simulator.free();
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function simulateTrace<Value extends CircuitValue>(simulator: CircuitSimulator, inputSequence: Record<string, Value>[]) {
  return inputSequence.map((inputs, step) => {
    try {
      const { outputs } = JSON.parse(simulator.update(JSON.stringify(inputs), true)) as Snapshot<Value>;
      return { step, outputs };
    } catch (error) {
      throw new Error(`input_sequence[${step}]: ${errorMessage(error)}`);
    }
  });
}

function checkTestValues(netlist: AuthoringCircuit, input: CircuitValues[], expected: CircuitValues[]) {
  for (const [type, field, sequence] of [["INPUT", "input_sequence", input], ["OUTPUT", "expected_outputs", expected]] as const) {
    const widths = new Map(netlist.components.flatMap((part) =>
      part.type === type ? [[part.id, "width" in part ? part.width : 1] as const] : []));
    for (const [step, values] of sequence.entries()) {
      for (const [id, value] of Object.entries(values)) {
        const width = widths.get(id);
        if (width === undefined) throw new Error(`${field}[${step}]: ${id} is not an ${type}.`);
        const valid = width === 1 ? value === 0 || value === 1 || value === "X"
          : typeof value === "string" && value.length === width && /^[01X]+$/.test(value);
        if (!valid) throw new Error(`${field}[${step}]: ${id} expects a ${width}-bit value.`);
      }
    }
  }
}

function toolError(error: unknown) {
  return { isError: true, content: [{ type: "text" as const, text: errorMessage(error) }] };
}

function jsonResult(data: Record<string, unknown>) {
  return {
    structuredContent: data,
    content: [{ type: "text" as const, text: JSON.stringify(data) }],
  };
}

export function createServer(loadViewHtml: () => Promise<string>, pairingCode?: string): McpServer {
  initSync({ module: wasm });
  const server = new McpServer(
    { name: metadata.name, version: metadata.version },
    { instructions: (pairingCode ? SAVED_CIRCUITS_GUIDE : "") + "Use show_circuit when asked to display an interactive circuit. Use simulate to compute output values for an input sequence." },
  );

  server.registerTool("simulate", {
    title: "Simulate logic circuit",
    description: "Simulate a JSON logic netlist and return OUTPUT values by component ID for each step. Each step applies the supplied INPUT changes, holds omitted inputs, then toggles every CLOCK and samples DFFs on known rising edges. " + PIN_GUIDE,
    inputSchema: simulateSchema,
    annotations: READ_ONLY,
  }, ({ circuit, input_sequence }) => {
    try {
      return jsonResult({ trace: withSimulator(flatSimulator(circuit), (sim) => simulateTrace(sim, input_sequence)) });
    } catch (error) {
      return toolError(error);
    }
  });

  registerAppTool(server, "show_circuit", {
    title: "Show interactive logic circuit",
    description: "Show a JSON logic netlist in chat as an interactive SVG circuit with clickable INPUTs and live signal values. Set initial: 0 on INPUTs if the user should start from a known low state. " + PIN_GUIDE,
    inputSchema: showSchema,
    annotations: READ_ONLY,
    _meta: { ui: { resourceUri: VIEW_URI, visibility: ["model"] } },
  }, ({ circuit }) => {
    try {
      const initial = withSimulator(flatSimulator(circuit), (simulator) => JSON.parse(simulator.snapshot()) as Snapshot);
      const outputs = Object.entries(initial.outputs).map(([id, signal]) => `${id} = ${signal}`);
      const summary = outputs.length ? `Initial outputs: ${outputs.join(", ")}.` : "There are no OUTPUT components.";
      return {
        structuredContent: { circuit, initial },
        content: [{ type: "text" as const, text: `Circuit with ${circuit.components.length} components and ${circuit.wires.length} wires. ${summary}` }],
      };
    } catch (error) {
      return toolError(error);
    }
  });

  registerAppResource(server, "Logic circuit view", VIEW_URI, {}, async () => ({
    contents: [{ uri: VIEW_URI, mimeType: RESOURCE_MIME_TYPE, text: await loadViewHtml() }],
  }));

  if (pairingCode) {
    const workspace = createWorkspaceClient(pairingCode);
    server.registerTool("list_circuits", {
      title: "List saved circuits",
      description: "List circuits in the circuit workspace with their names, stable IDs, and current saved revisions. If any circuit files in the folder could not be used, left_out_files names each one with the reason.",
      annotations: READ_ONLY,
    }, async () => {
      try {
        const [circuits, leftOut] = await Promise.all([workspace.list(), workspace.listLeftOut()]);
        return jsonResult({ circuits, ...(leftOut.length > 0 && { left_out_files: leftOut }) });
      } catch (error) {
        return toolError(error);
      }
    });

    server.registerTool("inspect_circuit", {
      title: "Inspect saved circuit",
      description: "Read a circuit by stable ID from the circuit workspace, including its current saved revision, netlist, and layout.",
      inputSchema: inspectCircuitSchema,
      annotations: READ_ONLY,
    }, async ({ id }) => {
      try {
        const { name, circuit } = await workspace.open(id);
        return jsonResult({ name, circuit });
      } catch (error) {
        return toolError(error);
      }
    });

    server.registerTool("replace_wire_driver", {
      title: "Replace a saved wire's driver",
      description: "Change the source (from) of the existing wire that drives an input pin (to). Use the base_revision from inspect_circuit. Returns the updated saved circuit. On a save conflict, review the current revision before retrying the returned edit.",
      inputSchema: replaceWireDriverSchema,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, async (edit) => {
      const { id, base_revision, from, to } = edit;
      try {
        const { circuit } = await workspace.open(id);
        if (circuit.revision !== base_revision) throw new SaveConflict(circuit.revision);
        const { netlist, positions } = circuit;
        const wireIndex = netlist.wires.findIndex((wire) => wire.to.component === to.component && wire.to.pin === to.pin);
        if (wireIndex === -1) throw new Error(`No wire drives ${to.component}.${to.pin}.`);
        const wires = [...netlist.wires];
        wires[wireIndex] = { from, to };
        const saved = await workspace.update(id, { baseRevision: base_revision, netlist: { ...netlist, wires }, positions });
        return jsonResult({ name: saved.name, circuit: saved.circuit });
      } catch (error) {
        if (error instanceof SaveConflict) {
          return {
            ...jsonResult({
              code: "save_conflict",
              error: error.message,
              current_revision: error.currentRevision,
              rejected_edit: edit,
            }),
            isError: true,
          };
        }
        return toolError(error);
      }
    });

    server.registerTool("test_circuit", {
      title: "Test saved circuit",
      description: "Simulate the current saved revision by circuit ID and compare OUTPUT values after each step. Returns the evaluated revision, any linked dependency revisions, actual and expected values, and zero-based failed steps. Each step applies the input changes and advances the clocks as in simulate. A CLOCK inside a linked circuit follows the wire on its pin instead.",
      inputSchema: testCircuitSchema,
      annotations: READ_ONLY,
    }, async ({ id, input_sequence, expected_outputs }) => {
      try {
        if (input_sequence.length !== expected_outputs.length) {
          throw new Error("Provide one expected_outputs map per input step.");
        }
        const { circuit, definitions } = await workspace.openResolved(id);
        const dependencies = Object.entries(definitions);
        const simulator = circuit.version === 1 ? flatSimulator(circuit.netlist) : CircuitSimulator.from_resolved(JSON.stringify({
          root: circuit.netlist, rootId: circuit.id,
          definitions: Object.fromEntries(dependencies.map(([id, definition]) => [id, definition.netlist])),
        }));
        const failedSteps: number[] = [];
        const actualTrace = withSimulator(simulator, (sim) => {
          checkTestValues(circuit.netlist, input_sequence, expected_outputs);
          return simulateTrace(sim, input_sequence);
        });
        const trace = actualTrace.map(({ step, outputs: actual }) => {
          const expected = expected_outputs[step];
          const passed = Object.entries(expected).every(([output, signal]) => actual[output] === signal);
          if (!passed) failedSteps.push(step);
          return { step, actual, expected, passed };
        });
        return jsonResult({
          id: circuit.id, revision: circuit.revision,
          ...(dependencies.length > 0 && { dependency_revisions: Object.fromEntries(
            dependencies.map(([id, definition]) => [id, definition.revision]),
          ) }),
          passed: failedSteps.length === 0, failed_steps: failedSteps, trace,
        });
      } catch (error) {
        return toolError(error);
      }
    });
  }

  return server;
}
