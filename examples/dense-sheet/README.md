# Dense sheet

From the repository root, build the local editor and generate a saved circuit in a new workspace.

```sh
npm run build:site
dense_workspace=$(mktemp -d)
node examples/dense-sheet/generate.mjs > "$dense_workspace/Dense sheet.json"
node dist/stdio.mjs companion "$dense_workspace"
```

Serve `dist/site` with `python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/site` in a second terminal. Open `http://127.0.0.1:8000/editor.html` in desktop Firefox, enter the companion's pairing code under **Circuit workspace** in the title menu, then open **Dense sheet** from the library's **Saved circuits** tab.

The sheet contains 32 tiles with 256 authored components and 512 wires. Each tile has a CLOCK, a toggling DFF, gates, and a seven-bit output. Select **Step clock** or **Play**. `Result1` starts at `X000100` and cycles through `X110011`, `X101010`, `X101101`, and `X000100`. The leading bit is undriven. Firefox's 50% page zoom shows more of the sheet during playback.

## Limits

| Resource | Before #20 | After #20 |
| --- | ---: | ---: |
| Authored components per sheet | 128 | 256 |
| Authored wires per sheet | 256 | 512 |
| Expanded components per circuit | 1,024 | 1,024 |
| Expanded wires per circuit | 2,048 | 2,048 |
| Expanded signal slots per circuit | 4,096 | 4,096 |
| Companion request and saved file size | 256 KiB | 256 KiB |

The flat MCP schema advertises the same authored limits. Its input maps and the saved-circuit tool's input and expected output maps support up to 256 named values per step, enough for a full sheet. The engine still validates which names and values are valid for that circuit.

## Firefox measurements

Build the Pages site and run the opt-in measurement on desktop Firefox. Close any companion using the test port before running the test. The browser, companion, and MCP client each use the current build.

```sh
npm run build:site
DENSE_SHEET_MEASURE=target node --test --test-name-pattern='Firefox measures dense-sheet playback' ui/test/firefox.test.mjs
```

To reproduce the before-and-after comparison, build `df261d4` with the current `ui/test/firefox.test.mjs` and `ui/test/dense-measurement.mjs` copied into the checkout. Run the same command on both builds. The harness prints the measurements before checking the four historical thresholds.

For wire starts, the harness removes the last tile's output wire so the engine has room to accept a prospective connection. Pause, pan, and zoom use the full sheet. A separate Firefox regression opens, saves, reopens, and steps the full 512-wire sheet and checks the same saved revision through MCP. It adds one component or one wire in separate fixtures to verify that both clients reject each excess independently.

The harness starts playback and waits for `Result1` to change before each of 30 wire-start samples and 30 Pause samples. It holds a pointer press on `Clock1.out` until `Join1.bit6` is marked eligible. It measures each latency from the input event through the first animation frame after a frame sees the expected target marker or button text.

For navigation, the harness starts at the circuit origin with editor zoom at 100%. For pan, it runs six alternating 640 CSS pixel smooth horizontal scrolls and records the intervals between frames in which the canvas scroll offset changes. For zoom, it drives 120 visual viewport scale changes in five ramps from 1× to 1.3× and back with Firefox's `setResolutionAndScaleTo` test API. It records the intervals between animation frames in which the scale changes. On builds with editor zoom, the harness also dispatches 120 wheel events over a fixed canvas point, alternating direction every 12 frames. This measures the editor zoom path separately from Firefox visual zoom. These frame timings serve as proxies for painted feedback. Firefox page zoom stays at 50% throughout. The harness reports nearest-rank p95 and checks the four thresholds. [Firefox visual zoom test API](https://searchfox.org/firefox-main/source/dom/interfaces/base/nsIDOMWindowUtils.idl)

### Historical runs from #20

Firefox 162.0 ran in a 1240 × 900 desktop window on a MacBook Air (Mac16,12) with an Apple M4, 16 GB of RAM, and macOS 27.0.1. At 50% zoom Firefox reported a 2480 × 1630 CSS pixel page viewport and a 2480 × 1554 CSS pixel canvas viewport. The original build paused simulation with `a circuit needs 1–128 components and at most 256 wires` when it opened the 256-component, 512-wire sheet. MCP `test_circuit` reported the same limit.

| Build | Authored components | Wires for wire start / Pause and pan | Components fully in view at the origin | Wire start p95 | Pause p95 | Horizontal pan frame interval p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Original `c72168b` | 128 | 255 / 256 | 96 | 133.2 ms | 31.4 ms | 16.8 ms (247 intervals) |
| Raised sheet limits | 256 | 511 / 512 | 132 | 409.0 ms | 30.6 ms | 17.0 ms (243 intervals) |

### Profiling the target sheet

The Firefox Profiler sampled the page and the circuit worker every 0.5 ms during five wire starts on `df261d4`. The worker repeatedly serialized and compiled the resolved netlist, once for each candidate pin. Rust now expands the draft once per preview and tests each prospective wire independently with the existing connection and cycle checks.

The zoom profile showed time in Firefox painting and reflow. Hiding component groups outside the viewport in an isolated probe brought the continuous visual zoom interval to 16.7 ms p95. The SVG renderer now skips painting components beyond a viewport margin. It keeps focusable controls in document order and shows a focused component as Firefox scrolls it into view. It also avoids rewriting unchanged signal labels and painting unused wire hit strokes. [Firefox responsiveness ticket #21](https://github.com/david-guerra/logic-sim-on-steroids/issues/21)

### Before and after

Both runs used Firefox 162.0 on the MacBook Air and viewport described above. At the origin, 132 of 256 component handles were fully in view. The wire gesture used 511 wires. The rest of the measurements used all 512 wires.

| Build | Wire start p95 (30 samples) | Pause p95 (30 samples) | Pan frame interval p95 | Zoom frame interval p95 (119 intervals) |
| --- | ---: | ---: | ---: | ---: |
| Before `df261d4` | 417.0 ms | 22.0 ms | 17.1 ms (242 intervals) | 33.3 ms |
| After batched validation and offscreen rendering | 50.0 ms | 26.0 ms | 17.1 ms (248 intervals) | 16.7 ms |
| Target | ≤100 ms | ≤100 ms | ≤33 ms | ≤33 ms |

The saved CPU regression exercises 26 authored components and 48 wires at the root, with 244 components and 408 wires counted across linked placements. It steps the CPU, runs it with Play and Pause, edits the linked program, and verifies both program traces through MCP. The editor model separately drives a slow clock step and checks that Pause lets that step finish and prevents further automatic steps from queuing.

### Canvas navigation in #36

Headless Firefox 162.0 at 50% page zoom and 100% editor zoom showed 120 of 256 components in a 2412 × 1400 CSS pixel canvas. The historical desktop run above showed 132, so the timings compare different visible workloads. The isolated run met all four thresholds. A concurrent run with other Firefox tests reached 33.3 ms for both zoom measurements.

| p95 | Historical desktop | Headless #36 |
| --- | ---: | ---: |
| Wire start | 50.0 ms | 50.0 ms |
| Pause | 26.0 ms | 31.0 ms |
| Horizontal pan | 17.1 ms | 16.7 ms |
| Firefox visual zoom | 16.7 ms | 16.7 ms |
| Editor wheel zoom | Unavailable | 16.7 ms |

### Contextual simulation controls in #41

Headless Firefox 162.0.1 measured both builds in one session at 50% page zoom and 100% editor zoom. Both builds showed 110 of 256 components in a 2192 × 1432 CSS pixel canvas. The Pause samples now read the control's label without its icon and key hint. The first run after the change followed the full Firefox suite directly. Two later runs matched the earlier build. All runs met the four thresholds.

| p95 | Before `1e91e5f` | After, run 1 | After, run 2 | After, run 3 |
| --- | ---: | ---: | ---: | ---: |
| Wire start | 50.0 ms | 66.0 ms | 50.0 ms | 50.0 ms |
| Pause | 30.0 ms | 30.0 ms | 29.0 ms | 32.0 ms |
| Horizontal pan | 16.7 ms | 16.7 ms | 16.7 ms | 16.7 ms |
| Firefox visual zoom | 16.7 ms | 16.7 ms | 16.8 ms | 16.7 ms |
| Editor wheel zoom | 17.0 ms | 17.4 ms | 17.2 ms | 17.2 ms |
