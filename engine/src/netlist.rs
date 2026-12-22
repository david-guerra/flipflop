use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::ops::Range;

const MAX_SHEET_COMPONENTS: usize = 256;
const MAX_SHEET_WIRES: usize = 512;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(try_from = "SignalValue", into = "SignalValue")]
pub enum Signal {
    Zero,
    One,
    #[default]
    Unknown,
}

#[derive(Deserialize, Serialize)]
#[serde(untagged)]
enum SignalValue {
    Bit(u8),
    Text(String),
}

impl TryFrom<SignalValue> for Signal {
    type Error = &'static str;

    fn try_from(value: SignalValue) -> Result<Self, Self::Error> {
        match value {
            SignalValue::Bit(0) => Ok(Self::Zero),
            SignalValue::Bit(1) => Ok(Self::One),
            SignalValue::Text(text) if text == "X" => Ok(Self::Unknown),
            _ => Err("expected signal 0, 1, or \"X\""),
        }
    }
}

impl From<Signal> for SignalValue {
    fn from(value: Signal) -> Self {
        match value {
            Signal::Zero => Self::Bit(0),
            Signal::One => Self::Bit(1),
            Signal::Unknown => Self::Text("X".into()),
        }
    }
}

/// A named value in an authored circuit. Bus strings put the most significant bit first.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(untagged)]
pub enum CircuitValue {
    Bit(Signal),
    Bus(String),
}

impl CircuitValue {
    pub(crate) fn bits(&self, width: usize) -> Result<Vec<Signal>, String> {
        match self {
            Self::Bit(bit) if width == 1 => Ok(vec![*bit]),
            Self::Bus(bits) if width > 1 && bits.len() == width => bits
                .bytes()
                .rev()
                .map(|bit| match bit {
                    b'0' => Ok(Signal::Zero),
                    b'1' => Ok(Signal::One),
                    b'X' => Ok(Signal::Unknown),
                    _ => Err(format!("expected a {width}-bit value using 0, 1, or X")),
                })
                .collect(),
            _ => Err(format!("expected a {width}-bit value")),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub(crate) enum Kind {
    Input,
    Output,
    And,
    Or,
    Not,
    Xor,
    Nand,
    Nor,
    Dff,
    Clock,
    #[serde(skip)]
    PassThrough,
    #[serde(skip)]
    Low,
}

impl Kind {
    pub(crate) fn input_pins(self) -> &'static [&'static str] {
        match self {
            Self::Input | Self::Clock | Self::Low => &[],
            Self::Not | Self::Output | Self::PassThrough => &["in"],
            Self::Dff => &["d", "clk"],
            _ => &["a", "b"],
        }
    }

    pub(crate) fn output_pin(self) -> Option<&'static str> {
        match self {
            Self::Output => None,
            Self::Dff => Some("q"),
            _ => Some("out"),
        }
    }

    fn is_gate(self) -> bool {
        matches!(
            self,
            Self::And
                | Self::Or
                | Self::Not
                | Self::Xor
                | Self::Nand
                | Self::Nor
                | Self::PassThrough
        )
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Component {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: Kind,
    #[serde(default, deserialize_with = "present_signal")]
    pub initial: Option<Signal>,
}

fn present_signal<'de, D: serde::Deserializer<'de>>(
    decoder: D,
) -> Result<Option<Signal>, D::Error> {
    Signal::deserialize(decoder).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Endpoint {
    pub component: String,
    pub pin: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Wire {
    pub from: Endpoint,
    pub to: Endpoint,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Netlist {
    pub(crate) components: Vec<Component>,
    pub(crate) wires: Vec<Wire>,
}

pub(crate) struct ComponentNode {
    pub id: String,
    pub kind: Kind,
    pub initial: Signal,
    pub sources: [Option<usize>; 2],
}

pub(crate) struct Compiled {
    pub nodes: Vec<ComponentNode>,
    pub ids: HashMap<String, Range<usize>>,
    pub gates: Vec<usize>,
    pub flip_flops: Vec<usize>,
    pub pin_outputs: BTreeMap<String, Range<usize>>,
}

pub(crate) fn validate_id(id: &str) -> Result<(), String> {
    let mut bytes = id.bytes();
    if id.len() <= 32
        && bytes.next().is_some_and(|byte| byte.is_ascii_alphabetic())
        && bytes.all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
    {
        Ok(())
    } else {
        Err(format!("invalid component ID {id:?}: use a letter followed by up to 31 letters, digits, underscores, or hyphens"))
    }
}

pub(crate) fn validate_sheet_size(components: usize, wires: usize) -> Result<(), String> {
    if !(1..=MAX_SHEET_COMPONENTS).contains(&components) || wires > MAX_SHEET_WIRES {
        return Err(format!(
            "a circuit needs 1–{MAX_SHEET_COMPONENTS} components and at most {MAX_SHEET_WIRES} wires"
        ));
    }
    Ok(())
}

impl ComponentNode {
    pub(crate) fn new(id: String, kind: Kind, initial: Option<Signal>) -> Result<Self, String> {
        if initial.is_some() && !matches!(kind, Kind::Input | Kind::Dff) {
            return Err(format!(
                "component {id:?}: only INPUT and DFF support initial"
            ));
        }
        let default = if matches!(kind, Kind::Clock | Kind::Low) {
            Signal::Zero
        } else {
            Signal::Unknown
        };
        Ok(Self {
            id,
            kind,
            initial: initial.unwrap_or(default),
            sources: [None; 2],
        })
    }
}

impl Compiled {
    #[cfg(target_arch = "wasm32")]
    pub(crate) fn same_graph(&self, other: &Self) -> bool {
        let other_nodes: HashMap<_, _> = other.nodes.iter().map(|node| (&node.id, node)).collect();
        self.nodes.len() == other.nodes.len()
            && self.nodes.iter().all(|node| {
                other_nodes.get(&node.id).is_some_and(|candidate| {
                    node.kind == candidate.kind
                        // The caller supplies live root inputs when compiling for Refresh.
                        && (node.kind == Kind::Input || node.initial == candidate.initial)
                        && node.sources.map(|source| source.map(|i| &self.nodes[i].id))
                            == candidate.sources.map(|source| source.map(|i| &other.nodes[i].id))
                })
            })
            && self.ids.len() == other.ids.len()
            && self.ids.iter().all(|(id, nodes)| {
                other
                    .ids
                    .get(id)
                    .is_some_and(|candidate| self.same_slots(nodes, other, candidate))
            })
            && self.pin_outputs.len() == other.pin_outputs.len()
            && self.pin_outputs.iter().all(|(pin, nodes)| {
                other
                    .pin_outputs
                    .get(pin)
                    .is_some_and(|candidate| self.same_slots(nodes, other, candidate))
            })
    }

    #[cfg(target_arch = "wasm32")]
    fn same_slots(&self, slots: &Range<usize>, other: &Self, other_slots: &Range<usize>) -> bool {
        slots
            .clone()
            .map(|i| &self.nodes[i].id)
            .eq(other_slots.clone().map(|i| &other.nodes[i].id))
    }

    pub(crate) fn new(
        nodes: Vec<ComponentNode>,
        ids: HashMap<String, Range<usize>>,
        pin_outputs: BTreeMap<String, Range<usize>>,
    ) -> Result<Self, String> {
        let gates = validate_gate_order(&nodes)?;
        let flip_flops = nodes
            .iter()
            .enumerate()
            .filter_map(|(index, node)| (node.kind == Kind::Dff).then_some(index))
            .collect();
        Ok(Compiled {
            nodes,
            ids,
            gates,
            flip_flops,
            pin_outputs,
        })
    }
}

pub(crate) fn validate_gate_order(nodes: &[ComponentNode]) -> Result<Vec<usize>, String> {
    let (gates, _, remaining) = gate_order(nodes);
    if let Some(index) = remaining.iter().position(|&count| count > 0) {
        return Err(format!(
            "combinational cycle at or upstream of {:?}; feedback must pass through a DFF",
            nodes[index].id
        ));
    }
    Ok(gates)
}

fn gate_order(nodes: &[ComponentNode]) -> (Vec<usize>, Vec<Vec<usize>>, Vec<usize>) {
    let mut outgoing = vec![Vec::new(); nodes.len()];
    let mut indegree = vec![0; nodes.len()];
    for (target, node) in nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node.kind.is_gate())
    {
        for &source in node.sources.iter().flatten() {
            if nodes[source].kind.is_gate() {
                outgoing[source].push(target);
                indegree[target] += 1;
            }
        }
    }

    let mut ready: VecDeque<_> = (0..nodes.len())
        .filter(|&index| nodes[index].kind.is_gate() && indegree[index] == 0)
        .collect();
    let mut gates = Vec::new();
    while let Some(index) = ready.pop_front() {
        gates.push(index);
        for &next in &outgoing[index] {
            indegree[next] -= 1;
            if indegree[next] == 0 {
                ready.push_back(next);
            }
        }
    }
    (gates, outgoing, indegree)
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn cycle_problems(nodes: &[ComponentNode]) -> Vec<String> {
    let (_, outgoing, remaining) = gate_order(nodes);
    let mut problems = Vec::new();
    let mut visited = vec![false; nodes.len()];
    let mut pending = Vec::new();
    for start in 0..nodes.len() {
        if remaining[start] == 0 {
            continue;
        }
        // A node downstream of an existing cycle can still be rewired without adding feedback.
        visited.fill(false);
        visited[start] = true;
        pending.push(start);
        while let Some(node) = pending.pop() {
            for &next in &outgoing[node] {
                if next == start {
                    problems.push(format!(
                        "combinational cycle through {:?} to {:?}",
                        nodes[node].id, nodes[start].id
                    ));
                } else if remaining[next] > 0 && !visited[next] {
                    visited[next] = true;
                    pending.push(next);
                }
            }
        }
    }
    problems
}
