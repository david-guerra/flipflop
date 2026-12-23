mod hierarchy;
mod netlist;
mod simulation;

pub use hierarchy::{InspectableNetlist, ResolvedNetlist};
pub use netlist::{CircuitValue, Netlist, Signal};
pub use simulation::{Simulator, Snapshot};

#[cfg(test)]
mod tests;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(test)]
mod hierarchy_tests;
