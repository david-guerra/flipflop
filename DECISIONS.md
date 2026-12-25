# Decisions

What is settled, and why. When a decision changes, rewrite its entry.

## Product

**The website is for trying and sharing. The desktop app gets the rest.** The website draws and simulates, and will open and download a single circuit file. A circuit folder, reusable parts and AI agent access belong to the desktop app, which becomes the main app. The app has all three. The companion still provides the folder and the agent access for the website, until it goes away.

**The desktop app is for the Mac.** Whoever wants it builds it from this repo. It isn't signed with a paid Apple account, and nothing we ship gets around the step where macOS asks to allow such an app once.

**An AI agent works on the same saved circuits as the author.** It can list, inspect and test them, and change what drives one wire. It cannot create a circuit yet. The app aims to be agent native: when two designs are otherwise equal, take the one that serves agents better.

**Blue means selected or highlighted, nothing else.** Inputs are drawn in ink. Wires with an unknown value are neutral dashes, and only the `X` takes a warm tone. A wire that another program just changed glows green for a few seconds, so nobody takes it for the selection. Signals must read without colour, through weight, dashes and labels.

**Wires route themselves.** Saved circuits hold connections, not wire shapes, because agents write connections without shapes. The router is frozen: fix a crowded area by moving parts. It runs on every frame of a drag, so it has to stay fast.

**Wiring by hand.** Clicking a connected input picks up its wire end. A wire drawn from an input can end on another wire. A part attached from a wire released on empty canvas lines up with a nearby row.

**A new flip-flop starts at 0**, like a new input. From X, a T flip-flop would stay X forever, because the opposite of unknown is still unknown.

**No rotation yet.** Positions are exactly `{x, y}`, so rotation needs a format change first.

**Accepted gaps.** Screen readers don't hear a focused pin's live value. There is no keyboard way to attach a part from a wire released on empty canvas.

## Saved circuits

**A saved circuit is one JSON file** with a format version, a stable ID, a revision, the netlist and one position per component. The file name is the circuit's name, so renaming the file keeps its ID. Live values, clock state and test runs are never saved.

**Versions 1, 2 and 3 all open.** Version 1 has no linked circuits, version 2 adds them, version 3 adds buses and the constant `LOW`. A newer version is left out of the list with a reason, never changed.

**One bad file never hides the others.** A file that can't be used is left out and named with the reason. When two files hold the same circuit, both are left out, because nothing says which one the author means.

**Different versions of the editor and the companion work together.** A new companion feature gets its own route, and a missing route means an older companion. Drafts stored by an older editor still open. That is why the storage keys, the workspace header and the companion's temporary folders still say `logic-sim`, from the product's first name.

**Every save names the revision it started from.** If the file has changed since, the save is refused, the file stays as it is, and the author keeps the draft to save as a copy. Nothing is merged automatically.

**In the app, an open circuit follows its file.** When an AI agent or another program saves a newer revision, the window shows it within about a second. This is one step that undo takes back, and a logic change restarts the run, like the author's own edit. It never interrupts: a drag, a rename or an open dialog comes first. A draft with unsaved changes stays as it is, and a notice offers the newer version. A deleted file changes nothing on screen, and the next save says so. The window asks the folder for its revisions every second instead of watching for file events, because that is less code and can't miss a change.

**Drafts belong to a folder.** Each folder has a stable ID, so a restart keeps the drafts and another folder never receives them. The app opens the last folder by itself and still knows it after a move or a new name, but the author has to choose it again. A copy of a folder is a different folder. There is one draft per saved circuit. Unsaved drafts live in the tab's session storage and survive a reload, not closing the tab. The app has one window and no tabs, so it keeps them in local storage, where they survive quitting.

## Linked circuits

**A placement always follows the latest saved revision** of its circuit, so one fix reaches every use. Copying on placement would repeat every fix by hand, and pinned revisions would need every parent updated.

**A placed circuit can remember.** Its CLOCK becomes a pin that the parent wires, so the parent decides when its flip-flops capture. Opened alone, it still has its own clock. Every placement keeps its own bits.

**Opening a placement shows its values at the parent's current moment**, including its stored bits, as a private copy. Stepping inside changes nothing outside. A clock that the parent hasn't wired starts at 0 inside, so the part can still be tried.

**A logic change to a saved circuit restarts the circuits that use it**, because bits kept from the old logic could form a state the new logic can never reach. A layout change keeps the run.

**Making a placement independent copies one circuit**, the open one, and changes the link in its direct parent only. Copying the whole path leaves copies nobody asked for.

**A save can't break a circuit that uses it.** Removing or renaming a pin that a dependent circuit has wired is refused, and so is a circuit that contains itself.

**A test result names the revisions it used**, including those of linked circuits, because a circuit can change behaviour while its own revision stays the same.

## How it is built

**One engine, one set of rules.** Rust checks and simulates every circuit, for the editor and for agents. It knows nothing about storage or screens. The checks in `format/` and `storage/` only make a file safe to read. Linked circuits are compiled into one graph, so feedback across pins is caught by the same check.

**One set of folder rules owns every write.** `storage/` holds it in Rust, for the app's window and for AI agents. Each save locks the folder, reads it again, checks the revision, writes a hidden copy beside the circuit and then moves it into place. So nobody reads half a file, and two programs can't overwrite each other's save.

**The app's program also serves AI agents.** Started as `flipflop mcp`, it opens no window and answers one AI app through standard input and output. It looks up the folder the app opened last on every call, so it follows the window and works while the app is closed. It has no port and no pairing code, because a program that can start it can read the folder anyway.

**The companion keeps its own copy of these rules until the app replaces it.** The website's editor and its MCP server both save through it. That server describes the tools a second time, and a test keeps the two descriptions the same. It doesn't take the app's lock, so the app and the companion can lose a save if both save the same circuit within the same few milliseconds. It listens only on this computer, and needs the pairing code it prints at each start.

**React draws the panels, a separate renderer draws the circuit.** The renderer is SVG today and can be replaced by a faster one without touching the editor's model, which uses neither React nor the DOM. The in-chat viewer uses no framework.

**The simulator runs in a worker** and answers in messages, so a large circuit doesn't freeze the page. GitHub Pages can't send the headers shared memory needs.

**The editor and the in-chat viewer are one HTML file each,** with the engine and worker inside. They run from any static host, and the viewer's sandbox can't fetch anything. The website and the app show the same editor file, which asks at the start where it runs. The Firefox tests therefore test what the app ships.

**Only a tested site is published.** GitHub builds once, runs every suite on that build and publishes the same files, from `main` only. The Mac app is built from the same files and tested in its own window, beside the browser tests.

**A circuit holds up to 256 components and 512 wires.** Measured with the 4-bit CPU and a dense sheet, which stay responsive at that size. With its linked circuits expanded, a circuit holds up to 1,024 components, 2,048 wires and 4,096 signals.
