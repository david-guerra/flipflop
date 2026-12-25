import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { launchCompanion, startCompanion } from "../companion-process.mjs";
import {
  openFirefox, servePages, openEditor, openSavedLibrary, reloadSavedLibrary, showWorkspace, expectIdentity, pin,
  openPhoneEditor, inViewport, circuitAction, reloadEditor, placeOf, nudge, undoEdit, closeWorkspace, listedDrafts,
  expectRowStatus, discardListed, smallCircuit, openTwoCircuits, pointIn, showSavedPins, expectReachable, settle,
} from "./helpers.mjs";

test("the offline component library filters by name and type and places one named part", async (t) => {
  const { driver, find, findAll, click, type, chord } = await openEditor(t, { library: true });
  const search = await find('[aria-label="Find a component"]');
  const results = () => findAll('aside [role="option"]').then(items => Promise.all(items.map(item => item.getText())));
  await search.click();
  await type("aBc");
  assert.equal(await (await find("#component-picker")).isDisplayed(), false);
  assert.deepEqual(await results(), []);
  assert.match(await (await find("aside")).getText(), /No matching components/);
  await click("#clear-component-search");
  assert.ok(await driver.executeScript("return document.activeElement === arguments[0]", search));
  await type("dFf");
  assert.deepEqual(await results(), ["D flip-flop"]);
  assert.doesNotMatch(await (await find("aside")).getText(), /Inputs & outputs|Logic gates/i);
  await type(Key.ESCAPE);
  assert.equal(await search.getAttribute("value"), "", "Esc clears a search before it closes the library");
  await type("Or");
  assert.deepEqual(await results(), ["OR"], "a search matches the start of a word, so not outputs or memory");
  await type(Key.ESCAPE, "bUs");
  assert.deepEqual(await results(), ["Input", "Output", "Split bus", "Join bus"], "a bus is an input or output with a width");
  await type(Key.ARROW_DOWN, Key.ENTER);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "component-id");
  assert.equal(await (await find("#component-id")).getAttribute("value"), "OUT1");
  await type("Probe", Key.ENTER);
  await driver.wait(until.elementLocated(By.css('[data-component="Probe"]')), 3000);
  assert.equal((await findAll("[data-component]")).length, 1);
  await chord("z", Key.CONTROL);
  await driver.wait(async () => !(await findAll("[data-component]")).length, 3000);
});

test("a library preview follows the pointer and cancels without editing the blank draft", async (t) => {
  const { driver, find, findAll, click, type, centerOf, distance } = await openEditor(t, { library: true });
  await click("#choice-OUTPUT");
  const spot = { x: 690, y: 310 };
  await driver.actions().move(spot).perform();
  assert.equal((await findAll("[data-component]")).length, 0);
  assert.ok(distance(await centerOf(await find('[aria-label="OUTPUT preview"] .body')), spot) < 3);
  await type(Key.ESCAPE);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "circuit");
  assert.equal((await findAll('[aria-label="OUTPUT preview"]')).length, 0);
  assert.ok(await (await find("#try-half-adder")).isDisplayed());
  assert.equal(await (await find('[title^="Undo ("]')).isEnabled(), false);
});

test("the library reveals a legal preview beyond the sheet origin and the Hand tool cancels it", async (t) => {
  const { driver, find, findAll, click, centerOf } = await openEditor(t, { library: true });
  const area = await (await find("#canvas-scroll")).getRect();
  await click("#hand-tool");
  for (let i = 0; i < 2; i++) {
    await driver.actions().move({ x: area.x + 20, y: area.y + 20 }).press()
      .move({ x: area.x + area.width - 20, y: area.y + area.height - 20 }).release().perform();
  }
  await click("#choice-XOR");
  const preview = await centerOf(await find('[aria-label="XOR preview"] .body'));
  assert.ok(preview.x < area.x + area.width && preview.y < area.y + area.height);
  assert.equal(await (await find("#hand-tool")).getAttribute("aria-pressed"), "false", "placing puts the Hand tool away");
  await click("#hand-tool");
  assert.equal((await findAll('[aria-label="XOR preview"]')).length, 0);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "circuit");
});

for (const theme of ["light", "dark"]) {
  test(`the ${theme} library gives the canvas room and restores keyboard focus`, async (t) => {
    const { driver, find, type } = await openEditor(t, { theme, example: true });
    const search = await find('[aria-label="Find a component"]');
    const active = () => driver.switchTo().activeElement();
    const libraryButton = await find('#dock [data-dock="library"]');
    assert.equal(await search.isDisplayed(), false, "the library starts closed, leaving the canvas the room");
    assert.equal(await libraryButton.getAttribute("aria-expanded"), "false");
    await libraryButton.click();
    for (const [width, height] of [[1440, 900], [1024, 768]]) {
      await driver.manage().window().setRect({ width, height });
      const library = await (await find('aside[aria-label="Library"]')).getRect();
      const canvas = await (await find("#canvas-scroll")).getRect();
      assert.equal(library.width, 246);
      assert.ok(library.x + library.width <= canvas.x && canvas.x + canvas.width <= width);
      assert.equal(await libraryButton.getAttribute("aria-expanded"), "true");
      await (await find('[aria-label="Close library"]')).click();
      assert.equal(await search.isDisplayed(), false);
      assert.equal(await (await active()).getAttribute("data-dock"), "library", "closing returns focus to the dock");
      assert.equal(await libraryButton.getAttribute("aria-expanded"), "false");
      assert.ok((await (await find("#canvas-scroll")).getRect()).width > canvas.width);
      await type(Key.ENTER);
      assert.equal(await (await active()).getAttribute("aria-label"), "Find a component");
      assert.ok(await driver.executeScript(`
        const input = document.activeElement;
        return input.matches(':focus-visible') && getComputedStyle(input).boxShadow !== "none"
          && matchMedia("(prefers-color-scheme: " + arguments[0] + ")").matches;
      `, theme));
      await type("x");
      await type(Key.ESCAPE);
      assert.equal(await search.getAttribute("value"), "");
      assert.equal(await (await active()).getAttribute("aria-label"), "Find a component");
      await type(Key.ESCAPE);
      assert.equal(await search.isDisplayed(), false, "a second Esc closes the library");
      assert.equal(await (await active()).getAttribute("data-dock"), "library");
      await type("a");
      assert.equal(await (await active()).getAttribute("aria-label"), "Find a component", "A finds a component");
    }
    await driver.executeScript("document.getElementById('library-tab-components').focus()");
    await type(Key.ARROW_RIGHT);
    assert.equal(await (await active()).getAttribute("id"), "library-tab-saved");
    assert.equal(await (await find("#library-tab-saved")).getAttribute("aria-selected"), "true");
    assert.match(await (await find("#library-saved")).getText(), /Connect a circuit workspace/);
    await expectIdentity(find, "Half adder", "Unsaved draft");
  });
}

test("the library scrolls to long saved names and keeps built-ins available after a failed reload", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-library-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const name = "WideCombinationalSignalSelectorWithNamedPorts";
  const id = randomUUID();
  await writeFile(join(workspace, `${name}.json`), JSON.stringify({
    version: 1, id, revision: randomUUID(),
    netlist: { components: [{ id: "A", type: "INPUT", initial: 0 }], wires: [] },
    positions: { A: { x: 120, y: 120 } },
  }));
  const companion = await launchCompanion(t, workspace);
  const { driver, find, findAll, click, type, chord } = await openEditor(t, { theme: "dark" });
  await driver.manage().window().setRect({ width: 1024, height: 768 });
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(companion.code);
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.id("circuit-name")), 5000);
  await click("#workspace-close");
  await openSavedLibrary(driver);
  const row = await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${id}"]`)), 5000);
  assert.equal((await row.getText()).replace(/\s/g, ""), name);
  assert.ok(await driver.executeScript(`
    const list = document.querySelector('#library-saved [role="list"]');
    return list.scrollWidth <= list.clientWidth;
  `), "a long saved name wraps inside the library");
  const placeButton = await find('[data-action="place-saved"]');
  await driver.wait(until.elementIsEnabled(placeButton), 5000);
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true, "Open and Place are separate actions");
  await placeButton.click();
  const preview = await driver.wait(until.elementLocated(By.css(`[aria-label="${name} preview"]`)), 5000);
  assert.match(await (await find("#context-bar")).getText(), new RegExp(`Place ${name}`));
  const canvas = await (await find("#canvas-scroll")).getRect();
  await driver.actions().move({ x: Math.round(canvas.x + canvas.width / 2), y: Math.round(canvas.y + 200) }).click().perform();
  await driver.wait(until.stalenessOf(preview), 5000);
  await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
  await type("Selector", Key.ENTER);
  await driver.wait(until.elementLocated(By.css('[data-component="Selector"]')), 3000);
  await chord("z", Key.CONTROL);
  await driver.wait(async () => !(await findAll("[data-component]")).length, 3000);
  await companion.stop();
  await click("#library-saved button:not([data-saved-circuit]):not([data-action])");
  await driver.wait(until.elementTextContains(await find("aside"), "Could not reach the companion"), 5000);
  await click("#library-tab-components");
  await click("#choice-AND");
  assert.ok(await (await find('[aria-label="AND preview"]')).isDisplayed());
});

test("the library names files it left out, keeps the other circuits usable and clears the notice on Reload", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-left-out-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const contents = (...ids) => JSON.stringify({
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: { components: ids.map((id) => ({ id, type: "INPUT", initial: 0 })), wires: [] },
    positions: Object.fromEntries(ids.map((id, index) => [id, { x: 120, y: 120 + index * 60 }])),
  });
  const torn = "WideCombinationalSignalSelectorWithNamedPorts";
  const good = ["Good", "Good 2", "Good 3", "Good 4"];
  await writeFile(join(workspace, "Good.json"), contents("Kept", ...Array.from({ length: 8 }, (_, index) => `data${index}`)));
  for (const name of good.slice(1)) await writeFile(join(workspace, `${name}.json`), contents("Other"));
  await writeFile(join(workspace, "Twin.json"), contents("Twin"));
  await cp(join(workspace, "Twin.json"), join(workspace, "Twin copy.json"));
  await writeFile(join(workspace, `${torn}.json`), "{");
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, resize } = await openPhoneEditor(t, { example: false });
  const click = async (selector) => (await find(selector)).click();
  await resize(1240, 900);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await click("#workspace-close");
  await openSavedLibrary(driver);
  const leftOut = '#library-saved section[aria-labelledby="library-left-out-title"]';
  const notice = await driver.wait(until.elementLocated(By.css(leftOut)), 5000);
  const listed = async () => Promise.all((await findAll("[data-saved-circuit]")).map((row) => row.getText()));
  assert.deepEqual(await listed(), good);
  assert.ok(await notice.isDisplayed());
  const text = await notice.getText();
  assert.match(text, /^3 files left out/, "the names and reasons show under the count");
  assert.match(text, new RegExp(`${torn}\\.json[\\s\\S]*damaged`, "i"));
  assert.match(text, /Twin\.json[\s\S]*same circuit as[\s\S]*Twin copy\.json/i);
  assert.match(text, /Twin copy\.json[\s\S]*same circuit as[\s\S]*Twin\.json/i);
  assert.ok(await driver.executeScript("return arguments[0].scrollWidth <= arguments[0].clientWidth", notice), "long file names wrap");

  const many = Array.from({ length: 30 }, (_, index) => `torn ${index + 10}.json`);
  await Promise.all(many.map((name) => writeFile(join(workspace, name), "{")));
  await resize(390, 740);
  await driver.wait(until.elementIsNotVisible(notice), 2000, "narrowing puts the library away");
  await openSavedLibrary(driver);
  await driver.wait(async () => /^33 files left out/.test(await driver.executeScript(
    "return document.querySelector(arguments[0])?.textContent.trim()", leftOut) ?? ""), 5000, "every file is counted");
  const inReach = ['[data-action="open-saved"]', '[data-action="place-saved"]'];
  await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000);
  const expectButtonsInReach = async () => {
    await expectReachable(driver, inReach);
    assert.equal(await inViewport(driver, await driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Reload"]'))), true);
  };
  const reached = (selector) => driver.executeScript(`
    const element = [...document.querySelectorAll(arguments[0])].at(-1);
    element.scrollIntoView({ block: "nearest" });
    const { x, y, width, height } = element.getBoundingClientRect();
    return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  `, selector);
  await expectButtonsInReach();
  assert.equal(await reached(`${leftOut} li`), true, "the last file can be scrolled to");
  await expectButtonsInReach();
  assert.equal(await reached("[data-saved-circuit]"), true, "and the circuits above them back into view");
  assert.equal(await driver.executeScript(
    "return Boolean(document.querySelector('[data-saved-circuit]').compareDocumentPosition(document.querySelector(arguments[0])) & 4)", leftOut),
  true, "the files come after the circuits");
  await resize(360, 640);
  for (const selector of [...inReach, "#library-saved button"]) {
    assert.equal(await reached(selector), true, `${selector} can be scrolled to on a small phone`);
  }
  await Promise.all(many.map((name) => rm(join(workspace, name))));
  await reloadSavedLibrary(driver);
  await driver.wait(async () => /^3 files/.test(await (await find(leftOut)).getText()), 5000);
  await resize(1240, 900);
  const library = await find('aside[aria-label="Library"]');
  await driver.wait(async () => (await library.getRect()).width === 246, 2000, "widening docks the library");

  await click('[data-action="open-saved"]');
  await driver.wait(until.elementLocated(By.css('[data-component="Kept"]')), 5000, "a circuit beside them still opens");

  await rm(join(workspace, "Twin copy.json"));
  await reloadSavedLibrary(driver);
  await driver.wait(async () => (await listed()).length === 5, 5000, "the circuit with one file left is listed again");
  assert.match(await (await find(leftOut)).getText(), /^1 file left out/);
  await writeFile(join(workspace, `${torn}.json`), contents("Mended"));
  await reloadSavedLibrary(driver);
  await driver.wait(async () => (await listed()).length === 6, 5000, "the mended file is listed again");
  assert.deepEqual(await listed(), [...good, "Twin", torn]);
  await driver.wait(async () => (await findAll(leftOut)).length === 0, 5000, "the notice goes away");
});

test("Firefox lists saved circuits and drafts only in the library", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, place, reopen, connect, first, second } = editor;
  await place("INPUT", "Mine", 120, 120);
  await reopen(first.id);
  await nudge(editor, "firstIn");
  const expectNoLists = async (message) => {
    await showWorkspace(driver);
    await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000);
    await settle();
    const dialog = await find("#workspace-dialog");
    assert.doesNotMatch(await dialog.getText(), /second|Untitled circuit|Saved circuits|Unsaved drafts/, message);
    assert.deepEqual(await driver.executeScript(`
      return [...arguments[0].querySelectorAll("button")].map((button) => button.textContent.trim()).filter((label) => /^(Open|Discard)/.test(label));
    `, dialog), [], message);
  };
  await expectNoLists("connected");
  await closeWorkspace(driver);
  await circuitAction(driver, "Save a copy");
  assert.equal(await (await find("#circuit-name")).getAttribute("placeholder") || "", "", "the name field suggests no name");
  await closeWorkspace(driver);
  await expectRowStatus(driver, { [first.id]: "Unsaved changes", [second.id]: "" });
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"]);
  await reloadEditor(driver);
  await expectNoLists("not connected");
  await closeWorkspace(driver);
  assert.deepEqual(await listedDrafts(driver), ["Untitled circuit"]);
  await connect();
  await expectRowStatus(driver, { [first.id]: "Unsaved changes", [second.id]: "" });
});

test("Firefox opens the latest saved revision of the circuit already open, unless it has unsaved changes", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, click, reopen, workspace, first } = editor;
  await reopen(first.id);
  await openSavedLibrary(driver);
  await click(`[data-saved-circuit="${first.id}"]`);
  const latest = { ...first, revision: randomUUID(), positions: { ...first.positions, firstOut: { x: 480, y: 240 } } };
  const requests = () => driver.executeScript("return performance.getEntriesByType('resource').length");
  const before = await requests();
  await writeFile(join(workspace, "first.json"), JSON.stringify(latest));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.equal(await requests(), before, "the website does not keep asking the companion for changes");
  assert.equal(pointIn(await placeOf(find, "firstOut")).x, first.positions.firstOut.x, "so the circuit stays as it is");
  const open = await find('[data-action="open-saved"]');
  await driver.wait(until.elementIsEnabled(open), 3000);
  await open.click();
  await driver.wait(async () => pointIn(await placeOf(find, "firstOut")).x === 480, 5000, "the saved change made elsewhere opens");
  await expectIdentity(find, "first", "Saved");
  const moved = await nudge(editor, "firstIn");
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), false, "Open would drop the unsaved changes");
  await undoEdit(driver);
  await driver.wait(until.elementLocated(By.css('[data-action="open-saved"]:enabled')), 3000);
  await driver.findElement(By.css('header button[aria-label="Redo"]')).click();
  await driver.wait(async () => await placeOf(find, "firstIn") === moved, 3000);
  await discardListed(driver, "first");
  await driver.wait(async () => await placeOf(find, "firstIn") !== moved, 5000);
  await expectIdentity(find, "first", "Saved");
  assert.equal(pointIn(await placeOf(find, "firstOut")).x, 480);
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true);
});

test("Firefox requires refresh when the Library previews a newer revision of an existing placement", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, workspace, first, placeSaved } = await openTwoCircuits(t);
  await placeSaved(first.id, "Existing", 440, 240);
  await driver.wait(until.elementLocated(By.css(pin("Existing", "firstSpare"))), 3000);
  const changed = JSON.parse(JSON.stringify(first).replaceAll("firstSpare", "Renamed"));
  await writeFile(join(workspace, "first.json"), JSON.stringify({ ...changed, revision: randomUUID() }));
  await openSavedLibrary(driver);
  const place = '[data-action="place-saved"]';
  await driver.wait(() => driver.executeScript(`
    return document.querySelector('[aria-label="Saved circuit pins"]')?.textContent.includes('Renamed')
      && !document.querySelector('#library-saved').textContent.includes("Checking whether");
  `), 5000, "the preview has the new pins");
  const drawing = await find('svg[role="img"][aria-label="Circuit preview"]');
  assert.equal((await drawing.findElements(By.css("g[transform]"))).length, 3, "the preview draws every part");
  assert.equal((await drawing.findElements(By.css(".preview-wire"))).length, 1, "and their wire");
  assert.equal((await drawing.findElements(By.css("[tabindex], [data-component], [data-pin]"))).length, 0,
    "the drawing has no focus or editing targets");
  assert.equal(await (await find('[aria-label="Saved circuit pins"]')).isDisplayed(), false, "pin details start collapsed");
  assert.equal(await (await find(place)).isEnabled(), false, "Place cannot use different pins from the preview");
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true);
  await driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Refresh subcircuits"]')).click();
  await driver.wait(until.elementLocated(By.css(pin("Existing", "Renamed"))), 5000, "the existing placement refreshes too");
  await driver.wait(until.elementLocated(By.css(place + ":enabled")), 5000);
  await click(place);
  const preview = await driver.wait(until.elementLocated(By.css('[aria-label="first preview"]')), 3000);
  assert.match(await preview.getText(), /Renamed/);
  assert.doesNotMatch(await preview.getText(), /firstSpare/);
});

test("Firefox lists what another program did to the folder while the library was closed", { timeout: 60_000 }, async (t) => {
  const editor = await openTwoCircuits(t);
  const { driver, find, findAll, click, workspace, first } = editor;
  const library = await find("#component-library");
  const listed = async () => Promise.all((await findAll("[data-saved-circuit]")).map((row) => row.getText()));
  const expectListed = (names, message) =>
    driver.wait(async () => JSON.stringify(await listed().catch(() => undefined)) === JSON.stringify(names), 5000, message);
  const pins = async () => (await find('[aria-label="Saved circuit pins"]')).getText().catch(() => "");
  await openSavedLibrary(driver);
  await expectListed(["first", "second"], "the library loads its list");
  await click(`[data-saved-circuit="${first.id}"]`);
  assert.match(await showSavedPins(driver), /2 inputs.*1 output/);
  await driver.wait(async () => /firstSpare/.test(await pins()), 5000);
  await click('[aria-label="Close library"]');
  await driver.wait(until.elementIsNotVisible(library), 2000);

  const changed = JSON.parse(JSON.stringify(first).replaceAll("firstSpare", "Renamed"));
  await writeFile(join(workspace, "first.json"), JSON.stringify({ ...changed, revision: randomUUID() }));
  await writeFile(join(workspace, "added.json"), JSON.stringify(smallCircuit("added")));
  await rm(join(workspace, "second.json"));
  await click('#dock [data-dock="library"]');
  await driver.wait(until.elementIsVisible(library), 2000);
  await expectListed(["added", "first"], "the added circuit is there and the deleted one is gone");
  await showSavedPins(driver);
  await driver.wait(async () => /Renamed/.test(await pins()), 5000, "the changed circuit shows its new pins");
  await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000, "and can be placed");
});

test("saved details resolve only the selection, discard stale replies and ask to update a companion that can’t place a clock", { timeout: 45_000 }, async (t) => {
  const ids = { bus: randomUUID(), clock: randomUUID(), nested: randomUUID(), missing: randomUUID() };
  const script = `
    const ids = ${JSON.stringify(ids)};
    const entries = Object.entries(ids).map(([name,id]) => ({id,name,revision:'r1'}));
    for (let index=0; index<35; index++) entries.push({id:'extra-'+index,name:'Additional circuit '+index,revision:'r1'});
    const netlists = {
      bus: {components:[{id:'Data',type:'INPUT',width:4,initial:'0000'},{id:'Enable',type:'INPUT',initial:0},
        {id:'Result',type:'OUTPUT',width:4},{id:'Carry',type:'OUTPUT'}],wires:[]},
      clock: {components:[{id:'Tick',type:'CLOCK'}],wires:[]},
      nested: {components:[{id:'Child',type:'SUBCIRCUIT',circuitId:ids.clock}],wires:[]},
    };
    for(let index=0;index<24;index++) netlists.bus.components.push({id:'NamedInput'+index,type:'INPUT',width:4,initial:'0000'});
    window.resolvedCalls = [];
    window.heldReplies = [];
    window.holdBus = true;
    window.fetch = async (url) => {
      const path = new URL(url, location.href).pathname;
      const json = (data,status=200) => new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
      if (path === '/workspace') return json({workspaceId:'disposable-test',placementCounts:true});
      if (path === '/circuits') return json(entries);
      // A companion from before files left out were reported.
      if (path === '/circuits/left-out') return json({error:'The companion route was not found.'},404);
      if (path === '/subcircuits') return json(entries.filter(e=>e.id===ids.bus));
      const selected = entries.find(e=>path==='/circuits/'+e.id+'/resolved');
      if (selected) {
        window.resolvedCalls.push(selected.name);
        if (selected.name === 'missing') return json({error:'Selected circuit unavailable'},404);
        const result = () => json({name:selected.name,circuit:{version:3,id:selected.id,revision:window.replyRevision ?? selected.revision,
          netlist:netlists[selected.name],positions:{}},definitions:selected.name==='nested'
          ? {[ids.clock]:{name:'clock',revision:'r1',netlist:netlists.clock}} : {},placements:[]});
        if(selected.name==='bus' && window.holdBus) return new Promise(resolve=>window.heldReplies.push(()=>resolve(result())));
        return result();
      }
      throw new Error('Unexpected request '+path);
    };
  `;
  const url = await servePages(t, { editorScript: script });
  const driver = await openFirefox(t);
  await driver.get(`${url}editor.html`);
  const find = (selector) => driver.findElement(By.css(selector));
  const click = async (selector) => (await find(selector)).click();
  await driver.wait(until.elementLocated(By.id('circuit')), 5000);
  await showWorkspace(driver);
  await (await find('#pairing-code')).sendKeys('disposable-pair');
  await click('#workspace-connect');
  await driver.wait(until.elementLocated(By.id('circuit-name')), 5000);
  await click('#workspace-close');
  await openSavedLibrary(driver);
  await driver.wait(()=>driver.executeScript('return window.resolvedCalls.length === 1'), 3000);
  assert.deepEqual(await driver.executeScript('return window.resolvedCalls'), ['bus'], 'the rest of the library stays unresolved');
  await click(`[data-saved-circuit="${ids.clock}"]`);
  const details = await find('section[aria-label="Saved circuit"]');
  const update = 'Update the companion to use circuits with a clock or flip-flop inside other circuits.';
  await driver.wait(until.elementTextContains(details, update), 3000, 'an older companion leaves a circuit with a clock out of its placeable list');
  await driver.executeScript('window.heldReplies.splice(0).forEach(reply=>reply())');
  assert.ok((await details.getText()).includes(update));
  assert.doesNotMatch(await details.getText(), /Result/);
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false);
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true);
  await click(`[data-saved-circuit="${ids.nested}"]`);
  await driver.wait(until.elementTextContains(details, update), 3000);
  await click(`[data-saved-circuit="${ids.missing}"]`);
  await driver.wait(until.elementTextContains(details, 'Selected circuit unavailable'), 3000);
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false);
  await driver.executeScript('window.holdBus = false');
  await click(`[data-saved-circuit="${ids.bus}"]`);
  assert.match(await showSavedPins(driver), /26 inputs.*2 outputs/);
  await driver.wait(until.elementTextContains(details, 'Result'), 3000);
  const pins = await find('[aria-label="Saved circuit pins"]');
  assert.deepEqual((await pins.getText()).split("\n"), [
    "Inputs", ["Data (4 bits)", "Enable", ...Array.from({ length: 24 }, (_, index) => `NamedInput${index} (4 bits)`)].join(", "),
    "Outputs", "Result (4 bits), Carry",
  ], "pins are listed by name, with a width only for a bus");
  await driver.wait(until.elementIsEnabled(await find('[data-action="place-saved"]')), 3000);
  assert.equal((await driver.findElements(By.css('[data-saved-circuit]'))).length, 39, 'an older companion still lists every circuit');
  assert.deepEqual(await driver.executeScript(`return [...document.querySelectorAll(
    '#library-saved :is([aria-labelledby="library-left-out-title"], [role="alert"], [role="status"])')].map((part) => part.textContent.trim()).filter(Boolean)`),
  [], 'without a notice or an error');
  await driver.executeScript('window.holdBus = true');
  await driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Reload"]')).click();
  await driver.wait(()=>driver.executeScript('return window.heldReplies.length === 1'), 3000);
  const refreshed = await find('section[aria-label="Saved circuit"]');
  assert.doesNotMatch(await refreshed.getText(), /Result/, 'refresh clears stale port details');
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false, 'pending refresh blocks placement');
  await driver.executeScript('window.holdBus=false; window.heldReplies.splice(0).forEach(reply=>reply())');
  await showSavedPins(driver);
  await driver.wait(until.elementTextContains(refreshed, 'Result'), 3000);
  await driver.manage().window().setRect({width:1024,height:500});
  assert.equal(await inViewport(driver, await find('[data-action="open-saved"]')), true, 'Open stays reachable beside a long saved list');
  assert.equal(await inViewport(driver, await find('[data-action="place-saved"]')), true, 'Place stays reachable beside a long saved list');
  assert.equal(await driver.executeScript(`
    const last = [...document.querySelectorAll("[data-saved-circuit]")].at(-1);
    last.scrollIntoView({ block: "nearest" });
    const { x, y, width, height } = last.getBoundingClientRect();
    return last.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  `), true, "the saved list scrolls to its last circuit");
  assert.equal(await driver.executeScript(`
    const pins = document.querySelector('[aria-label="Saved circuit pins"]');
    return [pins, ...pins.querySelectorAll("*")].every((part) => part.scrollHeight <= part.clientHeight || getComputedStyle(part).overflowY === "visible");
  `), true, "the pins have no scroll area of their own");
  await driver.executeScript("window.replyRevision = 'r2'");
  await driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Reload"]')).click();
  await driver.wait(async()=>/Saved revision changed/.test(await (await find('section[aria-label="Saved circuit"]')).getText()), 3000);
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false, 'a mismatched saved revision requires reload before placement');

});

test("Firefox tells the author to choose a component once in the library, on a desktop and a phone", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t);
  const lines = () => driver.executeScript(`
    return [...document.querySelectorAll("aside *")].filter((element) => !element.children.length
      && element.textContent.trim() === "Choose a component to place.").map((element) => element.getClientRects().length > 0);
  `);
  await tap(await find('#dock [data-dock="library"]'));
  await driver.wait(until.elementIsVisible(await find("#component-results")), 2000);
  assert.deepEqual(await lines(), [true], "the phone's library says it once");
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(until.elementIsNotVisible(await find("#component-results")), 2000);
  await resize(1280, 866);
  await (await find('#dock [data-dock="library"]')).click();
  await driver.wait(until.elementIsVisible(await find("#component-results")), 2000);
  assert.deepEqual(await lines(), [true], "the desktop's library says it once");
});
