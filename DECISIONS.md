# Decisions

What is settled, and why. When a decision changes, rewrite its entry.

## Product

**The website is for trying and sharing. The desktop app gets the rest.** The website draws and simulates, and will open and download a single circuit file. A circuit folder, reusable parts and AI agent access belong to the desktop app. Until that exists, the companion provides the folder and the agent access.

**An AI agent works on the same saved circuits as the author.** It can list, inspect and test them, and change what drives one wire. It cannot create a circuit yet.

**Blue means selected or highlighted, nothing else.** Inputs are drawn in ink. Wires with an unknown value are neutral dashes, and only the `X` takes a warm tone. Signals must read without colour, through weight, dashes and labels.

**Wires route themselves.** Saved circuits hold connections, not wire shapes, because agents write connections without shapes. The router is frozen: fix a crowded area by moving parts.

**Wiring by hand.** Clicking a connected input picks up its wire end. A wire drawn from an input can end on another wire. A part attached from a wire released on empty canvas lines up with a nearby row.

**No rotation yet.** Positions are exactly `{x, y}`, so rotation needs a format change first.

**Accepted gaps.** Screen readers don't hear a focused pin's live value. There is no keyboard way to attach a part from a wire released on empty canvas.

## Saved circuits

**A saved circuit is one JSON file** with a format version, a stable ID, a revision, the netlist and one position per component. The file name is the circuit's name, so renaming the file keeps its ID. Live values, clock state and test runs are never saved.

**Versions 1, 2 and 3 all open.** Version 1 has no linked circuits, version 2 adds them, version 3 adds buses and the constant `LOW`. A newer version is left out of the list with a reason, never changed.

**Every save names the revision it started from.** If the file has changed since, the save is refused, the file stays as it is, and the author keeps the draft to save as a copy. Nothing is merged automatically.

**Drafts belong to a folder, not to a pairing code.** The companion gives each folder a stable ID, so a restart keeps the drafts and another folder never receives them. There is one draft per saved circuit. Unsaved drafts live in the tab's session storage and survive a reload, not closing the tab.

## Linked circuits

**A placement always follows the latest saved revision** of its circuit, so one fix reaches every use. Copying on placement would repeat every fix by hand, and pinned revisions would need every parent updated.

**Making a placement independent copies one circuit**, the open one, and changes the link in its direct parent only. Copying the whole path leaves copies nobody asked for.

**A save can't break a circuit that uses it.** Removing or renaming a pin that a dependent circuit has wired is refused, and so is a circuit that contains itself.

**A test result names the revisions it used**, including those of linked circuits, because a circuit can change behaviour while its own revision stays the same.

## How it is built

**One engine, one set of rules.** Rust checks and simulates every circuit, for the editor and for agents. It knows nothing about storage or screens. Linked circuits are compiled into one graph, so feedback across pins is caught by the same check.

**The companion owns every write.** The editor and the MCP server both save through it, which is what makes the revision check safe. It listens only on this computer, and needs the pairing code it prints at each start.

**React draws the panels, a separate renderer draws the circuit.** The renderer is SVG today and can be replaced by a faster one without touching the editor's model, which uses neither React nor the DOM. The in-chat viewer uses no framework.

**The simulator runs in a worker** and answers in messages, so a large circuit doesn't freeze the page. GitHub Pages can't send the headers shared memory needs.

**A circuit holds up to 256 components and 512 wires.** Measured with the 4-bit CPU and a dense sheet, which stay responsive at that size.
