use crate::{CircuitValue, Netlist, Signal, Simulator};
use serde_json::{json, Value};

fn circuit(parts: &[(&str, &str)], wires: &[(&str, &str, &str, &str)]) -> Value {
    json!({
        "components": parts.iter().map(|(id, kind)| json!({"id": id, "type": kind})).collect::<Vec<_>>(),
        "wires": wires.iter().map(|(source, output, target, input)| json!({
            "from": {"component": source, "pin": output},
            "to": {"component": target, "pin": input}
        })).collect::<Vec<_>>(),
    })
}

fn simulator(value: Value) -> Simulator {
    Simulator::new(serde_json::from_value::<Netlist>(value).unwrap()).unwrap()
}

fn run(sim: &mut Simulator, inputs: Value) -> Value {
    serde_json::to_value(
        sim.update(&serde_json::from_value(inputs).unwrap(), true)
            .unwrap()
            .outputs,
    )
    .unwrap()
}

#[test]
fn binary_gate_truth_tables_include_unknowns() {
    for (gate, expected) in [
        ("AND", "00001X0XX"),
        ("OR", "01X111X1X"),
        ("XOR", "01X10XXXX"),
        ("NAND", "11110X1XX"),
        ("NOR", "10X000X0X"),
    ] {
        let mut sim = simulator(circuit(
            &[
                ("a", "INPUT"),
                ("b", "INPUT"),
                ("gate", gate),
                ("y", "OUTPUT"),
            ],
            &[
                ("a", "out", "gate", "a"),
                ("b", "out", "gate", "b"),
                ("gate", "out", "y", "in"),
            ],
        ));
        let levels = [json!(0), json!(1), json!("X")];
        for (index, want) in expected.chars().enumerate() {
            let actual = run(
                &mut sim,
                json!({"a": levels[index / 3], "b": levels[index % 3]}),
            );
            let want = want.to_digit(10).map_or(json!("X"), |digit| json!(digit));
            assert_eq!(actual["y"], want, "{gate}, case {index}");
        }
    }
}

#[test]
fn not_truth_table() {
    let mut sim = simulator(circuit(
        &[("a", "INPUT"), ("not", "NOT"), ("y", "OUTPUT")],
        &[("a", "out", "not", "in"), ("not", "out", "y", "in")],
    ));
    for (input, expected) in [
        (json!(0), json!(1)),
        (json!(1), json!(0)),
        (json!("X"), json!("X")),
    ] {
        assert_eq!(run(&mut sim, json!({"a": input}))["y"], expected);
    }
}

#[test]
fn half_adder() {
    let mut sim = simulator(circuit(
        &[
            ("a", "INPUT"),
            ("b", "INPUT"),
            ("xor", "XOR"),
            ("and", "AND"),
            ("sum", "OUTPUT"),
            ("carry", "OUTPUT"),
        ],
        &[
            ("a", "out", "xor", "a"),
            ("b", "out", "xor", "b"),
            ("a", "out", "and", "a"),
            ("b", "out", "and", "b"),
            ("xor", "out", "sum", "in"),
            ("and", "out", "carry", "in"),
        ],
    ));
    for a in 0..=1 {
        for b in 0..=1 {
            assert_eq!(
                run(&mut sim, json!({"a": a, "b": b})),
                json!({"sum": a ^ b, "carry": a & b})
            );
        }
    }
    assert_eq!(
        run(&mut sim, json!({"b": 0})),
        json!({"sum": 1, "carry": 0})
    );
}

#[test]
fn full_adder() {
    let mut sim = simulator(circuit(
        &[
            ("a", "INPUT"),
            ("b", "INPUT"),
            ("cin", "INPUT"),
            ("x1", "XOR"),
            ("x2", "XOR"),
            ("g1", "AND"),
            ("g2", "AND"),
            ("g3", "OR"),
            ("sum", "OUTPUT"),
            ("carry", "OUTPUT"),
        ],
        &[
            ("a", "out", "x1", "a"),
            ("b", "out", "x1", "b"),
            ("x1", "out", "x2", "a"),
            ("cin", "out", "x2", "b"),
            ("a", "out", "g1", "a"),
            ("b", "out", "g1", "b"),
            ("x1", "out", "g2", "a"),
            ("cin", "out", "g2", "b"),
            ("g1", "out", "g3", "a"),
            ("g2", "out", "g3", "b"),
            ("x2", "out", "sum", "in"),
            ("g3", "out", "carry", "in"),
        ],
    ));
    for a in 0..=1 {
        for b in 0..=1 {
            for cin in 0..=1 {
                let total = a + b + cin;
                assert_eq!(
                    run(&mut sim, json!({"a": a, "b": b, "cin": cin})),
                    json!({"sum": total % 2, "carry": total / 2})
                );
            }
        }
    }
}

#[test]
fn synchronous_two_bit_counter_wraps_and_holds_on_falling_edges() {
    let mut netlist = circuit(
        &[
            ("clock", "CLOCK"),
            ("q0", "DFF"),
            ("q1", "DFF"),
            ("invert", "NOT"),
            ("xor", "XOR"),
            ("low", "OUTPUT"),
            ("high", "OUTPUT"),
        ],
        &[
            ("clock", "out", "q0", "clk"),
            ("clock", "out", "q1", "clk"),
            ("q0", "q", "invert", "in"),
            ("invert", "out", "q0", "d"),
            ("q0", "q", "xor", "a"),
            ("q1", "q", "xor", "b"),
            ("xor", "out", "q1", "d"),
            ("q0", "q", "low", "in"),
            ("q1", "q", "high", "in"),
        ],
    );
    for index in [1, 2] {
        netlist["components"][index]["initial"] = json!(0);
    }
    let mut sim = simulator(netlist);
    assert_eq!(sim.snapshot().outputs["low"], Signal::Zero);
    for count in [1, 1, 2, 2, 3, 3, 0, 0] {
        assert_eq!(
            run(&mut sim, json!({})),
            json!({"high": count / 2, "low": count % 2})
        );
    }
}

#[test]
fn dff_only_samples_on_a_known_rising_edge() {
    let mut sim = simulator(circuit(
        &[
            ("clock", "INPUT"),
            ("dff", "DFF"),
            ("data", "INPUT"),
            ("q", "OUTPUT"),
        ],
        &[
            ("clock", "out", "dff", "clk"),
            ("data", "out", "dff", "d"),
            ("dff", "q", "q", "in"),
        ],
    ));
    for (clock, data, q) in [
        (json!(1), json!(0), json!("X")),
        (json!(0), json!(0), json!("X")),
        (json!(1), json!(1), json!(1)),
        (json!(1), json!(0), json!(1)),
        (json!(0), json!(0), json!(1)),
        (json!(1), json!("X"), json!("X")),
    ] {
        assert_eq!(run(&mut sim, json!({"clock": clock, "data": data}))["q"], q);
    }
}

#[test]
fn invalid_netlists_and_updates_report_the_problem() {
    let parts = [("a", "INPUT"), ("not", "NOT"), ("y", "OUTPUT")];
    let invalid = [
        (
            circuit(&[("a", "INPUT"), ("a", "NOT")], &[]),
            "duplicate component",
        ),
        (
            circuit(&parts, &[("missing", "out", "y", "in")]),
            "unknown component",
        ),
        (
            circuit(&parts, &[("a", "out", "y", "out")]),
            "invalid input pin",
        ),
        (
            circuit(&parts, &[("a", "q", "y", "in")]),
            "invalid output pin",
        ),
        (
            circuit(
                &parts,
                &[("a", "out", "y", "in"), ("not", "out", "y", "in")],
            ),
            "multiple drivers",
        ),
        (
            circuit(&parts, &[("not", "out", "not", "in")]),
            "combinational cycle",
        ),
    ];
    for (netlist, message) in invalid {
        let error = Simulator::new(serde_json::from_value(netlist).unwrap())
            .err()
            .unwrap();
        assert!(error.contains(message), "{error}");
    }

    let mut sim = simulator(circuit(&parts, &[("a", "out", "y", "in")]));
    assert_eq!(sim.snapshot().outputs["y"], Signal::Unknown);
    let error = sim
        .update(
            &serde_json::from_value(json!({"a": 1, "y": 0})).unwrap(),
            true,
        )
        .unwrap_err();
    assert!(error.contains("not an INPUT"));
    assert_eq!(sim.snapshot().outputs["y"], Signal::Unknown);
}

#[test]
fn a_value_of_the_wrong_kind_says_which_values_are_possible() {
    for wrong in [json!(2), json!(true), json!(null), json!([0, 1])] {
        let error = serde_json::from_value::<CircuitValue>(wrong).unwrap_err();
        assert_eq!(
            error.to_string(),
            "expected 0, 1, \"X\", or a string of bits such as \"10X0\""
        );
    }
}

#[test]
fn settles_a_clock_edge_generated_by_another_flip_flop_in_the_same_step() {
    let mut netlist = circuit(
        &[
            ("main", "CLOCK"),
            ("data", "INPUT"),
            ("first", "DFF"),
            ("gate", "AND"),
            ("second", "DFF"),
            ("y", "OUTPUT"),
        ],
        &[
            ("main", "out", "first", "clk"),
            ("data", "out", "first", "d"),
            ("first", "q", "gate", "a"),
            ("main", "out", "gate", "b"),
            ("gate", "out", "second", "clk"),
            ("data", "out", "second", "d"),
            ("second", "q", "y", "in"),
        ],
    );
    netlist["components"][1]["initial"] = json!(1);
    netlist["components"][2]["initial"] = json!(0);
    netlist["components"][4]["initial"] = json!(0);
    let mut sim = simulator(netlist);
    assert_eq!(sim.snapshot().outputs["y"], Signal::Zero);
    assert_eq!(run(&mut sim, json!({}))["y"], 1);
    assert_eq!(run(&mut sim, json!({}))["y"], 1);
}

#[test]
fn rejects_unstable_sequential_feedback_without_changing_circuit_state() {
    let mut netlist = circuit(
        &[
            ("clock", "CLOCK"),
            ("first", "DFF"),
            ("second", "DFF"),
            ("flip_first", "NOT"),
            ("flip_second", "NOT"),
            ("different", "XOR"),
            ("same", "NOT"),
            ("enable_first", "AND"),
            ("enable_second", "AND"),
        ],
        &[
            ("first", "q", "flip_first", "in"),
            ("flip_first", "out", "first", "d"),
            ("second", "q", "flip_second", "in"),
            ("flip_second", "out", "second", "d"),
            ("first", "q", "different", "a"),
            ("second", "q", "different", "b"),
            ("different", "out", "same", "in"),
            ("clock", "out", "enable_first", "a"),
            ("same", "out", "enable_first", "b"),
            ("enable_first", "out", "first", "clk"),
            ("clock", "out", "enable_second", "a"),
            ("different", "out", "enable_second", "b"),
            ("enable_second", "out", "second", "clk"),
        ],
    );
    for index in [1, 2] {
        netlist["components"][index]["initial"] = json!(0);
    }
    let mut sim = simulator(netlist);
    let initial = sim.snapshot().signals;
    let error = sim.update(&Default::default(), true).unwrap_err();
    assert!(error.contains("did not stabilize"));
    assert_eq!(sim.snapshot().signals, initial);
}
