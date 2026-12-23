use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use uuid::Uuid;

pub const MAX_BYTES: usize = 256 * 1024;
pub const DAMAGED: &str = "Damaged, or not a saved circuit.";
const NEWEST_VERSION: f64 = 3.0;

#[derive(Clone, Deserialize)]
pub struct Contents {
    pub netlist: Value,
    pub positions: Map<String, Value>,
}

#[derive(Clone, Serialize)]
pub struct SavedCircuit {
    pub version: u8,
    pub id: String,
    pub revision: String,
    pub positions: Map<String, Value>,
    pub netlist: Value,
}

#[derive(Deserialize)]
struct CircuitFile {
    version: f64,
    id: String,
    revision: String,
    #[serde(flatten)]
    contents: Contents,
}

#[derive(Deserialize)]
struct Shape {
    components: Vec<Part>,
    #[serde(rename = "wires")]
    _wires: Vec<Wire>,
}

#[derive(Deserialize)]
struct Part {
    id: String,
    #[serde(rename = "type")]
    kind: String,
    #[serde(rename = "circuitId")]
    circuit_id: Option<String>,
    width: Option<Value>,
}

#[derive(Deserialize)]
struct Wire {
    #[serde(rename = "from")]
    _from: Pin,
    #[serde(rename = "to")]
    _to: Pin,
}

#[derive(Deserialize)]
struct Pin {
    #[serde(rename = "component")]
    _component: String,
    #[serde(rename = "pin")]
    _pin: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Point {
    x: f64,
    y: f64,
}

impl Contents {
    pub fn oldest_version(&self) -> Result<u8, &'static str> {
        const UNREADABLE: &str = "The circuit is not complete.";
        let Shape { components, .. } = Shape::deserialize(&self.netlist).map_err(|_| UNREADABLE)?;
        let is_placement = |part: &Part| part.kind == "SUBCIRCUIT";
        if components
            .iter()
            .any(|part| is_placement(part) && part.circuit_id.is_none())
        {
            return Err(UNREADABLE);
        }
        let is_on_sheet =
            |point| Point::deserialize(point).is_ok_and(|Point { x, y }| x >= 0.0 && y >= 0.0);
        if !self.positions.values().all(is_on_sheet) {
            return Err(UNREADABLE);
        }
        if self.positions.len() != components.len()
            || !components
                .iter()
                .all(|part| self.positions.contains_key(&part.id))
        {
            return Err("Provide one position for every component ID.");
        }
        let uses_buses = |part: &Part| {
            part.width.is_some() || ["SPLIT", "JOIN", "LOW"].contains(&part.kind.as_str())
        };
        Ok(if components.iter().any(uses_buses) {
            3
        } else if components.iter().any(is_placement) {
            2
        } else {
            1
        })
    }
}

impl SavedCircuit {
    pub fn read(json: &[u8]) -> Result<Self, &'static str> {
        let value: Value = serde_json::from_slice(json).map_err(|_| DAMAGED)?;
        if value["version"]
            .as_f64()
            .is_some_and(|version| version > NEWEST_VERSION)
        {
            return Err("Made by a newer version. Update Flipflop to use it.");
        }
        let CircuitFile {
            version,
            id,
            revision,
            contents,
        } = CircuitFile::deserialize(&value).map_err(|_| DAMAGED)?;
        let oldest = contents.oldest_version().map_err(|_| DAMAGED)?;
        let is_id = |text: &str| {
            Uuid::try_parse(text).is_ok_and(|id| id.to_string() == text.to_lowercase())
        };
        if ![1.0, 2.0, 3.0].contains(&version)
            || version < f64::from(oldest)
            || !is_id(&id)
            || !is_id(&revision)
        {
            return Err(DAMAGED);
        }
        let Contents { netlist, positions } = contents;
        Ok(Self {
            version: version as u8,
            id,
            revision,
            positions,
            netlist,
        })
    }

    pub fn placed_ids(&self) -> impl Iterator<Item = &str> {
        self.netlist["components"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|part| part["type"] == "SUBCIRCUIT")
            .filter_map(|part| part["circuitId"].as_str())
    }
}
