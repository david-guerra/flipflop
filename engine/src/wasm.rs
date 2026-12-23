use crate::{hierarchy::InspectableNetlist, netlist::Wire, ResolvedNetlist, Simulator};
use serde::{de::DeserializeOwned, Serialize};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct CircuitSimulator(Simulator);

#[wasm_bindgen]
impl CircuitSimulator {
    #[wasm_bindgen(constructor)]
    pub fn new(circuit_json: &str) -> Result<CircuitSimulator, JsError> {
        let netlist = decode(circuit_json, "circuit")?;
        Simulator::new(netlist)
            .map(Self)
            .map_err(|error| JsError::new(&error))
    }

    pub fn from_resolved(hierarchy_json: &str) -> Result<CircuitSimulator, JsError> {
        let hierarchy = decode(hierarchy_json, "resolved circuit")?;
        Simulator::from_resolved(hierarchy)
            .map(Self)
            .map_err(|error| JsError::new(&error))
    }

    pub fn inspect_hierarchy(hierarchy_json: &str) -> Result<String, JsError> {
        let hierarchy: InspectableNetlist = decode(hierarchy_json, "resolved circuit")?;
        encode(&hierarchy.problems())
    }

    pub fn check_wires(hierarchy_json: &str, candidates_json: &str) -> Result<String, JsError> {
        let hierarchy: ResolvedNetlist = decode(hierarchy_json, "resolved circuit")?;
        let candidates: Vec<Wire> = decode(candidates_json, "candidate wires")?;
        let reasons = hierarchy
            .check_wires(&candidates)
            .map_err(|error| JsError::new(&error))?;
        encode(&reasons)
    }

    pub fn snapshot(&self) -> Result<String, JsError> {
        encode(&self.0.snapshot_values())
    }

    pub fn restore(&mut self, levels_json: &str) -> Result<(), JsError> {
        self.0.restore(&decode(levels_json, "stored levels")?);
        Ok(())
    }

    pub fn same_graph(&self, other: &CircuitSimulator) -> bool {
        self.0.same_graph(&other.0)
    }

    pub fn update(&mut self, input_json: &str, advance_clock: bool) -> Result<String, JsError> {
        let inputs = decode(input_json, "input updates")?;
        let snapshot = self
            .0
            .update_values(&inputs, advance_clock)
            .map_err(|error| JsError::new(&error))?;
        encode(&snapshot)
    }
}

fn decode<T: DeserializeOwned>(json: &str, what: &str) -> Result<T, JsError> {
    serde_json::from_str(json).map_err(|error| JsError::new(&format!("Invalid {what}: {error}")))
}

fn encode<T: Serialize>(value: &T) -> Result<String, JsError> {
    serde_json::to_string(value).map_err(|error| JsError::new(&error.to_string()))
}
