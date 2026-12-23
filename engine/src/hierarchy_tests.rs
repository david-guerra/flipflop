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
fn rejects_recursive_references() {
    let root = json!({"components": [placement("part", "child")], "wires": []});
    let indirect = json!({"components": [placement("part", "root")], "wires": []});
    for (definitions, root_id) in [(json!({}), "child"), (json!({"child": indirect}), "root")] {
        assert!(simulate(root.clone(), definitions, Some(root_id))
            .err()
            .unwrap()
            .contains("recursive"));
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
    let mut register = json!({
        "components": [{"id": "d", "type": "INPUT"}, {"id": "clock", "type": "CLOCK"}], "wires": []
    });
    for i in 0..60 {
        let id = format!("bit{i}");
        register["components"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": id, "type": "DFF", "initial": 0}));
        register["wires"]
            .as_array_mut()
            .unwrap()
            .extend([wire("d", "out", &id, "d"), wire("clock", "out", &id, "clk")]);
    }
    for (leaf, count, limit) in [
        (wide, 8, "1,024 components"),
        (wired, 10, "2,048 wires"),
        (register, 17, "1,024 components"),
    ] {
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

type Pin = (String, &'static str);

fn pin(id: &str, name: &'static str) -> Pin {
    (id.to_owned(), name)
}

#[derive(Default)]
struct FlatSheet {
    components: Vec<Value>,
    wires: Vec<Value>,
}

impl FlatSheet {
    fn part(&mut self, id: &str, kind: &str, inputs: &[(&str, &Pin)]) -> Pin {
        let mut part = json!({"id": id, "type": kind});
        if kind == "DFF" {
            part["initial"] = json!(0);
        }
        self.components.push(part);
        for (input, (source, output)) in inputs {
            self.wires.push(wire(source, output, id, input));
        }
        pin(id, if kind == "DFF" { "q" } else { "out" })
    }

    fn cell(&mut self, path: &str, t: &Pin, keep: &Pin, clock: &Pin) -> [Pin; 2] {
        let bit = pin(&format!("{path}_bit"), "q");
        let flip = self.part(&format!("{path}_flip"), "XOR", &[("a", t), ("b", &bit)]);
        let next = self.part(&format!("{path}_next"), "AND", &[("a", &flip), ("b", keep)]);
        self.part(&bit.0, "DFF", &[("d", &next), ("clk", clock)]);
        let any = self.part(&format!("{path}_any"), "OR", &[("a", t), ("b", &bit)]);
        [bit, any]
    }

    fn pair(&mut self, path: &str, t: &Pin, keep: &Pin, clock: &Pin) -> [Pin; 3] {
        let [low, any] = self.cell(&format!("{path}_low"), t, keep, clock);
        let gate = format!("{path}_ripple");
        let ripple = self.part(&gate, "NAND", &[("a", &low), ("b", clock)]);
        let [high, last] = self.cell(&format!("{path}_high"), &any, keep, &ripple);
        [low, high, last]
    }
}

fn nested_pairs() -> (Value, Value) {
    let cell = json!({
        "components": [
            {"id": "clock", "type": "CLOCK"}, {"id": "t", "type": "INPUT"}, {"id": "keep", "type": "INPUT"},
            {"id": "flip", "type": "XOR"}, {"id": "next", "type": "AND"}, {"id": "or", "type": "OR"},
            {"id": "bit", "type": "DFF", "initial": 0},
            {"id": "q", "type": "OUTPUT"}, {"id": "any", "type": "OUTPUT"}
        ],
        "wires": [
            wire("t", "out", "flip", "a"), wire("bit", "q", "flip", "b"),
            wire("flip", "out", "next", "a"), wire("keep", "out", "next", "b"),
            wire("next", "out", "bit", "d"), wire("clock", "out", "bit", "clk"),
            wire("t", "out", "or", "a"), wire("bit", "q", "or", "b"),
            wire("bit", "q", "q", "in"), wire("or", "out", "any", "in")
        ]
    });
    let pair = json!({
        "components": [
            {"id": "t", "type": "INPUT"}, {"id": "keep", "type": "INPUT"}, {"id": "clock", "type": "CLOCK"},
            placement("low", "cell"), {"id": "ripple", "type": "NAND"}, placement("high", "cell"),
            {"id": "q0", "type": "OUTPUT"}, {"id": "q1", "type": "OUTPUT"}, {"id": "any", "type": "OUTPUT"}
        ],
        "wires": [
            wire("t", "out", "low", "t"), wire("keep", "out", "low", "keep"), wire("clock", "out", "low", "clock"),
            wire("low", "q", "ripple", "a"), wire("clock", "out", "ripple", "b"),
            wire("low", "any", "high", "t"), wire("keep", "out", "high", "keep"), wire("ripple", "out", "high", "clock"),
            wire("low", "q", "q0", "in"), wire("high", "q", "q1", "in"), wire("high", "any", "any", "in")
        ]
    });
    let root = json!({
        "components": [
            {"id": "t", "type": "INPUT", "initial": 0}, {"id": "keep", "type": "INPUT", "initial": 1},
            {"id": "pulse", "type": "INPUT", "initial": 0}, {"id": "main", "type": "CLOCK"},
            {"id": "mixed", "type": "XOR"}, placement("first", "pair"), placement("second", "pair"),
            {"id": "a", "type": "OUTPUT"}, {"id": "b", "type": "OUTPUT"},
            {"id": "c", "type": "OUTPUT"}, {"id": "d", "type": "OUTPUT"}, {"id": "e", "type": "OUTPUT"}
        ],
        "wires": [
            wire("t", "out", "first", "t"), wire("keep", "out", "first", "keep"), wire("main", "out", "first", "clock"),
            wire("main", "out", "mixed", "a"), wire("pulse", "out", "mixed", "b"),
            wire("first", "any", "second", "t"), wire("keep", "out", "second", "keep"), wire("mixed", "out", "second", "clock"),
            wire("first", "q0", "a", "in"), wire("first", "q1", "b", "in"),
            wire("second", "q0", "c", "in"), wire("second", "q1", "d", "in"), wire("second", "any", "e", "in")
        ]
    });
    (root, json!({"cell": cell, "pair": pair}))
}

fn flat_pairs() -> Value {
    let mut sheet = FlatSheet::default();
    let [t, keep, pulse] = ["t", "keep", "pulse"].map(|id| sheet.part(id, "INPUT", &[]));
    let main = sheet.part("main", "CLOCK", &[]);
    let mixed = sheet.part("mixed", "XOR", &[("a", &main), ("b", &pulse)]);
    let [a, b, any] = sheet.pair("first", &t, &keep, &main);
    let [c, d, e] = sheet.pair("second", &any, &keep, &mixed);
    for (id, source) in [("a", &a), ("b", &b), ("c", &c), ("d", &d), ("e", &e)] {
        sheet.part(id, "OUTPUT", &[("in", source)]);
    }
    for (index, initial) in [0, 1, 0].into_iter().enumerate() {
        sheet.components[index]["initial"] = json!(initial);
    }
    json!({"components": sheet.components, "wires": sheet.wires})
}

#[test]
fn nested_flip_flops_match_the_same_circuit_drawn_flat_over_random_inputs() {
    let (root, definitions) = nested_pairs();
    let mut nested = simulate(root, definitions, None).unwrap();
    let mut flat = Simulator::new(serde_json::from_value(flat_pairs()).unwrap()).unwrap();
    let mut seed: u32 = 20_261_223;
    let mut random = |below: u32| {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed % below
    };
    let mut seen = std::collections::BTreeSet::new();
    for step in 0..5_000 {
        let mut inputs = std::collections::BTreeMap::new();
        for id in ["t", "keep", "pulse"] {
            let level =
                [Signal::Zero, Signal::One, Signal::One, Signal::Unknown][random(4) as usize];
            if random(3) == 0 {
                inputs.insert(id.to_owned(), level);
            }
        }
        let advance = random(4) > 0;
        let actual = nested.update(&inputs, advance).unwrap();
        let expected = flat.update(&inputs, advance).unwrap();
        assert_eq!(actual.outputs, expected.outputs, "step {step}, {inputs:?}");
        assert_eq!(actual.stored.len(), 4);
        for (path, bit) in &actual.stored {
            assert_eq!(
                *bit,
                expected.signals[&path.replace('/', "_")],
                "{path} at step {step}"
            );
            seen.insert(format!("{path} {bit:?}"));
        }
    }
    assert_eq!(
        seen.len(),
        12,
        "every bit was 0, 1 and X at some point: {seen:?}"
    );
}

fn t_flip_flop() -> Value {
    json!({
        "components": [
            {"id": "T", "type": "INPUT"}, {"id": "Clock", "type": "CLOCK"}, {"id": "Flip", "type": "XOR"},
            {"id": "Bit", "type": "DFF", "initial": 0}, {"id": "Q", "type": "OUTPUT"}
        ],
        "wires": [
            wire("T", "out", "Flip", "a"), wire("Bit", "q", "Flip", "b"), wire("Flip", "out", "Bit", "d"),
            wire("Clock", "out", "Bit", "clk"), wire("Bit", "q", "Q", "in")
        ]
    })
}

#[test]
fn four_placed_t_flip_flops_count_to_fifteen_and_wrap() {
    let mut components = vec![
        json!({"id": "Count", "type": "INPUT", "initial": 1}),
        json!({"id": "Clock", "type": "CLOCK"}),
    ];
    let mut wires = vec![wire("Count", "out", "Bit0", "T")];
    for bit in 0..4 {
        let id = format!("Bit{bit}");
        components.push(placement(&id, "t"));
        components.push(json!({"id": format!("Q{bit}"), "type": "OUTPUT"}));
        wires.push(wire("Clock", "out", &id, "Clock"));
        wires.push(wire(&id, "Q", &format!("Q{bit}"), "in"));
    }
    for bit in 1..4 {
        let carry = format!("Carry{bit}");
        components.push(json!({"id": carry, "type": "AND"}));
        wires.push(wire(&format!("Bit{}", bit - 1), "Q", &carry, "a"));
        let (source, output) = match bit {
            1 => ("Count".to_owned(), "out"),
            _ => (format!("Carry{}", bit - 1), "out"),
        };
        wires.push(wire(&source, output, &carry, "b"));
        wires.push(wire(&carry, "out", &format!("Bit{bit}"), "T"));
    }
    let root = json!({"components": components, "wires": wires});
    let mut sim = simulate(root, json!({"t": t_flip_flop()}), None).unwrap();
    let bits = |count: usize, name: &str, end: &str| -> Value {
        (0..4)
            .map(|bit| (format!("{name}{bit}{end}"), json!(count >> bit & 1)))
            .collect::<serde_json::Map<_, _>>()
            .into()
    };
    for step in 0..=34 {
        let count = (step + 1) / 2 % 16;
        let snapshot = serde_json::to_value(sim.snapshot()).unwrap();
        assert_eq!(snapshot["outputs"], bits(count, "Q", ""), "step {step}");
        assert_eq!(
            snapshot["stored"],
            bits(count, "Bit", "/Bit"),
            "step {step}"
        );
        sim.update(&Default::default(), true).unwrap();
    }
}

fn register(clock: &str) -> Value {
    json!({
        "components": [
            {"id": "D", "type": "INPUT"}, {"id": "clock", "type": clock},
            {"id": "bit", "type": "DFF", "initial": 0}, {"id": "Q", "type": "OUTPUT"}
        ],
        "wires": [
            wire("D", "out", "bit", "d"), wire("clock", "out", "bit", "clk"), wire("bit", "q", "Q", "in")
        ]
    })
}

#[test]
fn a_clock_pin_takes_its_edges_from_the_parents_wire_only() {
    let mut components = vec![
        json!({"id": "D", "type": "INPUT", "initial": 1}),
        json!({"id": "enable", "type": "INPUT", "initial": 0}),
        json!({"id": "main", "type": "CLOCK"}),
        json!({"id": "gate", "type": "AND"}),
    ];
    let mut wires = vec![
        wire("main", "out", "gate", "a"),
        wire("enable", "out", "gate", "b"),
    ];
    for (id, circuit, source) in [
        ("gated", "clocked", Some("gate")),
        ("byInput", "clocked", Some("enable")),
        ("inputPin", "pulsed", Some("main")),
        ("unwired", "clocked", None),
    ] {
        components.push(placement(id, circuit));
        wires.push(wire("D", "out", id, "D"));
        wires.extend(source.map(|source| wire(source, "out", id, "clock")));
    }
    let root = json!({"components": components, "wires": wires});
    let definitions = json!({"clocked": register("CLOCK"), "pulsed": register("INPUT")});
    let mut sim = simulate(root, definitions, None).unwrap();
    let mut step = |inputs: Value, advance| {
        let inputs = serde_json::from_value(inputs).unwrap();
        let snapshot = serde_json::to_value(sim.update(&inputs, advance).unwrap()).unwrap();
        ["gated", "byInput", "inputPin", "unwired"].map(|id| {
            assert_eq!(
                snapshot["stored"][format!("{id}/bit")],
                snapshot["pin_signals"][format!("{id}.Q")]
            );
            snapshot["stored"][format!("{id}/bit")].as_u64().unwrap()
        })
    };
    assert_eq!(step(json!({}), true), [0, 0, 1, 0], "the gate is closed");
    assert_eq!(step(json!({"D": 0}), true), [0, 0, 1, 0]);
    assert_eq!(
        step(json!({"D": 1, "enable": 1}), false),
        [0, 1, 1, 0],
        "an input is a clock too"
    );
    assert_eq!(step(json!({}), true), [1, 1, 1, 0], "the gate is open");
    assert_eq!(step(json!({"D": 0}), true), [1, 1, 1, 0]);
    assert_eq!(step(json!({}), true), [0, 1, 0, 0]);
}

#[test]
fn feedback_may_pass_a_placed_flip_flop_but_not_run_straight_through_a_placement() {
    let mut cell = register("CLOCK");
    for (id, source) in [("through", "D"), ("tick", "clock")] {
        cell["components"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id": id, "type": "OUTPUT"}));
        cell["wires"]
            .as_array_mut()
            .unwrap()
            .push(wire(source, "out", id, "in"));
    }
    let build = |output: &str, input: &str| {
        let mut wires = vec![
            wire("cell", output, "invert", "in"),
            wire("invert", "out", "cell", input),
        ];
        if input != "clock" {
            wires.push(wire("main", "out", "cell", "clock"));
        }
        let root = json!({
            "components": [{"id": "main", "type": "CLOCK"}, placement("cell", "cell"), {"id": "invert", "type": "NOT"}],
            "wires": wires
        });
        simulate(root, json!({"cell": cell}), None)
    };
    let mut toggling = build("Q", "D").unwrap();
    for bit in [1, 1, 0, 0, 1] {
        let snapshot = toggling.update(&Default::default(), true).unwrap();
        assert_eq!(json!(snapshot.stored), json!({"cell/bit": bit}));
    }
    for (output, input) in [("through", "D"), ("tick", "clock")] {
        let error = build(output, input).err().unwrap();
        assert!(
            error.contains("combinational cycle") && error.contains("cell/"),
            "{error}"
        );
    }
}

#[test]
fn only_nested_bits_are_listed_as_stored() {
    let sheet = |components: Value| json!({"components": components, "wires": []});
    let flat = json!([{"id": "clock", "type": "CLOCK"}, {"id": "bit", "type": "DFF", "initial": 1}, {"id": "loose", "type": "DFF"}]);
    let sim = simulate(sheet(flat.clone()), json!({}), None).unwrap();
    let signals = json!({"clock": 0, "bit": 1, "loose": "X"});
    assert_eq!(
        json!(sim.snapshot()),
        json!({"outputs": {}, "signals": signals})
    );
    assert_eq!(
        json!(sim.snapshot_values()),
        json!({"outputs": {}, "signals": signals})
    );

    let definitions =
        json!({"part": sheet(flat), "wrapper": sheet(json!([placement("inner", "part")]))});
    let root =
        sheet(json!([{"id": "own", "type": "DFF", "initial": 0}, placement("outer", "wrapper")]));
    let sim = simulate(root, definitions, None).unwrap();
    assert_eq!(
        json!(sim.snapshot_values()),
        json!({
            "outputs": {}, "signals": {"own": 0},
            "stored": {"outer/inner/bit": 1, "outer/inner/loose": "X"}
        }),
        "a flip-flop without an initial signal starts at X"
    );
}

#[test]
fn restoring_bits_and_clocks_causes_no_edge() {
    let ripple = json!({
        "components": [
            {"id": "D", "type": "INPUT", "initial": 1}, {"id": "clock", "type": "CLOCK"},
            placement("low", "register"), {"id": "high", "type": "DFF", "initial": 0}
        ],
        "wires": [
            wire("D", "out", "low", "D"), wire("clock", "out", "low", "clock"),
            wire("D", "out", "high", "d"), wire("low", "Q", "high", "clk")
        ]
    });
    let open = |levels: Value| {
        let definitions = json!({"register": register("CLOCK")});
        let mut sim = simulate(ripple.clone(), definitions, None).unwrap();
        sim.restore(&serde_json::from_value(levels).unwrap());
        sim
    };
    let read = |sim: &Simulator| {
        let snapshot = json!(sim.snapshot());
        json!([
            snapshot["signals"]["clock"],
            snapshot["stored"]["low/bit"],
            snapshot["signals"]["high"]
        ])
    };
    for clock in [json!(0), json!(1), json!("X")] {
        for low in [json!(0), json!(1), json!("X")] {
            let mut sim =
                open(json!({"clock": clock, "low/bit": low, "high": 0, "D": 0, "gone/bit": 1}));
            let restored = json!([clock, low, 0]);
            assert_eq!(read(&sim), restored);
            sim.update(&Default::default(), false).unwrap();
            assert_eq!(read(&sim), restored, "settling again finds no edge");
        }
    }
    let mut sim = open(json!({"clock": 0, "low/bit": 0}));
    sim.update(&Default::default(), true).unwrap();
    assert_eq!(read(&sim), json!([1, 1, 1]), "the next rising edge counts");
    let mut sim = open(json!({"clock": 1, "low/bit": 0}));
    sim.update(&Default::default(), true).unwrap();
    assert_eq!(read(&sim), json!([0, 0, 0]));
    let mut sim = open(json!({"clock": "X", "low/bit": 0}));
    sim.update(&Default::default(), true).unwrap();
    assert_eq!(
        read(&sim),
        json!(["X", 0, 0]),
        "an unknown clock stays unknown"
    );
}
