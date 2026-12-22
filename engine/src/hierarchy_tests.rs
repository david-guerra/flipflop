use crate::{Signal, Simulator};
use serde_json::{json, Value};

fn placement(id: &str, circuit_id: &str) -> Value {
    json!({"id": id, "type": "SUBCIRCUIT", "circuitId": circuit_id})
}

fn wire(source: &str, output: &str, target: &str, input: &str) -> Value {
    json!({"from": {"component": source, "pin": output}, "to": {"component": target, "pin": input}})
}

fn simulate(root: Value, definitions: Value, root_id: Option<&str>) -> Result<Simulator, String> {
    let mut resolved = json!({"root": root, "definitions": definitions});
    if let Some(id) = root_id {
        resolved["rootId"] = json!(id);
    }
    Simulator::from_resolved(serde_json::from_value(resolved).unwrap())
}

fn pass_through() -> Value {
    json!({
        "components": [
            {"id": "out", "type": "INPUT", "initial": 0},
            {"id": "in", "type": "OUTPUT"},
            {"id": "spare", "type": "OUTPUT"}
        ],
        "wires": [wire("out", "out", "in", "in")]
    })
}

#[test]
fn nested_named_pins_project_distinct_signals_and_unwired_pins_read_unknown() {
    let wrapper = json!({
        "components": [
            {"id": "data", "type": "INPUT", "initial": 0},
            {"id": "other", "type": "INPUT", "initial": 0},
            placement("first", "pass"),
            placement("second", "pass"),
            {"id": "value", "type": "OUTPUT"},
            {"id": "unwired", "type": "OUTPUT"},
            {"id": "spare", "type": "OUTPUT"},
            {"id": "independent", "type": "OUTPUT"}
        ],
        "wires": [
            wire("data", "out", "first", "out"),
            wire("first", "in", "value", "in"),
            wire("second", "in", "unwired", "in"),
            wire("first", "spare", "spare", "in"),
            wire("other", "out", "independent", "in")
        ]
    });
    let root = json!({
        "components": [
            {"id": "input", "type": "INPUT", "initial": 1},
            {"id": "zero", "type": "INPUT", "initial": 0},
            placement("nested", "wrapper"),
            {"id": "output", "type": "OUTPUT"}
        ],
        "wires": [
            wire("input", "out", "nested", "data"),
            wire("zero", "out", "nested", "other"),
            wire("nested", "value", "output", "in")
        ]
    });
    let mut sim = simulate(
        root,
        json!({"wrapper": wrapper, "pass": pass_through()}),
        None,
    )
    .unwrap();
    let snapshot = sim.snapshot();
    assert_eq!(snapshot.outputs["output"], Signal::One);
    assert_eq!(snapshot.pin_signals["nested.independent"], Signal::Zero);
    assert_eq!(snapshot.pin_signals["nested.unwired"], Signal::Unknown);
    assert_eq!(snapshot.pin_signals["nested.spare"], Signal::Unknown);
    assert!(!snapshot.signals.contains_key("nested/first/in"));
    assert_eq!(snapshot.pin_signals.len(), 4);
    let inputs = [("input".to_owned(), Signal::Zero)].into();
    assert_eq!(
        sim.update(&inputs, false).unwrap().outputs["output"],
        Signal::Zero
    );
}

#[test]
fn rejects_recursive_and_stateful_references() {
    let root = json!({"components": [placement("part", "child")], "wires": []});
    let indirect = json!({"components": [placement("part", "root")], "wires": []});
    for (definitions, root_id) in [(json!({}), "child"), (json!({"child": indirect}), "root")] {
        assert!(simulate(root.clone(), definitions, Some(root_id))
            .err()
            .unwrap()
            .contains("recursive"));
    }
    for kind in ["CLOCK", "DFF"] {
        let definitions = json!({
            "child": {"components": [{"id": "state", "type": kind}], "wires": []}
        });
        let error = simulate(root.clone(), definitions, None).err().unwrap();
        assert!(
            error.contains("combinational") && error.contains("part/state"),
            "{error}"
        );
    }
}

#[test]
fn rejects_feedback_through_a_pass_through_and_duplicate_drivers() {
    let mut root = json!({
        "components": [placement("part", "pass"), {"id": "data", "type": "INPUT"}],
        "wires": [wire("part", "in", "part", "out")]
    });
    let definitions = json!({"pass": pass_through()});
    let error = simulate(root.clone(), definitions.clone(), None)
        .err()
        .unwrap();
    assert!(
        error.contains("combinational cycle") && error.contains("part/"),
        "{error}"
    );
    root["wires"]
        .as_array_mut()
        .unwrap()
        .push(wire("data", "out", "part", "out"));
    let error = simulate(root, definitions, None).err().unwrap();
    assert!(error.contains("multiple drivers for part.out"), "{error}");
}

#[test]
fn bounds_expansion_of_repeated_placements_by_components_and_wires() {
    let mut wide = json!({"components": [], "wires": []});
    wide["components"] = json!((0..128)
        .map(|i| json!({"id": format!("in{i}"), "type": "INPUT"}))
        .collect::<Vec<_>>());
    let mut wired = json!({"components": [{"id": "a", "type": "INPUT"}], "wires": []});
    for i in 0..110 {
        let id = format!("g{i}");
        wired["components"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": id, "type": "AND"}));
        for pin in ["a", "b"] {
            wired["wires"]
                .as_array_mut()
                .unwrap()
                .push(wire("a", "out", &id, pin));
        }
    }
    for (leaf, count, limit) in [(wide, 8, "1,024 components"), (wired, 10, "2,048 wires")] {
        let root = json!({
            "components": (0..count).map(|i| placement(&format!("p{i}"), "leaf")).collect::<Vec<_>>(),
            "wires": []
        });
        let error = simulate(root, json!({"leaf": leaf}), None).err().unwrap();
        assert!(error.contains(limit), "{error}");
    }
}

#[test]
fn deeply_nested_placements_use_the_same_expansion_limit() {
    let root = json!({"components": [placement("p", "c1")], "wires": []});
    let mut definitions = serde_json::Map::new();
    for depth in 1..1023 {
        definitions.insert(
            format!("c{depth}"),
            json!({
                "components": [placement("p", &format!("c{}", depth + 1))], "wires": []
            }),
        );
    }
    definitions.insert(
        "c1023".into(),
        json!({"components": [{"id": "a", "type": "INPUT"}], "wires": []}),
    );
    assert!(simulate(root.clone(), Value::Object(definitions.clone()), None).is_ok());
    definitions.get_mut("c1023").unwrap()["components"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id": "b", "type": "INPUT"}));
    let error = simulate(root, Value::Object(definitions), None)
        .err()
        .unwrap();
    assert!(error.contains("1,024 components"), "{error}");
}

#[test]
fn direct_bus_preserves_bit_order_and_unknowns() {
    let sheet = json!({
        "components": [
            {"id":"a", "type":"INPUT", "width":4, "initial":"10X0"},
            {"id":"result", "type":"OUTPUT", "width":4}
        ],
        "wires": [wire("a", "out", "result", "in")]
    });
    let sim = Simulator::from_resolved(
        serde_json::from_value(json!({
            "root": sheet, "definitions": {}
        }))
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        serde_json::to_value(sim.snapshot_values().outputs).unwrap(),
        json!({"result":"10X0"})
    );
}

#[test]
fn invalid_bus_update_is_atomic() {
    let mut sim = Simulator::from_resolved(
        serde_json::from_value(json!({
            "root": { "components": [
                {"id":"a", "type":"INPUT", "width":4, "initial":"0000"},
                {"id":"b", "type":"INPUT", "initial":0},
                {"id":"clk", "type":"CLOCK"},
                {"id":"result", "type":"OUTPUT", "width":4}
            ], "wires":[wire("a", "out", "result", "in")] }, "definitions": {}
        }))
        .unwrap(),
    )
    .unwrap();
    let update = |values| serde_json::from_value(values).unwrap();
    assert!(sim
        .update_values(&update(json!({"a":"101", "b":1})), true)
        .unwrap_err()
        .contains("4-bit"));
    assert_eq!(
        serde_json::to_value(sim.snapshot_values().signals).unwrap(),
        json!({"a":"0000", "b":0, "clk":0, "result":"0000"})
    );
    assert_eq!(
        serde_json::to_value(
            sim.update_values(&update(json!({"a":"0111", "b":1})), true)
                .unwrap()
                .outputs
        )
        .unwrap(),
        json!({"result":"0111"})
    );
}

#[test]
fn split_join_maps_low_bit_to_bit0_and_keeps_unknowns_per_bit() {
    let mut wires = vec![
        wire("source", "out", "split", "in"),
        wire("join", "out", "result", "in"),
    ];
    for (from, to) in [("bit0", "bit3"), ("bit1", "bit1"), ("bit2", "bit2")] {
        wires.push(wire("split", from, "join", to));
    }
    let sim = Simulator::from_resolved(
        serde_json::from_value(json!({
            "root": { "components": [
                {"id":"source", "type":"INPUT", "width":4, "initial":"0001"},
                {"id":"split", "type":"SPLIT", "width":4}, {"id":"join", "type":"JOIN", "width":4},
                {"id":"result", "type":"OUTPUT", "width":4}
            ], "wires": wires }, "definitions": {}
        }))
        .unwrap(),
    )
    .unwrap();
    let snapshot = sim.snapshot_values();
    assert_eq!(
        serde_json::to_value(snapshot.outputs).unwrap(),
        json!({"result":"100X"})
    );
    assert_eq!(
        serde_json::to_value(snapshot.pin_signals).unwrap(),
        json!({
            "join.out":"100X", "split.bit0":1, "split.bit1":0, "split.bit2":0, "split.bit3":0
        })
    );
}

#[test]
fn detects_cycle_on_a_single_lane_across_a_placement() {
    let hierarchy = |lane: &str| {
        json!({
            "root": {"components":[
                {"id":"child", "type":"SUBCIRCUIT", "circuitId":"buffer"},
                {"id":"split", "type":"SPLIT", "width":2}, {"id":"join", "type":"JOIN", "width":2}
            ], "wires":[wire("child", "o", "split", "in"), wire("split", "bit0", "join", lane), wire("join", "out", "child", "i")]},
            "definitions":{"buffer": {"components":[
                {"id":"i", "type":"INPUT", "width":2, "initial":"00"}, {"id":"o", "type":"OUTPUT", "width":2}
            ], "wires":[wire("i", "out", "o", "in")]}}
        })
    };
    let compile = |value| Simulator::from_resolved(serde_json::from_value(value).unwrap());
    let acyclic = compile(hierarchy("bit1")).unwrap();
    assert_eq!(
        serde_json::to_value(acyclic.snapshot_values().pin_signals["child.o"].clone()).unwrap(),
        "XX"
    );
    assert!(compile(hierarchy("bit0"))
        .err()
        .unwrap()
        .contains("combinational cycle"));
}

#[test]
fn repeated_bus_placements_count_every_signal_slot() {
    let components: Vec<_> = (0..64)
        .map(|id| json!({"id":format!("p{id}"), "type":"SUBCIRCUIT", "circuitId":"wide"}))
        .collect();
    let child: Vec<_> = (0..9)
        .map(|id| json!({"id":format!("i{id}"), "type":"INPUT", "width":8}))
        .collect();
    let hierarchy = serde_json::from_value(json!({
        "root":{"components":components,"wires":[]},
        "definitions":{"wide":{"components":child,"wires":[]}}
    }))
    .unwrap();
    assert!(Simulator::from_resolved(hierarchy)
        .err()
        .unwrap()
        .contains("4,096 signal slots"));
}

#[test]
fn connects_supported_bus_widths_and_rejects_larger_ones() {
    let compile = |width: usize, initial: &str| {
        Simulator::from_resolved(
            serde_json::from_value(json!({
                "root": {"components":[
                    {"id":"a", "type":"INPUT", "width":width, "initial":initial},
                    {"id":"one", "type":"OUTPUT", "width":width},
                    {"id":"two", "type":"OUTPUT", "width":width}
                ], "wires":[wire("a", "out", "one", "in"), wire("a", "out", "two", "in")]},
                "definitions":{}
            }))
            .unwrap(),
        )
    };
    for (width, word) in [(2, "01"), (8, "0101XX10")] {
        let output = compile(width, word).unwrap().snapshot_values().outputs;
        assert_eq!(
            serde_json::to_value(output).unwrap(),
            json!({"one":word,"two":word})
        );
    }
    assert!(compile(9, "000000001")
        .err()
        .unwrap()
        .contains("bus width must be 2 through 8 bits"));
}
