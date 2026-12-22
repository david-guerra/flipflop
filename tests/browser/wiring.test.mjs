import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startCompanion } from "../companion-process.mjs";
import {
  openEditor, openCircuitMenu, showWorkspace, pin, wireElement, openPhoneEditor, emptyAt, alongWire, wireLabel,
  zoomPercent, pinTargets, PIN_TARGET_REACH,
} from "./helpers.mjs";

/** The built-in parts the bar above the dock offers for a released wire. */
const attachChoices = async (findAll) =>
  Promise.all((await findAll("#context-bar [data-attach]")).map((button) => button.getAttribute("data-attach")));

test("wiring from a pin previews the connection and keeps the circuit intact when it fails", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, centerOf, distance, place, pinCenter, point } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("INPUT", "", 120, 330);
  await place("XOR", "xor", 380, 165);
  await place("OUTPUT", "Sum", 650, 165);
  const target = async (id, name) => (await find(pin(id, name))).getAttribute("data-target");
  const wires = async () => (await findAll("[data-wire-to]")).length;

  const start = await pinCenter("A", "out");
  await driver.actions().move(start).press().move({ x: start.x + 90, y: start.y + 40 }).perform();
  const pending = await find(".pending-wire");
  const loose = await pending.getAttribute("d");
  assert.deepEqual(await Promise.all([target("xor", "a"), target("xor", "b"), target("Sum", "in")]),
    ["compatible", "compatible", "compatible"]);
  assert.equal(await target("B", "out"), "blocked", "an output pin cannot take a wire from an output");
  await driver.actions().move(await pinCenter("xor", "a")).perform();
  assert.equal(await (await find(pin("xor", "a"))).getAttribute("data-snapped"), "true");
  assert.notEqual(await pending.getAttribute("d"), loose, "the pending wire snaps to the target pin");
  assert.match(await (await find("#canvas-hint")).getText(), /A\.out to xor\.a/);
  await driver.actions().release().perform();
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.equal((await findAll(wireElement("xor", "a"))).length, 1);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-wire-to"), "xor.a");
  assert.ok(distance(start, await pinCenter("A", "out")) < 1, "focusing the new wire keeps both pins in view");

  const xorA = await pinCenter("xor", "a");
  const bOut = await pinCenter("B", "out");
  await driver.actions().move(bOut).press().move(xorA).perform();
  assert.equal(await target("xor", "a"), "blocked", "a driven input pin is not a valid target");
  assert.equal(await target("xor", "b"), "compatible");
  const hint = await find("#canvas-hint");
  assert.match(await hint.getText(), /multiple drivers for xor\.a/, "the reason shows before release");
  await driver.actions().release().perform();
  assert.equal(await wires(), 1);
  assert.match(await hint.getText(), /multiple drivers for xor\.a/);
  assert.ok(distance(await centerOf(hint), xorA) < 120, "the error appears beside the pin");

  // A wire released on empty canvas waits there for a part to end it, and connects nothing until one is chosen.
  const empty = await point(520, 420);
  await driver.actions().move(bOut).press().move(empty).release().perform();
  const bar = await find("#context-bar");
  await driver.wait(async () => await bar.getAttribute("data-content") === "attaching", 2000, "the released wire offers parts");
  assert.match(await bar.getText(), /Connect 1 bit/);
  assert.deepEqual(await attachChoices(findAll), ["OUTPUT"], "a one-bit output offers an Output, and no Split");
  assert.ok(await (await find(".pending-wire")).isDisplayed(), "the wire stays drawn to where it was released");
  assert.equal(await wires(), 1);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(async () => !await bar.isDisplayed(), 2000, "Esc puts the waiting wire away");
  assert.equal(await wires(), 1);
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.match(await hint.getText(), /Wire canceled/);
  assert.ok(distance(await centerOf(hint), empty) < 120, "the cancel notice appears where the wire was dropped");

  await driver.actions().move(await pinCenter("Sum", "in")).press().move(await pinCenter("xor", "out")).release().perform();
  assert.equal((await findAll(wireElement("Sum", "in"))).length, 1, "a wire can start from an input pin");

  await (await find(pin("B", "out"))).click();
  await driver.actions().move({ x: bOut.x + 60, y: bOut.y - 80 }).perform();
  assert.ok(await (await find(".pending-wire")).isDisplayed(), "a clicked pin keeps a wire on the pointer");
  await (await find(pin("xor", "b"))).click();
  assert.equal(await wires(), 3);
});

test("Firefox builds, corrects, and simulates a half adder on the canvas", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, place, drawWire, value, type, centerOf, distance } =
    await openEditor(t, { fromSetupPage: true });
  const connections = [
    ["A", "xor", "a"], ["B", "xor", "b"], ["A", "and", "a"], ["B", "and", "b"],
    ["xor", "Sum", "in"], ["and", "Carry", "in"],
  ];
  async function clickWire(source, target, input) {
    await click(pin(source, "out"));
    await click(pin(target, input));
  }

  // The layout fits a narrow test window, since Firefox may not honor the requested size.
  await place("INPUT", "", 110, 165);
  await place("INPUT", "", 110, 330);
  await place("XOR", "xor", 340, 165);
  await place("AND", "", 340, 330);
  await place("OUTPUT", "Sum", 570, 165);
  await place("OUTPUT", "Carry", 570, 330);
  assert.deepEqual(await Promise.all([value("A"), value("B")]), ["0", "0"]);
  assert.equal(await value("Sum"), "X");

  await drawWire("A", "xor", "a");
  await drawWire("B", "xor", "b");
  await drawWire("A", "AND1", "a");
  await clickWire("B", "AND1", "b");
  await clickWire("xor", "Sum", "in");
  await clickWire("AND1", "Carry", "in");
  await drawWire("B", "xor", "a");
  assert.match(await (await find("#canvas-hint")).getText(), /multiple drivers for xor\.a/);
  assert.equal((await findAll("[data-wire-to]")).length, 6);

  await driver.actions().doubleClick(await find('[data-component="AND1"] .component-handle')).perform();
  await type("and", Key.ENTER);
  assert.equal((await findAll("[data-wire-to]")).length, 6, "renaming a wired gate keeps its wires");

  const route = () => find(`${wireElement("Carry", "in")} .wire-line`).then((line) => line.getAttribute("d"));
  const original = await route();
  await driver.actions().move(await point(336, 330)).press().move(await point(376, 390)).release().perform();
  assert.notEqual(await route(), original);

  const toggle = (id) => click(`[data-component="${id}"] .switch-track`);
  for (const [change, sum, carry, levels] of [
    [null, "0", "0", "000000"], ["B", "1", "0", "010110"],
    ["A", "0", "1", "111101"], ["B", "1", "0", "101010"],
  ]) {
    if (change) await toggle(change);
    assert.deepEqual(await Promise.all([value("Sum"), value("Carry")]), [sum, carry]);
    const actual = await Promise.all(connections.map(async ([, id, input]) =>
      (await find(wireElement(id, input))).getAttribute("data-level")));
    assert.equal(actual.join(""), levels);
  }

  const sumWire = await point(455, 165);
  await driver.actions().move(sumWire).click().perform();
  assert.match(await (await find("#selection-actions")).getText(), /xor\.out[\s\S]*Sum\.in/);
  await click('#selection-actions [data-action="delete"]');
  assert.equal(await value("Sum"), "X");
  await clickWire("xor", "Sum", "in");
  assert.equal(await value("Sum"), "1");
  await click('[data-component="and"] .component-handle');
  await click('#selection-actions [data-action="delete"]');
  assert.equal(await value("Carry"), "X");
  assert.equal((await findAll("[data-wire-to]")).length, 3);
  assert.equal(await value("A"), "1");
  await openCircuitMenu(driver);
  await driver.findElement(By.linkText("Setup")).click();
  await driver.findElement(By.linkText("Open blank editor"));
});

/** Two inputs drive an XOR that drives Sum. Probe and Echo wait unconnected. */
async function buildXorSheet({ place, drawWire }) {
  await place("INPUT", "", 120, 165);
  await place("INPUT", "", 120, 330);
  await place("XOR", "xor", 380, 165);
  await place("OUTPUT", "Sum", 650, 165);
  await place("OUTPUT", "Probe", 650, 330);
  await place("OUTPUT", "Echo", 650, 450);
  await drawWire("A", "xor", "a");
  await drawWire("B", "xor", "b");
  await drawWire("xor", "Sum", "in");
}

test("Firefox branches from a wire, joins a wire's signal, and still selects a wire with a click", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, chord, point, pinCenter, value } = editor;
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  await buildXorSheet(editor);
  const junctions = async () => (await findAll(".editor-junctions .junction")).length;
  const connected = async (id, input) => (await findAll(wireElement(id, input))).length === 1;
  const unbranched = await junctions();

  const onA = await alongWire(driver, wireElement("xor", "a"));
  assert.equal(onA.hits, true, "the press lands on the wire from A");
  await driver.actions().move(onA).click().perform();
  assert.equal(await (await find(wireElement("xor", "a"))).getAttribute("aria-pressed"), "true", "a click selects the wire");
  assert.equal((await findAll(".pending-wire")).length, 0, "a click starts no wire");
  assert.ok(await (await find('#selection-actions [data-action="branch"]')).isDisplayed(), "a selected wire offers Branch");

  await driver.actions().move(onA).press().move({ x: onA.x + 30, y: onA.y + 40, duration: 100 }).perform();
  assert.ok(await (await find(".pending-wire")).isDisplayed(), "a drag from the wire draws a new wire");
  assert.equal(await (await find(pin("Probe", "in"))).getAttribute("data-target"), "compatible");
  await driver.actions().move(await pinCenter("Probe", "in")).release().perform();
  await eventually(() => connected("Probe", "in"), "the branch reaches Probe");
  assert.equal(await wireLabel(driver, find, "Probe", "in"), "A.out → Probe.in", "the branch carries A's signal");
  assert.equal(await connected("xor", "a"), true, "the wire it started from stays");
  assert.ok(await junctions() > unbranched, "a junction marks where the signal branches");
  await click('[data-component="A"] .switch-track');
  await eventually(async () => await value("Probe") === "1", "Probe follows A");
  await chord("z", Key.CONTROL);
  await eventually(async () => !await connected("Probe", "in"), "one undo removes the branch");
  assert.equal(await junctions(), unbranched);
  assert.equal(await connected("xor", "a"), true);
  assert.equal(await value("A"), "1", "undo keeps A's live value");

  await driver.actions().move(onA).press().move({ x: onA.x + 30, y: onA.y + 40, duration: 100 }).move(await point(520, 560)).release().perform();
  const bar = await find("#context-bar");
  await eventually(async () => await bar.getAttribute("data-content") === "attaching", "a branch released on empty canvas waits for a part");
  await driver.actions().sendKeys(Key.ESCAPE).perform();

  // A wire drawn back from an input pin joins a signal when it is released on that signal's wire.
  const echo = await pinCenter("Echo", "in");
  const onSum = await alongWire(driver, wireElement("Sum", "in"));
  assert.equal(onSum.hits, true, "the release lands on the wire to Sum");
  await driver.actions().move(echo).press().move({ x: echo.x - 40, y: echo.y - 30, duration: 100 }).move(onSum).release().perform();
  await eventually(() => connected("Echo", "in"), "a wire released on another wire joins its signal");
  assert.equal(await wireLabel(driver, find, "Echo", "in"), "xor.out → Echo.in");
  assert.equal(await wireLabel(driver, find, "Sum", "in"), "xor.out → Sum.in", "the wire it joined stays");

  // Branch from the keyboard starts at the wire's source pin, and Enter on another pin connects it.
  const again = await alongWire(driver, wireElement("xor", "a"));
  await driver.actions().move(again).click().perform();
  await driver.executeScript("arguments[0].focus()", await find('#selection-actions [data-action="branch"]'));
  await driver.actions().sendKeys(Key.ENTER).perform();
  await eventually(async () => await (await driver.switchTo().activeElement()).getAttribute("aria-label") === "A.out output pin",
    "Branch moves focus to the source pin");
  await driver.executeScript("arguments[0].focus()", await find(pin("Probe", "in")));
  await driver.actions().sendKeys(Key.ENTER).perform();
  await eventually(() => connected("Probe", "in"), "Enter on Probe connects the branch");
  assert.equal(await wireLabel(driver, find, "Probe", "in"), "A.out → Probe.in");
  assert.equal((await findAll("[data-wire-to]")).length, 5);
});

test("Firefox reconnects either end of a wire and keeps a wire whose new end is rejected", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, chord, pinCenter, point, value } = editor;
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  await buildXorSheet(editor);
  const connected = async (id, input) => (await findAll(wireElement(id, input))).length === 1;
  const wireCount = async () => (await findAll("[data-wire-to]")).length;
  const hint = async () => (await find("#canvas-hint")).getText();
  const drag = async (from, to) => driver.actions().move(from).press().move({ x: from.x + 30, y: from.y + 50, duration: 100 })
    .move(to).release().perform();

  // A press on a driven input pin picks up that wire's end.
  const xorA = await pinCenter("xor", "a");
  await driver.actions().move(xorA).press().move({ x: xorA.x - 40, y: xorA.y + 80, duration: 100 }).perform();
  assert.equal(await (await find(wireElement("xor", "a"))).getAttribute("data-replaced"), "", "the picked-up wire shows faintly");
  assert.match(await (await find("#status")).getText(), /reconnect/i);
  assert.equal(await (await find(pin("Probe", "in"))).getAttribute("data-target"), "compatible");
  assert.equal(await (await find(pin("xor", "b"))).getAttribute("data-target"), "blocked", "a driven input cannot take the end");
  await driver.actions().move(await pinCenter("Probe", "in")).release().perform();
  await eventually(async () => await connected("Probe", "in") && !await connected("xor", "a"), "the wire's end moves to Probe");
  assert.equal(await wireLabel(driver, find, "Probe", "in"), "A.out → Probe.in");
  assert.equal(await wireCount(), 3, "reconnecting adds no wire");
  await chord("z", Key.CONTROL);
  await eventually(async () => await connected("xor", "a") && !await connected("Probe", "in"), "one undo puts the end back");
  assert.equal(await (await find(wireElement("xor", "a"))).getAttribute("data-replaced"), null);

  // The selected wire's output end moves to another output.
  const onSum = await alongWire(driver, wireElement("Sum", "in"));
  await driver.actions().move(onSum).click().perform();
  assert.equal(await (await find(wireElement("Sum", "in"))).getAttribute("aria-pressed"), "true");
  await drag(await pinCenter("xor", "out"), await pinCenter("B", "out"));
  await eventually(async () => await wireLabel(driver, find, "Sum", "in") === "B.out → Sum.in", "the source end moves to B");
  assert.equal(await wireCount(), 3);
  await click('[data-component="A"] .switch-track');
  await click('[data-component="B"] .switch-track');
  await eventually(async () => await value("Sum") === "1", "Sum now follows B, not the XOR of A and B");
  await chord("z", Key.CONTROL);
  await eventually(async () => await wireLabel(driver, find, "Sum", "in") === "xor.out → Sum.in", "one undo moves the source end back");
  await eventually(async () => await value("Sum") === "0", "Sum follows the XOR again");
  const redo = await find('button[title^="Redo"]');
  assert.equal(await redo.isEnabled(), true);

  // A rejected pin, or empty canvas, keeps the picked-up wire as it was, without recording an edit.
  await drag(await pinCenter("Sum", "in"), await pinCenter("xor", "b"));
  await eventually(async () => /multiple drivers for xor\.b/.test(await hint()), "the reason shows");
  assert.equal(await wireLabel(driver, find, "Sum", "in"), "xor.out → Sum.in", "a rejected reconnection keeps the wire");
  assert.equal(await (await find(wireElement("Sum", "in"))).getAttribute("data-replaced"), null);
  const empty = await point(520, 560);
  assert.equal(await emptyAt(driver, empty), true);
  await drag(await pinCenter("Sum", "in"), empty);
  await eventually(async () => /Wire kept as it was/.test(await hint()), "a picked-up wire released on empty canvas stays");
  assert.notEqual(await (await find("#context-bar")).getAttribute("data-content"), "attaching", "a picked-up wire offers no parts");
  assert.equal(await wireLabel(driver, find, "Sum", "in"), "xor.out → Sum.in");
  assert.equal(await wireCount(), 3);
  assert.equal(await redo.isEnabled(), true, "neither attempt was an edit");
});

test("Firefox ends a released wire on a part that takes the wire's width, as one undo step", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, chord, type, point, pinCenter, value, distance } = await openEditor(t);
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  const placeBus = async (item, x, name) => {
    await click(`#dock [data-dock="${item}"]`);
    await click('#placement-width option[value="4"]');
    await find(`[aria-label="4-bit ${item} preview"]`);
    await driver.actions().move(await point(x, 200)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(name, Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000);
  };
  await placeBus("INPUT", 150, "Data");
  await placeBus("OUTPUT", 560, "Shown");
  const bar = await find("#context-bar");
  const parts = async () => (await findAll(".editor-symbols > [data-component]")).length;
  async function release(source, name, at) {
    const from = await pinCenter(source, name);
    await driver.actions().move(from).press().move({ x: from.x + 20, y: from.y + 40, duration: 100 }).move(at).release().perform();
    await eventually(async () => await bar.getAttribute("data-content") === "attaching", "the released wire offers parts");
  }
  const spot = await point(330, 330);
  assert.equal(await emptyAt(driver, spot), true);

  await release("Data", "out", spot);
  assert.match(await bar.getText(), /Connect 4 bits/);
  assert.deepEqual(await attachChoices(findAll), ["OUTPUT", "SPLIT"], "a bus output offers an Output or a Split");
  assert.equal((await findAll("[data-wire-to]")).length, 0, "nothing connects before a part is chosen");
  await click('#context-bar [data-attach="SPLIT"]');
  await eventually(async () => (await findAll(wireElement("SPLIT1", "in"))).length === 1, "the Split arrives connected");
  assert.equal(await (await find(pin("SPLIT1", "in"))).getAttribute("data-width"), "4", "the Split takes the wire's width");
  assert.equal((await findAll('[data-component="SPLIT1"] [data-pin^="bit"]')).length, 4);
  assert.ok(distance(await pinCenter("SPLIT1", "in"), spot) < 3, "its pin sits where the wire was released");
  assert.equal(await (await find('[data-component="SPLIT1"] .component-handle')).getAttribute("aria-pressed"), "true",
    "the new part is selected");
  await chord("z", Key.CONTROL);
  await eventually(async () => await parts() === 2, "one undo removes the Split");
  assert.equal((await findAll("[data-wire-to]")).length, 0, "and its wire");

  // A press on the canvas puts the waiting wire away.
  await release("Data", "out", spot);
  await driver.actions().move(await point(330, 470)).click().perform();
  await eventually(async () => await bar.getAttribute("data-content") !== "attaching", "a press on the canvas cancels the wire");
  assert.match(await (await find("#canvas-hint")).getText(), /Wire canceled/, "the press shows its own notice");
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.deepEqual([await parts(), (await findAll("[data-wire-to]")).length], [2, 0]);

  await release("Data", "out", spot);
  await click('#context-bar [data-attach="OUTPUT"]');
  await eventually(async () => (await findAll(wireElement("OUT1", "in"))).length === 1, "the Output arrives connected");
  assert.equal(await (await find(pin("OUT1", "in"))).getAttribute("data-width"), "4", "the Output takes the wire's width");
  await click('[data-component="Data"] .component-handle');
  const live = await driver.findElement(By.xpath('//*[@id="selection-actions"]//label[normalize-space(.)="Value"]/input'));
  await driver.executeScript("arguments[0].focus(); arguments[0].select()", live);
  await live.sendKeys("10x1", Key.ENTER);
  await eventually(async () => await value("OUT1") === "10X1", "the new Output shows the bus value");

  // A wire drawn back from a bus input offers an Input or a Join.
  const before = await point(380, 470);
  assert.equal(await emptyAt(driver, before), true);
  await release("Shown", "in", before);
  assert.deepEqual(await attachChoices(findAll), ["INPUT", "JOIN"], "a bus input offers an Input or a Join");
  await click('#context-bar [data-attach="JOIN"]');
  await eventually(async () => (await findAll(wireElement("Shown", "in"))).length === 1, "the Join arrives connected");
  assert.equal(await wireLabel(driver, find, "Shown", "in"), "JOIN1.out → Shown.in");
  assert.equal(await (await find(pin("JOIN1", "out"))).getAttribute("data-width"), "4", "the Join takes the wire's width");
});

test("Firefox ends a released wire on a chosen pin of a saved circuit from a paired companion", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-attach-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const save = async (name, components, links) => {
    const wires = links.map(([source, output, target, input]) => ({
      from: { component: source, pin: output }, to: { component: target, pin: input },
    }));
    const positions = Object.fromEntries(components.map(({ id }, index) => [id, { x: 100, y: 80 + index * 36 }]));
    await writeFile(join(workspace, `${name}.json`), JSON.stringify({
      version: 1, id: randomUUID(), revision: randomUUID(), netlist: { components, wires }, positions,
    }));
  };
  await save("Full adder", [
    { id: "a", type: "INPUT", initial: 0 }, { id: "b", type: "INPUT", initial: 0 }, { id: "carry_in", type: "INPUT", initial: 0 },
    { id: "xor_ab", type: "XOR" }, { id: "xor_sum", type: "XOR" }, { id: "and_ab", type: "AND" }, { id: "and_carry", type: "AND" },
    { id: "or_carry", type: "OR" }, { id: "sum", type: "OUTPUT" }, { id: "carry_out", type: "OUTPUT" },
  ], [
    ["a", "out", "xor_ab", "a"], ["b", "out", "xor_ab", "b"], ["xor_ab", "out", "xor_sum", "a"], ["carry_in", "out", "xor_sum", "b"],
    ["a", "out", "and_ab", "a"], ["b", "out", "and_ab", "b"], ["xor_ab", "out", "and_carry", "a"], ["carry_in", "out", "and_carry", "b"],
    ["and_ab", "out", "or_carry", "a"], ["and_carry", "out", "or_carry", "b"], ["xor_sum", "out", "sum", "in"],
    ["or_carry", "out", "carry_out", "in"],
  ]);
  await save("Pass through", [{ id: "out", type: "INPUT", initial: 0 }, { id: "in", type: "OUTPUT" }], [["out", "out", "in", "in"]]);
  await save("Wide", [{ id: "bus", type: "INPUT", width: 4, initial: "0000" }, { id: "shown", type: "OUTPUT", width: 4 }],
    [["bus", "out", "shown", "in"]]);
  await save("Clock", [{ id: "clock", type: "CLOCK" }], []);
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, chord, place, point, pinCenter } = await openEditor(t);
  const eventually = (check, message) => driver.wait(check, 5_000, message);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await click("#workspace-close");
  await place("INPUT", "A", 100, 145);

  const from = await pinCenter("A", "out");
  const spot = await point(420, 300);
  await driver.actions().move(from).press().move({ x: from.x + 30, y: from.y + 40, duration: 100 }).move(spot).release().perform();
  const saved = await driver.wait(until.elementLocated(By.css("#context-bar select#attach-saved")), 5000,
    "the bar lists saved circuits with a matching pin");
  const options = async () => Promise.all((await saved.findElements(By.css("option"))).map((option) => option.getText()));
  assert.deepEqual(await options(), ["Saved circuit…", "Full adder · a", "Full adder · b", "Full adder · carry_in", "Pass through"],
    "one-bit inputs of saved circuits, named by pin when a circuit has several, without a bus input or a stateful circuit");
  await (await saved.findElement(By.xpath('.//option[normalize-space(.)="Full adder · b"]'))).click();

  const wire = await driver.wait(until.elementLocated(By.css('[data-wire-to$=".b"]')), 5000, "the saved circuit arrives connected");
  const placement = (await wire.getAttribute("data-wire-to")).slice(0, -2);
  assert.match(await (await find(`[data-component="${placement}"] .component-handle`)).getAttribute("aria-label"), /\(Full adder\)$/);
  assert.equal(await wireLabel(driver, find, placement, "b"), `A.out → ${placement}.b`, "the wire ends on the chosen pin");
  await click('[data-component="A"] .switch-track');
  await eventually(async () => await (await find(wireElement(placement, "b"))).getAttribute("data-level") === "1", "A drives pin b");

  // The saved file keeps connections and positions only, with no wire geometry.
  await showWorkspace(driver);
  await (await driver.wait(until.elementLocated(By.id("circuit-name")), 5000)).sendKeys("Attached");
  await click("#workspace-save");
  await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  await click("#workspace-close");
  const file = JSON.parse(await readFile(join(workspace, "Attached.json"), "utf8"));
  assert.deepEqual(Object.keys(file).sort(), ["id", "netlist", "positions", "revision", "version"]);
  assert.deepEqual(Object.keys(file.netlist).sort(), ["components", "wires"]);
  assert.deepEqual(file.netlist.wires, [{ from: { component: "A", pin: "out" }, to: { component: placement, pin: "b" } }]);
  assert.deepEqual(Object.keys(file.positions).sort(), ["A", placement].sort());

  await chord("z", Key.CONTROL);
  await eventually(async () => (await findAll(`[data-component="${placement}"]`)).length === 0, "one undo removes the placement");
  assert.equal((await findAll("[data-wire-to]")).length, 0, "and its wire");
});

test("Firefox fans a signal out when two wires are drawn from the same output in a row", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, place, drawWire, value, click } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("OUTPUT", "X", 420, 165);
  await place("OUTPUT", "Y", 420, 330);
  await drawWire("A", "X", "in");
  // The wire just drawn is selected, and A.out is its source pin.
  assert.equal(await (await find(wireElement("X", "in"))).getAttribute("aria-pressed"), "true", "the wire just drawn is selected");
  await drawWire("A", "Y", "in");
  await driver.wait(async () => (await findAll(wireElement("Y", "in"))).length === 1, 3000, "the second wire from A reaches Y");
  assert.equal((await findAll(wireElement("X", "in"))).length, 1, "the first wire stays");
  await click('[data-component="A"] .switch-track');
  await driver.wait(async () => await value("X") === "1" && await value("Y") === "1", 3000, "both outputs follow A");
});

for (const connection of ["click", "reverse", "drag", "keyboard"]) {
  test(`wiring by ${connection} keeps every symbol and focuses the new wire`, { timeout: 60_000 }, async (t) => {
    const { driver, find, findAll, place, drawWire, click, type, value } = await openEditor(t);
    await place("INPUT", "A", 140, 180);
    await place("OUTPUT", "OUT1", 440, 180);
    await place("NOT", "Later", 680, 300);
    await driver.executeScript(`
      window.removedSymbols = [];
      new MutationObserver(records => {
        for (const record of records) for (const node of record.removedNodes) {
          if (node.nodeType === 1 && node.hasAttribute('data-component')) window.removedSymbols.push(node.getAttribute('data-component'));
        }
      }).observe(document.querySelector('#circuit'), { subtree: true, childList: true });
    `);
    if (connection === "drag") await drawWire("A", "OUT1", "in");
    else if (connection === "keyboard") {
      await driver.executeScript("arguments[0].focus()", await find(pin("A", "out")));
      await type(Key.ENTER);
      // Tab reaches OUT1's body, then its input pin in the canvas's DOM order.
      await type(Key.TAB, Key.TAB);
      assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-pin"), "in", "Tab reaches OUT1's body, then its input pin");
      await type(Key.ENTER);
    } else {
      const pins = [pin("A", "out"), pin("OUT1", "in")];
      if (connection === "reverse") pins.reverse();
      await click(pins[0]);
      await click(pins[1]);
    }
    assert.equal((await findAll(wireElement("OUT1", "in"))).length, 1);
    for (const id of ["A", "OUT1", "Later"]) {
      assert.equal((await findAll(`[data-component="${id}"]`)).length, 1, `${id} stays attached exactly once`);
      assert.ok(await (await find(`[data-component="${id}"] .component-handle`)).isDisplayed(), `${id} stays visible`);
    }
    assert.deepEqual(await driver.executeScript("return window.removedSymbols"), [], "wiring never detaches existing symbols");
    if (connection === "keyboard") assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-wire-to"), "OUT1.in", "focus follows the newly connected wire");
    await click('[data-component="A"] .switch-track');
    await driver.wait(async () => await value("OUT1") === "1", 3000);
    await click('button[title^="Undo"]');
    assert.equal((await findAll(wireElement("OUT1", "in"))).length, 0);
    await click('button[title^="Redo"]');
    assert.equal((await findAll(wireElement("OUT1", "in"))).length, 1);
    assert.equal(await value("OUT1"), "1");
    assert.ok(await (await find('[data-component="Later"] .component-handle')).isDisplayed());
  });
}

test("Firefox resolves a press between two close pins to the nearer one at any zoom", { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openPhoneEditor(t);
  const { dotCenter, pressedPin, click, cancel } = pinTargets(driver);
  async function pressBetween(fraction) {
    const a = await dotCenter("XOR", "a");
    const b = await dotCenter("XOR", "b");
    await click({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction });
    const pressed = await pressedPin();
    if (pressed) await cancel();
    return pressed;
  }
  for (const zoomOuts of [0, 2]) {
    for (let step = 0; step < zoomOuts; step++) await (await find('[aria-label="Zoom out"]')).click();
    const zoom = await zoomPercent(find);
    // Both XOR inputs carry a wire, so a press on either picks that wire's end up.
    assert.equal(await pressBetween(0.35), "XOR.a", `at ${zoom}%, a press nearer XOR.a picks up its wire`);
    assert.equal(await pressBetween(0.65), "XOR.b", `at ${zoom}%, a press nearer XOR.b picks up its wire`);
  }
});

test("Firefox selects a wire clicked beside a pin, and still starts a wire from empty canvas beside one", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll } = await openEditor(t, { example: true });
  for (let step = 0; step < 4; step++) await (await find('[aria-label="Zoom out"]')).click();
  assert.equal(await zoomPercent(find), 82);
  const { dotCenter, pressedPin, click, cancel } = pinTargets(driver);

  // The wire from B meets XOR.b from the left. A click on it 9 px from the pin is a click on the wire.
  const b = await dotCenter("XOR", "b");
  const onWire = { x: Math.round(b.x - PIN_TARGET_REACH), y: Math.round(b.y) };
  assert.equal(await driver.executeScript(`
    return document.elementFromPoint(arguments[0], arguments[1])?.closest("[data-wire-to]")?.dataset.wireTo;
  `, onWire.x, onWire.y), "XOR.b", "the point is on the wire's own hit area");
  await click(onWire);
  assert.equal(await pressedPin(), null, "no wire starts from the pin");
  await driver.wait(async () => /B\.out[\s\S]*XOR\.b/.test(await (await find("#selection-actions")).getText()), 2000,
    "the wire is selected");
  assert.equal((await findAll(".editor-pin[data-anchor]")).length, 0);
  await driver.actions().sendKeys(Key.ESCAPE).perform();

  // Above A's output is empty canvas, so a press there 9 px from the pin still starts a wire from it.
  const a = await dotCenter("A", "out");
  await click({ x: a.x, y: a.y - PIN_TARGET_REACH });
  assert.equal(await pressedPin(), "A.out", "empty canvas 9 px from the pin starts a wire from it");
  await cancel();
});
