import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { By, Key, until } from "selenium-webdriver";
import { companionUrl, startCompanion } from "../companion-process.mjs";
import {
  openEditor, openLibraryBeside, openSavedLibrary, circuitOpened, openSaved, showWorkspace, expectIdentity, pin,
  wireElement, focusWire, namedOutputs, expectName, showSignals, openSharedEditor, circuitNavigation, actionNamed,
  pathBar, writeDenseWorkspace, selectedParts, drawnParts, shiftClick, circuitAction, expectFocusOn,
  expectFocusInDrawing, reloadEditor, placeOf, nudge, undoEdit, drawnWires, drawnCircuit, closeWorkspace, listedDrafts,
  openListedDraft, expectRowStatus, smallCircuit, openTwoCircuits, pointIn, pressSave, selectForBar, showSavedPins,
  savedFlipFlop, expectRestartNotice,
} from "./helpers.mjs";

test("Firefox places a saved full adder and simulates its named pins", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-linked-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const save = async (name, parts, links) => {
    const id = randomUUID();
    const components = parts.map(([id, type, initial]) => ({ id, type, initial }));
    const wires = links.map(([source, output, target, input]) => ({
      from: { component: source, pin: output }, to: { component: target, pin: input },
    }));
    const positions = Object.fromEntries(components.map(({ id }, index) => [id, { x: 100, y: 80 + index * 36 }]));
    await writeFile(join(workspace, `${name}.json`), JSON.stringify({
      version: 1, id, revision: randomUUID(), netlist: { components, wires }, positions,
    }));
    return id;
  };
  const fullAdder = await save("Full adder", [
    ["a", "INPUT", 0], ["b", "INPUT", 0], ["carry_in", "INPUT", 0],
    ["xor_ab", "XOR"], ["xor_sum", "XOR"], ["and_ab", "AND"], ["and_carry", "AND"], ["or_carry", "OR"],
    ["sum", "OUTPUT"], ["carry_out", "OUTPUT"],
  ], [
    ["a", "out", "xor_ab", "a"], ["b", "out", "xor_ab", "b"],
    ["xor_ab", "out", "xor_sum", "a"], ["carry_in", "out", "xor_sum", "b"],
    ["a", "out", "and_ab", "a"], ["b", "out", "and_ab", "b"],
    ["xor_ab", "out", "and_carry", "a"], ["carry_in", "out", "and_carry", "b"],
    ["and_ab", "out", "or_carry", "a"], ["and_carry", "out", "or_carry", "b"],
    ["xor_sum", "out", "sum", "in"], ["or_carry", "out", "carry_out", "in"],
  ]);
  const named = await save("Pass through", [["out", "INPUT", 0], ["in", "OUTPUT"], ["spare", "OUTPUT"]], [
    ["out", "out", "in", "in"],
  ]);
  const clock = await save("Clock", [["clock", "CLOCK"]], []);
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, place, value, type, point, drawWire } = await openEditor(t);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await click("#workspace-close");

  await place("INPUT", "A", 100, 145);
  await place("INPUT", "B", 100, 245);
  await place("INPUT", "C", 100, 345);
  await place("OUTPUT", "Sum", 860, 145);
  await place("OUTPUT", "Carry", 600, 345);
  const pickerItem = (id) => `#component-picker [data-place="${id}"]`;
  async function placeSaved(id, name, x, y, keyboard = false) {
    await driver.actions().move(await point(x, y)).doubleClick().perform();
    const item = await driver.wait(until.elementLocated(By.css(pickerItem(id))), 5000);
    if (keyboard) await type(Key.END, Key.ENTER);
    else await item.click();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(name, Key.ENTER);
  }
  await placeSaved(fullAdder, "Adder", 355, 210);
  for (const [name, direction] of [
    ["a", "input"], ["b", "input"], ["carry_in", "input"], ["sum", "output"], ["carry_out", "output"],
  ]) {
    const control = await find(pin("Adder", name));
    assert.equal(await control.getAttribute("aria-label"), `Adder.${name} ${direction} pin`);
    assert.equal(await control.getAttribute("tabindex"), "0");
  }
  await placeSaved(named, "Pass", 630, 145, true);

  const keyboardWire = async (source, target) => {
    for (const [id, name] of [source, target]) {
      await driver.executeScript("arguments[0].focus()", await find(pin(id, name)));
      await type(Key.ENTER);
    }
  };
  await keyboardWire(["Pass", "out"], ["Adder", "sum"]);
  await keyboardWire(["Pass", "in"], ["Sum", "in"]);
  await keyboardWire(["Adder", "carry_out"], ["Carry", "in"]);
  assert.deepEqual(await Promise.all([value("Sum"), value("Carry")]), ["X", "X"]);

  await drawWire("A", "Adder", "a");
  await drawWire("B", "Adder", "b");
  await drawWire("C", "Adder", "carry_in");
  await click('[data-component="A"] .switch-track');
  assert.deepEqual(await Promise.all([value("Sum"), value("Carry")]), ["1", "0"]);
  await click('[data-component="B"] .switch-track');
  assert.deepEqual(await Promise.all([value("Sum"), value("Carry")]), ["0", "1"]);
  assert.equal(await (await find(wireElement("Pass", "out"))).getAttribute("data-level"), "0");
  assert.equal(await (await find(wireElement("Carry", "in"))).getAttribute("data-level"), "1");

  await openSaved(driver, fullAdder);
  await openSavedLibrary(driver);
  await click(`[data-saved-circuit="${fullAdder}"]`);
  await driver.wait(until.elementTextContains(await find("#library-saved"), "This is the circuit you are editing"), 5000);
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false);
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true, "without unsaved changes, Open loads the latest revision");
  await click(`[data-saved-circuit="${clock}"]`);
  await driver.wait(until.elementIsEnabled(await find('[data-action="place-saved"]')), 5000, "a circuit with a clock can be placed");
  assert.match(await showSavedPins(driver), /1 input.*0 outputs/, "its clock counts as an input");
  assert.equal(await (await find('[aria-label="Saved circuit pins"]')).getText(), "Inputs\nclock\nOutputs\nNone");
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true);
  await driver.actions().move(await point(420, 520)).doubleClick().perform();
  await driver.wait(until.elementLocated(By.css(pickerItem(named))), 5000);
  assert.equal((await findAll(pickerItem(clock))).length, 1, "the picker offers a circuit with a clock");
  assert.equal((await findAll(pickerItem(fullAdder))).length, 0, "the current saved circuit cannot contain itself");
  await type(Key.ESCAPE);

  const fullAdderFile = join(workspace, "Full adder.json");
  const latest = JSON.parse(await readFile(fullAdderFile, "utf8"));
  await writeFile(fullAdderFile, JSON.stringify({ ...latest, revision: randomUUID() }));
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  await click("#workspace-save");
  await driver.wait(until.elementLocated(By.id("workspace-error")), 5000);
  await click("#workspace-close");
  await type("f");
  await placeSaved(named, "Recovered", 380, 230);
  await driver.navigate().refresh();
  const recoveredPin = await driver.wait(until.elementLocated(By.css(pin("Recovered", "in"))), 5000);
  assert.equal(await recoveredPin.getAttribute("aria-label"), "Recovered.in output pin");

});

test("Firefox builds, refreshes, and reuses a linked 4-bit adder through MCP", { timeout: 120_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-ripple-adder-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, place, value, type, point } = await openEditor(t, { largeSheet: true });
  const focus = async (selector) => driver.executeScript("arguments[0].focus()", await find(selector));
  const position = (id) => find(`[data-component="${id}"]`).then((part) => part.getAttribute("transform"));
  const routes = async () => Promise.all((await findAll("[data-wire-to]"))
    .map(async (wire) => (await wire.getAttribute("aria-label")).split(", signal ")[0]));
  const connect = async () => {
    await showWorkspace(driver);
    await (await find("#pairing-code")).sendKeys(code);
    await click("#workspace-connect");
    await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  };
  const save = async (name) => {
    await (await find("#circuit-name")).sendKeys(name);
    await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000, `${name} can be saved`);
    await click("#workspace-save");
    const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
    await driver.wait(until.elementTextContains(status, `Saved ${name}`), 5000).catch(async (error) => {
      throw new Error(`Saving ${name} showed: ${await (await find("#workspace-dialog")).getText()}`, { cause: error });
    });
    await click("#workspace-close");
    return JSON.parse(await readFile(join(workspace, `${name}.json`), "utf8"));
  };
  const reopen = (id) => openSaved(driver, id);
  async function wire(from, output, to, input) {
    await click(pin(from, output));
    await click(pin(to, input));
    await driver.wait(until.elementLocated(By.css(wireElement(to, input))), 5000);
  }

  for (const part of [
    ["INPUT", "a", 100, 145], ["INPUT", "b", 100, 270], ["INPUT", "carry_in", 100, 395],
    ["XOR", "xor_ab", 310, 145], ["AND", "and_ab", 310, 270], ["AND", "and_carry", 310, 395],
    ["XOR", "xor_sum", 555, 145], ["OR", "or_carry", 555, 330],
    ["OUTPUT", "sum", 815, 145], ["OUTPUT", "carry_out", 815, 330],
  ]) await place(...part);
  for (const [from, to, input] of [
    ["a", "xor_ab", "a"], ["b", "xor_ab", "b"], ["xor_ab", "xor_sum", "a"], ["carry_in", "xor_sum", "b"],
    ["a", "and_ab", "a"], ["b", "and_ab", "b"], ["xor_ab", "and_carry", "a"], ["carry_in", "and_carry", "b"],
    ["and_ab", "or_carry", "a"], ["and_carry", "or_carry", "b"], ["xor_sum", "sum", "in"], ["or_carry", "carry_out", "in"],
  ]) await wire(from, "out", to, input);
  await connect();
  const fullAdder = await save("Full adder");
  assert.equal(fullAdder.version, 1);

  await driver.navigate().refresh();
  await connect();
  await click("#workspace-close");
  await openLibraryBeside(driver);
  for (const bit of [0, 1, 2, 3]) {
    const y = 110 + bit * 150;
    await place("INPUT", `a${bit}`, 100, y);
    await place("INPUT", `b${bit}`, 255, y);
    await place("OUTPUT", `s${bit}`, 820, y);
    if (bit === 0) {
      await openSavedLibrary(driver);
      await click('[aria-label="Find a circuit"]');
      await type("fULL ad");
      const choice = await driver.wait(until.elementLocated(By.css("[data-saved-circuit]")), 3000);
      assert.equal(await choice.getText(), "Full adder");
      assert.equal((await findAll("[data-saved-circuit]")).length, 1, "the search narrows the saved circuits");
      await choice.click();
      const placeButton = await find('[data-action="place-saved"]');
      await driver.wait(until.elementIsEnabled(placeButton), 3000);
      await placeButton.click();
      const preview = await driver.wait(until.elementLocated(By.css('[aria-label="Full adder preview"]')), 3000);
      assert.match(await preview.getText(), /carry_in/);
      await type(Key.ESCAPE);
      await driver.wait(until.stalenessOf(preview), 3000);
      const search = await find('[aria-label="Find a circuit"]');
      await search.sendKeys(...Array("fULL ad".length).fill(Key.BACK_SPACE));
      await driver.wait(async () => await search.getAttribute("value") === "", 3000);
      await placeButton.click();
      await driver.wait(until.elementLocated(By.css('[aria-label="Full adder preview"]')), 3000);
      await driver.actions().move(await point(530, y)).click().perform();
    } else {
      await driver.actions().move(await point(530, y)).doubleClick().perform();
      const item = await driver.wait(until.elementLocated(By.css(`#component-picker [data-place="${fullAdder.id}"]`)), 5000);
      await item.click();
    }
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(`adder${bit}`, Key.ENTER);
    await wire(`a${bit}`, "out", `adder${bit}`, "a");
    await wire(`b${bit}`, "out", `adder${bit}`, "b");
    await wire(`adder${bit}`, "sum", `s${bit}`, "in");
    if (bit > 0) {
      await focus(pin(`adder${bit - 1}`, "carry_out"));
      await type(Key.ENTER);
      await focus(pin(`adder${bit}`, "carry_in"));
      await type(Key.ENTER);
      await driver.wait(until.elementLocated(By.css(wireElement(`adder${bit}`, "carry_in"))), 5000);
    }
  }
  await place("INPUT", "Cin", 100, 635);
  await place("INPUT", "SpareCin", 255, 635);
  await place("OUTPUT", "Cout", 990, 555);
  await wire("Cin", "out", "adder0", "carry_in");
  await wire("adder3", "carry_out", "Cout", "in");
  const wiring = await routes();
  assert.equal(wiring.length, 17);
  const outputBits = async () => (await Promise.all(["s3", "s2", "s1", "s0", "Cout"].map(value))).join("");
  const toggle = (id) => click(`[data-component="${id}"] .switch-track`);
  for (const id of ["a0", "a1", "a2", "b0"]) await toggle(id);
  await driver.wait(async () => await outputBits() === "10000", 5000, "7 + 1 gives 1000 with carry 0");
  await toggle("a3");
  await driver.wait(async () => await outputBits() === "00001", 5000, "15 + 1 gives 0000 with carry 1");

  const original = await position("adder2");
  await focus('[data-component="adder2"] .component-handle');
  await type(Key.ARROW_RIGHT);
  await driver.wait(async () => await position("adder2") !== original, 5000, "move a placement before saving");
  const moved = await position("adder2");
  await showWorkspace(driver);
  const saved = await save("4-bit adder");
  assert.equal(saved.version, 2);
  assert.deepEqual(saved.netlist.components.filter(({ type }) => type === "SUBCIRCUIT"), [0, 1, 2, 3]
    .map((bit) => ({ id: `adder${bit}`, type: "SUBCIRCUIT", circuitId: fullAdder.id })));
  await reopen(saved.id);
  assert.equal(await position("adder2"), moved);
  assert.deepEqual(await routes(), wiring);
  assert.equal(await outputBits(), "00000");

  const client = new Client({ name: "flipflop-ripple-adder-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { FLIPFLOP_PAIRING_CODE: code },
  }));
  const inspect = () => client.callTool({ name: "inspect_circuit", arguments: { id: saved.id } });
  const inspected = await inspect();
  assert.deepEqual(inspected.structuredContent, { name: "4-bit adder", circuit: saved });
  const input_sequence = [{ a0: 1, a1: 1, a2: 1, b0: 1 }, { a3: 1 }, { b0: 0, Cin: 1 }];
  const zeroWithCarry = { s3: 0, s2: 0, s1: 0, s0: 0, Cout: 1 };
  const expected_outputs = [{ s3: 1, s2: 0, s1: 0, s0: 0, Cout: 0 }, zeroWithCarry, zeroWithCarry];
  const result = await client.callTool({ name: "test_circuit", arguments: { id: saved.id, input_sequence, expected_outputs } });
  assert.ok(!result.isError, JSON.stringify(result));
  assert.deepEqual(result.structuredContent, {
    id: saved.id, revision: saved.revision, dependency_revisions: { [fullAdder.id]: fullAdder.revision },
    passed: true, failed_steps: [],
    trace: expected_outputs.map((expected, step) => ({ step, actual: expected, expected, passed: true })),
  });

  const edit = {
    id: saved.id, base_revision: inspected.structuredContent.circuit.revision,
    from: { component: "SpareCin", pin: "out" }, to: { component: "adder0", pin: "carry_in" },
  };
  const rewire = (arguments_) => client.callTool({ name: "replace_wire_driver", arguments: arguments_ });
  const rewired = await rewire(edit);
  assert.ok(!rewired.isError, JSON.stringify(rewired));
  const { circuit: updated } = rewired.structuredContent;
  assert.notEqual(updated.revision, saved.revision);
  assert.deepEqual(updated.positions, saved.positions);
  const carryWire = updated.netlist.wires.find(({ to }) => to.component === "adder0" && to.pin === "carry_in");
  assert.deepEqual(carryWire, { from: edit.from, to: edit.to });

  const currentEdit = { ...edit, base_revision: updated.revision };
  const invalidName = await rewire({ ...currentEdit, to: { component: "adder0", pin: "missing_carry" } });
  assert.equal(invalidName.isError, true);
  assert.match(invalidName.content[0].text, /No wire drives adder0\.missing_carry/);
  const invalidDirection = await rewire({ ...currentEdit, from: { component: "adder0", pin: "a" } });
  assert.equal(invalidDirection.isError, true);
  assert.match(invalidDirection.content[0].text, /invalid output pin adder0\.a/);
  const stale = await rewire({ ...edit, from: { component: "Cin", pin: "out" } });
  assert.equal(stale.isError, true);
  assert.equal(stale.structuredContent.code, "save_conflict");
  assert.equal(stale.structuredContent.current_revision, updated.revision);
  assert.deepEqual((await inspect()).structuredContent, rewired.structuredContent);

  const rewiredTest = await client.callTool({ name: "test_circuit", arguments: {
    id: saved.id, input_sequence: [{ Cin: 1, SpareCin: 0 }, { Cin: 0, SpareCin: 1 }],
    expected_outputs: [{ s0: 0 }, { s0: 1 }],
  } });
  assert.ok(!rewiredTest.isError, JSON.stringify(rewiredTest));
  assert.equal(rewiredTest.structuredContent.revision, updated.revision);
  assert.equal(rewiredTest.structuredContent.passed, true, JSON.stringify(rewiredTest.structuredContent.trace));

  await reopen(saved.id);
  assert.equal(await position("adder2"), moved);
  assert.deepEqual(await routes(), wiring.map((route) => route === "Cin.out → adder0.carry_in"
    ? "SpareCin.out → adder0.carry_in" : route));
  await toggle("Cin");
  await driver.wait(async () => await value("Cin") === "1", 5000);
  assert.equal(await outputBits(), "00000", "the former carry input no longer drives the sum");
  await toggle("Cin");
  await toggle("SpareCin");
  await driver.wait(async () => await outputBits() === "00010", 5000, "the replacement carry input drives the sum");

  for (const id of ["a0", "a1", "a2", "a3"]) await toggle(id);
  await driver.wait(async () => await outputBits() === "00001", 5000, "15 + 0 + carry gives 0000 with carry 1");
  const savedWiring = await routes();
  await focus('[data-component="adder2"] .component-handle');
  await type(Key.ARROW_RIGHT);
  await driver.wait(async () => await position("adder2") !== moved, 5000, "move a placement without saving");
  const unsavedPosition = await position("adder2");
  await place("OUTPUT", "draftProbe", 1020, 245);
  await wire("SpareCin", "out", "draftProbe", "in");
  const unsavedWiring = await routes();
  assert.equal(unsavedWiring.length, savedWiring.length + 1);

  const childEdit = { id: fullAdder.id, base_revision: fullAdder.revision, to: { component: "sum", pin: "in" } };
  const childChanged = await rewire({ ...childEdit, from: { component: "xor_ab", pin: "out" } });
  assert.ok(!childChanged.isError, JSON.stringify(childChanged));
  const freshTest = await client.callTool({ name: "test_circuit", arguments: {
    id: saved.id, input_sequence: [{ a0: 1, a1: 1, a2: 1, a3: 1, SpareCin: 1 }],
    expected_outputs: [{ s3: 1, s2: 1, s1: 1, s0: 1, Cout: 1 }],
  } });
  assert.ok(!freshTest.isError, JSON.stringify(freshTest));
  assert.equal(freshTest.structuredContent.passed, true, JSON.stringify(freshTest.structuredContent.trace));
  assert.equal(freshTest.structuredContent.revision, updated.revision);
  const newChildRevision = childChanged.structuredContent.circuit.revision;
  assert.deepEqual(freshTest.structuredContent.dependency_revisions, { [fullAdder.id]: newChildRevision });
  assert.equal(await outputBits(), "00001");
  await circuitAction(driver, "Refresh subcircuits");
  await driver.wait(async () => await outputBits() === "11111", 5000, "refresh changes all four sum bits");
  assert.deepEqual(await routes(), unsavedWiring);
  assert.equal(await position("adder2"), unsavedPosition);
  const undo = await driver.findElement(By.css('button[aria-label="Undo"]'));
  await undo.click();
  await driver.wait(async () => (await routes()).length === savedWiring.length, 5000, "refresh keeps the wiring undo step");
  await undo.click();
  await driver.wait(async () => (await findAll('[data-component="draftProbe"]')).length === 0, 5000);
  await undo.click();
  await driver.wait(async () => await position("adder2") === moved, 5000, "refresh keeps the layout undo step");
  assert.equal(await outputBits(), "11111");

  const restored = await rewire({ ...childEdit, base_revision: newChildRevision, from: { component: "xor_sum", pin: "out" } });
  assert.ok(!restored.isError, JSON.stringify(restored));
  await circuitAction(driver, "Refresh subcircuits");
  await driver.wait(async () => await outputBits() === "00001", 5000, "refresh restores the original sum");

  if (process.env.MEASURE_WIRE_TARGETS) {
    await place("OUTPUT", "probe", 990, 395);
    const source = pin("adder3", "carry_out");
    const target = pin("probe", "in");
    const samples = [];
    for (let index = 0; index < 9; index++) {
      await driver.executeScript(`
        const [source, target] = arguments;
        window.wireTargetMs = null;
        source.addEventListener("pointerdown", () => {
          const started = performance.now();
          const observer = new MutationObserver(() => {
            if (target.dataset.target !== "compatible") return;
            observer.disconnect();
            requestAnimationFrame(() => { window.wireTargetMs = performance.now() - started; });
          });
          observer.observe(target, { attributes: true, attributeFilter: ["data-target"] });
        }, { capture: true, once: true });
      `, await find(source), await find(target));
      await click(source);
      samples.push(await driver.wait(() => driver.executeScript("return window.wireTargetMs"), 5000));
      await type(Key.ESCAPE);
      await driver.wait(async () => (await findAll(target + '[data-target="compatible"]')).length === 0, 5000);
    }
    const browserVersion = (await driver.getCapabilities()).get("browserVersion");
    t.diagnostic(`Firefox ${browserVersion}, wire target times in ms: ${samples.map((sample) => sample.toFixed(1)).join(", ")}`);
    await undo.click();
    await driver.wait(async () => (await findAll('[data-component="probe"]')).length === 0, 5000);
  }

  await driver.navigate().refresh();
  await connect();
  await click("#workspace-close");
  const leftInputs = ["a0", "a1", "a2", "a3", "Cin"];
  const rightInputs = ["b0", "b1", "b2", "b3", "SpareCin"];
  const outputs = ["s0", "s1", "s2", "s3", "Cout"];
  for (let row = 0; row < outputs.length; row++) {
    const y = 110 + row * 120;
    await place("INPUT", leftInputs[row], 100, y);
    await place("INPUT", rightInputs[row], 255, y);
    await place("OUTPUT", outputs[row], 920, y);
  }
  await driver.actions().move(await point(530, 240)).doubleClick().perform();
  const adderChoice = await driver.wait(until.elementLocated(By.css(`#component-picker [data-place="${saved.id}"]`)), 5000);
  await adderChoice.click();
  await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
  await type("ripple", Key.ENTER);
  const exposed = async () => Promise.all((await findAll('[data-component="ripple"] [data-pin]'))
    .map((element) => element.getAttribute("aria-label")));
  const inputs = [...leftInputs, ...rightInputs];
  const pinLabels = [
    ...inputs.map((id) => `ripple.${id} input pin`), ...outputs.map((id) => `ripple.${id} output pin`),
  ].sort();
  assert.deepEqual((await exposed()).sort(), pinLabels);
  for (const id of inputs) await wire(id, "out", "ripple", id);
  for (const id of outputs) await wire("ripple", id, id, "in");
  const nestedWiring = await routes();
  await showWorkspace(driver);
  const nested = await save("Nested adder");
  assert.equal(nested.version, 2);
  assert.deepEqual(nested.netlist.components.find(({ id }) => id === "ripple"), {
    id: "ripple", type: "SUBCIRCUIT", circuitId: saved.id,
  });
  await reopen(nested.id);
  assert.deepEqual((await exposed()).sort(), pinLabels);
  assert.deepEqual(await routes(), nestedWiring);
  for (const id of ["a0", "a1", "a2", "b0"]) await toggle(id);
  await driver.wait(async () => await outputBits() === "10000", 5000, "nested 7 + 1 gives 1000 with carry 0");
  const nestedResult = await client.callTool({ name: "test_circuit", arguments: {
    id: nested.id, input_sequence: [input_sequence[0], input_sequence[1], { b0: 0, SpareCin: 1 }], expected_outputs,
  } });
  assert.ok(!nestedResult.isError, JSON.stringify(nestedResult));
  assert.deepEqual(nestedResult.structuredContent, {
    id: nested.id, revision: nested.revision,
    dependency_revisions: { [saved.id]: updated.revision, [fullAdder.id]: restored.structuredContent.circuit.revision },
    passed: true, failed_steps: [],
    trace: expected_outputs.map((expected, step) => ({ step, actual: expected, expected, passed: true })),
  });

  await reopen(fullAdder.id);
  await openSavedLibrary(driver);
  for (const [id, reason] of [
    [fullAdder.id, "This is the circuit you are editing"], [saved.id, "contains this circuit"], [nested.id, "contains this circuit"],
  ]) {
    await click(`[data-saved-circuit="${id}"]`);
    await driver.wait(until.elementTextContains(await find("#library-saved"), reason), 5000, reason);
    assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false,
      "the open circuit, its parent and its indirect dependent cannot be placed");
    const detailText = await (await find('section[aria-label="Saved circuit"]')).getText();
    assert.match(detailText, id === fullAdder.id ? /inside itself/ : /would create a cycle/,
      "the placement reason distinguishes self from direct and indirect recursion");
    assert.doesNotMatch(detailText, /clock or flip-flop/, "a recursion blocker does not claim sequential components");
  }
  await reopen(saved.id);
  await driver.actions().move(await point(900, 200)).doubleClick().perform();
  await driver.wait(until.elementLocated(By.css(`#component-picker [data-place="${fullAdder.id}"]`)), 5000);
  assert.equal((await findAll(`#component-picker [data-place="${nested.id}"]`)).length, 0);
  await type(Key.ESCAPE);
  const externallyChanged = await rewire({
    ...currentEdit, from: { component: "Cin", pin: "out" },
  });
  assert.ok(!externallyChanged.isError, JSON.stringify(externallyChanged));
  await click('[data-component="adder2"] .component-handle');
  await circuitAction(driver, "Refresh subcircuits");
  await driver.wait(until.elementTextContains(await find("#status"), "Subcircuits refreshed"), 5000);
  assert.deepEqual(await routes(), savedWiring);
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-save")), 5000);
  await click("#workspace-save");
  await driver.wait(until.elementTextContains(
    await driver.wait(until.elementLocated(By.id("workspace-error")), 5000), "Save conflict",
  ), 5000);
});

test("Firefox opens a broken linked circuit and repairs stale wires individually", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-repair-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const childId = randomUUID();
  const parentId = randomUUID();
  const childPath = join(workspace, "Buffer.json");
  const wire = (source, output, target, input) => ({
    from: { component: source, pin: output }, to: { component: target, pin: input },
  });
  async function saveChild(input, output) {
    await writeFile(childPath, JSON.stringify({
      version: 1, id: childId, revision: randomUUID(),
      positions: { [input]: { x: 100, y: 120 }, [output]: { x: 550, y: 120 } },
      netlist: {
        components: [{ id: input, type: "INPUT" }, { id: output, type: "OUTPUT" }],
        wires: [wire(input, "out", output, "in")],
      },
    }));
  }
  await writeFile(join(workspace, "Parent.json"), JSON.stringify({
    version: 2, id: parentId, revision: randomUUID(),
    positions: { source: { x: 100, y: 160 }, buffer: { x: 350, y: 160 }, result: { x: 700, y: 160 } },
    netlist: {
      components: [{ id: "source", type: "INPUT", initial: 1 },
        { id: "buffer", type: "SUBCIRCUIT", circuitId: childId }, { id: "result", type: "OUTPUT" }],
      wires: [wire("source", "out", "buffer", "dataIn"), wire("buffer", "dataOut", "result", "in")],
    },
  }));
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, type, value } = await openEditor(t);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await click("#workspace-close");
  await openSaved(driver, parentId);
  const status = await find("#status");
  const expectStatus = (message) => driver.wait(until.elementTextContains(status, message), 5000);
  const routeSelectors = [wireElement("buffer", "dataIn"), wireElement("result", "in")];
  const checkVisibleRoutes = async () => {
    for (const selector of routeSelectors) {
      assert.match(await (await find(`${selector} .wire-line`)).getAttribute("d"), /^M /);
    }
  };
  await expectStatus(`missing saved circuit "${childId}" for subcircuit buffer`);
  assert.match(await (await find("#status .report-error[role=alert]")).getText(), /Simulation paused/);
  await checkVisibleRoutes();
  assert.equal(await value("result"), "X");
  await showSignals(driver);
  assert.equal(await (await find('#signal-inputs button')).isEnabled(), false);
  assert.match(await (await find('#signal-inputs')).getText(), /—/);
  const outputs = await find("#signals");
  assert.match(await outputs.getText(), /Simulation unavailable/);
  await click("#signals-toggle");
  assert.deepEqual(await namedOutputs(driver), { result: "—" });
  assert.equal((await findAll("#reset-simulation")).length, 0, "Reset is not offered while simulation is unavailable");

  await saveChild("dataIn", "dataOut");
  await circuitAction(driver, "Refresh subcircuits");
  await driver.wait(async () => await value("result") === "1", 5000, "the restored definition resumes simulation");
  await showSignals(driver);
  assert.doesNotMatch(await outputs.getText(), /Simulation unavailable/);
  assert.deepEqual(await namedOutputs(driver), { result: "1" });
  assert.equal(await (await find('#signal-inputs button')).isEnabled(), true);
  await click("#signals-toggle");

  await saveChild("replacementIn", "replacementOut");
  await circuitAction(driver, "Refresh subcircuits");
  await expectStatus("invalid input pin buffer.dataIn");
  await checkVisibleRoutes();
  const removeWire = async (selector) => {
    const route = await find(selector);
    await focusWire(driver, route);
    await type(Key.ENTER);
    const deleteAction = await find('#selection-actions [data-action="delete"]');
    await driver.wait(until.elementIsVisible(deleteAction), 5000);
    await type(Key.DELETE);
    await driver.wait(until.stalenessOf(route), 5000);
  };
  await removeWire(routeSelectors[0]);
  await expectStatus("invalid output pin buffer.dataOut");
  await removeWire(routeSelectors[1]);
  assert.equal((await findAll("[data-wire-to]")).length, 0);
  assert.equal(await (await find("#reset-simulation")).isEnabled(), true);
  assert.equal(await value("source"), "1");
});

async function saveAdderForAlu(code) {
  const save = async (name, components, connections) => {
    const wires = connections.map(([from, port, to, pin]) => ({ from: { component: from, pin: port }, to: { component: to, pin } }));
    const positions = Object.fromEntries(components.map(({ id }, index) => [id, { x: 90 + index * 36, y: 120 }]));
    const response = await fetch(`${companionUrl}/circuits`, {
      method: "POST",
      headers: { authorization: `Bearer ${code}`, "content-type": "application/json" },
      body: JSON.stringify({ name, netlist: { components, wires }, positions }),
    });
    assert.equal(response.status, 201);
    return (await response.json()).circuit;
  };
  const full = await save("Full adder", [
    ["a", "INPUT"], ["b", "INPUT"], ["carry_in", "INPUT"], ["xor_ab", "XOR"], ["and_ab", "AND"],
    ["xor_sum", "XOR"], ["and_carry", "AND"], ["or_carry", "OR"], ["sum", "OUTPUT"], ["carry_out", "OUTPUT"],
  ].map(([id, type]) => ({ id, type })), [
    ["a", "out", "xor_ab", "a"], ["b", "out", "xor_ab", "b"], ["a", "out", "and_ab", "a"], ["b", "out", "and_ab", "b"],
    ["xor_ab", "out", "xor_sum", "a"], ["carry_in", "out", "xor_sum", "b"], ["xor_sum", "out", "sum", "in"],
    ["xor_ab", "out", "and_carry", "a"], ["carry_in", "out", "and_carry", "b"], ["and_ab", "out", "or_carry", "a"],
    ["and_carry", "out", "or_carry", "b"], ["or_carry", "out", "carry_out", "in"],
  ]);
  const parts = [{ id: "Cin", type: "INPUT" }, { id: "Cout", type: "OUTPUT" }];
  const wires = [["Cin", "out", "add0", "carry_in"], ["add3", "carry_out", "Cout", "in"]];
  for (const bit of [0, 1, 2, 3]) {
    parts.push({ id: `add${bit}`, type: "SUBCIRCUIT", circuitId: full.id },
      { id: `a${bit}`, type: "INPUT" }, { id: `b${bit}`, type: "INPUT" }, { id: `s${bit}`, type: "OUTPUT" });
    wires.push([`a${bit}`, "out", `add${bit}`, "a"], [`b${bit}`, "out", `add${bit}`, "b"], [`add${bit}`, "sum", `s${bit}`, "in"]);
    if (bit) wires.push([`add${bit - 1}`, "carry_out", `add${bit}`, "carry_in"]);
  }
  return { full, adder: await save("4-bit adder", parts, wires) };
}

test("Firefox builds a bus ALU and tests its placement through MCP", { timeout: 120_000 }, async (t) => {
  const { code, client, driver, find, click, place, placeSaved, wire, value, setValue, save, reopen, connect } =
    await openSharedEditor(t, undefined, { largeSheet: true });
  const { full, adder } = await saveAdderForAlu(code);
  await click('[aria-label="Close library"]');
  await place("BUS_INPUT", "A", 85, 110);
  await place("BUS_INPUT", "B", 85, 315);
  await place("INPUT", "Select", 85, 495);
  await place("LOW", "zero", 85, 615);
  await place("SPLIT", "splitA", 245, 110);
  await place("SPLIT", "splitB", 245, 315);
  await place("NOT", "add_mode", 245, 530);
  await placeSaved(adder.id, "adder", 430, 215);
  await place("JOIN", "join", 1025, 315);
  await place("BUS_OUTPUT", "Result", 1165, 315);
  await wire("A", "out", "splitA", "in");
  await wire("B", "out", "splitB", "in");
  await wire("Select", "out", "add_mode", "in");
  await wire("zero", "out", "adder", "Cin");
  await wire("join", "out", "Result", "in");
  for (const bit of [0, 1, 2, 3]) {
    const y = 110 + bit * 130;
    await place("AND", `and${bit}`, 430, [110, 415, 505, 595][bit]);
    await place("AND", `sum${bit}`, 610, y);
    await place("AND", `logic${bit}`, 750, y);
    await place("OR", `result${bit}`, 890, y);
  }
  for (const bit of [0, 1, 2, 3]) {
    await wire("splitA", `bit${bit}`, "adder", `a${bit}`);
    await wire("splitB", `bit${bit}`, "adder", `b${bit}`);
    await wire("splitA", `bit${bit}`, `and${bit}`, "a");
    await wire("splitB", `bit${bit}`, `and${bit}`, "b");
    await wire("adder", `s${bit}`, `sum${bit}`, "a");
    await wire("add_mode", "out", `sum${bit}`, "b");
    await wire(`and${bit}`, "out", `logic${bit}`, "a");
    await wire("Select", "out", `logic${bit}`, "b");
    await wire(`sum${bit}`, "out", `result${bit}`, "a");
    await wire(`logic${bit}`, "out", `result${bit}`, "b");
    await wire(`result${bit}`, "out", "join", `bit${bit}`);
  }
  const expectValue = (expected) => driver.wait(async () => await value("Result") === expected, 5000, `ALU result should be ${expected}`);
  const toggle = () => click('[data-component="Select"] .switch-track');
  await setValue("A", "Value", "0111");
  await setValue("B", "Value", "0001");
  await expectValue("1000");
  await toggle();
  await expectValue("0001");
  await setValue("A", "Value", "1111");
  await toggle();
  await expectValue("0000");
  const alu = await save("4-bit ALU");
  await reopen(alu.id);
  const run = (id) => client.callTool({ name: "test_circuit", arguments: {
    id,
    input_sequence: [{ A: "0111", B: "0001", Select: 0 }, { Select: 1 }, { A: "1111", Select: 0 }],
    expected_outputs: [{ Result: "1000" }, { Result: "0001" }, { Result: "0000" }],
  } });
  const tested = await run(alu.id);
  assert.ok(tested.structuredContent?.passed, JSON.stringify(tested));

  await driver.navigate().refresh();
  await connect();
  await place("BUS_INPUT", "A", 145, 145);
  await place("BUS_INPUT", "B", 145, 265);
  await place("INPUT", "Select", 145, 395);
  await placeSaved(alu.id, "alu", 510, 210);
  await place("BUS_OUTPUT", "Result", 840, 210);
  await wire("A", "out", "alu", "A");
  await wire("B", "out", "alu", "B");
  await wire("Select", "out", "alu", "Select");
  await wire("alu", "Result", "Result", "in");
  const parent = await save("ALU parent");
  await reopen(parent.id);
  const nested = await run(parent.id);
  assert.ok(nested.structuredContent?.passed, JSON.stringify(nested));
  assert.deepEqual(nested.structuredContent.dependency_revisions, {
    [alu.id]: alu.revision, [adder.id]: adder.revision, [full.id]: full.revision,
  });
  const replaced = await client.callTool({ name: "replace_wire_driver", arguments: {
    id: parent.id, base_revision: parent.revision,
    from: { component: "Select", pin: "out" }, to: { component: "alu", pin: "A" },
  } });
  assert.equal(replaced.isError, true);
  assert.match(replaced.content[0].text, /1 bits.*4 bits/);
  assert.equal((await run(parent.id)).structuredContent.revision, parent.revision);
  assert.equal(await (await find(pin("alu", "Result"))).getAttribute("data-width"), "4");
});

async function expectPlacements(find, count, parents) {
  const placements = await find('#subcircuit-navigation [role="status"]');
  const text = await placements.getText();
  assert.match(text, count === 1 ? /\b1 placement\b/ : new RegExp(`\\b${count} placements\\b`));
  assert.match(text, /\b(sav(e|es|ed|ing)|chang(e|es|ed|ing)|updat(e|es|ed|ing))\b/i, `"${text}" says what a save does`);
  assert.match(text, /\b(all|every|each)\b/i, `"${text}" says that a save reaches every use`);
  assert.match(await placements.getAttribute("title"), parents);
}

test("Firefox steps, plays, and reprograms the shipped 4-bit CPU and MCP verifies both programs", { timeout: 90_000 }, async (t) => {
  const example = new URL("../../examples/4-bit-cpu/", import.meta.url);
  const { driver, find, findAll, click, type, chord, value, reopen, wire, disconnect, client, readCircuit, save } = await openSharedEditor(t, example);
  const cpu = await readCircuit("4-bit CPU");
  const program = await readCircuit("CPU Program");
  const reset = { Accumulator: "0000", PC: "00", Halted: 0 };
  const trace = (afterAdd, afterAnd) => [
    { Accumulator: "1110", PC: "01", Halted: 0 },
    { Accumulator: "1110", PC: "01", Halted: 0 },
    { Accumulator: afterAdd, PC: "10", Halted: 0 },
    { Accumulator: afterAdd, PC: "10", Halted: 0 },
    { Accumulator: afterAnd, PC: "11", Halted: 0 },
    { Accumulator: afterAnd, PC: "11", Halted: 0 },
    { Accumulator: afterAnd, PC: "11", Halted: 1 },
    { Accumulator: afterAnd, PC: "11", Halted: 1 },
    { Accumulator: afterAnd, PC: "11", Halted: 1 },
  ];

  const expectState = (expected, step) => driver.wait(async () => {
    const outputs = await namedOutputs(driver);
    return Object.entries(expected).every(([id, signal]) => outputs[id] === String(signal))
      && await value("Clock") === String(step % 2);
  }, 5000, `clock step ${step} should show ${JSON.stringify(expected)} in Outputs`, 25);
  const stepThrough = async (expectations) => {
    await click("#reset-simulation");
    await expectState(reset, 0);
    for (const [index, expected] of expectations.entries()) {
      await type("c");
      await expectState(expected, index + 1);
    }
  };
  const testCircuit = async (expectations, programRevision) => {
    const result = await client.callTool({ name: "test_circuit", arguments: {
      id: cpu.id, input_sequence: expectations.map(() => ({})), expected_outputs: expectations,
    } });
    const tested = result.structuredContent;
    assert.ok(tested?.passed, JSON.stringify(result));
    assert.equal(tested.id, cpu.id);
    assert.equal(tested.revision, cpu.revision);
    assert.equal(tested.dependency_revisions[program.id], programRevision);
    assert.deepEqual(tested.trace, expectations.map((expected, step) => ({ step, actual: expected, expected, passed: true })));
  };

  await reopen(cpu.id);
  assert.deepEqual(await namedOutputs(driver), { Accumulator: "0000", PC: "00", Halted: "0" });
  await showSignals(driver);
  const panel = await find("#signals");
  const panelPosition = await panel.getRect();
  const scrollLeft = await driver.executeScript(`
    const viewport = document.querySelector('#canvas-scroll');
    viewport.scrollLeft = viewport.scrollWidth;
    return viewport.scrollLeft;
  `);
  assert.ok(scrollLeft > 0, "the CPU canvas scrolled");
  assert.deepEqual(await panel.getRect(), panelPosition, "Signals stays in place beside the canvas");
  assert.equal(await panel.isDisplayed(), true);
  await click('[aria-label="Fit circuit"]');
  await expectIdentity(find, "4-bit CPU", "Saved");
  const originalTrace = trace("0011", "0010");
  await stepThrough(originalTrace);
  await testCircuit(originalTrace, program.revision);
  await click("#reset-simulation");
  await expectState(reset, 0);

  const playback = await find("#clock-playback");
  const manualStep = await find("#step-clock");
  const focused = async () => (await driver.switchTo().activeElement()).getAttribute("id");
  await chord(Key.TAB, Key.SHIFT);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("title"), "Open signal history");
  await chord(Key.TAB, Key.SHIFT);
  assert.equal(await focused(), "step-clock");
  await chord(Key.TAB, Key.SHIFT);
  assert.equal(await focused(), "clock-playback");
  await type(Key.SPACE);
  await expectName(driver, playback, "Pause");
  assert.equal(await manualStep.getAttribute("aria-disabled"), "true");
  await expectState(originalTrace[0], 1);
  await type(Key.SPACE);
  await expectName(driver, playback, "Play");
  assert.equal(await focused(), "clock-playback", "pausing keeps keyboard focus on the control");
  await expectIdentity(find, "4-bit CPU", "Saved");
  assert.notEqual(await manualStep.getAttribute("aria-disabled"), "true");
  await driver.sleep(650);
  await expectState(originalTrace[0], 1);
  await manualStep.click();
  await expectState(originalTrace[1], 2);

  await playback.click();
  await expectState(originalTrace[6], 7);
  await expectState(originalTrace[7], 8);
  await expectState(originalTrace[8], 9);
  await expectName(driver, playback, "Pause");
  await type("r");
  await expectName(driver, playback, "Play");
  await driver.sleep(650);
  await expectState(reset, 0);

  const handle = (id) => find(`[data-component="${id}"] .component-handle`);
  const position = (id) => find(`[data-component="${id}"]`).then((part) => part.getAttribute("transform"));
  const focus = async (element) => driver.executeScript("arguments[0].focus()", await element);
  const openProgram = async (operand) => {
    await focus(handle("Program"));
    await type(Key.ENTER, "o");
    await driver.wait(until.elementLocated(By.id("subcircuit-back")), 5000, "open the selected Program placement");
    await driver.wait(async () => (await namedOutputs(driver)).Operand === operand, 5000, `show Program Operand ${operand}`);
  };
  const backToCpu = async () => {
    await click("#subcircuit-back");
    await driver.wait(until.elementLocated(By.css('[data-component="Program"]')), 5000, "return to the CPU draft");
    await driver.wait(async () => (await find("#status")).getText().then((text) => text === "Program selected."), 5000,
      "restore the Program placement selection");
  };
  const scroll = (...coordinates) => driver.executeScript(`
    const viewport = document.querySelector('#canvas-scroll');
    if (arguments.length) viewport.scrollBy(arguments[0], arguments[1]);
    return [viewport.scrollLeft, viewport.scrollTop];
  `, ...coordinates);

  const originalClock = await position("Clock");
  await focus(handle("Clock"));
  await type(Key.ARROW_RIGHT, "c");
  await expectState(originalTrace[0], 1);
  const movedClock = await position("Clock");
  assert.notEqual(movedClock, originalClock);
  const warnsOnLeave = () => driver.executeScript(
    'return !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));',
  );
  assert.equal(await warnsOnLeave(), true, "the CPU layout edit is unsaved");
  await focus(handle("Program"));
  const savedScroll = await scroll(15, 10);
  assert.ok(savedScroll[0] > 0, "the parent viewport moved before opening Program");
  await type(Key.ENTER, "o");
  await driver.wait(until.elementLocated(By.id("subcircuit-back")), 5000);
  await expectPlacements(find, 1, /Used in 4-bit CPU \(1\)/);
  assert.deepEqual(await namedOutputs(driver), { Opcode: "01", Operand: "0101" });
  await focus(handle("Zero"));
  await type(Key.ARROW_RIGHT);
  const layoutSave = await save("CPU Program", { updating: true });
  assert.notEqual(layoutSave.revision, program.revision);
  assert.notDeepEqual(layoutSave.positions.Zero, program.positions.Zero);
  assert.deepEqual(layoutSave.netlist, program.netlist);
  await backToCpu();
  await expectState(originalTrace[0], 1);
  assert.equal(await position("Clock"), movedClock);
  assert.deepEqual(await scroll(), savedScroll);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("class"), "component-handle");
  await chord("z", process.platform === "darwin" ? Key.COMMAND : Key.CONTROL);
  assert.equal(await position("Clock"), originalClock);
  assert.equal(await warnsOnLeave(), false, "clock steps and undoing the layout edit leave the CPU saved");
  await chord("z", Key.SHIFT, process.platform === "darwin" ? Key.COMMAND : Key.CONTROL);
  assert.equal(await position("Clock"), movedClock);
  await openProgram("0101");

  await disconnect("AddWord", "bit0");
  await wire("Zero", "out", "AddWord", "bit0");
  await disconnect("AddWord", "bit1");
  await wire("One", "out", "AddWord", "bit1");
  await backToCpu();
  await stepThrough(originalTrace);
  assert.equal(await position("Clock"), movedClock);
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
  assert.equal(await (await find("#workspace-draft-status")).getText(), "Unsaved changes");
  await click("#workspace-close");
  await expectRowStatus(driver, { [cpu.id]: "Unsaved changes", [program.id]: "Unsaved changes" });
  await reopen(program.id);
  assert.equal(await driver.executeScript('document.querySelector("#subcircuit-back")'), null);
  assert.match(await (await find(`${wireElement("AddWord", "bit0")} title`)).getAttribute("textContent"), /^Zero\.out → AddWord\.bit0,/);
  assert.match(await (await find(`${wireElement("AddWord", "bit1")} title`)).getAttribute("textContent"), /^One\.out → AddWord\.bit1,/);
  await reopen(cpu.id);
  await openProgram("1110");
  const updated = await save("CPU Program", { updating: true });
  assert.equal(updated.id, program.id);
  assert.notEqual(updated.revision, layoutSave.revision);
  assert.equal(await warnsOnLeave(), true, "the inactive CPU draft is still unsaved");
  await showWorkspace(driver);
  await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
  assert.equal(await (await find("#workspace-draft-status")).getText(), "Saved");
  await click("#workspace-close");
  await expectRowStatus(driver, { [cpu.id]: "Unsaved changes", [program.id]: "" });

  await backToCpu();
  await expectRestartNotice({ driver, find });
  await expectState(reset, 0);
  assert.equal(await position("Clock"), movedClock);
  const updatedTrace = trace("0100", "0100");
  await stepThrough(updatedTrace);
  await testCircuit(updatedTrace, updated.revision);
  await click("#clock-playback");
  await reopen(program.id);
  assert.equal((await findAll("#clock-playback")).length, 0, "Program has no clock");
  await reopen(cpu.id);
  await expectName(driver, await find("#clock-playback"), "Play", "returning to the CPU leaves playback paused");
});

test("Firefox navigates nested placements and returns to each draft's own view", { timeout: 90_000 }, async (t) => {
  const example = new URL("../../examples/4-bit-cpu/", import.meta.url);
  const editor = await openSharedEditor(t, example);
  const { driver, find, click, type, chord, value, place, placeSaved, reopen, readCircuit, save } = editor;
  const { viewOf, expectView, select, openSelected, openPlacement, backTo, zoomToward, pan } = circuitNavigation(editor);
  const cpu = await readCircuit("4-bit CPU");
  const program = await readCircuit("CPU Program");

  await place("CLOCK", "MyClock", 120, 160);
  await placeSaved(program.id, "MyProgram", 450, 180);
  await click("#step-clock");
  assert.equal(await value("MyClock"), "1");
  await zoomToward("MyProgram");
  await select("MyProgram");
  const untitledView = await viewOf("MyProgram");
  await openSelected("CPU Program");
  assert.equal(await (await find("#subcircuit-back")).getAttribute("aria-label"), "Back to Untitled circuit");
  await expectPlacements(find, 1, /Used in 4-bit CPU \(1\)/);

  const fittedProgram = await viewOf("One");
  await pan(-140, -90);
  const programView = await viewOf("One");
  assert.ok(Math.hypot(programView.x - fittedProgram.x + 140, programView.y - fittedProgram.y + 90) < 2, "pan CPU Program");
  await driver.executeScript("arguments[0].focus({ preventScroll: true })", await find('[data-component="Zero"] .component-handle'));
  const zero = await find('[data-component="Zero"]');
  const originalZero = await zero.getAttribute("transform");
  await type(Key.ARROW_RIGHT);
  const movedZero = await zero.getAttribute("transform");
  assert.notEqual(movedZero, originalZero);
  await backTo("MyProgram");
  await expectView("MyProgram", untitledView, "Back returns to the zoomed region of the untitled parent");
  assert.equal(await value("MyClock"), "1");

  await reopen(cpu.id);
  await openPlacement("Program", "CPU Program");
  await expectView("One", programView, "the CPU's placement reuses the CPU Program view");
  assert.equal(await (await find('[data-component="Zero"]')).getAttribute("transform"), movedZero);
  await chord("z", process.platform === "darwin" ? Key.COMMAND : Key.CONTROL);
  assert.equal(await (await find('[data-component="Zero"]')).getAttribute("transform"), originalZero);
  await backTo("Program");

  await zoomToward("ALU");
  await select("ALU");
  const cpuView = await viewOf("ALU");
  await openSelected("4-bit ALU");
  await click('[aria-label="Zoom out"]');
  await select("Adder");
  const aluView = await viewOf("Adder");
  await openSelected("4-bit adder");
  await openPlacement("add0", "Full adder");
  await expectPlacements(find, 4, /Used in 4-bit adder \(4\).*dependent circuits/s);
  await backTo("add0");
  await backTo("Adder");
  await expectView("Adder", aluView, "Back restores the 4-bit ALU view");
  await backTo("ALU");
  await expectView("ALU", cpuView, "Back restores the 4-bit CPU view");

  await openSelected("4-bit ALU");
  await reopen(program.id);
  assert.equal(await driver.executeScript('return document.querySelector("#subcircuit-back")'), null);
  await expectView("One", programView, "the library reopens CPU Program at its view");
  await openListedDraft(driver, "Untitled circuit");
  assert.equal(await (await find('[data-component="MyProgram"]')).isDisplayed(), true);
  await expectView("MyProgram", untitledView, "the library reopens the untitled draft at its view");
  await click('[aria-label="Fit circuit"]');
  assert.equal(await value("MyClock"), "0", "reopening the draft from the library starts a fresh run");
  await reopen(cpu.id);
  await expectView("ALU", cpuView, "the library reopens the 4-bit CPU at its view");
  await expectIdentity(find, "4-bit CPU", "Saved");
  const resaved = await save("4-bit CPU", { updating: true });
  assert.deepEqual(Object.keys(resaved).sort(), Object.keys(cpu).sort(), "a view is never saved with the circuit");
  assert.deepEqual([resaved.netlist, resaved.positions], [cpu.netlist, cpu.positions]);
});

test("Firefox jumps from One of eight to the paused Crossroads through the selected Lights placement", { timeout: 60_000 }, async (t) => {
  const editor = await openSharedEditor(t, new URL("../../examples/crossroads/", import.meta.url), { library: false });
  const { driver, find, click, type, reopen, readCircuit } = editor;
  const { openPlacement, select, openSelected, zoomToward, viewOf, expectView } = circuitNavigation(editor);
  await reopen((await readCircuit("Crossroads")).id);
  const original = await placeOf(find, "Clock");
  const moved = await nudge(editor, "Clock");
  await click("#step-clock");
  await driver.wait(async () => (await namedOutputs(driver)).Countdown === "110", 3000, "Crossroads advances one tick");
  const outputs = await namedOutputs(driver);
  await zoomToward("DownLights");
  await select("DownLights");
  const view = await viewOf("DownLights");
  await openSelected("Lights");
  const changedLight = await nudge(editor, "Turn");
  await openPlacement("When", "One of eight");
  const changedDecoder = await nudge(editor, "Number");
  assert.match(await (await find("header")).getText(), /DownLights.*When/s);
  await driver.findElement(By.xpath('//header//button[contains(., "Crossroads")]')).click();
  await circuitOpened(driver, "Crossroads");
  await expectIdentity(find, "Crossroads", "Unsaved changes");
  assert.equal(await (await find("#status")).getText(), "DownLights selected.");
  await expectView("DownLights", view, "returning two levels restores the same view");
  assert.deepEqual(await namedOutputs(driver), outputs, "the clocked circuit resumes where it paused");
  assert.equal(await placeOf(find, "Clock"), moved);
  await undoEdit(driver);
  assert.equal(await placeOf(find, "Clock"), original);
  await openPlacement("AcrossLights", "Lights");
  assert.equal(await placeOf(find, "Turn"), changedLight, "a different placement opens the same draft");
  await openPlacement("When", "One of eight");
  assert.equal(await placeOf(find, "Number"), changedDecoder);

  await expectPlacements(find, 2, /Lights \(1\).*Street \(1\)/);
  await click("#subcircuit-navigation button");
  const uses = await (await find("dialog[open]")).getText();
  assert.match(uses, /Used by/);
  for (const name of ["Lights", "Street"]) assert.match(uses, new RegExp(name + "\\D*1\\b"));
  assert.doesNotMatch(uses, /Crossroads/);
  await type(Key.ESCAPE);
  await reopen((await readCircuit("Street")).id);
  await circuitAction(driver, "Used by");
  assert.match(await (await find("dialog[open]")).getText(), /Crossroads\D*2\b/);
});

test("Firefox opens a placement with the parent's live bus and floating pin, and restores them after local edits", { timeout: 45_000 }, async (t) => {
  const child = {
    version: 3, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [{ id: "Data", type: "INPUT", width: 4, initial: "0000" }, { id: "Enable", type: "INPUT", initial: 1 },
        { id: "Word", type: "OUTPUT", width: 4 }, { id: "On", type: "OUTPUT" }],
      wires: [{ from: { component: "Data", pin: "out" }, to: { component: "Word", pin: "in" } },
        { from: { component: "Enable", pin: "out" }, to: { component: "On", pin: "in" } }],
    },
    positions: { Data: { x: 120, y: 120 }, Enable: { x: 120, y: 240 }, Word: { x: 380, y: 120 }, On: { x: 380, y: 240 } },
  };
  const parent = {
    version: 3, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [{ id: "Bus", type: "INPUT", width: 4, initial: "1111" },
        { id: "Probe", type: "SUBCIRCUIT", circuitId: child.id }, { id: "Result", type: "OUTPUT", width: 4 }],
      wires: [{ from: { component: "Bus", pin: "out" }, to: { component: "Probe", pin: "Data" } },
        { from: { component: "Probe", pin: "Word" }, to: { component: "Result", pin: "in" } }],
    },
    positions: { Bus: { x: 120, y: 120 }, Probe: { x: 320, y: 120 }, Result: { x: 650, y: 120 } },
  };
  const editor = await openSharedEditor(t, await writeDenseWorkspace(t, { child, parent }), { library: false });
  const { driver, find, reopen, setValue, value, readCircuit } = editor;
  const { openPlacement, backTo } = circuitNavigation(editor);
  await reopen(parent.id);
  await setValue("Bus", "Value", "10X1");
  await openPlacement("Probe", "child");
  assert.deepEqual(await namedOutputs(driver), { Word: "10X1", On: "X" });
  await setValue("Data", "Value", "0001");
  assert.equal(await value("Word"), "0001");
  await driver.findElement(By.xpath('//button[contains(., "Restore values")]')).click();
  await driver.wait(async () => await value("Word") === "10X1", 3000);
  await expectIdentity(find, "child", "Saved");
  await setValue("Data", "Value", "0010");
  await backTo("Probe");
  assert.equal(await value("Result"), "10X1");
  await reopen(child.id);
  assert.deepEqual(await namedOutputs(driver), { Word: "0000", On: "1" }, "opening directly uses the saved defaults");
  assert.deepEqual(await readCircuit("child"), child);
});

test("Firefox counts to 0101 with four placed flip-flops, tries one out inside, returns to the same count and restarts it when the part changes", { timeout: 60_000 }, async (t) => {
  const part = savedFlipFlop();
  const counter = {
    version: 3, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [{ id: "Count", type: "INPUT", initial: 1 }, { id: "Clock", type: "CLOCK" },
        { id: "Carry1", type: "AND" }, { id: "Carry2", type: "AND" }, { id: "Carry3", type: "AND" },
        { id: "Join", type: "JOIN", width: 4 }, { id: "Value", type: "OUTPUT", width: 4 }],
      wires: [["Count", "Carry1", "b"], ["Carry1", "Carry2", "b"], ["Carry2", "Carry3", "b"], ["Join", "Value", "in"]]
        .map(([source, target, input]) => ({ from: { component: source, pin: "out" }, to: { component: target, pin: input } })),
    },
    positions: { Count: { x: 48, y: 110 }, Clock: { x: 48, y: 240 }, Carry1: { x: 500, y: 110 }, Carry2: { x: 500, y: 260 },
      Carry3: { x: 500, y: 410 }, Join: { x: 680, y: 300 }, Value: { x: 850, y: 300 } },
  };
  const editor = await openSharedEditor(t, await writeDenseWorkspace(t, { "T flip-flop": part, Counter: counter }));
  const { driver, find, findAll, click, point, type, value, wire, reopen, workspace } = editor;
  const { openPlacement, backTo } = circuitNavigation(editor);
  const bits = ["Bit0", "Bit1", "Bit2", "Bit3"];
  await reopen(counter.id);
  await openSavedLibrary(driver);
  await click(`[data-saved-circuit="${part.id}"]`);
  for (const [index, id] of bits.entries()) {
    const place = await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000);
    await place.click();
    await driver.wait(until.elementLocated(By.css('[aria-label="T flip-flop preview"]')), 5000);
    await driver.actions().move(await point(330, 110 + index * 150)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(id, Key.ENTER);
    await driver.wait(until.elementLocated(By.css(`[data-component="${id}"]`)), 5000);
  }
  assert.equal((await findAll('[data-component="Bit0"] .clock-mark')).length, 1, "a placement marks its clock pin");
  for (const [index, id] of bits.entries()) {
    await wire(index === 0 ? "Count" : `Carry${index}`, "out", id, "T");
    await wire("Clock", "out", id, "Clock");
    await wire(id, "Q", "Join", `bit${index}`);
    if (index < 3) await wire(id, "Q", `Carry${index + 1}`, "a");
  }
  const step = async (times) => {
    for (let count = 0; count < times; count += 1) {
      const clock = await value("Clock");
      await click("#step-clock");
      await driver.wait(async () => await value("Clock") !== clock, 5000, "the clock steps");
    }
  };
  const offersRestore = async () => (await pathBar(find)).includes("Restore values");
  assert.equal(await value("Value"), "0000");
  await step(9);
  assert.equal(await value("Value"), "0101", "five rising edges");

  await openPlacement("Bit2", "T flip-flop");
  assert.match(await pathBar(find), /Values from Bit2/);
  assert.equal(await offersRestore(), false);
  assert.deepEqual([await value("Clock"), await value("T"), await value("Bit")], ["1", "0", "1"]);
  const tryOut = async () => {
    await click('[data-component="T"] .switch-track');
    await step(2);
    assert.equal(await value("Bit"), "0");
    await driver.wait(offersRestore, 5000, "a difference offers the parent's values");
  };
  await tryOut();
  await (await actionNamed(driver, "Restore values")).click();
  await driver.wait(async () => /Values from Bit2/.test(await pathBar(find)), 5000);
  assert.deepEqual([await value("Clock"), await value("T"), await value("Bit")], ["1", "0", "1"]);
  await tryOut();

  await backTo("Bit2");
  assert.equal(await value("Value"), "0101", "trying a placement out leaves the parent's bits alone");
  await find('[aria-label="9 clock steps · Open History"]');
  await step(2);
  assert.equal(await value("Value"), "0110");
  const file = join(workspace, "T flip-flop.json");
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")), part);
  const components = part.netlist.components.map((component) => component.id === "Flip" ? { ...component, type: "OR" } : component);
  await writeFile(file, JSON.stringify({ ...part, revision: randomUUID(), netlist: { ...part.netlist, components } }));
  await circuitAction(driver, "Refresh subcircuits");
  await expectRestartNotice(editor);
  assert.equal(await value("Value"), "0000");
});

for (const { width, theme, dialogOpenMs } of [
  { width: 1240, theme: "light", dialogOpenMs: 6500 }, { width: 500, theme: "dark", dialogOpenMs: 0 },
]) {
  test(`Firefox ${width} wide shows all of the restart message after Back, pairing again, Refresh and Save`, { timeout: 60_000 }, async (t) => {
    const part = savedFlipFlop();
    const bits = ["Bit0", "Bit1", "Bit2", "Bit3"];
    const parent = {
      version: 3, id: randomUUID(), revision: randomUUID(),
      netlist: {
        components: [{ id: "Count", type: "INPUT", initial: 1 }, { id: "Clock", type: "CLOCK" },
          ...bits.map((id) => ({ id, type: "SUBCIRCUIT", circuitId: part.id }))],
        wires: bits.flatMap((id) => [["Count", "T"], ["Clock", "Clock"]]
          .map(([source, input]) => ({ from: { component: source, pin: "out" }, to: { component: id, pin: input } }))),
      },
      positions: { Count: { x: 48, y: 110 }, Clock: { x: 48, y: 240 },
        ...Object.fromEntries(bits.map((id, index) => [id, { x: 330, y: 110 + index * 150 }])) },
    };
    const editor = await openSharedEditor(t, await writeDenseWorkspace(t, { Part: part, Parent: parent }), { library: false, theme });
    const { driver, find, click, value, reopen, disconnect, workspace, code } = editor;
    const { openPlacement, backTo } = circuitNavigation(editor);
    await driver.manage().window().setRect({ width, height: 900 });
    await driver.wait(() => driver.executeScript("return innerWidth === arguments[0]", width), 5000);
    await reopen(parent.id);
    const notice = await find("#canvas-hint");
    const holdBits = async () => {
      await driver.wait(async () => await value("Clock") === "0", 5000, "the parent starts over");
      await click("#step-clock");
      await driver.wait(async () => await value("Clock") === "1", 5000, "the clock steps");
      assert.equal(await notice.isDisplayed(), false, "the last message is gone");
    };
    const scrollCanvas = (by) => driver.executeScript("document.querySelector('#canvas-scroll').scrollBy(arguments[0], arguments[0])", by);
    let gate = "XOR";
    const changePart = () => {
      gate = gate === "XOR" ? "OR" : "XOR";
      return writeFile(join(workspace, "Part.json"), JSON.stringify({ ...savedFlipFlop(gate), id: part.id }));
    };

    await holdBits();
    await openPlacement("Bit3", "Part");
    await changePart();
    await backTo("Bit3");
    await expectRestartNotice(editor);

    await holdBits();
    await showWorkspace(driver);
    await click("#workspace-disconnect");
    await changePart();
    await (await driver.wait(until.elementLocated(By.id("pairing-code")), 5000)).sendKeys(code);
    await click("#workspace-connect");
    await driver.wait(until.elementIsVisible(notice), 5000, "the message appears behind the dialog");
    await driver.sleep(dialogOpenMs);
    await closeWorkspace(driver);
    await expectRestartNotice(editor);

    await holdBits();
    await scrollCanvas(400);
    await changePart();
    await circuitAction(driver, "Refresh subcircuits");
    await expectRestartNotice(editor);
    await scrollCanvas(-400);

    await holdBits();
    await openPlacement("Bit3", "Part");
    await disconnect("Flip", "a");
    await pressSave(editor);
    await backTo("Bit3");
    await expectRestartNotice(editor);
    const saved = await driver.findElement(By.xpath('//p[@role="status"][starts-with(., "Saved Part")]'));
    assert.equal(await saved.isDisplayed(), true);
    const [above, below] = [await saved.getRect(), await notice.getRect()];
    assert.ok(above.y + above.height <= below.y, "the restart message stands below the Saved message");
  });
}

async function nameNewCircuit(driver, name) {
  const field = await driver.findElement(By.css("dialog[open] input"));
  await field.clear();
  await field.sendKeys(name, Key.ENTER);
}

const relinked = ({ netlist }, id, circuitId) =>
  ({ ...netlist, components: netlist.components.map((part) => part.id === id ? { ...part, circuitId } : part) });

async function makeIndependent(driver) {
  await (await actionNamed(driver, "Make independent")).click();
  return driver.wait(until.elementLocated(By.css("dialog[open] input")), 5000, "Make independent asks for a name");
}

test("Firefox makes When and then Lights independent, so saving Crossroads changes only DownLights", { timeout: 60_000 }, async (t) => {
  const editor = await openSharedEditor(t, new URL("../../examples/crossroads/", import.meta.url), { library: false });
  const { driver, find, type, reopen, workspace, readCircuit } = editor;
  const { openPlacement } = circuitNavigation(editor);
  const readAll = () => Promise.all(["Crossroads", "Lights", "One of eight"].map(readCircuit));
  const [crossroads, lights, decoder] = await readAll();
  await writeFile(join(workspace, "Lights copy.json"), "{");
  const files = await readdir(workspace);
  const added = async () => (await readdir(workspace)).filter((file) => !files.includes(file)).sort();
  const usedBy = async (id) => (await find(`[data-component="${id}"] .circuit-name`)).getAttribute("textContent");
  await reopen(crossroads.id);
  const clock = await nudge(editor, "Clock");
  await openPlacement("DownLights", "Lights");
  const turn = await nudge(editor, "Turn");
  await openPlacement("When", "One of eight");
  const number = await nudge(editor, "Number");

  await makeIndependent(driver);
  assert.match(await (await find("dialog[open]")).getText(),
    /save Lights to use the copy everywhere Lights is used, or choose Make independent there to change only DownLights/);
  await type(Key.ESCAPE);
  assert.deepEqual(await added(), []);
  await makeIndependent(driver);
  await nameNewCircuit(driver, "Private decoder");
  await circuitOpened(driver, "Lights");
  await expectIdentity(find, "Lights", "Unsaved changes");
  assert.equal(await usedBy("When"), "Private decoder");
  assert.deepEqual(await selectedParts(driver), ["When"]);
  await expectFocusInDrawing(driver, '[data-component="When"]');
  assert.deepEqual(await added(), ["Private decoder.json"], "only the open circuit is copied");
  assert.deepEqual(await listedDrafts(driver), ["Crossroads"], "the decoder's edits moved, and Crossroads keeps its own");
  await undoEdit(driver);
  await driver.wait(async () => await usedBy("When") === "One of eight", 3000);
  assert.equal(await placeOf(find, "Turn"), turn, "the link is a step of its own");
  await driver.findElement(By.css('header button[aria-label="Redo"]')).click();
  await driver.wait(async () => await usedBy("When") === "Private decoder", 3000);

  const name = await makeIndependent(driver);
  assert.equal(await name.getAttribute("value"), "Lights copy 2", "a damaged file keeps its name");
  assert.match(await (await find("dialog[open]")).getText(), /save Crossroads to keep the new link/);
  await name.sendKeys(Key.ENTER);
  await circuitOpened(driver, "Crossroads");
  assert.deepEqual(await selectedParts(driver), ["DownLights"]);
  assert.deepEqual(await listedDrafts(driver), []);
  assert.deepEqual(await readAll(), [crossroads, lights, decoder], "the copies change no other file");
  assert.equal(await pressSave(editor), "");
  const [saved, ...shared] = await readAll();
  const [ownLights, ownDecoder] = [await readCircuit("Lights copy 2"), await readCircuit("Private decoder")];
  assert.deepEqual(shared, [lights, decoder]);
  assert.deepEqual(saved.netlist, relinked(crossroads, "DownLights", ownLights.id), "AcrossLights keeps the original");
  assert.deepEqual(ownLights.netlist, relinked(lights, "When", ownDecoder.id));
  assert.deepEqual([saved.positions.Clock, ownLights.positions.Turn, ownDecoder.positions.Number], [clock, turn, number].map(pointIn));
  assert.deepEqual(await added(), ["Lights copy 2.json", "Private decoder.json"]);
});

test("Firefox creates a reusable circuit from the whole half adder and undoes the replacement in one step", { timeout: 45_000 }, async (t) => {
  const { driver, click, find, type, chord, workspace, readCircuit } = await openSharedEditor(t, undefined, { library: false, example: true });
  await click('[data-component="A"] .switch-track');
  await chord("a", Key.CONTROL);
  const before = await drawnCircuit(driver);
  const files = await readdir(workspace);
  const create = async () => (await actionNamed(driver, "Create circuit")).click();
  await create();
  const question = await (await find("dialog[open]")).getText();
  assert.match(question, /\bA\b.*\bB\b/s);
  assert.match(question, /Sum.*Carry/s);
  await type(Key.ESCAPE);
  assert.deepEqual(await drawnCircuit(driver), before);
  assert.deepEqual(await readdir(workspace), files);
  await create();
  await nameNewCircuit(driver, "Reusable");
  await driver.wait(async () => (await drawnParts(driver)).length === 5, 5000, "the gates become one placement");
  const child = await readCircuit("Reusable");
  const ports = (type) => child.netlist.components.filter((part) => part.type === type).map(({ id }) => id).sort();
  assert.deepEqual(ports("INPUT"), ["A", "B"]);
  assert.deepEqual(ports("OUTPUT"), ["Carry", "Sum"]);
  assert.equal(child.netlist.wires.length, 6, "each input fans out inside the reusable circuit");
  assert.equal((await drawnWires(driver)).length, 4, "one parent wire per port");
  assert.deepEqual(await namedOutputs(driver), { Sum: "1", Carry: "0" });
  await click('[data-component="B"] .switch-track');
  await driver.wait(async () => (await namedOutputs(driver)).Carry === "1", 3000);
  assert.equal((await namedOutputs(driver)).Sum, "0");
  await undoEdit(driver);
  await driver.wait(async () => (await drawnParts(driver)).length === 6, 3000);
  assert.deepEqual(await drawnCircuit(driver), before);
  assert.deepEqual(await readCircuit("Reusable"), child);
});

test("Firefox creates a circuit from a T flip-flop, steps it on the sheet's clock, opens it at the same moment and undoes it in one step", { timeout: 60_000 }, async (t) => {
  const sheet = savedFlipFlop();
  const editor = await openSharedEditor(t, await writeDenseWorkspace(t, { Sheet: sheet }), { library: false });
  const { driver, find, click, value, reopen, readCircuit } = editor;
  const { openPlacement, backTo } = circuitNavigation(editor);
  const signals = async () => (await Promise.all(["T", "Clock", "Q"].map(value))).join("");
  const clockIs = (level) => driver.wait(async () => await value("Clock") === level, 5000, `the clock is ${level}`);
  const countFromReset = async () => {
    await click("#reset-simulation");
    await clockIs("0");
    let seen = await value("Q");
    for (const level of ["1", "0", "1", "0", "1"]) {
      await click("#step-clock");
      await clockIs(level);
      seen += await value("Q");
    }
    return seen;
  };
  await reopen(sheet.id);
  const before = await drawnCircuit(driver);
  assert.equal(await countFromReset(), "011001");

  await click('[data-component="Flip"] .component-handle');
  await shiftClick(driver, await find('[data-component="Bit"] .component-handle'));
  await click('[data-action="create-circuit"]');
  assert.match(await (await find("dialog[open]")).getText(), /Inputs\s+T, Clock\s+Outputs\s+Q\s/);
  await nameNewCircuit(driver, "Toggle");
  await driver.wait(async () => (await drawnParts(driver)).length === 4, 5000, "the gate and the flip-flop become one placement");
  const [placement, ...others] = (await drawnParts(driver)).filter((id) => !["T", "Clock", "Q"].includes(id));
  assert.deepEqual(others, [], "the input, the clock and the output stay on the sheet");
  await find(wireElement(placement, "Clock"));
  await clockIs("0");
  assert.equal(await signals(), "100", "the sheet starts over");
  const { netlist } = await readCircuit("Toggle");
  assert.deepEqual(netlist.components.filter(({ type }) => ["CLOCK", "DFF"].includes(type)),
    [{ id: "Bit", type: "DFF", initial: 0 }, { id: "Clock", type: "CLOCK" }]);
  assert.equal(await countFromReset(), "011001", "the placement counts like the loose parts");

  await openPlacement(placement, "Toggle");
  assert.match(await pathBar(find), new RegExp(`Values from ${placement}`));
  assert.equal(await signals(), "111", "the new circuit opens at the sheet's moment");
  await backTo(placement);
  assert.equal(await signals(), "111");
  await find('[aria-label="5 clock steps · Open History"]');
  await undoEdit(driver);
  await driver.wait(async () => (await drawnParts(driver)).length === 5, 3000);
  assert.deepEqual(await drawnCircuit(driver), before);
});

async function refusedName(driver, name) {
  await nameNewCircuit(driver, name);
  return (await driver.wait(until.elementLocated(By.css('dialog[open] [role="alert"]')), 5000, `${name} is refused`)).getText();
}

async function renamePart(driver, id, name) {
  await selectForBar(driver, await driver.findElement(By.css(`[data-component="${id}"] .component-handle`)), id);
  await driver.actions().sendKeys(Key.F2).perform();
  const field = await driver.findElement(By.id("component-id"));
  await driver.wait(until.elementIsVisible(field), 2000);
  await driver.executeScript("arguments[0].select()", field);
  await driver.actions().sendKeys(name, Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.css(`[data-component="${name}"]`)), 3000, `${id} becomes ${name}`);
}

test("Firefox makes one of two placements independent after a reload, once the copy has a free name", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, type, placeSaved, connect, readCircuit, workspace, first } = editor;
  const { openPlacement } = circuitNavigation(editor);
  const usedBy = (id) => driver.executeScript(`return document.querySelector('[data-component="${id}"] .circuit-name').textContent`);
  await placeSaved(first.id, "Probe", 440, 240);
  await placeSaved(first.id, "Other", 440, 440);
  await openPlacement("Probe", "first");
  assert.match(await pathBar(find), /No saved placements yet/);
  const moved = await nudge(editor, "firstIn");
  await reloadEditor(driver);
  await connect();
  assert.equal((await findAll("#subcircuit-navigation")).length, 0, "opened on its own, it has no parent values or copy to offer");
  await openListedDraft(driver, "Untitled circuit");
  await openPlacement("Probe", "first");
  assert.equal(await placeOf(find, "firstIn"), moved, "the placement opens the unsaved draft");

  assert.equal(await (await makeIndependent(driver)).getAttribute("value"), "first copy");
  assert.match(await refusedName(driver, "second"), /already in use/);
  assert.match(await refusedName(driver, "a/b"), /letters, numbers/);
  assert.deepEqual((await readdir(workspace)).sort(), ["first.json", "second.json"]);
  await nameNewCircuit(driver, "Mine");
  await circuitOpened(driver, "Untitled circuit");
  await driver.wait(async () => await usedBy("Probe") === "Mine", 3000);
  assert.equal(await usedBy("Other"), "first");
  assert.deepEqual(await selectedParts(driver), ["Probe"]);
  assert.deepEqual((await readCircuit("Mine")).positions.firstIn, pointIn(moved));
  assert.deepEqual(await readCircuit("first"), first);
  assert.deepEqual(await listedDrafts(driver), [], "the original has no unsaved draft left");

  await openPlacement("Other", "first");
  assert.equal(await placeOf(find, "firstIn"), "translate(120,120)", "the other placement opens the saved original");
  await makeIndependent(driver);
  await type(Key.ENTER);
  await circuitOpened(driver, "Untitled circuit");
  await driver.wait(async () => await usedBy("Other") === "first copy", 3000);
  await undoEdit(driver);
  await driver.wait(async () => await usedBy("Other") === "first", 3000, "one undo restores one link");
  assert.equal(await usedBy("Probe"), "Mine");
  await openPlacement("Other", "first");
  assert.equal(await (await makeIndependent(driver)).getAttribute("value"), "first copy 2", "the suggested name is free");
});

test("Firefox pauses a parent whose wire no longer fits its independent copy, and Create circuit says to repair it", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, type, chord, place, placeSaved, wire, first } = editor;
  const { openPlacement } = circuitNavigation(editor);
  await place("INPUT", "Source", 150, 240);
  await placeSaved(first.id, "Probe", 440, 240);
  await wire("Source", "out", "Probe", "firstIn");
  await openPlacement("Probe", "first");
  await renamePart(driver, "firstIn", "Renamed");
  await makeIndependent(driver);
  await nameNewCircuit(driver, "Mine");
  await circuitOpened(driver, "Untitled circuit");
  const status = await find("#status");
  await driver.wait(until.elementTextMatches(status, /paused.*Probe\.firstIn/i), 3000);
  await chord("a", Key.CONTROL);
  await click('[data-action="create-circuit"]');
  assert.match(await (await find("dialog[open]")).getText(), /Probe\.firstIn/);
  assert.equal((await findAll("dialog[open] input")).length, 0, "nothing to name until it is repaired");
  await type(Key.ESCAPE);
  await undoEdit(driver);
  await driver.wait(async () => !/paused/i.test(await status.getText()), 3000, "undo restores the original and the simulation");
});

test("Firefox pauses a nested parent whose copy lost a pin, on its path and unsaved, until undo brings the original back", { timeout: 60_000 }, async (t) => {
  const editor = await openSharedEditor(t, new URL("../../examples/crossroads/", import.meta.url), { library: false });
  const { driver, find, click, type, reopen, readCircuit, workspace } = editor;
  const { openPlacement, backTo } = circuitNavigation(editor);
  await reopen((await readCircuit("Crossroads")).id);
  await openPlacement("DownLights", "Lights");
  await openPlacement("When", "One of eight");
  const files = await readdir(workspace);
  await renamePart(driver, "Number", "Renamed");
  await makeIndependent(driver);
  await nameNewCircuit(driver, "Private decoder");
  await circuitOpened(driver, "Lights");
  const status = await find("#status");
  await driver.wait(until.elementTextMatches(status, /paused.*When\.Number/i), 3000);
  await expectIdentity(find, "Lights", "Unsaved changes");
  const lights = await readCircuit("Lights");
  await click('header button[aria-label="Save circuit"]');
  const refusal = await driver.wait(until.elementLocated(By.css('[role="alert"]:not(#status *)')), 5000, "Save says why it can't");
  assert.match(await refusal.getText(), /When\.Number/);
  assert.deepEqual(await readCircuit("Lights"), lights);
  await makeIndependent(driver);
  assert.match(await refusedName(driver, "Private lights"), /When\.Number/, "a broken parent can't be copied either");
  await type(Key.ESCAPE);
  assert.deepEqual((await readdir(workspace)).filter((file) => !files.includes(file)), ["Private decoder.json"]);
  await undoEdit(driver);
  await driver.wait(async () => !/paused/i.test(await status.getText()), 3000);
  await expectIdentity(find, "Lights", "Saved");
  assert.match(await pathBar(find), /Values from DownLights/);
  await backTo("DownLights");
});

test("Firefox changes only the followed one of two placements in a nested parent, which keeps its inputs from the path", { timeout: 60_000 }, async (t) => {
  const leaf = smallCircuit("leaf");
  const wire = (from, output, to, input) => ({ from: { component: from, pin: output }, to: { component: to, pin: input } });
  const nested = (components, wires) => ({
    version: 2, id: randomUUID(), revision: randomUUID(), netlist: { components, wires },
    positions: Object.fromEntries(components.map(({ id }, index) => [id, { x: 40 + 260 * (index % 3), y: 120 + 160 * Math.floor(index / 3) }])),
  });
  const middle = nested([{ id: "x", type: "INPUT" }, { id: "P", type: "SUBCIRCUIT", circuitId: leaf.id }, { id: "y", type: "OUTPUT" },
    { id: "Q", type: "SUBCIRCUIT", circuitId: leaf.id }, { id: "z", type: "OUTPUT" }],
    [wire("x", "out", "P", "leafIn"), wire("P", "leafOut", "y", "in"), wire("x", "out", "Q", "leafIn"), wire("Q", "leafOut", "z", "in")]);
  const top = nested([{ id: "s", type: "INPUT" }, { id: "M", type: "SUBCIRCUIT", circuitId: middle.id }, { id: "First", type: "OUTPUT" }, { id: "Second", type: "OUTPUT" }],
    [wire("s", "out", "M", "x"), wire("M", "y", "First", "in"), wire("M", "z", "Second", "in")]);
  const editor = await openSharedEditor(t, await writeDenseWorkspace(t, { "leaf (1)": leaf, middle, top }), { library: false });
  const { driver, find, click, type, value, disconnect, reopen, readCircuit, workspace } = editor;
  const { openPlacement, backTo } = circuitNavigation(editor);
  const files = await readdir(workspace);
  await reopen(top.id);
  await click('[data-component="s"] .switch-track');
  await driver.wait(async () => await value("Second") === "1", 3000);
  await openPlacement("M", "middle");
  await expectPlacements(find, 1, /top \(1\)/);
  await openPlacement("P", "leaf (1)");
  await disconnect("leafOut", "in");
  await makeIndependent(driver);
  await type(Key.ENTER);
  await circuitOpened(driver, "middle");
  await driver.wait(async () => await value("y") === "X", 3000, "the followed placement uses the changed copy, whose output lost its driver");
  assert.equal(await value("z"), "1", "the other one still passes on the 1 from the top");
  assert.equal(await pressSave(editor), "");
  const [file, ...others] = (await readdir(workspace)).filter((file) => !files.includes(file));
  assert.deepEqual(others, []);
  const copy = await readCircuit(file.replace(".json", ""));
  assert.deepEqual((await readCircuit("middle")).netlist, relinked(middle, "P", copy.id));
  assert.deepEqual([await readCircuit("leaf (1)"), await readCircuit("top")], [leaf, top]);
  await backTo("M");
  assert.deepEqual(await namedOutputs(driver), { First: "X", Second: "1" }, "saving the parent reaches the circuit above");
});

test("Firefox pairs from Create circuit, retries a taken name and opens the new circuit with the parent's values", { timeout: 60_000 }, async (t) => {
  const editor = await openSharedEditor(t, undefined, { library: false, example: true });
  const { driver, find, click, type, workspace, code } = editor;
  await writeFile(join(workspace, "Taken.json"), JSON.stringify(smallCircuit("Taken")));
  await click('[data-component="A"] .switch-track');
  await showWorkspace(driver);
  await click("#workspace-disconnect");
  await closeWorkspace(driver);
  const create = '[data-action="create-circuit"]';
  await click('[data-component="XOR"] .component-handle');
  await shiftClick(driver, await find('[data-component="AND"] .component-handle'));
  const before = await drawnCircuit(driver);
  await click(create);
  await expectFocusOn(driver, "pairing-code", "without a companion it asks to connect");
  await type(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);

  await click(create);
  assert.match(await refusedName(driver, "Taken"), /already in use/);
  assert.deepEqual(await drawnCircuit(driver), before, "a refused name leaves the circuit as it was");
  await nameNewCircuit(driver, "Gates");
  await driver.wait(async () => (await drawnParts(driver)).length === 5, 5000);
  const placement = (await drawnParts(driver)).find((id) => !["A", "B", "Sum", "Carry"].includes(id));
  assert.deepEqual(await selectedParts(driver), [placement]);
  await expectFocusInDrawing(driver, `[data-component="${placement}"]`);
  await type("o");
  await circuitOpened(driver, "Gates");
  assert.match(await pathBar(find), new RegExp(`No saved placements yet.*Values from ${placement}`, "s"));
  assert.deepEqual(Object.values(await namedOutputs(driver)).sort(), ["0", "1"], "A is 1 and B is 0, as in the parent");
});

test("copying a linked child preserves references and its dirty parent draft", { timeout: 60_000 }, async (t) => {
  const { driver, find, click, place, reopen, readCircuit } = await openSharedEditor(t, new URL("../../examples/4-bit-cpu/", import.meta.url), { largeSheet: true });
  const parent = await readCircuit("4-bit CPU");
  const originalChild = await readCircuit("4-bit ALU");
  await reopen(parent.id);
  await driver.executeScript("arguments[0].focus()", await find('[data-component="Clock"] .component-handle'));
  await driver.actions().sendKeys(Key.ENTER, Key.ARROW_DOWN).perform();
  const parentPosition = await (await find('[data-component="Clock"]')).getAttribute("transform");
  await expectIdentity(find, "4-bit CPU", "Unsaved changes");
  await click('[data-component="ALU"] .component-handle');
  await driver.actions().sendKeys("o").perform();
  await driver.wait(async () => await (await find("header h1")).getAttribute("textContent") === "4-bit ALU", 5000);
  await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
  await driver.actions().sendKeys(Key.ENTER, Key.ARROW_DOWN).perform();
  const childPosition = await (await find('[data-component="A"]')).getAttribute("transform");
  await expectIdentity(find, "4-bit ALU", "Unsaved changes");
  await circuitAction(driver, "Save a copy");
  await (await find("#circuit-name")).sendKeys("Copied ALU");
  await click("#workspace-save");
  await driver.wait(async () => await (await find("header h1")).getAttribute("textContent") === "Copied ALU", 5000);
  const copied = await readCircuit("Copied ALU");
  assert.notEqual(copied.id, originalChild.id);
  assert.deepEqual(await readCircuit("4-bit ALU"), originalChild);
  assert.deepEqual(await readCircuit("4-bit CPU"), parent);
  assert.ok(originalChild.netlist.components.some(({ type }) => type === "SUBCIRCUIT"), "fixture has linked references");
  assert.deepEqual(copied.netlist.components.filter(({ type }) => type === "SUBCIRCUIT"), originalChild.netlist.components.filter(({ type }) => type === "SUBCIRCUIT"));
  await reopen(parent.id);
  assert.equal(await (await find('[data-component="Clock"]')).getAttribute("transform"), parentPosition, "dirty linked parent remains available");
  await reopen(originalChild.id);
  assert.equal(await (await find('[data-component="A"]')).getAttribute("transform"), childPosition, "original dirty child remains available");
});
