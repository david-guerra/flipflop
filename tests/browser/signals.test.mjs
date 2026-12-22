import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { By, Key, until } from "selenium-webdriver";
import {
  site, openFirefox, servePages, openEditor, expectIdentity, pin, wireElement, focusWire, simulationControls,
  namedOutputs, expectName, showSignals, counterCounts, wireCounter, counterReader, openSharedEditor, alongWire,
} from "./helpers.mjs";

for (const theme of ["light", "dark"]) {
  test(`Firefox keeps long signal lists keyboard accessible in ${theme} mode`, async t => {
    const workspace = await mkdtemp(join(tmpdir(), "logic-sim-ports-"));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    const components = Array.from({ length: 16 }, (_, i) => [
      { id: `AddressLine${i}`, type: "INPUT", initial: 0 },
      { id: `DecodedOutput${i}`, type: "OUTPUT" },
    ]).flat();
    const id = randomUUID();
    await writeFile(join(workspace, "Ports.json"), JSON.stringify({
      version: 1, id, revision: randomUUID(), netlist: { components, wires: [] },
      positions: Object.fromEntries(components.map(({ id }, i) => [id, { x: 100 + i % 2 * 420, y: 120 + Math.floor(i / 2) * 100 }])),
    }));
    const { driver, find, reopen, type } = await openSharedEditor(t, workspace, { theme });
    await driver.manage().window().setRect({ width: 1024, height: 768 });
    await reopen(id);
    await showSignals(driver);
    const panel = await find("#signals");
    const canvas = await (await find("#canvas-scroll")).getRect();
    assert.ok(canvas.height > 400 && canvas.width > 400, "Signals leaves the canvas room");
    assert.ok((await panel.getRect()).x >= canvas.x + canvas.width - 1, "Signals sits beside the canvas");
    assert.equal(await driver.executeScript("return document.documentElement.scrollWidth === innerWidth"), true);
    assert.ok(await driver.executeScript(`
      const panel = arguments[0];
      panel.focus();
      return panel.scrollHeight > panel.clientHeight && panel.matches(":focus");
    `, panel), "a long panel takes focus to scroll");
    await type(Key.END);
    await driver.wait(() => driver.executeScript(`
      const last = [...document.querySelectorAll('#signal-outputs dt')].at(-1).getBoundingClientRect();
      const box = arguments[0].getBoundingClientRect();
      return last.top >= box.top && last.bottom <= box.bottom;
    `, panel), 2000, "the keyboard reaches the last output");
    const names = await driver.executeScript(`
      return [...document.querySelectorAll('#signal-outputs dt')].map(term => term.textContent);
    `);
    assert.deepEqual(names, components.filter(part => part.type === "OUTPUT").map(part => part.id));
    await expectIdentity(find, "Ports", "Saved");
  });
}

test("Firefox highlights only unknown bits of a bus output report", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, point, type, drawWire } = await openEditor(t);
  for (const [kind, name, x] of [["BUS_INPUT", "A", 155], ["BUS_OUTPUT", "Result", 600]]) {
    await driver.actions().move(await point(x, 150)).doubleClick().perform();
    await (await find('#picker-bus-width option[value="8"]')).click();
    await click(`#component-picker [data-place="${kind}"]`);
    await type(name, Key.ENTER);
  }
  await drawWire("A", "Result", "in");
  await click('[data-component="A"] .component-handle');
  const input = await driver.findElement(By.xpath('//*[@id="selection-actions"]//label[normalize-space(.)="Value"]/input'));
  await driver.executeScript("arguments[0].focus(); arguments[0].select()", input);
  await input.sendKeys("00000001", Key.ENTER);
  await showSignals(driver);
  const edit = await find('#signal-inputs button');
  await driver.wait(until.elementTextContains(edit, "00000001"), 3000);
  await edit.click();
  const live = await find('#signal-inputs input');
  assert.equal(await live.getAttribute("aria-label"), "A, 8-bit value");
  await type("11111111", Key.ESCAPE);
  assert.equal(await driver.executeScript("return document.activeElement === arguments[0]", edit), true);
  assert.equal((await namedOutputs(driver)).Result, "00000001");
  await type(Key.ENTER);
  await type("10x001x0", Key.ENTER);
  await driver.wait(async () => (await namedOutputs(driver)).Result === "10X001X0", 5000);
  assert.equal((await driver.findElements(By.css("#signal-inputs .signal-unknown"))).length, 2);
  assert.match(await (await find("#signal-outputs")).getText(), /8 bits/);
  const unknown = await driver.executeScript(`
    const value = document.querySelector('#signal-outputs .signal-value');
    return [...value.querySelectorAll('.signal-unknown')].map(bit => ({
      text: bit.textContent,
      highlighted: getComputedStyle(bit).color !== getComputedStyle(value).color,
    }));
  `);
  assert.deepEqual(unknown, [{ text: "X", highlighted: true }, { text: "X", highlighted: true }]);
});

test("Firefox carries a 4-bit value from a dock Input to a dock Output", { timeout: 60_000 }, async (t) => {
  const { driver, find, click, type, point, drawWire, value } = await openEditor(t);
  const placeBus = async (item, x, name) => {
    await click(`#dock [data-dock="${item}"]`);
    assert.equal(await (await find("#placement-width")).getAttribute("value"), "1", "Input and Output start at one bit");
    await click('#placement-width option[value="4"]');
    await find(`[aria-label="4-bit ${item} preview"]`);
    await driver.actions().move(await point(x, 200)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(name, Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000);
  };
  await placeBus("INPUT", 150, "Data");
  await placeBus("OUTPUT", 560, "Shown");
  await drawWire("Data", "Shown", "in");
  assert.equal(await (await find(wireElement("Shown", "in"))).getAttribute("data-width"), "4");

  await click('[data-component="Data"] .component-handle');
  assert.match(await (await find("#width-locked")).getText(), /4 bits[\s\S]*Disconnect wires to change width/);
  const field = (label) => driver.findElement(By.xpath(`//*[@id="selection-actions"]//label[normalize-space(.)="${label}"]/input`));
  const live = await field("Value");
  await driver.executeScript("arguments[0].focus(); arguments[0].select()", live);
  await live.sendKeys("10x1", Key.ENTER);
  await driver.wait(async () => await value("Shown") === "10X1", 3000, "the output shows the same 4 bits");
  assert.equal(await (await field("Initial value")).getAttribute("value"), "0000", "the live value is not the initial value");
  await showSignals(driver);
  assert.equal((await namedOutputs(driver)).Shown, "10X1");
  assert.equal((await driver.findElements(By.css("#signal-outputs .signal-unknown"))).length, 1);
  await click("#reset-simulation");
  await driver.wait(async () => await value("Shown") === "0000", 3000, "Reset returns to the initial value");
});

test("inputs toggle on the canvas without moving or starting a wire", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, place, drawWire, value } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("OUTPUT", "Y", 420, 165);
  await drawWire("A", "Y", "in");
  const toggle = await find('[data-component="A"] .input-switch');
  const track = await find('[data-component="A"] .switch-track');
  const position = () => find('[data-component="A"]').then((group) => group.getAttribute("transform"));
  const placed = await position();
  assert.equal(await toggle.getAttribute("role"), "switch");
  assert.equal(await toggle.getAttribute("aria-checked"), "false");

  await track.click();
  assert.deepEqual(await Promise.all([value("A"), value("Y")]), ["1", "1"]);
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  assert.equal(await position(), placed, "toggling does not move the input");
  assert.equal((await findAll(".pending-wire")).length, 0, "toggling does not start a wire");
  assert.equal(await (await find(wireElement("Y", "in"))).getAttribute("data-level"), "1");

  const { x, y, height } = await toggle.getRect();
  await driver.actions().move({ x: Math.round(x + 4), y: Math.round(y + height / 2) }).press()
    .move({ x: Math.round(x + 4), y: Math.round(y + height / 2 + 70) }).release().perform();
  assert.notEqual(await position(), placed, "dragging from the switch moves the input");
  assert.equal(await value("A"), "1", "dragging does not toggle");
  const moved = await position();
  const body = await find('[data-component="A"] .component-handle');
  await driver.actions().dragAndDrop(body, { x: 40, y: 0 }).perform();
  assert.notEqual(await position(), moved, "dragging the body moves the input");
  assert.equal(await value("A"), "1");

  await track.click();
  assert.deepEqual(await Promise.all([value("A"), value("Y")]), ["0", "0"]);
});

test("Firefox runs the 2-bit counter from contextual simulation controls", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, place, value, type } = editor;
  const { readCount, expectCount } = counterReader(editor);
  const statusText = async () => (await find("#status")).getText();

  assert.deepEqual(await simulationControls(findAll), [], "a blank draft has nothing to run");
  for (const [kind, id, x, y] of [
    ["NOT", "invert", 110, 255], ["XOR", "xor", 110, 410], ["OUTPUT", "low", 620, 150],
    ["OUTPUT", "high", 620, 330], ["DFF", "q0", 350, 150], ["DFF", "q1", 350, 330],
  ]) await place(kind, id, x, y);
  assert.deepEqual(await simulationControls(findAll), [], "gates and flip-flops alone have no input or clock to run or reset");
  const quiet = await statusText();
  await type("r", "c", "p");
  await driver.sleep(300);
  assert.equal(await statusText(), quiet, "simulation shortcuts do nothing without an input or clock");

  await place("CLOCK", "clock", 110, 150);
  assert.deepEqual(await simulationControls(findAll), ["Play", "Step clock", "Reset simulation"]);
  const [playback, manualStep, reset] = await Promise.all(["#clock-playback", "#step-clock", "#reset-simulation"].map(find));
  const hints = async (control) => [await control.getAttribute("title"), await control.getAttribute("aria-keyshortcuts")];
  assert.deepEqual(await hints(playback), ["Play clock (P)", "P"]);
  assert.deepEqual(await hints(manualStep), ["Step clock (C)", "C"]);
  assert.deepEqual(await hints(reset), ["Reset simulation (R)", "R"]);
  const group = await (await find('[role="group"][aria-label="Simulation"]')).getRect();
  const header = await (await find("header")).getRect();
  const canvas = await (await find("#canvas-scroll")).getRect();
  const history = await (await find('button[title^="Redo"]')).getRect();
  assert.ok(group.y + group.height <= header.y + header.height && group.x > history.x + history.width && group.x > canvas.x,
    "the controls sit in the header after Undo and Redo, clear of the circuit");

  for (const id of ["q0", "q1"]) {
    await click(`[data-component="${id}"] .component-handle`);
    await click('#selection-actions select option[value="0"]');
    await driver.wait(async () => await value(id) === "0", 5000, `${id} starts at 0`);
  }
  await wireCounter(editor);
  await expectCount("000");
  const identity = await (await find('header [role="status"]')).getText();
  const redo = await find('button[title^="Redo"]');
  assert.equal(await redo.isEnabled(), false);

  await click("#step-clock");
  await expectCount("101");
  await type("c");
  await expectCount("001");

  await type("p");
  await expectName(driver, playback, "Pause");
  assert.equal(await playback.getAttribute("title"), "Pause clock (P)");
  assert.equal(await manualStep.getAttribute("aria-disabled"), "true");
  assert.equal(await manualStep.getAttribute("title"), "Pause to step the clock");
  await expectCount("110", "Play continues from the current count");
  await type("c");
  await manualStep.click();
  await type("p");
  await expectName(driver, playback, "Play");
  assert.notEqual(await manualStep.getAttribute("aria-disabled"), "true");
  const held = await readCount();
  assert.notEqual(held, "000");
  await driver.sleep(650);
  assert.equal(await readCount(), held, "Pause holds the count");
  assert.doesNotMatch(await statusText(), /Clock stepped/, "Step clock and C do nothing during playback");

  await playback.click();
  await expectCount(counterCounts[(counterCounts.indexOf(held) + 1) % counterCounts.length], "Play resumes from the paused count");
  await type("r");
  await expectName(driver, playback, "Play");
  await expectCount("000");
  await driver.sleep(650);
  await expectCount("000", "Reset stops playback at the declared start");

  await type("p");
  await expectCount("101");
  await reset.click();
  await expectCount("000");
  await expectName(driver, playback, "Play");
  assert.equal(await (await find('header [role="status"]')).getText(), identity, "simulation leaves the save status alone");
  assert.equal(await redo.isEnabled(), false);
  await click('button[title^="Undo"]');
  await driver.wait(async () => (await findAll("[data-wire-to]")).length === 8, 5000, "Undo reverses the last wire, not a clock step");
});

test("the bundled MCP viewer toggles inputs and steps the clock in Firefox", { timeout: 90_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "logic-sim-firefox-"));
  const archive = fileURLToPath(new URL("logic-sim-on-steroids.mcpb", site));
  const cli = fileURLToPath(new URL("./cli/cli.js", import.meta.resolve("@anthropic-ai/mcpb/cli")));
  const client = new Client({ name: "logic-sim-firefox-test", version: "1.0.0" });
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  execFileSync(process.execPath, [cli, "unpack", archive, directory]);
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(directory, "server", "stdio.mjs")], cwd: tmpdir(),
  }));
  const circuit = {
    components: [
      { id: "D", type: "INPUT", initial: 0 }, { id: "Clock", type: "CLOCK" },
      { id: "Latch", type: "DFF", initial: 0 }, { id: "Q", type: "OUTPUT" },
    ],
    wires: [
      ["D", "out", "Latch", "d"], ["Clock", "out", "Latch", "clk"], ["Latch", "q", "Q", "in"],
    ].map(([fromId, fromPin, toId, toPin]) => ({
      from: { component: fromId, pin: fromPin }, to: { component: toId, pin: toPin },
    })),
  };
  const { tools } = await client.listTools();
  const uri = tools.find(({ name }) => name === "show_circuit")._meta.ui.resourceUri;
  const { contents: [viewer] } = await client.readResource({ uri });
  const result = await client.callTool({ name: "show_circuit", arguments: { circuit } });
  assert.ok(!result.isError, JSON.stringify(result));
  const url = await servePages(t);
  const driver = await openFirefox(t);
  await driver.get(url);
  await driver.executeScript((html, netlist, toolResult) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.cssText = "width: 100%; height: 440px;";
    frame.srcdoc = '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'">' + html;
    window.addEventListener("message", ({ source, data }) => {
      if (source !== frame.contentWindow) return;
      const send = (payload) => source.postMessage({ jsonrpc: "2.0", ...payload }, "*");
      if (data.method === "ui/initialize") {
        send({ id: data.id, result: {
          protocolVersion: data.params.protocolVersion,
          hostInfo: { name: "Firefox test host", version: "1.0.0" },
          hostCapabilities: {}, hostContext: {},
        } });
      } else if (data.method === "ui/notifications/initialized") {
        send({ method: "ui/notifications/tool-input", params: { arguments: { circuit: netlist } } });
        send({ method: "ui/notifications/tool-result", params: toolResult });
      }
    });
    document.body.replaceChildren(frame);
  }, viewer.text, circuit, result);

  await driver.switchTo().frame(await driver.findElement(By.css("iframe")));
  const view = await driver.wait(until.elementLocated(By.id("view")), 5_000, "the viewer loads in its frame");
  await driver.wait(until.elementIsVisible(view), 5_000);
  const input = await driver.findElement(By.css("#inputs button"));
  const step = await driver.findElement(By.id("step"));
  const output = await driver.findElement(By.css("#outputs strong"));
  assert.equal(await output.getText(), "0");
  await input.click();
  assert.equal(await input.getAttribute("aria-pressed"), "true");
  assert.equal(await output.getText(), "0");
  await step.click();
  assert.equal(await output.getText(), "1");
  await input.click();
  await step.click();
  assert.equal(await output.getText(), "1");
  await step.click();
  assert.equal(await output.getText(), "0");
});

test("Firefox can reorder individual bus bits and show an undriven lane", { timeout: 45_000 }, async (t) => {
  const { driver, place, value, wire, disconnect, setValue } = await openSharedEditor(t);
  await place("BUS_INPUT", "A", 145, 180);
  await place("SPLIT", "split", 355, 180);
  await place("JOIN", "join", 595, 180);
  await place("BUS_OUTPUT", "Result", 825, 180);
  await wire("A", "out", "split", "in");
  await wire("join", "out", "Result", "in");
  for (const bit of [0, 1, 2, 3]) await wire("split", `bit${bit}`, "join", `bit${bit}`);
  const expectValue = (expected) => driver.wait(async () => await value("Result") === expected, 5000, `bus result should be ${expected}`);
  await setValue("A", "Value", "0001");
  await expectValue("0001");
  await disconnect("join", "bit0");
  await disconnect("join", "bit3");
  await wire("split", "bit0", "join", "bit3");
  await wire("split", "bit3", "join", "bit0");
  await expectValue("1000");
  await disconnect("join", "bit0");
  await expectValue("100X");
});

test("Firefox shows a pin's or wire's name, direction, width and live value on hover and focus", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, place, drawWire, pinCenter, centerOf, distance, type } = await openEditor(t);
  await place("CLOCK", "clock", 120, 165);
  await place("OUTPUT", "Y", 420, 165);
  await place("OUTPUT", "Free", 420, 330);
  await drawWire("clock", "Y", "in");
  const tip = await find("#inspection");
  const shows = (text, message) => driver.wait(async () => await tip.isDisplayed() && await tip.getText() === text, 3000,
    message ?? `the tip reads ${text}`);
  assert.equal(await tip.getAttribute("role"), "tooltip");

  await driver.actions().move(await pinCenter("Free", "in")).perform();
  await shows("Free.in · input · 1 bit · unconnected");
  const clockOut = await pinCenter("clock", "out");
  await driver.actions().move(clockOut).perform();
  await shows("clock.out · output · 1 bit · 0");
  assert.ok(distance(await centerOf(tip), clockOut) < 60, "the tip sits beside the pin");
  await type("c");
  await shows("clock.out · output · 1 bit · 1", "the tip follows the live value");

  const onWire = await alongWire(driver, wireElement("Y", "in"));
  assert.equal(onWire.hits, true);
  await driver.actions().move(onWire).perform();
  await shows("clock.out → Y.in · 1 bit · 1");

  // Keyboard focus shows the same tip.
  await driver.executeScript("arguments[0].focus()", await find(pin("Y", "in")));
  await shows("Y.in · input · 1 bit · 1");

  // The tip hides while a wire is being drawn.
  const free = await pinCenter("Free", "in");
  await driver.actions().move(free).press().move({ x: free.x - 60, y: free.y + 50, duration: 100 }).perform();
  await driver.wait(async () => !await tip.isDisplayed(), 2000, "drawing a wire hides the tip");
  await driver.actions().release().perform();
  await type(Key.ESCAPE);
  assert.equal((await findAll(wireElement("Free", "in"))).length, 0);
});

test("Firefox keeps a stepped or playing flip-flop running when a move is undone", { timeout: 90_000 }, async (t) => {
  const { driver, find, click, chord, place, drawWire, value, type } = await openEditor(t);
  const eventually = (check, message) => driver.wait(check, 5_000, message);
  await place("CLOCK", "clock", 110, 165);
  await place("DFF", "memory", 380, 165);
  await place("NOT", "invert", 380, 360);
  await place("OUTPUT", "Q", 650, 165);
  await click('[data-component="memory"] .component-handle');
  await click('#selection-actions select option[value="0"]');
  // Each wire starts from a different output, so none picks up the wire just drawn.
  await drawWire("clock", "memory", "clk");
  await click(pin("memory", "q"));
  await click(pin("Q", "in"));
  await drawWire("invert", "memory", "d");
  await click(pin("memory", "q"));
  await click(pin("invert", "in"));
  const state = async () => `${await value("clock")}${await value("Q")}`;
  await eventually(async () => await state() === "00", "the flip-flop starts at 0");

  await type("c");
  await eventually(async () => await state() === "11");
  await type("c");
  await eventually(async () => await state() === "01", "two clock steps leave the clock low and the flip-flop set");
  const position = () => find('[data-component="invert"]').then((group) => group.getAttribute("transform"));
  const placed = await position();
  const moveAndUndo = async () => {
    await driver.actions().dragAndDrop(await find('[data-component="invert"] .component-handle'), { x: 60, y: 60 }).perform();
    assert.notEqual(await position(), placed);
    await chord("z", Key.CONTROL);
    await eventually(async () => await position() === placed, "undo puts the gate back");
  };
  await moveAndUndo();
  await driver.sleep(300);
  assert.equal(await state(), "01", "undoing a move keeps the stepped state instead of resetting it");

  const playback = await find("#clock-playback");
  await type("p");
  await expectName(driver, playback, "Pause");
  await moveAndUndo();
  await expectName(driver, playback, "Pause", "undoing a move keeps the clock playing");
  const seen = new Set([await state()]);
  await eventually(async () => { seen.add(await state()); return seen.size >= 3; }, "the flip-flop keeps toggling after the undo");
  await type("p");
});

test("Firefox explains a half-adder output and follows an unknown wire to its open pin", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type, value } = await openEditor(t, { example: true });
  await click('[data-component="Carry"] .component-handle');
  await showSignals(driver);
  await click('#signal-inputs [aria-label="Toggle input A"]');
  await driver.wait(async () => await value("Sum") === "1", 3000);
  const why = '#signal-inspector [aria-controls="signal-explanation"]';
  await click(why);
  const trace = await find("#signal-explanation");
  assert.match(await trace.getText(), /1 AND 0 = 0/);
  const opacity = async (target, pin) => Number(await (await find(wireElement(target, pin))).getCssValue("opacity"));
  assert.equal(await opacity("AND", "b"), 1);
  assert.ok(await opacity("AND", "a") < 1, "the high input does not hold Carry low");
  assert.ok(await opacity("Sum", "in") < 1, "the other output is unrelated");
  await click('#signal-inputs [aria-label="Toggle input B"]');
  await driver.wait(until.elementTextContains(trace, "1 AND 1 = 1"), 3000);
  assert.equal(await opacity("AND", "a"), 1, "both inputs now matter");

  await focusWire(driver, await find(wireElement("AND", "b")));
  await type(Key.ENTER, Key.DELETE);
  await driver.wait(async () => await value("Carry") === "X", 3000);
  await focusWire(driver, await find(wireElement("Carry", "in")));
  await type(Key.ENTER);
  await click(why);
  assert.match(await (await find("#signal-explanation")).getText(), /AND\.b/);
  assert.equal((await findAll('[data-component="AND"] .pin-dot[data-cause]')).length, 1);
  await click("#signals-tab-history");
  await driver.wait(async () => await opacity("Sum", "in") === 1, 2000, "leaving Live clears the trace");
});

test("Firefox marks a reading in the history only among others, and hints only at an empty or example circuit", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, place } = await openEditor(t);
  await showSignals(driver);
  const panel = await find("#signals");
  assert.match(await panel.getText(), /Add an input or output to see its live value here\./);
  await place("INPUT", "data", 140, 150);
  await place("CLOCK", "pulse", 140, 300);
  await driver.wait(async () => !/Add an input/.test(await panel.getText()), 3000);
  assert.doesNotMatch(await panel.getText(), /Values update|Select a part/);
  await click("#signals-tab-history");
  await driver.wait(until.elementLocated(By.css("#signal-history .wave")), 3000);
  const axis = () => driver.executeScript(`
    return [...document.querySelectorAll("#signals span")].filter((label) => label.childElementCount === 0).map((label) => label.textContent.trim());
  `);
  assert.ok((await axis()).includes("Start"), "the only reading is written out");
  assert.equal((await findAll("#signal-history .wave")).length, 1);
  assert.equal((await findAll("#signal-history .wave-cursor")).length, 0, "nothing marks the only reading");
  await click("#step-clock");
  await driver.wait(until.elementLocated(By.css("#signal-history .wave-cursor")), 3000, "the reading shown is marked among several");
  const [cursor, wave] = await Promise.all([".wave-cursor", ".wave"].map(async (part) => (await find(`#signal-history ${part}`)).getRect()));
  assert.ok(cursor.width <= wave.width / 2 + 1, "the marker is one reading wide");
});

test("Firefox watches a register, reviews a settled reading and plays from the live clock", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, click, place, drawWire, value } = await openEditor(t);
  await place("INPUT", "data", 140, 150);
  await place("CLOCK", "pulse", 140, 300);
  await place("DFF", "held", 410, 200);
  await drawWire("data", "held", "d");
  await drawWire("pulse", "held", "clk");
  await click('[data-component="held"] .component-handle');
  await showSignals(driver);
  await click('#signal-inspector [aria-label="Pin held"]');
  await click('#signal-inputs [aria-label="Toggle input data"]');
  await click("#step-clock");
  await click('#signal-inputs [aria-label="Toggle input data"]');
  await driver.wait(until.elementTextContains(await find("#flip-flop-sample"), "sampled D = 1"), 3000);
  assert.equal(await value("data"), "0");
  assert.equal(await (await find("#signal-pinned .signal-value")).getText(), "1");
  await click('[data-component="pulse"] .component-handle');
  await click("#signals-tab-history");
  const title = await find("#history-reading");
  assert.match(await title.getText(), /data = 0/);
  assert.equal((await findAll("#signal-history .wave")).length, 2, "one clock and the pinned register");
  const previous = '[aria-label="Previous reading"]';
  await click(previous);
  assert.equal(await title.getText(), "Step 1 ↑");
  await click(previous);
  assert.match(await title.getText(), /data = 1/);
  assert.equal(await (await find("#signal-history > div:last-child .signal-value")).getText(), "X");
  assert.equal(await value("held"), "1", "review leaves the live register on the canvas");
  assert.equal(await value("pulse"), "1");
  const controls = '[aria-label="Clock playback"]';
  await click(controls + ' [aria-label="Clock speed"] option[value="250"]');
  await click(controls + " button");
  await driver.wait(until.elementTextContains(await find(controls), "Pause"), 3000);
  await driver.wait(async () => /^Step [2-9]/.test(await title.getText()), 3000, "play continues from the latest reading");
  await click(controls + " button");
  assert.deepEqual(await simulationControls(findAll), ["Play", "Step clock", "Reset simulation"]);
  await click("#reset-simulation");
  await driver.wait(until.elementTextContains(title, "Reset"), 3000);
  assert.equal(await (await find(previous)).isEnabled(), false);
  await click('#signal-history [aria-label="Pin held"]');
  assert.equal((await findAll("#signal-history .wave")).length, 1);
  await click("#signals-tab-live");
  assert.equal((await findAll("#signal-pinned")).length, 0);
});

test("Firefox keeps the chosen splitter lane when switching Signals tabs", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, drawWire } = await openEditor(t);
  await place("BUS_INPUT", "data", 140, 180);
  await place("SPLIT", "lanes", 410, 180);
  await drawWire("data", "lanes", "in");
  await click('[data-component="data"] .component-handle');
  await showSignals(driver);
  await click('[aria-label="Set data bit 3 to 1"]');
  await click('[data-component="lanes"] .component-handle');
  await click('#signal-inspector [aria-label="Outputs"] button:last-child');
  await click("#signals-tab-history");
  const history = await find("#signal-history");
  assert.match(await history.getText(), /lanes\.bit3/);
  assert.doesNotMatch(await history.getText(), /lanes\.bit0/);
  assert.equal(await (await find("#signal-history .signal-value")).getText(), "1");
  await click("#signals-tab-live");
  assert.equal(await (await find('#signal-inspector [aria-label="Pin lanes.bit3"]')).getAttribute("aria-pressed"), "false");
});

test("context Inspect returns History to Live and follows connections in this drawing", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type } = await openEditor(t, { example: true });
  await showSignals(driver);
  await click('#signals-tab-history');
  await click('[aria-label="Close Signals"]');
  await click('[data-component="XOR"] .component-handle');
  assert.ok(await (await find('#selection-actions [data-action="duplicate"]')).isDisplayed(), "a single component offers Duplicate");
  await click('#selection-actions [data-action="inspect"]');
  await driver.wait(until.elementIsVisible(await find('#signals-live')), 2000);
  assert.equal(await (await find('#signals-tab-live')).getAttribute('aria-selected'), 'true');
  assert.match(await (await find('#signal-inspector-title')).getText(), /XOR/);
  const inspector = await find('#signal-inspector');
  assert.match(await inspector.getText(), /Source · a[\s\S]*A\.out/);
  assert.match(await inspector.getText(), /Destination · out[\s\S]*Sum\.in/);
  const follow = await driver.findElement(By.xpath('//section[@id="signal-inspector"]//button[contains(@aria-label,"Sum.in")]'));
  await follow.click();
  assert.equal(await (await find('[data-component="Sum"] .component-handle')).getAttribute('aria-pressed'), 'true');
  assert.match(await (await find('#signal-inspector-title')).getText(), /Sum/);
  await focusWire(driver, await find(wireElement('Carry', 'in')));
  await type(Key.ENTER);
  await click('#selection-actions [data-action="inspect"]');
  assert.match(await (await find('#signal-inspector-title')).getText(), /AND\.out.*Carry\.in/);
  assert.ok(await (await find('#selection-actions [data-action="branch"]')).isDisplayed());
  const disconnect = await find('#selection-actions [data-action="delete"]');
  assert.match(await disconnect.getAccessibleName(), /Disconnect/);
  await disconnect.click();
  assert.equal((await findAll(wireElement('Carry', 'in'))).length, 0);
});

test("clock count opens History and Inspect restores Live without changing the run", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, value } = await openEditor(t);
  await place('CLOCK', 'Tick', 140, 180);
  await click('#step-clock');
  assert.equal(await value('Tick'), '1');
  await click('[aria-label="1 clock steps · Open History"]');
  await driver.wait(until.elementIsVisible(await find('#signals-history')), 2000);
  assert.match(await (await find('#history-reading')).getText(), /Step 1/);
  await click('[data-component="Tick"] .component-handle');
  await click('#selection-actions [data-action="inspect"]');
  await driver.wait(until.elementIsVisible(await find('#signals-live')), 2000);
  assert.equal(await value('Tick'), '1');
  assert.match(await (await find('#signal-inspector')).getText(), /Tick/);
});

test("Inspect reveals a scrolled subject and follows a non-default splitter source lane", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, drawWire, type } = await openEditor(t);
  await place('BUS_INPUT', 'data', 140, 180);
  await place('SPLIT', 'lanes', 410, 180);
  await place('OUTPUT', 'top', 680, 180);
  await drawWire('data', 'lanes', 'in');
  for (const selector of [pin('lanes', 'bit3'), pin('top', 'in')]) {
    await driver.executeScript('arguments[0].focus({preventScroll:true})', await find(selector));
    await type(Key.ENTER);
  }
  await click('[data-component="top"] .component-handle');
  await click('#selection-actions [data-action="inspect"]');
  await click('[aria-label="Follow source lanes.bit3"]');
  assert.match(await (await find('#signal-inspector-title')).getText(), /lanes/);
  assert.equal(await (await find('#signal-inspector [aria-label="Outputs"] button:last-child')).getAttribute('aria-pressed'), 'true');
  assert.ok(await (await find('[aria-label="Pin lanes.bit3"]')).isDisplayed(), 'pinning follows the chosen source lane');
  await click('#signal-inspector [aria-label="Follow destination top.in"]');
  assert.equal(await (await find('[data-component="top"] .component-handle')).getAttribute('aria-pressed'), 'true');
  const inView = await driver.executeScript(`
    const part = document.querySelector('[data-component="top"]').getBoundingClientRect();
    const canvas = document.querySelector('#canvas-scroll').getBoundingClientRect();
    return part.right > canvas.left && part.left < canvas.right && part.bottom > canvas.top && part.top < canvas.bottom;
  `);
  assert.equal(inView, true, 'following reveals the part in this drawing');
  await driver.manage().window().setRect({width:1240,height:500});
  const scrollBottom = () => driver.executeScript('const panel=document.querySelector("#signals"); panel.scrollTop=panel.scrollHeight; return panel.scrollTop');
  assert.ok(await scrollBottom() > 0);
  await click('#selection-actions [data-action="inspect"]');
  await driver.wait(()=>driver.executeScript('return document.querySelector("#signals").scrollTop === 0'), 2000, 'Inspect reveals the same subject even while already on Live');
  await click('#signals-tab-history');
  await click('#selection-actions [data-action="inspect"]');
  assert.equal(await (await find('#signals-tab-live')).getAttribute('aria-selected'), 'true');
});

test('Signals shows a gate name once and keeps a distinct type', { timeout: 45_000 }, async (t) => {
  const { driver, find, click } = await openEditor(t, { example: true });
  await click('[data-component="XOR"] .component-handle');
  await showSignals(driver);
  assert.equal((await (await find('#signal-inspector-title')).getText()).replace(/\s+/g, ' ').trim(), 'XOR');
  await click('[data-component="Carry"] .component-handle');
  assert.equal((await (await find('#signal-inspector-title')).getText()).replace(/\s+/g, ' ').trim(), 'Carry Output');
});
