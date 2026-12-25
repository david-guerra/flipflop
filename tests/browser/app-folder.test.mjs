import assert from "node:assert/strict";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import {
  answerDiscard, circuitNavigation, closeWorkspace, drawnParts, drawnWires, expectFocusOn, expectIdentity, expectNewerVersion,
  highlightedWires, inSavedLibrary, listedDrafts, newerVersionNotice, nudge, openEditor, openSaved, openSavedLibrary, pin, placeOf,
  pointIn, pressSave, reloadEditor, selectedParts, showWorkspace, smallCircuit, undoEdit, workspaceButton,
} from "./helpers.mjs";

const appWith = (folders) => `
  const folders = ${JSON.stringify(folders)};
  const opened = (id) => id ? { workspaceId: id, path: "/circuits/" + id } : null;
  const newRevision = (entry, contents) => Object.assign(entry.circuit, contents, { revision: crypto.randomUUID() }) && entry;
  const placedIn = ({ components }) => components.flatMap(({ circuitId }) => circuitId ?? []);
  function definitions(saved, ids, rootId, found = {}) {
    for (const id of ids) {
      const entry = id !== rootId && !found[id] && saved.find(({ circuit }) => circuit.id === id);
      if (!entry) continue;
      const { name, circuit: { revision, netlist } } = entry;
      found[id] = { name, revision, netlist };
      definitions(saved, placedIn(netlist), rootId, found);
    }
    return found;
  }
  const answers = {
    list: (saved) => saved.map(({ name, circuit: { id, revision } }) => ({ name, id, revision })),
    listLeftOut: () => [],
    resolveSubcircuits: (saved, { circuitIds, rootId }) => definitions(saved, circuitIds, rootId),
    openResolved(saved, { id }) {
      const { name, circuit } = saved.find(({ circuit }) => circuit.id === id);
      return { name, circuit, definitions: definitions(saved, placedIn(circuit.netlist), id), placements: [] };
    },
    create(saved, { name, netlist, positions }) {
      saved.push({ name, circuit: { version: 1, id: crypto.randomUUID() } });
      return newRevision(saved.at(-1), { netlist, positions });
    },
    update(saved, { id, baseRevision, netlist, positions }) {
      const entry = saved.find(({ circuit }) => circuit.id === id);
      const { revision } = entry.circuit;
      if (revision !== baseRevision) throw { error: "Save conflict. The saved circuit has changed.", currentRevision: revision };
      return newRevision(entry, { netlist, positions });
    },
  };
  const commands = {
    last_folder: () => opened(sessionStorage.getItem("remembered")),
    choose_folder: () => opened(window.chosen),
    remember_folder: ({ workspaceId }) => sessionStorage.setItem("remembered", workspaceId),
    workspace: ({ workspaceId, request: { command, ...details } }) => answers[command](folders[workspaceId], details),
  };
  Object.assign(window, { isTauri: true, folders, asked: [], refusals: {}, held: {} });
  window.__TAURI_INTERNALS__ = { async invoke(command, details) {
    const name = details?.request?.command ?? command;
    asked.push(name);
    await held[name]?.promise;
    if (refusals[name]) throw refusals[name];
    return structuredClone(commands[command](details));
  } };
`;

const first = smallCircuit("first");
const other = smallCircuit("other");
const twoFolders = { one: [{ name: "first", circuit: first }], two: [{ name: "other", circuit: other }] };

const wiredFrom = (source) => ({ ...first.netlist, wires: [{ ...first.netlist.wires[0], from: { component: source, pin: "out" } }] });
const wireFrom = (source) => [`${source}.out → firstOut.in`];

async function openInApp(t, { last, folders = twoFolders } = {}) {
  const editor = await openEditor(t, { editorScript: appWith(folders) });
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
  const changeInFolder = (name, contents) => driver.executeScript(`
    Object.assign(window.folders.one.find((entry) => entry.name === arguments[0]).circuit, arguments[1], { revision: crypto.randomUUID() });
  `, name, contents);
  const timesAsked = (command) => driver.executeScript("return window.asked.filter((name) => name === arguments[0]).length", command);
  const expectAsked = async (command, times = 1) => {
    const before = await timesAsked(command);
    await driver.wait(async () => await timesAsked(command) >= before + times, 5000, `the window asks ${command}`);
  };
  const hold = async (command) => {
    await driver.executeScript("window.held[arguments[0]] = Promise.withResolvers()", command);
    return () => driver.executeScript("window.held[arguments[0]].resolve(); delete window.held[arguments[0]]", command);
  };
  const expectWires = (wires, message) =>
    driver.wait(async () => (await drawnWires(driver)).join() === wires.join(), 5000, message);
  return {
    ...editor, startAgain, choose, refuse, remembered, saved, save, expectFolder, editFirst, expectQuestion,
    changeInFolder, timesAsked, expectAsked, hold, expectWires,
  };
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

const TWO_CHECKS_MS = 2100;

test("Firefox shows another program's change to the open circuit as one saved step, marks its wire and keeps the view", { timeout: 60_000 }, async (t) => {
  const editor = await openInApp(t, { last: "one" });
  const { driver, find, click, value, saved, changeInFolder, expectWires } = editor;
  const { pan, select, zoomToward, viewOf, expectView } = circuitNavigation(editor);
  await openSaved(driver, first.id);
  await click('[data-component="firstSpare"] .switch-track');
  await select("firstSpare");
  await zoomToward("firstOut");
  await pan(-60, 40);
  const view = await viewOf("firstIn");
  await driver.executeScript(`
    window.paintable = [];
    const status = document.querySelector('header [role="status"]');
    new MutationObserver(async () => {
      for (let promises = 0; promises < 100; promises += 1) await undefined;
      paintable.push(status.textContent);
    }).observe(status, { characterData: true, childList: true, subtree: true });
  `);

  const positions = { ...first.positions, firstOut: { x: 2400, y: 1200 } };
  await changeInFolder("first", { netlist: wiredFrom("firstSpare"), positions });
  await expectWires(wireFrom("firstSpare"), "the window shows the new wire by itself");
  const [{ wire, visibility, duration, color: [red, green, blue] }, ...others] = await highlightedWires(driver);
  assert.deepEqual([wire, visibility, duration, others], ["firstOut.in", "visible", 4000, []]);
  assert.ok(green > red && green > blue, `the wire glows green, not in the selection's blue: ${[red, green, blue]}`);
  await expectIdentity(find, "first", "Saved");
  assert.doesNotMatch((await driver.executeScript("return window.paintable")).join(), /Unsaved/, "the change never looks unsaved");
  await expectView("firstIn", view, "the view stays");
  assert.deepEqual(await selectedParts(driver), ["firstSpare"]);
  assert.equal(await value("firstSpare"), "1", "the input keeps its live value");

  assert.deepEqual(await driver.executeScript(`
    const halo = document.querySelector('[data-wire-to="firstOut.in"] .wire-halo');
    halo.getAnimations().forEach((animation) => animation.finish());
    return [getComputedStyle(halo).visibility, halo.getAttributeNames().sort()];
  `), ["hidden", ["class", "d"]], "nothing of the glow stays");

  await undoEdit(driver);
  await expectWires(wireFrom("firstIn"), "undo takes the whole change back");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.equal(pointIn(await placeOf(find, "firstOut")).x, first.positions.firstOut.x);
  assert.equal(await pressSave(editor), "", "and saves without a conflict");
  assert.deepEqual((await saved("one"))[0].circuit.netlist, first.netlist);
});

test("Firefox keeps unsaved changes beside a newer version until the author opens it, undoes them or saves", { timeout: 60_000 }, async (t) => {
  const editor = await openInApp(t, { last: "one" });
  const { driver, find, saved, changeInFolder, hold, expectAsked, expectWires } = editor;
  const { pan, viewOf, expectView } = circuitNavigation(editor);
  const openNewer = async (answer) => {
    await driver.findElement(By.xpath('//button[normalize-space(.)="Open newer version"]')).click();
    assert.match(await answerDiscard(driver, answer), /Discard your changes to first\?\s+The newer version opens instead\. You can’t undo this\./);
  };
  await openSaved(driver, first.id);
  await pan(-60, 40);
  const openAnswer = await hold("openResolved");
  await Promise.all([expectAsked("openResolved"), changeInFolder("first", { netlist: wiredFrom("firstSpare") })]);
  const moved = await nudge(editor, "firstIn");
  const view = await viewOf("firstIn");
  await openAnswer();
  await expectNewerVersion(driver, "first");
  await expectIdentity(find, "first", "Unsaved changes");
  assert.deepEqual(await drawnWires(driver), wireFrom("firstIn"));
  assert.equal(await placeOf(find, "firstIn"), moved);
  await expectView("firstIn", view, "the notice leaves the view");

  await openNewer("Keep draft");
  await expectNewerVersion(driver, "first");
  assert.equal(await placeOf(find, "firstIn"), moved);
  await undoEdit(driver);
  await expectWires(wireFrom("firstSpare"), "without unsaved changes the window follows");
  await expectIdentity(find, "first", "Saved");
  assert.equal(await newerVersionNotice(driver), "");

  await nudge(editor, "firstIn");
  await changeInFolder("first", { netlist: wiredFrom("firstIn") });
  await expectNewerVersion(driver, "first");
  await openNewer("Discard draft");
  await expectWires(wireFrom("firstIn"), "the newer version opens");
  await expectIdentity(find, "first", "Saved");
  assert.deepEqual(pointIn(await placeOf(find, "firstIn")), first.positions.firstIn);
  assert.equal(await newerVersionNotice(driver), "");

  await nudge(editor, "firstIn");
  await changeInFolder("first", { netlist: wiredFrom("firstSpare") });
  await expectNewerVersion(driver, "first");
  assert.match(await pressSave(editor), /Save conflict\. first changed in the workspace\. Your draft is kept\./);
  assert.equal(await newerVersionNotice(driver), "", "the conflict replaces the notice");
  assert.deepEqual((await saved("one"))[0].circuit.netlist, wiredFrom("firstSpare"));
});

test("Firefox does not take the window's own save for another program's, also when it was checking the folder meanwhile", { timeout: 60_000 }, async (t) => {
  const editor = await openInApp(t, { last: "one" });
  const { driver, find, saved, editFirst, hold, expectAsked } = editor;
  const moved = await editFirst();
  const answerCheck = await hold("list");
  await expectAsked("list");
  assert.equal(await pressSave(editor), "");
  await answerCheck();
  await expectAsked("list", 2);
  assert.equal(await newerVersionNotice(driver), "");
  await expectIdentity(find, "first", "Saved");
  assert.deepEqual((await saved("one"))[0].circuit.positions.firstIn, pointIn(moved));
  await undoEdit(driver);
  await driver.wait(async () => await placeOf(find, "firstIn") !== moved, 3000, "undo takes the author's edit back, so nothing was opened over it");
});

test("Firefox shows another program's change only once a wire, a dialog, a hidden window or a drag is done", { timeout: 60_000 }, async (t) => {
  const { driver, find, click, type, centerOf, changeInFolder, hold, expectAsked, timesAsked, expectWires } =
    await openInApp(t, { last: "one" });
  let shown = "firstIn";
  const stays = async (during) => {
    await new Promise((resolve) => setTimeout(resolve, TWO_CHECKS_MS));
    assert.deepEqual(await drawnWires(driver), wireFrom(shown), `nothing changes during ${during}`);
  };
  const waitsFor = async (during, start, end) => {
    const next = shown === "firstIn" ? "firstSpare" : "firstIn";
    const openAnswer = await hold("openResolved");
    await Promise.all([expectAsked("openResolved"), changeInFolder("first", { netlist: wiredFrom(next) })]);
    await start();
    await openAnswer();
    await stays(during);
    await end();
    await expectWires(wireFrom(next), `the change shows after ${during}`);
    shown = next;
  };
  const hide = (hidden) => driver.executeScript(`
    Object.defineProperty(document, "hidden", { configurable: true, value: arguments[0] });
  `, hidden);
  await openSaved(driver, first.id);
  await waitsFor("a wire", () => click(pin("firstSpare", "out")), async () => {
    assert.equal((await driver.findElements(By.css("#circuit[data-wiring]"))).length, 1, "the wire is still being drawn");
    await type(Key.ESCAPE);
  });
  await waitsFor("a dialog", () => showWorkspace(driver), () => closeWorkspace(driver));
  await waitsFor("a hidden window", () => hide(true), () => hide(false));

  const answerCheck = await hold("list");
  await expectAsked("list");
  const { x, y } = await centerOf(await find('[data-component="firstIn"] .component-handle'));
  await driver.actions().move({ x: Math.round(x), y: Math.round(y) }).press().move({ x: Math.round(x), y: Math.round(y) + 60 }).perform();
  const dragged = await placeOf(find, "firstIn");
  assert.notDeepEqual(pointIn(dragged), first.positions.firstIn);
  await changeInFolder("first", { netlist: wiredFrom("firstIn") });
  await answerCheck();
  const checks = await timesAsked("list");
  await stays("a drag");
  assert.equal(await newerVersionNotice(driver), "", "no notice comes up during the drag");
  assert.equal(await timesAsked("list"), checks);
  await driver.actions().release().perform();
  await expectNewerVersion(driver, "first");
  assert.equal(await placeOf(find, "firstIn"), dragged);
});

test("Firefox follows a change two circuits down, beside unsaved changes too, and ignores deleted files", { timeout: 60_000 }, async (t) => {
  const passing = (id, middle, input = "in", output = "out") => ({
    version: 2, id: `00000000-0000-4000-8000-00000000000${id}`, revision: "original",
    netlist: {
      components: [{ id: "In", type: "INPUT", initial: 0 }, { id: "Middle", ...middle }, { id: "Out", type: "OUTPUT" }],
      wires: [["In", "out", "Middle", input], ["Middle", output, "Out", "in"]].map(([source, from, target, to]) => ({
        from: { component: source, pin: from }, to: { component: target, pin: to },
      })),
    },
    positions: { In: { x: 120, y: 120 }, Middle: { x: 300, y: 120 }, Out: { x: 540, y: 120 } },
  });
  const placing = (id, { id: circuitId }) => passing(id, { type: "SUBCIRCUIT", circuitId }, "In", "Out");
  const inner = passing(1, { type: "NOT" });
  const outer = placing(2, inner);
  const open = placing(3, outer);
  const loop = placing(4, { id: "00000000-0000-4000-8000-000000000004" });
  const editor = await openInApp(t, { last: "one", folders: {
    one: Object.entries({ inner, outer, open, loop }).map(([name, circuit]) => ({ name, circuit })),
  } });
  const { driver, find, click, value, changeInFolder, hold, expectAsked, timesAsked } = editor;
  const expectOut = (level, message) => driver.wait(async () => await value("Out") === level, 5000, message);
  await openSaved(driver, open.id);
  await expectOut("1", "the inner circuit inverts");
  await inSavedLibrary(driver, async () => {
    const expectPlaceable = (message) => driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000, message);
    await click(`[data-saved-circuit="${inner.id}"]`);
    await expectPlaceable("the inner circuit can be placed");
    await changeInFolder("inner", passing(1, { type: "OR" }, "a"));
    await expectOut("X", "the inner circuit's OR lacks an input");
    await expectPlaceable("the library reads the inner circuit again");

    const answerCheck = await hold("list");
    await changeInFolder("inner", {});
    await changeInFolder("open", { positions: { ...open.positions, In: { x: 120, y: 240 } } });
    await answerCheck();
    await driver.wait(async () => pointIn(await placeOf(find, "In")).y === 240, 5000, "the open circuit follows as well");
    await expectPlaceable("the library reads the inner circuit again after following the open one");
  });
  await expectIdentity(find, "open", "Saved");

  const moved = await nudge(editor, "In");
  await changeInFolder("inner", inner);
  await expectOut("1", "a draft with unsaved changes gets the inner change too");
  await expectIdentity(find, "open", "Unsaved changes");
  assert.equal(await newerVersionNotice(driver), "", "the open circuit itself has no newer version");

  await driver.executeScript("window.folders.one.splice(0, 3)");
  await expectAsked("list", 2);
  assert.equal(await value("Out"), "1", "deleted circuits still work in the open one");
  assert.equal(await newerVersionNotice(driver), "");
  await expectIdentity(find, "open", "Unsaved changes");
  assert.equal(await placeOf(find, "In"), moved);

  await openSaved(driver, loop.id);
  const resolved = await timesAsked("resolveSubcircuits");
  await expectAsked("list", 3);
  assert.equal(await timesAsked("resolveSubcircuits"), resolved, "a circuit that contains itself is not read again and again");
});
