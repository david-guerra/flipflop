import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { By, until } from "selenium-webdriver";
import {
  circuitOpened, drawnParts, expectIdentity, expectNewerVersion, openSaved, openSavedLibrary, pin, pressSave, smallCircuit,
  writeDenseWorkspace,
} from "../browser/helpers.mjs";
import {
  bringToFront, forgetTheTestApp, isOnScreen, openApp, press, rememberedFolder, rememberFolder, RETURN, whileVisible, withRealKeys,
} from "./helpers.mjs";

beforeEach(forgetTheTestApp);
after(forgetTheTestApp);

const readCircuit = async (folder, name) => JSON.parse(await readFile(join(folder, `${name}.json`), "utf8"));

async function openAppWithFolder(t, circuits) {
  const folder = await writeDenseWorkspace(t, circuits);
  await rememberFolder(folder);
  return { ...await openApp(t), folder };
}

async function saveAs(app, name) {
  await pressSave(app);
  await (await app.find("#circuit-name")).sendKeys(name);
  await app.click("#workspace-save");
  await circuitOpened(app.driver, name);
}

test("the app opens the last folder by itself and saves a change to its file", { timeout: 60_000 }, async (t) => {
  const first = smallCircuit("first");
  const app = await openAppWithFolder(t, { first });
  await openSaved(app.driver, first.id);
  assert.equal(await rememberedFolder(), await realpath(app.folder), "the app notes the folder it opened, by its real path");
  await app.deletePart("firstSpare");
  assert.equal(await pressSave(app), "", "the save asks nothing");

  const saved = await readCircuit(app.folder, "first");
  const { firstSpare, ...positions } = first.positions;
  const components = first.netlist.components.filter(({ id }) => id !== "firstSpare");
  assert.notEqual(saved.revision, first.revision);
  assert.deepEqual(saved, { ...first, revision: saved.revision, netlist: { ...first.netlist, components }, positions });
  assert.deepEqual(await readdir(app.folder), ["first.json"]);
});

test("a save after the file changed is refused, and the draft is still there after a restart", { timeout: 90_000 }, async (t) => {
  const first = smallCircuit("first");
  const app = await openAppWithFolder(t, { first });
  await openSaved(app.driver, first.id);
  const rest = await app.deletePart("firstSpare");
  const newer = { ...first, revision: randomUUID(), positions: { ...first.positions, firstIn: { x: 8, y: 16 } } };
  await writeFile(join(app.folder, "first.json"), JSON.stringify(newer));
  await whileVisible(app, expectNewerVersion(app.driver, "first"));
  assert.match(await pressSave(app), /Save conflict\. first changed in the workspace\. Your draft is kept\./);
  assert.deepEqual(await readCircuit(app.folder, "first"), newer);
  await app.quit();

  const again = await openApp(t);
  await again.expectParts(rest, "the draft is back");
  await expectIdentity(again.find, "first", "Save conflict");
  await saveAs(again, "first of mine");
  assert.deepEqual(await drawnParts(again.driver), rest);
  assert.deepEqual(await readCircuit(app.folder, "first"), newer);
  assert.deepEqual((await readCircuit(app.folder, "first of mine")).netlist.wires, first.netlist.wires);
});

test("a saved circuit can be placed in a new one, which is saved with a link to it", { timeout: 60_000 }, async (t) => {
  const first = smallCircuit("first");
  const app = await openAppWithFolder(t, { first });
  const { driver, click } = app;
  await openSavedLibrary(driver);
  await (await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${first.id}"]`)), 5000, "the library lists first")).click();
  await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000, "first can be placed");
  await click('[data-action="place-saved"]');
  await driver.wait(until.elementLocated(By.css(pin("SUBCIRCUIT1", "firstOut"))), 5000, "first is placed with its pins");
  await saveAs(app, "parent");

  const parent = await readCircuit(app.folder, "parent");
  assert.equal(parent.version, 2);
  assert.deepEqual(parent.netlist.components, [{ id: "SUBCIRCUIT1", type: "SUBCIRCUIT", circuitId: first.id }]);
  assert.deepEqual((await readdir(app.folder)).sort(), ["first.json", "parent.json"]);
});

test("the app says when its last folder is gone and still draws", { timeout: 60_000 }, async (t) => {
  const gone = join(await writeDenseWorkspace(t, {}), "gone");
  await rememberFolder(gone);
  const { driver, openHalfAdder } = await openApp(t);
  const alerts = () => driver.executeScript(`return [...document.querySelectorAll('[role="alert"]')].map(({ innerText }) => innerText)`);
  await driver.wait(async () => (await alerts()).includes(`The folder ${gone} can’t be opened. Choose it again.`), 5000,
    "the app names the folder that is gone");
  await openHalfAdder();
});

test("real keys choose a folder in the Mac's own window, and the app opens it again after a restart", withRealKeys, async (t) => {
  const first = smallCircuit("first");
  const folder = await writeDenseWorkspace(t, { first });
  const listed = By.css(`[data-saved-circuit="${first.id}"]`);
  const app = await openApp(t);
  const picker = "sheet 1 of window 1";
  const pathField = `sheet 1 of ${picker}`;
  const expectOnScreen = (element, expected, message) =>
    app.driver.wait(async () => isOnScreen(app, element) === expected, 20_000, message);
  await openSavedLibrary(app.driver);
  await bringToFront(app);
  await app.driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Choose folder…"]')).click();
  await expectOnScreen(picker, true, "the app asks for a folder");
  press('keystroke "g" using {command down, shift down}');
  await expectOnScreen(pathField, true, "⌘⇧G asks for a path");
  press(`keystroke "${folder}"`);
  press(RETURN);
  await expectOnScreen(pathField, false, "Return goes to the path");
  press(RETURN);
  await app.driver.wait(until.elementLocated(listed), 20_000, "the library lists the circuit in the chosen folder");
  await app.quit();

  const again = await openApp(t);
  await openSavedLibrary(again.driver);
  await again.driver.wait(until.elementLocated(listed), 20_000, "the library lists it again");
});
