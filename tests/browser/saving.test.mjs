import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { By, Key, until } from "selenium-webdriver";
import { companionPort } from "../../scripts/companion-port.mjs";
import { launchCompanion, startCompanion } from "../companion-process.mjs";
import {
  openEditor, openSavedLibrary, reloadSavedLibrary, openSaved, TITLE_MENU, workspaceButton, showWorkspace,
  expectIdentity, pin, wireElement, namedOutputs, showSignals, counterCounts, wireCounter, counterReader,
  openSharedEditor, generateDenseSheet, writeDenseWorkspace, circuitAction, expectFocusOn, expectNameFocus,
  expectReportUnder, expectFocusInDrawing, reloadEditor, placeOf, nudge, drawnCircuit, closeWorkspace, listedDrafts,
  openListedDraft, expectRowStatus, answerDiscard, discardListed, smallCircuit, openTwoCircuits, pointIn, pressSave,
  expectReachable, settle,
} from "./helpers.mjs";

test("Firefox saves an edited example after consulting setup", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, type } = await openEditor(t, { example: true });
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-first-save-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const existing = {
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: { components: [{ id: "A", type: "INPUT", initial: 0 }], wires: [] },
    positions: { A: { x: 120, y: 120 } },
  };
  await writeFile(join(workspace, "existing.json"), JSON.stringify(existing));
  const code = await startCompanion(t, workspace);
  const position = async () => (await find('[data-component="A"]')).getAttribute("transform");
  const before = await position();
  await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
  await type(Key.ENTER, Key.ARROW_DOWN);
  const moved = await position();
  assert.notEqual(moved, before);
  await click('[data-component="A"] .switch-track');
  await showWorkspace(driver);

  const editorTab = await driver.getWindowHandle();
  const guideLink = await find('#workspace-dialog a[href$="#save-circuits"]');
  assert.match(await guideLink.getText(), /opens in a new tab/);
  await guideLink.click();
  const guideTab = await driver.wait(async () => (await driver.getAllWindowHandles()).find((id) => id !== editorTab), 5000);
  await driver.switchTo().window(guideTab);
  await driver.wait(until.urlContains("#save-circuits"), 5000);
  await click('[data-copy="companion-command"]');
  const copyStatus = await find("#save-circuits [role=status]");
  await driver.wait(async () => /Copied|Text selected/.test(await copyStatus.getText()), 5000);
  await driver.close();
  await driver.switchTo().window(editorTab);
  assert.equal(await position(), moved);

  const expectError = async (field, reason) => {
    await expectReportUnder(driver, field, reason);
    const error = await find("#workspace-error[role=alert]");
    assert.ok((await error.getAttribute("class")).split(" ").includes("report-error"));
  };
  const pairingCode = await find("#pairing-code");
  await pairingCode.sendKeys("wrong-code");
  await click("#workspace-connect");
  await expectError("#pairing-code", /pairing code printed by the running companion/);
  await expectFocusOn(driver, "pairing-code", "a wrong code leads back to the field");
  await pairingCode.clear();
  await pairingCode.sendKeys(code);
  await click("#workspace-connect");
  const name = await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  await name.sendKeys("existing");
  await click("#workspace-save");
  await expectError("#circuit-name", /name is already in use/);
  assert.deepEqual(JSON.parse(await readFile(join(workspace, "existing.json"), "utf8")), existing);
  await expectIdentity(find, "Half adder", "Unsaved changes");
  await name.clear();
  await name.sendKeys("first-half-adder");
  await click("#workspace-save");
  await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  const saved = JSON.parse(await readFile(join(workspace, "first-half-adder.json"), "utf8"));
  assert.deepEqual(saved.netlist.components.filter(({ type }) => type === "INPUT").map(({ initial }) => initial), [0, 0]);
  await click("#workspace-close");
  await expectIdentity(find, "first-half-adder", "Saved");
  await click('button[title^="Undo"]');
  await expectIdentity(find, "first-half-adder", "Unsaved changes");
  await click('button[title^="Redo"]');
  await expectIdentity(find, "first-half-adder", "Saved");
  await openSaved(driver, saved.id);
  assert.equal(await position(), moved);
  assert.deepEqual(await namedOutputs(driver), { Sum: "0", Carry: "0" });
});

test("Firefox builds, steps, saves, and reopens a 2-bit counter that MCP can test", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, place, value, type, chord } = editor;
  const handle = (id) => `[data-component="${id}"] .component-handle`;
  const position = (id) => find(`[data-component="${id}"]`).then((part) => part.getAttribute("transform"));
  const { expectCount } = counterReader(editor);
  const initialField = () => find("#selection-actions select");
  const expectInitial = (signal) => driver.wait(
    async () => await (await initialField()).getAttribute("value") === signal, 5000, `initial signal should be ${signal}`,
  );
  const editInitial = async (id, value) => {
    await click(handle(id));
    await click(`#selection-actions select option[value="${value}"]`);
    await expectInitial(value);
  };

  assert.equal((await findAll("#step-clock")).length, 0, "a blank draft has no clock controls");
  await driver.actions().move(await editor.point(420, 300)).doubleClick().perform();
  const choices = await Promise.all((await findAll("#component-picker [data-place]"))
    .map((item) => item.getAttribute("data-place")));
  assert.deepEqual(choices.sort(), ["AND", "BUS_INPUT", "BUS_OUTPUT", "CLOCK", "DFF", "INPUT", "JOIN", "LOW", "NAND", "NOR", "NOT", "OR", "OUTPUT", "SPLIT", "XOR"]);
  await type(Key.ESCAPE);
  await place("CLOCK", "clock", 110, 150);
  await place("DFF", "q0", 350, 150);
  await place("DFF", "q1", 350, 330);
  await place("NOT", "invert", 110, 255);
  await place("XOR", "xor", 110, 410);
  await place("OUTPUT", "low", 620, 150);
  await place("OUTPUT", "high", 620, 330);
  assert.equal(await value("q0"), "X");
  await editInitial("q0", "1");
  await editInitial("q0", "X");
  await driver.executeScript("arguments[0].focus()", await initialField());
  await chord("z", Key.CONTROL);
  await expectInitial("1");
  await chord("z", Key.CONTROL, Key.SHIFT);
  await expectInitial("X");
  await editInitial("q0", "0");
  await editInitial("q1", "0");

  await wireCounter(editor);
  const routes = async () => Promise.all((await findAll("[data-wire-to]"))
    .map(async (wire) => (await wire.getAttribute("aria-label")).split(", signal ")[0]));
  const wiring = await routes();
  assert.equal(wiring.length, 9);
  await expectCount("000");

  for (const [index, signals] of counterCounts.entries()) {
    if (index % 2 === 0) await click("#step-clock");
    else await type("c");
    await expectCount(signals);
    assert.equal(await (await find(wireElement("q0", "clk"))).getAttribute("data-level"), signals[0]);
  }

  for (const signals of counterCounts.slice(0, 3)) {
    await click("#step-clock");
    await expectCount(signals);
  }
  const original = await position("xor");
  await click(handle("xor"));
  await type(Key.ARROW_RIGHT);
  assert.notEqual(await position("xor"), original);
  await expectCount("110");
  await click('button[title^="Undo"]');
  assert.equal(await position("xor"), original);
  await expectCount("110");
  await click('button[title^="Redo"]');
  await expectCount("110");
  const moved = await position("xor");
  assert.notEqual(moved, original);

  await driver.actions().doubleClick(await find(handle("invert"))).perform();
  await type("invert2", Key.ENTER);
  await expectCount("000");
  await click("#step-clock");
  await expectCount("101");
  await click("#reset-simulation");
  await expectCount("000");
  await click('button[title^="Undo"]');
  await driver.wait(until.elementLocated(By.css(handle("invert"))), 5000);
  assert.deepEqual(await routes(), wiring);
  await click("#step-clock");
  await expectCount("101");
  await type("r");
  await expectCount("000");
  await click("#step-clock");
  await expectCount("101");

  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-counter-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const code = await startCompanion(t, workspace);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  const name = await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  await name.sendKeys("counter");
  await click("#workspace-save");
  const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  await driver.wait(until.elementTextContains(status, "Saved counter"), 5000);
  const saved = JSON.parse(await readFile(join(workspace, "counter.json"), "utf8"));
  await click("#workspace-close");
  await expectCount("101");
  await openSaved(driver, saved.id);
  await expectCount("000");
  assert.equal(await position("xor"), moved);
  assert.deepEqual(await routes(), wiring);
  for (const id of ["q0", "q1"]) {
    await click(handle(id));
    await expectInitial("0");
  }

  const client = new Client({ name: "logic-sim-counter-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { LOGIC_SIM_PAIRING_CODE: code },
  }));
  const inspected = await client.callTool({ name: "inspect_circuit", arguments: { id: saved.id } });
  assert.deepEqual(inspected.structuredContent, { name: "counter", circuit: saved });
  assert.deepEqual(saved.netlist.components.filter(({ type }) => type === "DFF"), [
    { id: "q0", type: "DFF", initial: 0 }, { id: "q1", type: "DFF", initial: 0 },
  ]);
  const testCircuit = async (expected_outputs) => {
    const result = await client.callTool({
      name: "test_circuit", arguments: { id: saved.id, input_sequence: counterCounts.map(() => ({})), expected_outputs },
    });
    assert.ok(!result.isError, JSON.stringify(result));
    return result.structuredContent;
  };
  const expectations = counterCounts.map(([, high, low]) => ({ high: Number(high), low: Number(low) }));
  const passed = await testCircuit(expectations);
  assert.deepEqual(passed, {
    id: saved.id, revision: saved.revision, passed: true, failed_steps: [],
    trace: expectations.map((expected, step) => ({ step, actual: expected, expected, passed: true })),
  });
  const wrong = { high: 0, low: 0 };
  assert.deepEqual(await testCircuit(expectations.with(2, wrong)), {
    ...passed, passed: false, failed_steps: [2],
    trace: passed.trace.with(2, { step: 2, actual: expectations[2], expected: wrong, passed: false }),
  });
});

test("Firefox keeps the original draft and base revision when a copied workspace is offered", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-original-"));
  const copy = await mkdtemp(join(tmpdir(), "logic-sim-copy-"));
  t.after(() => Promise.all([workspace, copy].map((directory) => rm(directory, { recursive: true, force: true }))));
  const original = {
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: { components: [{ id: "A", type: "INPUT", initial: 0 }], wires: [] },
    positions: { A: { x: 120, y: 160 } },
  };
  const originalFile = join(workspace, "input.json");
  const second = { ...original, id: randomUUID(), revision: randomUUID() };
  await writeFile(originalFile, JSON.stringify(original));
  await writeFile(join(workspace, "second.json"), JSON.stringify(second));
  await cp(workspace, copy, { recursive: true });
  let companion = await launchCompanion(t, workspace);
  const { driver, find, findAll, click, type } = await openEditor(t);
  const button = (label) => workspaceButton(driver, label);
  const pair = async () => {
    const field = await find("#pairing-code");
    await field.clear();
    await field.sendKeys(companion.code);
    await click("#workspace-connect");
  };
  const openInput = async () => {
    await closeWorkspace(driver);
    await openListedDraft(driver, "input");
  };
  const position = () => find('[data-component="A"]').then((part) => part.getAttribute("transform"));
  const readCopy = async () => JSON.parse(await readFile(join(copy, "input.json"), "utf8"));

  await showWorkspace(driver);
  await pair();
  await openInput();
  const savedPosition = await position();
  await click('[data-component="A"] .switch-track');
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
  assert.equal(await (await find("#workspace-draft-status")).getText(), "Saved", "live inputs do not change the draft");
  await click("#workspace-close");
  await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
  await type(Key.ENTER, Key.ARROW_DOWN);
  const draftPosition = await position();
  assert.notEqual(draftPosition, savedPosition);
  await openSaved(driver, second.id);
  await companion.stop();
  companion = await launchCompanion(t, copy);
  await showWorkspace(driver);
  await driver.wait(until.elementLocated(By.id("pairing-code")), 5000, "Circuit workspace asks for the restarted companion's code");
  await pair();
  await (await button("Keep draft")).click();
  await expectReportUnder(driver, "#pairing-code", /Draft kept/);
  assert.equal((await findAll("#workspace-save")).length, 0);
  assert.deepEqual(await readCopy(), original);

  await click("#workspace-close");
  assert.equal(await position(), savedPosition, "the current circuit is clean while the first draft is kept");
  await companion.stop();
  const newer = { ...original, revision: randomUUID() };
  await writeFile(originalFile, JSON.stringify(newer));
  companion = await launchCompanion(t, workspace);
  await showWorkspace(driver);
  await pair();
  await openInput();
  assert.equal(await position(), draftPosition);
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
  await (await button("Save changes")).click();
  const conflict = await driver.wait(until.elementLocated(By.id("workspace-error")), 5000);
  assert.match(await conflict.getText(), /Save conflict/);
  assert.deepEqual(JSON.parse(await readFile(originalFile, "utf8")), newer);
  await click("#workspace-disconnect");

  await companion.stop();
  companion = await launchCompanion(t, copy);
  await pair();
  await (await button("Discard and switch")).click();
  const save = await button("Save circuit");
  assert.equal(await save.isEnabled(), false);
  await openInput();
  assert.equal(await position(), savedPosition);
  assert.deepEqual(await readCopy(), original);

  await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
  await type(Key.ENTER, Key.ARROW_DOWN);
  const removedCircuitDraft = await position();
  await openSaved(driver, second.id);
  await rm(join(copy, "input.json"));
  await openInput();
  assert.equal(await position(), removedCircuitDraft);
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
  await (await button("Save circuit")).click();
  const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  assert.equal(await status.getText(), "Saved input.");
  assert.equal(await (await find("#workspace-draft-status")).getText(), "Saved");
  assert.notEqual((await readCopy()).id, original.id);
  assert.notDeepEqual((await readCopy()).positions, original.positions);
});

for (const missing of ["workspace identification", "placement counts"]) {
  test(`Firefox can keep editing after a companion without ${missing} is refused`, { timeout: 90_000 }, async (t) => {
    const companion = createServer((request, response) => {
      response.setHeader("Access-Control-Allow-Origin", request.headers.origin);
      response.setHeader("Access-Control-Allow-Headers", "Authorization");
      if (request.method === "OPTIONS") return response.writeHead(204).end();
      response.setHeader("Content-Type", "application/json");
      if (request.url === "/circuits") return response.end("[]");
      if (request.url === "/workspace" && missing === "placement counts") {
        return response.end(JSON.stringify({ workspaceId: "older-workspace" }));
      }
      response.writeHead(404).end(JSON.stringify({ error: "The companion route was not found." }));
    });
    await new Promise((resolve, reject) => {
      companion.once("error", reject);
      companion.listen(companionPort, "127.0.0.1", resolve);
    });
    t.after(() => new Promise((resolve, reject) => companion.close((error) => error ? reject(error) : resolve())));
    const { driver, find, click, place, value } = await openEditor(t);
    await place("INPUT", "A", 120, 160);
    await showWorkspace(driver);
    await (await find("#pairing-code")).sendKeys("old-companion-code");
    await click("#workspace-connect");
    const message = await driver.wait(until.elementLocated(By.id("workspace-error")), 5000);
    assert.match(await message.getText(), /download.*latest.*companion/i);
    await click("#workspace-close");
    await click('[data-component="A"] .switch-track');
    assert.equal(await value("A"), "1");
    await place("OUTPUT", "Q", 360, 160);
    assert.equal(await (await find('[data-component="Q"]')).isDisplayed(), true);
  });
}

test("Firefox recovers two MCP save conflicts independently in their original workspace", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-recovery-"));
  const copy = await mkdtemp(join(tmpdir(), "logic-sim-recovery-copy-"));
  t.after(() => Promise.all([workspace, copy].map((directory) => rm(directory, { recursive: true, force: true }))));
  const makeCircuit = () => ({
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [{ id: "A", type: "INPUT" }, { id: "B", type: "INPUT" }, { id: "Q", type: "OUTPUT" }],
      wires: [{ from: { component: "A", pin: "out" }, to: { component: "Q", pin: "in" } }],
    },
    positions: { A: { x: 120, y: 120 }, B: { x: 120, y: 240 }, Q: { x: 360, y: 120 } },
  });
  const circuits = { first: makeCircuit(), second: makeCircuit() };
  for (const [name, circuit] of Object.entries(circuits)) {
    await writeFile(join(workspace, `${name}.json`), JSON.stringify(circuit));
  }
  let companion = await launchCompanion(t, workspace);
  const mcp = new Client({ name: "logic-sim-recovery-test", version: "1.0.0" });
  t.after(() => mcp.close());
  await mcp.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { LOGIC_SIM_PAIRING_CODE: companion.code },
  }));
  const { driver, find, findAll, click, type } = await openEditor(t);
  const button = (label) => workspaceButton(driver, label);
  const pair = async () => {
    await (await find("#pairing-code")).sendKeys(companion.code);
    await click("#workspace-connect");
  };
  const showCircuits = async () => {
    await showWorkspace(driver);
    await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
  };
  const position = () => find('[data-component="A"]').then((part) => part.getAttribute("transform"));
  const readCircuit = async (directory, name) => JSON.parse(await readFile(join(directory, `${name}.json`), "utf8"));
  const savedPositions = {};
  const draftPositions = {};
  const winners = {};

  await showCircuits();
  await pair();
  await closeWorkspace(driver);
  for (const [name, { id, revision }] of Object.entries(circuits)) {
    await openSaved(driver, id);
    await expectIdentity(find, name, "Saved");
    savedPositions[name] = await position();
    await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
    await type(Key.ENTER, name === "first" ? Key.ARROW_UP : Key.ARROW_DOWN);
    draftPositions[name] = await position();
    assert.notEqual(draftPositions[name], savedPositions[name]);
    await expectIdentity(find, name, "Unsaved changes");
    const result = await mcp.callTool({ name: "replace_wire_driver", arguments: {
      id, base_revision: revision, from: { component: "B", pin: "out" }, to: { component: "Q", pin: "in" },
    } });
    assert.ok(!result.isError, JSON.stringify(result));
    winners[name] = result.structuredContent.circuit;
    if (name === "second") {
      await driver.executeScript(`
        window.recoverySetItem = Storage.prototype.setItem;
        Storage.prototype.setItem = () => { throw new DOMException("Storage unavailable", "QuotaExceededError"); };
      `);
    }
    if (name === "first") await driver.actions().keyDown(Key.CONTROL).sendKeys("s").keyUp(Key.CONTROL).perform();
    else {
      await showCircuits();
      await click("#workspace-save");
    }
    const conflict = await driver.wait(until.elementLocated(By.id("workspace-error")), 5000);
    if (name === "second") {
      assert.match(await conflict.getText(), /Keep this tab open to retain your current draft/);
      await driver.executeScript(`
        Storage.prototype.setItem = window.recoverySetItem;
        delete window.recoverySetItem;
      `);
      await click("#workspace-close");
      await expectIdentity(find, "second", "Save conflict");
      assert.equal(await position(), draftPositions.second);
      await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
      await type(Key.ENTER, Key.ARROW_DOWN);
      draftPositions.second = await position();
      await showCircuits();
    }
    assert.match(await (await find("#workspace-error")).getText(), new RegExp(`Save conflict.*${name}.*reload`));
    await click("#workspace-close");
    await expectIdentity(find, name, "Save conflict");
  }
  await expectRowStatus(driver, { [circuits.first.id]: "Save conflict", [circuits.second.id]: "Save conflict" });

  await cp(workspace, copy, { recursive: true });
  await companion.stop();
  companion = await launchCompanion(t, copy);
  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  const otherDraft = await position() === draftPositions.first ? "second" : "first";
  await expectIdentity(find, otherDraft === "first" ? "second" : "first", "Save conflict");
  assert.deepEqual(await listedDrafts(driver), [`${otherDraft}, save conflict`]);
  await openListedDraft(driver, otherDraft);
  await expectIdentity(find, otherDraft, "Save conflict");
  assert.equal(await position(), draftPositions[otherDraft], "both recovery drafts can be reviewed before pairing");
  await showCircuits();
  await pair();
  await (await button("Keep draft")).click();
  assert.equal((await findAll("#workspace-save")).length, 0);
  assert.equal((await driver.findElements(By.xpath('//button[text()="Open latest saved revision"]'))).length, 0);
  for (const name of Object.keys(circuits)) assert.deepEqual(await readCircuit(copy, name), winners[name]);

  await companion.stop();
  companion = await launchCompanion(t, workspace);
  await pair();
  await closeWorkspace(driver);
  await openSaved(driver, circuits.second.id);
  assert.equal(await position(), draftPositions.second);
  await showCircuits();
  await (await button("Open latest saved revision")).click();
  await (await button("Discard and open")).click();
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 5000);
  await expectIdentity(find, "second", "Saved");
  assert.equal(await position(), savedPositions.second);

  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  await expectIdentity(find, "first", "Save conflict");
  assert.equal(await position(), draftPositions.first);
  await showCircuits();
  await pair();
  await (await driver.wait(until.elementLocated(By.id("circuit-name")), 5000)).sendKeys("first-recovery");
  await (await button("Save draft as new circuit")).click();
  const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  assert.equal(await status.getText(), "Saved first-recovery.");
  await click("#workspace-close");
  await expectIdentity(find, "first-recovery", "Saved");
  const recovered = await readCircuit(workspace, "first-recovery");
  assert.notEqual(recovered.id, circuits.first.id);
  assert.notDeepEqual(recovered.positions.A, circuits.first.positions.A);
  assert.deepEqual(recovered.netlist, circuits.first.netlist);
  for (const name of Object.keys(circuits)) assert.deepEqual(await readCircuit(workspace, name), winners[name]);
  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  assert.equal((await findAll('[data-component="A"]')).length, 0);
});

test("Firefox and stdio MCP recover competing edits to a saved half adder", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-firefox-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, place, drawWire, value, point } = await openEditor(t);
  await place("INPUT", "A", 120, 160);
  await place("INPUT", "B", 120, 330);
  await place("XOR", "xor", 380, 160);
  await place("AND", "and", 380, 330);
  await place("OUTPUT", "Sum", 680, 160);
  await place("OUTPUT", "Carry", 680, 330);
  for (const [source, target, input] of [
    ["A", "xor", "a"], ["B", "xor", "b"], ["A", "and", "a"], ["B", "and", "b"], ["xor", "Sum", "in"], ["and", "Carry", "in"],
  ]) await drawWire(source, target, input);
  await click('[data-component="B"] .switch-track');
  assert.deepEqual(await Promise.all([value("B"), value("Sum"), value("Carry")]), ["1", "1", "0"]);

  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys("wrong-code");
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.css("#workspace-error")), 5000);
  const pairing = await find("#pairing-code");
  await pairing.clear();
  await pairing.sendKeys(code);
  await click("#workspace-connect");
  const name = await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  await name.sendKeys("half-adder");
  await click("#workspace-save");
  const status = await driver.wait(until.elementLocated(By.css("#workspace-status")), 5000);
  await driver.wait(until.elementTextContains(status, "Saved half-adder"), 5000);
  const originalPath = join(workspace, "half-adder.json");
  const first = JSON.parse(await readFile(originalPath, "utf8"));
  assert.equal(first.netlist.components.find(({ id }) => id === "B").initial, 0);
  assert.equal(first.netlist.wires.length, 6);
  await click("#workspace-close");
  assert.equal(await value("B"), "1", "connecting and saving keep the running simulation");

  const before = await find('[data-component="and"]').then((gate) => gate.getAttribute("transform"));
  await driver.actions().move(await point(336, 330)).press().move(await point(376, 390)).release().perform();
  const moved = await find('[data-component="and"]').then((gate) => gate.getAttribute("transform"));
  assert.notEqual(moved, before);
  await rename(originalPath, join(workspace, "renamed.json"));
  await showWorkspace(driver);
  const saveChanges = await find("#workspace-save");
  await driver.wait(until.elementIsEnabled(saveChanges), 5000);
  await saveChanges.click();
  const renamedStatus = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  await driver.wait(until.elementTextContains(renamedStatus, "Saved renamed"), 5000);
  const updated = JSON.parse(await readFile(join(workspace, "renamed.json"), "utf8"));
  assert.equal(updated.id, first.id);
  assert.notEqual(updated.revision, first.revision);
  assert.notDeepEqual(updated.positions.and, first.positions.and);

  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  async function reopenHalfAdder() {
    await closeWorkspace(driver);
    assert.match(await openSaved(driver, first.id), /renamed/);
  }
  await reopenHalfAdder();
  assert.deepEqual(await Promise.all([value("A"), value("B"), value("Sum"), value("Carry")]), ["0", "0", "0", "0"]);
  assert.equal(await find('[data-component="and"]').then((gate) => gate.getAttribute("transform")), moved);
  assert.equal((await findAll("[data-wire-to]")).length, 6);

  const client = new Client({ name: "logic-sim-firefox-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { LOGIC_SIM_PAIRING_CODE: code },
  }));
  const listed = await client.callTool({ name: "list_circuits", arguments: {} });
  assert.deepEqual(listed.structuredContent, { circuits: [{ id: first.id, name: "renamed", revision: updated.revision }] });
  const inspected = await client.callTool({ name: "inspect_circuit", arguments: { id: first.id } });
  assert.deepEqual(inspected.structuredContent, { name: "renamed", circuit: updated });
  const testHalfAdder = () => client.callTool({
    name: "test_circuit",
    arguments: {
      id: first.id,
      input_sequence: [{}, { B: 1 }, { A: 1, B: 0 }, { B: 1 }],
      expected_outputs: [{ Sum: 0, Carry: 0 }, { Sum: 1, Carry: 0 }, { Sum: 1, Carry: 0 }, { Sum: 0, Carry: 1 }],
    },
  });
  const carryEdit = (component, base_revision) => ({
    id: first.id, base_revision,
    from: { component, pin: "out" }, to: { component: "Carry", pin: "in" },
  });
  const rewire = (edit) => client.callTool({ name: "replace_wire_driver", arguments: edit });
  const rewireCarry = async (component, base_revision) => {
    const result = await rewire(carryEdit(component, base_revision));
    assert.ok(!result.isError, JSON.stringify(result));
    const { circuit } = result.structuredContent;
    assert.equal(circuit.id, first.id);
    assert.deepEqual(circuit.positions, updated.positions);
    return circuit.revision;
  };
  const rewiredRevision = await rewireCarry("xor", inspected.structuredContent.circuit.revision);
  const failed = await testHalfAdder();
  assert.ok(!failed.isError, JSON.stringify(failed));
  assert.equal(failed.structuredContent.revision, rewiredRevision);
  assert.equal(failed.structuredContent.trace[1].actual.Carry, 1);
  assert.equal(failed.structuredContent.trace[1].expected.Carry, 0);

  await showWorkspace(driver);
  await reopenHalfAdder();
  assert.equal(await find('[data-component="and"]').then((gate) => gate.getAttribute("transform")), moved);
  await click('[data-component="B"] .switch-track');
  assert.equal(await value("Carry"), "1");

  const restoredRevision = await rewireCarry("and", rewiredRevision);
  const restored = await testHalfAdder();
  assert.ok(!restored.isError, JSON.stringify(restored));
  assert.equal(restored.structuredContent.revision, restoredRevision);
  assert.equal(restored.structuredContent.passed, true);
  assert.equal(restored.structuredContent.trace.length, 4);

  await showWorkspace(driver);
  await reopenHalfAdder();
  assert.equal(await find('[data-component="and"]').then((gate) => gate.getAttribute("transform")), moved);
  assert.equal((await findAll("[data-wire-to]")).length, 6);
  await click('[data-component="B"] .switch-track');
  assert.deepEqual(await Promise.all([value("A"), value("B"), value("Sum"), value("Carry")]), ["0", "1", "1", "0"]);

  const inspect = async (id) => (await client.callTool({ name: "inspect_circuit", arguments: { id } })).structuredContent.circuit;
  const xorPosition = () => find('[data-component="xor"]').then((gate) => gate.getAttribute("transform"));
  const moveXor = async () => {
    await click('[data-component="xor"] .component-handle');
    await driver.actions().sendKeys(Key.ARROW_DOWN).perform();
  };
  const openWorkspace = async () => {
    await showWorkspace(driver);
    const close = await find("#workspace-close");
    await driver.wait(until.elementIsEnabled(close), 5000);
  };
  const saveChangesToWorkspace = async () => {
    await openWorkspace();
    await click("#workspace-save");
  };
  const waitForStatus = async (message) => {
    const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
    await driver.wait(until.elementTextContains(status, message), 5000);
  };
  const reconnect = async () => {
    await openWorkspace();
    await (await find("#pairing-code")).sendKeys(code);
    await click("#workspace-connect");
  };
  const refreshEditor = async () => {
    await driver.navigate().refresh();
    await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  };

  const originalXor = await xorPosition();
  await moveXor();
  const firstMove = await xorPosition();
  assert.notEqual(firstMove, originalXor);
  const mcpWinner = await rewireCarry("xor", restoredRevision);
  await saveChangesToWorkspace();
  assert.match(await driver.wait(until.elementLocated(By.id("workspace-error")), 5000).then((error) => error.getText()), /Save conflict/);
  await click("#workspace-close");
  await moveXor();
  const recoveredMove = await xorPosition();
  assert.notEqual(recoveredMove, firstMove);

  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css('[data-component="xor"]')), 5000);
  assert.equal(await xorPosition(), recoveredMove);
  assert.equal(await value("B"), "0", "recovery starts a fresh simulation");
  await reconnect();
  const recoveryName = await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  await recoveryName.sendKeys("renamed");
  await click("#workspace-save");
  const duplicate = await driver.wait(until.elementLocated(By.css('#workspace-error[role="alert"]')), 5000);
  assert.match(await duplicate.getText(), /name is already in use/);
  await recoveryName.clear();
  await recoveryName.sendKeys("recovered-half-adder");
  await click("#workspace-save");
  await waitForStatus("Saved recovered-half-adder");
  const recoveredEntry = (await client.callTool({ name: "list_circuits", arguments: {} })).structuredContent.circuits
    .find(({ name }) => name === "recovered-half-adder");
  assert.notEqual(recoveredEntry.id, first.id);
  const recovered = await inspect(recoveredEntry.id);
  assert.deepEqual(recovered.netlist, updated.netlist);
  assert.notDeepEqual(recovered.positions.xor, updated.positions.xor);
  const original = await inspect(first.id);
  assert.equal(original.revision, mcpWinner);
  assert.deepEqual(original.positions, updated.positions);
  assert.equal(original.netlist.wires.find(({ to }) => to.component === "Carry").from.component, "xor");

  await refreshEditor();
  assert.equal((await findAll('[data-component="xor"]')).length, 0, "saving a copy clears recovery");
  await reconnect();
  await closeWorkspace(driver);
  await openSaved(driver, recoveredEntry.id);
  assert.equal(await xorPosition(), recoveredMove);
  await reopenHalfAdder();
  assert.equal(await xorPosition(), originalXor);

  await moveXor();
  const browserMove = await xorPosition();
  const staleEdit = carryEdit("and", mcpWinner);
  await saveChangesToWorkspace();
  await waitForStatus("Saved renamed");
  const browserWinner = await inspect(first.id);
  assert.notEqual(browserWinner.revision, mcpWinner);
  assert.notDeepEqual(browserWinner.positions.xor, original.positions.xor);
  assert.deepEqual(browserWinner.netlist, original.netlist);
  const refused = await rewire(staleEdit);
  assert.equal(refused.isError, true);
  assert.equal(refused.structuredContent.code, "save_conflict");
  assert.equal(refused.structuredContent.current_revision, browserWinner.revision);
  assert.deepEqual(refused.structuredContent.rejected_edit, staleEdit);
  const reviewed = await inspect(first.id);
  assert.deepEqual(reviewed, browserWinner);
  const retried = await rewire({ ...refused.structuredContent.rejected_edit, base_revision: reviewed.revision });
  assert.ok(!retried.isError, JSON.stringify(retried));
  assert.deepEqual(retried.structuredContent.circuit.positions, browserWinner.positions);
  assert.deepEqual(retried.structuredContent.circuit.netlist, updated.netlist);
  await click("#workspace-close");

  await moveXor();
  assert.notEqual(await xorPosition(), browserMove);
  await saveChangesToWorkspace();
  const latest = await driver.wait(until.elementLocated(By.xpath('//button[text()="Open latest saved revision"]')), 5000);
  await latest.click();
  await driver.findElement(By.xpath('//button[text()="Discard and open"]')).click();
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 5000);
  assert.equal(await xorPosition(), browserMove);
  await click('[data-component="B"] .switch-track');
  assert.equal(await value("Carry"), "0");

  await refreshEditor();
  assert.equal((await findAll('[data-component="xor"]')).length, 0, "opening the latest revision clears recovery");
  await reconnect();
  await reopenHalfAdder();

  // An ID from another folder can disappear between pairings. The open circuit remains available to save as new.
  await mkdir(join(workspace, "archive"));
  await rename(join(workspace, "renamed.json"), join(workspace, "archive", "renamed.json"));
  await showWorkspace(driver);
  const disconnect = await find("#workspace-disconnect");
  await driver.wait(until.elementIsEnabled(disconnect), 5000);
  await disconnect.click();
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  const newName = await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  await newName.clear();
  await newName.sendKeys("half-adder-copy");
  await click("#workspace-save");
  const copiedStatus = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  await driver.wait(until.elementTextContains(copiedStatus, "Saved half-adder-copy"), 5000);
  const copy = JSON.parse(await readFile(join(workspace, "half-adder-copy.json"), "utf8"));
  assert.notEqual(copy.id, first.id);
  assert.deepEqual(copy.netlist, updated.netlist);
});

test("Firefox saves and tests a direct bus through MCP", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, value, save, reopen, wire, setValue, client, point, type } = await openSharedEditor(t);
  await click("#choice-SPLIT");
  await click('#placement-width option[value="8"]');
  assert.match(await (await find("#status")).getText(), /8-bit SPLIT/);
  await type(Key.ESCAPE);
  // One Input and one Output, each given its width while it waits to be placed.
  for (const [kind, name, x] of [["INPUT", "A", 145], ["OUTPUT", "Result", 600]]) {
    await click(`#choice-${kind}`);
    assert.ok(await (await find(`[aria-label="${kind} preview"]`)).isDisplayed());
    await click('#placement-width option[value="4"]');
    assert.ok(await (await find(`[aria-label="4-bit ${kind} preview"]`)).isDisplayed());
    await driver.actions().move(await point(x, 150)).click().perform();
    await type(name, Key.ENTER);
  }
  await place("OUTPUT", "scalar", 600, 325);
  await wire("A", "out", "Result", "in");
  assert.equal(await (await find(wireElement("Result", "in"))).getAttribute("data-width"), "4");
  for (const word of ["0111", "10X0"]) {
    await setValue("A", "Value", word);
    await driver.wait(async () => await value("Result") === word, 5000, `output should be ${word}`);
    assert.deepEqual(await namedOutputs(driver), { Result: word, scalar: "X" });
    const line = await find(`${wireElement("Result", "in")} .wire-line`);
    const { stroke, strokeDasharray } = await driver.executeScript(
      "const style = getComputedStyle(arguments[0]); return { stroke: style.stroke, strokeDasharray: style.strokeDasharray };", line,
    );
    assert.notEqual(stroke, "none", `the bus carrying ${word} should have a visible stroke`);
    assert.equal(strokeDasharray !== "none", word.includes("X"), `the bus carrying ${word} should dash only for unknown bits`);
  }
  await setValue("A", "Value", "101");
  assert.equal(await value("Result"), "10X0");
  await click(pin("A", "out"));
  await click(pin("scalar", "in"));
  assert.equal((await driver.findElements(By.css(wireElement("scalar", "in")))).length, 0);
  assert.match(await (await find("#canvas-hint")).getText(), /width mismatch: A\.out carries 4 bits but scalar\.in takes 1 bit\. Use a Split bus/);
  await setValue("A", "Initial value", "0111");
  await setValue("A", "Value", "10X0");
  await click("#reset-simulation");
  await driver.wait(async () => await value("Result") === "0111", 5000, "reset should restore the initial bus value");
  const saved = await save("Bus pass-through");
  assert.equal(saved.version, 3);
  await reopen(saved.id);
  assert.equal(await value("Result"), "0111");
  await showSignals(driver);
  await click("#signal-inputs button");
  await type("1X10", Key.ENTER);
  await driver.wait(async () => await value("Result") === "1X10", 3000);
  await expectIdentity(find, "Bus pass-through", "Saved");
  await click("#reset-simulation");
  await driver.wait(async () => await value("Result") === "0111", 3000);
  const result = await client.callTool({ name: "test_circuit", arguments: {
    id: saved.id, input_sequence: [{}, { A: "10X0" }], expected_outputs: [{ Result: "0111" }, { Result: "10X0" }],
  } });
  assert.ok(result.structuredContent?.passed, JSON.stringify(result));
});

const denseTrace = ["X110011", "X101010", "X101101", "X000100"];
const denseLimit = /a circuit needs 1–256 components and at most 512 wires/;

test("Firefox saves and steps the dense sheet and MCP applies the same sheet bounds", { timeout: 45_000 }, async (t) => {
  const target = generateDenseSheet();
  const tooManyComponents = {
    ...target, id: randomUUID(), positions: { ...target.positions, Spare: { x: 32, y: 310 } },
    netlist: { ...target.netlist, components: [...target.netlist.components, { id: "Spare", type: "INPUT" }] },
  };
  const tooManyWires = {
    ...target, id: randomUUID(), netlist: { ...target.netlist, wires: [...target.netlist.wires, {
      from: { component: "Clock1", pin: "out" }, to: { component: "Join1", pin: "bit6" },
    }] },
  };
  const directory = await writeDenseWorkspace(t, { Dense: target, tooManyComponents, tooManyWires });
  const { driver, find, findAll, click, type, value, reopen, save, client, pinCenter, distance } = await openSharedEditor(t, directory);
  const expectedOutputs = denseTrace.map((word) => ({ Result1: word, Result32: word }));
  const testCircuit = (id) => client.callTool({ name: "test_circuit", arguments: {
    id, input_sequence: denseTrace.map(() => ({})), expected_outputs: expectedOutputs,
  } });
  const state = (word) => driver.wait(async () => await value("Result1") === word, 5000, `Result1 should show ${word}`, 25);

  await reopen(target.id);
  await state("X000100");
  assert.equal((await findAll("[data-component]")).length, 256);
  assert.equal((await findAll("[data-wire-to]")).length, 512);
  const showOrigin = async () => {
    await click('[aria-label="Reset zoom to 100%"]');
    await driver.executeScript(`
      document.querySelector('[data-component="Clock1"]').scrollIntoView({ block: "start", inline: "start" });
    `);
  };
  await showOrigin();
  const anchor = await pinCenter("And1", "out");
  const separation = async () => distance(anchor, await pinCenter("Or1", "out"));
  const before = await separation();
  await driver.actions().scroll(Math.round(anchor.x), Math.round(anchor.y), 0, -120).perform();
  await driver.wait(async () => await separation() > before, 2000, "wheel zoom spreads the dense sheet's pins apart");
  assert.ok(distance(anchor, await pinCenter("And1", "out")) < 2, "the pin under the pointer stays in place");
  const farHandle = '[data-component="Clock4"] .component-handle';
  await showOrigin();
  await driver.executeScript(`
    document.querySelector('[data-component="Result3"] [data-pin="in"]').focus({ preventScroll: true });
  `);
  assert.ok(await driver.executeScript(`
    return document.querySelector(arguments[0]).getBoundingClientRect().left > innerWidth;
  `, farHandle), "the next component starts beyond the viewport");
  await type(Key.TAB);
  await driver.wait(() => driver.executeScript(`
    const handle = document.querySelector(arguments[0]);
    return document.activeElement === handle && handle.getBoundingClientRect().right <= innerWidth
      && getComputedStyle(handle.parentElement).opacity === '1';
  `, farHandle), 5000, "Tab brings the offscreen component into view");
  await click('[aria-label="Fit circuit"]');
  await click('[data-component="Clock1"] .component-handle');
  await type(Key.ARROW_RIGHT);
  await click("#step-clock");
  await state(denseTrace[0]);
  const saved = await save("Dense", { updating: true });
  assert.equal(saved.id, target.id);
  assert.notEqual(saved.revision, target.revision);
  assert.notDeepEqual(saved.positions.Clock1, target.positions.Clock1);
  assert.deepEqual(saved.netlist, target.netlist);

  await reopen(saved.id);
  await state("X000100");
  assert.equal(await (await find('[data-component="Clock1"]')).getAttribute("transform"),
    `translate(${saved.positions.Clock1.x},${saved.positions.Clock1.y})`);
  for (const word of denseTrace) {
    await click("#step-clock");
    await state(word);
  }
  const result = await testCircuit(saved.id);
  assert.ok(result.structuredContent?.passed, JSON.stringify(result));
  assert.equal(result.structuredContent.revision, saved.revision);
  assert.deepEqual(result.structuredContent.trace.map(({ actual }) => ({ Result1: actual.Result1, Result32: actual.Result32 })), expectedOutputs);

  for (const { id } of [tooManyComponents, tooManyWires]) {
    await reopen(id);
    assert.match(await (await find("#status")).getText(), denseLimit);
    for (const control of ["#clock-playback", "#step-clock"]) {
      assert.equal(await (await find(control)).getAttribute("aria-disabled"), "true");
      assert.equal(await (await find(control)).getAttribute("title"), "Simulation unavailable");
    }
    assert.equal((await findAll("#reset-simulation")).length, 0, "Reset is not offered while simulation is unavailable");
    const rejected = await testCircuit(id);
    assert.equal(rejected.isError, true);
    assert.match(rejected.content[0].text, denseLimit);
  }
});

test("header Save pairs a disconnected draft, names its first save, and shortcuts update its revision", { timeout: 60_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-header-save-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const code = await startCompanion(t, workspace);
  const { driver, find, place, chord, type, drawWire } = await openEditor(t);
  await place("INPUT", "A", 120, 120);
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  const headerSave = await find('header button[aria-label="Save circuit"]');
  assert.ok(await headerSave.isDisplayed(), "a dirty draft has a visible Save action");
  await headerSave.click();
  await expectFocusOn(driver, "pairing-code", "an unpaired Save asks for the code first");
  await type(code, Key.ENTER);
  await expectNameFocus(driver, "pairing for a save leads to the name");
  assert.equal(await (await find("#workspace-save")).isEnabled(), false, "first save requires a name");
  await driver.actions().sendKeys("original", Key.ENTER).perform();
  await driver.wait(async () => (await (await find('header [role="status"]')).getText()) === "Saved", 5000);
  const original = JSON.parse(await readFile(join(workspace, "original.json"), "utf8"));
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 3000, "the save the author asked for closes the dialog");
  await expectFocusInDrawing(driver);
  await place("OUTPUT", "Q", 360, 120);
  await chord("s", Key.CONTROL);
  await driver.wait(async () => JSON.parse(await readFile(join(workspace, "original.json"), "utf8")).revision !== original.revision, 5000);
  const updated = JSON.parse(await readFile(join(workspace, "original.json"), "utf8"));
  assert.equal(updated.id, original.id);
  assert.deepEqual(updated.netlist.components.map(({ id }) => id), ["A", "Q"]);
  await expectIdentity(find, "original", "Saved");
  await expectFocusInDrawing(driver);

  // The header's Save button goes away once the circuit is saved. Focus moves on to what is selected.
  await drawWire("A", "Q", "in");
  await (await find('header button[aria-label="Save circuit"]')).click();
  await driver.wait(async () => await (await find('header [role="status"]')).getText() === "Saved", 5000);
  await expectFocusInDrawing(driver, wireElement("Q", "in"));
  await place("OUTPUT", "Spare", 360, 240);
  await circuitAction(driver, "Save circuit");
  await driver.wait(async () => await (await find('header [role="status"]')).getText() === "Saved", 5000);
  await expectFocusInDrawing(driver);
});

test("Save on a new draft goes straight to its name and closes once saved, while Circuit workspace stays open", { timeout: 60_000 }, async (t) => {
  const { driver, find, click, chord, type, place, readCircuit } = await openSharedEditor(t);
  const dialog = await find("#workspace-dialog");
  const closed = (message) => driver.wait(until.elementIsNotVisible(dialog), 3000, message);
  await place("INPUT", "A", 120, 120);
  for (const [route, save] of [
    ["the header", () => click('header button[aria-label="Save circuit"]')],
    ["the title menu", () => circuitAction(driver, "Save circuit")],
    ["Ctrl S", () => chord("s", Key.CONTROL)],
  ]) {
    await save();
    await expectNameFocus(driver, `Save from ${route} focuses the name`);
    await type(Key.ESCAPE);
    await closed("Esc cancels the save");
  }

  // A save that fails keeps the dialog, the reason and the name. Trying again finishes the save.
  await click('header button[aria-label="Save circuit"]');
  await expectNameFocus(driver, "Save focuses the name");
  await driver.executeScript(`
    const request = window.fetch;
    window.fetch = (...args) => {
      if (args[1]?.method !== 'POST') return request(...args);
      window.fetch = request;
      return Promise.reject(new TypeError('Disposable save failure'));
    };
  `);
  await type("first", Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-error")), 3000);
  assert.match(await (await find("#workspace-error")).getText(), /Could not reach/);
  assert.equal(await dialog.isDisplayed(), true, "a failed save keeps the dialog open");
  assert.equal(await (await find("#circuit-name")).getAttribute("value"), "first");
  await click("#workspace-save");
  await closed("a successful save closes the dialog Save opened");
  await expectFocusInDrawing(driver);
  await expectIdentity(find, "first", "Saved");
  assert.deepEqual((await readCircuit("first")).netlist.components.map(({ id }) => id), ["A"]);

  // Circuit workspace is a place to browse, so saving there leaves it open, even after a Save was cancelled.
  await circuitAction(driver, "New circuit");
  await driver.wait(async () => (await driver.findElements(By.css('[data-component="A"]'))).length === 0, 3000);
  await place("OUTPUT", "Q", 240, 240);
  await chord("s", Key.CONTROL);
  await expectNameFocus(driver, "Ctrl S focuses the name");
  await type(Key.ESCAPE);
  await closed("Esc cancels the save");
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#circuit-name")), 3000);
  await (await find("#circuit-name")).sendKeys("---", Key.ENTER);
  await expectReportUnder(driver, "#circuit-name", /letters.*Start with a letter or number/);
  await (await find("#circuit-name")).sendKeys(Key.BACK_SPACE, Key.BACK_SPACE, Key.BACK_SPACE, "Zähler 加算器", Key.ENTER);
  await expectReportUnder(driver, "#workspace-dialog p[title]", /Saved Zähler 加算器/);
  await expectIdentity(find, "Zähler 加算器", "Saved");
  await settle();
  assert.equal(await dialog.isDisplayed(), true, "Circuit workspace stays open after a save");
});

test("a conflict that Save runs into and the New circuit prompt ask for a name and close once saved", { timeout: 60_000 }, async (t) => {
  const { driver, find, chord, type, place, save, readCircuit, workspace } = await openSharedEditor(t);
  const dialog = await find("#workspace-dialog");
  const closed = (message) => driver.wait(until.elementIsNotVisible(dialog), 3000, message);
  const changeElsewhere = async (name) => {
    const winner = { ...await readCircuit(name), revision: randomUUID() };
    await writeFile(join(workspace, `${name}.json`), JSON.stringify(winner));
    return winner;
  };
  const expectConflict = async () => {
    await driver.wait(until.elementTextContains(
      await driver.wait(until.elementLocated(By.id("workspace-error")), 5000), "Save conflict"), 3000);
    assert.equal(await dialog.isDisplayed(), true, "a conflict keeps the dialog open");
  };

  await place("INPUT", "A", 120, 120);
  await save("first");
  const winner = await changeElsewhere("first");
  await place("OUTPUT", "Q", 360, 120);
  await chord("s", Key.CONTROL);
  await expectConflict();
  await expectNameFocus(driver, "a conflict from Save asks for a new name");
  await type("second", Key.ENTER);
  await closed("saving the draft as a new circuit finishes the save");
  await expectFocusInDrawing(driver);
  await expectIdentity(find, "second", "Saved");
  assert.deepEqual(await readCircuit("first"), winner, "the other change is kept");
  assert.deepEqual((await readCircuit("second")).netlist.components.map(({ id }) => id), ["A", "Q"]);

  // The same conflict met while browsing Circuit workspace leaves it open.
  await changeElsewhere("second");
  await place("INPUT", "B", 120, 240);
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  await (await find("#workspace-save")).click();
  await expectConflict();
  await (await driver.wait(until.elementLocated(By.id("circuit-name")), 3000)).sendKeys("third", Key.ENTER);
  await driver.wait(until.elementTextContains(await driver.wait(until.elementLocated(By.id("workspace-status")), 3000), "Saved third"), 3000);
  await settle();
  assert.equal(await dialog.isDisplayed(), true, "Circuit workspace stays open after a save");
  await (await find("#workspace-close")).click();

  // "Save first" from another circuit opens that draft, then saves it like any first save.
  await circuitAction(driver, "New circuit");
  await driver.wait(async () => (await driver.findElements(By.css("[data-component]"))).length === 0, 3000);
  await place("INPUT", "Untitled", 120, 120);
  await openSaved(driver, winner.id);
  await circuitAction(driver, "New circuit");
  await driver.findElement(By.xpath('//dialog[@id="new-circuit-dialog"]//button[normalize-space(.)="Save first"]')).click();
  await expectNameFocus(driver, "saving the untitled draft asks for its name");
  await type("fourth", Key.ENTER);
  await closed("saving the untitled draft closes the dialog");
  await expectFocusInDrawing(driver);
  await expectIdentity(find, "fourth", "Saved");
  assert.deepEqual((await readCircuit("fourth")).netlist.components.map(({ id }) => id), ["Untitled"]);
});

test("Save a copy keeps the original and unsaved layout on cancel, rejects its name, and switches identity on success", { timeout: 60_000 }, async (t) => {
  const { driver, find, click, place, save, reopen, readCircuit } = await openSharedEditor(t);
  await place("INPUT", "DraftInput", 120, 120);
  const original = await save("original");
  await place("OUTPUT", "DraftOutput", 360, 240);
  const position = await (await find('[data-component="DraftOutput"]')).getAttribute("transform");
  await circuitAction(driver, "Save a copy");
  await driver.wait(until.elementIsVisible(await find("#circuit-name")), 3000);
  await expectNameFocus(driver, "Save a copy asks for the copy's name");
  const name = await find("#circuit-name");
  await name.clear();
  await name.sendKeys("original");
  await click("#workspace-save");
  await expectReportUnder(driver, "#circuit-name", /distinct name/i);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 3000, "Esc cancels the copy");
  await expectIdentity(find, "original", "Unsaved changes");
  assert.equal(await (await find('[data-component="DraftOutput"]')).getAttribute("transform"), position);
  assert.deepEqual(await readCircuit("original"), original);
  await circuitAction(driver, "Save a copy");
  await (await find("#circuit-name")).clear();
  await (await find("#circuit-name")).sendKeys("copy");
  await driver.executeScript(`
    const request = window.fetch;
    window.fetch = (...args) => {
      if (String(args[0]).endsWith('/circuits') && args[1]?.method === 'POST') {
        window.fetch = request;
        return Promise.reject(new TypeError('Disposable copy failure'));
      }
      return request(...args);
    };
  `);
  await click("#workspace-save");
  await driver.wait(async () => /Could not reach/.test(await (await find("#workspace-error")).getText()), 3000);
  await expectIdentity(find, "original", "Unsaved changes");
  assert.equal(await (await find("#circuit-name")).getAttribute("value"), "copy", "failed copy retains its name");
  assert.deepEqual(await readCircuit("original"), original);
  await click("#workspace-save");
  await driver.wait(async () => (await (await find("header h1")).getAttribute("textContent")) === "copy", 5000);
  const copy = await readCircuit("copy");
  assert.notEqual(copy.id, original.id);
  assert.deepEqual(await readCircuit("original"), original, "copy never overwrites the original");
  assert.deepEqual(copy.netlist.components.map(({ id }) => id), ["DraftInput", "DraftOutput"]);
  const [x, y] = position.match(/-?\d+(?:\.\d+)?/g).map(Number);
  assert.deepEqual(copy.positions.DraftOutput, { x, y }, "copy includes the actual current draft layout");
  await expectIdentity(find, "copy", "Saved");
  await expectFocusInDrawing(driver);
  await reopen(original.id);
  await expectIdentity(find, "original", "Unsaved changes");
  assert.equal(await (await find('[data-component="DraftOutput"]')).getAttribute("transform"), position, "original dirty draft remains available");
});

/** Opens a circuit from the library's Saved circuits tab, whether a saved circuit or an unsaved draft is listed. */
async function openInSavedLibrary({ driver, click }, name) {
  const row = await driver.wait(until.elementLocated(By.xpath(
    `//div[@id="library-saved"]//button[contains(normalize-space(.), "${name}")]`)), 5000, `the library lists ${name}`);
  const saved = await row.getAttribute("data-saved-circuit");
  await row.click();
  if (saved) {
    await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${saved}"][aria-pressed="true"]`)), 3000);
    await click('[data-action="open-saved"]');
  }
  await driver.wait(until.elementLocated(By.css(`[data-component="${name}In"]`)), 5000, `${name} opens`);
}

test("Open saved circuit leads an unpaired library through Connect without losing the draft", { timeout: 60_000 }, async (t) => {
  const code = await startCompanion(t, await writeDenseWorkspace(t, { first: smallCircuit("first") }));
  const editor = await openEditor(t);
  const { driver, find, type, place } = editor;
  const dialog = await find("#workspace-dialog");
  const pressConnect = async () => {
    await (await driver.wait(until.elementLocated(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Connect…"]')), 3000)).click();
    await expectFocusOn(driver, "pairing-code", "Connect asks for the pairing code");
  };
  await place("INPUT", "KeepMe", 120, 120);
  await circuitAction(driver, "Open saved circuit");
  await pressConnect();
  await type(Key.ESCAPE);
  await driver.wait(until.elementIsNotVisible(dialog), 3000);
  assert.ok(await (await find('[data-component="KeepMe"]')).isDisplayed());
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");

  await pressConnect();
  await type("wrong-code", Key.ENTER);
  await driver.wait(until.elementLocated(By.css("#workspace-connect:enabled")), 5000);
  await expectFocusOn(driver, "pairing-code", "a wrong code leads back to the field");
  assert.equal(await dialog.isDisplayed(), true);
  await driver.executeScript("document.activeElement.select()");
  await type(code, Key.ENTER);
  await driver.wait(until.elementIsNotVisible(dialog), 5000, "connecting was all that was asked for");
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
  await openInSavedLibrary(editor, "first");
});

test("Firefox keeps Circuit workspace open after connecting when it was opened for itself or holds a conflict", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, chord, type, code, reopen, workspace, first } = editor;
  const dialog = await find("#workspace-dialog");
  await reopen(first.id);
  await nudge(editor, "firstIn");
  await reloadEditor(driver);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await settle();
  assert.equal(await (await find("#workspace-dialog")).isDisplayed(), true, "the title menu opens the dialog for more than connecting");
  await closeWorkspace(driver);

  await writeFile(join(workspace, "first.json"), JSON.stringify({ ...first, revision: randomUUID() }));
  await chord("s", Key.CONTROL);
  await driver.wait(until.elementLocated(By.id("workspace-error")), 5000);
  await closeWorkspace(driver);
  await reloadEditor(driver);
  await expectIdentity(find, "first", "Save conflict");
  await openSavedLibrary(driver);
  await driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Connect…"]')).click();
  await expectFocusOn(driver, "pairing-code", "Connect asks for the pairing code");
  await type(code, Key.ENTER);
  await workspaceButton(driver, "Open latest saved revision");
  await settle();
  assert.equal(await (await find("#workspace-dialog")).isDisplayed(), true, "a conflict is still to be settled");
});

/** Saves the open draft, which must update the circuit it started from. */
async function expectSaveUpdates(editor, circuit, name, moved) {
  const { find, readCircuit, workspace } = editor;
  const files = (await readdir(workspace)).sort();
  assert.equal(await pressSave(editor), "", "Save updates the saved circuit without asking for a name");
  await expectIdentity(find, name, "Saved");
  const saved = await readCircuit(name);
  assert.equal(saved.id, circuit.id);
  assert.notEqual(saved.revision, circuit.revision);
  assert.deepEqual(saved.positions, { ...circuit.positions, [`${name}In`]: pointIn(moved) });
  assert.deepEqual((await readdir(workspace)).sort(), files, "no new circuit is created");
}
/** Saves the open draft of a deleted circuit, which must become a new circuit under the name it had. */
async function expectSaveAsksForName(editor, deleted, name, moved) {
  const { driver, find, click, readCircuit } = editor;
  assert.match(await pressSave(editor), /Circuit name/, "Save asks for a name");
  const field = await find("#circuit-name");
  assert.equal(await field.getAttribute("value"), name);
  await field.sendKeys(" again");
  await expectIdentity(find, name, "Unsaved changes");
  await field.sendKeys(...Array(" again".length).fill(Key.BACK_SPACE));
  await click("#workspace-save");
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 5000, "the dialog closes once saved");
  await expectIdentity(find, name, "Saved");
  await expectFocusInDrawing(driver);
  const anew = await readCircuit(name);
  assert.notEqual(anew.id, deleted.id);
  assert.deepEqual(anew.netlist, deleted.netlist);
  assert.deepEqual(anew.positions, { ...deleted.positions, [`${name}In`]: pointIn(moved) });
}

/**
 * An editor with an unsaved draft of "added", a circuit put in the folder after Circuit workspace last loaded its list,
 * and with "first" open. The companion has stopped since, so that list can't be refreshed.
 */
async function openDraftMissingFromOldList(t) {
  const editor = await openTwoCircuits(t);
  const { driver, find, workspace, stopCompanion } = editor;
  const added = smallCircuit("added");
  await writeFile(join(workspace, "added.json"), JSON.stringify(added));
  await openSavedLibrary(driver);
  await openInSavedLibrary(editor, "added");
  await expectIdentity(find, "added", "Saved");
  const moved = await nudge(editor, "addedIn");
  await openInSavedLibrary(editor, "first");
  await stopCompanion();
  await showWorkspace(driver);
  const error = await driver.wait(until.elementLocated(By.id("workspace-error")), 5000, "the list can't be refreshed");
  assert.match(await error.getText(), /Could not reach the companion/);
  await closeWorkspace(driver);
  return { ...editor, added, moved };
}
/** Starts the companion on the same folder again and pairs with its new code. */
async function pairAgain(t, { connect, workspace }) {
  const { code } = await launchCompanion(t, workspace);
  await connect(code);
}

test("Firefox saves a draft opened while the companion was stopped into its circuit, though the old list lacks it", { timeout: 60_000 }, async (t) => {
  const editor = await openDraftMissingFromOldList(t);
  const { driver, find, added, moved } = editor;
  await openListedDraft(driver, "added");
  await expectIdentity(find, "added", "Unsaved changes");
  assert.equal(await placeOf(find, "addedIn"), moved);
  await pairAgain(t, editor);
  await expectSaveUpdates(editor, added, "added", moved);
});

test("Firefox asks for the new pairing code after a companion restart and saves into the same circuit", { timeout: 90_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, chord, type, place, reopen, readCircuit, workspace, first, second } = editor;
  const dialog = await find("#workspace-dialog");
  let companion = { stop: editor.stopCompanion };
  const restart = async () => {
    await companion.stop();
    companion = await launchCompanion(t, workspace);
  };
  const expectCodeAsked = async (message) => {
    await expectFocusOn(driver, "pairing-code", message);
    await expectReportUnder(driver, "#pairing-code", /pairing code/);
    assert.equal(await dialog.isDisplayed(), true);
  };
  await place("INPUT", "Mine", 120, 120);
  await reopen(second.id);
  const movedSecond = await nudge(editor, "secondIn");
  await reopen(first.id);

  for (const [route, save] of [
    ["the header", () => click('header button[aria-label="Save circuit"]')],
    ["the title menu", () => circuitAction(driver, "Save circuit")],
    ["Ctrl S", () => chord("s", Key.CONTROL)],
  ]) {
    const before = await readCircuit("first");
    const moved = await nudge(editor, "firstIn");
    await restart();
    await save();
    await expectCodeAsked(`Save from ${route} asks for the new code`);
    await expectIdentity(find, "first", "Unsaved changes");
    assert.deepEqual(await readCircuit("first"), before);
    await type(companion.code, Key.ENTER);
    await expectFocusOn(driver, "workspace-save", "the new code leads back to the save");
    await type(Key.ENTER);
    await driver.wait(until.elementIsNotVisible(dialog), 5000, "the save closes the dialog");
    await expectIdentity(find, "first", "Saved");
    const saved = await readCircuit("first");
    assert.equal(saved.id, first.id);
    assert.notEqual(saved.revision, before.revision);
    assert.deepEqual(saved.netlist, first.netlist);
    assert.deepEqual(saved.positions, { ...first.positions, firstIn: pointIn(moved) });
    await expectFocusInDrawing(driver, '[data-component="firstIn"]');
  }

  // Circuit workspace meets the refused code too, and it stays open.
  await restart();
  await showWorkspace(driver);
  await expectCodeAsked("Circuit workspace asks for the new code");
  await type("wrong-code", Key.ENTER);
  await driver.wait(until.elementLocated(By.css("#workspace-connect:enabled")), 5000);
  await expectCodeAsked("a wrong code leads back to the field");
  await driver.executeScript("document.activeElement.select()");
  await type(companion.code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000, "the new code connects");
  assert.equal(await dialog.isDisplayed(), true);
  await closeWorkspace(driver);
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit", "second"], "the other drafts are kept");
  await reopen(second.id);
  assert.equal(await placeOf(find, "secondIn"), movedSecond);
  await expectSaveUpdates(editor, second, "second", movedSecond);
  await openListedDraft(driver, "Untitled circuit");
  assert.equal((await findAll('[data-component="Mine"]')).length, 1);
  assert.deepEqual((await readdir(workspace)).sort(), ["first.json", "second.json"]);
});

test("Firefox keeps a refused save tied to its folder when a companion for a copied folder answers", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, chord, type, reopen, readCircuit, workspace, stopCompanion, first } = editor;
  const copy = await writeDenseWorkspace(t, {});
  await cp(workspace, copy, { recursive: true });
  await reopen(first.id);
  const moved = await nudge(editor, "firstIn");
  await stopCompanion();
  const other = await launchCompanion(t, copy);
  await chord("s", Key.CONTROL);
  await expectFocusOn(driver, "pairing-code", "Save asks for the new code");
  await type(other.code, Key.ENTER);
  await (await workspaceButton(driver, "Keep draft")).click();
  await expectFocusOn(driver, "pairing-code", "keeping the draft asks for its own workspace's code");
  await expectReportUnder(driver, "#pairing-code", /Draft kept/);
  await other.stop();
  const { code } = await launchCompanion(t, workspace);
  await type(code, Key.ENTER);
  await expectFocusOn(driver, "workspace-save", "the original workspace leads back to the save");
  await type(Key.ENTER);
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 5000, "the save closes the dialog");
  await expectIdentity(find, "first", "Saved");
  const saved = await readCircuit("first");
  assert.equal(saved.id, first.id);
  assert.notEqual(saved.revision, first.revision);
  assert.deepEqual(saved.positions, { ...first.positions, firstIn: pointIn(moved) });
  assert.deepEqual(JSON.parse(await readFile(join(copy, "first.json"), "utf8")), first, "the copied folder is untouched");
});

test("Firefox reports a save conflict for a draft opened while the companion was stopped and its circuit changed", { timeout: 60_000 }, async (t) => {
  const editor = await openDraftMissingFromOldList(t);
  const { driver, find, readCircuit, workspace, added, moved } = editor;
  await openListedDraft(driver, "added");
  const winner = { ...added, revision: randomUUID(), positions: { ...added.positions, addedOut: { x: 480, y: 240 } } };
  await writeFile(join(workspace, "added.json"), JSON.stringify(winner));
  await pairAgain(t, editor);
  const files = (await readdir(workspace)).sort();
  assert.match(await pressSave(editor), /Save conflict/, "Save reports that the circuit changed");
  await closeWorkspace(driver);
  await expectIdentity(find, "added", "Save conflict");
  assert.equal(await placeOf(find, "addedIn"), moved, "the draft is kept");
  assert.deepEqual(await readCircuit("added"), winner, "the change made meanwhile stays");
  assert.deepEqual((await readdir(workspace)).sort(), files);
});

test("Firefox does not say a draft's circuit is gone when the list of saved circuits could not be refreshed", { timeout: 60_000 }, async (t) => {
  const { driver, readCircuit, added } = await openDraftMissingFromOldList(t);
  const question = await discardListed(driver, "added", "Keep draft");
  assert.match(question, /Discard your changes to added\?/);
  assert.match(question, /The saved circuit stays as it is\./);
  assert.doesNotMatch(question, /no saved revision/);
  assert.deepEqual(await listedDrafts(driver), ["added"]);
  assert.deepEqual(await readCircuit("added"), added);
});

test("Firefox saves a draft opened from a library list older than its circuit into that circuit", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, reopen, workspace, first } = editor;
  const added = smallCircuit("added");
  await writeFile(join(workspace, "added.json"), JSON.stringify(added));
  await openSavedLibrary(driver);
  await reopen(added.id);
  const moved = await nudge(editor, "addedIn");
  await reopen(first.id);
  // The library loads its list while the circuit's file is away.
  await rename(join(workspace, "added.json"), join(workspace, "added.away"));
  await reloadSavedLibrary(driver);
  await driver.wait(until.elementLocated(By.css('#library-saved button[title="Open added"]')), 5000, "the draft has no saved circuit's row");
  await rename(join(workspace, "added.away"), join(workspace, "added.json"));
  await openInSavedLibrary(editor, "added");
  await expectIdentity(find, "added", "Unsaved changes");
  assert.equal(await placeOf(find, "addedIn"), moved);
  await expectSaveUpdates(editor, added, "added", moved);
});

test("Firefox saves drafts of deleted circuits as new ones from Circuit workspace and the library", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, reopen, workspace, first, second } = editor;
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await reopen(second.id);
  const movedSecond = await nudge(editor, "secondIn");
  await Promise.all(["first", "second"].map((name) => rm(join(workspace, `${name}.json`))));

  const listed = await discardListed(driver, "first", "Keep draft");
  assert.match(listed, /This draft has no saved revision to go back to\./);
  assert.doesNotMatch(listed, /stays as it is/);
  await openListedDraft(driver, "first");
  await expectSaveAsksForName(editor, first, "first", movedFirst);

  await openSavedLibrary(driver);
  await openInSavedLibrary(editor, "second");
  await expectIdentity(find, "second", "Unsaved changes");
  await circuitAction(driver, "Discard draft");
  assert.match(await answerDiscard(driver, "Keep draft"), /This draft has no saved revision to go back to, so a blank circuit opens\./);
  await expectSaveAsksForName(editor, second, "second", movedSecond);
});

test("Firefox opens drafts from a library list loaded before their circuits were deleted, or before the companion stopped", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, reopen, workspace, stopCompanion, first, second } = editor;
  await reopen(first.id);
  const movedFirst = await nudge(editor, "firstIn");
  await reopen(second.id);
  const movedSecond = await nudge(editor, "secondIn");
  await openSavedLibrary(driver);
  await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${first.id}"]`)), 5000);
  await rm(join(workspace, "first.json"));
  await openInSavedLibrary(editor, "first");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), movedFirst);
  await expectSaveAsksForName(editor, first, "first", movedFirst);

  // The save loaded the list again. Without a companion, nothing shows whether a circuit in it is still there.
  await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${second.id}"]`)), 5000);
  await stopCompanion();
  await openInSavedLibrary(editor, "second");
  await expectIdentity(find, "second", "Unsaved changes");
  await pairAgain(t, editor);
  await expectSaveUpdates(editor, second, "second", movedSecond);
});

test("Firefox names a damaged file below the header, clear of every control, and saves a copy instead", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, chord, type, reopen, readCircuit, workspace, first } = editor;
  await reopen(first.id);
  await openSavedLibrary(driver);
  await (await driver.wait(until.elementLocated(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="second"]')), 5000)).click();
  await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000);
  const controls = ["header button:enabled", "#dock button", '[aria-label="Fit circuit"]', '[aria-label="Zoom in"]', "#hand-tool",
    '[data-action="open-saved"]', '[data-action="place-saved"]'];
  await expectReachable(driver, controls);

  const moved = await nudge(editor, "firstIn");
  const damaged = JSON.stringify(first).slice(0, -20);
  await writeFile(join(workspace, "first.json"), damaged);
  const drawn = await drawnCircuit(driver);
  await chord("s", Key.CONTROL);
  const alert = await driver.wait(until.elementLocated(By.xpath('//*[@role="alert"][contains(., "first.json")]')), 5000);
  assert.match(await alert.getText(), /Save a copy/);
  assert.doesNotMatch(await alert.getText(), new RegExp(first.id));
  const [header, row] = [await (await find("header")).getRect(), await alert.getRect()];
  assert.ok(row.y >= header.y + header.height && row.y < header.y + header.height + 20, "the message is a row below the header");
  await expectReachable(driver, [...controls, '[aria-label="Dismiss save message"]']);
  await expectIdentity(find, "first", "Unsaved changes");
  assert.deepEqual(await drawnCircuit(driver), drawn, "the draft is kept");
  await click('[aria-label="Dismiss save message"]');
  await driver.wait(until.stalenessOf(alert), 3000);

  await circuitAction(driver, "Save a copy");
  await expectNameFocus(driver, "Save a copy asks for a name");
  await type("rescued", Key.ENTER);
  const status = await driver.wait(until.elementLocated(By.xpath('//*[@role="status"][normalize-space(.)="Saved rescued."]')), 5000);
  assert.ok(await status.isDisplayed(), "a save that worked says so");
  await expectReachable(driver, ["header button:enabled", "#dock button", '[aria-label="Fit circuit"]']);
  assert.equal(await driver.executeScript(`
    const { x, y, width, height } = arguments[0].getBoundingClientRect();
    return arguments[0].contains(document.elementFromPoint(x + width / 2, y + height / 2));
  `, status), false, "a press goes through the passing message");
  const rescued = await readCircuit("rescued");
  assert.notEqual(rescued.id, first.id);
  assert.deepEqual(rescued.netlist, first.netlist);
  assert.deepEqual(rescued.positions, { ...first.positions, firstIn: pointIn(moved) });
  assert.equal(await readFile(join(workspace, "first.json"), "utf8"), damaged, "the damaged file is left alone");
  await driver.wait(until.stalenessOf(status), 9000, "the message passes on its own");
  assert.equal((await findAll('[aria-label="Dismiss save message"]')).length, 0);
});
