import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { launchCompanion, startCompanion } from "../companion-process.mjs";
import {
  openFirefox, servePages, openEditor, openSavedLibrary, inSavedLibrary, openSaved, TITLE_MENU, openCircuitMenu,
  workspaceButton, showWorkspace, expectIdentity, wireElement, focusWire, namedOutputs, openSharedEditor,
  circuitNavigation, writeDenseWorkspace, drawnParts, circuitAction, expectFocusOn, expectNameFocus, expectReportUnder,
  expectFocusInDrawing, reloadEditor, placeOf, nudge, undoEdit, drawnWires, drawnCircuit, closeWorkspace, listedDrafts,
  openListedDraft, discardIsOpen, answerDiscard, discardListed, smallCircuit, openTwoCircuits, pointIn,
  partsOutsideCanvas, settle, contrastScript,
} from "./helpers.mjs";

test("Firefox retains conflict recoveries behind an explicit half-adder launch", { timeout: 45_000 }, async (t) => {
  const url = await servePages(t);
  const driver = await openFirefox(t);
  await driver.get(`${url}editor.html`);
  const workspaceId = randomUUID();
  const recoveries = ["OriginalA", "OriginalB"].map((name) => ({
    base: { name, id: randomUUID(), revision: randomUUID(), workspaceId },
    netlist: { components: [{ id: name, type: "INPUT", initial: 1 }], wires: [] },
    positions: { [name]: { x: 120, y: 120 } },
  }));
  await driver.executeScript(`
    for (const draft of arguments[0]) {
      const { workspaceId, id, revision } = draft.base;
      sessionStorage.setItem('logic-sim-conflicting-draft-v2:' + JSON.stringify([workspaceId, id, revision]), JSON.stringify(draft));
    }
  `, recoveries);
  await driver.get(`${url}editor.html?example=half-adder`);
  await driver.wait(async () => (await namedOutputs(driver)).Sum === "0", 5000);
  for (const { base: { name } } of recoveries) {
    await openListedDraft(driver, name);
    await driver.wait(until.elementLocated(By.css(`[data-component="${name}"]`)), 5000);
  }
  await driver.get(`${url}editor.html`);
  await driver.wait(until.elementLocated(By.css('[data-component="OriginalA"], [data-component="OriginalB"]')), 5000);
  assert.deepEqual(await namedOutputs(driver), {});
});

test("Firefox reviews an older recovery draft and saves it only as a new circuit", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-legacy-recovery-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const original = {
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: { components: [{ id: "A", type: "INPUT", initial: 0 }], wires: [] },
    positions: { A: { x: 120, y: 120 } },
  };
  await writeFile(join(workspace, "input.json"), JSON.stringify(original));
  const companion = await launchCompanion(t, workspace);
  const { driver, find, findAll, click, value } = await openEditor(t);
  const legacy = {
    base: { name: "input", id: original.id, revision: original.revision },
    netlist: { components: [{ id: "A", type: "INPUT", initial: 1 }], wires: [] },
    positions: { A: { x: 120, y: 240 } },
  };
  await driver.executeScript("sessionStorage.setItem('logic-sim-conflicting-draft-v1', arguments[0])", JSON.stringify(legacy));
  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css('[data-component="A"]')), 5000);
  assert.equal(await value("A"), "1");
  await showWorkspace(driver);
  assert.match(await (await find("#workspace-error")).getText(), /original workspace.*could not be verified/);
  assert.equal((await findAll("#workspace-save")).length, 0);

  await (await find("#pairing-code")).sendKeys(companion.code);
  await click("#workspace-connect");
  await (await driver.wait(until.elementLocated(By.id("circuit-name")), 5000)).sendKeys("recovered-input");
  assert.equal((await driver.findElements(By.xpath('//button[text()="Open latest saved revision"]'))).length, 0);
  assert.equal(await (await find("#workspace-save")).getText(), "Save draft as new circuit");
  await click("#workspace-save");
  const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  assert.equal(await status.getText(), "Saved recovered-input.");
  const saved = JSON.parse(await readFile(join(workspace, "recovered-input.json"), "utf8"));
  assert.notEqual(saved.id, original.id);
  assert.deepEqual(saved.netlist, legacy.netlist);
  assert.deepEqual(saved.positions, legacy.positions);
  assert.deepEqual(JSON.parse(await readFile(join(workspace, "input.json"), "utf8")), original);
  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  assert.equal((await findAll('[data-component="A"]')).length, 0);
});

test("New protects active and inactive untitled drafts and discards only the chosen untitled slot", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, click, place, save, reopen } = await openSharedEditor(t);
  await place("INPUT", "SavedInput", 120, 120);
  const saved = await save("saved");
  await circuitAction(driver, "New circuit");
  await driver.wait(async () => (await findAll('[data-component="SavedInput"]')).length === 0, 3000);
  await place("OUTPUT", "KeepMe", 240, 240);
  await circuitAction(driver, "New circuit");
  const guard = await find("#new-circuit-dialog");
  assert.ok(await guard.isDisplayed(), "active untitled draft requires an explicit choice");
  const expectQuestion = async () => {
    assert.equal(await guard.getAccessibleName(), "Replace your untitled circuit?");
    assert.deepEqual(await Promise.all((await guard.findElements(By.css("button"))).map((button) => button.getText())),
      ["Cancel", "Save first", "Replace"]);
    assert.equal(await (await driver.switchTo().activeElement()).getText(), "Cancel", "Enter alone replaces nothing");
  };
  await expectQuestion();
  assert.deepEqual(await driver.executeScript(`${contrastScript}
    // Paints each button over the dialog, so a transparent or translucent one reads as the surface it shows.
    const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    const painted = (...layers) => {
      for (const layer of layers) { context.fillStyle = layer; context.fillRect(0, 0, 1, 1); }
      return "rgb(" + [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).join(", ") + ")";
    };
    const surface = getComputedStyle(arguments[0]).backgroundColor;
    return [...arguments[0].querySelectorAll("button")]
      .filter((button) => contrast(painted(surface, getComputedStyle(button).backgroundColor), painted(surface)) >= 3)
      .map((button) => button.textContent.trim());
  `, guard), ["Save first"], "keeping the work is the choice that stands out");
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Cancel"]')).click();
  assert.ok(await (await find('[data-component="KeepMe"]')).isDisplayed());
  await reopen(saved.id);
  await place("OUTPUT", "NamedDirty", 360, 240);
  await circuitAction(driver, "New circuit");
  assert.ok(await guard.isDisplayed(), "inactive untitled draft also requires a choice");
  await expectQuestion();
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Save first"]')).click();
  await driver.wait(until.elementIsVisible(await find("#circuit-name")), 3000);
  await click("#workspace-close");
  assert.ok(await (await find('[data-component="KeepMe"]')).isDisplayed(), "save choice activates the untitled draft without losing it");
  await reopen(saved.id);
  assert.ok(await (await find('[data-component="NamedDirty"]')).isDisplayed(), "named dirty draft survives visiting the untitled save");
  await circuitAction(driver, "New circuit");
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Replace"]')).click();
  await driver.wait(async () => (await findAll('[data-component]')).length === 0, 3000);
  await expectIdentity(find, "Untitled circuit", "Unsaved draft");
  await reopen(saved.id);
  assert.ok(await (await find('[data-component="NamedDirty"]')).isDisplayed(), "discard affects only the untitled slot");
  assert.equal((await findAll('[data-component="KeepMe"]')).length, 0);
});

test("New settles an in-progress component name before guarding the untitled draft", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type, place } = await openEditor(t);
  await place("INPUT", "A", 120, 120);
  await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
  await driver.actions().sendKeys(Key.ENTER, Key.F2).perform();
  await driver.wait(until.elementIsVisible(await find("#component-id")), 3000);
  await driver.actions().sendKeys("Renamed").perform();
  await click('header button[aria-label="New circuit"]');
  await driver.wait(until.elementIsVisible(await find("#new-circuit-dialog")), 3000);
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Cancel"]')).click();
  assert.equal((await findAll('[data-component="A"]')).length, 0);
  assert.ok(await (await find('[data-component="Renamed"]')).isDisplayed());
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
});

const warnsBeforeLeaving = (driver) =>
  driver.executeScript("return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))");

/**
 * The messages on screen that say everything asked for, in any words. Text kept for screen readers does not count.
 */
const messagesAbout = (driver, ...patterns) => driver.executeScript(`
  const patterns = arguments[0].map((source) => new RegExp(source, "i"));
  return [...document.body.querySelectorAll("*")].filter((element) => {
    const { width, height } = element.getBoundingClientRect();
    return width > 1 && height > 1 && element.checkVisibility({ visibilityProperty: true })
      && [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim())
      && patterns.every((pattern) => pattern.test(element.textContent));
  }).map((element) => element.textContent.trim());
`, patterns.map(({ source }) => source));
const expectMessage = (driver, patterns, message) =>
  driver.wait(async () => (await messagesAbout(driver, ...patterns)).length > 0, 3000, message);
/** A reload would lose the draft. */
const LOST_ON_RELOAD = [/reload/, /draft|changes|work/, /\blos[est]|\bkeep|\bkept|\bstor/];
/** The example was asked for, and a draft opened in its place. */
const DRAFT_NOT_EXAMPLE = [/half adder|example/, /draft|unsaved/];
/** Going back needs the circuit workspace. */
const NEEDS_WORKSPACE = [/workspace|\bpair|connect/, /draft|revision|discard|changes/];

/** Discards the open draft from the title menu and confirms it. */
async function discardOpen(driver) {
  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Discard draft");
}

test("Firefox brings an untitled draft back after a reload with its parts, wires and layout and a fresh run", { timeout: 60_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, click, place, drawWire, value } = editor;
  await place("INPUT", "Left", 120, 160);
  await place("INPUT", "Right", 120, 330);
  await place("AND", "Both", 380, 245);
  await place("OUTPUT", "Result", 640, 245);
  await drawWire("Left", "Both", "a");
  await drawWire("Right", "Both", "b");
  await drawWire("Both", "Result", "in");
  await nudge(editor, "Result", Key.ARROW_UP);
  for (const id of ["Left", "Right"]) await click(`[data-component="${id}"] .switch-track`);
  await driver.wait(async () => await value("Result") === "1", 3000);
  const drawn = await drawnCircuit(driver);
  assert.equal(drawn.wires.length, 3);
  assert.equal(await warnsBeforeLeaving(driver), true, "closing the tab would still lose the draft");

  await reloadEditor(driver);
  assert.deepEqual(await drawnCircuit(driver), drawn, "the same parts, wires and layout are back");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.equal(await warnsBeforeLeaving(driver), true, "the browser still warns before leaving");
  assert.deepEqual(await Promise.all(["Left", "Right", "Result"].map(value)), ["0", "0", "0"], "the simulation starts fresh");
  assert.deepEqual(await partsOutsideCanvas(driver), []);
  assert.equal(await (await find('header button[aria-label="Undo"]')).isEnabled(), false, "the edit history is not kept");
  for (const id of ["Left", "Right"]) await click(`[data-component="${id}"] .switch-track`);
  await driver.wait(async () => await value("Result") === "1", 3000, "the circuit that came back simulates");

  // An edit made and undone since the reload still leaves the work from before it unsaved.
  await nudge(editor, "Both");
  await undoEdit(driver);
  await driver.wait(async () => await placeOf(find, "Both") === drawn.parts.Both, 3000);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  await reloadEditor(driver);
  assert.deepEqual(await drawnCircuit(driver), drawn, "the draft is still there after a second reload");
});

test("Firefox brings back the name typed for a first save, but titles the circuit by it only once saved", { timeout: 60_000 }, async (t) => {
  const taken = smallCircuit("taken");
  const workspace = await writeDenseWorkspace(t, { taken });
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, place, chord, type } = await openEditor(t);
  await place("INPUT", "A", 120, 120);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  await (await driver.wait(until.elementLocated(By.id("circuit-name")), 5000)).sendKeys("taken");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  await click("#workspace-close");
  const drawn = await drawnCircuit(driver);

  await reloadEditor(driver);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.deepEqual(await drawnCircuit(driver), drawn);
  await chord("s", Key.CONTROL);
  await expectFocusOn(driver, "pairing-code", "Save asks for the pairing code");
  await type(code, Key.ENTER);
  await expectNameFocus(driver, "then for the name");
  const name = await find("#circuit-name");
  assert.equal(await name.getAttribute("value"), "taken");
  await type(Key.ENTER);
  await expectReportUnder(driver, "#circuit-name", /already in use/);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.equal(await name.getAttribute("value"), "taken", "the refused name stays in its field");
  assert.deepEqual(JSON.parse(await readFile(join(workspace, "taken.json"), "utf8")), taken);
  await name.clear();
  await name.sendKeys("My switch");
  await click("#workspace-save");
  await driver.wait(async () => await (await find('header [role="status"]')).getAttribute("textContent") === "Saved", 5000);
  await expectIdentity(find, "My switch", "Saved");
  const saved = JSON.parse(await readFile(join(workspace, "My switch.json"), "utf8"));
  assert.deepEqual(saved.positions, { A: pointIn(drawn.parts.A) });

  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0, "a saved draft is no longer stored");
  assert.deepEqual(await listedDrafts(driver), []);
});

test("Firefox saves a draft that came back into the circuit it started from", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, type, code, reopen, readCircuit, first, second } = editor;
  await reopen(first.id);
  const moved = await nudge(editor, "firstIn");

  await reloadEditor(driver);
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), moved);
  assert.deepEqual(await readCircuit("first"), first, "nothing is written before the author saves");
  await circuitAction(driver, "Save circuit");
  await expectFocusOn(driver, "pairing-code", "Save asks for the pairing code");
  await type(code, Key.ENTER);
  await expectFocusOn(driver, "workspace-save", "the circuit has a name, so only Save is left to press");
  assert.equal(await (await find("#workspace-save")).getText(), "Save changes");
  await type(Key.ENTER);
  await driver.wait(async () => (await readCircuit("first")).revision !== first.revision, 5000);
  const saved = await readCircuit("first");
  assert.equal(saved.id, first.id);
  assert.deepEqual(saved.netlist, first.netlist);
  assert.deepEqual(saved.positions, { ...first.positions, firstIn: pointIn(moved) });
  assert.deepEqual(await readCircuit("second"), second);
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 3000, "the save closes the dialog");
  await expectIdentity(find, "first", "Saved");
  await expectFocusInDrawing(driver);

  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0, "a saved draft is no longer stored");
  assert.deepEqual(await listedDrafts(driver), []);
});

test("Firefox reports a save conflict for a draft that came back after its circuit changed through MCP", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, connect, client, reopen, readCircuit, first } = editor;
  await reopen(first.id);
  const moved = await nudge(editor, "firstIn");
  await reloadEditor(driver);
  const change = await client.callTool({ name: "replace_wire_driver", arguments: {
    id: first.id, base_revision: first.revision, from: { component: "firstSpare", pin: "out" }, to: { component: "firstOut", pin: "in" },
  } });
  assert.ok(!change.isError, JSON.stringify(change));
  const winner = await readCircuit("first");
  assert.notEqual(winner.revision, first.revision);

  await connect();
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), moved, "pairing keeps the draft");
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  await click("#workspace-save");
  assert.match(await (await driver.wait(until.elementLocated(By.id("workspace-error")), 5000)).getText(), /Save conflict/);
  assert.deepEqual(await readCircuit("first"), winner, "the change made through MCP stays");
  await closeWorkspace(driver);

  await reloadEditor(driver);
  await expectIdentity(find, "first", "Save conflict");
  assert.equal(await placeOf(find, "firstIn"), moved);
  assert.deepEqual(await listedDrafts(driver), [], "the draft comes back once, as a conflict");
  await connect();
  await showWorkspace(driver);
  await (await find("#circuit-name")).sendKeys("first of mine");
  await click("#workspace-save");
  await driver.wait(until.elementTextContains(await driver.wait(until.elementLocated(By.id("workspace-status")), 5000), "Saved first of mine"), 5000);
  await closeWorkspace(driver);
  assert.deepEqual(await readCircuit("first"), winner);
  const mine = await readCircuit("first of mine");
  assert.deepEqual(mine.netlist, first.netlist);
  assert.deepEqual(mine.positions.firstIn, pointIn(moved));
  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0, "saving the conflict under a new name removes it");
});

test("Firefox never lets a draft that came back follow a matching ID into a copied workspace", { timeout: 90_000 }, async (t) => {
  const circuit = smallCircuit("first");
  const workspace = await writeDenseWorkspace(t, { first: circuit });
  const copy = await writeDenseWorkspace(t, { first: circuit });
  let companion = await launchCompanion(t, workspace);
  const editor = await openEditor(t);
  const { driver, find, findAll, click, place } = editor;
  const serve = async (directory) => {
    await companion.stop();
    companion = await launchCompanion(t, directory);
  };
  const pair = async () => {
    await showWorkspace(driver);
    await (await find("#pairing-code")).sendKeys(companion.code);
    await click("#workspace-connect");
  };
  const expectUntouched = async () => {
    for (const directory of [workspace, copy]) assert.deepEqual(JSON.parse(await readFile(join(directory, "first.json"), "utf8")), circuit);
  };
  const expectQuestion = async (answer) => {
    const keep = await workspaceButton(driver, "Keep draft");
    const discard = await workspaceButton(driver, "Discard and switch");
    assert.equal((await findAll("#workspace-save")).length, 0, "a draft cannot be saved into the other workspace");
    await (answer === "Keep draft" ? keep : discard).click();
  };

  await pair();
  await closeWorkspace(driver);
  await openSaved(driver, circuit.id);
  const moved = await nudge(editor, "firstIn");
  await reloadEditor(driver);
  await serve(copy);
  await pair();
  await expectQuestion("Keep draft");
  await closeWorkspace(driver);
  assert.equal(await placeOf(find, "firstIn"), moved);
  await expectUntouched();
  await reloadEditor(driver);
  assert.equal(await placeOf(find, "firstIn"), moved, "a kept draft survives another reload");
  await expectIdentity(find, "first", "Unsaved changes");

  await pair();
  await expectQuestion("Discard and switch");
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  await expectUntouched();
  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0, "discarding to switch workspaces removes the stored draft");
  assert.deepEqual(await listedDrafts(driver), []);

  // An untitled draft belongs to the workspace it was started in too.
  await pair();
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  await place("INPUT", "Mine", 120, 120);
  await reloadEditor(driver);
  await serve(workspace);
  await pair();
  await expectQuestion("Keep draft");
  await closeWorkspace(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  await expectUntouched();
});

test("Firefox brings every unsaved draft back and opens the one that was open", { timeout: 90_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, place, reopen, connect, save, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  const mine = await placeOf(find, "Mine");
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await reopen(second.id);
  const movedSecond = await nudge(editor, "secondOut", Key.ARROW_RIGHT);

  await reloadEditor(driver);
  await expectIdentity(find, "second", "Unsaved changes");
  assert.equal(await placeOf(find, "secondOut"), movedSecond);
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit", "first"]);
  await openListedDraft(driver, "first");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), movedFirst);
  await openListedDraft(driver, "Untitled circuit");
  assert.equal(await placeOf(find, "Mine"), mine);

  // The author only looked at the untitled draft, and it is the open one now.
  await reloadEditor(driver);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  assert.deepEqual(await listedDrafts(driver), ["first", "second"]);

  await connect();
  assert.deepEqual(await listedDrafts(driver), ["first", "second"], "pairing keeps the drafts on their saved circuits' rows");
  await reopen(second.id);
  assert.equal(await placeOf(find, "secondOut"), movedSecond);
  const saved = await save("second", { updating: true });
  assert.equal(saved.id, second.id);
  assert.deepEqual(saved.positions.secondOut, pointIn(movedSecond));
  await openListedDraft(driver, "first");
  assert.equal(await placeOf(find, "firstIn"), movedFirst, "saving one draft leaves the others");
  await reloadEditor(driver);
  await expectIdentity(find, "first", "Unsaved changes");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"], "only the saved draft is gone");
});

test("Firefox brings a linked circuit and its opened subcircuit back and simulates both before pairing", { timeout: 90_000 }, async (t) => {
  const editor = await openSharedEditor(t, new URL("../../examples/4-bit-cpu/", import.meta.url), { largeSheet: true, library: false });
  const { driver, find, findAll, click, type, reopen, connect, save, setValue, value, readCircuit } = editor;
  const cpu = await readCircuit("4-bit CPU");
  const alu = await readCircuit("4-bit ALU");
  const outputs = (expected, message) => driver.wait(async () => {
    const shown = await namedOutputs(driver);
    return Object.entries(expected).every(([id, signal]) => shown[id] === signal);
  }, 5000, message);
  await reopen(cpu.id);
  const movedClock = await nudge(editor, "Clock");
  await click('[data-component="ALU"] .component-handle');
  await type("o");
  await driver.wait(async () => await (await find("header h1")).getAttribute("textContent") === "4-bit ALU", 5000);
  const movedInput = await nudge(editor, "A");
  await outputs({ Result: "1110" }, "the ALU receives the instruction operand from the CPU");
  const add = async (message) => {
    await setValue("A", "Value", "0111");
    await setValue("B", "Value", "0001");
    for (let press = 0; press < 2 && await value("Select") !== "0"; press++) await click('[data-component="Select"] .switch-track');
    await outputs({ Result: "1000" }, message);
  };
  await add("the ALU adds before the reload");

  await reloadEditor(driver);
  await expectIdentity(find, "4-bit ALU", "Unsaved changes");
  assert.equal(await placeOf(find, "A"), movedInput);
  assert.equal((await findAll("#subcircuit-back")).length, 0, "the path of parent circuits is not kept");
  await outputs({ Result: "XXXX" }, "reloading without a placement starts from saved input defaults");
  await add("the ALU still adds with its linked adder, before pairing");
  await openListedDraft(driver, "4-bit CPU");
  assert.equal(await placeOf(find, "Clock"), movedClock);
  await outputs({ Accumulator: "0000", PC: "00", Halted: "0" }, "the CPU starts fresh");
  await click("#step-clock");
  await outputs({ Accumulator: "1110", PC: "01", Halted: "0" }, "the CPU steps with its linked circuits, before pairing");
  assert.equal(await value("Clock"), "1");

  await connect();
  await reopen(alu.id);
  assert.equal(await placeOf(find, "A"), movedInput);
  const saved = await save("4-bit ALU", { updating: true });
  assert.equal(saved.id, alu.id);
  assert.deepEqual(saved.netlist, alu.netlist);
  assert.deepEqual(saved.positions, { ...alu.positions, A: pointIn(movedInput) });
  assert.deepEqual(await readCircuit("4-bit CPU"), cpu);
  await reopen(cpu.id);
  await expectIdentity(find, "4-bit CPU", "Unsaved changes");
  assert.equal(await placeOf(find, "Clock"), movedClock, "saving the subcircuit leaves the parent's draft");
});

test("Firefox stops storing a draft once it is undone, emptied, replaced or saved", { timeout: 90_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, type, place, reopen, connect, save, first, second } = editor;
  const expectNothingKept = async (reason) => {
    await reloadEditor(driver);
    assert.equal((await findAll("[data-component]")).length, 0, reason);
    await expectIdentity(find, "Untitled circuit", "Unsaved draft");
    assert.deepEqual(await listedDrafts(driver), [], reason);
  };
  await place("INPUT", "Mine", 120, 120);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"], "an untitled draft with a part is stored");
  await driver.executeScript("arguments[0].focus()", await find('[data-component="Mine"] .component-handle'));
  await type(Key.ENTER, Key.DELETE);
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await expectNothingKept("an untitled draft with no parts is not stored");
  await place("INPUT", "Undone", 120, 120);
  await undoEdit(driver);
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await expectNothingKept("undoing every change leaves nothing to store");
  await place("INPUT", "Replaced", 120, 120);
  await circuitAction(driver, "New circuit");
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Replace"]')).click();
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await expectNothingKept("New circuit's discard removes the stored draft");

  await connect();
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await circuitAction(driver, "New circuit");
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await place("INPUT", "Aside", 120, 120);
  await openListedDraft(driver, "first");
  await circuitAction(driver, "New circuit");
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Replace"]')).click();
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await reloadEditor(driver);
  assert.equal(await placeOf(find, "firstIn"), movedFirst);
  assert.deepEqual(await listedDrafts(driver), [], "New circuit's discard also removes an untitled draft that is not open");
  await connect();
  await reopen(second.id);
  const original = await placeOf(find, "secondIn");
  await nudge(editor, "secondIn");
  await undoEdit(driver);
  await driver.wait(async () => await placeOf(find, "secondIn") === original, 3000);
  await expectIdentity(find, "second", "Saved");
  await openListedDraft(driver, "first");
  await reloadEditor(driver);
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), movedFirst);
  assert.deepEqual(await listedDrafts(driver), [], "a circuit undone to its saved revision is not a draft");
  await connect();
  await save("first", { updating: true });
  await expectNothingKept("a saved draft is no longer stored");

  // Undoing past a save makes the older arrangement the unsaved one.
  await connect();
  await reopen(second.id);
  const savedPlace = await nudge(editor, "secondIn");
  await save("second", { updating: true });
  await undoEdit(driver);
  await driver.wait(async () => await placeOf(find, "secondIn") === original, 3000);
  await expectIdentity(find, "second", "Unsaved changes");
  await reloadEditor(driver);
  await expectIdentity(find, "second", "Unsaved changes");
  assert.equal(await placeOf(find, "secondIn"), original, "undoing past a save makes the older place the unsaved one");
  assert.notEqual(original, savedPlace);
});

test("Firefox stores drafts as the author edits, without waiting for the page to unload", { timeout: 60_000 }, async (t) => {
  // A page that crashes or is killed never runs what it kept for leaving.
  const { driver, find, centerOf, place, drawWire, type } = await openEditor(t, { editorScript: `
    for (const event of ["beforeunload", "pagehide", "unload", "visibilitychange", "freeze"]) {
      window.addEventListener(event, (leaving) => leaving.stopImmediatePropagation(), true);
    }
  ` });
  const expectKept = async (edit) => {
    await settle();
    const drawn = await drawnCircuit(driver);
    await reloadEditor(driver);
    assert.deepEqual(await drawnCircuit(driver), drawn, `${edit} is stored soon after it is made`);
  };
  await place("INPUT", "Source", 120, 160);
  await place("OUTPUT", "Sink", 420, 160);
  await expectKept("placing a part");
  await drawWire("Source", "Sink", "in");
  await expectKept("wiring");
  assert.equal((await drawnWires(driver)).length, 1);
  const { x, y } = await centerOf(await find('[data-component="Sink"] .component-handle'));
  const before = await placeOf(find, "Sink");
  await driver.actions().move({ x: Math.round(x), y: Math.round(y) }).press()
    .move({ x: Math.round(x) + 60, y: Math.round(y) + 40 }).release().perform();
  assert.notEqual(await placeOf(find, "Sink"), before);
  await expectKept("dragging a part");
  await driver.actions().doubleClick(await find('[data-component="Sink"] .component-handle')).perform();
  await type("Lamp", Key.ENTER);
  await driver.wait(until.elementLocated(By.css('[data-component="Lamp"]')), 3000);
  await expectKept("renaming a part");
  assert.deepEqual(await drawnParts(driver), ["Source", "Lamp"]);
});

test("Firefox brings an edited half-adder example back and starts an untouched one fresh", { timeout: 60_000 }, async (t) => {
  const editor = await openEditor(t, { example: true });
  const { driver, find, click, type, value } = editor;
  const fresh = await drawnCircuit(driver);
  await click('[data-component="A"] .switch-track');
  await driver.wait(async () => await value("Sum") === "1", 3000);
  await reloadEditor(driver);
  assert.deepEqual(await drawnCircuit(driver), fresh);
  assert.equal(await value("Sum"), "0");
  await expectIdentity(find, "Half adder", "Unsaved draft");

  const moved = await nudge(editor, "XOR");
  await focusWire(driver, await find(wireElement("Carry", "in")));
  await type(Key.ENTER, Key.DELETE);
  await driver.wait(async () => (await drawnWires(driver)).length === 5, 3000);
  const edited = await drawnCircuit(driver);
  await reloadEditor(driver);
  assert.match(await driver.getCurrentUrl(), /example=half-adder/);
  assert.deepEqual(await drawnCircuit(driver), edited, "the edits are back, though the address still asks for the example");
  assert.equal(await placeOf(find, "XOR"), moved);
  await expectIdentity(find, "Half adder", "Unsaved changes");
});

test("Firefox opens a stored untitled draft from the example link and says why", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, place, type } = await openEditor(t);
  const home = new URL("./", await driver.getCurrentUrl()).href;
  await place("INPUT", "Mine", 120, 120);
  const mine = await placeOf(find, "Mine");
  assert.deepEqual(await messagesAbout(driver, ...DRAFT_NOT_EXAMPLE), []);
  const followExample = async () => {
    await driver.get(home);
    await (await driver.wait(until.elementLocated(By.linkText("Try a half adder")), 5000)).click();
    await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  };
  await followExample();
  assert.deepEqual(await drawnParts(driver), ["Mine"], "the author's draft opens, not the example");
  assert.equal(await placeOf(find, "Mine"), mine);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  await expectMessage(driver, DRAFT_NOT_EXAMPLE, "the editor says why the example did not open");

  // Without unsaved work in the untitled draft, the same link opens the example.
  await driver.executeScript("arguments[0].focus()", await find('[data-component="Mine"] .component-handle'));
  await type(Key.ENTER, Key.DELETE);
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await followExample();
  assert.equal((await findAll("[data-component]")).length, 6);
  await expectIdentity(find, "Half adder", "Unsaved draft");
  assert.deepEqual(await messagesAbout(driver, ...DRAFT_NOT_EXAMPLE), []);
});

test("Firefox opens a fresh example beside drafts of saved circuits", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, reopen, value, first } = editor;
  const example = new URL("?example=half-adder", await driver.getCurrentUrl()).href;
  await reopen(first.id);
  const moved = await nudge(editor, "firstIn");
  await driver.get(example);
  await driver.wait(until.elementLocated(By.css('[data-component="Carry"]')), 5000);
  await expectIdentity(find, "Half adder", "Unsaved draft");
  assert.equal(await value("Sum"), "0");
  assert.deepEqual(await listedDrafts(driver), ["first"]);
  const movedGate = await nudge(editor, "XOR");
  await reloadEditor(driver);
  await expectIdentity(find, "Half adder", "Unsaved changes");
  assert.equal(await placeOf(find, "XOR"), movedGate);
  await openListedDraft(driver, "first");
  assert.equal(await placeOf(find, "firstIn"), moved);
  assert.equal((await findAll("[data-component]")).length, 3);
});

test("Firefox brings back conflicts stored by an older editor beside ordinary drafts", { timeout: 60_000 }, async (t) => {
  const { driver, find, place } = await openEditor(t);
  await place("INPUT", "Mine", 120, 120);
  const stored = (name, workspaceId) => ({
    base: { name, id: randomUUID(), revision: randomUUID(), ...(workspaceId && { workspaceId }) },
    netlist: { components: [{ id: `${name}Part`, type: "INPUT", initial: 1 }], wires: [] },
    positions: { [`${name}Part`]: { x: 120, y: 120 } },
  });
  await driver.executeScript(`
    const [older, conflict] = arguments;
    const { workspaceId, id, revision } = conflict.base;
    sessionStorage.setItem("logic-sim-conflicting-draft-v1", JSON.stringify(older));
    sessionStorage.setItem("logic-sim-conflicting-draft-v2:" + JSON.stringify([workspaceId, id, revision]), JSON.stringify(conflict));
  `, stored("Older"), stored("Recent", randomUUID()));

  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"], "the open draft opens again");
  const conflicts = ["Older, save conflict", "Recent, save conflict"];
  assert.deepEqual(await listedDrafts(driver), conflicts);
  for (const name of ["Older", "Recent"]) {
    await openListedDraft(driver, name);
    assert.deepEqual(await drawnParts(driver), [`${name}Part`]);
    await expectIdentity(find, name, "Save conflict");
  }
  await openListedDraft(driver, "Untitled circuit");
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  assert.deepEqual(await listedDrafts(driver), conflicts, "conflicts stay conflicts after another reload");
  await discardListed(driver, "Recent");
  await reloadEditor(driver);
  assert.deepEqual(await listedDrafts(driver), ["Older, save conflict"], "a discarded conflict stays gone");
  assert.deepEqual(await drawnParts(driver), ["Mine"]);

  // With no known workspace there is no saved revision to go back to, so discarding it while open leads to the untitled draft.
  await openListedDraft(driver, "Older");
  await discardOpen(driver);
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 3000);
  assert.deepEqual(await listedDrafts(driver), []);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  assert.deepEqual(await listedDrafts(driver), []);
});

test("Firefox starts and brings a good draft back beside damaged ones", { timeout: 60_000 }, async (t) => {
  const { driver, find, place } = await openEditor(t);
  await place("INPUT", "Mine", 120, 120);
  const base = { name: "Broken", id: randomUUID(), revision: randomUUID(), workspaceId: randomUUID() };
  const part = { id: "Part", type: "INPUT", initial: 0 };
  const positions = { Part: { x: 120, y: 120 } };
  const damaged = [
    "{", "null", "42", "[]", '{"base":null}',
    JSON.stringify({ base, netlist: { components: "none", wires: [] }, positions }),
    JSON.stringify({ base, netlist: { components: [part] }, positions }),
    JSON.stringify({ base, netlist: { components: [part], wires: [] }, positions: {} }),
    JSON.stringify({ base, netlist: { components: [part], wires: [{ from: null }] }, positions }),
    JSON.stringify({ base, netlist: { components: [{ ...part, type: "TELEPORT" }], wires: [] }, positions }),
    JSON.stringify({ base, netlist: { components: [{ id: "Part", type: "SUBCIRCUIT", circuitId: randomUUID() }], wires: [] }, positions, definitions: 7 }),
  ];
  for (const entry of damaged) {
    await driver.executeScript(`
      const [{ workspaceId, id, revision }, entry] = arguments;
      sessionStorage.setItem("logic-sim-conflicting-draft-v2:" + JSON.stringify([workspaceId, id, revision]), entry);
    `, base, entry);
    await reloadEditor(driver);
    assert.deepEqual(await drawnParts(driver), ["Mine"], `the good draft is back beside ${entry}`);
    // A damaged draft may still be offered. Opening it must leave the good one within reach.
    for (const label of await listedDrafts(driver)) {
      await inSavedLibrary(driver, async () => {
        await driver.findElement(By.css(`#library-saved button[title="Open ${label.split(",")[0]}"]`)).click();
        await settle();
      });
      if (!(await drawnParts(driver)).includes("Mine")) await openListedDraft(driver, "Untitled circuit");
      assert.deepEqual(await drawnParts(driver), ["Mine"]);
    }
  }
  await place("OUTPUT", "Next", 420, 120);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
});

test("Firefox keeps the other drafts when one that was stored can no longer be opened", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, place, reopen, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  await reopen(first.id);
  const moved = await nudge(editor, "firstIn");
  await reopen(second.id);
  await nudge(editor, "secondIn");
  const damaged = await driver.executeScript(`
    const damage = { secondIn: (value) => value.replaceAll("INPUT", "TELEPORT"), Mine: (value) => value.slice(0, value.length / 2) };
    const damaged = [];
    for (const [key, value] of Object.entries(sessionStorage)) {
      for (const [part, change] of Object.entries(damage)) {
        if (!value.includes(part)) continue;
        sessionStorage.setItem(key, change(value));
        damaged.push(part);
      }
    }
    return damaged;
  `);
  assert.deepEqual([...new Set(damaged)].sort(), ["Mine", "secondIn"], "both drafts were stored");
  await reloadEditor(driver);
  if (!(await drawnParts(driver)).includes("firstIn")) await openListedDraft(driver, "first");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), moved);
  await nudge(editor, "firstOut");
});

test("Firefox says a reload would lose a draft the tab has no room for, until it can store it", { timeout: 60_000 }, async (t) => {
  const { driver, click, place, value } = await openEditor(t);
  await place("INPUT", "One", 120, 120);
  await settle();
  assert.deepEqual(await messagesAbout(driver, ...LOST_ON_RELOAD), []);
  await driver.executeScript(`
    window.storeItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
  `);
  await place("INPUT", "Two", 120, 240);
  await expectMessage(driver, LOST_ON_RELOAD, "the author is told that a reload would lose the draft");
  await place("INPUT", "Three", 120, 360);
  await click('[data-component="Three"] .switch-track');
  assert.equal(await value("Three"), "1", "editing goes on");
  assert.notDeepEqual(await messagesAbout(driver, ...LOST_ON_RELOAD), [], "the message stays while storing fails");
  await driver.executeScript("Storage.prototype.setItem = window.storeItem");
  await place("OUTPUT", "Four", 420, 120);
  await driver.wait(async () => (await messagesAbout(driver, ...LOST_ON_RELOAD)).length === 0, 3000, "the message goes away once storing works");
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["One", "Two", "Three", "Four"]);
});

test("Firefox edits with session storage turned off and says a reload would lose the draft", { timeout: 60_000 }, async (t) => {
  const { driver, find, place, drawWire } = await openEditor(t, { editorScript: `
    Object.defineProperty(window, "sessionStorage", { get() { throw new DOMException("The operation is insecure.", "SecurityError"); } });
  ` });
  await place("INPUT", "Source", 120, 160);
  await expectMessage(driver, LOST_ON_RELOAD, "the author is told that a reload would lose the draft");
  await place("OUTPUT", "Sink", 420, 160);
  await drawWire("Source", "Sink", "in");
  assert.equal((await drawnWires(driver)).length, 1, "editing goes on");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.equal(await warnsBeforeLeaving(driver), true);
});

test("Firefox lists unsaved drafts in the Saved circuits tab before and after pairing", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, place, reopen, connect, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#circuit-name")), 3000);
  await (await find("#circuit-name")).sendKeys("Not saved yet");
  await closeWorkspace(driver);
  await reopen(first.id);
  await nudge(editor, "firstIn");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"], "a name typed for a first save does not name the draft yet");
  await reloadEditor(driver);
  const rows = (name) => driver.findElements(By.xpath(`//div[@id="library-saved"]//button[contains(normalize-space(.), "${name}")]`));
  const openFromLibrary = async (name, part) => {
    const [row, ...others] = await rows(name);
    assert.ok(row, `the library lists ${name}`);
    assert.equal(others.length, 0, `${name} is listed once`);
    assert.ok(await row.isDisplayed());
    await row.click();
    await driver.wait(until.elementLocated(By.css(`[data-component="${part}"]`)), 5000, `${name} opens`);
  };
  await openSavedLibrary(driver);
  assert.equal((await rows("Connect")).length, 1, "the library still offers to connect");
  await openFromLibrary("Untitled circuit", "Mine");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.equal((await rows("first")).length, 1, "before pairing, a saved circuit's draft has no other row");

  await connect();
  await openSavedLibrary(driver);
  const saved = await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${first.id}"]`)), 5000);
  assert.match(await saved.getText(), /Unsaved/, "a saved circuit with unsaved changes keeps its mark");
  assert.doesNotMatch(await (await find(`[data-saved-circuit="${second.id}"]`)).getText(), /Unsaved/);
  assert.equal((await rows("first")).length, 1, "it is listed once");
  await reopen(second.id);
  await openSavedLibrary(driver);
  await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${first.id}"]`)), 5000);
  await openFromLibrary("Untitled circuit", "Mine");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
});

test("Firefox discards an untitled draft from the title menu only after asking", { timeout: 60_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, place, type } = editor;
  const offersDiscard = async () => {
    await openCircuitMenu(driver);
    const items = await Promise.all((await findAll("#circuit-menu :is(button, a)")).map((item) => item.getText()));
    await type(Key.ESCAPE);
    return items.includes("Discard draft");
  };
  assert.equal(await offersDiscard(), false, "there is nothing to discard in a blank circuit");
  await place("INPUT", "Mine", 120, 120);
  assert.equal(await offersDiscard(), true, "a draft with unsaved work can be discarded");
  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Keep draft");
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  await circuitAction(driver, "Discard draft");
  await driver.wait(() => discardIsOpen(driver), 3000);
  await type(Key.ESCAPE);
  await driver.wait(async () => !await discardIsOpen(driver), 3000, "Esc keeps the draft");
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"]);

  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Discard draft");
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000);
  await expectIdentity(find, "Untitled circuit", "Unsaved draft");
  assert.equal(await warnsBeforeLeaving(driver), false, "nothing is left to lose");
  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0, "a discarded draft stays gone");

  // An edited example is an untitled draft too. Without it, its address opens a fresh example again.
  await driver.get(new URL("?example=half-adder", await driver.getCurrentUrl()).href);
  await driver.wait(until.elementLocated(By.css('[data-component="XOR"]')), 5000);
  const original = await placeOf(find, "XOR");
  await nudge(editor, "XOR");
  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Discard draft");
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 3000, "discarding leads to a blank circuit");
  await reloadEditor(driver);
  await driver.wait(until.elementLocated(By.css('[data-component="XOR"]')), 5000);
  assert.equal(await placeOf(find, "XOR"), original);
});

test("Firefox discards a saved circuit's draft back to its saved revision and leaves the other drafts", { timeout: 90_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, place, reopen, readCircuit, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await reopen(second.id);
  const original = await placeOf(find, "secondIn");
  const movedSecond = await nudge(editor, "secondIn");
  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Keep draft");
  assert.equal(await placeOf(find, "secondIn"), movedSecond);
  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Discard draft");
  await driver.wait(async () => await placeOf(find, "secondIn") === original, 5000, "the last saved revision is back");
  await expectIdentity(find, "second", "Saved");
  assert.deepEqual(await readCircuit("second"), second, "discarding writes nothing");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit", "first"]);

  // From the dialog, a draft that is not open goes without disturbing the open circuit.
  await nudge(editor, "secondOut");
  await openListedDraft(driver, "first");
  await discardListed(driver, "second", "Keep draft");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit", "second"]);
  await discardListed(driver, "second");
  assert.equal(await placeOf(find, "firstIn"), movedFirst, "the open draft stays as it was");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"]);
  await reopen(second.id);
  await expectIdentity(find, "second", "Saved");
  assert.equal(await placeOf(find, "secondOut"), `translate(${second.positions.secondOut.x},${second.positions.secondOut.y})`);
  await openListedDraft(driver, "first");
  await reloadEditor(driver);
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), movedFirst);
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"], "discarded drafts stay gone after a reload");
  assert.deepEqual([await readCircuit("first"), await readCircuit("second")], [first, second]);
});

test("Firefox keeps an open saved draft it cannot discard without its workspace, and discards the others", { timeout: 90_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, type, place, reopen, connect, readCircuit, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  await reopen(first.id);
  await nudge(editor, "firstIn");
  await reopen(second.id);
  const moved = await nudge(editor, "secondIn");
  await reloadEditor(driver);

  await circuitAction(driver, "Discard draft");
  await driver.wait(async () => await discardIsOpen(driver) || (await messagesAbout(driver, ...NEEDS_WORKSPACE)).length > 0, 3000);
  const [confirm] = await driver.findElements(By.xpath('//dialog[@id="discard-dialog"]//button[normalize-space(.)="Discard draft"]'));
  if (confirm && await confirm.isDisplayed() && await confirm.isEnabled()) await confirm.click();
  await expectMessage(driver, NEEDS_WORKSPACE, "the editor says that going back needs the workspace");
  if (await driver.executeScript("return document.querySelector('dialog[open]') !== null")) await type(Key.ESCAPE);
  await expectIdentity(find, "second", "Unsaved changes");
  assert.equal(await placeOf(find, "secondIn"), moved, "the draft is kept");

  await discardListed(driver, "first");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"]);
  await discardListed(driver, "Untitled circuit");
  assert.deepEqual(await listedDrafts(driver), []);
  await reloadEditor(driver);
  await expectIdentity(find, "second", "Unsaved changes");
  assert.equal(await placeOf(find, "secondIn"), moved);
  assert.deepEqual(await listedDrafts(driver), [], "discarded drafts stay gone after a reload");
  await connect();
  await reopen(first.id);
  await expectIdentity(find, "first", "Saved");
  assert.equal(await placeOf(find, "firstIn"), `translate(${first.positions.firstIn.x},${first.positions.firstIn.y})`);
  assert.deepEqual([await readCircuit("first"), await readCircuit("second")], [first, second]);
});

test("Firefox discards an opened subcircuit's draft or its parent's without touching the other", { timeout: 90_000 }, async (t) => {
  const editor = await openSharedEditor(t, new URL("../../examples/4-bit-cpu/", import.meta.url), { largeSheet: true, library: false });
  const { driver, find, findAll, reopen, connect, value, click, readCircuit } = editor;
  const { openPlacement, backTo } = circuitNavigation(editor);
  const cpu = await readCircuit("4-bit CPU");
  const alu = await readCircuit("4-bit ALU");
  await reopen(cpu.id);
  const originalClock = await placeOf(find, "Clock");
  const movedClock = await nudge(editor, "Clock");
  await openPlacement("ALU", "4-bit ALU");
  const originalInput = await placeOf(find, "A");
  const movedInput = await nudge(editor, "A");

  // After a reload and pairing, the placement leads to the subcircuit's own draft again, and Back to the parent's.
  await reloadEditor(driver);
  await connect();
  await reopen(cpu.id);
  assert.equal(await placeOf(find, "Clock"), movedClock);
  await openPlacement("ALU", "4-bit ALU");
  assert.equal(await placeOf(find, "A"), movedInput, "the placement opens the draft that came back");
  await expectIdentity(find, "4-bit ALU", "Unsaved changes");

  await discardOpen(driver);
  await driver.wait(async () => await placeOf(find, "A") === originalInput, 5000, "the subcircuit goes back to its saved revision");
  await expectIdentity(find, "4-bit ALU", "Saved");
  assert.equal(await (await find("#subcircuit-back")).getAttribute("aria-label"), "Back to 4-bit CPU");
  await backTo("ALU");
  await expectIdentity(find, "4-bit CPU", "Unsaved changes");
  assert.equal(await placeOf(find, "Clock"), movedClock, "the parent's draft is still there");
  await click("#step-clock");
  await driver.wait(async () => await value("Clock") === "1", 3000, "the parent still simulates");

  await openPlacement("ALU", "4-bit ALU");
  const movedAgain = await nudge(editor, "A", Key.ARROW_UP);
  // The Back button alone can't tell us whether the worker still holds the abandoned simulation.
  await driver.executeScript(`
    const post = Worker.prototype.postMessage;
    window.discardCalls = [];
    Worker.prototype.postMessage = function(request, ...args) {
      window.discardCalls.push(request.method);
      return post.call(this, request, ...args);
    };
  `);
  await discardListed(driver, "4-bit CPU");
  await expectIdentity(find, "4-bit ALU", "Unsaved changes");
  assert.equal(await placeOf(find, "A"), movedAgain, "the open subcircuit stays as it was");
  assert.equal((await findAll("#subcircuit-back")).length, 0, "Back cannot bring the discarded draft back");
  const calls = await driver.executeScript("return window.discardCalls");
  assert.ok(calls.includes("clearSuspendedRuns"), "discarding the parent releases its paused run");
  assert.ok(!calls.includes("load"), "the active child is not restarted");
  assert.deepEqual(await listedDrafts(driver), []);
  await reopen(cpu.id);
  await expectIdentity(find, "4-bit CPU", "Saved");
  assert.equal(await placeOf(find, "Clock"), originalClock);
  await reopen(alu.id);
  await reloadEditor(driver);
  await expectIdentity(find, "4-bit ALU", "Unsaved changes");
  assert.equal(await placeOf(find, "A"), movedAgain);
  assert.deepEqual(await listedDrafts(driver), []);
  assert.deepEqual([await readCircuit("4-bit CPU"), await readCircuit("4-bit ALU")], [cpu, alu]);
});

test("Firefox keeps the drafts of circuits deleted from the workspace until they are saved anew or discarded", { timeout: 90_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, place, reopen, connect, readCircuit, workspace, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await reopen(second.id);
  const movedSecond = await nudge(editor, "secondIn");
  await Promise.all(["first", "second"].map((name) => rm(join(workspace, `${name}.json`))));

  await reloadEditor(driver);
  await expectIdentity(find, "second", "Unsaved changes");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit", "first"]);
  await connect();
  await reloadEditor(driver);
  assert.equal(await placeOf(find, "secondIn"), movedSecond, "pairing without the circuit keeps its draft through another reload");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit", "first"]);
  await connect();
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  assert.equal(await (await find("#circuit-name")).getAttribute("value"), "second");
  await click("#workspace-save");
  await driver.wait(until.elementTextContains(await driver.wait(until.elementLocated(By.id("workspace-status")), 5000), "Saved second"), 5000);
  await closeWorkspace(driver);
  const anew = await readCircuit("second");
  assert.notEqual(anew.id, second.id);
  assert.deepEqual(anew.netlist, second.netlist);
  assert.deepEqual(anew.positions.secondIn, pointIn(movedSecond));

  await openListedDraft(driver, "first");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), movedFirst);
  await discardOpen(driver);
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 5000, "the untitled draft opens, since there is no saved revision");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  assert.deepEqual(await listedDrafts(driver), []);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"], "the untitled draft was not dropped");
  assert.deepEqual(await listedDrafts(driver), [], "the discarded draft and the one saved anew stay gone");

  // Without an untitled draft, there is only a blank circuit to go to.
  await connect();
  await reopen(anew.id);
  await nudge(editor, "secondOut");
  await discardListed(driver, "Untitled circuit");
  await rm(join(workspace, "second.json"));
  await reloadEditor(driver);
  await connect();
  await discardOpen(driver);
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 5000, "a blank circuit opens");
  await expectIdentity(find, "Untitled circuit", "Unsaved draft");
  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0);
  assert.deepEqual(await listedDrafts(driver), []);
});

test("Firefox can discard an open draft whose circuit was deleted while the editor was paired", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, reopen, workspace, first } = editor;
  await reopen(first.id);
  await nudge(editor, "firstIn");
  await rm(join(workspace, "first.json"));
  await discardOpen(driver);
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 5000,
    "no saved revision is left to go back to, so a blank circuit opens");
  await expectIdentity(find, "Untitled circuit", "Unsaved draft");
  await reloadEditor(driver);
  assert.equal((await findAll("[data-component]")).length, 0);
  assert.deepEqual(await listedDrafts(driver), []);
});

test("Firefox can discard an open conflict draft whose circuit was deleted", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, reopen, connect, workspace, first } = editor;
  await reopen(first.id);
  await nudge(editor, "firstIn");
  await writeFile(join(workspace, "first.json"), JSON.stringify({ ...first, revision: randomUUID() }));
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  await click("#workspace-save");
  await driver.wait(until.elementLocated(By.id("workspace-error")), 5000);
  await closeWorkspace(driver);
  await expectIdentity(find, "first", "Save conflict");
  await rm(join(workspace, "first.json"));
  await reloadEditor(driver);
  await connect();
  await expectIdentity(find, "first", "Save conflict");
  await discardOpen(driver);
  await driver.wait(async () => (await findAll("[data-component]")).length === 0, 5000,
    "no saved revision is left to go back to, so a blank circuit opens");
  await reloadEditor(driver);
  assert.deepEqual(await listedDrafts(driver), []);
  assert.equal((await findAll("[data-component]")).length, 0);
});

test("Firefox stores a draft the browser refused once there is room, even after another draft was opened", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, reopen, first, second } = editor;
  await reopen(first.id);
  await nudge(editor, "firstIn");
  await driver.executeScript(`
    window.storeItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => { throw new DOMException("The quota has been exceeded.", "QuotaExceededError"); };
  `);
  const movedFirst = await nudge(editor, "firstOut");
  await expectMessage(driver, [...LOST_ON_RELOAD, /first/], "the message names the draft");
  await reopen(second.id);
  await expectMessage(driver, [...LOST_ON_RELOAD, /first/], "the draft that is no longer open would still be lost");
  await driver.executeScript("Storage.prototype.setItem = window.storeItem");
  const movedSecond = await nudge(editor, "secondIn");
  await driver.wait(async () => (await messagesAbout(driver, ...LOST_ON_RELOAD)).length === 0, 3000, "the message goes away once both are stored");
  await reloadEditor(driver);
  await expectIdentity(find, "second", "Unsaved changes");
  assert.equal(await placeOf(find, "secondIn"), movedSecond);
  await openListedDraft(driver, "first");
  assert.equal(await placeOf(find, "firstOut"), movedFirst, "the edit that was refused at first is back");
});

test("Firefox ties an untitled draft made before pairing to the workspace it is then paired with", { timeout: 90_000 }, async (t) => {
  const [one, other] = [await writeDenseWorkspace(t, {}), await writeDenseWorkspace(t, {})];
  let companion = await launchCompanion(t, one);
  const { driver, find, click, place } = await openEditor(t);
  const pair = async () => {
    await showWorkspace(driver);
    await (await find("#pairing-code")).sendKeys(companion.code);
    await click("#workspace-connect");
  };
  await place("INPUT", "Mine", 120, 120);
  await reloadEditor(driver);
  await pair();
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000, "a draft without a workspace pairs with any, unasked");
  await closeWorkspace(driver);
  await reloadEditor(driver);
  await companion.stop();
  companion = await launchCompanion(t, other);
  await pair();
  await (await workspaceButton(driver, "Keep draft")).click();
  await closeWorkspace(driver);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
});

test("Firefox simulates a parent that came back with its subcircuit's latest revision once paired", { timeout: 60_000 }, async (t) => {
  const child = smallCircuit("child");
  const parent = {
    version: 2, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [
        { id: "Used", type: "INPUT", initial: 1 }, { id: "Other", type: "INPUT", initial: 0 },
        { id: "Linked", type: "SUBCIRCUIT", circuitId: child.id }, { id: "Result", type: "OUTPUT" },
      ],
      wires: [
        { from: { component: "Used", pin: "out" }, to: { component: "Linked", pin: "childIn" } },
        { from: { component: "Other", pin: "out" }, to: { component: "Linked", pin: "childSpare" } },
        { from: { component: "Linked", pin: "childOut" }, to: { component: "Result", pin: "in" } },
      ],
    },
    positions: { Used: { x: 120, y: 120 }, Other: { x: 120, y: 280 }, Linked: { x: 360, y: 200 }, Result: { x: 640, y: 200 } },
  };
  const editor = await openSharedEditor(t, await writeDenseWorkspace(t, { child, parent }), { library: false });
  const { driver, find, client, connect, reopen, value } = editor;
  await reopen(parent.id);
  const moved = await nudge(editor, "Result");
  await driver.wait(async () => await value("Result") === "1", 3000);
  await reloadEditor(driver);
  assert.equal(await value("Result"), "1", "before pairing, the draft simulates the revision it was stored with");
  const change = await client.callTool({ name: "replace_wire_driver", arguments: {
    id: child.id, base_revision: child.revision, from: { component: "childSpare", pin: "out" }, to: { component: "childOut", pin: "in" },
  } });
  assert.ok(!change.isError, JSON.stringify(change));
  await connect();
  await driver.wait(async () => await value("Result") === "0", 3000, "pairing brings the subcircuit's latest revision");
  await expectIdentity(find, "parent", "Unsaved changes");
  assert.equal(await placeOf(find, "Result"), moved);
  await reloadEditor(driver);
  assert.equal(await value("Result"), "0", "the draft is stored with the revision it now shows");
  assert.equal(await placeOf(find, "Result"), moved);
});

test("Firefox follows the example link to the untitled draft, and reloads whichever draft is open there", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, place, reopen, first } = editor;
  const example = new URL("?example=half-adder", await driver.getCurrentUrl()).href;
  await place("INPUT", "Mine", 120, 120);
  await reopen(first.id);
  const moved = await nudge(editor, "firstIn");
  await driver.get(example);
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 5000, "the untitled draft opens, not the saved circuit's");
  await expectMessage(driver, DRAFT_NOT_EXAMPLE, "the editor says why the example did not open");
  assert.deepEqual(await listedDrafts(driver), ["first"]);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"], "a reload stays with the untitled draft");
  await openListedDraft(driver, "first");
  await reloadEditor(driver);
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), moved, "a reload opens the draft that was open, whatever the address asks for");
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"]);
});

test("Firefox keeps an edit made while the library is still opening another circuit", { timeout: 60_000 }, async (t) => {
  const directory = await writeDenseWorkspace(t, { first: smallCircuit("first"), second: smallCircuit("second") });
  // Holds the companion's reply, as a busy or slow computer would.
  const editor = await openSharedEditor(t, directory, { library: false, editorScript: `
    const companionFetch = window.fetch;
    window.heldReplies = [];
    window.fetch = async (...request) => {
      const reply = await companionFetch(...request);
      if (window.holdReplies) await new Promise((resolve) => window.heldReplies.push(resolve));
      return reply;
    };
  ` });
  const { driver, find, click, reopen, readCircuit } = editor;
  const [first, second] = [await readCircuit("first"), await readCircuit("second")];
  await reopen(first.id);
  await openSavedLibrary(driver);
  await (await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${second.id}"]`)), 5000)).click();
  await settle();
  const original = await placeOf(find, "firstIn");
  await driver.executeScript("window.holdReplies = true");
  await click('[data-action="open-saved"]');
  await driver.wait(() => driver.executeScript("return window.heldReplies.length > 0"), 3000);
  // The editor may refuse edits until the other circuit is open, but one it accepts must not be lost.
  const moved = await nudge(editor, "firstIn").catch(() => original);
  await driver.executeScript("window.holdReplies = false; window.heldReplies.splice(0).forEach((reply) => reply())");
  await driver.wait(until.elementLocated(By.css('[data-component="secondIn"]')), 5000);
  assert.deepEqual(await listedDrafts(driver), moved === original ? [] : ["first"]);
  await reopen(first.id);
  assert.equal(await placeOf(find, "firstIn"), moved);
});

test("Firefox stores a copy's draft apart from the original's", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, click, reopen, readCircuit, first } = editor;
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await circuitAction(driver, "Save a copy");
  await (await find("#circuit-name")).sendKeys("copy");
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  await click("#workspace-save");
  await driver.wait(async () => await (await find("header h1")).getAttribute("textContent") === "copy", 5000);
  await closeWorkspace(driver);
  await expectIdentity(find, "copy", "Saved");
  const movedCopy = await nudge(editor, "firstOut");
  await reloadEditor(driver);
  await expectIdentity(find, "copy", "Unsaved changes");
  assert.equal(await placeOf(find, "firstOut"), movedCopy);
  assert.deepEqual(await listedDrafts(driver), ["first"]);
  await openListedDraft(driver, "first");
  await expectIdentity(find, "first", "Unsaved changes");
  const { x, y } = first.positions.firstOut;
  assert.deepEqual([await placeOf(find, "firstIn"), pointIn(await placeOf(find, "firstOut"))], [movedFirst, { x, y }]);
  assert.deepEqual(await readCircuit("first"), first);
});

test("Firefox brings a whole draft back when a name is half typed or a part is mid-drag at the reload", { timeout: 60_000 }, async (t) => {
  const { driver, find, centerOf, place, drawWire, type } = await openEditor(t);
  await place("INPUT", "Source", 120, 160);
  await place("OUTPUT", "Sink", 420, 160);
  await drawWire("Source", "Sink", "in");
  const reloadWhileNaming = async (id, text) => {
    await driver.actions().doubleClick(await find(`[data-component="${id}"] .component-handle`)).perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 3000);
    await type(text);
    await reloadEditor(driver);
  };
  const before = await drawnCircuit(driver);
  assert.deepEqual(before.wires, ["Source.out → Sink.in"]);
  await reloadWhileNaming("Sink", "Source");
  assert.deepEqual(await drawnCircuit(driver), before, "a name that is already taken is not stored");
  // A name still being typed is kept when another action starts, and leaving the page may count as one. Either name is
  // fine, as long as the part, its place and its wire agree on it.
  await reloadWhileNaming("Sink", "Half");
  const finished = await drawnCircuit(driver);
  const name = "Half" in finished.parts ? "Half" : "Sink";
  assert.deepEqual(finished, { parts: { Source: before.parts.Source, [name]: before.parts.Sink }, wires: [`Source.out → ${name}.in`] },
    "with the typed name or the old one, the part, its place and its wire agree");

  const { x, y } = await centerOf(await find(`[data-component="${name}"] .component-handle`));
  await driver.actions().move({ x: Math.round(x), y: Math.round(y) }).press()
    .move({ x: Math.round(x) + 60, y: Math.round(y) + 40 }).perform();
  assert.notDeepEqual((await drawnCircuit(driver)).parts, finished.parts, "the part is mid-drag");
  await reloadEditor(driver);
  await driver.actions().clear();
  assert.deepEqual(await drawnCircuit(driver), finished, "an unfinished drag is not stored");
  await place("INPUT", "Next", 120, 330);
  await reloadEditor(driver);
  assert.deepEqual(await drawnParts(driver), ["Source", name, "Next"], "the draft can still be edited");
});
