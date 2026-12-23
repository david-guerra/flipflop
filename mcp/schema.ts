import { fromJsonSchema } from "@modelcontextprotocol/server";
import netlist from "../engine/circuit.schema.json";
import type { AuthoringWire, Circuit, CircuitValues, Signals } from "../engine/types";

const circuit = {
  title: netlist.title,
  type: "object",
  additionalProperties: netlist.additionalProperties,
  required: netlist.required,
  properties: netlist.properties,
};

export const showSchema = fromJsonSchema<{ circuit: Circuit }>({
  type: "object",
  additionalProperties: false,
  required: ["circuit"],
  properties: { circuit },
});

const circuitId = {
  type: "string",
  format: "uuid",
  description: "Stable circuit ID from list_circuits.",
};

export const inspectCircuitSchema = fromJsonSchema<{ id: string }>({
  type: "object",
  additionalProperties: false,
  required: ["id"],
  properties: { id: circuitId },
});

const componentId = netlist.properties.components.items.properties.id;
const primitivePins = netlist.properties.wires.items.properties;
const savedPin = {
  type: "object",
  additionalProperties: false,
  required: ["component", "pin"],
  properties: { component: componentId, pin: componentId },
};

export const replaceWireDriverSchema = fromJsonSchema<AuthoringWire & { id: string; base_revision: string }>({
  type: "object",
  additionalProperties: false,
  required: ["id", "base_revision", "from", "to"],
  properties: {
    id: circuitId,
    base_revision: {
      type: "string",
      format: "uuid",
      description: "Saved revision reviewed with inspect_circuit.",
    },
    from: {
      ...savedPin,
      description: `${primitivePins.from.properties.pin.description} On a subcircuit, use the referenced circuit's OUTPUT component ID.`,
    },
    to: {
      ...savedPin,
      description: `${primitivePins.to.properties.pin.description} On a subcircuit, use the referenced circuit's INPUT or CLOCK component ID.`,
    },
  },
});

const signalSequence = {
  type: "array",
  minItems: 1,
  maxItems: 512,
  items: {
    type: "object",
    maxProperties: netlist.properties.components.maxItems,
    propertyNames: { pattern: "^[A-Za-z][A-Za-z0-9_-]{0,31}$" },
    additionalProperties: { enum: [0, 1, "X"] },
  },
};

const inputSequence = {
  ...signalSequence,
  description: "One INPUT ID to signal map per simulation step. Use {} to advance the clocks without changing inputs.",
};

export const simulateSchema = fromJsonSchema<{ circuit: Circuit; input_sequence: Signals[] }>({
  type: "object",
  additionalProperties: false,
  required: ["circuit", "input_sequence"],
  properties: { circuit, input_sequence: inputSequence },
});

const savedValueSequence = {
  ...signalSequence,
  items: {
    ...signalSequence.items,
    additionalProperties: {
      anyOf: [signalSequence.items.additionalProperties, { type: "string", pattern: "^[01X]{2,8}$" }],
    },
  },
};

export const testCircuitSchema = fromJsonSchema<{ id: string; input_sequence: CircuitValues[]; expected_outputs: CircuitValues[] }>({
  type: "object",
  additionalProperties: false,
  required: ["id", "input_sequence", "expected_outputs"],
  properties: {
    id: circuitId,
    input_sequence: {
      ...savedValueSequence,
      description: "One INPUT value map per step. Use 0, 1, or X for a single bit and a string such as 10X0 for a four-bit input.",
    },
    expected_outputs: {
      ...savedValueSequence,
      description: "One expected OUTPUT value map per step, using the same single-bit or bus values as inputs. Omit an OUTPUT to skip it.",
    },
  },
});
