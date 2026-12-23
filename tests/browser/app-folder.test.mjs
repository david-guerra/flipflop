import assert from "node:assert/strict";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import {
  closeWorkspace, drawnParts, expectFocusOn, expectIdentity, inSavedLibrary, listedDrafts, nudge, openEditor, openSaved,
  openSavedLibrary, placeOf, pointIn, pressSave, reloadEditor, showWorkspace, smallCircuit, workspaceButton,
} from "./helpers.mjs";

const appWith = (folders) => `
  const folders = ${JSON.stringify(folders)};
  const opened = (id) => id ? { workspaceId: id, path: "/circuits/" + id } : null;
  const newRevision = (entry, contents) => Object.assign(entry.circuit, contents, { revision: crypto.randomUUID() }) && entry;
  const answers = {
    list: (saved) => saved.map(({ name, circuit: { id, revision } }) => ({ name, id, revision })),
    listLeftOut: () => [],
    resolveSubcircuits: () => ({}),
    openResolved: (saved, { id }) => ({ ...saved.find(({ circuit }) => circuit.id === id), definitions: {}, placements: [] }),
    create(saved, { name, netlist, positions }) {
      saved.push({ name, circuit: { version: 1, id: crypto.randomUUID() } });
      return newRevision(saved.at(-1), { netlist, positions });
    },
    update: (saved, { id, netlist, positions }) => newRevision(saved.find(({ circuit }) => circuit.id === id), { netlist, positions }),
  };
  const commands = {
    last_folder: () => opened(sessionStorage.getItem("remembered")),
    choose_folder: () => opened(window.chosen),
    remember_folder: ({ workspaceId }) => sessionStorage.setItem("remembered", workspaceId),
    workspace: ({ workspaceId, request: { command, ...details } }) => answers[command](folders[workspaceId], details),
  };
  Object.assign(window, { isTauri: true, folders, asked: [], refusals: {} });
  window.__TAURI_INTERNALS__ = { async invoke(command, details) {
    const name = details?.request?.command ?? command;
    asked.push(name);
    if (refusals[name]) throw refusals[name];
    return structuredClone(commands[command](details));
  } };
`;

const first = smallCircuit("first");
const other = smallCircuit("other");
const twoFolders = { one: [{ name: "first", circuit: first }], two: [{ name: "other", circuit: other }] };

async function openInApp(t, { last } = {}) {
  const editor = await openEditor(t, { editorScript: appWith(twoFolders) });
  const { driver, find, chord } = editor;
  const startAgain = async (remembered) => {
    if (remembered) await driver.executeScript("sessionStorage.setItem('remembered', arguments[0])", remembered);
    await reloadEditor(driver);
  };
  if (last) await startAgain(last);
  const choose = async (folder, label = "Choose folder…") => {
    await driver.executeScript("window.chosen = arguments[0]", folder);
    await (await workspaceButton(driver, label)).click();
  };
  const refuse = (command, refusal) => driver.executeScript("window.refusals[arguments[0]] = arguments[1]", command, refusal);
  const remembered = () => driver.executeScript("return sessionStorage.getItem('remembered')");
  const saved = (folder) => driver.executeScript("return window.folders[arguments[0]]", folder);
  const save = () => chord("s", Key.CONTROL);
  const expectFolder = async (name) => {
    const folder = await driver.wait(until.elementLocated(By.id("workspace-folder")), 5000, `${name} opens`);
    await driver.wait(until.elementTextIs(folder, `Folder: ${name}`), 5000);
  };
  const editFirst = async () => {
    await openSaved(driver, first.id);
    return nudge(editor, "firstIn");
  };
  const expectQuestion = async () => {
    const keep = await workspaceButton(driver, "Keep draft");
    await driver.wait(until.elementIsVisible(keep), 3000, "another folder asks first");
    assert.match(await (await find("#workspace-dialog")).getText(),
      /This is a different folder\. Opening it discards your unsaved drafts\.\s+Discard and switch\s+Keep draft/);
    assert.equal(await driver.executeScript("return document.activeElement === arguments[0]", keep), true, "keeping is the safe default");
    return keep;
  };
  return { ...editor, startAgain, choose, refuse, remembered, saved, save, expectFolder, editFirst, expectQuestion };
}

test("Firefox changes nothing when the author closes the app's folder picker without choosing", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, place, choose, remembered } = await openInApp(t);
  await place("INPUT", "Mine", 120, 120);
  await showWorkspace(driver);
  const before = await (await find("#workspace-dialog")).getText();
  await choose(null);
  await driver.wait(until.elementIsEnabled(await find("#workspace-choose")), 3000);
  assert.deepEqual(await driver.executeScript("return window.asked"), ["last_folder", "choose_folder"]);
  assert.equal(await (await find("#workspace-dialog")).getText(), before);
  assert.equal((await findAll("#workspace-error, #workspace-status")).length, 0);
  assert.equal(await remembered(), null);
  await closeWorkspace(driver);
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
});

test("Firefox offers the app's folder choice when saving without one, keeps the draft and saves it there", { timeout: 60_000 }, async (t) => {
  const { driver, find, type, place, choose, saved, save, remembered, startAgain, expectFolder } = await openInApp(t);
  await place("INPUT", "Mine", 120, 120);
  await save();
  await driver.wait(until.elementIsVisible(await find("#workspace-choose")), 3000, "Save asks for a folder");
  assert.equal(await (await find("#workspace-choose")).getText(), "Choose folder…");
  await expectFocusOn(driver, "workspace-choose", "the choice has the focus");
  await driver.executeScript("window.chosen = 'one'");
  await type(Key.ENTER);
  await expectFocusOn(driver, "circuit-name", "the first folder opens and Save goes on to the name");
  await expectFolder("one");
  assert.equal(await remembered(), "one");
  assert.deepEqual(await drawnParts(driver), ["Mine"]);
  await type("mine", Key.ENTER);
  await driver.wait(until.elementIsNotVisible(await find("#workspace-dialog")), 5000, "the save closes the dialog");
  await expectIdentity(find, "mine", "Saved");
  assert.deepEqual((await saved("one")).map(({ name }) => name), ["first", "mine"]);

  await showWorkspace(driver);
  await choose("two", "Open another folder…");
  await expectFolder("two");
  assert.equal((await drawnParts(driver)).length, 0, "without unsaved drafts another folder opens unasked");
  await closeWorkspace(driver);
  await startAgain();
  await showWorkspace(driver);
  await expectFolder("two");
});

test("Firefox keeps the draft and the app's old folder when the author would rather not switch", { timeout: 60_000 }, async (t) => {
  const editor = await openInApp(t, { last: "one" });
  const { driver, find, choose, saved, remembered, editFirst, expectFolder, expectQuestion } = editor;
  const moved = await editFirst();
  await showWorkspace(driver);
  await expectFolder("one");
  await choose("two", "Open another folder…");
  await (await expectQuestion()).click();
  await expectFolder("one");
  assert.equal(await (await find("#workspace-status")).getText(), "Draft kept.");
  assert.equal(await remembered(), "one");
  await closeWorkspace(driver);

  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), moved);
  assert.equal(await pressSave(editor), "", "the save asks nothing");
  assert.deepEqual((await saved("one"))[0].circuit.positions.firstIn, pointIn(moved));
  assert.deepEqual(await saved("two"), twoFolders.two);
});

test("Firefox discards the drafts and remembers the app's new folder once the author agrees to switch", { timeout: 60_000 }, async (t) => {
  const { driver, choose, saved, remembered, startAgain, editFirst, expectFolder, expectQuestion } = await openInApp(t, { last: "one" });
  await editFirst();
  await showWorkspace(driver);
  await choose("two", "Open another folder…");
  await expectQuestion();
  await (await workspaceButton(driver, "Discard and switch")).click();
  await expectFolder("two");
  assert.equal(await remembered(), "two");
  await closeWorkspace(driver);
  assert.equal((await drawnParts(driver)).length, 0);
  await inSavedLibrary(driver, () => driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${other.id}"]`)), 5000));
  assert.deepEqual(await saved("one"), twoFolders.one);

  await startAgain();
  assert.equal((await drawnParts(driver)).length, 0, "the discarded draft does not come back");
  assert.deepEqual(await listedDrafts(driver), []);
});

test("Firefox takes Escape for no when another folder would discard drafts, and shows a later save conflict", { timeout: 60_000 }, async (t) => {
  const { driver, find, type, choose, refuse, remembered, save, editFirst, expectFolder, expectQuestion } = await openInApp(t, { last: "one" });
  const moved = await editFirst();
  await showWorkspace(driver);
  await choose("two", "Open another folder…");
  await expectQuestion();
  await type(Key.ESCAPE);
  const dialog = await find("#workspace-dialog");
  await driver.wait(until.elementIsNotVisible(dialog), 3000);
  assert.equal(await remembered(), "one");
  assert.equal(await placeOf(find, "firstIn"), moved);

  await refuse("update", { error: "Save conflict. The saved circuit has changed.", currentRevision: other.revision });
  await save();
  await driver.wait(until.elementIsVisible(dialog), 3000);
  assert.match(await dialog.getText(), /Save conflict\. first changed in the workspace\. Your draft is kept\./);
  assert.doesNotMatch(await dialog.getText(), /Discard and switch/);
  await expectFolder("one");
  await expectIdentity(find, "first", "Save conflict");
  assert.equal(await placeOf(find, "firstIn"), moved);
});

test("Firefox asks at the start when the app's last folder is not the one the drafts belong to", { timeout: 60_000 }, async (t) => {
  const { driver, find, choose, saved, remembered, startAgain, editFirst, expectFolder, expectQuestion } = await openInApp(t, { last: "one" });
  const moved = await editFirst();
  await startAgain("two");
  await (await expectQuestion()).click();
  assert.equal(await (await find("#workspace-status")).getText(), "Draft kept. Choose its folder to save changes.");
  assert.equal(await placeOf(find, "firstIn"), moved);
  assert.equal(await remembered(), "two");

  await choose("one");
  await expectFolder("one");
  assert.equal(await remembered(), "one");
  await (await find("#workspace-save")).click();
  await driver.wait(until.elementTextContains(await driver.wait(until.elementLocated(By.id("workspace-status")), 5000), "Saved first"), 5000);
  assert.deepEqual((await saved("one"))[0].circuit.positions.firstIn, pointIn(moved));
});

test("Firefox shows what the app refuses, whether a folder is chosen or a circuit is saved", { timeout: 60_000 }, async (t) => {
  const { driver, find, refuse, save, editFirst } = await openInApp(t);
  const expectAlert = (text) => driver.wait(async () => driver.executeScript(`
    return [...document.querySelectorAll('[role="alert"]')].some((alert) => alert.checkVisibility() && alert.textContent === arguments[0]);
  `, text), 3000, `the page says "${text}"`);
  await openSavedLibrary(driver);
  assert.match(await (await find("#library-saved")).getText(), /Choose a folder for your circuits to open and place saved circuits\./);
  const choose = await driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Choose folder…"]'));
  await refuse("choose_folder", { error: "The folder /circuits/one can’t be opened. Choose it again." });
  await choose.click();
  await expectAlert("The folder /circuits/one can’t be opened. Choose it again.");

  await refuse("choose_folder", undefined);
  await driver.executeScript("window.chosen = 'one'");
  await choose.click();
  const moved = await editFirst();
  await refuse("update", { error: "The circuit folder can’t be used. No space left on device." });
  await save();
  await expectAlert("The circuit folder can’t be used. No space left on device.");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(await placeOf(find, "firstIn"), moved);
});
