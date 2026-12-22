import assert from "node:assert/strict";
import { test } from "node:test";
import { Key, until } from "selenium-webdriver";
import { openEditor, wireElement, focusWire, selectedParts, drawnParts, shiftClick, emptyAt } from "./helpers.mjs";

test("the context bar edits the selection: toggle, width, rename, and remove", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, place, drawWire, value, point } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("OUTPUT", "Y", 420, 165);
  await place("OUTPUT", "Z", 420, 330);
  await drawWire("A", "Y", "in");
  await drawWire("A", "Z", "in");
  const offered = async () => Promise.all((await findAll("#selection-actions [data-action]"))
    .map((button) => button.getAttribute("data-action")));
  const sitsAboveDock = async () => {
    const bar = await (await find("#context-bar")).getRect();
    const dock = await (await find("#dock")).getRect();
    return bar.y + bar.height <= dock.y;
  };

  // A's wires to Y and Z share a run up to the junction where Z's turns off, so click past it, on Y's own segment.
  const pastJunctionOnWireToY = await point(Math.round((174 + 366) / 2) + 48, 165);
  await driver.actions().move(pastJunctionOnWireToY).click().perform();
  assert.ok(await (await find("#selection-actions")).isDisplayed());
  assert.equal(await sitsAboveDock(), true, "the selection's actions sit above the dock");
  assert.match(await (await find("#selection-actions")).getText(), /A\.out[\s\S]*Y\.in[\s\S]*0/);
  assert.deepEqual(await offered(), ["inspect", "branch", "delete"], "a selected wire can be inspected, branched or disconnected");
  await click('#selection-actions [data-action="delete"]');
  assert.equal((await findAll(wireElement("Y", "in"))).length, 0);
  assert.equal(await value("Y"), "X");
  assert.equal((await findAll("#selection-actions")).length, 0);

  const inputBody = await find('[data-component="A"] .component-handle');
  await driver.actions().move({ origin: inputBody, x: -30, y: -30 }).click().perform();
  // Inspect, Toggle and Rename keep their words. Duplicate and Delete are icons named for what they do.
  assert.deepEqual(await offered(), ["inspect", "toggle", "rename", "duplicate", "delete"]);
  assert.equal(await (await find('#selection-actions [data-action="duplicate"]')).getAccessibleName(), "Duplicate");
  assert.equal(await (await find('#selection-actions [data-action="delete"]')).getAccessibleName(), "Delete A");
  assert.match(await (await find("#width-locked")).getText(), /1 bit/, "a wired input shows its width");
  assert.equal(await (await find("#width-locked")).getAttribute("title"), "Disconnect wires to change width",
    "and why it cannot change, as a tooltip");
  assert.match(await (await find("#width-locked")).getAttribute("textContent"), /Disconnect wires to change width/,
    "and to a screen reader");
  await click('#selection-actions [data-action="toggle"]');
  assert.deepEqual(await Promise.all([value("A"), value("Z")]), ["1", "1"]);
  await click('#selection-actions [data-action="rename"]');
  const name = await find("#component-id");
  assert.equal(await name.getAttribute("value"), "A");
  await driver.actions().sendKeys(Key.ESCAPE).perform();

  await click('[data-component="Z"] .component-handle');
  assert.deepEqual(await offered(), ["inspect", "rename", "duplicate", "delete"], "outputs offer Inspect and Duplicate without a toggle");
  await click('#selection-actions [data-action="delete"]');
  assert.equal((await findAll('[data-component="Z"]')).length, 0);
  assert.equal((await findAll("[data-wire-to]")).length, 0, "removing a component removes its wires");

  // An unwired output changes between one bit and a bus from the same bar, and undo takes the change back.
  await click('[data-component="Y"] .component-handle');
  await (await find('#selection-width option[value="4"]')).click();
  await driver.wait(async () => await value("Y") === "XXXX", 3000, "Y becomes a 4-bit output");
  await (await find('#selection-width option[value="1"]')).click();
  await driver.wait(async () => await value("Y") === "X", 3000, "Y becomes a single bit again");
  await click('[title^="Undo ("]');
  await driver.wait(async () => await value("Y") === "XXXX", 3000);
  await click('[data-component="Y"] .component-handle');
  await driver.actions().sendKeys(Key.DELETE).perform();
  assert.equal((await findAll('[data-component="Y"]')).length, 0, "Delete removes the selection");
  assert.equal((await findAll('[data-component="A"]')).length, 1);
});

test("undo and redo reverse circuit edits from the keyboard and the top bar", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, chord, place, drawWire, value } = await openEditor(t);
  // Engine answers arrive from a worker, so checks of simulated results wait for them.
  const eventually = (check, message) => driver.wait(check, 2_000, message);
  const position = () => find('[data-component="Y"]').then((group) => group.getAttribute("transform"));
  await place("INPUT", "", 120, 165);
  await place("OUTPUT", "Y", 420, 165);
  await drawWire("A", "Y", "in");
  const placed = await position();
  await driver.actions().dragAndDrop(await find('[data-component="Y"] .component-handle'), { x: 0, y: 90 }).perform();
  const moved = await position();
  assert.notEqual(moved, placed);

  await chord("z", Key.CONTROL);
  assert.equal(await position(), placed, "undo puts a dragged component back");
  await chord("z", Key.CONTROL);
  await eventually(async () => (await findAll("[data-wire-to]")).length === 0, "undo removes the wire");
  assert.equal(await value("Y"), "X");

  await chord("z", Key.SHIFT, Key.CONTROL);
  await eventually(async () => (await findAll(wireElement("Y", "in"))).length === 1, "redo restores the wire");
  assert.equal(await value("Y"), "0");
  await (await find('button[title^="Redo"]')).click();
  assert.equal(await position(), moved, "the Redo button moves the component again");
  assert.equal(await (await find('button[title^="Redo"]')).isEnabled(), false, "nothing is left to redo");

  await driver.actions().sendKeys("?").perform();
  assert.match(await (await find("#shortcuts")).getText(), /Undo \/ redo/);
});

/** A component's origin from its transform. */
const originOf = async (find, id) => (await (await find(`[data-component="${id}"]`)).getAttribute("transform")).match(/-?[\d.]+/g).map(Number);

test("Firefox selects parts by box, Shift-click and select all, and moves them together", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, point, chord, type, centerOf, value } = await openEditor(t, { example: true });
  const handle = (id) => find(`[data-component="${id}"] .component-handle`);
  const eventually = (check, message) => driver.wait(check, 2_000, message);

  // From the gap below B, between the inputs and the gates, up into A's label.
  const [ax, ay] = await originOf(find, "A");
  const [, by] = await originOf(find, "B");
  const start = await point(ax + 150, by + 60);
  const end = await point(ax + 10, ay - 40);
  assert.equal(await emptyAt(driver, start), true, "the box starts on empty canvas");
  await driver.actions().move(start).press().move({ ...end, duration: 250 }).release().perform();
  assert.deepEqual(await selectedParts(driver), ["A", "B"], "a box selects the parts it touches");
  assert.equal(await (await find("#selection-count")).getText(), "2 selected");
  assert.equal(await (await find("#status")).getText(), "2 components selected.");
  assert.equal((await findAll(".selection-box")).length, 0, "the box goes once released");

  await shiftClick(driver, await handle("XOR"));
  assert.deepEqual(await selectedParts(driver), ["A", "B", "XOR"], "Shift-click adds a part");
  await shiftClick(driver, await find('[data-component="A"] .switch-track'));
  assert.deepEqual(await selectedParts(driver), ["B", "XOR"], "Shift-click on a switch takes the input out of the selection");
  assert.equal(await value("A"), "0", "and leaves the input's value alone");

  const before = { A: await originOf(find, "A"), B: await originOf(find, "B"), XOR: await originOf(find, "XOR") };
  const from = await centerOf(await handle("XOR"));
  await driver.actions().move(from).press().move({ x: from.x + 48, y: from.y + 96, duration: 250 }).release().perform();
  const moved = { B: await originOf(find, "B"), XOR: await originOf(find, "XOR") };
  const offset = (a, b) => [b[0] - a[0], b[1] - a[1]];
  assert.notDeepEqual(offset(before.XOR, moved.XOR), [0, 0]);
  assert.deepEqual(offset(before.B, moved.B), offset(before.XOR, moved.XOR), "dragging one selected part moves the selection");
  assert.deepEqual(await originOf(find, "A"), before.A);
  assert.deepEqual(await selectedParts(driver), ["B", "XOR"], "the drag keeps the selection");
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await originOf(find, "B")) === String(before.B)
    && String(await originOf(find, "XOR")) === String(before.XOR), "one undo puts the whole move back");

  await type(Key.ARROW_RIGHT);
  assert.deepEqual(offset(before.B, await originOf(find, "B")), [12, 0], "an arrow key moves the selection one grid step");
  assert.deepEqual(offset(before.XOR, await originOf(find, "XOR")), [12, 0]);
  await driver.actions().keyDown(Key.SHIFT).sendKeys(Key.ARROW_DOWN).keyUp(Key.SHIFT).perform();
  assert.deepEqual(offset(before.B, await originOf(find, "B")), [12, 48], "Shift moves four grid steps");

  await chord("a", Key.CONTROL);
  assert.deepEqual(await selectedParts(driver), ["A", "B", "XOR", "AND", "Sum", "Carry"], "select all");
  await type(Key.DELETE);
  await eventually(async () => (await findAll("[data-component]")).length === 0, "Delete removes the whole selection");
  assert.equal((await findAll("[data-wire-to]")).length, 0);
  await chord("z", Key.CONTROL);
  await eventually(async () => (await findAll("[data-wire-to]")).length === 6, "one undo restores the parts and their wires");

  // Neither the Hand tool nor a held Space selects.
  await type(Key.ESCAPE);
  await type("h");
  await driver.actions().move(start).press().move({ ...end, duration: 250 }).release().perform();
  assert.deepEqual(await selectedParts(driver), [], "a drag with the Hand tool pans instead");
  await type("h");
  await driver.executeScript("document.getElementById('circuit').focus({ preventScroll: true })");
  const [sx, sy] = await originOf(find, "A").then(([x, y]) => [x + 150, y + 60 + by - ay]);
  const spaced = await point(sx, sy);
  await driver.actions().keyDown(Key.SPACE).move(spaced).press().move({ x: spaced.x - 100, y: spaced.y - 150, duration: 250 })
    .release().keyUp(Key.SPACE).perform();
  assert.deepEqual(await selectedParts(driver), [], "a drag with Space held pans instead");
});

test("Firefox keeps the selection while the Hand tool or a held Space pans the view", { timeout: 45_000 }, async (t) => {
  const { driver, find, type, centerOf, distance } = await openEditor(t, { example: true });
  const xor = await find('[data-component="XOR"] .component-handle');
  await xor.click();
  const expectPan = async (pan) => {
    const from = await centerOf(xor);
    const to = { x: from.x + 60, y: from.y + 40 };
    await pan(from, to);
    assert.ok(distance(await centerOf(xor), to) < 2, "the view follows the pointer");
    assert.deepEqual(await selectedParts(driver), ["XOR"], "the pan is not also a click");
  };
  await type("h");
  await expectPan((from, to) => driver.actions().move(from).press().move(to).release().perform());
  await type("h");
  await expectPan((from, to) => driver.actions().keyDown(Key.SPACE).move(from).press().move(to).release().keyUp(Key.SPACE).perform());
});

test("Firefox copies, pastes, duplicates and cuts parts with the wires between them", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, chord, type } = await openEditor(t, { example: true });
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  await click('[aria-label="Reset zoom to 100%"]');

  await click('[data-component="XOR"] .component-handle');
  await shiftClick(driver, await find('[data-component="Sum"] .component-handle'));
  await chord("c", Key.CONTROL);
  await eventually(async () => await (await find("#status")).getText() === "Copied 2 components.", "copy reports what it took");

  const spot = await point(300, 300);
  assert.equal(await emptyAt(driver, spot), true);
  await driver.actions().move(spot).perform();
  await chord("v", Key.CONTROL);
  const preview = await find(".placement-preview");
  assert.equal(await preview.getAttribute("aria-label"), "2 components preview");
  assert.match(await (await find("#context-bar")).getText(), /Place 2 components[\s\S]*Click to place · Shift to repeat/);
  const waiting = await preview.getAttribute("transform");
  await driver.actions().move({ x: spot.x + 30, y: spot.y + 12 }).perform();
  assert.notEqual(await preview.getAttribute("transform"), waiting, "the copy follows the pointer");
  await driver.actions().click().perform();
  await eventually(async () => (await drawnParts(driver)).length === 8, "a click places the copy");
  assert.deepEqual((await drawnParts(driver)).slice(6), ["XOR2", "Sum2"], "pasted parts take free IDs");
  assert.equal((await findAll(wireElement("Sum2", "in"))).length, 1, "the wire between copied parts comes along");
  assert.equal((await findAll(wireElement("XOR2", "a"))).length, 0, "wires to parts left behind stay behind");
  assert.deepEqual(await selectedParts(driver), ["XOR2", "Sum2"], "the copy becomes the selection");
  await chord("z", Key.CONTROL);
  await eventually(async () => (await drawnParts(driver)).length === 6, "one undo removes the whole paste");

  await click('[data-component="AND"] .component-handle');
  await chord("d", Key.CONTROL);
  const again = await point(420, 260);
  await driver.actions().move(again).keyDown(Key.SHIFT).click().move({ x: again.x, y: again.y + 90 }).click().keyUp(Key.SHIFT).perform();
  await eventually(async () => (await drawnParts(driver)).length === 8, "Shift-click places a copy each time");
  assert.equal((await findAll(".placement-preview")).length, 1, "Shift-click keeps another copy waiting");
  await type(Key.ESCAPE);
  assert.equal((await findAll(".placement-preview")).length, 0, "Esc puts the waiting copy away");
  assert.deepEqual((await drawnParts(driver)).slice(6), ["AND2", "AND3"]);

  await click('[data-component="AND2"] .component-handle');
  await shiftClick(driver, await find('[data-component="AND3"] .component-handle'));
  await chord("x", Key.CONTROL);
  await eventually(async () => (await drawnParts(driver)).length === 6, "cut removes the selection");
  await chord("v", Key.CONTROL);
  await type(Key.ENTER);
  await eventually(async () => (await drawnParts(driver)).length === 8, "Enter places the paste where it waits");
  assert.deepEqual((await drawnParts(driver)).slice(6), ["AND2", "AND3"], "a cut part keeps its ID when pasted back");
});

test("Firefox aligns, spaces and fits a selection from the bar above the dock", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, chord, centerOf } = await openEditor(t, { example: true });
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  const offered = async () => Promise.all((await findAll("#selection-actions [data-action]")).map((button) => button.getAttribute("data-action")));
  const origins = () => Promise.all(["XOR", "AND", "Carry"].map((id) => originOf(find, id)));
  await click('[data-component="XOR"] .component-handle');
  await shiftClick(driver, await find('[data-component="AND"] .component-handle'));
  assert.deepEqual(await offered(), ["create-circuit", "duplicate", "align-row", "align-column", "fit-selection", "delete"],
    "two parts cannot be spaced evenly");
  await shiftClick(driver, await find('[data-component="Carry"] .component-handle'));
  assert.deepEqual(await offered(), ["create-circuit", "duplicate", "align-row", "align-column", "space-evenly", "fit-selection", "delete"]);
  const placed = await origins();

  await click('#selection-actions [data-action="align-row"]');
  const row = await origins();
  assert.equal(new Set(row.map(([, y]) => y)).size, 1, "a row shares one pin line");
  assert.ok(row[1][0] - row[0][0] >= 108 && row[2][0] - row[1][0] >= 108, "parts that would overlap spread out along the row");
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await origins()) === String(placed), "one undo puts the row back");

  await click('#selection-actions [data-action="align-column"]');
  const column = await origins();
  assert.equal(new Set(column.map(([x]) => x)).size, 1, "a column shares one x");
  assert.ok(column[1][1] - column[0][1] >= 88 && column[2][1] - column[1][1] >= 88, "parts that would overlap spread down the column");
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await origins()) === String(placed));

  await click('#selection-actions [data-action="space-evenly"]');
  const spaced = await origins();
  assert.equal(spaced[1][0] - spaced[0][0], spaced[2][0] - spaced[1][0], "equal space between neighbours");
  assert.deepEqual([spaced[0], spaced[2]], [placed[0], placed[2]], "the outermost parts stay");

  // Fit selection frames the selected parts. F still frames the whole circuit.
  const zoom = async () => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText(), 10);
  const fitted = await zoom();
  for (let step = 0; step < 3; step++) await click('[aria-label="Zoom out"]');
  assert.ok(await zoom() < fitted);
  await click('[data-component="Carry"] .component-handle');
  await driver.actions().keyDown(Key.SHIFT).sendKeys("f").keyUp(Key.SHIFT).perform();
  const canvas = await (await find("#canvas-scroll")).getRect();
  const carry = await centerOf(await find('[data-component="Carry"] .component-handle'));
  assert.equal(await zoom(), 200, "Shift F frames the selection, up to the fit limit");
  assert.ok(Math.abs(carry.x - (canvas.x + canvas.width / 2)) < 40, "the selection sits in the middle of the view");
  await driver.actions().sendKeys("f").perform();
  assert.equal(await zoom(), fitted, "F frames the whole circuit");
});

test("Firefox lines a dragged part up with guides, lets Alt drag freely, and undoes each move in one step", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, chord, point, centerOf } = await openEditor(t, { example: true });
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  const guides = async () => Promise.all((await findAll(".alignment-guides path")).map((path) => path.getAttribute("d")));
  const handle = await find('[data-component="Carry"] .component-handle');
  const placed = await originOf(find, "Carry");
  assert.deepEqual(placed, [440, 192]);
  // Carry's pin row lands 3 below the top row's pin rows and edges, 60 left of Sum's edges and clear of the gates' edges.
  const topPinRow = 96;
  const shift = async () => {
    const [from, to] = [await point(440, 192), await point(380, topPinRow + 3)];
    const start = await centerOf(handle);
    return { start, end: { x: Math.round(start.x + to.x - from.x), y: Math.round(start.y + to.y - from.y) } };
  };

  const { start, end } = await shift();
  await driver.actions().move(start).press().move({ ...end, duration: 200 }).perform();
  const shown = await guides();
  assert.ok(shown.length >= 1, "a guide shows while the part lines up");
  // The top row's pin rows and top edges all sit 3 away, and a pin row wins, so a wire to the part would run straight.
  assert.ok(shown.some((d) => { const [, y1, , y2] = d.match(/-?[\d.]+/g).map(Number); return y1 === topPinRow && y2 === topPinRow; }),
    `a guide runs along the pin row the part snaps to: ${shown}`);
  await driver.actions().release().perform();
  const [x, y] = await originOf(find, "Carry");
  assert.equal(y, topPinRow, "the part snaps onto the row");
  assert.ok(Math.abs(x - 380) < 1.5, `the part keeps its own x: ${x}`);
  assert.equal((await findAll(".alignment-guides path")).length, 0, "the guides go once the part is dropped");
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await originOf(find, "Carry")) === String(placed), "one undo puts the part back");

  const again = await shift();
  await driver.actions().keyDown(Key.ALT).move(again.start).press().move({ ...again.end, duration: 200 }).perform();
  assert.deepEqual(await guides(), [], "Alt hides the guides");
  await driver.actions().release().keyUp(Key.ALT).perform();
  const [, free] = await originOf(find, "Carry");
  assert.ok(Math.abs(free - (topPinRow + 3)) < 1.5, `Alt drops the part where the pointer put it: ${free}`);
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await originOf(find, "Carry")) === String(placed), "one undo puts the free move back");
});

test("Firefox keeps the selection bar short for an input and for a wire", { timeout: 45_000 }, async (t) => {
  const { driver, find, type } = await openEditor(t, { example: true });
  await driver.executeScript("arguments[0].focus({ preventScroll: true })", await find('[data-component="A"] .component-handle'));
  await type(Key.ENTER);
  const bar = await find("#selection-actions");
  await driver.wait(until.elementIsVisible(bar), 2000);
  assert.ok((await bar.getRect()).width <= 560, `an input's bar fits in about half the old width (now ${(await bar.getRect()).width}px)`);
  await focusWire(driver, await find(wireElement("Sum", "in")));
  await type(Key.ENTER);
  await driver.wait(async () => /XOR\.out[\s\S]*Sum\.in/.test(await (await find("#selection-actions")).getText()), 2000);
  assert.ok((await (await find("#selection-actions")).getRect()).width <= 420, "a wire's bar is shorter still");
});
