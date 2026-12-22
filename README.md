<img src="assets/icon.svg" width="64" height="64" alt="">

# logicSimOnSteroids

A three-state logic circuit simulator that runs as a local MCP server. Ask your MCP client to build a half adder and show it. In a client that supports MCP Apps, click the inputs to see the schematic and outputs update in place. The server and iframe use the same Rust engine compiled to WebAssembly.

The standalone browser editor draws and simulates circuits with the same engine. MCP can inspect, rewire, and test circuits saved in the browser through the local companion. See the [product scope and roadmap](docs/product-scope.md).

## Build and test

Install Node.js 22 and stable Rust with rustup. The npm lockfile includes the wasm-pack and MCPB build tools.

```sh
rustup target add wasm32-unknown-unknown
npm ci
cargo test --locked
npm run test:unit
npm test
npm run build:mcpb
```

`cargo test --locked` covers the gate truth tables, the half adder, the full adder, and the 2-bit counter. `npm run test:unit` builds the engine and runs the editor model's unit tests with the Rust engine as the validator. `npm test` also exercises the companion's save API, tests saved-circuit tools through stdio MCP, and checks the bare-netlist tools with the companion stopped. With desktop Firefox installed, run `npm run test:firefox` to build the Pages site locally, build and save circuits, step and reprogram the saved CPU, verify circuits through MCP, and test the bundled viewer in a sandboxed iframe. The suite runs headless by default so desktop window limits do not shrink the test canvas. Set `FIREFOX_HEADED=1` to watch it run. Set `FIREFOX_BINARY` if Selenium cannot find your Firefox executable.

## Browser editor

Select **Try a half adder** on the Pages site to open an editable example. Turn on both inputs to see `Sum = 0` and `Carry = 1`. Choose **Open blank editor** to start from scratch. To run the site locally, build it with `npm run build:site` and open `dist/site/index.html`.

Open **Signals** in the header to watch a running circuit. On a phone the panel opens over the canvas. Use the pin button beside a signal to keep it in **Live** and **History**. Pins and readings stay in the editor and are never saved with the circuit.

**Live** lists inputs and read-only outputs. Click a single-bit input to toggle it. For a bus, click its value, type the bits and press Enter. Esc cancels the edit. To change one bit at a time, select the input on the canvas and choose `0`, `1` or `X` for each bit in **Live**. Bit 0 is on the right. Known bus values also appear in hexadecimal and unsigned decimal. An `X` marks an unknown bit. A dash means simulation is unavailable. These edits affect only the running simulation.

Select a component or wire to inspect it at the top of **Live**. **Why this value?** highlights the inputs that determine the value, such as the input holding an AND low, and dims unrelated wiring. It follows signals through linked subcircuits and identifies unconnected pins that produce an `X`. A flip-flop shows D, CLK and Q alongside the value of D at the rising edge that last changed Q.

**History** shows the last 64 settled readings as a timing diagram. Clock steps show their step number and edge. Input changes have their own columns. Use the arrows, drag the slider or click a column to review a reading. Reviewing pauses playback and leaves the canvas at its live values. Choose **Latest** to return to the newest reading. Use **Step** or **Play** to continue from there, and **Speed** to choose 1, 2, 4 or 10 steps per second. Resetting or starting a new simulation clears the readings.

The editor fits the circuit when it opens. Press `F` to fit it again. Scroll over a pin to zoom around it, or use **−** and **+** at the top left of the canvas to zoom around the center. Click the percentage to return to 100%. The **Hand tool** beside them pans the sheet from any press, even over a component, without moving or toggling it. Press `H` to turn it on or off, and `Esc` or `V` to turn it off. Hold Space and drag, or drag with the middle mouse button, to pan for a moment. On a touch screen, drag empty canvas with one finger to pan and pinch to zoom.

The dock at the bottom of the canvas places parts. **Input** and **Output** start placing at once. Choose their width, 1 to 8 bits, in the bar above the dock before you click or tap the canvas. **Gates** and **Wiring** open their parts above the dock, and Esc closes them. **Library** opens the sidebar. The placed component gets a default ID that you can type over right away. Shift-click instead to place it without naming it and keep the same part and width waiting for the next click. Double-click a component later to rename it. Drag a component to move it.

Select a component to edit it from the bar above the dock: its width while it has no wires, its value and initial value, and **Rename** and **Delete**. A wired component shows its width with the reason it cannot change. While you drag a component, dashed guides show when its edges, middle or pin rows line up with another part, and it snaps to them so wires between them run straight. Hold Alt to drag freely.

Drag a box from empty canvas to select several components, or Shift-click a component to add or remove it. On a touch screen, hold a finger on empty canvas until the box starts, then drag. `Cmd+A` or `Ctrl+A` selects every component. Drag any selected component to move them together, or press the arrow keys, with Shift for larger steps. The bar above the dock then shows how many are selected and can duplicate them, align them in a row or a column, space three or more evenly, fit them in view (`Shift+F`), or delete them with their wires. Each of these is one undo step.

`Cmd` or `Ctrl` with `C`, `X`, `V` and `D` copies, cuts, pastes and duplicates the selected components. A copy keeps only the wires whose two ends were both copied. It follows the pointer until you click or tap to place it, Shift-click places another copy, and Esc cancels. Pasted components keep their IDs where the circuit has none by that name, and otherwise take the next free number, so a second `XOR1` becomes `XOR2`. A copied subcircuit placement can be pasted into another circuit, but not into its own saved circuit.

The library sidebar has **Components** and **Saved circuits** tabs. Press `A` to search components by name, type or purpose (for example, `DFF` or `bus`). Click a result to preview the symbol, then click or tap the canvas to place it. Esc cancels the preview. From search, use ↑ and ↓ followed by Enter to place beside the selection or near the center of the view. Esc in search clears it, and a second Esc closes the library.

Double-click or right-click the canvas to open the quick picker at the pointer. The component lands where you clicked.

To connect a wire, drag from one pin to another. Pins that can take the wire are ringed, and the reason a pin would be rejected appears before you release. You can also click a pin and then click the other end. Drag from the middle of a wire, or select it and choose **Branch**, to start a new wire that carries the same signal. A wire from an input pin can also end on an existing wire to join its signal. Release a wire on empty canvas to choose a part that fits it: an Output or Input at the wire's width, a Split or Join for a bus, or a saved circuit pin of that width. The part arrives connected. To move a wire, drag the end at its input pin to another pin, or select the wire and drag the end at its output pin. A move the engine rejects keeps the wire as it was. Each of these is one undo step. Rest the pointer on a pin or wire, or focus it with the keyboard, to see its name, direction, width and live value. Click the switch on an INPUT to toggle its live value. New inputs start at `0` and new flip-flops at `X`. Select an INPUT or DFF to set its declared **Initial signal** to `0`, `1`, or `X`.

Press `A` to find a component, `/` to find a saved circuit, `Enter` on the canvas to place the part waiting in view, `Enter` on a pin to start or finish a wire, `T` to toggle the selected input, `F2` to rename, `Delete` to remove the selection, and `Esc` to cancel. Press `Cmd+Z` or `Ctrl+Z` to undo a circuit or layout edit and add `Shift` to redo. The **Undo** and **Redo** buttons do the same. Press `?` to list the editing shortcuts.

The simulation controls in the header show only what the circuit can use. On a phone they float at the top right of the canvas. **Step clock** (`C`) toggles every CLOCK once and appears with **Play** for circuits that contain a CLOCK. **Reset simulation** (`R`) restores declared initial signals and sets all clocks low. It appears when the circuit has an INPUT or CLOCK and the simulation is available. Layout edits preserve the running simulation. Netlist edits restart clocks and flip-flops and carry forward live values for inputs whose declarations stayed the same. Input toggles, clock steps, and resets leave the edit history intact.

**Play** (`P`) steps the clock roughly every half second, or at the speed chosen in **History**. While the clock plays, the button reads **Pause** and is filled, and **Step clock** and `C` are unavailable. Select **Pause** or press `P` to inspect the current signals, step manually, or resume from there. You can move components and change live inputs during playback. Resetting, opening a circuit, applying a netlist edit, or refreshing a changed or invalid linked circuit stops playback. While simulation is unavailable, the clock controls are dimmed and their tooltips explain why.

For a half adder, connect A and B to pins `a` and `b` of both an XOR and an AND. Connect the XOR output to Sum and the AND output to Carry. Toggle A and B to check that Sum is high for exactly one high input and Carry is high for two high inputs.

For a 2-bit counter, place two DFFs named `q0` and `q1` and set both initial signals to `0`. Connect a CLOCK to both `clk` pins. Feed `q0.q` through a NOT into `q0.d`. Feed `q0.q` and `q1.q` into an XOR and connect its output to `q1.d`. Wire `q1.q` to an OUTPUT named `high` and `q0.q` to one named `low`. Starting at `00`, eight clock steps give `01, 01, 10, 10, 11, 11, 00, 00`. Once saved, the same count sequence can be tested through MCP with eight empty input maps.

### Save and reopen a circuit

The circuit title opens the menu for saving, the circuit workspace, Setup and editing shortcuts. A dot after the title marks unsaved changes. **New circuit** (+) opens a blank draft. If an untitled draft already has edits, you can keep it, save it, or explicitly discard only that draft before creating another. Other drafts with unsaved changes stay in the library's **Saved circuits** tab.

Unsaved drafts come back when you reload the page in the same tab, including ones that are not open. The simulation starts fresh, and undo history is not kept. Closing the tab loses them. To throw edits away, choose **Discard draft** in the title menu and confirm. The open circuit goes back to its last saved revision, which needs the circuit workspace to be connected, or to a blank circuit if it was never saved. In the library's **Saved circuits** tab, **Discard** beside a circuit or draft does the same, also for one that is not open.

1. Download the npm package from [Save circuits to a folder](https://david-guerra.github.io/logic-sim-on-steroids/#save-circuits) or build it with `npm run build:site`. Choose an existing folder for the circuit workspace and start the companion.

   ```sh
   npx --yes "--package=/absolute/path/logic-sim-on-steroids.tgz" logic-sim-on-steroids companion "/absolute/path/to/circuits"
   ```

2. With the companion running, open the [hosted editor](https://david-guerra.github.io/logic-sim-on-steroids/editor.html) in desktop Firefox. Open the circuit title menu and select **Circuit workspace**, paste the pairing code from the terminal, and select **Connect**. Allow **Device apps and services** access when Firefox prompts. If you decline, the draft stays on the canvas. You can change the site's permission and retry from **Circuit workspace** in the title menu. [Firefox permission settings](https://support.mozilla.org/en-US/kb/control-personal-device-local-network-permissions-firefox)
3. Choose **Save circuit** from the title menu (or press Cmd/Ctrl+S), enter a circuit name, and save. Use **Open saved circuit** in the title menu to open the Saved library. For a named circuit with edits, select **Save** in the header or press Cmd/Ctrl+S to update it. **Save a copy** asks for a distinct name and opens the new copy while keeping the original draft. Keep the companion running while you open and save files. Only `.json` files in the folder count as circuits. The library's **Saved circuits** tab names any it left out and why: damaged, made by a newer version, too large, not readable, or the same circuit as another file. To get a copied circuit back, keep only one of the files in the folder. Use **Save a copy** to make a separate circuit. The companion listens only on `127.0.0.1:43167` and prints a fresh pairing code each time it starts.

**Circuit workspace** in the title menu shows the active circuit’s save status. Select **Save changes** there to save it against its original base revision. The library's **Saved circuits** tab marks every circuit with unsaved changes. Open a marked circuit to resume its draft. Layout and wiring edits affect save status. Live inputs and clock playback belong to the simulation. Firefox warns before leaving the editor while any draft has unsaved changes. After a reload, connect again to save. **Save changes** still updates the original circuit from the revision the draft started from.

Each time the companion starts, it prints a new pairing code. The editor asks for it the next time you save or open **Circuit workspace** in the title menu. Reconnecting to the same folder keeps your drafts. If the companion serves a different folder and you have unsaved changes, select **Keep draft** to return to pairing, or **Discard and switch** to work in the other folder.

If **Save changes** reports a conflict, each rejected draft stays available in the library's **Saved circuits** tab, marked **Save conflict**. Reconnect to the original workspace and open the draft you want to recover. In **Circuit workspace** in the title menu, enter a new name and select **Save draft as new circuit**, or select **Open latest saved revision** and confirm to discard that draft. Recovery from older editors without a verified workspace can be saved as a new circuit after pairing with the updated companion. If the browser can't store a draft, a message below the header says so. Editing goes on, but save the draft or keep the tab open to retain it.

Each saved circuit is one UTF-8 JSON file in the circuit workspace with `version`, `id`, `revision`, `netlist`, and `positions`. Format version `1` stores the original flat netlist, including declared initial signals. Version `2` adds linked placements. The browser and companion save circuits with bus components or fixed zero as version `3`. The ID and saved revision are UUIDs. The ID survives a file rename within the folder, and each save creates a new revision. The `positions` object maps each component ID to one `{ "x": ..., "y": ... }` position in canvas units. Reopening starts a new simulation from the declared signals with clocks low. Live input, clock, and flip-flop values stay in the current run.

Each sheet supports up to 256 authored components and 512 wires. The browser editor and saved-circuit tools share these limits. The [dense-sheet example](examples/dense-sheet/) generates a saved circuit at both limits and records the Firefox playback measurements.

### Place a saved circuit

After pairing the editor, press `/` or open **Saved circuits** in the Library. Select a circuit to preview its saved layout. Expand the input and output counts to read the pin names and bus widths.

- **Open** edits the circuit as its own draft and keeps the current draft available. Opening the current circuit again loads its latest saved revision if you have no unsaved changes.
- **Place** adds a linked subcircuit. The quick picker also lists the circuits you can place. Nested circuits are allowed. A circuit that would create a recursive reference or that contains a clock or flip-flop at any depth cannot be placed.
- **Reload** updates the list. If the preview and the open drawing use different revisions, choose **Refresh subcircuits** before placing another copy.

The placement takes its input and output pin names from the saved circuit's INPUT and OUTPUT IDs. Connect them using the usual wiring gestures. An unwired placement input reads `X`, and an OUTPUT with no driver inside the saved circuit also reads `X`.

A version `2` or `3` netlist stores each placement as `{ "id": "adder0", "type": "SUBCIRCUIT", "circuitId": "<saved circuit ID>" }`. A wire endpoint names the placement and the child pin, for example `{ "component": "adder0", "pin": "carry_in" }`. Reopening resolves the current saved revisions at every level. If saving a child would break a saved circuit that uses it directly or through nested placements, the workspace reports the affected circuit and rejects the save. Each placement counts toward the expansion limit of 1,024 components and 2,048 wires, including repeated uses of the same saved circuit.

Select **Refresh subcircuits** in the title menu to load the latest saved definitions while keeping your draft, undo history, and base revision. A logic change preserves live inputs and restarts the clocks and flip-flops. A child layout edit leaves the current simulation running.

Select a placement and choose **Open saved circuit** or press **O**. This pauses the parent. Select the placement count below the header or **Used by…** in the title menu to see which saved circuits use this circuit directly and how many times.

Select a parent in the header to return to it. On a phone, the back arrow returns one level. **Circuit path** in the title menu shows every level and the placement you followed. For example, in **Crossroads** you can open **DownLights**, open **When** inside it, then jump straight back to **Crossroads**.

The open circuit starts with the values its placement receives in the parent, and the bar says **Inputs from** that placement. Change an input to try something else. **Restore inputs** or **Reset simulation** brings the parent's values back.

Saving the open circuit changes every placement of it. To change only the placement you followed, select **Make independent** and name the copy. Your unsaved changes move to the copy. You return to the parent, where the placement now uses the copy. Save the parent to keep the new link, or undo to bring the original back. The copy stays in the Library either way.

If the parent is itself placed in other circuits, saving it changes all of those. To keep the change to one place further up, select **Make independent** in the parent too. For example, in **Crossroads** open **DownLights**, then **When**. Making **When** and then **DownLights** independent changes only that traffic light.

Returning restores the parent's draft, view, selection and undo history. Unsaved child drafts stay in the Library. The parent uses the child's latest saved revision and stays paused at the same clock step if the compiled logic is unchanged.

If a definition or wired pin becomes unavailable, the status line shows the cause and simulation pauses. You can move components or select and delete stale wires or placements one at a time. Simulation resumes as soon as the draft is valid again. If a missing definition is restored, select **Refresh subcircuits** again.

### Create a circuit from a selection

Select two or more components and choose **Create circuit** in the selection bar. The dialog lists the inputs and outputs the new circuit will have, one for each signal that enters or leaves the selection. Name it to save it in the Library and put one linked placement where the components were. Selected INPUT and OUTPUT components stay on the sheet. A pin connected to an INPUT or OUTPUT takes its name. Undo brings the components back and leaves the new circuit in the Library.

The selection needs at least one gate or placement and one connected output. It can't include a clock or flip-flop, because a circuit with one can't be placed.

### Run the crossroads

The [crossroads example](examples/crossroads/) draws two crossing streets with output lamps. The traffic lights take turns, a car crosses in each turn, and a 3-bit countdown shows the time left. Copy its six files into your circuit workspace, open **Crossroads**, and select **Play**. The lights, the streets, the countdown, and the logic for the next tick are linked subcircuits.

### Run the saved 4-bit CPU

The [CPU example workspace](examples/4-bit-cpu/) contains the CPU, its wired program, and the linked ALU, adders, and selectors. From the repository root, build the local package and copy the saved circuits into a workspace you can edit.

```sh
npm run build:site
cpu_workspace=$(mktemp -d)
cp examples/4-bit-cpu/*.json "$cpu_workspace/"
npx --yes "--package=$PWD/dist/site/logic-sim-on-steroids.tgz" logic-sim-on-steroids companion "$cpu_workspace"
```

To use the editor from the same build, run `python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/site` in a second terminal and open `http://127.0.0.1:8000/editor.html` in desktop Firefox. Open the circuit title menu and select **Circuit workspace**, enter the companion's pairing code, and select **Connect**. Open **4-bit CPU**, select **Reset simulation**, then use **Step clock** to run `LOAD 14 → ADD 5 → AND 6 → HALT`.

| Clock step | Accumulator | PC | Halted |
| ---: | --- | --- | ---: |
| 0 (reset) | `0000` | `00` | 0 |
| 1 (LOAD) | `1110` | `01` | 0 |
| 3 (ADD) | `0011` | `10` | 0 |
| 5 (AND) | `0010` | `11` | 0 |
| 7 (HALT) | `0010` | `11` | 1 |
| 9 | `0010` | `11` | 1 |

Even clock steps are falling edges and hold all three outputs. In **CPU Program**, each instruction word has a 4-bit operand on lanes 0–3 and a 2-bit opcode on lanes 4–5. The opcodes are `00` for LOAD, `01` for ADD, `10` for AND, and `11` for HALT.

To change the ADD operand, select the CPU’s **Program** placement and choose **Open saved circuit**. On `AddWord`, select and delete the wires to lanes 0 and 1. Connect `Zero.out` to `AddWord.bit0` and `One.out` to `AddWord.bit1`. Select **Save** in the header, wait for the dot after the title to clear, and select the parent's name to go back. Step through the updated program. The accumulator now reads `1110` after LOAD, `0100` after ADD, and `0100` through HALT.

From a [paired MCP client](#use-the-browsers-circuit-workspace-from-mcp), call `list_circuits` to find the CPU's ID and call `test_circuit` with nine empty input maps and the expected outputs for clock steps 1–9. The trace starts at index 0. After the program edit, the CPU revision stays the same and `dependency_revisions` reports the new program revision.

## Install

### Claude Desktop

1. Build the bundle and locate `dist/logic-sim-on-steroids.mcpb`.
2. In Claude Desktop, go to **Settings → Desktop app → Extensions → Manage**. Under **Advanced settings**, choose **Install Extension…** and select the bundle. Older versions list **Extensions** directly under **Settings**.
3. Start a new chat and ask **“Build me a half adder and show it. Start both inputs at 0.”** Toggle A and B. Sum is high when exactly one input is high. Carry is high when both inputs are high.

The interactive view requires a client that mounts MCP Apps and permits WebAssembly in its iframe. Clients with text-only support can read the initial output summary or ask for a trace with `simulate`. See [Anthropic’s local installation guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop).

### npx, editor setup, and GitHub Pages

Build the home page, browser editor, and downloads with `npm run build:site`. Open `dist/site/index.html` and select **Use with an MCP client** for client-specific setup. To publish from this repository, select **GitHub Actions** as the source in **Settings → Pages**. After a push to `main`, the CI workflow runs every suite and then publishes the `dist/site/` it tested. To publish again without a push, run the CI workflow on `main` from the **Actions** tab.

The npx entry point can run from the built tarball without a registry publish.

```sh
npx --yes "--package=$PWD/dist/site/logic-sim-on-steroids.tgz" logic-sim-on-steroids
```

Configure that command as a stdio server in your MCP client. The terminal version of Claude Code displays the text result.

### Use the browser's circuit workspace from MCP

Start the companion as described above. In your MCP client's stdio server configuration, set `LOGIC_SIM_PAIRING_CODE` to the pairing code printed by that companion. Start or restart the stdio server with this environment variable to enable the saved-circuit tools. When the companion restarts, update the code and restart the MCP server so it can reconnect.

## Netlist and tools

A circuit is an object with `components` and `wires` arrays. See the [JSON schema](engine/circuit.schema.json). Each component has a unique, case-sensitive `id` and a `type`. A wire connects `from` and `to` endpoints, each with a `component` ID and a `pin`.

| Component | Input pins | Output pin |
| --- | --- | --- |
| `INPUT`, `CLOCK` | | `out` |
| `OUTPUT` | `in` | |
| `AND`, `OR`, `XOR`, `NAND`, `NOR` | `a`, `b` | `out` |
| `NOT` | `in` | `out` |
| `DFF` | `d`, `clk` | `q` |

Signals are the numbers `0` and `1` or the string `"X"`. Undriven pins read `"X"`. INPUT and DFF values start at `"X"` unless the component sets `initial`. CLOCK starts at `0`. Fan-out is allowed. Each input pin accepts one driver, and feedback must pass through a DFF. The netlist accepts up to 256 components and 512 wires.

- `simulate(circuit, input_sequence)` starts with a fresh circuit. Each entry in the sequence maps INPUT IDs to values and retains omitted inputs. Use an empty object to step without changing the inputs. Each step toggles every CLOCK, settles the gates, samples DFFs simultaneously on known `0 → 1` clock edges, then settles the outputs. Derived rising edges are processed within the same step. If sequential feedback fails to settle after 256 sampling rounds, the tool reports an error. The result is a `trace` array with zero-based `step` numbers and `outputs` maps. The sequence accepts 1–512 steps.
- `show_circuit(circuit)` opens the interactive SVG view and returns a text summary of initial outputs. Input buttons set an unknown input to `1`, then toggle between `0` and `1`. The **Step clock** control advances CLOCK components. Toggling an input can drive a DFF clock pin without advancing the CLOCK components.

For example, pass this payload to `simulate` to invert a signal across three steps.

```json
{
  "circuit": {
    "components": [
      { "id": "A", "type": "INPUT", "initial": 0 },
      { "id": "invert", "type": "NOT" },
      { "id": "Y", "type": "OUTPUT" }
    ],
    "wires": [
      { "from": { "component": "A", "pin": "out" }, "to": { "component": "invert", "pin": "in" } },
      { "from": { "component": "invert", "pin": "out" }, "to": { "component": "Y", "pin": "in" } }
    ]
  },
  "input_sequence": [{}, { "A": 1 }, { "A": "X" }]
}
```

The trace reports `Y` as `1`, `0`, then `"X"`.

### Buses in the browser editor

An input or output with more than one bit is a bus. Choose **Input** or **Output** from the dock or library, then pick its width, 2 through 8 bits, above the dock before placing it. Split bus and Join bus start at 4 bits. You can change the width of a placed input, output, split, or join until you connect it. In the quick picker, set **Bus width** before choosing a multi-bit input, multi-bit output, Split bus, or Join bus. The status line shows the width while you place the part. Connect pins of the same width. Bus wires are thicker than one-bit wires. Select a multi-bit input to edit **Value**, then press Enter to apply the whole value. Use **Initial value** to set what the input reads when opening or resetting the circuit. Values use `0`, `1`, and `X`, most significant bit first, as in `10X0`.

Use a split to access individual bits and a join to combine them. Each lane is labeled with its bit number, starting at `0` for the least significant bit. An unplugged join lane reads `X`. The **Zero** component gives a circuit a constant one-bit input without exposing a new pin when nested.

Saved files with the new components use version 3. Multi-bit `INPUT` and `OUTPUT`, `SPLIT`, and `JOIN` carry a `width` field. A multi-bit `INPUT` can declare an exact-width string in `initial`. A split has one `in` bus pin and scalar outputs named `bit0`, `bit1`, and so on. A join has those scalar inputs and one `out` bus pin. `LOW` has one scalar output named `out`. A placed saved circuit exposes its multi-bit inputs and outputs as named bus pins. Version 1 and 2 saves still load through the workspace.

For example, to test a saved circuit with a 4-bit `A` input and `Result` output, pass `input_sequence: [{"A":"0111"},{"A":"10X0"}]` and `expected_outputs: [{"Result":"0111"},{"Result":"10X0"}]` to `test_circuit`. Single-bit test values use `0`, `1`, or `"X"`.

### Saved-circuit tools

- `list_circuits()` returns `circuits`, a list of names, stable IDs, and current saved revisions in the paired circuit workspace. When files in the folder could not be used, `left_out_files` lists each `file` with the `reason`.
- `inspect_circuit(id)` returns the file's display name and the saved circuit, including its revision, netlist, and layout. The ID still resolves after a file rename within the workspace.
- `replace_wire_driver(id, base_revision, from, to)` replaces the source of the existing wire that drives `to`. Both `from` and `to` use the netlist's `{ component, pin }` format. For a subcircuit endpoint, use the placement ID as `component` and the referenced circuit's OUTPUT or INPUT component ID as `pin`. Pass the revision from `inspect_circuit` as `base_revision`. The companion validates the edit and returns the saved circuit with a new revision and its existing layout. A stale edit returns a tool error with `code: "save_conflict"`, the `current_revision`, and the original arguments in `rejected_edit`. Inspect the current circuit before retrying with its revision.
- `test_circuit(id, input_sequence, expected_outputs)` reads the current saved revision and starts a fresh simulation with the same stepping rules as `simulate`. Provide one map of expected OUTPUT values for each input step. Omit an OUTPUT from the map to skip checking it in that step. The result gives the evaluated `id` and `revision`, an overall `passed` flag, zero-based `failed_steps`, and a `trace` with the actual outputs, expected outputs, and pass status for each step. For a linked circuit, `dependency_revisions` maps each referenced circuit ID to the saved revision used throughout the test.

## Repository

- `engine/` contains the Rust simulator, WASM interface, tests, and netlist schema.
- `server/` registers MCP tools and resources independently of the stdio entry point.
- `ui/` builds the standalone browser editor and the self-contained MCP view. The viewer in `ui/src/app.ts` uses the MCP Apps package and no React or other UI framework. The editor in `ui/src/editor/` uses React, Tailwind CSS, and shadcn/ui. Its `model/` holds the browser draft, selection, interaction, and undo history without React or DOM code. `engine/` runs the Rust engine in a Web Worker, `renderer/` draws the canvas as SVG behind a replaceable interface, `canvas/` turns pointer and keyboard gestures into model commands, and `components/` holds the panels.
- `docs/` contains the static setup page.

See [Contributing](CONTRIBUTING.md) to set up the project, find an issue, and run the checks.

Licensed under the [MIT License](LICENSE).
