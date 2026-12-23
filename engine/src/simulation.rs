use crate::hierarchy::ResolvedNetlist;
use crate::netlist::{CircuitValue, Compiled, Kind, Netlist, Signal};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::ops::Range;

const MAX_EDGE_ROUNDS: usize = 256;

pub struct Simulator {
    circuit: Compiled,
    signals: Vec<Signal>,
    previous_clocks: Vec<Signal>,
}

#[derive(Debug, Serialize)]
pub struct Snapshot<Value = Signal> {
    pub outputs: BTreeMap<String, Value>,
    pub signals: BTreeMap<String, Value>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub pin_signals: BTreeMap<String, Value>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub stored: BTreeMap<String, Signal>,
}

impl Simulator {
    pub fn new(netlist: Netlist) -> Result<Self, String> {
        Self::from_resolved(netlist.into())
    }

    pub fn from_resolved(hierarchy: ResolvedNetlist) -> Result<Self, String> {
        Ok(Self::start(hierarchy.compile()?))
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn same_graph(&self, other: &Self) -> bool {
        self.circuit.same_graph(&other.circuit)
    }

    fn start(circuit: Compiled) -> Self {
        let signals = circuit.nodes.iter().map(|node| node.initial).collect();
        let mut sim = Self {
            circuit,
            signals,
            previous_clocks: Vec::new(),
        };
        sim.settle_without_edges();
        sim
    }

    pub fn restore(&mut self, levels: &HashMap<String, Signal>) {
        for (index, node) in self.circuit.nodes.iter().enumerate() {
            if let (Kind::Dff | Kind::Clock, Some(&level)) = (node.kind, levels.get(&node.id)) {
                self.signals[index] = level;
            }
        }
        self.settle_without_edges();
    }

    fn settle_without_edges(&mut self) {
        self.settle();
        self.previous_clocks = self
            .circuit
            .flip_flops
            .iter()
            .map(|&index| self.read(index, 1))
            .collect();
    }

    pub fn update(
        &mut self,
        updates: &BTreeMap<String, Signal>,
        advance_clock: bool,
    ) -> Result<Snapshot, String> {
        let updates = updates
            .iter()
            .map(|(id, &value)| (id.clone(), CircuitValue::Bit(value)))
            .collect();
        self.apply_updates(&updates, advance_clock)?;
        Ok(self.snapshot())
    }

    pub fn update_values(
        &mut self,
        updates: &BTreeMap<String, CircuitValue>,
        advance_clock: bool,
    ) -> Result<Snapshot<CircuitValue>, String> {
        self.apply_updates(updates, advance_clock)?;
        Ok(self.snapshot_values())
    }

    fn apply_updates(
        &mut self,
        updates: &BTreeMap<String, CircuitValue>,
        advance_clock: bool,
    ) -> Result<(), String> {
        let mut changes = Vec::new();
        for (id, value) in updates {
            let slots = self
                .circuit
                .ids
                .get(id)
                .ok_or_else(|| format!("unknown INPUT {id:?}"))?;
            if self.circuit.nodes[slots.start].kind != Kind::Input {
                return Err(format!("component {id:?} is not an INPUT"));
            }
            let bits = value
                .bits(slots.len())
                .map_err(|error| format!("INPUT {id:?}: {error}"))?;
            changes.extend(slots.clone().zip(bits));
        }
        let saved_signals = self.signals.clone();
        let saved_clocks = self.previous_clocks.clone();
        for (slot, value) in changes {
            self.signals[slot] = value;
        }
        if advance_clock {
            for (index, node) in self.circuit.nodes.iter().enumerate() {
                if node.kind == Kind::Clock {
                    self.signals[index] = invert(self.signals[index]);
                }
            }
        }

        for _ in 0..MAX_EDGE_ROUNDS {
            self.settle();
            if !self.sample_flip_flops() {
                return Ok(());
            }
        }

        self.signals = saved_signals;
        self.previous_clocks = saved_clocks;
        Err("circuit did not stabilize after 256 rounds of flip-flop sampling".into())
    }

    fn sample_flip_flops(&mut self) -> bool {
        let mut samples = Vec::new();
        for (slot, &index) in self.circuit.flip_flops.iter().enumerate() {
            let clock = self.read(index, 1);
            if self.previous_clocks[slot] == Signal::Zero && clock == Signal::One {
                let value = self.read(index, 0);
                if self.signals[index] != value {
                    samples.push((index, value));
                }
            }
            self.previous_clocks[slot] = clock;
        }
        let changed = !samples.is_empty();
        for (index, value) in samples {
            self.signals[index] = value;
        }
        changed
    }

    pub fn snapshot(&self) -> Snapshot {
        self.snapshot_with(|slots, output| self.signal_at(slots.start, output))
    }

    pub fn snapshot_values(&self) -> Snapshot<CircuitValue> {
        self.snapshot_with(|slots, output| {
            if slots.len() == 1 {
                CircuitValue::Bit(self.signal_at(slots.start, output))
            } else {
                let bits = slots
                    .clone()
                    .rev()
                    .map(|index| match self.signal_at(index, output) {
                        Signal::Zero => '0',
                        Signal::One => '1',
                        Signal::Unknown => 'X',
                    })
                    .collect();
                CircuitValue::Bus(bits)
            }
        })
    }

    fn snapshot_with<Value: Clone>(
        &self,
        value_at: impl Fn(&Range<usize>, bool) -> Value,
    ) -> Snapshot<Value> {
        let mut outputs = BTreeMap::new();
        let mut signals = BTreeMap::new();
        for (id, slots) in &self.circuit.ids {
            let output = self.circuit.nodes[slots.start].kind == Kind::Output;
            let value = value_at(slots, output);
            if output {
                outputs.insert(id.clone(), value.clone());
            }
            signals.insert(id.clone(), value);
        }
        let pin_signals = self
            .circuit
            .pin_outputs
            .iter()
            .map(|(pin, slots)| (pin.clone(), value_at(slots, false)))
            .collect();
        let stored = self
            .circuit
            .flip_flops
            .iter()
            .map(|&index| (&self.circuit.nodes[index].id, self.signals[index]))
            .filter(|(id, _)| id.contains('/'))
            .map(|(id, bit)| (id.clone(), bit))
            .collect();
        Snapshot {
            outputs,
            signals,
            pin_signals,
            stored,
        }
    }

    fn signal_at(&self, index: usize, output: bool) -> Signal {
        if output {
            self.read(index, 0)
        } else {
            self.signals[index]
        }
    }

    fn read(&self, index: usize, pin: usize) -> Signal {
        self.circuit.nodes[index].sources[pin]
            .map_or(Signal::Unknown, |source| self.signals[source])
    }

    fn settle(&mut self) {
        for &index in &self.circuit.gates {
            self.signals[index] = gate(
                self.circuit.nodes[index].kind,
                self.read(index, 0),
                self.read(index, 1),
            );
        }
    }
}

fn invert(signal: Signal) -> Signal {
    match signal {
        Signal::Zero => Signal::One,
        Signal::One => Signal::Zero,
        Signal::Unknown => Signal::Unknown,
    }
}

fn gate(kind: Kind, a: Signal, b: Signal) -> Signal {
    use Signal::{One, Unknown, Zero};
    match kind {
        Kind::And | Kind::Nand => {
            let result = match (a, b) {
                (Zero, _) | (_, Zero) => Zero,
                (One, One) => One,
                _ => Unknown,
            };
            if kind == Kind::Nand {
                invert(result)
            } else {
                result
            }
        }
        Kind::Or | Kind::Nor => {
            let result = match (a, b) {
                (One, _) | (_, One) => One,
                (Zero, Zero) => Zero,
                _ => Unknown,
            };
            if kind == Kind::Nor {
                invert(result)
            } else {
                result
            }
        }
        Kind::Not => invert(a),
        Kind::PassThrough => a,
        Kind::Xor => match (a, b) {
            (Unknown, _) | (_, Unknown) => Unknown,
            _ if a == b => Zero,
            _ => One,
        },
        _ => unreachable!("only combinational gates are sorted for evaluation"),
    }
}
