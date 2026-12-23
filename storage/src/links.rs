use crate::circuit_file::SavedCircuit;
use crate::index::{Circuits, Entry};
use logic_circuit_engine::{InspectableNetlist, Netlist, ResolvedNetlist, Simulator};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::collections::{BTreeSet, HashSet};

pub fn definitions(circuit: &SavedCircuit, circuits: &Circuits) -> Map<String, Value> {
    let placed = circuit.placed_ids().map(str::to_owned).collect();
    resolve(placed, circuits, Some(&circuit.id))
}

pub fn resolve(
    mut pending: Vec<String>,
    circuits: &Circuits,
    root_id: Option<&str>,
) -> Map<String, Value> {
    let mut found = Map::new();
    let mut seen = HashSet::new();
    while let Some(id) = pending.pop() {
        if root_id == Some(&id) || !seen.insert(id.clone()) {
            continue;
        }
        let Some(Entry { name, circuit, .. }) = circuits.get(&id) else {
            continue;
        };
        pending.extend(circuit.placed_ids().map(str::to_owned));
        found.insert(
            id,
            json!({ "name": name, "revision": circuit.revision, "netlist": circuit.netlist }),
        );
    }
    found
}

fn hierarchy(circuit: &SavedCircuit, circuits: &Circuits) -> Value {
    let netlists: Map<_, _> = definitions(circuit, circuits)
        .into_iter()
        .map(|(id, mut definition)| (id, definition["netlist"].take()))
        .collect();
    json!({ "root": circuit.netlist, "rootId": circuit.id, "definitions": netlists })
}

pub fn problem(circuit: &SavedCircuit, circuits: &Circuits) -> Option<String> {
    let checked = if circuit.version == 1 {
        Netlist::deserialize(&circuit.netlist)
            .map_err(|error| format!("Invalid circuit: {error}"))
            .and_then(Simulator::new)
    } else {
        ResolvedNetlist::deserialize(hierarchy(circuit, circuits))
            .map_err(|error| format!("Invalid resolved circuit: {error}"))
            .and_then(Simulator::from_resolved)
    };
    checked.err()
}

fn every_problem(circuit: &SavedCircuit, circuits: &Circuits) -> Vec<String> {
    match InspectableNetlist::deserialize(hierarchy(circuit, circuits)) {
        Ok(netlist) => netlist.problems(),
        Err(error) => vec![format!("Invalid resolved circuit: {error}")],
    }
}

pub fn with_dependents(circuits: &Circuits, id: &str) -> BTreeSet<String> {
    let mut affected = BTreeSet::from([id.to_owned()]);
    loop {
        let known = affected.len();
        for Entry { circuit, .. } in circuits.values() {
            if circuit.placed_ids().any(|placed| affected.contains(placed)) {
                affected.insert(circuit.id.clone());
            }
        }
        if affected.len() == known {
            return affected;
        }
    }
}

pub fn broken_dependent(before: &Circuits, after: &Circuits, id: &str) -> Option<String> {
    let mut dependents = with_dependents(before, id);
    dependents.remove(id);
    dependents.iter().find_map(|dependent| {
        let Entry { name, circuit, .. } = &before[dependent];
        let problem_after = problem(circuit, after)?;
        let new_problem = if problem(circuit, before).is_none() {
            problem_after
        } else {
            let known = every_problem(circuit, before);
            every_problem(circuit, after)
                .into_iter()
                .find(|problem| !known.contains(problem))?
        };
        Some(format!("Saved circuit {name}: {new_problem}"))
    })
}
