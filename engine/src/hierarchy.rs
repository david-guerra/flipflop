use crate::netlist::{
    validate_id, validate_sheet_size, CircuitValue, Compiled, Component, ComponentNode, Kind,
    Netlist, Signal, Wire,
};
use serde::{
    de::{Error, MapAccess, Visitor},
    Deserialize, Deserializer,
};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::ops::Range;

const MAX_COMPONENTS: usize = 1024;
const MAX_WIRES: usize = 2048;
const MAX_SIGNAL_SLOTS: usize = 4096;
const BIT_PINS: [&str; 8] = [
    "bit0", "bit1", "bit2", "bit3", "bit4", "bit5", "bit6", "bit7",
];

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ResolvedNetlist {
    root: Sheet,
    root_id: Option<String>,
    #[serde(deserialize_with = "read_definitions")]
    definitions: HashMap<String, Sheet>,
}

#[cfg(target_arch = "wasm32")]
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct InspectableNetlist {
    root: Sheet,
    root_id: Option<String>,
    definitions: HashMap<String, serde_json::Value>,
}

#[cfg(target_arch = "wasm32")]
impl InspectableNetlist {
    pub(crate) fn problems(self) -> Vec<String> {
        let netlist = ResolvedNetlist {
            root: self.root,
            root_id: self.root_id,
            // A malformed definition must not prevent inspection of the other branches.
            definitions: self
                .definitions
                .into_iter()
                .filter_map(|(id, value)| {
                    serde_json::from_value(value).ok().map(|sheet| (id, sheet))
                })
                .collect(),
        };
        let mut compiler = netlist.compiler(Some(Vec::new()));
        let expanded = compiler.expand(&netlist.root);
        let mut problems = compiler.problems.unwrap();
        match expanded {
            Ok(_) => problems.extend(crate::netlist::cycle_problems(&compiler.nodes)),
            Err(error) => problems.push(error), // Expansion stops at the size limit.
        }
        problems
    }
}

/// A flat circuit is one sheet of primitives with nothing saved to place.
impl From<Netlist> for ResolvedNetlist {
    fn from(netlist: Netlist) -> Self {
        Self {
            root: Sheet {
                components: netlist.components.into_iter().map(Part::Primitive).collect(),
                wires: netlist.wires,
            },
            root_id: None,
            definitions: HashMap::new(),
        }
    }
}

fn read_definitions<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<HashMap<String, Sheet>, D::Error> {
    struct Definitions;

    impl<'de> Visitor<'de> for Definitions {
        type Value = HashMap<String, Sheet>;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("saved circuit definitions keyed by ID")
        }

        fn visit_map<A: MapAccess<'de>>(self, mut entries: A) -> Result<Self::Value, A::Error> {
            let mut definitions = HashMap::new();
            while let Some(id) = entries.next_key::<String>()? {
                let sheet = entries
                    .next_value()
                    .map_err(|error| A::Error::custom(format!("saved circuit {id:?}: {error}")))?;
                definitions.insert(id, sheet);
            }
            Ok(definitions)
        }
    }

    deserializer.deserialize_map(Definitions)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Sheet {
    components: Vec<Part>,
    wires: Vec<Wire>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Part {
    Primitive(Component),
    Bus(BusComponent),
    Low(LowComponent),
    Linked(Placement),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BusComponent {
    id: String,
    #[serde(rename = "type")]
    kind: BusKind,
    width: usize,
    #[serde(default, deserialize_with = "present_value")]
    initial: Option<CircuitValue>,
}

fn present_value<'de, D: Deserializer<'de>>(decoder: D) -> Result<Option<CircuitValue>, D::Error> {
    CircuitValue::deserialize(decoder).map(Some)
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
enum BusKind {
    Input,
    Output,
    Split,
    Join,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LowComponent {
    id: String,
    #[serde(rename = "type")]
    _kind: LowKind,
}

#[derive(Deserialize)]
enum LowKind {
    #[serde(rename = "LOW")]
    Low,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Placement {
    id: String,
    #[serde(rename = "type")]
    _kind: PlacementKind,
    circuit_id: String,
}

#[derive(Deserialize)]
enum PlacementKind {
    #[serde(rename = "SUBCIRCUIT")]
    Subcircuit,
}

struct PartPins<'a> {
    nodes: Option<Range<usize>>,
    inputs: HashMap<&'a str, (Range<usize>, usize)>,
    outputs: HashMap<&'a str, Range<usize>>,
}

struct Frame<'a> {
    sheet: &'a Sheet,
    placement: Option<&'a Placement>,
    path: String,
    next_part: usize,
    parts: HashMap<&'a str, PartPins<'a>>,
}

struct Compiler<'a> {
    definitions: &'a HashMap<String, Sheet>,
    active: HashSet<&'a str>,
    components: usize,
    wires: usize,
    nodes: Vec<ComponentNode>,
    problems: Option<Vec<String>>,
}

impl ResolvedNetlist {
    fn compiler(&self, problems: Option<Vec<String>>) -> Compiler<'_> {
        Compiler {
            definitions: &self.definitions,
            active: self.root_id.as_deref().into_iter().collect(),
            components: 0,
            wires: 0,
            nodes: Vec::new(),
            problems,
        }
    }

    pub(crate) fn compile(&self) -> Result<Compiled, String> {
        let mut compiler = self.compiler(None);
        let root = compiler.expand(&self.root)?;
        let mut ids = HashMap::new();
        let mut pin_outputs = BTreeMap::new();
        for (id, pins) in root {
            if let Some(nodes) = pins.nodes {
                ids.insert(id.to_owned(), nodes);
            } else {
                for (pin, nodes) in pins.outputs {
                    pin_outputs.insert(format!("{id}.{pin}"), nodes);
                }
            }
        }
        Compiled::new(compiler.nodes, ids, pin_outputs)
    }

    #[cfg(target_arch = "wasm32")]
    pub(crate) fn check_wires(&self, candidates: &[Wire]) -> Result<Vec<Option<String>>, String> {
        use crate::netlist::validate_gate_order;

        let index = self.root.wires.len();
        validate_sheet_size(self.root.components.len(), index + 1)?;
        let mut compiler = self.compiler(None);
        // Include the prospective root wire in the same expanded budget as the existing wires.
        compiler.wires = 1;
        let parts = compiler.expand(&self.root)?;
        validate_gate_order(&compiler.nodes)?;

        Ok(candidates
            .iter()
            .map(|wire| compiler.check_root_wire(&parts, index, wire).err())
            .collect())
    }
}

impl<'a> Compiler<'a> {
    fn report(&mut self, problem: String) -> Result<(), String> {
        if let Some(problems) = &mut self.problems {
            problems.push(problem);
            Ok(())
        } else {
            Err(problem)
        }
    }

    fn frame(
        &mut self,
        sheet: &'a Sheet,
        placement: Option<&'a Placement>,
        path: String,
    ) -> Result<Option<Frame<'a>>, String> {
        if let Err(error) = validate_sheet_size(sheet.components.len(), sheet.wires.len()) {
            self.report(format!("{path}{error}"))?;
            return Ok(None);
        }
        self.components += sheet.components.len();
        self.wires += sheet.wires.len();
        if self.wires > MAX_WIRES {
            return Err("expanded circuit exceeds 2,048 wires".into());
        }
        if self.components > MAX_COMPONENTS {
            return Err("expanded circuit exceeds 1,024 components".into());
        }
        Ok(Some(Frame {
            sheet,
            placement,
            path,
            next_part: 0,
            parts: HashMap::new(),
        }))
    }

    fn expand(&mut self, root: &'a Sheet) -> Result<HashMap<&'a str, PartPins<'a>>, String> {
        let Some(root) = self.frame(root, None, String::new())? else {
            return Ok(HashMap::new());
        };
        let mut stack = vec![root];
        loop {
            let frame = stack
                .last_mut()
                .expect("root frame stays until expansion completes");
            let Some(part) = frame.sheet.components.get(frame.next_part) else {
                let frame = stack.pop().unwrap();
                self.connect(&frame)?;
                let Some(placement) = frame.placement else {
                    return Ok(frame.parts);
                };
                self.active.remove(placement.circuit_id.as_str());
                let parent = stack.last_mut().expect("placement has a parent frame");
                parent
                    .parts
                    .insert(placement.id.as_str(), frame.boundary_pins());
                continue;
            };

            frame.next_part += 1;
            let id = match part {
                Part::Primitive(part) => part.id.as_str(),
                Part::Bus(part) => part.id.as_str(),
                Part::Low(part) => part.id.as_str(),
                Part::Linked(part) => part.id.as_str(),
            };
            if let Err(error) = validate_id(id) {
                self.report(format!("{}{error}", frame.path))?;
                continue;
            }
            let location = format!("{}{id}", frame.path);
            if frame.parts.contains_key(id) {
                self.report(format!("duplicate component ID {location:?}"))?;
                continue;
            }
            let linked = frame.placement.is_some();
            let pins = match part {
                Part::Primitive(part) => self.primitive(part.kind, part.initial, location, linked),
                Part::Bus(part) => self.bus(part, location, linked),
                Part::Low(_) => self.primitive(Kind::Low, None, location, linked),
                Part::Linked(placement) => {
                    let id = placement.circuit_id.as_str();
                    if self.active.contains(id) {
                        self.report(format!(
                            "recursive subcircuit reference {id:?} at {location}"
                        ))?;
                        continue;
                    }
                    let Some(sheet) = self.definitions.get(id) else {
                        self.report(format!(
                            "missing saved circuit {id:?} for subcircuit {location}"
                        ))?;
                        continue;
                    };
                    if let Some(child) =
                        self.frame(sheet, Some(placement), format!("{location}/"))?
                    {
                        self.active.insert(id);
                        stack.push(child);
                    }
                    continue;
                }
            };
            match pins {
                Ok(pins) => {
                    frame.parts.insert(id, pins);
                }
                Err(error) => self.report(error)?,
            }
        }
    }

    fn connect(&mut self, frame: &Frame<'_>) -> Result<(), String> {
        for (index, wire) in frame.sheet.wires.iter().enumerate() {
            self.connect_wire(&frame.parts, &frame.path, index, wire)?;
        }
        Ok(())
    }

    fn check_endpoint<T>(&mut self, endpoint: Result<T, String>) -> Result<Option<T>, String> {
        match endpoint {
            Ok(pin) => Ok(Some(pin)),
            Err(error) => {
                self.report(error)?;
                Ok(None)
            }
        }
    }

    #[cfg(target_arch = "wasm32")]
    fn check_root_wire(
        &mut self,
        parts: &HashMap<&str, PartPins<'_>>,
        index: usize,
        wire: &Wire,
    ) -> Result<(), String> {
        let (targets, slot) = self
            .connect_wire(parts, "", index, wire)?
            .expect("strict compilation reports invalid wires as errors");
        let result = crate::netlist::validate_gate_order(&self.nodes);
        // Every candidate starts with the same connections, including after a cycle rejection.
        for target in targets {
            self.nodes[target].sources[slot] = None;
        }
        result.map(|_| ())
    }

    fn connect_wire(
        &mut self,
        parts: &HashMap<&str, PartPins<'_>>,
        path: &str,
        index: usize,
        wire: &Wire,
    ) -> Result<Option<(Range<usize>, usize)>, String> {
        let from = &wire.from;
        let to = &wire.to;
        let source = self.check_endpoint(
            parts
                .get(from.component.as_str())
                .ok_or_else(|| {
                    format!(
                        "wire {index} from: unknown component {path}{}",
                        from.component
                    )
                })
                .and_then(|pins| {
                    pins.outputs.get(from.pin.as_str()).cloned().ok_or_else(|| {
                        format!(
                            "wire {index}: invalid output pin {path}{}.{}",
                            from.component, from.pin
                        )
                    })
                }),
        )?;
        let destination = self.check_endpoint(
            parts
                .get(to.component.as_str())
                .ok_or_else(|| format!("wire {index} to: unknown component {path}{}", to.component))
                .and_then(|pins| {
                    pins.inputs.get(to.pin.as_str()).cloned().ok_or_else(|| {
                        format!(
                            "wire {index}: invalid input pin {path}{}.{}",
                            to.component, to.pin
                        )
                    })
                }),
        )?;
        let (Some(source), Some((target, slot))) = (source, destination) else {
            return Ok(None);
        };
        if source.len() != target.len() {
            self.report(format!(
                "wire {index}: width mismatch from {path}{}.{} ({} bits) to {path}{}.{} ({} bits)",
                from.component,
                from.pin,
                source.len(),
                to.component,
                to.pin,
                target.len()
            ))?;
            return Ok(None);
        }
        if target
            .clone()
            .any(|index| self.nodes[index].sources[slot].is_some())
        {
            self.report(format!(
                "wire {index}: multiple drivers for {path}{}.{}",
                to.component, to.pin
            ))?;
            return Ok(None);
        }
        for (index, source) in target.clone().zip(source) {
            self.nodes[index].sources[slot] = Some(source);
        }
        Ok(Some((target, slot)))
    }

    fn primitive(
        &mut self,
        kind: Kind,
        initial: Option<Signal>,
        location: String,
        linked: bool,
    ) -> Result<PartPins<'a>, String> {
        let index = self.nodes.len();
        self.check_slot_budget(1)?;
        let mut node = ComponentNode::new(location, kind, initial)?;
        if linked {
            match kind {
                Kind::Clock | Kind::Dff => {
                    return Err(format!(
                        "subcircuit component {:?}: referenced circuits must be combinational",
                        node.id
                    ));
                }
                // A boundary input takes the parent's value, including X when unconnected.
                Kind::Input | Kind::Output => {
                    node.kind = Kind::PassThrough;
                    node.initial = Signal::Unknown;
                }
                _ => {}
            }
        }
        self.nodes.push(node);
        Ok(PartPins {
            nodes: Some(index..index + 1),
            inputs: kind
                .input_pins()
                .iter()
                .enumerate()
                .map(|(slot, &pin)| (pin, (index..index + 1, slot)))
                .collect(),
            outputs: kind
                .output_pin()
                .map(|pin| (pin, index..index + 1))
                .into_iter()
                .collect(),
        })
    }

    fn check_slot_budget(&self, width: usize) -> Result<(), String> {
        if self.nodes.len() + width > MAX_SIGNAL_SLOTS {
            return Err("expanded circuit exceeds 4,096 signal slots".into());
        }
        Ok(())
    }

    fn bus(
        &mut self,
        part: &BusComponent,
        location: String,
        linked: bool,
    ) -> Result<PartPins<'a>, String> {
        let width = part.width;
        if !(2..=BIT_PINS.len()).contains(&width) {
            return Err(format!(
                "component {location:?}: bus width must be 2 through 8 bits"
            ));
        }
        self.check_slot_budget(width)?;
        let initial = match &part.initial {
            Some(value) if part.kind == BusKind::Input => value
                .bits(width)
                .map_err(|error| format!("component {location:?}: {error}"))?,
            Some(_) => {
                return Err(format!(
                    "component {location:?}: only INPUT supports an initial bus value"
                ))
            }
            None => vec![Signal::Unknown; width],
        };
        let kind = match (part.kind, linked) {
            (BusKind::Input, false) => Kind::Input,
            (BusKind::Output, false) => Kind::Output,
            _ => Kind::PassThrough,
        };
        let start = self.nodes.len();
        let group = start..start + width;
        for (bit, value) in initial.into_iter().enumerate() {
            let initial = (kind == Kind::Input).then_some(value);
            self.nodes.push(ComponentNode::new(
                format!("{location}[{bit}]"),
                kind,
                initial,
            )?);
        }
        let mut pins = PartPins {
            nodes: None,
            inputs: HashMap::new(),
            outputs: HashMap::new(),
        };
        match part.kind {
            BusKind::Input => {
                pins.nodes = Some(group.clone());
                pins.outputs.insert("out", group);
            }
            BusKind::Output => {
                pins.nodes = Some(group.clone());
                pins.inputs.insert("in", (group, 0));
            }
            BusKind::Split => {
                pins.inputs.insert("in", (group.clone(), 0));
                for (index, name) in group.zip(BIT_PINS) {
                    pins.outputs.insert(name, index..index + 1);
                }
            }
            BusKind::Join => {
                for (index, name) in group.clone().zip(BIT_PINS) {
                    pins.inputs.insert(name, (index..index + 1, 0));
                }
                pins.outputs.insert("out", group);
            }
        }
        Ok(pins)
    }
}

impl<'a> Frame<'a> {
    fn boundary_pins(&self) -> PartPins<'a> {
        let mut pins = PartPins {
            nodes: None,
            inputs: HashMap::new(),
            outputs: HashMap::new(),
        };
        for part in &self.sheet.components {
            let (id, input) = match part {
                Part::Primitive(part) if part.kind == Kind::Input => (part.id.as_str(), true),
                Part::Primitive(part) if part.kind == Kind::Output => (part.id.as_str(), false),
                Part::Bus(part) if part.kind == BusKind::Input => (part.id.as_str(), true),
                Part::Bus(part) if part.kind == BusKind::Output => (part.id.as_str(), false),
                _ => continue,
            };
            let Some(nodes) = self.parts.get(id).and_then(|pins| pins.nodes.clone()) else {
                continue;
            };
            if input {
                pins.inputs.insert(id, (nodes, 0));
            } else {
                pins.outputs.insert(id, nodes);
            }
        }
        pins
    }
}
