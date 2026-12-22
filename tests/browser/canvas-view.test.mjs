import assert from "node:assert/strict";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import {
  openEditor, openLibraryBeside, expectIdentity, expectFocusInDrawing, wireElement, showSignals, openPhoneEditor, openSharedEditor,
  circuitNavigation, zoomPercent, partsOutsideCanvas, settle,
} from "./helpers.mjs";

test("Firefox fits the half adder and zooms around the pointer", async (t) => {
  const { driver, find, click, type, pinCenter, distance } = await openEditor(t, { example: true });
  const zoom = () => find('[aria-label="Reset zoom to 100%"]');
  for (const [width, height] of [[1440, 900], [1024, 768]]) {
    await driver.manage().window().setRect({ width, height });
    if (width === 1440) {
      await driver.navigate().refresh();
      await driver.wait(until.elementLocated(By.css('[data-component="Carry"]')), 5000);
    } else await type("f");
    const area = await (await find("#canvas-scroll")).getRect();
    const parts = await driver.executeScript(`
      return [...document.querySelectorAll('[data-component]')].map(part => part.getBoundingClientRect().toJSON());
    `);
    assert.equal(parts.length, 6);
    for (const part of parts) {
      assert.ok(part.left > area.x && part.top > area.y && part.right < area.x + area.width
        && part.bottom < area.y + area.height, JSON.stringify({ part, area }));
    }
    assert.ok(parseInt(await (await zoom()).getText()) <= 200);
  }
  await (await zoom()).click();
  assert.equal(await (await zoom()).getText(), "100%");
  const anchor = await pinCenter("A", "out");
  await driver.actions().scroll(Math.round(anchor.x), Math.round(anchor.y), 0, -120).perform();
  await driver.wait(async () => parseInt(await (await zoom()).getText()) > 100, 2000);
  assert.ok(distance(anchor, await pinCenter("A", "out")) < 2);
  await click('[aria-label="Zoom out"]');
  await click('[aria-label="Fit circuit"]');
  await expectIdentity(find, "Half adder", "Unsaved draft");
});

test("Firefox pans over pins and edits a zoomed circuit without changing other positions", async (t) => {
  const { driver, find, click, type, place, pinCenter, distance, centerOf, drawWire, save, reopen, value } =
    await openSharedEditor(t);
  await place("INPUT", "Source", 220, 200);
  await place("OUTPUT", "Unused", 420, 470);
  const original = await save("Probe");
  await click('[aria-label="Zoom in"]');
  await click("#hand-tool");
  const start = await pinCenter("Source", "out");
  await driver.actions().move(start).press().move({ x: start.x + 80, y: start.y + 40 }).release().perform();
  const wiring = () => driver.executeScript("return document.querySelector('#circuit').hasAttribute('data-wiring')");
  assert.equal(await wiring(), false, "the Hand tool pans from a pin without starting a wire");
  await driver.actions().move(await centerOf(await find('[data-component="Source"] .switch-track'))).click().perform();
  assert.equal(await value("Source"), "0", "the Hand tool never toggles an input");
  await type("v");
  assert.equal(await (await find("#hand-tool")).getAttribute("aria-pressed"), "false", "V puts the Hand tool away");
  const after = await pinCenter("Source", "out");
  assert.ok(distance(after, { x: start.x + 80, y: start.y + 40 }) < 2);
  // Space held over the canvas pans, even from a pin, and lets go of the pan when it comes up.
  await driver.executeScript("document.getElementById('circuit').focus({ preventScroll: true })");
  await driver.actions().keyDown(Key.SPACE).move(after).press().move({ x: after.x + 20, y: after.y }).release()
    .keyUp(Key.SPACE).perform();
  const spaced = await pinCenter("Source", "out");
  assert.ok(distance(spaced, { x: after.x + 20, y: after.y }) < 2);
  assert.equal(await wiring(), false, "Space held pans from a pin without starting a wire");
  assert.equal(await driver.executeScript("return document.querySelector('#circuit').hasAttribute('data-hand')"), false);
  await driver.actions().move(spaced).press(1).move({ x: spaced.x - 30, y: spaced.y }).release(1).perform();
  assert.ok(distance(await pinCenter("Source", "out"), { x: spaced.x - 30, y: spaced.y }) < 2);
  await expectIdentity(find, "Probe", "Saved");
  const spot = { x: 560, y: 380 };
  await driver.actions().move(spot).doubleClick().perform();
  await click('#component-picker [data-place="OUTPUT"]');
  assert.ok(distance(await centerOf(await find("#component-id")), spot) < 70);
  await type("Probe", Key.ENTER);
  const handle = await find('[data-component="Probe"] .component-handle');
  const before = await centerOf(handle);
  assert.ok(distance(before, spot) < 4);
  await driver.actions().move(before).press().move({ x: before.x + 75, y: before.y + 50 }).release().perform();
  assert.ok(distance(await centerOf(handle), { x: before.x + 75, y: before.y + 50 }) < 2);
  await drawWire("Source", "Probe", "in");
  const checkWire = async () => {
    const ends = await driver.executeScript(`
      const path = arguments[0].querySelector('.wire-line');
      return [0, path.getTotalLength()].map(length =>
        DOMPoint.fromPoint(path.getPointAtLength(length)).matrixTransform(path.getScreenCTM()).toJSON());
    `, await find(wireElement("Probe", "in")));
    assert.ok(distance(ends[0], await pinCenter("Source", "out")) < 2);
    assert.ok(distance(ends[1], await pinCenter("Probe", "in")) < 2);
  };
  await checkWire();
  await drawWire("Source", "Probe", "in");
  const hint = await find("#canvas-hint");
  assert.match(await hint.getText(), /multiple drivers|already/i);
  assert.ok(distance(await centerOf(hint), await pinCenter("Probe", "in")) < 120);
  assert.equal(await (await find('[aria-label="Reset zoom to 100%"]')).getText(), "125%");
  const saved = await save("Probe", { updating: true });
  assert.deepEqual(saved.positions.Source, original.positions.Source);
  await reopen(saved.id);
  await checkWire();
  await click('[data-component="Source"] .switch-track');
  assert.equal(await value("Probe"), "1");
});

test("Firefox keeps the view still when a save returns focus to a selected wire out of sight", { timeout: 45_000 }, async (t) => {
  const { driver, find, type, place, drawWire, pinCenter, save } = await openSharedEditor(t, undefined, { library: false });
  await place("INPUT", "Source", 150, 200);
  await place("OUTPUT", "Sink", 420, 200);
  await save("panned");
  await drawWire("Source", "Sink", "in");
  await type("h");
  await driver.actions().move({ x: 900, y: 400 }).press().move({ x: 200, y: 400 }).release().perform();
  const sink = await pinCenter("Sink", "in");
  assert.ok(sink.x < 0, "the wire is panned out of sight");
  await (await find('header button[aria-label="Save circuit"]')).click();
  await driver.wait(async () => await (await find('header [role="status"]')).getText() === "Saved", 5000);
  await expectFocusInDrawing(driver, wireElement("Sink", "in"));
  assert.deepEqual(await pinCenter("Sink", "in"), sink);
});

test("Firefox keeps each draft's view and the selection within reach across a window resize", { timeout: 90_000 }, async (t) => {
  const example = new URL("../../examples/4-bit-cpu/", import.meta.url);
  const editor = await openSharedEditor(t, example);
  const { driver, find, reopen, readCircuit } = editor;
  const { zoom, viewOf, expectView, clearance, select, openSelected, backTo, pan } = circuitNavigation(editor);
  const cpu = await readCircuit("4-bit CPU");
  const program = await readCircuit("CPU Program");
  const canvasRect = async () => (await find("#canvas-scroll")).getRect();
  // A shrinking view keeps its middle. A selection near the left edge then comes only as close to the edge as it
  // was, and no closer than 48 px.
  const CLEAR_SPACE = 48;
  const expectClearance = (id, before, wide, message) => driver.wait(async () => {
    const shrink = wide.width - (await canvasRect()).width;
    const withMiddleKept = before - shrink / 2;
    return shrink > 0 && Math.abs(await clearance(id) - Math.max(withMiddleKept, Math.min(CLEAR_SPACE, before))) < 2;
  }, 2000, message);

  // A fitted view refits when the window changes size. Once the author pans, the view is theirs: a resize keeps its
  // zoom and keeps the selection within reach.
  await reopen(cpu.id);
  await pan(-20, 0);
  await select("ALU");
  const cpuZoom = await zoom();
  const aluClearance = await clearance("ALU");
  await openSelected("4-bit ALU");
  await pan(-20, 0);
  await select("A");
  const aluZoom = await zoom();
  const inputClearance = await clearance("A");
  const wide = await canvasRect();
  await driver.manage().window().setRect({ width: 1100, height: 650 });
  await expectClearance("A", inputClearance, wide, "the selected ALU input stays within reach as the window shrinks");
  assert.equal(await zoom(), aluZoom);
  await backTo("ALU");
  await expectClearance("ALU", aluClearance, wide, "Back to a smaller window keeps the opened placement within reach");
  assert.equal(await zoom(), cpuZoom);

  // At the new size, switching drafts shows each as it was left.
  const cpuView = await viewOf("ALU");
  await reopen(program.id);
  await pan(-120, 60);
  const programView = await viewOf("One");
  await reopen(cpu.id);
  await expectView("ALU", cpuView, "the library reopens the 4-bit CPU at its view");
  await reopen(program.id);
  await expectView("One", programView, "the library reopens CPU Program at its view");
});

/** The zoom pressing Fit gives now. Fit leaves the view fitted, so the check changes nothing a refit would not. */
async function fitZoom(find) {
  await (await find('[aria-label="Fit circuit"]')).click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  return zoomPercent(find);
}

test("Firefox refits a fitted half adder when Signals narrows the canvas, and keeps a zoom the author chose", { timeout: 45_000 }, async (t) => {
  // With the library open, Signals leaves the canvas too narrow for the half adder at its first fit.
  const { driver, find, click } = await openEditor(t, { example: true, library: true });
  await driver.wait(until.elementLocated(By.css('[data-component="Carry"]')), 5000);
  const canvasWidth = async () => (await (await find("#canvas-scroll")).getRect()).width;
  const wide = await canvasWidth();
  const opened = await zoomPercent(find);

  await showSignals(driver);
  await driver.wait(async () => await canvasWidth() < wide, 2000, "Signals takes room from the canvas");
  await driver.wait(async () => (await partsOutsideCanvas(driver)).length === 0, 2000,
    "the fitted half adder refits so A, B, Sum and Carry stay in view");
  const narrowed = await zoomPercent(find);
  assert.ok(narrowed < opened, `the refit zooms out from ${opened}% (now ${narrowed}%)`);
  assert.equal(narrowed, await fitZoom(find), "the refit shows what Fit shows");

  // Once the author zooms, the zoom is theirs: closing Signals widens the canvas without a refit.
  await click('[aria-label="Zoom in"]');
  const chosen = await zoomPercent(find);
  await (await find("#signals-toggle")).click();
  await driver.wait(async () => await canvasWidth() >= wide - 1, 2000, "closing Signals gives the canvas its room back");
  await settle();
  assert.equal(await zoomPercent(find), chosen, "a resize after zooming keeps the chosen zoom");
});

test("Firefox refits a half adder fitted on a phone when the window widens, until the author pans", { timeout: 45_000 }, async (t) => {
  const { driver, find, swipe, resize } = await openPhoneEditor(t);
  const phone = await zoomPercent(find);

  await resize(1280, 866);
  await driver.wait(async () => await zoomPercent(find) > phone, 2000, `widening to a desktop refits from ${phone}%`);
  assert.deepEqual(await partsOutsideCanvas(driver), []);
  const desktop = await zoomPercent(find);
  assert.equal(desktop, await fitZoom(find), "the refit shows what Fit shows");

  // The view is still fitted, so turning back to the phone refits again.
  await resize(390, 844);
  await driver.wait(async () => await zoomPercent(find) === phone, 2000, "narrowing back refits to the phone's Fit");

  // One finger on empty canvas pans the view. After that a resize leaves the zoom alone.
  const canvas = await (await find("#canvas-scroll")).getRect();
  const dock = await (await find("#dock")).getRect();
  const empty = { x: canvas.x + canvas.width / 2, y: dock.y - 60 };
  await swipe(empty, { x: empty.x - 40, y: empty.y - 30 });
  await settle();
  await resize(1280, 866);
  await settle();
  assert.equal(await zoomPercent(find), phone, "a resize after a pan keeps the zoom");
});

test("Firefox keeps a part placed near a new circuit's origin in view at 100% when the library opens", { timeout: 45_000 }, async (t) => {
  const { driver, find, place } = await openEditor(t);
  await driver.manage().window().setRect({ width: 1280, height: 900 });
  await driver.wait(() => driver.executeScript("return innerWidth === 1280"), 2000, "the window is 1280 px wide");
  assert.equal(await zoomPercent(find), 100, "a blank circuit opens at 100%");
  await place("AND", "Gate", 100, 160);
  assert.deepEqual(await partsOutsideCanvas(driver), [], "the new part shows whole before the library opens");
  await openLibraryBeside(driver);
  await settle();
  assert.deepEqual(await partsOutsideCanvas(driver), [], "the part stays whole in the narrower canvas without Fit");
  assert.equal(await zoomPercent(find), 100, "opening the library leaves the part at 100%");
});

test("Firefox keeps a blank sheet at 100% when its first part is placed and a panel opens or closes", { timeout: 45_000 }, async (t) => {
  const { driver, find, place } = await openEditor(t);
  assert.equal(await zoomPercent(find), 100, "a blank circuit opens at 100%");
  await place("AND", "Gate", 300, 200);
  const canvasWidth = async () => (await (await find("#canvas-scroll")).getRect()).width;
  const wide = await canvasWidth();
  await showSignals(driver);
  await driver.wait(async () => await canvasWidth() < wide, 2000, "Signals takes room from the canvas");
  await settle();
  assert.equal(await zoomPercent(find), 100, "opening Signals leaves the new part at 100%");
  await (await find("#signals-toggle")).click();
  await driver.wait(async () => await canvasWidth() >= wide - 1, 2000);
  await settle();
  assert.equal(await zoomPercent(find), 100, "closing Signals leaves it at 100%");
  await (await find('#dock [data-dock="library"]')).click();
  await driver.wait(async () => await canvasWidth() < wide, 2000, "the library takes room from the canvas");
  await settle();
  assert.equal(await zoomPercent(find), 100, "opening the library leaves it at 100%");
});

test("Firefox reopens a circuit left fitted at the current size, and one the author panned as they left it", { timeout: 90_000 }, async (t) => {
  const editor = await openSharedEditor(t, new URL("../../examples/4-bit-cpu/", import.meta.url), { largeSheet: true });
  const { driver, find, reopen, readCircuit } = editor;
  const { openPlacement, backTo, pan } = circuitNavigation(editor);
  const cpu = await readCircuit("4-bit CPU");
  const program = await readCircuit("CPU Program");
  const allInView = (message) => driver.wait(async () => (await partsOutsideCanvas(driver)).length === 0, 2000, message);

  // Leave the CPU fitted, visit another circuit, and come back. Opening Signals still refits it.
  await reopen(cpu.id);
  await reopen(program.id);
  await pan(-40, 30);
  const panned = await zoomPercent(find);
  await reopen(cpu.id);
  await showSignals(driver);
  await allInView("the reopened CPU refits beside Signals");
  assert.equal(await zoomPercent(find), await fitZoom(find), "the refit shows what Fit shows");

  // The window shrinks while another circuit is open.
  await reopen(program.id);
  await driver.manage().window().setRect({ width: 900, height: 700 });
  await settle();
  assert.equal(await zoomPercent(find), panned, "a circuit the author panned keeps its zoom");
  await reopen(cpu.id);
  await allInView("the CPU comes back fitted to the smaller window");
  assert.equal(await zoomPercent(find), await fitZoom(find));

  // Back from a nested circuit does the same.
  await openPlacement("ALU", "4-bit ALU");
  await driver.manage().window().setRect({ width: 700, height: 600 });
  await settle();
  await backTo("ALU");
  await allInView("Back shows the CPU fitted to the smaller window");
  assert.equal(await zoomPercent(find), await fitZoom(find));
});
