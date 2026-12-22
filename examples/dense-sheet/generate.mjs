// Write a saved circuit to stdout so it can be placed in any circuit workspace.
const tiles = 32;
const components = [];
const wires = [];
const positions = {};

for (let tile = 1; tile <= tiles; tile++) {
  const left = 32 + ((tile - 1) % 4) * 810;
  const top = 60 + Math.floor((tile - 1) / 4) * 285;
  function part(name, type, x, y, options = {}) {
    const component = `${name}${tile}`;
    components.push({ id: component, type, ...options });
    positions[component] = { x: left + x, y: top + y };
    return component;
  }
  function wire(source, target, pin, output = "out") {
    wires.push({ from: { component: source, pin: output }, to: { component: target, pin } });
  }

  const clock = part("Clock", "CLOCK", 0, 0);
  const flip = part("Flip", "DFF", 155, 0, { initial: 0 });
  const invert = part("Invert", "NOT", 310, 0);
  const xor = part("Xor", "XOR", 0, 132);
  const and = part("And", "AND", 155, 132);
  const or = part("Or", "OR", 310, 132);
  const join = part("Join", "JOIN", 485, 28, { width: 7 });
  const result = part("Result", "OUTPUT", 650, 28, { width: 7 });

  wire(clock, flip, "clk");
  wire(flip, invert, "in", "q");
  wire(invert, flip, "d");
  for (const gate of [xor, and, or]) {
    wire(clock, gate, "a");
    wire(flip, gate, "b", "q");
  }
  for (const [bit, source] of [clock, flip, invert, xor, and, or].entries()) {
    wire(source, join, `bit${bit}`, source === flip ? "q" : "out");
  }
  // The unwired high bit gives each tile a visible eligible target for a wire gesture.
  wire(join, result, "in");
}

console.log(JSON.stringify({
  version: 3,
  id: "9b104365-ff06-4162-b73e-8ec408d8b526",
  revision: "d7e67da9-d799-4be6-acc8-b46f94ac6623",
  netlist: { components, wires },
  positions,
}));
