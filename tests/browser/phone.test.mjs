import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startCompanion } from "../companion-process.mjs";
import {
  openSavedLibrary, circuitOpened, openSaved, TITLE_MENU, showWorkspace, pin, wireElement, simulationControls,
  namedOutputs, showSignals, pickerOver, openPhoneEditor, smallTouchTargets, inViewport, actionNamed, pathBar,
  writeDenseWorkspace, selectedParts, drawnParts, emptyAt, alongWire, wireLabel, circuitAction, closeWorkspace,
  smallCircuit, showSavedPins, expectReachable, zoomPercent, settle, pinTargets, PIN_TARGET_REACH, selectForBar,
} from "./helpers.mjs";

test("Firefox pans with one finger and pinches with two at phone width without editing the circuit", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, centerOf, distance, tap, swipe, twoFingers, handle, zoom, canUndo } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  for (const id of ["Sum", "Carry"]) {
    const { x, y, width, height } = await (await handle(id)).getRect();
    assert.ok(x >= canvas.x && x + width <= canvas.x + canvas.width && y >= canvas.y && y + height <= canvas.y + canvas.height,
      `${id} is in view on first open`);
  }

  const dock = await (await find("#dock")).getRect();
  const empty = { x: canvas.x + canvas.width / 2, y: dock.y - 60 };
  const xor = await centerOf(await handle("XOR"));
  await swipe(empty, { x: empty.x - 60, y: empty.y - 40 });
  await driver.wait(async () => distance(await centerOf(await handle("XOR")), { x: xor.x - 60, y: xor.y - 40 }) < 2, 2000,
    "one finger on empty canvas pans with the finger");
  assert.equal(await canUndo(), false, "panning leaves the circuit unedited");

  const before = { zoom: await zoom(), xor: await centerOf(await handle("XOR")) };
  const middle = { x: empty.x, y: empty.y - 80 };
  await twoFingers([{ x: middle.x - 40, y: middle.y }, { x: middle.x - 80, y: middle.y }],
    [{ x: middle.x + 40, y: middle.y }, { x: middle.x + 80, y: middle.y }]);
  await driver.wait(async () => Math.abs(await zoom() - 2 * before.zoom) <= 2, 2000, "spreading two fingers twice as far doubles the zoom");
  const spread = { x: middle.x + 2 * (before.xor.x - middle.x), y: middle.y + 2 * (before.xor.y - middle.y) };
  assert.ok(distance(await centerOf(await handle("XOR")), spread) < 4, "the circuit around the fingers stays under them");
  assert.equal(await canUndo(), false, "pinching leaves the circuit unedited");

  // A pinch that starts on a part or a pin zooms without moving the part or starting a wire.
  await find('[aria-label="Fit circuit"]').then((fit) => fit.click());
  const and = await find('[data-component="AND"]');
  const placed = await and.getAttribute("transform");
  const andCenter = await centerOf(await handle("AND"));
  const zoomed = await zoom();
  await twoFingers([andCenter, { x: andCenter.x - 30, y: andCenter.y + 10 }],
    [{ x: andCenter.x + 90, y: andCenter.y }, { x: andCenter.x + 150, y: andCenter.y + 10 }]);
  await driver.wait(async () => await zoom() > zoomed, 2000, "a pinch that starts on a part zooms");
  assert.equal(await and.getAttribute("transform"), placed, "the part under the first finger stays where it was");
  const wires = (await findAll("[data-wire-to]")).length;
  const pin = await centerOf(await find('[data-component="XOR"] [data-pin="out"]'));
  await twoFingers([pin, { x: pin.x + 20, y: pin.y + 20 }], [{ x: pin.x, y: pin.y + 120 }, { x: pin.x, y: pin.y + 200 }]);
  assert.equal(await (await find("#circuit")).getAttribute("data-wiring"), null, "a pinch that starts on a pin leaves no wire pending");
  assert.equal((await findAll("[data-wire-to]")).length, wires);
  assert.equal(await canUndo(), false, "pinches leave the circuit unedited");

  // A tap on a pin leaves the wire waiting. Fingers on empty canvas still pan, and a tap there offers parts to end the wire.
  const circuit = await find("#circuit");
  await (await find('[aria-label="Fit circuit"]')).click();
  let below = { x: canvas.x + canvas.width / 2, y: dock.y - 30 };
  assert.equal(await driver.executeScript("return document.elementFromPoint(arguments[0], arguments[1]).id", below.x, below.y),
    "circuit", "the spot below the fitted circuit is empty canvas");
  await tap(await find('[data-component="XOR"] [data-pin="out"]'));
  await driver.wait(async () => await circuit.getAttribute("data-wiring") !== null, 2000, "a tap on a pin starts a wire");
  // Pending-wire guidance now occupies the region immediately above the dock.
  // Pan on actual empty canvas, keeping both gesture endpoints clear of controls.
  below = await driver.executeScript(`
    const canvas = document.querySelector('#canvas-scroll').getBoundingClientRect();
    const context = document.querySelector('#context-bar').getBoundingClientRect();
    for (let y = context.top - 24; y > canvas.top + 140; y -= 24) {
      for (let x = canvas.left + 24; x < canvas.right - 74; x += 24) {
        if ([x, x + 50].every(at => document.elementFromPoint(at, y)?.id === 'circuit')) return { x, y };
      }
    }
    throw new Error('Pending wire must leave empty canvas available to pan');
  `);
  const waiting = await centerOf(await handle("XOR"));
  await swipe(below, { x: below.x + 50, y: below.y });
  await driver.wait(async () => distance(await centerOf(await handle("XOR")), { x: waiting.x + 50, y: waiting.y }) < 2, 2000,
    "a finger pans while a wire waits");
  assert.notEqual(await circuit.getAttribute("data-wiring"), null, "panning keeps the wire waiting");
  await tap(below);
  const bar = await find("#context-bar");
  await driver.wait(async () => await bar.getAttribute("data-content") === "attaching", 2000, "a tap on empty canvas offers parts");
  assert.equal(await circuit.getAttribute("data-wiring"), null, "the wire no longer follows the finger");
  assert.match(await bar.getText(), /Connect 1 bit/);
  await tap(await find('#context-bar [aria-label="Cancel wire"]'));
  await driver.wait(async () => await bar.getAttribute("data-content") !== "attaching", 2000, "Cancel wire puts the wire away");
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.equal((await findAll("[data-wire-to]")).length, wires);
  assert.equal(await canUndo(), false);

  // One finger on a part still drags it.
  const from = await centerOf(await handle("AND"));
  await swipe(from, { x: from.x, y: from.y + 60 });
  await driver.wait(async () => await and.getAttribute("transform") !== placed, 2000, "one finger drags a part");
  assert.equal(await canUndo(), true);
});

const fitsPhoneWidth = (driver) => driver.executeScript("return document.documentElement.scrollWidth === innerWidth");

test("Firefox completes the half-adder walkthrough with touch at phone width", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, centerOf, tap, swipe, handle, value, zoom } = await openPhoneEditor(t);
  const header = await (await find("header")).getRect();
  assert.ok(header.height <= 60, "the phone header keeps the title and its controls in one row");
  const title = await (await find(TITLE_MENU)).getRect();
  const headerUndo = await (await find('header button[aria-label="Undo"]')).getRect();
  assert.ok(title.x + title.width <= headerUndo.x && Math.abs(title.y - headerUndo.y) < 2,
    "the title sits beside the edit controls without overlapping them");
  assert.deepEqual(await smallTouchTargets(driver, `header button, [aria-label="Canvas navigation"] button,
    [aria-label="Simulation"] button, #dock button`), []);
  assert.equal(await fitsPhoneWidth(driver), true);
  const dockInput = await find('#dock [data-dock="INPUT"]');
  const { y: dockTop } = await dockInput.getRect();

  // Signals opens over the canvas on a phone, with touch-sized live inputs.
  await tap(await find("#signals-toggle"));
  const signals = await find("#signals");
  await driver.wait(until.elementIsVisible(signals), 2000);
  assert.equal(await inViewport(driver, signals), true);
  assert.deepEqual(await smallTouchTargets(driver, "#signals button"), []);
  await tap(await find('#signal-inputs button[aria-label="Toggle input A"]'));
  await driver.wait(async () => (await namedOutputs(driver)).Sum === "1", 3000, "A from Signals turns Sum on");
  await tap(await find('[aria-label="Close Signals"]'));
  await driver.wait(until.elementIsNotVisible(signals), 2000);
  await tap(await find('[data-component="B"] .switch-track'));
  await driver.wait(async () => (await namedOutputs(driver)).Carry === "1", 3000, "B on the canvas turns Carry on");
  assert.deepEqual(await namedOutputs(driver), { Sum: "0", Carry: "1" });
  await tap(await handle("XOR"));
  const actions = await find("#selection-actions");
  await driver.wait(until.elementIsVisible(actions), 2000, "a tap on a part selects it");
  assert.equal(await inViewport(driver, actions), true);
  assert.deepEqual(await smallTouchTargets(driver, "#selection-actions :is(button, select)"), []);
  assert.equal((await dockInput.getRect()).y, dockTop, "a longer or shorter status line leaves the dock under the finger");

  // A finger on a wire beside a pin selects the wire instead of starting another.
  const xorA = await centerOf(await find('[data-component="XOR"] [data-pin="a"]'));
  await tap({ x: xorA.x - 12, y: xorA.y });
  await driver.wait(async () => await (await find(wireElement("XOR", "a"))).getAttribute("aria-pressed") === "true", 2000,
    "a tap on a wire near its pin selects the wire");
  assert.equal(await (await find("#circuit")).getAttribute("data-wiring"), null);

  // The quick picker a double-click opens has touch-sized rows too.
  await driver.executeScript(`
    const { left, top, width } = arguments[0].getBoundingClientRect();
    arguments[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: left + width / 2, clientY: top + 70 }));
  `, await find("#canvas-scroll"), await find("#circuit"));
  await driver.wait(until.elementIsVisible(await find("#component-picker")), 2000);
  assert.deepEqual(await smallTouchTargets(driver, '#component-picker [role="menuitem"]'), []);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(until.elementIsNotVisible(await find("#component-picker")), 2000);

  // A tap outside the library sheet only closes it.
  const libraryButton = await find('#dock [data-dock="library"]');
  await tap(libraryButton);
  const library = await find('aside[aria-label="Library"]');
  await driver.wait(until.elementIsVisible(library), 2000);
  const scale = await zoom();
  await tap(await find('[aria-label="Zoom in"]'));
  await driver.wait(until.elementIsNotVisible(library), 2000, "a tap outside closes the sheet");
  assert.equal(await zoom(), scale, "the tap that closes the sheet leaves the zoom alone");

  // The library opens as a sheet from the dock and closes before the part is placed.
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(library), 2000, "Library opens the sheet");
  assert.equal(await inViewport(driver, library), true);
  assert.deepEqual(await smallTouchTargets(driver, 'aside[aria-label="Library"] :is(button, [role="option"])'), []);
  await tap(await find("#choice-OUTPUT"));
  await driver.wait(until.elementIsNotVisible(library), 2000, "choosing a part closes the sheet");
  await find('[aria-label="OUTPUT preview"]');
  const canvas = await (await find("#canvas-scroll")).getRect();
  const bar = await (await find("#context-bar")).getRect();
  assert.match(await (await find("#context-bar")).getText(), /Place Output[\s\S]*Tap to place/);
  const spot = { x: canvas.x + canvas.width - 70, y: bar.y - 60 };
  await tap(spot);
  const name = await find("#component-id");
  await driver.wait(until.elementIsVisible(name), 2000);
  assert.equal(await inViewport(driver, name), true, "the name field is in view");
  assert.deepEqual(await smallTouchTargets(driver, "#component-id"), []);
  await driver.actions().sendKeys("Probe", Key.ENTER).perform();
  await find('[data-component="Probe"]');

  // A finger beside a pin, away from the part's body, still starts and ends the wire there.
  const from = await centerOf(await find('[data-component="XOR"] [data-pin="out"]'));
  const to = await centerOf(await find('[data-component="Probe"] [data-pin="in"]'));
  await swipe({ x: from.x + 6, y: from.y + 8 }, { x: to.x - 8, y: to.y - 7 });
  await find(wireElement("Probe", "in"));
  await driver.wait(async () => await value("Probe") === await value("Sum"), 3000, "Probe follows Sum");
  await tap(await find('[data-component="B"] .switch-track'));
  await driver.wait(async () => await value("Probe") === "1" && await value("Sum") === "1", 3000);

  const undo = await find('button[title^="Undo"]');
  const redo = await find('button[title^="Redo"]');
  await tap(undo);
  await driver.wait(async () => await value("Probe") === "X", 3000, "undo takes back the wire");
  await tap(undo);
  await driver.wait(async () => (await findAll('[data-component="Probe"]')).length === 0, 3000, "undo takes back the named Probe");
  await tap(redo);
  await find('[data-component="Probe"]');
  await tap(redo);
  await driver.wait(async () => await value("Probe") === "1", 3000, "redo replays the wired Probe");

  // Panning the circuit away leaves Fit to bring every part back.
  await swipe({ x: canvas.x + 40, y: dockTop - 40 }, { x: canvas.x + 40, y: canvas.y + 60 });
  await tap(await find('[aria-label="Fit circuit"]'));
  await driver.wait(async () => {
    for (const id of ["A", "B", "Sum", "Carry", "Probe"]) if (!await inViewport(driver, await handle(id))) return false;
    return true;
  }, 2000, "Fit shows every part");
  assert.equal(await fitsPhoneWidth(driver), true);
});

test("Firefox places a bus and runs a clock from the library sheet at phone width", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, tap, resize } = await openPhoneEditor(t, { example: false });
  const library = await find('aside[aria-label="Library"]');
  const libraryButton = await find('#dock [data-dock="library"]');
  const canvas = await (await find("#canvas-scroll")).getRect();
  const placeFromSheet = async (choice, spot, width) => {
    await tap(await find(choice));
    await driver.wait(until.elementIsNotVisible(library), 2000);
    if (width) await (await find(`#placement-width option[value="${width}"]`)).click();
    await tap(spot);
    await driver.wait(until.elementIsVisible(await find("#component-id")), 2000);
    await driver.actions().sendKeys(Key.ENTER).perform();
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 2000);
  };

  assert.equal(await library.isDisplayed(), false, "a phone keeps the library closed until asked");
  assert.match(await (await find("#empty-board")).getText(), /Start with a component/);
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(library), 2000);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(until.elementIsNotVisible(library), 2000, "Escape closes the sheet");
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-dock"), "library", "focus returns to Library");

  // One Input, with its width chosen while placing.
  await tap(libraryButton);
  await placeFromSheet("#choice-INPUT", { x: canvas.x + 100, y: canvas.y + 120 }, 4);
  assert.equal((await findAll('[data-component] [data-pin][data-width="4"]')).length, 1, "a 4-bit input is placed");

  await tap(libraryButton);
  await (await find('aside[aria-label="Library"] input[type="search"]')).sendKeys("clo");
  await placeFromSheet("#choice-CLOCK", { x: canvas.x + 100, y: canvas.y + 260 });
  assert.deepEqual(await simulationControls(findAll), ["Play", "Step clock", "Reset simulation"]);
  assert.deepEqual(await smallTouchTargets(driver, '[aria-label="Simulation"] button, [aria-label="Canvas navigation"] button, #dock button'), []);
  for (const group of ['[role="group"][aria-label="Canvas navigation"]', '[role="group"][aria-label="Simulation"]', "#dock"]) {
    assert.equal(await inViewport(driver, await find(group)), true, `${group} stays in view`);
  }
  // The quick picker opens on top of the controls floating in either corner.
  for (const [across, controls] of [[0.1, "Canvas navigation"], [0.9, "Simulation"]]) {
    await driver.executeScript(`
      const { left, top, width } = arguments[0].getBoundingClientRect();
      arguments[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: left + width * arguments[2], clientY: top + 70 }));
    `, await find("#canvas-scroll"), await find("#circuit"), across);
    await driver.wait(until.elementIsVisible(await find("#component-picker")), 2000);
    assert.equal(await pickerOver(driver, controls), "picker", `the picker opens on top of ${controls}`);
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await driver.wait(until.elementIsNotVisible(await find("#component-picker")), 2000);
  }
  const clock = await find('[data-component="CLOCK1"] .node-value');
  const before = await clock.getText();
  await tap(await find("#step-clock"));
  await driver.wait(async () => await clock.getText() !== before, 3000, "Step clock steps the clock");

  // A narrow Signals sheet still has room for three choices per bit and playback controls.
  await tap(await find('[data-component]:has([data-pin][data-width="4"]) .component-handle'));
  await tap(await find("#signals-toggle"));
  await resize(320, 680);
  const inspector = await find("#signal-inspector");
  const bit = async (index, level) => tap(await find(`#signal-inspector [aria-label$="bit ${index} to ${level}"]`));
  await bit(3, "1");
  await bit(1, "X");
  await driver.wait(until.elementTextContains(inspector, "10X0"), 3000);
  assert.match(await inspector.getText(), /Unknown bit 1/);
  await bit(1, "1");
  await driver.wait(until.elementTextContains(inspector, "Hex A · Decimal 10"), 3000);
  await bit(3, "0");
  await driver.wait(until.elementTextContains(inspector, "0010"), 3000);
  assert.deepEqual(await smallTouchTargets(driver, "#signals button"), []);
  await tap(await find("#signals-tab-history"));
  await tap(await find('[aria-label="Previous reading"]'));
  assert.equal(await (await find("#signal-history .wave text:last-child")).getText(), "0010");
  assert.match(await (await find("#signal-history")).getText(), /Hex A · Decimal 10/);
  assert.deepEqual(await smallTouchTargets(driver, "#signals :is(button, select)"), []);
  assert.equal(await inViewport(driver, await find("#signals")), true);
  assert.equal(await fitsPhoneWidth(driver), true);
});

test("Firefox puts a part chosen from the keyboard over Signals in the middle of a phone's view", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap } = await openPhoneEditor(t);
  const previewPlace = async () => {
    await driver.executeScript("arguments[0].focus()", await find('#dock [data-dock="OUTPUT"]'));
    await driver.actions().sendKeys(Key.ENTER).perform();
    return (await find('[aria-label="OUTPUT preview"]')).getAttribute("transform");
  };
  const middle = await previewPlace();
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await tap(await find("#signals-toggle"));
  await driver.wait(until.elementIsVisible(await find("#signals")), 2000);
  await settle();
  assert.equal(await previewPlace(), middle, "Signals closes and the circuit fits again before the part goes to the middle");
});

test("Firefox keeps the desktop library choice and the circuit through phone width", { timeout: 60_000 }, async (t) => {
  const { driver, find, tap, resize, value, canUndo } = await openPhoneEditor(t);
  const library = await find('aside[aria-label="Library"]');
  const libraryButton = await find('#dock [data-dock="library"]');
  const search = await find('[aria-label="Find a component"]');
  await resize(1440, 844);
  await showSignals(driver);
  await (await find('#signal-inputs button[aria-label="Toggle input A"]')).click();
  await driver.wait(async () => await value("Sum") === "1", 3000);
  await (await find("#signals-toggle")).click();
  await driver.executeScript("arguments[0].focus()", await find('[data-component="XOR"] .component-handle'));
  await driver.actions().sendKeys(Key.ARROW_RIGHT).perform();
  await driver.wait(canUndo, 2000, "moving XOR is an edit");
  const status = await (await find('header [role="status"]')).getText();
  const xor = await (await find('[data-component="XOR"]')).getAttribute("transform");

  // The desktop library starts closed. Opening and closing it is the author's choice, which narrowing keeps.
  assert.equal(await search.isDisplayed(), false, "the library starts closed at desktop width");
  await libraryButton.click();
  await driver.wait(until.elementIsVisible(library), 2000, "Library opens the desktop sidebar");
  await (await find('[aria-label="Close library"]')).click();
  assert.equal(await search.isDisplayed(), false);
  await resize(390, 844);
  await driver.wait(until.elementIsNotVisible(library), 2000, "a phone keeps the library out of the way");
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(search), 2000, "the sheet opens even though the desktop library is closed");
  await tap(await find('[aria-label="Close library"]'));
  await driver.wait(until.elementIsNotVisible(library), 2000);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-dock"), "library");
  await resize(1440, 844);
  assert.equal(await library.isDisplayed(), false, "the desktop library stays closed");
  assert.equal(await libraryButton.getAttribute("aria-expanded"), "false");

  await libraryButton.click();
  await driver.wait(until.elementIsVisible(library), 2000, "Library opens the desktop sidebar again");
  await resize(390, 844);
  await driver.wait(until.elementIsNotVisible(library), 2000, "narrowing again hides the library");
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(search), 2000, "Library opens the sheet");
  await resize(1440, 844);
  await driver.wait(async () => (await library.getRect()).width === 246, 2000, "widening docks the library");
  assert.equal(await search.isDisplayed(), true, "the docked library stays open");

  assert.equal(await value("Sum"), "1", "the simulation keeps its live inputs");
  assert.equal(await (await find('[data-component="XOR"]')).getAttribute("transform"), xor);
  assert.equal(await canUndo(), true, "the edit history stays");
  assert.equal(await (await find('header [role="status"]')).getText(), status, "view changes leave the save status alone");
});

test("Firefox keeps naming in view when an on-screen keyboard shortens a phone's viewport", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  await tap(await find('#dock [data-dock="OUTPUT"]'));
  const bar = await (await find("#context-bar")).getRect();
  await tap({ x: canvas.x + canvas.width / 2, y: bar.y - 50 });
  const name = await find("#component-id");
  await driver.wait(until.elementIsVisible(name), 2000);
  // A phone keyboard covers about 300 px. Browsers that resize the page for it shorten the layout viewport.
  const keyboardHeight = 300;
  await resize(390, 844 - keyboardHeight);
  await driver.wait(async () => await inViewport(driver, name), 2000, "the name field moves above the keyboard");
  for (const control of [TITLE_MENU, "#dock", '[aria-label="Fit circuit"]']) {
    assert.equal(await inViewport(driver, await find(control)), true, `${control} stays reachable`);
  }
  await driver.actions().sendKeys("Probe", Key.ENTER).perform();
  await find('[data-component="Probe"]');
  assert.equal(await fitsPhoneWidth(driver), true);
});

test("Firefox selects with a held finger at phone width and still pans with one finger", { timeout: 60_000 }, async (t) => {
  const { driver, find, centerOf, distance, swipe, holdAndDrag, handle, canUndo } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  const dock = await (await find("#dock")).getRect();
  let below = { x: canvas.x + canvas.width / 2, y: dock.y - 30 };
  assert.equal(await emptyAt(driver, below), true, "the spot below the fitted circuit is empty canvas");
  const a = await (await handle("A")).getRect();
  const xor = await centerOf(await handle("XOR"));

  await holdAndDrag(below, { x: a.x + 4, y: a.y + 4 });
  await driver.wait(async () => (await selectedParts(driver)).includes("A"), 2000, "a held finger draws a selection box");
  const chosen = await selectedParts(driver);
  assert.ok(chosen.includes("B") && chosen.length >= 2, `the box selects what it touches: ${chosen}`);
  assert.ok(distance(await centerOf(await handle("XOR")), xor) < 2, "drawing the box does not pan");
  assert.equal(await canUndo(), false, "selecting leaves the circuit unedited");
  const bar = await (await find("#context-bar")).getRect();
  assert.match(await (await find("#selection-count")).getText(), /^\d+ selected$/);
  assert.ok(bar.x >= 0 && bar.x + bar.width <= 390, "the bar for several parts fits a phone");

  // The bar for the selection now covers the spot below the circuit, so pan from clear canvas at the top.
  const controls = await (await find('[aria-label="Canvas navigation"]')).getRect();
  const above = { x: canvas.x + canvas.width / 2, y: (controls.y + controls.height + a.y) / 2 };
  assert.equal(await emptyAt(driver, above), true, "the spot above the fitted circuit is empty canvas");
  await swipe(above, { x: above.x - 40, y: above.y + 30 });
  await driver.wait(async () => distance(await centerOf(await handle("XOR")), { x: xor.x - 40, y: xor.y + 30 }) < 2, 2000,
    "a finger that moves at once still pans");
  assert.deepEqual(await selectedParts(driver), chosen, "panning keeps the selection");
});

test("Firefox branches from a wire with a finger at phone width and ends it on a new part", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, tap, swipe, value } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  const dock = await (await find("#dock")).getRect();
  const below = { x: canvas.x + canvas.width / 2, y: dock.y - 40 };
  assert.equal(await emptyAt(driver, below), true, "the spot below the fitted circuit is empty canvas");
  // Past the junction where A's wires part, so the finger lands on the wire to XOR alone.
  let onA;
  for (const fraction of [0.85, 0.75, 0.65, 0.95]) {
    onA = await alongWire(driver, wireElement("XOR", "a"), fraction);
    if (onA.hits) break;
  }
  assert.equal(onA.hits, true, "the finger lands on the wire to XOR, past the junction where A's wires part");

  await swipe(onA, below);
  const bar = await find("#context-bar");
  await driver.wait(async () => await bar.getAttribute("data-content") === "attaching", 3000, "the branch waits for a part");
  assert.match(await bar.getText(), /Connect 1 bit/);
  assert.deepEqual(await smallTouchTargets(driver, "#context-bar button"), [], "the parts are big enough to tap");
  assert.equal(await fitsPhoneWidth(driver), true);
  await tap(await find('#context-bar [data-attach="OUTPUT"]'));
  await driver.wait(async () => (await findAll(wireElement("OUT1", "in"))).length === 1, 3000, "the Output arrives connected");
  assert.equal(await wireLabel(driver, find, "OUT1", "in"), "A.out → OUT1.in", "the branch carries A's signal");
  assert.equal((await findAll(wireElement("XOR", "a"))).length, 1, "the wire it branched from stays");
  await tap(await find('[data-component="A"] .switch-track'));
  await driver.wait(async () => await value("OUT1") === "1", 3000, "the new Output follows A");
  await tap(await find('button[title^="Undo"]'));
  await driver.wait(async () => (await findAll('[data-component="OUT1"]')).length === 0, 3000, "one undo removes the part and its wire");
  assert.equal((await findAll(wireElement("OUT1", "in"))).length, 0);
});

test("the phone title menu uses touch targets, dismisses outside and returns keyboard focus", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t);
  for (const width of [320, 360, 390, 416]) {
    await resize(width, 740);
    await tap(await find(TITLE_MENU));
    await driver.wait(until.elementIsVisible(await find("#workspace-toggle")), 2000);
    assert.deepEqual(await smallTouchTargets(driver, 'header button, header a'), [], `44px targets at ${width}px`);
    const setup = await driver.findElement(By.linkText("Setup"));
    assert.ok(await setup.isDisplayed());
    await driver.executeScript("arguments[0].focus()", setup);
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-controls"), "circuit-menu");
    assert.equal((await driver.findElements(By.linkText("Setup"))).length, 0);
    await tap(await find(TITLE_MENU));
    await tap({ x: width - 10, y: 680 });
    assert.equal((await driver.findElements(By.linkText("Setup"))).length, 0, "outside touch dismisses menu");
  }
});

test("Firefox leaves room for saved circuits beside unsaved drafts on a phone", { timeout: 60_000 }, async (t) => {
  // The selected circuit's pins fill a few lines below the list, as a real circuit's do.
  const ids = Array.from({ length: 8 }, (_, index) => `data${index}`);
  const busy = { ...smallCircuit("busy"), netlist: { components: ids.map((id) => ({ id, type: "INPUT", initial: 0 })), wires: [] },
    positions: Object.fromEntries(ids.map((id, index) => [id, { x: 120, y: 120 + index * 60 }])) };
  const directory = await writeDenseWorkspace(t, { busy, first: smallCircuit("first"), second: smallCircuit("second") });
  const code = await startCompanion(t, directory);
  const { driver, find, tap, resize } = await openPhoneEditor(t, { example: false });
  await driver.executeScript(`
    sessionStorage.setItem("logic-sim-conflicting-draft-v1", JSON.stringify(arguments[0]));
    location.reload();
  `, { base: { name: "Older", id: randomUUID(), revision: randomUUID() },
    netlist: { components: [{ id: "OlderPart", type: "INPUT", initial: 0 }], wires: [] }, positions: { OlderPart: { x: 120, y: 120 } } });
  await driver.wait(until.elementLocated(By.css('[data-component="OlderPart"]')), 5000);
  await circuitAction(driver, "New circuit");
  await driver.wait(async () => (await drawnParts(driver)).length === 0, 3000);
  await (await find('#dock [data-dock="INPUT"]')).sendKeys(Key.ENTER);
  await driver.actions().sendKeys(Key.ENTER, "Mine", Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 3000);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  await openSaved(driver, busy.id);

  await openSavedLibrary(driver);
  assert.match(await showSavedPins(driver), /8 inputs.*0 outputs/);
  await driver.wait(until.elementIsVisible(await find('[aria-label="Saved circuit pins"]')), 5000);
  const draftRow = (name) => driver.findElement(By.xpath(`//div[@id="library-saved"]//button[contains(normalize-space(.), "${name}")]`));
  for (const [width, height] of [[390, 844], [360, 640]]) {
    await resize(width, height);
    for (const row of await driver.findElements(By.css("[data-saved-circuit]"))) {
      assert.equal(await driver.executeScript(`
        arguments[0].scrollIntoView({ block: "nearest" });
        const { left, right, top, bottom } = arguments[0].getBoundingClientRect();
        return [top + 3, (top + bottom) / 2, bottom - 3].every((y) => arguments[0].contains(document.elementFromPoint((left + right) / 2, y)));
      `, row), true, `${await row.getText()} can be scrolled fully into view at ${width} × ${height}`);
    }
    for (const name of ["Untitled circuit", "Older"]) {
      const row = await draftRow(name);
      await driver.executeScript("arguments[0].scrollIntoView({ block: 'nearest' })", row);
      assert.equal(await inViewport(driver, row), true, `${name} can be reached at ${width} × ${height}`);
      assert.ok((await row.getRect()).height >= 44, `${name} is easy to tap`);
    }
  }
  await tap(await draftRow("Untitled circuit"));
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 5000, "a tap opens the draft");
  await driver.wait(until.elementIsNotVisible(await find('aside[aria-label="Library"]')), 3000, "and puts the sheet away");
});

test("Firefox places a saved circuit from the phone's library, which lists changes when it opens again", { timeout: 60_000 }, async (t) => {
  const first = smallCircuit("first");
  const directory = await writeDenseWorkspace(t, { first });
  const code = await startCompanion(t, directory);
  const { driver, find, findAll, tap } = await openPhoneEditor(t, { example: false });
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  const library = await find("#component-library");
  const added = smallCircuit("added");
  for (const [{ id }, name, y] of [[first, "first", 220], [added, "added", 420]]) {
    await openSavedLibrary(driver);
    await tap(await find(`[data-saved-circuit="${id}"]`));
    const preview = await find('svg[aria-label="Circuit preview"]');
    assert.equal(await inViewport(driver, preview), true, "the selected circuit is drawn before placing");
    assert.ok((await (await find("#library-saved summary")).getRect()).height >= 44, "the pin summary is easy to tap");
    await expectReachable(driver, ['#library-saved summary', '[data-action="open-saved"]', '[data-action="place-saved"]']);
    await tap(await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000));
    await driver.wait(until.elementIsNotVisible(library), 3000, "Place puts the sheet away");
    await driver.wait(until.elementLocated(By.css(`[aria-label="${name} preview"]`)), 5000, `${name} waits to be placed`);
    await tap({ x: 195, y });
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await driver.actions().sendKeys(`my_${name}`, Key.ENTER).perform();
    await driver.wait(until.elementLocated(By.css(`[data-component="my_${name}"]`)), 5000);
    if (name === "first") await writeFile(join(directory, "added.json"), JSON.stringify(added));
  }
  assert.equal((await findAll("[data-component]")).length, 2);
});

for (const theme of ['light', 'dark']) test(`context actions remain reachable on short phones in ${theme}`, { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, tap, resize } = await openPhoneEditor(t, { theme });
  await resize(390, 520);
  await tap(await find('[aria-label="Fit circuit"]'));
  await tap(await find('[data-component="XOR"] .component-handle'));
  assert.deepEqual(await smallTouchTargets(driver, '#selection-actions :is(button,select)'), []);
  await tap(await find('#selection-actions [data-action="inspect"]'));
  await driver.wait(until.elementIsVisible(await find('#signals-live')), 2000);
  assert.match(await (await find('#signal-inspector')).getText(), /Source · a[\s\S]*A\.out/);
  assert.deepEqual(await smallTouchTargets(driver, '#signal-inspector button'), []);
  await tap(await find('[aria-label="Close Signals"]'));
  await tap(await find('#selection-actions [data-action="duplicate"]'));
  assert.equal(await (await find('#context-bar')).getAttribute('data-content'), 'pasting');
  await tap(await find('[aria-label="Cancel paste"]'));
  await tap(await find(pin('XOR','out')));
  const bar = await find('#context-bar');
  await driver.wait(until.elementIsVisible(bar), 2000);
  assert.match(await bar.getText(), /XOR\.out/);
  assert.match(await bar.getText(), /pin/i);
  const cancel = await driver.findElement(By.xpath('//div[@id="context-bar"]//button[normalize-space(.)="Cancel wire"]'));
  assert.ok(await cancel.isDisplayed());
  assert.match(await cancel.getText(), /Cancel/);
  assert.deepEqual(await smallTouchTargets(driver, '#context-bar button'), []);
  assert.equal(await fitsPhoneWidth(driver), true);
  await tap(cancel);
  await driver.wait(until.elementIsNotVisible(bar), 2000, 'Cancel ends the pending wire');
  // Short landscape retains a scrollable bar rather than pushing actions outside the drawing.
  await resize(740, 360);
  await driver.executeScript("document.querySelector('[data-component=\"XOR\"] .component-handle').focus({preventScroll:true})");
  await driver.actions().sendKeys(Key.ENTER).perform();
  const duplicate = await find('#selection-actions [data-action="duplicate"]');
  await driver.executeScript("arguments[0].scrollIntoView({block:'nearest'})", duplicate);
  assert.ok(await duplicate.isDisplayed());
});

test("Firefox gives each pin a target that does not shrink when a phone zooms out", { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openPhoneEditor(t);
  const { dotCenter, pressedPin, click, cancel } = pinTargets(driver);
  const reachesAbove = async (id, name) => {
    const dot = await dotCenter(id, name);
    // Above an input's output pin is empty canvas: no wire, lead or body.
    await click({ x: dot.x, y: dot.y - PIN_TARGET_REACH });
    const pressed = await pressedPin();
    if (pressed) await cancel();
    return pressed;
  };
  assert.ok(await zoomPercent(find) < 80, "Fit on a 390 px phone shows the half adder below 80%");
  assert.equal(await reachesAbove("A", "out"), "A.out", `a press ${PIN_TARGET_REACH} px above A's output pin at Fit starts a wire from it`);

  await (await find('[aria-label="Zoom out"]')).click();
  await (await find('[aria-label="Zoom out"]')).click();
  assert.ok(await zoomPercent(find) < 50);
  assert.equal(await reachesAbove("A", "out"), "A.out", "zoomed out, the same press still reaches the pin");
});

test("Firefox lets a finger reach an input pin through the end of the wire that meets it", { timeout: 45_000 }, async (t) => {
  const { driver, tap } = await openPhoneEditor(t);
  const { dotCenter, pressedPin } = pinTargets(driver);
  const a = await dotCenter("XOR", "a");
  // The wire from A meets XOR.a from the left. This point is on that wire, inside the pin's target.
  await tap({ x: a.x - 8, y: a.y });
  await driver.wait(async () => await pressedPin() === "XOR.a", 2000, "the tap picks up the wire's end at XOR.a instead of selecting the wire");
});

for (const [width, height] of [[390, 844], [360, 780]]) {
  test(`Firefox keeps a ${width} px phone's header to one row and gives the canvas the room`, { timeout: 45_000 }, async (t) => {
    const { driver, find, resize } = await openPhoneEditor(t);
    if (width !== 390) await resize(width, height);
    const header = await (await find("header")).getRect();
    assert.ok(header.height <= 60, `one header row, like the reference's 50 px (now ${Math.round(header.height)} px)`);
    const canvas = await (await find("#canvas-scroll")).getRect();
    assert.ok(canvas.height >= height - 90, `the canvas keeps the height the header and legend gave up (now ${Math.round(canvas.height)} px)`);
    assert.equal(await driver.executeScript(`
      const legend = document.querySelector('[aria-label="Signal legend"]');
      return !!legend && legend.getClientRects().length > 0 && getComputedStyle(legend).visibility !== "hidden";
    `), false, "no legend in the phone footer");
    assert.equal(await fitsPhoneWidth(driver), true);
    for (const control of await driver.findElements(By.css("header button"))) {
      if (await control.isDisplayed()) assert.equal(await inViewport(driver, control), true, `${await control.getAccessibleName()} stays on screen`);
    }
    assert.deepEqual(await smallTouchTargets(driver, "header button"), []);
  });
}

test("Firefox fits the half adder above the open Signals sheet on a phone, unless the author moved the view", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, swipe, resize } = await openPhoneEditor(t);
  const toggleSignals = async () => tap(await find("#signals-toggle"));
  const boxes = () => driver.executeScript(`
    const box = (element) => { const { left, top, right, bottom } = element.getBoundingClientRect(); return { left, top, right, bottom }; };
    const sheet = document.querySelector("#signals");
    return {
      sheet: sheet.getClientRects().length ? box(sheet) : null,
      controls: box(document.querySelector('[aria-label="Fit circuit"]')),
      parts: Object.fromEntries([...document.querySelectorAll("[data-component]")].map((part) => [part.dataset.component, box(part)])),
    };
  `);
  const samePlace = (parts, others) => Object.entries(parts).every(([id, { left, top }]) =>
    Math.hypot(left - others[id].left, top - others[id].top) < 2);

  for (const [width, height] of [[390, 844], [360, 740]]) {
    await resize(width, height);
    await settle();
    const before = await boxes();
    const zoom = await zoomPercent(find);
    await toggleSignals();
    await settle();
    const { sheet, controls, parts } = await boxes();
    assert.deepEqual(Object.keys(parts).sort(), ["A", "AND", "B", "Carry", "Sum", "XOR"]);
    for (const [id, part] of Object.entries(parts)) {
      assert.ok(part.bottom <= sheet.top, `${id} ends at ${Math.round(part.bottom)}, above the sheet at ${Math.round(sheet.top)} (${width} px)`);
      assert.ok(part.top >= controls.bottom, `${id} starts below the zoom controls (${width} px)`);
      assert.ok(part.left >= 0 && part.right <= width, `${id} is not clipped (${width} px)`);
    }
    await toggleSignals();
    await settle();
    assert.equal((await boxes()).sheet, null, "Signals closes");
    assert.equal(await zoomPercent(find), zoom);
    assert.ok(samePlace((await boxes()).parts, before.parts), `closing Signals fits the whole canvas again (${width} px)`);
  }

  // Once the author pans, the view is theirs.
  await swipe({ x: 180, y: 220 }, { x: 150, y: 190 });
  await settle();
  const panned = await boxes();
  const zoom = await zoomPercent(find);
  await toggleSignals();
  await settle();
  assert.notEqual((await boxes()).sheet, null, "Signals opens");
  assert.ok(samePlace((await boxes()).parts, panned.parts), "opening Signals leaves a panned view alone");
  await toggleSignals();
  await settle();
  assert.ok(samePlace((await boxes()).parts, panned.parts), "closing Signals leaves it alone too");
  assert.equal(await zoomPercent(find), zoom);
});

/** The selection bar's rows, as the names of the controls on each. */
const selectionBarRows = (driver) => driver.executeScript(`
  const rows = [];
  for (const control of document.querySelectorAll("#selection-actions :is(button, select, input)")) {
    const { top, height } = control.getBoundingClientRect();
    if (!height) continue;
    const middle = top + height / 2;
    const row = rows.find((row) => Math.abs(row.middle - middle) < 12);
    const name = control.getAttribute("aria-label") || control.textContent.trim();
    if (row) row.names.push(name);
    else rows.push({ middle, names: [name] });
  }
  return rows.map(({ names }) => names);
`);
async function expectTidyBar(driver, find, label, { oneRow = false } = {}) {
  const rows = await selectionBarRows(driver);
  const described = `${label}: ${JSON.stringify(rows)}`;
  assert.ok(rows.flat().includes("Clear selection"), described);
  if (oneRow) assert.equal(rows.length, 1, `one row for ${described}`);
  assert.ok(!rows.some((names) => names.length === 1 && names[0] === "Clear selection"), `× is not alone for ${described}`);
  assert.deepEqual(await smallTouchTargets(driver, "#selection-actions button"), [], `44 px targets for ${label}`);
  assert.equal(await inViewport(driver, await find("#context-bar")), true, `${label}'s bar stays on screen`);
}

test("Firefox keeps a gate's selection bar to one row on a phone, and never leaves × alone in a longer one", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, resize } = await openPhoneEditor(t);
  const keys = (...sent) => driver.actions().sendKeys(...sent).perform();
  const rename = async (from, to) => {
    await selectForBar(driver, await handle(from), from);
    await keys(Key.F2);
    await driver.wait(until.elementIsVisible(await find("#component-id")), 2000);
    await driver.executeScript("arguments[0].select()", await find("#component-id"));
    await keys(to, Key.ENTER);
    await find(`[data-component="${to}"]`);
  };
  const phones = [[390, 844], [360, 740]];
  for (const [width, height] of phones) {
    await resize(width, height);
    for (const gate of ["XOR", "AND"]) {
      await selectForBar(driver, await handle(gate), gate);
      await expectTidyBar(driver, find, `${gate} at ${width}`, { oneRow: true });
    }
    for (const port of ["A", "Sum"]) {
      await selectForBar(driver, await handle(port), port);
      await expectTidyBar(driver, find, `${port} at ${width}`);
    }
    await selectForBar(driver, await find(wireElement("Sum", "in")), "Sum.in");
    await expectTidyBar(driver, find, `a wire at ${width}`);
    await driver.actions().keyDown(Key.CONTROL).sendKeys("a").keyUp(Key.CONTROL).perform();
    await driver.wait(until.elementLocated(By.id("selection-count")), 2000);
    await expectTidyBar(driver, find, `six parts at ${width}`);
    await keys(Key.ESCAPE);
  }

  // A longer name shortens to fit. It does not push the actions onto a second row.
  await rename("XOR", "NAND2");
  await rename("AND", "CarryFromTheLowerHalfAdder");
  for (const [width, height] of phones) {
    await resize(width, height);
    for (const gate of ["NAND2", "CarryFromTheLowerHalfAdder"]) {
      await selectForBar(driver, await handle(gate), gate);
      await expectTidyBar(driver, find, `${gate} at ${width}`, { oneRow: true });
    }
  }
});

/**
 * Opens a copy of a folder of circuits at phone size from a paired companion. openSharedEditor cannot, because a
 * Firefox window does not get as narrow as a phone.
 */
async function openPhoneWorkspace(t, source) {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-phone-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await cp(source, workspace, { recursive: true });
  const code = await startCompanion(t, workspace);
  const phone = await openPhoneEditor(t, { example: false });
  const { driver, find } = phone;
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  return phone;
}
/** The example 4-bit CPU, open at phone size. */
async function openPhoneCpu(t) {
  const example = new URL("../../examples/4-bit-cpu/", import.meta.url);
  const phone = await openPhoneWorkspace(t, example);
  await openSaved(phone.driver, JSON.parse(await readFile(new URL("4-bit CPU.json", example), "utf8")).id);
  return phone;
}

test("Firefox still draws the selected circuit on a phone whose library lists many", { timeout: 60_000 }, async (t) => {
  const names = Array.from({ length: 40 }, (_, index) => `circuit${index + 10}`);
  const { driver, find } = await openPhoneWorkspace(t, await writeDenseWorkspace(t, Object.fromEntries(names.map((name) => [name, smallCircuit(name)]))));
  await openSavedLibrary(driver);
  await find("#library-saved summary");
  await expectReachable(driver, ['#library-saved svg[aria-label="Circuit preview"]', '[data-action="open-saved"]', '[data-action="place-saved"]']);
});

test("Firefox opens the full circuit path from a phone title and jumps back to the CPU", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, tap, resize } = await openPhoneCpu(t);
  await resize(360, 740);
  for (const [id, name] of [["ALU", "4-bit ALU"], ["Adder", "4-bit adder"], ["add0", "Full adder"]]) {
    await selectForBar(driver, await handle(id), id);
    await tap(await find('[data-action="open-saved-circuit"]'));
    await circuitOpened(driver, name);
  }
  await expectReachable(driver, [TITLE_MENU, "#subcircuit-back"]);
  assert.match(await (await find("#subcircuit-navigation")).getText(), /add0/);
  await circuitAction(driver, "Circuit path");
  const dialog = await find("dialog[open]");
  assert.match(await dialog.getText(), /4-bit CPU.*ALU.*4-bit ALU.*Adder.*4-bit adder.*add0.*Full adder/s);
  await tap(await dialog.findElement(By.xpath('.//button[contains(., "4-bit CPU")]')));
  await circuitOpened(driver, "4-bit CPU");
  assert.equal(await (await find("#status")).getText(), "ALU selected.");
});

test("Firefox restores a placement's inputs and names new circuits within reach on a phone", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, tap, resize } = await openPhoneCpu(t);
  await selectForBar(driver, await handle("ALU"), "ALU");
  await tap(await find('[data-action="open-saved-circuit"]'));
  await circuitOpened(driver, "4-bit ALU");
  assert.doesNotMatch(await pathBar(find), /Inputs from/, "a phone's bar has no room for the text");
  const before = await namedOutputs(driver);
  await selectForBar(driver, await handle("Select"), "Select");
  await tap(await find('[data-action="toggle"]'));
  await driver.wait(async () => /Restore inputs/.test(await pathBar(find)), 3000);
  const expectDialog = async (label) => {
    const dialog = await find("dialog[open]");
    assert.equal(await inViewport(driver, dialog), true, `${label} fits`);
    assert.deepEqual(await smallTouchTargets(driver, "dialog[open] button"), [], label);
    const text = await dialog.getText();
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await driver.wait(until.stalenessOf(dialog), 3000);
    return text;
  };
  for (const [width, height] of [[380, 760], [360, 640]]) {
    await resize(width, height);
    assert.equal(await fitsPhoneWidth(driver), true);
    assert.deepEqual(await smallTouchTargets(driver, "#subcircuit-navigation button"), []);
    for (const button of await driver.findElements(By.css("#subcircuit-navigation button"))) {
      assert.equal(await inViewport(driver, button), true, `${await button.getText()} at ${width}`);
    }
    await tap(await actionNamed(driver, "Make independent"));
    await expectDialog(`Make independent at ${width}`);
    await driver.executeScript("document.getElementById('circuit').focus({ preventScroll: true })");
    await driver.actions().keyDown(Key.CONTROL).sendKeys("a").keyUp(Key.CONTROL).perform();
    await expectReachable(driver, ['[data-action="create-circuit"]']);
    await tap(await find('[data-action="create-circuit"]'));
    assert.match(await expectDialog(`Create circuit at ${width}`), /Inputs.*\bA \(4 bits\).*\bSelect\b(?! \().*Outputs.*Result \(4 bits\)/s);
  }
  await tap(await actionNamed(driver, "Restore inputs"));
  await driver.wait(async () => !/Restore inputs/.test(await pathBar(find)), 3000);
  assert.deepEqual(await namedOutputs(driver), before);
});

test("Firefox keeps × beside other actions for a flip-flop and a linked circuit on a phone", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, resize } = await openPhoneCpu(t);
  for (const [width, height] of [[390, 844], [360, 740]]) {
    await resize(width, height);
    await selectForBar(driver, await handle("HaltFlag"), "HaltFlag");
    await expectTidyBar(driver, find, `a flip-flop at ${width}`);
    await selectForBar(driver, await handle("ALU"), "ALU");
    assert.equal(await (await find('[data-action="open-saved-circuit"]')).isDisplayed(), true);
    await expectTidyBar(driver, find, `a linked circuit at ${width}`);
  }
});

test("Firefox keeps the 4-bit CPU readable above a tall Signals sheet on a phone", { timeout: 60_000 }, async (t) => {
  const { driver, find, tap, handle, resize } = await openPhoneCpu(t);
  const measure = () => driver.executeScript(`
    const box = (element) => element.getBoundingClientRect();
    const sheet = document.querySelector("#signals");
    const top = Math.max(...[...document.querySelectorAll('[aria-label="Canvas navigation"], [aria-label="Simulation"]')]
      .map((controls) => box(controls).bottom));
    return {
      scrolls: sheet.scrollHeight > sheet.clientHeight,
      hidden: [...document.querySelectorAll("[data-component]")].filter((part) => {
        const { left, right, top: start, bottom } = box(part);
        return start < top || bottom > box(sheet).top || left < 0 || right > innerWidth;
      }).map((part) => part.dataset.component),
    };
  `);
  const shown = async (label) => {
    await settle();
    const { scrolls, hidden } = await measure();
    assert.deepEqual(hidden, [], `${label}: every part is between the controls and the sheet`);
    return { scrolls, zoom: await zoomPercent(find) };
  };

  for (const [width, height] of [[390, 844], [360, 740], [390, 664], [360, 640]]) {
    const at = `at ${width}x${height}`;
    await resize(width, height);
    await tap(await find("#signals-toggle"));
    await tap(await find("#signals-tab-live"));
    const live = await shown(`Live ${at}`);

    await tap(await find("#signals-tab-history"));
    const history = await shown(`History ${at}`);
    await tap(await find('[aria-label="Close Signals"]'));

    await selectForBar(driver, await handle("ALU"), "ALU");
    await tap(await find('#selection-actions [data-action="inspect"]'));
    const inspect = await shown(`Inspect ${at}`);
    await tap(await find('[aria-label="Close Signals"]'));

    for (const [name, { scrolls, zoom }] of Object.entries({ History: history, Inspect: inspect })) {
      assert.ok(scrolls, `${name} ${at} is taller than its sheet`);
      assert.ok(zoom >= 12, `${name} ${at} draws the CPU at ${zoom}%`);
      if (height === 844) assert.ok(live.zoom - zoom <= 5, `${name} ${at} draws the CPU at ${zoom}%, close to Live's ${live.zoom}%`);
    }
  }
});
