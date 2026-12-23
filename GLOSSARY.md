# Glossary

The editor, the simulator and the MCP tools share these words.

**Flipflop**

This product. One word, capital F.

**Flip-flop**

The part that remembers one bit, with a hyphen. `DFF` in a netlist.

**Netlist**

The components of a circuit and the wires that connect their pins. A component can declare an initial signal where its type allows one.

**Layout**

The arrangement of components on the circuit canvas.

**Saved circuit**

A circuit persisted with its layout and a stable identity that the browser editor and MCP can use to refer to it.

**Subcircuit**

A placement of a saved circuit inside another circuit, where it acts as one component whose pins are the saved circuit's INPUT, CLOCK and OUTPUT components. It follows that circuit's saved revisions.
_Avoid_: reusable component, chip, module, instance

**Parent circuit**

A circuit that directly contains a particular subcircuit placement.

**Dependent circuit**

A circuit that uses a particular saved circuit through a direct placement or a chain of nested subcircuits.

**Circuit workspace**

A local folder of saved circuits. The Mac app opens it directly, and AI agents use it through the app. The website's editor and its MCP server share it through the companion.

**Saved revision**

A committed version of a saved circuit.

**Browser draft**

The unsaved version of a circuit being edited in the browser. For an existing saved circuit, it starts from a saved revision. With unsaved changes, it survives a reload of its tab but not closing it. In the Mac app it survives quitting.

**Example circuit**

A circuit provided with the editor to demonstrate how it works. Opening it starts a fresh browser draft that can be edited and saved as a new circuit, unless the tab holds an untitled draft with unsaved changes. That draft opens instead.

**Save conflict**

A proposed change based on a saved revision that has since been replaced.

**Bus**

A wire carrying several ordered signal bits between pins of the same width. Each bit can be `0`, `1`, or `X`. Written out, the highest bit comes first and bit 0 is on the right.

**Declared initial signal**

A starting value recorded in the netlist for an INPUT or DFF. It can be a single bit or a multi-bit value on a bus input. It applies when a simulation starts or resets.

**Simulation state**

The current signal values in a simulation run, including input values, clock levels, and values held by flip-flops.

**Clock step**

One simulation action that toggles every CLOCK component of the open circuit once and settles the circuit, including flip-flop sampling on known `0 → 1` clock edges. Clocks inside its subcircuits follow the wires on their pins.

**Clock playback**

Automatic repetition of clock steps that can be paused and resumed from the current simulation state.

**Signal history**

The settled readings of the current simulation run in the browser editor, one for each clock step or input change. Reset and every new run start a new history. It is not saved.
