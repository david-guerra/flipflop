use crate::Agent;
use serde_json::{Value, json};
use std::fs::{self, File};
use std::path::PathBuf;
use std::time::Duration;
use std::{env, process, thread};

const ID: &str = "11111111-1111-4111-8111-111111111111";

struct Folder(PathBuf);

impl Folder {
    fn new(name: &str) -> Self {
        let path = env::temp_dir().join(format!("flipflop-mcp-{name}-{}", process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn write(&self, circuit: &Value) {
        fs::write(self.0.join("circuit.json"), circuit.to_string()).unwrap();
    }

    fn read(&self) -> Value {
        serde_json::from_slice(&fs::read(self.0.join("circuit.json")).unwrap()).unwrap()
    }
}

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn call(folder: Option<&Folder>, tool: &str, arguments: &Value) -> Value {
    let agent = Agent {
        viewer: "",
        folder: || folder.map(|folder| folder.0.clone()),
    };
    serde_json::to_value(agent.call(tool, arguments).unwrap()).unwrap()
}

fn refusal(folder: Option<&Folder>, tool: &str, arguments: &Value) -> String {
    let answer = call(folder, tool, arguments);
    assert_eq!(answer["isError"], true, "{answer}");
    answer["content"][0]["text"].as_str().unwrap().to_owned()
}

fn wire(source: &str, target: &str) -> Value {
    json!({
        "from": { "component": source, "pin": "out" },
        "to": { "component": target, "pin": "in" },
    })
}

fn netlist() -> Value {
    json!({
        "components": [
            { "id": "A", "type": "INPUT", "initial": 0 },
            { "id": "B", "type": "INPUT", "initial": 0 },
            { "id": "Q", "type": "OUTPUT" },
        ],
        "wires": [wire("A", "Q")],
    })
}

fn saved(revision: char) -> Value {
    json!({
        "version": 1,
        "id": ID,
        "revision": ID.replace('1', &revision.to_string()),
        "netlist": netlist(),
        "positions": { "A": { "x": 0, "y": 0 }, "B": { "x": 0, "y": 96 }, "Q": { "x": 192, "y": 0 } },
    })
}

#[test]
fn a_refused_call_says_what_is_wrong_and_where() {
    let changed = |path: &str, value: Value| {
        let mut call = json!({ "circuit": netlist(), "input_sequence": [{}, { "A": 1 }] });
        *call.pointer_mut(path).unwrap() = value;
        call
    };
    for (arguments, problem) in [
        (json!({}), "Invalid input: missing field `circuit`"),
        (
            changed("/circuit/components/0/type", json!("LAMP")),
            "Invalid input at circuit.components[0].type: unknown variant `LAMP`, expected one of `INPUT`",
        ),
        (
            changed("/circuit/components/1/initial", json!(5)),
            "Invalid input at circuit.components[1].initial: expected signal 0, 1, or \"X\"",
        ),
        (
            changed("/circuit/wires/0/from", json!({ "component": "A" })),
            "Invalid input at circuit.wires[0].from: missing field `pin`",
        ),
        (
            changed("/input_sequence/1/A", json!(2)),
            "Invalid input at input_sequence[1].A: expected 0, 1, \"X\", or a string of bits such as \"10X0\"",
        ),
        (
            changed("/input_sequence/1/A", json!("01")),
            "input_sequence[1]: INPUT \"A\": expected a 1-bit value",
        ),
    ] {
        let said = refusal(None, "simulate", &arguments);
        assert!(said.starts_with(problem), "{said}");
    }
}

#[test]
fn a_run_has_1_to_512_steps() {
    let folder = Folder::new("steps");
    folder.write(&saved('2'));
    let steps = |count: usize| vec![json!({}); count];
    let simulation = |count| json!({ "circuit": netlist(), "input_sequence": steps(count) });
    let test = |count| json!({ "id": ID, "input_sequence": steps(count), "expected_outputs": steps(count) });
    for count in [0, 513] {
        for (tool, arguments) in [
            ("simulate", simulation(count)),
            ("test_circuit", test(count)),
        ] {
            assert_eq!(
                refusal(Some(&folder), tool, &arguments),
                "input_sequence needs 1–512 steps."
            );
        }
    }
    let longest = call(None, "simulate", &simulation(512));
    let trace = longest["structuredContent"]["trace"].as_array().unwrap();
    assert_eq!(trace.len(), 512);
}

#[test]
fn an_edit_that_another_program_overtakes_is_a_save_conflict() {
    let folder = Folder::new("overtaken");
    folder.write(&saved('2'));
    let newer = saved('3');
    let mut edit = wire("B", "Q");
    edit["id"] = json!(ID);
    edit["base_revision"] = saved('2')["revision"].take();

    let other_program = File::open(&folder.0).unwrap();
    other_program.lock().unwrap();
    let answer = thread::scope(|scope| {
        let waiting = scope.spawn(|| call(Some(&folder), "replace_wire_driver", &edit));
        thread::sleep(Duration::from_millis(300));
        assert!(
            !waiting.is_finished(),
            "the edit waits for the other program"
        );
        folder.write(&newer);
        drop(other_program);
        waiting.join().unwrap()
    });

    assert_eq!(answer["isError"], true);
    assert_eq!(
        answer["structuredContent"],
        json!({
            "code": "save_conflict",
            "error": "Save conflict. Inspect the current saved revision before retrying the edit.",
            "current_revision": newer["revision"],
            "rejected_edit": edit,
        })
    );
    assert_eq!(folder.read(), newer);
}
