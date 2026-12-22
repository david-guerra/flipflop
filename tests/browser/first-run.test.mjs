import assert from "node:assert/strict";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import {
  openFirefox, servePages, openEditor, showWorkspace, expectIdentity, wireElement, focusWire, simulationControls,
  namedOutputs, showSignals, settle,
} from "./helpers.mjs";

test("Firefox runs and edits the half-adder example", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type, chord } = await openEditor(t, { example: true });
  const expectOutputs = (Sum, Carry) => driver.wait(async () => {
    const values = await namedOutputs(driver);
    return values.Sum === Sum && values.Carry === Carry;
  }, 3000, `expected Sum ${Sum} and Carry ${Carry}`);
  const warnsBeforeLeaving = () => driver.executeScript(`
    return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  `);
  await expectOutputs("0", "0");
  const gateLabels = (id) => driver.executeScript(`
    return [...document.querySelectorAll('[data-component="' + arguments[0] + '"] text')]
      .filter(label => label.getBoundingClientRect().width > 0).map(label => label.textContent);
  `, id);
  // A gate shows its type only. Its value reads from the wire weight and the hover tip, not a digit beside it.
  assert.deepEqual(await gateLabels("XOR"), ["XOR"]);
  const header = await (await find("header")).getRect();
  assert.ok(header.height >= 48 && header.height <= 60);
  const dock = await (await find("#dock")).getRect();
  const reset = await (await find("#reset-simulation")).getRect();
  const navigation = await (await find('[role="group"][aria-label="Canvas navigation"]')).getRect();
  const canvas = await (await find("#canvas-scroll")).getRect();
  assert.ok(dock.y > canvas.y + canvas.height / 2 && dock.y + dock.height <= canvas.y + canvas.height,
    "the dock floats at the bottom of the canvas");
  assert.ok(Math.abs(dock.x + dock.width / 2 - (canvas.x + canvas.width / 2)) < 2, "the dock is centered");
  assert.ok(navigation.x < canvas.x + 30 && navigation.y < canvas.y + 30, "navigation sits at the top left of the canvas");
  assert.ok(reset.y + reset.height <= header.y + header.height, "simulation sits in the header");
  await showSignals(driver);
  assert.match(await (await find("#signals")).getText(), /Turn on A and B/);
  await click('#signal-inputs [aria-label="Toggle input A"]');
  await expectOutputs("1", "0");
  // Closing Signals gives the canvas its width back, with every part in view again.
  await click("#signals-toggle");
  assert.equal(await (await find('[data-component="A"] .node-value')).getText(), "1");
  for (const [input, sum, carry] of [["B", "0", "1"], ["A", "1", "0"]]) {
    await click(`[data-component="${input}"] .switch-track`);
    await expectOutputs(sum, carry);
  }
  assert.equal(await (await find('#signal-inputs [aria-label="Toggle input B"]')).getAttribute("aria-pressed"), "true");
  assert.equal(await (await find('[title^="Undo ("]')).isEnabled(), false);
  assert.equal(await warnsBeforeLeaving(), false, "live input changes leave the example clean");
  assert.deepEqual(await simulationControls(findAll), ["Reset simulation"], "a circuit without a clock offers Reset alone");
  await click("#reset-simulation");
  await expectOutputs("0", "0");
  assert.equal(await (await find('#signal-inputs [aria-label="Toggle input B"]')).getAttribute("aria-pressed"), "false");
  assert.equal(await (await find('[title^="Undo ("]')).isEnabled(), false);
  assert.equal(await warnsBeforeLeaving(), false, "Reset leaves the example clean");
  await showSignals(driver);
  await click('#signal-inputs [aria-label="Toggle input B"]');
  await click("#signals-toggle");
  await expectOutputs("1", "0");

  await expectIdentity(find, "Half adder", "Unsaved draft");
  const wire = await find(wireElement("Sum", "in"));
  await focusWire(driver, wire);
  await type(Key.ENTER, Key.DELETE);
  await expectOutputs("X", "0");
  await expectIdentity(find, "Half adder", "Unsaved changes");
  assert.deepEqual(await driver.executeScript(`
    return [...document.querySelectorAll('#signal-outputs .signal-unknown')].map(bit => bit.textContent);
  `), ["X"]);
  assert.doesNotMatch(await (await find("#signals")).getText(), /Turn on A and B|Values update/);
  assert.equal(await warnsBeforeLeaving(), true, "editing a circuit marks the example draft dirty");
  const modifier = process.platform === "darwin" ? Key.COMMAND : Key.CONTROL;
  await chord("z", modifier);
  await expectOutputs("1", "0");
  await expectIdentity(find, "Half adder", "Unsaved draft");
  await driver.actions().doubleClick(await find('[data-component="XOR"] .component-handle')).perform();
  await type("Parity", Key.ENTER);
  assert.deepEqual(await gateLabels("Parity"), ["XOR", "Parity"]);
  await click('button[title^="Undo"]');
  assert.deepEqual(await gateLabels("XOR"), ["XOR"]);
  await driver.navigate().refresh();
  await expectOutputs("0", "0");
});

test("Firefox loads the half adder from a pristine blank editor", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type, chord } = await openEditor(t);
  await expectIdentity(find, "Untitled circuit", "Unsaved draft");
  await (await find("#try-half-adder")).sendKeys(Key.ENTER);
  await driver.wait(() => driver.executeScript(`
    return document.activeElement.matches('[data-component="A"] .input-switch');
  `), 5000, "opening the example should focus input A");
  await type(Key.SPACE);
  await driver.wait(async () => (await namedOutputs(driver)).Sum === "1", 5000);

  await driver.navigate().refresh();
  assert.match(await (await find("#empty-board")).getText(), /Start with a component/);
  await (await find('#dock [data-dock="INPUT"]')).sendKeys(Key.ENTER);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "placement-width",
    "a part started from the keyboard offers its width first");
  await type(Key.ENTER);
  await type(Key.ENTER);
  const handle = await find('[data-component="A"] .component-handle');
  await driver.executeScript("arguments[0].focus()", handle);
  await type(Key.ENTER, Key.DELETE);
  await driver.wait(until.stalenessOf(handle), 5000);
  assert.equal((await findAll("#try-half-adder")).length, 0, "a dirty empty draft keeps its edit history");
  const modifier = process.platform === "darwin" ? Key.COMMAND : Key.CONTROL;
  await chord("z", modifier);
  const restored = await driver.wait(until.elementLocated(By.css('[data-component="A"]')), 5000);
  await chord("z", modifier);
  await driver.wait(until.stalenessOf(restored), 5000);
  assert.equal((await findAll("#try-half-adder")).length, 0, "an empty draft with redo history keeps its edit history");
  await chord("z", modifier, Key.SHIFT);
  await driver.wait(until.elementLocated(By.css('[data-component="A"]')), 5000);
});

test("Firefox shows a blank editor after half-adder example load fails", { timeout: 45_000 }, async (t) => {
  const url = await servePages(t, { editorScript: `
    const postMessageToWorker = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request, ...args) {
      if (request.method !== 'load') return postMessageToWorker.call(this, request, ...args);
      Worker.prototype.postMessage = postMessageToWorker;
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {
        data: { id: request.id, error: 'Could not load the test circuit.' }
      })));
    };
  ` });
  const driver = await openFirefox(t);
  await driver.get(`${url}editor.html?example=half-adder`);
  const alert = await driver.wait(until.elementLocated(By.css('#subcircuit-navigation [role="alert"]')), 5000);
  assert.match(await alert.getText(), /Could not load the test circuit/);
  assert.equal((await driver.findElements(By.css("[data-component]"))).length, 0);
  await showWorkspace(driver);
  assert.equal(await (await driver.findElement(By.id("workspace-dialog"))).isDisplayed(), true);
  await (await driver.findElement(By.id("workspace-close"))).click();
  await (await driver.findElement(By.id("try-half-adder"))).click();
  await driver.wait(async () => (await namedOutputs(driver)).Sum === "0", 5000);
});

test("the home page links to its source, and both pages bring their own icon and fetch nothing external", { timeout: 45_000 }, async (t) => {
  const url = await servePages(t);
  const driver = await openFirefox(t);
  for (const page of ["", "editor.html"]) {
    await driver.get(url + page);
    if (page) await driver.wait(until.elementLocated(By.id("circuit")), 5000);
    else {
      const [source, ...others] = await driver.findElements(By.css('a[href="https://github.com/david-guerra/logic-sim-on-steroids"]'));
      assert.ok(await source?.isDisplayed(), "the source is one click away");
      assert.equal(others.length, 0);
    }
    const icon = await driver.executeAsyncScript(`
      const finish = arguments[arguments.length - 1];
      const { href } = document.querySelector('link[rel~="icon"]') ?? {};
      const image = new Image();
      image.onload = () => finish({ inline: href.startsWith("data:"), loads: true });
      image.onerror = () => finish({ href, loads: false });
      image.src = href;
    `);
    assert.deepEqual(icon, { inline: true, loads: true }, `the icon of ${page || "the home page"}`);
    await settle();
    assert.deepEqual(await driver.executeScript(`
      return performance.getEntriesByType("resource").map(({ name }) => name)
        .filter((name) => !name.startsWith(location.origin + "/") && !/^(data|blob):/.test(name));
    `), [], `${page || "the home page"} fetches only from its own site`);
  }
});

test("Firefox starts the first-run flow from the home page at a narrow width", { timeout: 45_000 }, async (t) => {
  const url = await servePages(t);
  const driver = await openFirefox(t);
  await driver.get(url);
  const files = await driver.executeAsyncScript(`
    const finish = arguments[arguments.length - 1];
    const urls = [...new Set([...document.querySelectorAll('a[download]')].map(link => link.href))];
    Promise.all(urls.map(async url => {
      const response = await fetch(url);
      return { file: url.split('/').pop(), available: response.ok && (await response.arrayBuffer()).byteLength > 0 };
    })).then(finish, error => finish(String(error)));
  `);
  assert.deepEqual(files.map(({ file, available }) => [file, available]).sort(), [
    ["logic-sim-on-steroids.mcpb", true], ["logic-sim-on-steroids.tgz", true],
  ]);
  await (await driver.findElement(By.linkText("Try a half adder"))).click();
  await driver.wait(async () => (await namedOutputs(driver))?.Sum === "0", 5000);
  await driver.get(url);
  await driver.executeScript(`
    const frame = document.createElement('iframe');
    frame.id = 'narrow-preview';
    frame.width = 390;
    frame.height = 760;
    frame.style.border = '0';
    frame.src = location.href;
    document.body.prepend(frame);
  `);
  await driver.switchTo().frame(await driver.findElement(By.id("narrow-preview")));
  const example = await driver.wait(until.elementLocated(By.linkText("Try a half adder")), 5000);
  assert.ok(await (await driver.findElement(By.linkText("Open blank editor"))).isDisplayed());
  for (const guide of ["save-circuits", "mcp-setup"]) {
    assert.ok(await (await driver.findElement(By.css(`a[href="#${guide}"]`))).isDisplayed());
    assert.ok(await (await driver.findElement(By.id(guide))).isDisplayed());
  }
  assert.equal(await driver.executeScript("return innerWidth"), 390);
  assert.equal(await driver.executeScript("return document.documentElement.scrollWidth === document.documentElement.clientWidth"), true);
  await example.sendKeys(Key.ENTER);
  await driver.wait(async () => (await namedOutputs(driver))?.Sum === "0", 5000);
  const inView = await driver.executeScript(`
    return ['[data-component="A"] .switch-track', '[data-component="B"] .switch-track', '[data-component="Sum"] .node-value', '#dock']
      .every(selector => {
        const { left, right, top, bottom } = document.querySelector(selector).getBoundingClientRect();
        return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
      });
  `);
  assert.equal(inView, true, "both switches, an output and the dock fit the initial viewport");
  assert.equal(await driver.executeScript(`
    return document.documentElement.scrollWidth === innerWidth &&
      [...document.querySelectorAll('header nav > button, header nav > a, #dock button, #hand-tool, #reset-simulation')]
        .every(control => {
          const { left, right, top, bottom, width } = control.getBoundingClientRect();
          return width > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
        });
  `), true, "the header and edge controls remain in reach");
  for (const id of ["A", "B"]) await (await driver.findElement(By.css(`[data-component="${id}"] .switch-track`))).click();
  await driver.wait(async () => (await namedOutputs(driver)).Carry === "1", 5000);
  assert.deepEqual(await namedOutputs(driver), { Sum: "0", Carry: "1" });
});

test("Firefox opens a blank editor without the library and offers the half adder as a link", { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openEditor(t);
  assert.equal(await (await find('aside[aria-label="Library"]')).isDisplayed(), false, "the canvas has the room until the author opens the library");
  assert.equal(await (await find('#dock [data-dock="library"]')).getAttribute("aria-expanded"), "false");
  const example = await find("#try-half-adder");
  assert.equal(await example.getAccessibleName(), "Explore the half adder");
  assert.equal(await driver.executeScript(`
    return getComputedStyle(arguments[0]).color === getComputedStyle(document.querySelector("#dock [data-dock='library'][aria-expanded]")).color;
  `, example), false, "the link takes the accent, not the text color");
});
