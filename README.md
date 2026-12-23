<img src="site/icon.svg" width="64" height="64" alt="">

# Flipflop

The agentic canvas for logic simulation.

Draw a circuit in the browser and watch it run as you wire it. Place saved circuits inside other circuits, carry values on buses, step or play the clock, and see how each value came about. An AI agent can inspect, rewire and test the same circuits through MCP.

**[Try it in the browser](https://david-guerra.github.io/flipflop/)**

## Save circuits to a folder

The website draws and simulates on its own. To save circuits as files, use desktop Firefox, start the companion on your computer and connect the editor to it. The [home page](https://david-guerra.github.io/flipflop/#save-circuits) has the download and the steps. `examples/` has a 4-bit CPU and a pair of traffic lights to open.

## Use it from an AI app

The same download is an MCP server. `simulate` and `show_circuit` work on their own. `list_circuits`, `inspect_circuit`, `replace_wire_driver` and `test_circuit` use the companion's folder. The home page has the setup for Claude Desktop, Claude Code and other clients.

## Work on it

You need Node.js 22, Rust through rustup, and Firefox for the browser tests. The Mac app also needs Apple's command line tools (`xcode-select --install`).

```sh
npm ci
npm run build
python3 -m http.server 8000 --bind 127.0.0.1 --directory dist/site
```

Then open <http://127.0.0.1:8000>. `node dist/stdio.mjs companion <folder>` starts the companion.

`npm run app` builds the editor as a Mac app and opens it. The app is new: it draws and simulates, but can't save to a folder yet.

| Command | What it does |
| --- | --- |
| `npm run check` | Rules, types, unit tests and Rust tests |
| `npm test` | All of that, then the companion, MCP and Firefox tests, in about 5 minutes |
| `npm run build && npm run test:app` | Builds the Mac app and tests it in its own window |

Each part has its own folder: `engine` simulates, `format` defines a saved circuit, `editor` is the drawing app, `companion` saves files, `mcp` serves AI apps, `desktop` is the window of the Mac app, and `site` is the home page.

[AGENTS.md](AGENTS.md) has the rules for changes, [DECISIONS.md](DECISIONS.md) what is settled and why, and [GLOSSARY.md](GLOSSARY.md) the words we use.

Report a security problem privately through the repository's Security tab.

[MIT License](LICENSE)
