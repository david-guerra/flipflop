import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { Pointer } from "selenium-webdriver/lib/input.js";
import {
  openEditor, openCircuitMenu, expectIdentity, pin, wireElement, namedOutputs, showSignals, pickerOver,
  openSharedEditor, writeDenseWorkspace, smallCircuit, expectReachable, settle,
} from "./helpers.mjs";

test("zoomed-out library placement keeps a rejected name and its explanation visible", async (t) => {
  const { driver, find, click, type } = await openEditor(t, { library: true });
  await click('[aria-label="Zoom out"]');
  await click('[aria-label="Zoom out"]');
  const area = await (await find("#canvas-scroll")).getRect();
  const bottom = area.y + area.height;
  await click("#choice-AND");
  await driver.actions().move({ x: area.x + 120, y: bottom - 8 }).click().perform();
  await type("1st", Key.ENTER);
  const hint = await find("#canvas-hint");
  await driver.wait(until.elementIsVisible(hint), 2000);
  const message = await hint.getRect();
  const field = await (await find("#component-id")).getRect();
  assert.ok(message.y + message.height <= bottom && field.y + field.height <= bottom);
  assert.ok(message.y + message.height <= field.y || field.y + field.height <= message.y);
  await type("Gate", Key.ENTER);
  const actions = await find("#selection-actions");
  await driver.wait(until.elementIsVisible(actions), 2000);
  const toolbar = await actions.getRect();
  assert.ok(toolbar.y >= area.y && toolbar.y + toolbar.height <= bottom);
});

test("a library tap places once at 100% and keeps the name field on screen", async (t) => {
  const { driver, find, findAll, centerOf, distance } = await openEditor(t, { library: true });
  const finger = new Pointer("finger", Pointer.Type.TOUCH);
  const tap = ({ x, y }) => driver.actions().insert(finger,
    finger.move({ x: Math.round(x), y: Math.round(y) }), finger.press(), finger.release()).perform();
  await tap(await centerOf(await find("#choice-OUTPUT")));
  await driver.wait(until.elementLocated(By.css('[aria-label="OUTPUT preview"]')), 2000);
  const canvas = await (await find("#canvas-scroll")).getRect();
  const spot = { x: canvas.x + canvas.width - 35, y: canvas.y + 80 };
  await tap(spot);
  const handle = await driver.wait(until.elementLocated(By.css('[data-component="OUT1"] .component-handle')), 2000);
  await driver.wait(async () => distance(await centerOf(handle), spot) < 3, 2000, "Output stays at the tap after the strip opens");
  assert.equal((await findAll("[data-component]")).length, 1);
  const field = await (await find("#component-id")).getRect();
  assert.ok(field.width > 0 && field.x + field.width <= canvas.x + canvas.width);
});

test("library placement on a panned half adder keeps naming and wiring in separate undo steps", async (t) => {
  const { driver, find, findAll, click, type, chord, point, centerOf, distance, pinCenter, drawWire, value } =
    await openEditor(t, { example: true, library: true });
  await click('[aria-label="Reset zoom to 100%"]');
  const xor = await pinCenter("XOR", "out");
  await driver.actions().scroll(Math.round(xor.x), Math.round(xor.y), 0, -120).perform();
  const zoom = () => find('[aria-label="Reset zoom to 100%"]').then(button => button.getText());
  await driver.wait(async () => parseInt(await zoom()) > 100, 2000);
  await click("#hand-tool");
  await driver.actions().move(xor).press().move({ x: xor.x - 50, y: xor.y - 35 }).release().perform();
  const anchor = await pinCenter("XOR", "out");
  const scale = await zoom();
  const spot = await point(495, 300);
  await click("#choice-OUTPUT");
  await driver.actions().move(spot).perform();
  assert.ok(distance(await centerOf(await find('[aria-label="OUTPUT preview"] .body')), spot) < 4);
  await driver.actions().click().perform();
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "component-id");
  assert.equal(await (await find("#hand-tool")).getAttribute("aria-pressed"), "false");
  await type("Probe", Key.ENTER);
  const probe = '[data-component="Probe"] .component-handle';
  const handle = await driver.wait(until.elementLocated(By.css(probe)), 3000);
  assert.equal((await findAll("[data-component]")).length, 7);
  assert.ok(distance(await centerOf(handle), spot) < 4);
  assert.ok(distance(await pinCenter("XOR", "out"), anchor) < 2);
  assert.equal(await zoom(), scale);
  await drawWire("XOR", "Probe", "in");
  await driver.wait(async () => await value("Probe") === "0", 3000);
  await driver.actions().move(await centerOf(await find('[aria-label="Toggle B"]'))).click().perform();
  await driver.wait(async () => await value("Probe") === "1" && await value("Sum") === "1", 3000);
  await chord("z", Key.CONTROL);
  await driver.wait(async () => await value("Probe") === "X", 3000);
  await chord("z", Key.CONTROL);
  await driver.wait(until.stalenessOf(handle), 3000);
  assert.equal((await findAll("[data-component]")).length, 6);
  await chord("z", Key.CONTROL, Key.SHIFT);
  await driver.wait(until.elementLocated(By.css(probe)), 3000);
  assert.equal(await value("Probe"), "X");
  await chord("z", Key.CONTROL, Key.SHIFT);
  await driver.wait(async () => await value("Probe") === "1", 3000);
});

test("Enter on a library result places beside the selection and reveals it for naming", async (t) => {
  const { driver, find, place, type, centerOf } = await openEditor(t, { library: true });
  await place("INPUT", "Source", 855, 170);
  await (await find('[aria-label="Find a component"]')).sendKeys("xor");
  await type(Key.ENTER);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "component-id");
  await type("Parity", Key.ENTER);
  const gate = await driver.wait(until.elementLocated(By.css('[data-component="Parity"] .component-handle')), 3000);
  const source = await centerOf(await find('[data-component="Source"] .component-handle'));
  const target = await centerOf(gate);
  const canvas = await (await find("#canvas-scroll")).getRect();
  assert.ok(target.x > source.x && Math.abs(target.y - source.y) < 3);
  assert.ok(target.x < canvas.x + canvas.width, "new gate is visible");
});

test("Firefox keeps the picker and its placement in view near the sheet origin", async (t) => {
  const { driver, find, click, type, centerOf, distance } = await openEditor(t);
  await driver.manage().window().setRect({ width: 1024, height: 500 });
  await click("#hand-tool");
  const area = await (await find("#canvas-scroll")).getRect();
  const inside = (x, y) => ({ x: area.x + x, y: area.y + y });
  await driver.actions().move(inside(90, 65)).press().move(inside(450, 155)).release().perform();
  await type(Key.ESCAPE);
  await driver.actions().move(inside(110, 90)).doubleClick().perform();
  const picker = await (await find("#component-picker")).getRect();
  assert.ok(picker.y >= area.y && picker.y + picker.height <= area.y + area.height);
  const marker = await centerOf(await find(".placement-marker"));
  await click('#component-picker [data-place="INPUT"]');
  await type(Key.ENTER);
  assert.ok(distance(marker, await centerOf(await find('[data-component="A"] .component-handle'))) < 3);
});

test("Firefox shows every built-in part in the picker where the canvas has room, and keeps it inside a short one", { timeout: 45_000 }, async (t) => {
  const { driver, find, type } = await openEditor(t);
  const openPicker = async (height, fraction) => {
    await driver.manage().window().setRect({ width: 1240, height });
    await settle();
    const area = await (await find("#canvas-scroll")).getRect();
    await driver.actions().move({ x: Math.round(area.x + area.width / 5), y: Math.round(area.y + area.height * fraction) }).contextClick().perform();
    const picker = await find("#component-picker");
    await driver.wait(until.elementIsVisible(picker), 3000);
    const { y, height: tall } = await picker.getRect();
    assert.ok(y >= area.y && y + tall <= area.y + area.height, `the picker stays inside the canvas, opened ${fraction} down ${height} px`);
    const inView = await driver.executeScript(`
      const { top, bottom } = arguments[0].getBoundingClientRect();
      return [...arguments[0].querySelectorAll("[data-place]")].map((part) => {
        const rect = part.getBoundingClientRect();
        return rect.top >= top && rect.bottom <= bottom;
      });
    `, picker);
    return { picker, inView };
  };
  for (const fraction of [0.15, 0.5, 0.75]) {
    const { inView } = await openPicker(900, fraction);
    assert.equal(inView.length, 15);
    assert.ok(inView.every(Boolean), `every part shows without scrolling, opened ${fraction} down the canvas`);
    await type(Key.ESCAPE);
  }
  const { picker, inView } = await openPicker(420, 0.5);
  assert.equal(inView.at(-1), false, "a short canvas has no room for all");
  await driver.executeScript("arguments[0].scrollTop = arguments[0].scrollHeight", picker);
  await expectReachable(driver, ['#component-picker [data-place="LOW"]']);
});

test("Firefox edits a name in place of its label, clear of the part, at any zoom", { timeout: 90_000 }, async (t) => {
  const child = smallCircuit("child");
  const kinds = ["INPUT", "OUTPUT", "CLOCK", "LOW", "AND", "OR", "NOT", "NAND", "NOR", "XOR", "DFF", "SPLIT", "JOIN", "BUS", "SUBCIRCUIT"];
  const buses = { SPLIT: { width: 4 }, JOIN: { width: 4 }, BUS: { type: "INPUT", width: 4, initial: "0000" }, INPUT: { initial: 0 },
    SUBCIRCUIT: { circuitId: child.id } };
  const sheet = {
    version: 3, id: randomUUID(), revision: randomUUID(),
    netlist: { components: kinds.map((kind) => ({ id: `my_${kind}`, type: kind, ...buses[kind] })), wires: [] },
    positions: Object.fromEntries(kinds.map((kind, index) => [`my_${kind}`, { x: 200 + index % 5 * 220, y: 200 + Math.floor(index / 5) * 180 }])),
  };
  const { driver, find, click, type, reopen } = await openSharedEditor(t, await writeDenseWorkspace(t, { child, sheet }), { library: false });
  await reopen(sheet.id);
  const field = await find("#component-id");
  const measure = (id) => driver.executeScript(`
    const group = document.querySelector('[data-component="' + arguments[0] + '"]');
    const rect = (element) => (({ left, right, top, bottom }) => ({ left, right, top, bottom }))(element.getBoundingClientRect());
    const label = group.querySelector(".id-label");
    return { label: rect(label), shown: getComputedStyle(label).visibility === "visible", name: label.textContent,
      body: rect(group.querySelector(".body, .bus-trunk")), field: rect(document.getElementById("component-id")) };
  `, id);
  const zoom = async () => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText());
  const zoomTo = async (level) => {
    for (let step = 0; step < 30 && Math.sign(level - await zoom()); step++) {
      const before = await zoom();
      await click(`[aria-label="Zoom ${level > before ? "in" : "out"}"]`);
      if (Math.sign(level - await zoom()) !== Math.sign(level - before)) break;
    }
  };
  const problems = [];
  for (const level of [50, 100, 250]) {
    await zoomTo(level);
    for (const kind of kinds) {
      const id = `my_${kind}`;
      await driver.executeScript(`
        const handle = document.querySelector('[data-component="' + arguments[0] + '"] .component-handle');
        handle.scrollIntoView({ block: "center", inline: "center" });
        handle.focus({ preventScroll: true });
      `, id);
      await type(Key.ENTER, Key.F2);
      await driver.wait(until.elementIsVisible(field), 3000, `${id} can be renamed`);
      const { label, shown, body, field: box } = await measure(id);
      const at = `${kind} at ${await zoom()}%`;
      if (shown) problems.push(`${at}: the label shows through`);
      if (Math.abs((label.left + label.right - box.left - box.right) / 2) > 2) problems.push(`${at}: the field is not centred on the label`);
      const middle = (label.top + label.bottom) / 2;
      if (middle < box.top || middle > box.bottom) problems.push(`${at}: the field is off the label`);
      if (box.bottom > body.top + 1) problems.push(`${at}: the field covers ${box.bottom - body.top} px of the part`);
      await type(Key.ESCAPE);
      await driver.wait(until.elementIsNotVisible(field), 3000);
      if (!(await measure(id)).shown) problems.push(`${at}: the label stays away after Esc`);
    }
  }
  assert.deepEqual(problems, []);
  await type(Key.F2);
  await driver.wait(until.elementIsVisible(field), 3000);
  await type("renamed", Key.ENTER);
  await driver.wait(until.elementLocated(By.css('[data-component="renamed"]')), 3000);
  const { shown, name } = await measure("renamed");
  assert.deepEqual({ shown, name }, { shown: true, name: "renamed" }, "the label is back with the new name after Enter");
});

test("Firefox builds a half adder from a blank circuit with the dock alone", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, type, point, drawWire, value } = await openEditor(t);
  assert.match(await (await find("#empty-board")).getText(), /Start with a component/);
  const placeFromDock = async (item, choice, x, y, name) => {
    await click(`#dock [data-dock="${item}"]`);
    if (choice) {
      assert.equal(await (await find(`#dock [data-dock="${item}"]`)).getAttribute("aria-expanded"), "true");
      await click(`#context-bar [data-choice="${choice}"]`);
    }
    assert.match(await (await find("#context-bar")).getText(), /Place [\s\S]*Click to place/);
    await driver.actions().move(await point(x, y)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(...(name ? [name] : []), Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000);
  };
  await placeFromDock("INPUT", null, 110, 165);
  await placeFromDock("INPUT", null, 110, 330);
  await placeFromDock("gates", "XOR", 340, 165, "xor");
  await placeFromDock("gates", "AND", 340, 330, "and");
  await placeFromDock("OUTPUT", null, 570, 165, "Sum");
  await placeFromDock("OUTPUT", null, 570, 330, "Carry");
  assert.equal((await findAll("[data-component]")).length, 6);
  for (const [source, target, input] of [
    ["A", "xor", "a"], ["B", "xor", "b"], ["A", "and", "a"], ["B", "and", "b"], ["xor", "Sum", "in"], ["and", "Carry", "in"],
  ]) await drawWire(source, target, input);
  const toggle = (id) => click(`[data-component="${id}"] .switch-track`);
  for (const [change, sum, carry] of [[null, "0", "0"], ["A", "1", "0"], ["B", "0", "1"], ["A", "1", "0"]]) {
    if (change) await toggle(change);
    await driver.wait(async () => await value("Sum") === sum && await value("Carry") === carry, 3000,
      `after ${change ?? "wiring"}, Sum ${sum} and Carry ${carry}`);
  }
  await showSignals(driver);
  assert.deepEqual(await namedOutputs(driver), { Sum: "1", Carry: "0" });
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
});

test("the picker places components near the pointer and names them on the canvas", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, centerOf, distance, type } = await openEditor(t);
  const component = (id) => driver.wait(
    until.elementLocated(By.css(`[data-component="${id}"] .component-handle`)), 5000,
    `component ${id} should appear on the canvas`,
  );

  const gateSpot = await point(380, 165);
  await driver.actions().move(gateSpot).doubleClick().perform();
  const picker = await find("#component-picker");
  assert.ok(await picker.isDisplayed());
  assert.ok(distance(await centerOf(picker), gateSpot) < 160, "picker opens near the pointer");
  await click('#component-picker [data-place="XOR"]');
  assert.equal(await picker.isDisplayed(), false);
  const name = await find("#component-id");
  assert.ok(await name.isDisplayed());
  assert.equal(await name.getAttribute("value"), "XOR1");
  assert.ok(distance(await centerOf(name), gateSpot) < 80, "the name field opens on the new component");
  assert.ok(distance(await centerOf(await component("XOR1")), gateSpot) < 30, "XOR lands where intended");
  await type("xor", Key.ENTER);
  assert.equal(await name.isDisplayed(), false);
  assert.ok(distance(await centerOf(await component("xor")), gateSpot) < 30);

  await driver.actions().move(await point(120, 165)).doubleClick().perform();
  await click('#component-picker [data-place="INPUT"]');
  assert.equal(await name.getAttribute("value"), "A");
  await type(Key.ENTER);
  assert.equal(await find('[data-component="A"] .node-value').then((value) => value.getText()), "0");

  await driver.actions().move(await point(650, 165)).contextClick().perform();
  await click('#component-picker [data-place="OUTPUT"]');
  await type("1st", Key.ENTER);
  const hint = await find("#canvas-hint");
  assert.match(await hint.getText(), /invalid component ID "1st"/);
  assert.ok(distance(await centerOf(hint), await centerOf(name)) < 120, "the error appears beside the name field");
  assert.ok(await name.isDisplayed(), "the name field stays open with the ID selected to fix it");
  await type("Sum", Key.ENTER);
  assert.equal((await findAll('[data-component="Sum"]')).length, 1);
  assert.equal((await findAll('[data-component="OUT1"]')).length, 0);

  await driver.actions().doubleClick(await component("xor")).perform();
  assert.equal(await name.getAttribute("value"), "xor");
  await type("parity", Key.ESCAPE);
  assert.equal(await name.isDisplayed(), false);
  assert.equal((await findAll('[data-component="xor"]')).length, 1, "Escape keeps the current ID");

  // Text goes in all at once, as a paste does.
  await driver.actions().doubleClick(await component("xor")).perform();
  await driver.executeScript("document.execCommand('insertText', false, 'g'.repeat(5000))");
  assert.equal(await name.getAttribute("value"), "g".repeat(32), "a paste stops at the longest name a part can have");
  await type(Key.ENTER);
  await component("g".repeat(32));
  assert.equal(await hint.isDisplayed(), false, "that name is accepted");
});

test("a name still being typed is kept when the next press starts another action", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, type, drawWire, value } = await openEditor(t);
  const exists = async (id) => (await findAll(`[data-component="${id}"]`)).length === 1;
  await driver.actions().move(await point(120, 165)).doubleClick().perform();
  await click('#component-picker [data-place="INPUT"]');
  await type("Go");
  // Until the name is committed, the component still has its default ID.
  await click('[data-component="A"] .switch-track');
  assert.ok(await exists("Go"), "pressing the switch keeps the typed name");
  assert.equal(await value("Go"), "1", "the same press toggles the input");

  await driver.actions().move(await point(420, 165)).doubleClick().perform();
  await click('#component-picker [data-place="OUTPUT"]');
  await type("Lamp");
  await drawWire("Go", "OUT1", "in");
  assert.ok(await exists("Lamp"), "starting a wire keeps the typed name");
  assert.equal(await value("Lamp"), "1", "the same drag connects the wire");

  await driver.actions().move(await point(420, 330)).doubleClick().perform();
  await click('#component-picker [data-place="XOR"]');
  await type("gate");
  const before = await find('[data-component="Go"]').then((group) => group.getAttribute("transform"));
  await driver.actions().dragAndDrop(await find('[data-component="Go"] .component-handle'), { x: 0, y: 60 }).perform();
  assert.ok(await exists("gate"), "dragging another component keeps the typed name");
  assert.notEqual(await find('[data-component="Go"]').then((group) => group.getAttribute("transform")), before,
    "the same drag moves the component");
});

test("the keyboard places, wires, toggles, renames, and removes", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, board, value, type, point } = await openEditor(t);
  const focus = async (selector) => driver.executeScript("arguments[0].focus()", await find(selector));
  const position = (id) => find(`[data-component="${id}"]`).then((group) => group.getAttribute("transform"));
  await driver.executeScript("arguments[0].focus()", board);

  await type("a");
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-label"), "Find a component",
    "A finds a component in the library");
  await type("inp", Key.ENTER);
  assert.equal(await (await find("#component-id")).getAttribute("value"), "A");
  await type(Key.ENTER);
  await type("a", Key.ARROW_DOWN, Key.ENTER);
  assert.equal(await (await find("#component-id")).getAttribute("value"), "OUT1", "arrow keys choose in the library");
  await type("Y", Key.ENTER);
  assert.notEqual(await position("Y"), await position("A"), "keyboard placement avoids stacking components");

  await focus(pin("A", "out"));
  await type(Key.ENTER);
  assert.equal((await findAll(".pending-wire")).length, 1);
  await type(Key.ESCAPE);
  assert.equal((await findAll(".pending-wire")).length, 0, "Esc cancels a wire");
  await type(Key.ENTER);
  const anchored = await (await find(".pending-wire")).getAttribute("d");
  await driver.actions().move(await point(300, 420)).perform();
  assert.equal(await (await find(".pending-wire")).getAttribute("d"), anchored, "a keyboard wire ignores the mouse");
  await focus(pin("Y", "in"));
  assert.equal(await (await find(pin("Y", "in"))).getAttribute("data-snapped"), "true", "the focused pin is the target");
  await type(Key.ENTER);
  assert.equal((await findAll(wireElement("Y", "in"))).length, 1);

  await focus('[data-component="A"] .input-switch');
  await type(Key.SPACE);
  assert.deepEqual(await Promise.all([value("A"), value("Y")]), ["1", "1"]);
  await type("t");
  assert.equal(await value("Y"), "0", "T toggles the focused switch");
  await focus('[data-component="A"] .component-handle');
  await type(Key.ENTER, "t");
  assert.equal(await value("Y"), "1", "T toggles the selected input");
  const placed = await position("A");
  await type(Key.ARROW_DOWN, Key.ARROW_RIGHT);
  assert.notEqual(await position("A"), placed, "arrow keys move the focused component");

  await type(Key.F2);
  const name = await find("#component-id");
  assert.equal(await name.getAttribute("value"), "A");
  await type("In", Key.ENTER);
  assert.equal((await findAll(wireElement("Y", "in"))).length, 1);
  assert.equal(await value("In"), "1", "renaming keeps the wire and the input value");
  await openCircuitMenu(driver);
  await driver.findElement(By.linkText("Setup")).then((link) => driver.executeScript("arguments[0].focus()", link));
  await type(Key.BACK_SPACE, Key.DELETE);
  assert.equal((await findAll('[data-component="In"]')).length, 1, "editing keys outside the canvas leave the circuit alone");

  await focus(wireElement("Y", "in"));
  await type(Key.ENTER, Key.DELETE);
  assert.equal((await findAll("[data-wire-to]")).length, 0);
  await focus('[data-component="Y"] .component-handle');
  await type(Key.ENTER, Key.BACK_SPACE);
  assert.equal((await findAll('[data-component="Y"]')).length, 0);

  await type("?");
  assert.ok(await (await find("#shortcuts")).isDisplayed(), "? lists the shortcuts");
  await type(Key.ESCAPE);
  await driver.wait(async () => !await (await find("#shortcuts")).isDisplayed(), 2000, "Esc closes the shortcuts");
});

test("Firefox places the same part again with Shift-click and names only the last one", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, click, point, type } = await openEditor(t);
  await click('#dock [data-dock="INPUT"]');
  assert.match(await (await find("#context-bar")).getText(), /Click to place · Shift to repeat/);
  await click('#placement-width option[value="4"]');
  for (const y of [120, 240]) await driver.actions().move(await point(150, y)).keyDown(Key.SHIFT).click().keyUp(Key.SHIFT).perform();
  await driver.wait(async () => (await findAll("[data-component]")).length === 2, 3000, "each Shift-click places a part");
  assert.equal(await (await find("#component-id")).isDisplayed(), false, "Shift-click places without naming");
  await find('[aria-label="4-bit INPUT preview"]');

  await driver.actions().move(await point(150, 360)).click().perform();
  await driver.wait(until.elementIsVisible(await find("#component-id")), 5000, "a plain click places and names the last one");
  assert.equal(await (await find("#component-id")).getAttribute("value"), "C");
  await type("Bus", Key.ENTER);
  for (const id of ["A", "B", "Bus"]) assert.equal(await (await find(pin(id, "out"))).getAttribute("data-width"), "4", `${id} keeps the width`);
  for (const left of [2, 1, 0]) {
    await click('[title^="Undo ("]');
    await driver.wait(async () => (await findAll("[data-component]")).length === left, 3000, "each placement is one undo step");
  }
});

test("Firefox names and draws a part the same in the quick picker, the dock and the library", { timeout: 45_000 }, async (t) => {
  const { driver, find, point } = await openEditor(t, { library: true });
  const drawing = `const drawing = (item) => { const svg = item.querySelector("svg"); return svg && svg.getAttribute("viewBox") + svg.innerHTML; };`;
  const library = await driver.executeScript(`${drawing}
    return Object.fromEntries([...document.querySelectorAll('#component-results [role="option"]')]
      .map((item) => [item.textContent.trim(), drawing(item)]));
  `);
  const docked = await driver.executeScript(`${drawing}
    return Object.fromEntries(["INPUT", "OUTPUT"].map((kind) => document.querySelector('#dock [data-dock="' + kind + '"]'))
      .map((item) => [item.textContent.trim(), drawing(item)]));
  `);
  for (const [label, icon] of Object.entries(docked)) assert.equal(icon, library[label], `the dock's ${label}`);

  // Opened near the top left, the picker shares its first rows with the zoom controls.
  await driver.actions().move(await point(40, 120)).doubleClick().perform();
  await driver.wait(until.elementIsVisible(await find("#component-picker")), 2000);
  assert.equal(await pickerOver(driver, "Canvas navigation"), "picker", "the picker opens on top of the zoom controls");
  const picked = await driver.executeScript(`${drawing}
    return [...document.querySelectorAll("#component-picker [data-place]")].map((item) => {
      const key = item.getAttribute("aria-keyshortcuts");
      const text = item.textContent.trim();
      return { kind: item.dataset.place, key, label: key ? text.slice(0, -key.length).trim() : text, icon: drawing(item) };
    });
  `);
  assert.deepEqual(picked.map(({ kind, key }) => [kind, key]), [
    ["INPUT", "I"], ["XOR", "X"], ["AND", "A"], ["OUTPUT", "O"], ["CLOCK", "C"], ["DFF", "D"], ["NOT", "N"], ["OR", "R"],
    ["NAND", "B"], ["NOR", "V"], ["BUS_INPUT", null], ["BUS_OUTPUT", null], ["SPLIT", null], ["JOIN", null], ["LOW", null],
  ], "the picker keeps its order and letter keys");
  // The library has no separate bus input or output: a width makes one from an Input or Output.
  const shared = picked.filter(({ kind }) => !kind.startsWith("BUS_"));
  assert.deepEqual(shared.map(({ label }) => label).sort(), Object.keys(library).sort());
  assert.deepEqual(shared.filter(({ label, icon }) => icon !== library[label]).map(({ label }) => label), [],
    "every part is drawn as the library draws it");
});
