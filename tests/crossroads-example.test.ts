import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";
import { openWorkspace } from "../companion/workspace";
import { createSimulator } from "../engine/simulator";
import { createEngineCore } from "../editor/engine/engine-core";

const directory = fileURLToPath(new URL("../examples/crossroads/", import.meta.url));
const FIELDS = [0, 1, 2, 3, 4, 5, 6, 7];
const LAMPS = [
  ...FIELDS.flatMap((field) => [`E${field}`, `S${field}`]),
  "Red", "Yellow", "Green", "Red_2", "Yellow_2", "Green_2",
];
/** The lights of the street whose turn it is, for each tick of the turn. */
const TURN = [["Red", "Yellow"], ["Green"], ["Green"], ["Green"], ["Green"], ["Green"], ["Yellow"], ["Red"]];

/** Every output at a tick from 0 to 15. The across street goes first, and the other street waits at red on field 0. */
function outputsAt(tick: number) {
  const time = tick % 8;
  const acrossTurn = tick < 8;
  const lit = [
    ...(acrossTurn ? TURN[time] : ["Red"]),
    ...(acrossTurn ? ["Red"] : TURN[time]).map((light) => `${light}_2`),
    `E${acrossTurn ? time : 0}`,
    `S${acrossTurn ? 0 : time}`,
  ];
  return {
    ...Object.fromEntries(LAMPS.map((lamp) => [lamp, lit.includes(lamp) ? 1 : 0])),
    Countdown: (7 - time).toString(2).padStart(3, "0"),
  };
}

test("the crossroads example gives each street its turn and starts over after 16 ticks", async () => {
  const workspace = openWorkspace(directory, async () => {}, {
    flat: (netlist) => createSimulator(netlist).free(),
    resolved: ({ root, ...resolution }) => createSimulator(root, resolution).free(),
    inspect: () => [],
  });
  expect(await workspace.listLeftOut()).toEqual([]);
  const saved = await workspace.list();
  expect(saved.map(({ name }) => name).sort())
    .toEqual(["Countdown", "Crossroads", "Lights", "Next tick", "One of eight", "Street"]);

  const { circuit, definitions } = await workspace.readResolved(saved.find(({ name }) => name === "Crossroads")!.id);
  const { components } = circuit.netlist;
  expect(components.filter(({ type }) => type === "INPUT")).toEqual([]);
  const outputs = components.filter(({ type }) => type === "OUTPUT").map(({ id }) => id);

  const engine = createEngineCore();
  let { signals } = engine.load(circuit.netlist, {}, {
    rootId: circuit.id,
    definitions: Object.fromEntries(Object.entries(definitions).map(([id, { netlist }]) => [id, netlist])),
  });
  // Odd steps are rising edges and advance one tick. Step 31 is back at tick 0, and step 33 at tick 1.
  for (let step = 0; step <= 33; step++) {
    if (step > 0) ({ signals } = engine.stepClock());
    const risingEdges = Math.ceil(step / 2);
    expect(Object.fromEntries(outputs.map((id) => [id, signals[id]])), `clock step ${step}, tick ${risingEdges % 16}`)
      .toEqual(outputsAt(risingEdges % 16));
  }
  engine.dispose();
});
