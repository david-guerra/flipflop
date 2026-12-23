use flipflop_storage::{Contents, Refusal, Request, Workspace};
use logic_circuit_engine::{CircuitValue, Netlist, Simulator, Snapshot};
use rmcp::model::{CallToolResult, ContentBlock};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

pub const MOST_STEPS: usize = 512;

pub type Answer = Result<CallToolResult, Refusal>;
type Values = BTreeMap<String, CircuitValue>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Simulation {
    circuit: Netlist,
    input_sequence: Vec<Values>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Display {
    circuit: Netlist,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Inspection {
    id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Pin {
    component: String,
    pin: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WireEdit {
    id: String,
    base_revision: String,
    from: Pin,
    to: Pin,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CircuitTest {
    id: String,
    input_sequence: Vec<Values>,
    expected_outputs: Vec<Values>,
}

fn read<T: DeserializeOwned>(arguments: &Value) -> Result<T, String> {
    serde_path_to_error::deserialize(arguments).map_err(|error| match error.path().to_string() {
        path if path == "." => format!("Invalid input: {}", error.inner()),
        path => format!("Invalid input at {path}: {}", error.inner()),
    })
}

fn run(
    mut simulator: Simulator,
    input_sequence: &[Values],
) -> Result<Vec<Snapshot<CircuitValue>>, String> {
    if !(1..=MOST_STEPS).contains(&input_sequence.len()) {
        return Err(format!("input_sequence needs 1–{MOST_STEPS} steps."));
    }
    input_sequence
        .iter()
        .enumerate()
        .map(|(step, inputs)| {
            simulator
                .update_values(inputs, true)
                .map_err(|error| format!("input_sequence[{step}]: {error}"))
        })
        .collect()
}

pub fn simulate(arguments: &Value) -> Answer {
    let Simulation {
        circuit,
        input_sequence,
    } = read(arguments)?;
    let trace: Value = run(Simulator::new(circuit)?, &input_sequence)?
        .iter()
        .enumerate()
        .map(|(step, now)| json!({ "step": step, "outputs": now.outputs }))
        .collect();
    Ok(CallToolResult::structured(json!({ "trace": trace })))
}

pub fn show_circuit(arguments: &Value) -> Answer {
    let Display { circuit } = read(arguments)?;
    let initial = Simulator::new(circuit)?.snapshot_values();
    let outputs: Vec<_> = initial
        .outputs
        .iter()
        .map(|(id, value)| format!("{id} = {}", json!(value).to_string().trim_matches('"')))
        .collect();
    let summary = if outputs.is_empty() {
        "There are no OUTPUT components.".to_owned()
    } else {
        format!("Initial outputs: {}.", outputs.join(", "))
    };
    let circuit = &arguments["circuit"];
    let count = |part: &str| circuit[part].as_array().map_or(0, Vec::len);
    let text = format!(
        "Circuit with {} components and {} wires. {summary}",
        count("components"),
        count("wires"),
    );
    let mut shown = CallToolResult::success(vec![ContentBlock::text(text)]);
    shown.structured_content = Some(json!({ "circuit": circuit, "initial": initial }));
    Ok(shown)
}

pub fn list_circuits(workspace: &Workspace, _: &Value) -> Answer {
    let mut answer = json!({ "circuits": workspace.answer(Request::List { root_id: None })? });
    let left_out = workspace.answer(Request::ListLeftOut)?;
    if left_out != json!([]) {
        answer["left_out_files"] = left_out;
    }
    Ok(CallToolResult::structured(answer))
}

pub fn inspect_circuit(workspace: &Workspace, arguments: &Value) -> Answer {
    let Inspection { id } = read(arguments)?;
    let saved = workspace.answer(Request::Read { id })?;
    Ok(CallToolResult::structured(saved))
}

pub fn replace_wire_driver(workspace: &Workspace, arguments: &Value) -> Answer {
    let WireEdit {
        id,
        base_revision,
        from,
        to,
    } = read(arguments)?;
    let conflict = |current_revision: &str| {
        CallToolResult::structured_error(json!({
            "code": "save_conflict",
            "error": "Save conflict. Inspect the current saved revision before retrying the edit.",
            "current_revision": current_revision,
            "rejected_edit": arguments,
        }))
    };
    let mut circuit = workspace.answer(Request::Read { id: id.clone() })?["circuit"].take();
    if let Some(current) = circuit["revision"]
        .as_str()
        .filter(|current| *current != base_revision)
    {
        return Ok(conflict(current));
    }
    let wire = circuit["netlist"]["wires"]
        .as_array_mut()
        .into_iter()
        .flatten()
        .find(|wire| wire["to"] == json!(to))
        .ok_or_else(|| format!("No wire drives {}.{}.", to.component, to.pin))?;
    wire["from"] = json!(from);
    let contents: Contents = serde_json::from_value(circuit).map_err(|error| error.to_string())?;
    let update = Request::Update {
        id,
        base_revision,
        contents,
    };
    match workspace.answer(update) {
        Err(Refusal {
            current_revision: Some(current),
            ..
        }) => Ok(conflict(&current)),
        saved => Ok(CallToolResult::structured(saved?)),
    }
}

fn check_expected(step: usize, expected: &Values, actual: &Values) -> Result<bool, String> {
    let mut passed = true;
    for (id, value) in expected {
        let Some(output) = actual.get(id) else {
            return Err(format!("expected_outputs[{step}]: {id} is not an OUTPUT."));
        };
        value
            .bits(output.width())
            .map_err(|error| format!("expected_outputs[{step}]: OUTPUT {id:?}: {error}"))?;
        passed &= value == output;
    }
    Ok(passed)
}

pub fn test_circuit(workspace: &Workspace, arguments: &Value) -> Answer {
    let CircuitTest {
        id,
        input_sequence,
        expected_outputs,
    } = read(arguments)?;
    if input_sequence.len() != expected_outputs.len() {
        return Err("Provide one expected_outputs map per input step.".into());
    }
    let mut saved = workspace.answer(Request::OpenResolved { id })?;
    let circuit = saved["circuit"].take();
    let mut revisions = Map::new();
    let mut netlists = Map::new();
    for (id, definition) in saved["definitions"].as_object_mut().into_iter().flatten() {
        revisions.insert(id.clone(), definition["revision"].take());
        netlists.insert(id.clone(), definition["netlist"].take());
    }
    let hierarchy = serde_json::from_value(json!({
        "root": circuit["netlist"],
        "rootId": circuit["id"],
        "definitions": netlists,
    }))
    .map_err(|error| error.to_string())?;
    let steps = run(Simulator::from_resolved(hierarchy)?, &input_sequence)?;
    let mut trace = Vec::new();
    let mut failed_steps = Vec::new();
    for (step, (now, expected)) in steps.iter().zip(&expected_outputs).enumerate() {
        let passed = check_expected(step, expected, &now.outputs)?;
        if !passed {
            failed_steps.push(step);
        }
        trace.push(json!({
            "step": step, "actual": now.outputs, "expected": expected, "passed": passed,
        }));
    }
    let mut answer = json!({
        "id": circuit["id"],
        "revision": circuit["revision"],
        "passed": failed_steps.is_empty(),
        "failed_steps": failed_steps,
        "trace": trace,
    });
    if !revisions.is_empty() {
        answer["dependency_revisions"] = revisions.into();
    }
    Ok(CallToolResult::structured(answer))
}
