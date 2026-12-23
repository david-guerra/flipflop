use crate::calls::MOST_STEPS;
use rmcp::model::Tool;
use serde_json::{Value, json};

pub const VIEWER: &str = "ui://flipflop/index.html";
const NETLIST: &str = include_str!("../../engine/circuit.schema.json");
const PIN_GUIDE: &str = "Use out on INPUT, CLOCK, and gates, q on DFF, a and b on binary gates, in on NOT and OUTPUT, and d and clk on DFF. Set optional initial values on INPUT and DFF only. Signals are 0, 1, or \"X\".";

fn input(properties: Value) -> Value {
    let required: Value = properties
        .as_object()
        .into_iter()
        .flat_map(|properties| properties.keys().cloned())
        .collect();
    json!({
        "type": "object",
        "additionalProperties": false,
        "required": required,
        "properties": properties,
    })
}

fn sequence(value: Value, description: &str, netlist: &Value) -> Value {
    let components = &netlist["properties"]["components"];
    json!({
        "type": "array",
        "minItems": 1,
        "maxItems": MOST_STEPS,
        "items": {
            "type": "object",
            "maxProperties": components["maxItems"],
            "propertyNames": { "pattern": components["items"]["properties"]["id"]["pattern"] },
            "additionalProperties": value,
        },
        "description": description,
    })
}

fn saved_pin(end: &str, on_subcircuits: &str, netlist: &Value) -> Value {
    let id = &netlist["properties"]["components"]["items"]["properties"]["id"];
    let pin = &netlist["properties"]["wires"]["items"]["properties"][end]["properties"]["pin"];
    let on_parts = pin["description"].as_str().unwrap_or_default();
    let mut schema = input(json!({ "component": id, "pin": id }));
    schema["description"] = format!("{on_parts} {on_subcircuits}").into();
    schema
}

pub fn list() -> Vec<Tool> {
    let mut netlist: Value = serde_json::from_str(NETLIST).expect("a readable circuit schema");
    netlist
        .as_object_mut()
        .map(|schema| schema.shift_remove("$schema"));
    let read_only = json!({ "readOnlyHint": true, "destructiveHint": false, "idempotentHint": true, "openWorldHint": false });
    let signal = json!({ "enum": [0, 1, "X"] });
    let value = json!({ "anyOf": [signal, { "type": "string", "pattern": "^[01X]{2,8}$" }] });
    let circuit_id = json!({
        "type": "string",
        "format": "uuid",
        "description": "Stable circuit ID from list_circuits.",
    });
    let base_revision = json!({
        "type": "string",
        "format": "uuid",
        "description": "Saved revision reviewed with inspect_circuit.",
    });
    let tools = json!([
        {
            "name": "simulate",
            "title": "Simulate logic circuit",
            "description": format!("Simulate a JSON logic netlist and return OUTPUT values by component ID for each step. Each step applies the supplied INPUT changes, holds omitted inputs, then toggles every CLOCK and samples DFFs on known rising edges. {PIN_GUIDE}"),
            "inputSchema": input(json!({
                "circuit": netlist,
                "input_sequence": sequence(
                    signal,
                    "One INPUT ID to signal map per simulation step. Use {} to advance the clocks without changing inputs.",
                    &netlist,
                ),
            })),
            "annotations": read_only,
        },
        {
            "name": "show_circuit",
            "title": "Show interactive logic circuit",
            "description": format!("Show a JSON logic netlist in chat as an interactive SVG circuit with clickable INPUTs and live signal values. Set initial: 0 on INPUTs if the user should start from a known low state. {PIN_GUIDE}"),
            "inputSchema": input(json!({ "circuit": netlist })),
            "annotations": read_only,
            "_meta": {
                "ui": { "resourceUri": VIEWER, "visibility": ["model"] },
                "ui/resourceUri": VIEWER,
            },
        },
        {
            "name": "list_circuits",
            "title": "List saved circuits",
            "description": "List circuits in the circuit workspace with their names, stable IDs, and current saved revisions. If any circuit files in the folder could not be used, left_out_files names each one with the reason.",
            "inputSchema": { "type": "object", "properties": {} },
            "annotations": read_only,
        },
        {
            "name": "inspect_circuit",
            "title": "Inspect saved circuit",
            "description": "Read a circuit by stable ID from the circuit workspace, including its current saved revision, netlist, and layout.",
            "inputSchema": input(json!({ "id": circuit_id })),
            "annotations": read_only,
        },
        {
            "name": "replace_wire_driver",
            "title": "Replace a saved wire's driver",
            "description": "Change the source (from) of the existing wire that drives an input pin (to). Use the base_revision from inspect_circuit. Returns the updated saved circuit. On a save conflict, review the current revision before retrying the returned edit.",
            "inputSchema": input(json!({
                "id": circuit_id,
                "base_revision": base_revision,
                "from": saved_pin("from", "On a subcircuit, use the referenced circuit's OUTPUT component ID.", &netlist),
                "to": saved_pin("to", "On a subcircuit, use the referenced circuit's INPUT or CLOCK component ID.", &netlist),
            })),
            "annotations": { "readOnlyHint": false, "destructiveHint": true, "idempotentHint": false, "openWorldHint": false },
        },
        {
            "name": "test_circuit",
            "title": "Test saved circuit",
            "description": "Simulate the current saved revision by circuit ID and compare OUTPUT values after each step. Returns the evaluated revision, any linked dependency revisions, actual and expected values, and zero-based failed steps. Each step applies the input changes and advances the clocks as in simulate. A CLOCK inside a linked circuit follows the wire on its pin instead.",
            "inputSchema": input(json!({
                "id": circuit_id,
                "input_sequence": sequence(
                    value.clone(),
                    "One INPUT value map per step. Use 0, 1, or X for a single bit and a string such as 10X0 for a four-bit input.",
                    &netlist,
                ),
                "expected_outputs": sequence(
                    value,
                    "One expected OUTPUT value map per step, using the same single-bit or bus values as inputs. Omit an OUTPUT to skip it.",
                    &netlist,
                ),
            })),
            "annotations": read_only,
        },
    ]);
    serde_json::from_value(tools).expect("readable tool descriptions")
}
