import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Builder, By, Key, until } from "selenium-webdriver";
import { Pointer } from "selenium-webdriver/lib/input.js";
import firefox from "selenium-webdriver/firefox.js";
import { launchCompanion, startCompanion } from "../../server/test/companion-process.mjs";
import { measureDensePlayback, measureEditing } from "./dense-measurement.mjs";

const site = new URL("../../dist/site/", import.meta.url);
const prefix = "/logic-sim-on-steroids/";

async function openFirefox(t, { theme, browserZoom = false, largeSheet = false } = {}) {
  const options = new firefox.Options();
  // Desktop window managers can clamp large sheets below the library breakpoint.
  if (!process.env.FIREFOX_HEADED) options.addArguments("-headless");
  if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY);
  if (theme) options.setPreference("layout.css.prefers-color-scheme.content-override", theme === "dark" ? 0 : 1);
  const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
  if (browserZoom) builder.setFirefoxService(new firefox.ServiceBuilder().addArguments("--allow-system-access"));
  const driver = await builder.build();
  t.after(() => driver.quit());
  // The linked adder and ALU place parts as far as (1165, 635) inside the canvas.
  await driver.manage().window().setRect(largeSheet ? { width: 1440, height: 1000 } : { width: 1240, height: 900 });
  return driver;
}

async function servePages(t, { editorScript } = {}) {
  const pages = new Map(await Promise.all(["index.html", "editor.html"].map(async (name) => [
    prefix + name,
    await readFile(new URL(name, site), "utf8"),
  ])));
  if (editorScript) {
    const path = `${prefix}editor.html`;
    pages.set(path, pages.get(path).replace("<head>", `<head><script>${editorScript}</script>`));
  }
  pages.set(prefix, pages.get(`${prefix}index.html`));
  const downloads = new Set(["logic-sim-on-steroids.tgz", "logic-sim-on-steroids.mcpb"]);
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, "http://localhost").pathname;
    const download = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : undefined;
    if (downloads.has(download)) {
      try {
        const content = await readFile(new URL(download, site));
        response.writeHead(200, { "content-type": "application/octet-stream" });
        response.end(content);
      } catch {
        response.writeHead(404).end();
      }
      return;
    }
    const html = pages.get(pathname);
    response.writeHead(html ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
    response.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  return `http://127.0.0.1:${server.address().port}${prefix}`;
}

async function openEditor(t, { theme, fromSetupPage = false, browserZoom = false, example = false, largeSheet = false, library = false, editorScript } = {}) {
  const url = await servePages(t, { editorScript });
  const driver = await openFirefox(t, { theme, browserZoom, largeSheet });
  if (fromSetupPage) {
    await driver.get(url);
    await driver.findElement(By.linkText("Open blank editor")).click();
  } else {
    await driver.get(`${url}editor.html${example ? "?example=half-adder" : ""}`);
  }
  const find = (selector) => driver.findElement(By.css(selector));
  const findAll = (selector) => driver.findElements(By.css(selector));
  const click = async (selector) => (await find(selector)).click();
  const board = await driver.wait(until.elementLocated(By.id("circuit")), 5000);
  if (library) await openLibraryBeside(driver);
  // Converts canvas coordinates to viewport coordinates for pointer actions.
  const point = async (x, y) => driver.executeScript(`
    const svg = arguments[0];
    return new DOMPoint(arguments[1], arguments[2]).matrixTransform(svg.getScreenCTM()).toJSON();
  `, await find("#circuit"), x, y).then(({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }));
  const centerOf = async (element) => {
    const { x, y, width, height } = await element.getRect();
    return { x: x + width / 2, y: y + height / 2 };
  };
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const type = (...keys) => driver.actions().sendKeys(...keys).perform();
  const chord = (key, ...modifiers) => {
    const actions = driver.actions();
    for (const modifier of modifiers) actions.keyDown(modifier);
    actions.sendKeys(key);
    for (const modifier of modifiers.reverse()) actions.keyUp(modifier);
    return actions.perform();
  };
  // Places a component through the picker. Without an ID it keeps the default.
  async function place(kind, id, x, y) {
    await driver.actions().move(await point(x, y)).doubleClick().perform();
    await click(`#component-picker [data-place="${kind}"]`);
    await type(...(id ? [id] : []), Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000, `placed ${id || kind} should finish naming`);
  }
  const pinCenter = async (id, name) => centerOf(await find(pin(id, name)));
  const drawWire = async (source, target, input) => driver.actions()
    .move(await pinCenter(source, "out")).press().move(await pinCenter(target, input)).release().perform();
  const value = async (id) => (await find(`[data-component="${id}"] .node-value`)).getText();
  return { driver, find, findAll, click, board, point, centerOf, distance, type, chord, place, pinCenter, drawWire, value };
}

/**
 * Opens the library, which starts closed, beside the canvas. A view the author has not moved refits the narrower
 * canvas, so a blank sheet shows its origin again, as when the editor opened, without pressing Fit.
 */
async function openLibraryBeside(driver) {
  const canvas = await driver.findElement(By.id("canvas-scroll"));
  const wide = (await canvas.getRect()).width;
  await driver.findElement(By.css('#dock [data-dock="library"]')).click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.css('aside[aria-label="Library"]'))), 2000);
  await driver.wait(async () => (await canvas.getRect()).width < wide, 2000, "the library takes room from the canvas");
}

/** Opens the library, which starts closed, on its Saved circuits tab. */
async function openSavedLibrary(driver) {
  const library = await driver.findElement(By.css('#dock [data-dock="library"]'));
  if (await library.getAttribute("aria-expanded") !== "true") await library.click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.id("library-tab-saved"))), 2000);
  await driver.findElement(By.id("library-tab-saved")).click();
}
/** Has the open library load its list of saved circuits again. */
const reloadSavedLibrary = (driver) =>
  driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Reload"]')).click();
/** Does something with the library's current list of saved circuits and drafts, then leaves the library as it was. */
async function inSavedLibrary(driver, action) {
  const toggle = await driver.findElement(By.css('#dock [data-dock="library"]'));
  const wasOpen = await toggle.getAttribute("aria-expanded") === "true";
  const tab = await driver.findElement(By.css('#component-library [role="tab"][aria-selected="true"]'));
  await openSavedLibrary(driver);
  await driver.wait(() => driver.executeScript(`
    return ![...document.querySelectorAll('#library-saved [role="status"]')].some((status) => /^Loading/.test(status.textContent));
  `), 5000, "the library loads its list");
  const result = await action();
  if (await toggle.getAttribute("aria-expanded") === "true") {
    if (!wasOpen) await toggle.click();
    else await tab.click();
  }
  return result;
}
const circuitOpened = (driver, name) => driver.wait(() => driver.executeScript(`
  return !document.querySelector("main").inert && document.querySelector("header h1").textContent === arguments[0];
`, name), 5000, `${name} opens`);
/** Opens a saved circuit, or its draft, from its row in the library. Returns what the row said. */
function openSaved(driver, id) {
  return inSavedLibrary(driver, async () => {
    const row = await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${id}"]`)), 5000, `the library lists ${id}`);
    const text = await row.getText();
    await row.click();
    await driver.wait(until.elementLocated(By.css(`[data-saved-circuit="${id}"][aria-pressed="true"]`)), 3000);
    await driver.findElement(By.css('[data-action="open-saved"]')).click();
    await circuitOpened(driver, text.split("\n")[0]);
    return text;
  });
}

/** The circuit title, which names the circuit and opens the title menu. */
const TITLE_MENU = 'header button[aria-controls="circuit-menu"]';

/** Follow the title menu to workspace actions, regardless of viewport width. */
async function openCircuitMenu(driver) {
  const menu = await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
}
function workspaceButton(driver, label) {
  return driver.wait(until.elementLocated(By.xpath(`//dialog[@id="workspace-dialog"]//button[normalize-space(.)="${label}"]`)), 5000);
}
async function showWorkspace(driver) {
  await openCircuitMenu(driver);
  await driver.findElement(By.id("workspace-toggle")).click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.id("workspace-dialog"))), 5000);
}

/**
 * The circuit's identity as people meet it: the title button is named after the circuit, the page heading carries the
 * same name, and the save status is announced, though only a conflict shows on screen.
 */
async function expectIdentity(find, name, status) {
  // The button's own label: an open dialog makes the page behind it inert, which hides its accessible name.
  assert.equal(await (await find(TITLE_MENU)).getAttribute("aria-label"), name);
  assert.equal(await (await find("header h1")).getAttribute("textContent"), name);
  assert.equal(await (await find('header [role="status"]')).getAttribute("textContent"), status);
}

const pin = (id, name) => `[data-component="${id}"] [data-pin="${name}"]`;
const wireElement = (id, input) => `[data-wire-to="${id}.${input}"]`;
// Match the editor's wire focus. Firefox can otherwise scroll to the SVG group origin.
const focusWire = (driver, wire) => driver.executeScript("arguments[0].focus({ preventScroll: true })", wire);
// The accessible names of the simulation controls on offer, in order.
const simulationControls = async (findAll) => Promise.all((await findAll('[role="group"][aria-label="Simulation"] button:not([title="Open signal history"])'))
  .map((control) => control.getAccessibleName()));
const namedOutputs = (driver) => driver.executeScript(`
  return Object.fromEntries([...document.querySelectorAll('#signal-outputs > div')].map((row) => [
    row.querySelector('dt').textContent, row.querySelector('.signal-value').textContent,
  ]));
`);
/** Waits for an element's accessible name. Firefox updates the accessibility tree a moment after the DOM. */
const expectName = (driver, element, name, message) =>
  driver.wait(async () => await element.getAccessibleName() === name, 2000, message ?? `accessible name ${name}`);
/** Opens the Signals panel, where live inputs are set and outputs read. */
async function showSignals(driver) {
  const toggle = await driver.findElement(By.id("signals-toggle"));
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.id("signals"))), 2000, "Signals opens");
}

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
  // Words start matches, so "or" never finds "outputs" or "memory", and a bus is an input or output with a width.
  await type("Or");
  assert.deepEqual(await results(), ["OR"]);
  await type(Key.ESCAPE, "bUs");
  assert.deepEqual(await results(), ["Input", "Output", "Split bus", "Join bus"]);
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

test("zoomed-out library placement keeps a rejected name and its explanation visible", async (t) => {
  const { driver, find, click, type } = await openEditor(t, { library: true });
  await click('[aria-label="Zoom out"]');
  await click('[aria-label="Zoom out"]');
  const area = await (await find("#canvas-scroll")).getRect();
  const bottom = area.y + area.height;
  await click("#choice-AND");
  await driver.actions().move({ x: area.x + 120, y: bottom - 8 }).click().perform();
  await type("1st", Key.ENTER);
  const hint = await find("#canvas-hint");
  await driver.wait(until.elementIsVisible(hint), 2000);
  const message = await hint.getRect();
  const field = await (await find("#component-id")).getRect();
  assert.ok(message.y + message.height <= bottom && field.y + field.height <= bottom);
  assert.ok(message.y + message.height <= field.y || field.y + field.height <= message.y);
  await type("Gate", Key.ENTER);
  const actions = await find("#selection-actions");
  await driver.wait(until.elementIsVisible(actions), 2000);
  const toolbar = await actions.getRect();
  assert.ok(toolbar.y >= area.y && toolbar.y + toolbar.height <= bottom);
});

test("a library tap places once at 100% and keeps the name field on screen", async (t) => {
  const { driver, find, findAll, centerOf, distance } = await openEditor(t, { library: true });
  const finger = new Pointer("finger", Pointer.Type.TOUCH);
  const tap = ({ x, y }) => driver.actions().insert(finger,
    finger.move({ x: Math.round(x), y: Math.round(y) }), finger.press(), finger.release()).perform();
  await tap(await centerOf(await find("#choice-OUTPUT")));
  await driver.wait(until.elementLocated(By.css('[aria-label="OUTPUT preview"]')), 2000);
  const canvas = await (await find("#canvas-scroll")).getRect();
  const spot = { x: canvas.x + canvas.width - 35, y: canvas.y + 80 };
  await tap(spot);
  const handle = await driver.wait(until.elementLocated(By.css('[data-component="OUT1"] .component-handle')), 2000);
  await driver.wait(async () => distance(await centerOf(handle), spot) < 3, 2000, "Output stays at the tap after the strip opens");
  assert.equal((await findAll("[data-component]")).length, 1);
  const field = await (await find("#component-id")).getRect();
  assert.ok(field.width > 0 && field.x + field.width <= canvas.x + canvas.width);
});

test("library placement on a panned half adder keeps naming and wiring in separate undo steps", async (t) => {
  const { driver, find, findAll, click, type, chord, point, centerOf, distance, pinCenter, drawWire, value } =
    await openEditor(t, { example: true, library: true });
  await click('[aria-label="Reset zoom to 100%"]');
  const xor = await pinCenter("XOR", "out");
  await driver.actions().scroll(Math.round(xor.x), Math.round(xor.y), 0, -120).perform();
  const zoom = () => find('[aria-label="Reset zoom to 100%"]').then(button => button.getText());
  await driver.wait(async () => parseInt(await zoom()) > 100, 2000);
  await click("#hand-tool");
  await driver.actions().move(xor).press().move({ x: xor.x - 50, y: xor.y - 35 }).release().perform();
  const anchor = await pinCenter("XOR", "out");
  const scale = await zoom();
  const spot = await point(495, 300);
  await click("#choice-OUTPUT");
  await driver.actions().move(spot).perform();
  assert.ok(distance(await centerOf(await find('[aria-label="OUTPUT preview"] .body')), spot) < 4);
  await driver.actions().click().perform();
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "component-id");
  assert.equal(await (await find("#hand-tool")).getAttribute("aria-pressed"), "false");
  await type("Probe", Key.ENTER);
  const probe = '[data-component="Probe"] .component-handle';
  const handle = await driver.wait(until.elementLocated(By.css(probe)), 3000);
  assert.equal((await findAll("[data-component]")).length, 7);
  assert.ok(distance(await centerOf(handle), spot) < 4);
  assert.ok(distance(await pinCenter("XOR", "out"), anchor) < 2);
  assert.equal(await zoom(), scale);
  await drawWire("XOR", "Probe", "in");
  await driver.wait(async () => await value("Probe") === "0", 3000);
  await driver.actions().move(await centerOf(await find('[aria-label="Toggle B"]'))).click().perform();
  await driver.wait(async () => await value("Probe") === "1" && await value("Sum") === "1", 3000);
  await chord("z", Key.CONTROL);
  await driver.wait(async () => await value("Probe") === "X", 3000);
  await chord("z", Key.CONTROL);
  await driver.wait(until.stalenessOf(handle), 3000);
  assert.equal((await findAll("[data-component]")).length, 6);
  await chord("z", Key.CONTROL, Key.SHIFT);
  await driver.wait(until.elementLocated(By.css(probe)), 3000);
  assert.equal(await value("Probe"), "X");
  await chord("z", Key.CONTROL, Key.SHIFT);
  await driver.wait(async () => await value("Probe") === "1", 3000);
});

test("Enter on a library result places beside the selection and reveals it for naming", async (t) => {
  const { driver, find, place, type, centerOf } = await openEditor(t, { library: true });
  await place("INPUT", "Source", 855, 170);
  await (await find('[aria-label="Find a component"]')).sendKeys("xor");
  await type(Key.ENTER);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("id"), "component-id");
  await type("Parity", Key.ENTER);
  const gate = await driver.wait(until.elementLocated(By.css('[data-component="Parity"] .component-handle')), 3000);
  const source = await centerOf(await find('[data-component="Source"] .component-handle'));
  const target = await centerOf(gate);
  const canvas = await (await find("#canvas-scroll")).getRect();
  assert.ok(target.x > source.x && Math.abs(target.y - source.y) < 3);
  assert.ok(target.x < canvas.x + canvas.width, "new gate is visible");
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
    // Arrow keys move between the library's tabs and keep focus on the tab.
    await driver.executeScript("document.getElementById('library-tab-components').focus()");
    await type(Key.ARROW_RIGHT);
    assert.equal(await (await active()).getAttribute("id"), "library-tab-saved");
    assert.equal(await (await find("#library-tab-saved")).getAttribute("aria-selected"), "true");
    assert.match(await (await find("#library-saved")).getText(), /Connect a circuit workspace/);
    await expectIdentity(find, "Half adder", "Unsaved draft");
  });
}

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

/** What a press reaches in the middle of the area the picker shares with the named controls. */
const pickerOver = (driver, controls) => driver.executeScript(`
  const picker = document.getElementById("component-picker");
  const [a, b] = [picker, document.querySelector('[role="group"][aria-label="' + arguments[0] + '"]')]
    .map((element) => element.getBoundingClientRect());
  const [left, right] = [Math.max(a.left, b.left), Math.min(a.right, b.right)];
  const [top, bottom] = [Math.max(a.top, b.top), Math.min(a.bottom, b.bottom)];
  if (left >= right || top >= bottom) return "no overlap";
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return picker.contains(hit) ? "picker" : hit.closest("button")?.getAttribute("aria-label") ?? hit.outerHTML;
`, controls);

test("Firefox keeps the picker and its placement in view near the sheet origin", async (t) => {
  const { driver, find, click, type, centerOf, distance } = await openEditor(t);
  await driver.manage().window().setRect({ width: 1024, height: 500 });
  await click("#hand-tool");
  const area = await (await find("#canvas-scroll")).getRect();
  const inside = (x, y) => ({ x: area.x + x, y: area.y + y });
  await driver.actions().move(inside(90, 65)).press().move(inside(450, 155)).release().perform();
  await type(Key.ESCAPE);
  await driver.actions().move(inside(110, 90)).doubleClick().perform();
  const picker = await (await find("#component-picker")).getRect();
  assert.ok(picker.y >= area.y && picker.y + picker.height <= area.y + area.height);
  const marker = await centerOf(await find(".placement-marker"));
  await click('#component-picker [data-place="INPUT"]');
  await type(Key.ENTER);
  assert.ok(distance(marker, await centerOf(await find('[data-component="A"] .component-handle'))) < 3);
});

test("Firefox shows every built-in part in the picker where the canvas has room, and keeps it inside a short one", { timeout: 45_000 }, async (t) => {
  const { driver, find, type } = await openEditor(t);
  const openPicker = async (height, fraction) => {
    await driver.manage().window().setRect({ width: 1240, height });
    await settle();
    const area = await (await find("#canvas-scroll")).getRect();
    await driver.actions().move({ x: Math.round(area.x + area.width / 5), y: Math.round(area.y + area.height * fraction) }).contextClick().perform();
    const picker = await find("#component-picker");
    await driver.wait(until.elementIsVisible(picker), 3000);
    const { y, height: tall } = await picker.getRect();
    assert.ok(y >= area.y && y + tall <= area.y + area.height, `the picker stays inside the canvas, opened ${fraction} down ${height} px`);
    const inView = await driver.executeScript(`
      const { top, bottom } = arguments[0].getBoundingClientRect();
      return [...arguments[0].querySelectorAll("[data-place]")].map((part) => {
        const rect = part.getBoundingClientRect();
        return rect.top >= top && rect.bottom <= bottom;
      });
    `, picker);
    return { picker, inView };
  };
  for (const fraction of [0.15, 0.5, 0.75]) {
    const { inView } = await openPicker(900, fraction);
    assert.equal(inView.length, 15);
    assert.ok(inView.every(Boolean), `every part shows without scrolling, opened ${fraction} down the canvas`);
    await type(Key.ESCAPE);
  }
  const { picker, inView } = await openPicker(420, 0.5);
  assert.equal(inView.at(-1), false, "a short canvas has no room for all");
  await driver.executeScript("arguments[0].scrollTop = arguments[0].scrollHeight", picker);
  await expectReachable(driver, ['#component-picker [data-place="LOW"]']);
});

test("Firefox edits a name in place of its label, clear of the part, at any zoom", { timeout: 90_000 }, async (t) => {
  const child = smallCircuit("child");
  const kinds = ["INPUT", "OUTPUT", "CLOCK", "LOW", "AND", "OR", "NOT", "NAND", "NOR", "XOR", "DFF", "SPLIT", "JOIN", "BUS", "SUBCIRCUIT"];
  const buses = { SPLIT: { width: 4 }, JOIN: { width: 4 }, BUS: { type: "INPUT", width: 4, initial: "0000" }, INPUT: { initial: 0 },
    SUBCIRCUIT: { circuitId: child.id } };
  const sheet = {
    version: 3, id: randomUUID(), revision: randomUUID(),
    netlist: { components: kinds.map((kind) => ({ id: `my_${kind}`, type: kind, ...buses[kind] })), wires: [] },
    positions: Object.fromEntries(kinds.map((kind, index) => [`my_${kind}`, { x: 200 + index % 5 * 220, y: 200 + Math.floor(index / 5) * 180 }])),
  };
  const { driver, find, click, type, reopen } = await openSharedEditor(t, await writeDenseWorkspace(t, { child, sheet }), { library: false });
  await reopen(sheet.id);
  const field = await find("#component-id");
  const measure = (id) => driver.executeScript(`
    const group = document.querySelector('[data-component="' + arguments[0] + '"]');
    const rect = (element) => (({ left, right, top, bottom }) => ({ left, right, top, bottom }))(element.getBoundingClientRect());
    const label = group.querySelector(".id-label");
    return { label: rect(label), shown: getComputedStyle(label).visibility === "visible", name: label.textContent,
      body: rect(group.querySelector(".body, .bus-trunk")), field: rect(document.getElementById("component-id")) };
  `, id);
  const zoom = async () => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText());
  const zoomTo = async (level) => {
    for (let step = 0; step < 30 && Math.sign(level - await zoom()); step++) {
      const before = await zoom();
      await click(`[aria-label="Zoom ${level > before ? "in" : "out"}"]`);
      if (Math.sign(level - await zoom()) !== Math.sign(level - before)) break;
    }
  };
  const problems = [];
  for (const level of [50, 100, 250]) {
    await zoomTo(level);
    for (const kind of kinds) {
      const id = `my_${kind}`;
      await driver.executeScript(`
        const handle = document.querySelector('[data-component="' + arguments[0] + '"] .component-handle');
        handle.scrollIntoView({ block: "center", inline: "center" });
        handle.focus({ preventScroll: true });
      `, id);
      await type(Key.ENTER, Key.F2);
      await driver.wait(until.elementIsVisible(field), 3000, `${id} can be renamed`);
      const { label, shown, body, field: box } = await measure(id);
      const at = `${kind} at ${await zoom()}%`;
      if (shown) problems.push(`${at}: the label shows through`);
      if (Math.abs((label.left + label.right - box.left - box.right) / 2) > 2) problems.push(`${at}: the field is not centred on the label`);
      const middle = (label.top + label.bottom) / 2;
      if (middle < box.top || middle > box.bottom) problems.push(`${at}: the field is off the label`);
      if (box.bottom > body.top + 1) problems.push(`${at}: the field covers ${box.bottom - body.top} px of the part`);
      await type(Key.ESCAPE);
      await driver.wait(until.elementIsNotVisible(field), 3000);
      if (!(await measure(id)).shown) problems.push(`${at}: the label stays away after Esc`);
    }
  }
  assert.deepEqual(problems, []);
  await type(Key.F2);
  await driver.wait(until.elementIsVisible(field), 3000);
  await type("renamed", Key.ENTER);
  await driver.wait(until.elementLocated(By.css('[data-component="renamed"]')), 3000);
  const { shown, name } = await measure("renamed");
  assert.deepEqual({ shown, name }, { shown: true, name: "renamed" }, "the label is back with the new name after Enter");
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

for (const theme of ["light", "dark"]) {
  test(`Firefox keeps a long circuit name and actions reachable in ${theme} mode`, { timeout: 45_000 }, async (t) => {
    const url = await servePages(t);
    const driver = await openFirefox(t, { theme });
    await driver.get(url);
    const name = "LongCircuit".repeat(7);
    const workspace = await mkdtemp(join(tmpdir(), "logic-sim-header-"));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    const code = await startCompanion(t, workspace);
    const frame = await driver.executeScript(`
      const frame = document.createElement('iframe');
      frame.width = 390;
      frame.height = 760;
      frame.src = "editor.html?example=half-adder";
      document.body.prepend(frame);
      return frame;
    `);
    await driver.switchTo().frame(frame);
    const find = (selector) => driver.wait(until.elementLocated(By.css(selector)), 5000);
    const click = async (selector) => (await find(selector)).click();
    assert.ok(await driver.executeScript(`return matchMedia("(prefers-color-scheme: ${theme})").matches`));
    await showWorkspace(driver);
    await (await find("#pairing-code")).sendKeys(code);
    await click("#workspace-connect");
    await (await find("#circuit-name")).sendKeys(name);
    await click("#workspace-save");
    await find("#workspace-status");
    await click("#workspace-close");
    assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-controls"), "circuit-menu");
    await expectIdentity(find, name, "Saved");
    await driver.executeScript("arguments[0].focus()", await find('[data-component="A"] .component-handle'));
    await driver.actions().sendKeys(Key.ENTER, Key.ARROW_DOWN).perform();
    for (const width of [360, 390, 320, 640, 820, 1024, 1280, 1440]) {
      await driver.switchTo().defaultContent();
      await driver.executeScript("arguments[0].width = arguments[1]", frame, width);
      await driver.switchTo().frame(frame);
      await expectIdentity(find, name, "Unsaved changes");
      const fit = await driver.executeScript(`
        const header = document.querySelector("header").getBoundingClientRect();
        // The title button shows the name, truncated if it must be, with the full name as its tooltip. The save status
        // is announced only, so it takes no room.
        const title = document.querySelector('header button[aria-controls="circuit-menu"]');
        const undo = document.querySelector('button[title^="Undo"]');
        return {
          checks: [title.clientWidth > 0, title.title === arguments[0], title.getBoundingClientRect().bottom <= header.bottom,
            title.getBoundingClientRect().right <= undo.getBoundingClientRect().left || title.getBoundingClientRect().bottom <= undo.getBoundingClientRect().top,
            title.getBoundingClientRect().right <= innerWidth, document.documentElement.scrollWidth === innerWidth],
          title: title.getBoundingClientRect().toJSON(), undo: undo.getBoundingClientRect().toJSON(),
          viewport: [innerWidth, document.documentElement.scrollWidth],
        };
      `, name);
      assert.ok(fit.checks.every(Boolean), `header fits at ${width}px: ${JSON.stringify(fit)}`);
      if (width < 640) {
        await openCircuitMenu(driver);
        const setup = await driver.findElement(By.linkText("Setup"));
        await driver.executeScript("arguments[0].focus()", setup);
        assert.equal(await (await driver.switchTo().activeElement()).getText(), "Setup");
        await driver.actions().sendKeys(Key.ESCAPE).perform();
        assert.equal((await driver.findElements(By.linkText("Setup"))).length, 0);
        assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-controls"), "circuit-menu");
      }
    }
  });
}

/**
 * Opens the editor in a frame the size of a phone and drives it with touch. Headless Firefox keeps its windows at
 * least 500 px wide, so the frame stands in for the phone's viewport.
 */
async function openPhoneEditor(t, { theme, example = true } = {}) {
  const url = await servePages(t);
  const driver = await openFirefox(t, { theme, largeSheet: true });
  await driver.get(url);
  const frame = await driver.executeScript(`
    document.documentElement.style.overflow = "hidden";
    document.body.style.margin = "0";
    const frame = document.createElement("iframe");
    Object.assign(frame, { width: 390, height: 844, src: arguments[0] });
    frame.style.cssText = "border: 0; display: block";
    document.body.replaceChildren(frame);
    return frame;
  `, `editor.html${example ? "?example=half-adder" : ""}`);
  await driver.switchTo().frame(frame);
  await driver.wait(until.elementLocated(By.id("circuit")), 5000);
  const find = (selector) => driver.wait(until.elementLocated(By.css(selector)), 5000);
  const findAll = (selector) => driver.findElements(By.css(selector));
  const centerOf = async (element) => {
    const { x, y, width, height } = await element.getRect();
    return { x: x + width / 2, y: y + height / 2 };
  };
  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const at = ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) });
  const finger = new Pointer("finger", Pointer.Type.TOUCH);
  const thumb = new Pointer("thumb", Pointer.Type.TOUCH);
  // A finger reaches a control after scrolling it into view, as in the library sheet's list.
  const tap = async (target) => {
    if (!("x" in target)) await driver.executeScript("arguments[0].scrollIntoView({ block: 'nearest' })", target);
    const point = "x" in target ? target : await centerOf(target);
    await driver.actions().insert(finger, finger.move(at(point)), finger.press(), finger.release()).perform();
  };
  const swipe = (from, to) => driver.actions()
    .insert(finger, finger.move(at(from)), finger.press(), finger.move({ ...at(to), duration: 250 }), finger.release()).perform();
  // A finger rests on the glass before it moves, as a press and hold does.
  const holdAndDrag = (from, to) => driver.actions()
    .insert(finger, finger.move(at(from)), finger.press(), { type: "pause", duration: 700 }, finger.move({ ...at(to), duration: 300 }),
      finger.release()).perform();
  // Both fingers land together, then move at the same time.
  const twoFingers = ([fingerFrom, fingerTo], [thumbFrom, thumbTo]) => driver.actions()
    .insert(finger, finger.move(at(fingerFrom)), finger.press(), finger.move({ ...at(fingerTo), duration: 300 }), finger.release())
    .insert(thumb, thumb.move(at(thumbFrom)), thumb.press(), thumb.move({ ...at(thumbTo), duration: 300 }), thumb.release())
    .perform();
  const handle = (id) => find(`[data-component="${id}"] .component-handle`);
  const value = async (id) => (await find(`[data-component="${id}"] .node-value`)).getText();
  const zoom = async () => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText(), 10);
  const canUndo = async () => (await find('button[title^="Undo"]')).isEnabled();
  /** Resizes the frame, as turning a phone, opening its keyboard or resizing a window would. */
  async function resize(width, height) {
    await driver.switchTo().defaultContent();
    await driver.executeScript("Object.assign(arguments[0], { width: arguments[1], height: arguments[2] })", frame, width, height);
    await driver.switchTo().frame(frame);
    await driver.wait(() => driver.executeScript("return innerWidth === arguments[0] && innerHeight === arguments[1]", width, height), 2000);
  }
  return { driver, frame, find, findAll, centerOf, distance, tap, swipe, holdAndDrag, twoFingers, resize, handle, value, zoom, canUndo };
}

test("Firefox pans with one finger and pinches with two at phone width without editing the circuit", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, centerOf, distance, tap, swipe, twoFingers, handle, zoom, canUndo } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  for (const id of ["Sum", "Carry"]) {
    const { x, y, width, height } = await (await handle(id)).getRect();
    assert.ok(x >= canvas.x && x + width <= canvas.x + canvas.width && y >= canvas.y && y + height <= canvas.y + canvas.height,
      `${id} is in view on first open`);
  }

  const dock = await (await find("#dock")).getRect();
  const empty = { x: canvas.x + canvas.width / 2, y: dock.y - 60 };
  const xor = await centerOf(await handle("XOR"));
  await swipe(empty, { x: empty.x - 60, y: empty.y - 40 });
  await driver.wait(async () => distance(await centerOf(await handle("XOR")), { x: xor.x - 60, y: xor.y - 40 }) < 2, 2000,
    "one finger on empty canvas pans with the finger");
  assert.equal(await canUndo(), false, "panning leaves the circuit unedited");

  const before = { zoom: await zoom(), xor: await centerOf(await handle("XOR")) };
  const middle = { x: empty.x, y: empty.y - 80 };
  await twoFingers([{ x: middle.x - 40, y: middle.y }, { x: middle.x - 80, y: middle.y }],
    [{ x: middle.x + 40, y: middle.y }, { x: middle.x + 80, y: middle.y }]);
  await driver.wait(async () => Math.abs(await zoom() - 2 * before.zoom) <= 2, 2000, "spreading two fingers twice as far doubles the zoom");
  const spread = { x: middle.x + 2 * (before.xor.x - middle.x), y: middle.y + 2 * (before.xor.y - middle.y) };
  assert.ok(distance(await centerOf(await handle("XOR")), spread) < 4, "the circuit around the fingers stays under them");
  assert.equal(await canUndo(), false, "pinching leaves the circuit unedited");

  // A pinch that starts on a part or a pin zooms without moving the part or starting a wire.
  await find('[aria-label="Fit circuit"]').then((fit) => fit.click());
  const and = await find('[data-component="AND"]');
  const placed = await and.getAttribute("transform");
  const andCenter = await centerOf(await handle("AND"));
  const zoomed = await zoom();
  await twoFingers([andCenter, { x: andCenter.x - 30, y: andCenter.y + 10 }],
    [{ x: andCenter.x + 90, y: andCenter.y }, { x: andCenter.x + 150, y: andCenter.y + 10 }]);
  await driver.wait(async () => await zoom() > zoomed, 2000, "a pinch that starts on a part zooms");
  assert.equal(await and.getAttribute("transform"), placed, "the part under the first finger stays where it was");
  const wires = (await findAll("[data-wire-to]")).length;
  const pin = await centerOf(await find('[data-component="XOR"] [data-pin="out"]'));
  await twoFingers([pin, { x: pin.x + 20, y: pin.y + 20 }], [{ x: pin.x, y: pin.y + 120 }, { x: pin.x, y: pin.y + 200 }]);
  assert.equal(await (await find("#circuit")).getAttribute("data-wiring"), null, "a pinch that starts on a pin leaves no wire pending");
  assert.equal((await findAll("[data-wire-to]")).length, wires);
  assert.equal(await canUndo(), false, "pinches leave the circuit unedited");

  // A tap on a pin leaves the wire waiting. Fingers on empty canvas still pan, and a tap there offers parts to end the wire.
  const circuit = await find("#circuit");
  await (await find('[aria-label="Fit circuit"]')).click();
  let below = { x: canvas.x + canvas.width / 2, y: dock.y - 30 };
  assert.equal(await driver.executeScript("return document.elementFromPoint(arguments[0], arguments[1]).id", below.x, below.y),
    "circuit", "the spot below the fitted circuit is empty canvas");
  await tap(await find('[data-component="XOR"] [data-pin="out"]'));
  await driver.wait(async () => await circuit.getAttribute("data-wiring") !== null, 2000, "a tap on a pin starts a wire");
  // Pending-wire guidance now occupies the region immediately above the dock.
  // Pan on actual empty canvas, keeping both gesture endpoints clear of controls.
  below = await driver.executeScript(`
    const canvas = document.querySelector('#canvas-scroll').getBoundingClientRect();
    const context = document.querySelector('#context-bar').getBoundingClientRect();
    for (let y = context.top - 24; y > canvas.top + 140; y -= 24) {
      for (let x = canvas.left + 24; x < canvas.right - 74; x += 24) {
        if ([x, x + 50].every(at => document.elementFromPoint(at, y)?.id === 'circuit')) return { x, y };
      }
    }
    throw new Error('Pending wire must leave empty canvas available to pan');
  `);
  const waiting = await centerOf(await handle("XOR"));
  await swipe(below, { x: below.x + 50, y: below.y });
  await driver.wait(async () => distance(await centerOf(await handle("XOR")), { x: waiting.x + 50, y: waiting.y }) < 2, 2000,
    "a finger pans while a wire waits");
  assert.notEqual(await circuit.getAttribute("data-wiring"), null, "panning keeps the wire waiting");
  await tap(below);
  const bar = await find("#context-bar");
  await driver.wait(async () => await bar.getAttribute("data-content") === "attaching", 2000, "a tap on empty canvas offers parts");
  assert.equal(await circuit.getAttribute("data-wiring"), null, "the wire no longer follows the finger");
  assert.match(await bar.getText(), /Connect 1 bit/);
  await tap(await find('#context-bar [aria-label="Cancel wire"]'));
  await driver.wait(async () => await bar.getAttribute("data-content") !== "attaching", 2000, "Cancel wire puts the wire away");
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.equal((await findAll("[data-wire-to]")).length, wires);
  assert.equal(await canUndo(), false);

  // One finger on a part still drags it.
  const from = await centerOf(await handle("AND"));
  await swipe(from, { x: from.x, y: from.y + 60 });
  await driver.wait(async () => await and.getAttribute("transform") !== placed, 2000, "one finger drags a part");
  assert.equal(await canUndo(), true);
});

/** Controls that are visible but narrower or shorter than a 44 px touch target, as [name, width, height]. */
const smallTouchTargets = (driver, selector) => driver.executeScript(`
  return [...document.querySelectorAll(arguments[0])].filter((control) => control.getClientRects().length)
    .map((control) => {
      const { width, height } = control.getBoundingClientRect();
      return [control.getAttribute("aria-label") || control.textContent.trim(), Math.round(width), Math.round(height)];
    })
    .filter(([, width, height]) => Math.min(width, height) < 44);
`, selector);

const fitsPhoneWidth = (driver) => driver.executeScript("return document.documentElement.scrollWidth === innerWidth");

/** Whether an element is drawn entirely inside the viewport. */
const inViewport = (driver, element) => driver.executeScript(`
  const { left, right, top, bottom, width } = arguments[0].getBoundingClientRect();
  return width > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
`, element);

test("Firefox completes the half-adder walkthrough with touch at phone width", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, centerOf, tap, swipe, handle, value, zoom } = await openPhoneEditor(t);
  const header = await (await find("header")).getRect();
  assert.ok(header.height <= 60, "the phone header keeps the title and its controls in one row");
  const title = await (await find(TITLE_MENU)).getRect();
  const headerUndo = await (await find('header button[aria-label="Undo"]')).getRect();
  assert.ok(title.x + title.width <= headerUndo.x && Math.abs(title.y - headerUndo.y) < 2,
    "the title sits beside the edit controls without overlapping them");
  assert.deepEqual(await smallTouchTargets(driver, `header button, [aria-label="Canvas navigation"] button,
    [aria-label="Simulation"] button, #dock button`), []);
  assert.equal(await fitsPhoneWidth(driver), true);
  const dockInput = await find('#dock [data-dock="INPUT"]');
  const { y: dockTop } = await dockInput.getRect();

  // Signals opens over the canvas on a phone, with touch-sized live inputs.
  await tap(await find("#signals-toggle"));
  const signals = await find("#signals");
  await driver.wait(until.elementIsVisible(signals), 2000);
  assert.equal(await inViewport(driver, signals), true);
  assert.deepEqual(await smallTouchTargets(driver, "#signals button"), []);
  await tap(await find('#signal-inputs button[aria-label="Toggle input A"]'));
  await driver.wait(async () => (await namedOutputs(driver)).Sum === "1", 3000, "A from Signals turns Sum on");
  await tap(await find('[aria-label="Close Signals"]'));
  await driver.wait(until.elementIsNotVisible(signals), 2000);
  await tap(await find('[data-component="B"] .switch-track'));
  await driver.wait(async () => (await namedOutputs(driver)).Carry === "1", 3000, "B on the canvas turns Carry on");
  assert.deepEqual(await namedOutputs(driver), { Sum: "0", Carry: "1" });
  await tap(await handle("XOR"));
  const actions = await find("#selection-actions");
  await driver.wait(until.elementIsVisible(actions), 2000, "a tap on a part selects it");
  assert.equal(await inViewport(driver, actions), true);
  assert.deepEqual(await smallTouchTargets(driver, "#selection-actions :is(button, select)"), []);
  assert.equal((await dockInput.getRect()).y, dockTop, "a longer or shorter status line leaves the dock under the finger");

  // A finger on a wire beside a pin selects the wire instead of starting another.
  const xorA = await centerOf(await find('[data-component="XOR"] [data-pin="a"]'));
  await tap({ x: xorA.x - 12, y: xorA.y });
  await driver.wait(async () => await (await find(wireElement("XOR", "a"))).getAttribute("aria-pressed") === "true", 2000,
    "a tap on a wire near its pin selects the wire");
  assert.equal(await (await find("#circuit")).getAttribute("data-wiring"), null);

  // The quick picker a double-click opens has touch-sized rows too.
  await driver.executeScript(`
    const { left, top, width } = arguments[0].getBoundingClientRect();
    arguments[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: left + width / 2, clientY: top + 70 }));
  `, await find("#canvas-scroll"), await find("#circuit"));
  await driver.wait(until.elementIsVisible(await find("#component-picker")), 2000);
  assert.deepEqual(await smallTouchTargets(driver, '#component-picker [role="menuitem"]'), []);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(until.elementIsNotVisible(await find("#component-picker")), 2000);

  // A tap outside the library sheet only closes it.
  const libraryButton = await find('#dock [data-dock="library"]');
  await tap(libraryButton);
  const library = await find('aside[aria-label="Library"]');
  await driver.wait(until.elementIsVisible(library), 2000);
  const scale = await zoom();
  await tap(await find('[aria-label="Zoom in"]'));
  await driver.wait(until.elementIsNotVisible(library), 2000, "a tap outside closes the sheet");
  assert.equal(await zoom(), scale, "the tap that closes the sheet leaves the zoom alone");

  // The library opens as a sheet from the dock and closes before the part is placed.
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(library), 2000, "Library opens the sheet");
  assert.equal(await inViewport(driver, library), true);
  assert.deepEqual(await smallTouchTargets(driver, 'aside[aria-label="Library"] :is(button, [role="option"])'), []);
  await tap(await find("#choice-OUTPUT"));
  await driver.wait(until.elementIsNotVisible(library), 2000, "choosing a part closes the sheet");
  await find('[aria-label="OUTPUT preview"]');
  const canvas = await (await find("#canvas-scroll")).getRect();
  const bar = await (await find("#context-bar")).getRect();
  assert.match(await (await find("#context-bar")).getText(), /Place Output[\s\S]*Tap to place/);
  const spot = { x: canvas.x + canvas.width - 70, y: bar.y - 60 };
  await tap(spot);
  const name = await find("#component-id");
  await driver.wait(until.elementIsVisible(name), 2000);
  assert.equal(await inViewport(driver, name), true, "the name field is in view");
  assert.deepEqual(await smallTouchTargets(driver, "#component-id"), []);
  await driver.actions().sendKeys("Probe", Key.ENTER).perform();
  await find('[data-component="Probe"]');

  // A finger beside a pin, away from the part's body, still starts and ends the wire there.
  const from = await centerOf(await find('[data-component="XOR"] [data-pin="out"]'));
  const to = await centerOf(await find('[data-component="Probe"] [data-pin="in"]'));
  await swipe({ x: from.x + 6, y: from.y + 8 }, { x: to.x - 8, y: to.y - 7 });
  await find(wireElement("Probe", "in"));
  await driver.wait(async () => await value("Probe") === await value("Sum"), 3000, "Probe follows Sum");
  await tap(await find('[data-component="B"] .switch-track'));
  await driver.wait(async () => await value("Probe") === "1" && await value("Sum") === "1", 3000);

  const undo = await find('button[title^="Undo"]');
  const redo = await find('button[title^="Redo"]');
  await tap(undo);
  await driver.wait(async () => await value("Probe") === "X", 3000, "undo takes back the wire");
  await tap(undo);
  await driver.wait(async () => (await findAll('[data-component="Probe"]')).length === 0, 3000, "undo takes back the named Probe");
  await tap(redo);
  await find('[data-component="Probe"]');
  await tap(redo);
  await driver.wait(async () => await value("Probe") === "1", 3000, "redo replays the wired Probe");

  // Panning the circuit away leaves Fit to bring every part back.
  await swipe({ x: canvas.x + 40, y: dockTop - 40 }, { x: canvas.x + 40, y: canvas.y + 60 });
  await tap(await find('[aria-label="Fit circuit"]'));
  await driver.wait(async () => {
    for (const id of ["A", "B", "Sum", "Carry", "Probe"]) if (!await inViewport(driver, await handle(id))) return false;
    return true;
  }, 2000, "Fit shows every part");
  assert.equal(await fitsPhoneWidth(driver), true);
});

test("Firefox places a bus and runs a clock from the library sheet at phone width", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, tap, resize } = await openPhoneEditor(t, { example: false });
  const library = await find('aside[aria-label="Library"]');
  const libraryButton = await find('#dock [data-dock="library"]');
  const canvas = await (await find("#canvas-scroll")).getRect();
  const placeFromSheet = async (choice, spot, width) => {
    await tap(await find(choice));
    await driver.wait(until.elementIsNotVisible(library), 2000);
    if (width) await (await find(`#placement-width option[value="${width}"]`)).click();
    await tap(spot);
    await driver.wait(until.elementIsVisible(await find("#component-id")), 2000);
    await driver.actions().sendKeys(Key.ENTER).perform();
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 2000);
  };

  assert.equal(await library.isDisplayed(), false, "a phone keeps the library closed until asked");
  assert.match(await (await find("#empty-board")).getText(), /Start with a component/);
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(library), 2000);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(until.elementIsNotVisible(library), 2000, "Escape closes the sheet");
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-dock"), "library", "focus returns to Library");

  // One Input, with its width chosen while placing.
  await tap(libraryButton);
  await placeFromSheet("#choice-INPUT", { x: canvas.x + 100, y: canvas.y + 120 }, 4);
  assert.equal((await findAll('[data-component] [data-pin][data-width="4"]')).length, 1, "a 4-bit input is placed");

  await tap(libraryButton);
  await (await find('aside[aria-label="Library"] input[type="search"]')).sendKeys("clo");
  await placeFromSheet("#choice-CLOCK", { x: canvas.x + 100, y: canvas.y + 260 });
  assert.deepEqual(await simulationControls(findAll), ["Play", "Step clock", "Reset simulation"]);
  assert.deepEqual(await smallTouchTargets(driver, '[aria-label="Simulation"] button, [aria-label="Canvas navigation"] button, #dock button'), []);
  for (const group of ['[role="group"][aria-label="Canvas navigation"]', '[role="group"][aria-label="Simulation"]', "#dock"]) {
    assert.equal(await inViewport(driver, await find(group)), true, `${group} stays in view`);
  }
  // The quick picker opens on top of the controls floating in either corner.
  for (const [across, controls] of [[0.1, "Canvas navigation"], [0.9, "Simulation"]]) {
    await driver.executeScript(`
      const { left, top, width } = arguments[0].getBoundingClientRect();
      arguments[1].dispatchEvent(new MouseEvent("dblclick", { bubbles: true, clientX: left + width * arguments[2], clientY: top + 70 }));
    `, await find("#canvas-scroll"), await find("#circuit"), across);
    await driver.wait(until.elementIsVisible(await find("#component-picker")), 2000);
    assert.equal(await pickerOver(driver, controls), "picker", `the picker opens on top of ${controls}`);
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await driver.wait(until.elementIsNotVisible(await find("#component-picker")), 2000);
  }
  const clock = await find('[data-component="CLOCK1"] .node-value');
  const before = await clock.getText();
  await tap(await find("#step-clock"));
  await driver.wait(async () => await clock.getText() !== before, 3000, "Step clock steps the clock");

  // A narrow Signals sheet still has room for three choices per bit and playback controls.
  await tap(await find('[data-component]:has([data-pin][data-width="4"]) .component-handle'));
  await tap(await find("#signals-toggle"));
  await resize(320, 680);
  const inspector = await find("#signal-inspector");
  const bit = async (index, level) => tap(await find(`#signal-inspector [aria-label$="bit ${index} to ${level}"]`));
  await bit(3, "1");
  await bit(1, "X");
  await driver.wait(until.elementTextContains(inspector, "10X0"), 3000);
  assert.match(await inspector.getText(), /Unknown bit 1/);
  await bit(1, "1");
  await driver.wait(until.elementTextContains(inspector, "Hex A · Decimal 10"), 3000);
  await bit(3, "0");
  await driver.wait(until.elementTextContains(inspector, "0010"), 3000);
  assert.deepEqual(await smallTouchTargets(driver, "#signals button"), []);
  await tap(await find("#signals-tab-history"));
  await tap(await find('[aria-label="Previous reading"]'));
  assert.equal(await (await find("#signal-history .wave text:last-child")).getText(), "0010");
  assert.match(await (await find("#signal-history")).getText(), /Hex A · Decimal 10/);
  assert.deepEqual(await smallTouchTargets(driver, "#signals :is(button, select)"), []);
  assert.equal(await inViewport(driver, await find("#signals")), true);
  assert.equal(await fitsPhoneWidth(driver), true);
});

test("Firefox keeps the desktop library choice and the circuit through phone width", { timeout: 60_000 }, async (t) => {
  const { driver, find, tap, resize, value, canUndo } = await openPhoneEditor(t);
  const library = await find('aside[aria-label="Library"]');
  const libraryButton = await find('#dock [data-dock="library"]');
  const search = await find('[aria-label="Find a component"]');
  await resize(1440, 844);
  await showSignals(driver);
  await (await find('#signal-inputs button[aria-label="Toggle input A"]')).click();
  await driver.wait(async () => await value("Sum") === "1", 3000);
  await (await find("#signals-toggle")).click();
  await driver.executeScript("arguments[0].focus()", await find('[data-component="XOR"] .component-handle'));
  await driver.actions().sendKeys(Key.ARROW_RIGHT).perform();
  await driver.wait(canUndo, 2000, "moving XOR is an edit");
  const status = await (await find('header [role="status"]')).getText();
  const xor = await (await find('[data-component="XOR"]')).getAttribute("transform");

  // The desktop library starts closed. Opening and closing it is the author's choice, which narrowing keeps.
  assert.equal(await search.isDisplayed(), false, "the library starts closed at desktop width");
  await libraryButton.click();
  await driver.wait(until.elementIsVisible(library), 2000, "Library opens the desktop sidebar");
  await (await find('[aria-label="Close library"]')).click();
  assert.equal(await search.isDisplayed(), false);
  await resize(390, 844);
  await driver.wait(until.elementIsNotVisible(library), 2000, "a phone keeps the library out of the way");
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(search), 2000, "the sheet opens even though the desktop library is closed");
  await tap(await find('[aria-label="Close library"]'));
  await driver.wait(until.elementIsNotVisible(library), 2000);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-dock"), "library");
  await resize(1440, 844);
  assert.equal(await library.isDisplayed(), false, "the desktop library stays closed");
  assert.equal(await libraryButton.getAttribute("aria-expanded"), "false");

  await libraryButton.click();
  await driver.wait(until.elementIsVisible(library), 2000, "Library opens the desktop sidebar again");
  await resize(390, 844);
  await driver.wait(until.elementIsNotVisible(library), 2000, "narrowing again hides the library");
  await tap(libraryButton);
  await driver.wait(until.elementIsVisible(search), 2000, "Library opens the sheet");
  await resize(1440, 844);
  await driver.wait(async () => (await library.getRect()).width === 246, 2000, "widening docks the library");
  assert.equal(await search.isDisplayed(), true, "the docked library stays open");

  assert.equal(await value("Sum"), "1", "the simulation keeps its live inputs");
  assert.equal(await (await find('[data-component="XOR"]')).getAttribute("transform"), xor);
  assert.equal(await canUndo(), true, "the edit history stays");
  assert.equal(await (await find('header [role="status"]')).getText(), status, "view changes leave the save status alone");
});

test("Firefox keeps naming in view when an on-screen keyboard shortens a phone's viewport", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  await tap(await find('#dock [data-dock="OUTPUT"]'));
  const bar = await (await find("#context-bar")).getRect();
  await tap({ x: canvas.x + canvas.width / 2, y: bar.y - 50 });
  const name = await find("#component-id");
  await driver.wait(until.elementIsVisible(name), 2000);
  // A phone keyboard covers about 300 px. Browsers that resize the page for it shorten the layout viewport.
  await resize(390, 544);
  await driver.wait(async () => await inViewport(driver, name), 2000, "the name field moves above the keyboard");
  for (const control of [TITLE_MENU, "#dock", '[aria-label="Fit circuit"]']) {
    assert.equal(await inViewport(driver, await find(control)), true, `${control} stays reachable`);
  }
  await driver.actions().sendKeys("Probe", Key.ENTER).perform();
  await find('[data-component="Probe"]');
  assert.equal(await fitsPhoneWidth(driver), true);
});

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

for (const theme of ["light", "dark"]) {
  test(`Firefox keeps long signal lists keyboard accessible in ${theme} mode`, async t => {
    const workspace = await mkdtemp(join(tmpdir(), "logic-sim-ports-"));
    t.after(() => rm(workspace, { recursive: true, force: true }));
    const components = Array.from({ length: 16 }, (_, i) => [
      { id: `AddressLine${i}`, type: "INPUT", initial: 0 },
      { id: `DecodedOutput${i}`, type: "OUTPUT" },
    ]).flat();
    const id = randomUUID();
    await writeFile(join(workspace, "Ports.json"), JSON.stringify({
      version: 1, id, revision: randomUUID(), netlist: { components, wires: [] },
      positions: Object.fromEntries(components.map(({ id }, i) => [id, { x: 100 + i % 2 * 420, y: 120 + Math.floor(i / 2) * 100 }])),
    }));
    const { driver, find, reopen, type } = await openSharedEditor(t, workspace, { theme });
    await driver.manage().window().setRect({ width: 1024, height: 768 });
    await reopen(id);
    await showSignals(driver);
    const panel = await find("#signals");
    const canvas = await (await find("#canvas-scroll")).getRect();
    assert.ok(canvas.height > 400 && canvas.width > 400, "Signals leaves the canvas room");
    assert.ok((await panel.getRect()).x >= canvas.x + canvas.width - 1, "Signals sits beside the canvas");
    assert.equal(await driver.executeScript("return document.documentElement.scrollWidth === innerWidth"), true);
    assert.ok(await driver.executeScript(`
      const panel = arguments[0];
      panel.focus();
      return panel.scrollHeight > panel.clientHeight && panel.matches(":focus");
    `, panel), "a long panel takes focus to scroll");
    await type(Key.END);
    await driver.wait(() => driver.executeScript(`
      const last = [...document.querySelectorAll('#signal-outputs dt')].at(-1).getBoundingClientRect();
      const box = arguments[0].getBoundingClientRect();
      return last.top >= box.top && last.bottom <= box.bottom;
    `, panel), 2000, "the keyboard reaches the last output");
    const names = await driver.executeScript(`
      return [...document.querySelectorAll('#signal-outputs dt')].map(term => term.textContent);
    `);
    assert.deepEqual(names, components.filter(part => part.type === "OUTPUT").map(part => part.id));
    await expectIdentity(find, "Ports", "Saved");
  });
}

test("Firefox highlights only unknown bits of a bus output report", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, point, type, drawWire } = await openEditor(t);
  for (const [kind, name, x] of [["BUS_INPUT", "A", 155], ["BUS_OUTPUT", "Result", 600]]) {
    await driver.actions().move(await point(x, 150)).doubleClick().perform();
    await (await find('#picker-bus-width option[value="8"]')).click();
    await click(`#component-picker [data-place="${kind}"]`);
    await type(name, Key.ENTER);
  }
  await drawWire("A", "Result", "in");
  await click('[data-component="A"] .component-handle');
  const input = await driver.findElement(By.xpath('//*[@id="selection-actions"]//label[normalize-space(.)="Value"]/input'));
  await driver.executeScript("arguments[0].focus(); arguments[0].select()", input);
  await input.sendKeys("00000001", Key.ENTER);
  await showSignals(driver);
  const edit = await find('#signal-inputs button');
  await driver.wait(until.elementTextContains(edit, "00000001"), 3000);
  await edit.click();
  const live = await find('#signal-inputs input');
  assert.equal(await live.getAttribute("aria-label"), "A, 8-bit value");
  await type("11111111", Key.ESCAPE);
  assert.equal(await driver.executeScript("return document.activeElement === arguments[0]", edit), true);
  assert.equal((await namedOutputs(driver)).Result, "00000001");
  await type(Key.ENTER);
  await type("10x001x0", Key.ENTER);
  await driver.wait(async () => (await namedOutputs(driver)).Result === "10X001X0", 5000);
  assert.equal((await driver.findElements(By.css("#signal-inputs .signal-unknown"))).length, 2);
  assert.match(await (await find("#signal-outputs")).getText(), /8 bits/);
  const unknown = await driver.executeScript(`
    const value = document.querySelector('#signal-outputs .signal-value');
    return [...value.querySelectorAll('.signal-unknown')].map(bit => ({
      text: bit.textContent,
      highlighted: getComputedStyle(bit).color !== getComputedStyle(value).color,
    }));
  `);
  assert.deepEqual(unknown, [{ text: "X", highlighted: true }, { text: "X", highlighted: true }]);
});

test("Firefox builds a half adder from a blank circuit with the dock alone", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, type, point, drawWire, value } = await openEditor(t);
  assert.match(await (await find("#empty-board")).getText(), /Start with a component/);
  const placeFromDock = async (item, choice, x, y, name) => {
    await click(`#dock [data-dock="${item}"]`);
    if (choice) {
      assert.equal(await (await find(`#dock [data-dock="${item}"]`)).getAttribute("aria-expanded"), "true");
      await click(`#context-bar [data-choice="${choice}"]`);
    }
    assert.match(await (await find("#context-bar")).getText(), /Place [\s\S]*Click to place/);
    await driver.actions().move(await point(x, y)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(...(name ? [name] : []), Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000);
  };
  await placeFromDock("INPUT", null, 110, 165);
  await placeFromDock("INPUT", null, 110, 330);
  await placeFromDock("gates", "XOR", 340, 165, "xor");
  await placeFromDock("gates", "AND", 340, 330, "and");
  await placeFromDock("OUTPUT", null, 570, 165, "Sum");
  await placeFromDock("OUTPUT", null, 570, 330, "Carry");
  assert.equal((await findAll("[data-component]")).length, 6);
  for (const [source, target, input] of [
    ["A", "xor", "a"], ["B", "xor", "b"], ["A", "and", "a"], ["B", "and", "b"], ["xor", "Sum", "in"], ["and", "Carry", "in"],
  ]) await drawWire(source, target, input);
  const toggle = (id) => click(`[data-component="${id}"] .switch-track`);
  for (const [change, sum, carry] of [[null, "0", "0"], ["A", "1", "0"], ["B", "0", "1"], ["A", "1", "0"]]) {
    if (change) await toggle(change);
    await driver.wait(async () => await value("Sum") === sum && await value("Carry") === carry, 3000,
      `after ${change ?? "wiring"}, Sum ${sum} and Carry ${carry}`);
  }
  await showSignals(driver);
  assert.deepEqual(await namedOutputs(driver), { Sum: "1", Carry: "0" });
  await expectIdentity(find, "Untitled circuit", "Unsaved changes");
});

test("Firefox carries a 4-bit value from a dock Input to a dock Output", { timeout: 60_000 }, async (t) => {
  const { driver, find, click, type, point, drawWire, value } = await openEditor(t);
  const placeBus = async (item, x, name) => {
    await click(`#dock [data-dock="${item}"]`);
    assert.equal(await (await find("#placement-width")).getAttribute("value"), "1", "Input and Output start at one bit");
    await click('#placement-width option[value="4"]');
    await find(`[aria-label="4-bit ${item} preview"]`);
    await driver.actions().move(await point(x, 200)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(name, Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000);
  };
  await placeBus("INPUT", 150, "Data");
  await placeBus("OUTPUT", 560, "Shown");
  await drawWire("Data", "Shown", "in");
  assert.equal(await (await find(wireElement("Shown", "in"))).getAttribute("data-width"), "4");

  await click('[data-component="Data"] .component-handle');
  assert.match(await (await find("#width-locked")).getText(), /4 bits[\s\S]*Disconnect wires to change width/);
  const field = (label) => driver.findElement(By.xpath(`//*[@id="selection-actions"]//label[normalize-space(.)="${label}"]/input`));
  const live = await field("Value");
  await driver.executeScript("arguments[0].focus(); arguments[0].select()", live);
  await live.sendKeys("10x1", Key.ENTER);
  await driver.wait(async () => await value("Shown") === "10X1", 3000, "the output shows the same 4 bits");
  assert.equal(await (await field("Initial value")).getAttribute("value"), "0000", "the live value is not the initial value");
  await showSignals(driver);
  assert.equal((await namedOutputs(driver)).Shown, "10X1");
  assert.equal((await driver.findElements(By.css("#signal-outputs .signal-unknown"))).length, 1);
  await click("#reset-simulation");
  await driver.wait(async () => await value("Shown") === "0000", 3000, "Reset returns to the initial value");
});

test("the picker places components near the pointer and names them on the canvas", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, centerOf, distance, type } = await openEditor(t);
  const component = (id) => driver.wait(
    until.elementLocated(By.css(`[data-component="${id}"] .component-handle`)), 5000,
    `component ${id} should appear on the canvas`,
  );

  const gateSpot = await point(380, 165);
  await driver.actions().move(gateSpot).doubleClick().perform();
  const picker = await find("#component-picker");
  assert.ok(await picker.isDisplayed());
  assert.ok(distance(await centerOf(picker), gateSpot) < 160, "picker opens near the pointer");
  await click('#component-picker [data-place="XOR"]');
  assert.equal(await picker.isDisplayed(), false);
  const name = await find("#component-id");
  assert.ok(await name.isDisplayed());
  assert.equal(await name.getAttribute("value"), "XOR1");
  assert.ok(distance(await centerOf(name), gateSpot) < 80, "the name field opens on the new component");
  assert.ok(distance(await centerOf(await component("XOR1")), gateSpot) < 30, "XOR lands where intended");
  await type("xor", Key.ENTER);
  assert.equal(await name.isDisplayed(), false);
  assert.ok(distance(await centerOf(await component("xor")), gateSpot) < 30);

  await driver.actions().move(await point(120, 165)).doubleClick().perform();
  await click('#component-picker [data-place="INPUT"]');
  assert.equal(await name.getAttribute("value"), "A");
  await type(Key.ENTER);
  assert.equal(await find('[data-component="A"] .node-value').then((value) => value.getText()), "0");

  await driver.actions().move(await point(650, 165)).contextClick().perform();
  await click('#component-picker [data-place="OUTPUT"]');
  await type("1st", Key.ENTER);
  const hint = await find("#canvas-hint");
  assert.match(await hint.getText(), /invalid component ID "1st"/);
  assert.ok(distance(await centerOf(hint), await centerOf(name)) < 120, "the error appears beside the name field");
  assert.ok(await name.isDisplayed(), "the name field stays open with the ID selected to fix it");
  await type("Sum", Key.ENTER);
  assert.equal((await findAll('[data-component="Sum"]')).length, 1);
  assert.equal((await findAll('[data-component="OUT1"]')).length, 0);

  await driver.actions().doubleClick(await component("xor")).perform();
  assert.equal(await name.getAttribute("value"), "xor");
  await type("parity", Key.ESCAPE);
  assert.equal(await name.isDisplayed(), false);
  assert.equal((await findAll('[data-component="xor"]')).length, 1, "Escape keeps the current ID");

  // Text goes in all at once, as a paste does.
  await driver.actions().doubleClick(await component("xor")).perform();
  await driver.executeScript("document.execCommand('insertText', false, 'g'.repeat(5000))");
  assert.equal(await name.getAttribute("value"), "g".repeat(32), "a paste stops at the longest name a part can have");
  await type(Key.ENTER);
  await component("g".repeat(32));
  assert.equal(await hint.isDisplayed(), false, "that name is accepted");
});

test("a name still being typed is kept when the next press starts another action", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, type, drawWire, value } = await openEditor(t);
  const exists = async (id) => (await findAll(`[data-component="${id}"]`)).length === 1;
  await driver.actions().move(await point(120, 165)).doubleClick().perform();
  await click('#component-picker [data-place="INPUT"]');
  await type("Go");
  // Until the name is committed, the component still has its default ID.
  await click('[data-component="A"] .switch-track');
  assert.ok(await exists("Go"), "pressing the switch keeps the typed name");
  assert.equal(await value("Go"), "1", "the same press toggles the input");

  await driver.actions().move(await point(420, 165)).doubleClick().perform();
  await click('#component-picker [data-place="OUTPUT"]');
  await type("Lamp");
  await drawWire("Go", "OUT1", "in");
  assert.ok(await exists("Lamp"), "starting a wire keeps the typed name");
  assert.equal(await value("Lamp"), "1", "the same drag connects the wire");

  await driver.actions().move(await point(420, 330)).doubleClick().perform();
  await click('#component-picker [data-place="XOR"]');
  await type("gate");
  const before = await find('[data-component="Go"]').then((group) => group.getAttribute("transform"));
  await driver.actions().dragAndDrop(await find('[data-component="Go"] .component-handle'), { x: 0, y: 60 }).perform();
  assert.ok(await exists("gate"), "dragging another component keeps the typed name");
  assert.notEqual(await find('[data-component="Go"]').then((group) => group.getAttribute("transform")), before,
    "the same drag moves the component");
});

test("wiring from a pin previews the connection and keeps the circuit intact when it fails", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, centerOf, distance, place, pinCenter, point } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("INPUT", "", 120, 330);
  await place("XOR", "xor", 380, 165);
  await place("OUTPUT", "Sum", 650, 165);
  const target = async (id, name) => (await find(pin(id, name))).getAttribute("data-target");
  const wires = async () => (await findAll("[data-wire-to]")).length;

  const start = await pinCenter("A", "out");
  await driver.actions().move(start).press().move({ x: start.x + 90, y: start.y + 40 }).perform();
  const pending = await find(".pending-wire");
  const loose = await pending.getAttribute("d");
  assert.deepEqual(await Promise.all([target("xor", "a"), target("xor", "b"), target("Sum", "in")]),
    ["compatible", "compatible", "compatible"]);
  assert.equal(await target("B", "out"), "blocked", "an output pin cannot take a wire from an output");
  await driver.actions().move(await pinCenter("xor", "a")).perform();
  assert.equal(await (await find(pin("xor", "a"))).getAttribute("data-snapped"), "true");
  assert.notEqual(await pending.getAttribute("d"), loose, "the pending wire snaps to the target pin");
  assert.match(await (await find("#canvas-hint")).getText(), /A\.out to xor\.a/);
  await driver.actions().release().perform();
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.equal((await findAll(wireElement("xor", "a"))).length, 1);
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-wire-to"), "xor.a");
  assert.ok(distance(start, await pinCenter("A", "out")) < 1, "focusing the new wire keeps both pins in view");

  const xorA = await pinCenter("xor", "a");
  const bOut = await pinCenter("B", "out");
  await driver.actions().move(bOut).press().move(xorA).perform();
  assert.equal(await target("xor", "a"), "blocked", "a driven input pin is not a valid target");
  assert.equal(await target("xor", "b"), "compatible");
  const hint = await find("#canvas-hint");
  assert.match(await hint.getText(), /multiple drivers for xor\.a/, "the reason shows before release");
  await driver.actions().release().perform();
  assert.equal(await wires(), 1);
  assert.match(await hint.getText(), /multiple drivers for xor\.a/);
  assert.ok(distance(await centerOf(hint), xorA) < 120, "the error appears beside the pin");

  // A wire released on empty canvas waits there for a part to end it, and connects nothing until one is chosen.
  const empty = await point(520, 420);
  await driver.actions().move(bOut).press().move(empty).release().perform();
  const bar = await find("#context-bar");
  await driver.wait(async () => await bar.getAttribute("data-content") === "attaching", 2000, "the released wire offers parts");
  assert.match(await bar.getText(), /Connect 1 bit/);
  assert.deepEqual(await attachChoices(findAll), ["OUTPUT"], "a one-bit output offers an Output, and no Split");
  assert.ok(await (await find(".pending-wire")).isDisplayed(), "the wire stays drawn to where it was released");
  assert.equal(await wires(), 1);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(async () => !await bar.isDisplayed(), 2000, "Esc puts the waiting wire away");
  assert.equal(await wires(), 1);
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.match(await hint.getText(), /Wire canceled/);
  assert.ok(distance(await centerOf(hint), empty) < 120, "the cancel notice appears where the wire was dropped");

  await driver.actions().move(await pinCenter("Sum", "in")).press().move(await pinCenter("xor", "out")).release().perform();
  assert.equal((await findAll(wireElement("Sum", "in"))).length, 1, "a wire can start from an input pin");

  await (await find(pin("B", "out"))).click();
  await driver.actions().move({ x: bOut.x + 60, y: bOut.y - 80 }).perform();
  assert.ok(await (await find(".pending-wire")).isDisplayed(), "a clicked pin keeps a wire on the pointer");
  await (await find(pin("xor", "b"))).click();
  assert.equal(await wires(), 3);
});

test("inputs toggle on the canvas without moving or starting a wire", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, place, drawWire, value } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("OUTPUT", "Y", 420, 165);
  await drawWire("A", "Y", "in");
  const toggle = await find('[data-component="A"] .input-switch');
  const track = await find('[data-component="A"] .switch-track');
  const position = () => find('[data-component="A"]').then((group) => group.getAttribute("transform"));
  const placed = await position();
  assert.equal(await toggle.getAttribute("role"), "switch");
  assert.equal(await toggle.getAttribute("aria-checked"), "false");

  await track.click();
  assert.deepEqual(await Promise.all([value("A"), value("Y")]), ["1", "1"]);
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  assert.equal(await position(), placed, "toggling does not move the input");
  assert.equal((await findAll(".pending-wire")).length, 0, "toggling does not start a wire");
  assert.equal(await (await find(wireElement("Y", "in"))).getAttribute("data-level"), "1");

  const { x, y, height } = await toggle.getRect();
  await driver.actions().move({ x: Math.round(x + 4), y: Math.round(y + height / 2) }).press()
    .move({ x: Math.round(x + 4), y: Math.round(y + height / 2 + 70) }).release().perform();
  assert.notEqual(await position(), placed, "dragging from the switch moves the input");
  assert.equal(await value("A"), "1", "dragging does not toggle");
  const moved = await position();
  const body = await find('[data-component="A"] .component-handle');
  await driver.actions().dragAndDrop(body, { x: 40, y: 0 }).perform();
  assert.notEqual(await position(), moved, "dragging the body moves the input");
  assert.equal(await value("A"), "1");

  await track.click();
  assert.deepEqual(await Promise.all([value("A"), value("Y")]), ["0", "0"]);
});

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
  const wireMiddle = await point(Math.round((174 + 366) / 2) + 48, 165);
  await driver.actions().move(wireMiddle).click().perform();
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

test("the keyboard places, wires, toggles, renames, and removes", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, board, value, type, point } = await openEditor(t);
  const focus = async (selector) => driver.executeScript("arguments[0].focus()", await find(selector));
  const position = (id) => find(`[data-component="${id}"]`).then((group) => group.getAttribute("transform"));
  await driver.executeScript("arguments[0].focus()", board);

  await type("a");
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-label"), "Find a component",
    "A finds a component in the library");
  await type("inp", Key.ENTER);
  assert.equal(await (await find("#component-id")).getAttribute("value"), "A");
  await type(Key.ENTER);
  await type("a", Key.ARROW_DOWN, Key.ENTER);
  assert.equal(await (await find("#component-id")).getAttribute("value"), "OUT1", "arrow keys choose in the library");
  await type("Y", Key.ENTER);
  assert.notEqual(await position("Y"), await position("A"), "keyboard placement avoids stacking components");

  await focus(pin("A", "out"));
  await type(Key.ENTER);
  assert.equal((await findAll(".pending-wire")).length, 1);
  await type(Key.ESCAPE);
  assert.equal((await findAll(".pending-wire")).length, 0, "Esc cancels a wire");
  await type(Key.ENTER);
  const anchored = await (await find(".pending-wire")).getAttribute("d");
  await driver.actions().move(await point(300, 420)).perform();
  assert.equal(await (await find(".pending-wire")).getAttribute("d"), anchored, "a keyboard wire ignores the mouse");
  await focus(pin("Y", "in"));
  assert.equal(await (await find(pin("Y", "in"))).getAttribute("data-snapped"), "true", "the focused pin is the target");
  await type(Key.ENTER);
  assert.equal((await findAll(wireElement("Y", "in"))).length, 1);

  await focus('[data-component="A"] .input-switch');
  await type(Key.SPACE);
  assert.deepEqual(await Promise.all([value("A"), value("Y")]), ["1", "1"]);
  await type("t");
  assert.equal(await value("Y"), "0", "T toggles the focused switch");
  await focus('[data-component="A"] .component-handle');
  await type(Key.ENTER, "t");
  assert.equal(await value("Y"), "1", "T toggles the selected input");
  const placed = await position("A");
  await type(Key.ARROW_DOWN, Key.ARROW_RIGHT);
  assert.notEqual(await position("A"), placed, "arrow keys move the focused component");

  await type(Key.F2);
  const name = await find("#component-id");
  assert.equal(await name.getAttribute("value"), "A");
  await type("In", Key.ENTER);
  assert.equal((await findAll(wireElement("Y", "in"))).length, 1);
  assert.equal(await value("In"), "1", "renaming keeps the wire and the input value");
  await openCircuitMenu(driver);
  await driver.findElement(By.linkText("Setup")).then((link) => driver.executeScript("arguments[0].focus()", link));
  await type(Key.BACK_SPACE, Key.DELETE);
  assert.equal((await findAll('[data-component="In"]')).length, 1, "editing keys outside the canvas leave the circuit alone");

  await focus(wireElement("Y", "in"));
  await type(Key.ENTER, Key.DELETE);
  assert.equal((await findAll("[data-wire-to]")).length, 0);
  await focus('[data-component="Y"] .component-handle');
  await type(Key.ENTER, Key.BACK_SPACE);
  assert.equal((await findAll('[data-component="Y"]')).length, 0);

  await type("?");
  assert.ok(await (await find("#shortcuts")).isDisplayed(), "? lists the shortcuts");
  await type(Key.ESCAPE);
  await driver.wait(async () => !await (await find("#shortcuts")).isDisplayed(), 2000, "Esc closes the shortcuts");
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

test("Firefox builds, corrects, and simulates a half adder on the canvas", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, point, place, drawWire, value, type, centerOf, distance } =
    await openEditor(t, { fromSetupPage: true });
  const connections = [
    ["A", "xor", "a"], ["B", "xor", "b"], ["A", "and", "a"], ["B", "and", "b"],
    ["xor", "Sum", "in"], ["and", "Carry", "in"],
  ];
  async function clickWire(source, target, input) {
    await click(pin(source, "out"));
    await click(pin(target, input));
  }

  // The layout fits a narrow test window, since Firefox may not honor the requested size.
  await place("INPUT", "", 110, 165);
  await place("INPUT", "", 110, 330);
  await place("XOR", "xor", 340, 165);
  await place("AND", "", 340, 330);
  await place("OUTPUT", "Sum", 570, 165);
  await place("OUTPUT", "Carry", 570, 330);
  assert.deepEqual(await Promise.all([value("A"), value("B")]), ["0", "0"]);
  assert.equal(await value("Sum"), "X");

  await drawWire("A", "xor", "a");
  await drawWire("B", "xor", "b");
  await drawWire("A", "AND1", "a");
  await clickWire("B", "AND1", "b");
  await clickWire("xor", "Sum", "in");
  await clickWire("AND1", "Carry", "in");
  await drawWire("B", "xor", "a");
  assert.match(await (await find("#canvas-hint")).getText(), /multiple drivers for xor\.a/);
  assert.equal((await findAll("[data-wire-to]")).length, 6);

  await driver.actions().doubleClick(await find('[data-component="AND1"] .component-handle')).perform();
  await type("and", Key.ENTER);
  assert.equal((await findAll("[data-wire-to]")).length, 6, "renaming a wired gate keeps its wires");

  const route = () => find(`${wireElement("Carry", "in")} .wire-line`).then((line) => line.getAttribute("d"));
  const original = await route();
  await driver.actions().move(await point(336, 330)).press().move(await point(376, 390)).release().perform();
  assert.notEqual(await route(), original);

  const toggle = (id) => click(`[data-component="${id}"] .switch-track`);
  for (const [change, sum, carry, levels] of [
    [null, "0", "0", "000000"], ["B", "1", "0", "010110"],
    ["A", "0", "1", "111101"], ["B", "1", "0", "101010"],
  ]) {
    if (change) await toggle(change);
    assert.deepEqual(await Promise.all([value("Sum"), value("Carry")]), [sum, carry]);
    const actual = await Promise.all(connections.map(async ([, id, input]) =>
      (await find(wireElement(id, input))).getAttribute("data-level")));
    assert.equal(actual.join(""), levels);
  }

  const sumWire = await point(455, 165);
  await driver.actions().move(sumWire).click().perform();
  assert.match(await (await find("#selection-actions")).getText(), /xor\.out[\s\S]*Sum\.in/);
  await click('#selection-actions [data-action="delete"]');
  assert.equal(await value("Sum"), "X");
  await clickWire("xor", "Sum", "in");
  assert.equal(await value("Sum"), "1");
  await click('[data-component="and"] .component-handle');
  await click('#selection-actions [data-action="delete"]');
  assert.equal(await value("Carry"), "X");
  assert.equal((await findAll("[data-wire-to]")).length, 3);
  assert.equal(await value("A"), "1");
  await openCircuitMenu(driver);
  await driver.findElement(By.linkText("Setup")).click();
  await driver.findElement(By.linkText("Open blank editor"));
});

test("the library scrolls to long saved names and keeps built-ins available after a failed reload", async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-library-"));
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
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-left-out-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const contents = (...ids) => JSON.stringify({
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: { components: ids.map((id) => ({ id, type: "INPUT", initial: 0 })), wires: [] },
    positions: Object.fromEntries(ids.map((id, index) => [id, { x: 120, y: 120 + index * 60 }])),
  });
  const torn = "WideCombinationalSignalSelectorWithNamedPorts";
  const good = ["Good", "Good 2", "Good 3", "Good 4"];
  // The first circuit is selected, and its pins fill a few lines below the list, as a real circuit's do.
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

  // However many there are, a phone's sheet keeps its buttons in reach. The files come last in the list that scrolls.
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

test("Firefox places a saved full adder and simulates its named pins", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-linked-"));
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
  assert.equal((await findAll(pickerItem(clock))).length, 0, "stateful circuits are ineligible");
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
  await driver.wait(until.elementTextContains(await find("#library-saved"), "clock or flip-flop"), 5000);
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false, "stateful circuits cannot be placed");
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true, "but they can be opened");
  await driver.actions().move(await point(420, 520)).doubleClick().perform();
  await driver.wait(until.elementLocated(By.css(pickerItem(named))), 5000);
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
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-ripple-adder-"));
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
  // The adder is built from the library, so it is open beside the canvas before the first part goes down.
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

  const client = new Client({ name: "logic-sim-ripple-adder-test", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { LOGIC_SIM_PAIRING_CODE: code },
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
    // Every input pin on the finished adder is occupied. Add an unwired output as a probe target.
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
    // Undo the probe, so the reload below starts from a clean editor and not from this draft.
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
  // Open the picker on empty canvas beside the outputs. The carry chain's right-angled detours run below the adders.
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
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-repair-"));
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

// Clock, high and low bits of the 2-bit counter after each clock step from 000.
const counterCounts = ["101", "001", "110", "010", "111", "011", "100", "000"];

async function wireCounter({ click, drawWire }) {
  await drawWire("clock", "q0", "clk");
  await drawWire("clock", "q1", "clk");
  await drawWire("invert", "q0", "d");
  await drawWire("xor", "q1", "d");
  for (const [source, target, input] of [
    ["q0", "invert", "in"], ["q0", "xor", "a"], ["q1", "xor", "b"], ["q0", "low", "in"], ["q1", "high", "in"],
  ]) {
    await click(pin(source, "q"));
    await click(pin(target, input));
  }
}

/** Reads the counter's clock, high and low bits as one string, such as "101". */
function counterReader({ driver, value }) {
  const readCount = async () => (await Promise.all(["clock", "high", "low"].map(value))).join("");
  const expectCount = (signals, message = `clock and count should be ${signals}`) =>
    driver.wait(async () => await readCount() === signals, 5000, message);
  return { readCount, expectCount };
}

test("Firefox runs the 2-bit counter from contextual simulation controls", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, place, value, type } = editor;
  const { readCount, expectCount } = counterReader(editor);
  const statusText = async () => (await find("#status")).getText();

  assert.deepEqual(await simulationControls(findAll), [], "a blank draft has nothing to run");
  for (const [kind, id, x, y] of [
    ["NOT", "invert", 110, 255], ["XOR", "xor", 110, 410], ["OUTPUT", "low", 620, 150],
    ["OUTPUT", "high", 620, 330], ["DFF", "q0", 350, 150], ["DFF", "q1", 350, 330],
  ]) await place(kind, id, x, y);
  assert.deepEqual(await simulationControls(findAll), [], "gates and flip-flops alone have no input or clock to run or reset");
  const quiet = await statusText();
  await type("r", "c", "p");
  await driver.sleep(300);
  assert.equal(await statusText(), quiet, "simulation shortcuts do nothing without an input or clock");

  await place("CLOCK", "clock", 110, 150);
  assert.deepEqual(await simulationControls(findAll), ["Play", "Step clock", "Reset simulation"]);
  const [playback, manualStep, reset] = await Promise.all(["#clock-playback", "#step-clock", "#reset-simulation"].map(find));
  const hints = async (control) => [await control.getAttribute("title"), await control.getAttribute("aria-keyshortcuts")];
  assert.deepEqual(await hints(playback), ["Play clock (P)", "P"]);
  assert.deepEqual(await hints(manualStep), ["Step clock (C)", "C"]);
  assert.deepEqual(await hints(reset), ["Reset simulation (R)", "R"]);
  const group = await (await find('[role="group"][aria-label="Simulation"]')).getRect();
  const header = await (await find("header")).getRect();
  const canvas = await (await find("#canvas-scroll")).getRect();
  const history = await (await find('button[title^="Redo"]')).getRect();
  assert.ok(group.y + group.height <= header.y + header.height && group.x > history.x + history.width && group.x > canvas.x,
    "the controls sit in the header after Undo and Redo, clear of the circuit");

  for (const id of ["q0", "q1"]) {
    await click(`[data-component="${id}"] .component-handle`);
    await click('#selection-actions select option[value="0"]');
    await driver.wait(async () => await value(id) === "0", 5000, `${id} starts at 0`);
  }
  await wireCounter(editor);
  await expectCount("000");
  const identity = await (await find('header [role="status"]')).getText();
  const redo = await find('button[title^="Redo"]');
  assert.equal(await redo.isEnabled(), false);

  await click("#step-clock");
  await expectCount("101");
  await type("c");
  await expectCount("001");

  await type("p");
  await expectName(driver, playback, "Pause");
  assert.equal(await playback.getAttribute("title"), "Pause clock (P)");
  assert.equal(await manualStep.getAttribute("aria-disabled"), "true");
  assert.equal(await manualStep.getAttribute("title"), "Pause to step the clock");
  await expectCount("110", "Play continues from the current count");
  await type("c");
  await manualStep.click();
  await type("p");
  await expectName(driver, playback, "Play");
  assert.notEqual(await manualStep.getAttribute("aria-disabled"), "true");
  const held = await readCount();
  assert.notEqual(held, "000");
  await driver.sleep(650);
  assert.equal(await readCount(), held, "Pause holds the count");
  assert.doesNotMatch(await statusText(), /Clock stepped/, "Step clock and C do nothing during playback");

  await playback.click();
  await expectCount(counterCounts[(counterCounts.indexOf(held) + 1) % counterCounts.length], "Play resumes from the paused count");
  await type("r");
  await expectName(driver, playback, "Play");
  await expectCount("000");
  await driver.sleep(650);
  await expectCount("000", "Reset stops playback at the declared start");

  await type("p");
  await expectCount("101");
  await reset.click();
  await expectCount("000");
  await expectName(driver, playback, "Play");
  assert.equal(await (await find('header [role="status"]')).getText(), identity, "simulation leaves the save status alone");
  assert.equal(await redo.isEnabled(), false);
  await click('button[title^="Undo"]');
  await driver.wait(async () => (await findAll("[data-wire-to]")).length === 8, 5000, "Undo reverses the last wire, not a clock step");
});

for (const theme of ["light", "dark"]) {
  test(`the ${theme} clock controls tell paused from playing without relying on tone`, async (t) => {
    const { driver, find, place, value, type } = await openEditor(t, { theme });
    await place("CLOCK", "clock", 110, 150);
    const [playback, manualStep] = await Promise.all(["#clock-playback", "#step-clock"].map(find));
    // A control's colors, border and opacity, and the contrast of its icon and label against what lies behind it.
    const look = (control) => driver.executeScript(`
      const channels = (color) => {
        const values = color.match(/[\\d.]+/g).map(Number);
        return color.startsWith("color(") ? values.slice(0, 3).map((value) => value * 255) : values.slice(0, 3);
      };
      const luminance = (color) => {
        const [r, g, b] = channels(color).map((value) => {
          const channel = value / 255;
          return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const opaque = (color) => !/^rgba\\(.*, 0\\)$/.test(color) && color !== "transparent";
      let behind = arguments[0];
      while (!opaque(getComputedStyle(behind).backgroundColor)) behind = behind.parentElement;
      const [light, dark] = [getComputedStyle(arguments[0]).color, getComputedStyle(behind).backgroundColor]
        .map(luminance).sort((a, b) => b - a);
      const { backgroundColor, color, opacity, borderTopStyle } = getComputedStyle(arguments[0]);
      return { backgroundColor, color, opacity, borderTopStyle, contrast: (light + 0.05) / (dark + 0.05) };
    `, control);
    // Buttons animate between states, so wait for each look to settle.
    const expectLook = (control, matches, message) => driver.wait(async () => matches(await look(control)), 2000, message);
    const readable = 4.5;

    const paused = await look(playback);
    assert.equal(paused.opacity, "1");
    assert.ok(paused.contrast >= readable, `Play reads at ${paused.contrast.toFixed(1)}:1 while paused`);
    // The shortcut moved from a visible key badge to the tooltip and the accessible shortcut.
    assert.equal(await playback.getAttribute("aria-keyshortcuts"), "P");
    assert.match(await playback.getAttribute("title"), /\bP\b/);
    assert.equal(await driver.executeScript("return arguments[0].querySelector('kbd')", playback), null);
    assert.notEqual((await look(manualStep)).borderTopStyle, "dashed");

    await type("p");
    await driver.wait(async () => await value("clock") === "1", 2000, "the clock plays");
    await expectLook(playback, ({ backgroundColor, color }) => backgroundColor !== paused.backgroundColor
      && color !== paused.color, "playing fills the Pause control");
    const playing = await look(playback);
    assert.ok(playing.contrast >= readable, `Pause reads at ${playing.contrast.toFixed(1)}:1 while playing`);
    await expectLook(manualStep, ({ opacity, borderTopStyle }) => Number(opacity) < 1 && borderTopStyle === "dashed",
      "Step clock is dimmed and dashed while unavailable");

    await type("p");
    await expectLook(playback, (current) => JSON.stringify(current) === JSON.stringify(paused), "paused looks as before playback");
    await expectLook(manualStep, ({ opacity, borderTopStyle }) => opacity === "1" && borderTopStyle !== "dashed",
      "Step clock is available again");
  });
}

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
      companion.listen(43167, "127.0.0.1", resolve);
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

test("the bundled MCP viewer toggles inputs and steps the clock in Firefox", { timeout: 90_000 }, async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "logic-sim-firefox-"));
  const archive = fileURLToPath(new URL("logic-sim-on-steroids.mcpb", site));
  const cli = fileURLToPath(new URL("./cli/cli.js", import.meta.resolve("@anthropic-ai/mcpb/cli")));
  const client = new Client({ name: "logic-sim-firefox-test", version: "1.0.0" });
  t.after(async () => {
    try {
      await client.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  execFileSync(process.execPath, [cli, "unpack", archive, directory]);
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(directory, "server", "stdio.mjs")], cwd: tmpdir(),
  }));
  const circuit = {
    components: [
      { id: "D", type: "INPUT", initial: 0 }, { id: "Clock", type: "CLOCK" },
      { id: "Latch", type: "DFF", initial: 0 }, { id: "Q", type: "OUTPUT" },
    ],
    wires: [
      ["D", "out", "Latch", "d"], ["Clock", "out", "Latch", "clk"], ["Latch", "q", "Q", "in"],
    ].map(([fromId, fromPin, toId, toPin]) => ({
      from: { component: fromId, pin: fromPin }, to: { component: toId, pin: toPin },
    })),
  };
  const { tools } = await client.listTools();
  const uri = tools.find(({ name }) => name === "show_circuit")._meta.ui.resourceUri;
  const { contents: [viewer] } = await client.readResource({ uri });
  const result = await client.callTool({ name: "show_circuit", arguments: { circuit } });
  assert.ok(!result.isError, JSON.stringify(result));
  const url = await servePages(t);
  const driver = await openFirefox(t);
  await driver.get(url);
  await driver.executeScript((html, netlist, toolResult) => {
    const frame = document.createElement("iframe");
    frame.setAttribute("sandbox", "allow-scripts");
    frame.style.cssText = "width: 100%; height: 440px;";
    frame.srcdoc = '<meta http-equiv="Content-Security-Policy" content="connect-src \'none\'">' + html;
    window.addEventListener("message", ({ source, data }) => {
      if (source !== frame.contentWindow) return;
      const send = (payload) => source.postMessage({ jsonrpc: "2.0", ...payload }, "*");
      if (data.method === "ui/initialize") {
        send({ id: data.id, result: {
          protocolVersion: data.params.protocolVersion,
          hostInfo: { name: "Firefox test host", version: "1.0.0" },
          hostCapabilities: {}, hostContext: {},
        } });
      } else if (data.method === "ui/notifications/initialized") {
        send({ method: "ui/notifications/tool-input", params: { arguments: { circuit: netlist } } });
        send({ method: "ui/notifications/tool-result", params: toolResult });
      }
    });
    document.body.replaceChildren(frame);
  }, viewer.text, circuit, result);

  await driver.switchTo().frame(await driver.findElement(By.css("iframe")));
  const view = await driver.wait(until.elementLocated(By.id("view")), 5_000, "the viewer loads in its frame");
  await driver.wait(until.elementIsVisible(view), 5_000);
  const input = await driver.findElement(By.css("#inputs button"));
  const step = await driver.findElement(By.id("step"));
  const output = await driver.findElement(By.css("#outputs strong"));
  assert.equal(await output.getText(), "0");
  await input.click();
  assert.equal(await input.getAttribute("aria-pressed"), "true");
  assert.equal(await output.getText(), "0");
  await step.click();
  assert.equal(await output.getText(), "1");
  await input.click();
  await step.click();
  assert.equal(await output.getText(), "1");
  await step.click();
  assert.equal(await output.getText(), "0");
});

async function openSharedEditor(t, sourceWorkspace, options) {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-workspace-firefox-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  if (sourceWorkspace) await cp(sourceWorkspace, workspace, { recursive: true });
  const { code, stop: stopCompanion } = await launchCompanion(t, workspace);
  // These workflows browse saved circuits beside the canvas, so they start with the library open.
  const editor = await openEditor(t, { library: true, ...options });
  const { driver, find, click, type, point } = editor;
  const readCircuit = async (name) => JSON.parse(await readFile(join(workspace, `${name}.json`), "utf8"));
  const connect = async (pairingCode = code) => {
    await showWorkspace(driver);
    await (await driver.wait(until.elementLocated(By.id("pairing-code")), 5000, "the dialog asks for a code")).sendKeys(pairingCode);
    await click("#workspace-connect");
    const saveButton = await driver.wait(until.elementLocated(By.id("workspace-save")), 5000, "workspace pairing should complete");
    await driver.wait(until.elementIsVisible(saveButton), 5000, "paired workspace should be visible");
    await click("#workspace-close");
  };
  const save = async (name, { updating = false } = {}) => {
    await showWorkspace(driver);
    await driver.wait(until.elementIsEnabled(await find("#workspace-close")), 5000, "load Circuits before saving");
    if (!updating) await (await find("#circuit-name")).sendKeys(name);
    await click("#workspace-save");
    const status = await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
    await driver.wait(until.elementTextContains(status, `Saved ${name}`), 5000, `save ${name}`);
    await click("#workspace-close");
    return readCircuit(name);
  };
  const reopen = (id) => openSaved(driver, id);
  const placeSaved = async (id, name, x, y) => {
    await driver.actions().move(await point(x, y)).doubleClick().perform();
    const item = await driver.wait(until.elementLocated(By.css(`#component-picker [data-place="${id}"]`)), 5000);
    await item.click();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(name, Key.ENTER);
  };
  const wire = async (from, output, to, input) => {
    await click(pin(from, output));
    await click(pin(to, input));
    await driver.wait(until.elementLocated(By.css(wireElement(to, input))), 5000, `wire ${from}.${output} to ${to}.${input}`);
  };
  const disconnect = async (id, input) => {
    const route = await find(wireElement(id, input));
    await focusWire(driver, route);
    await type(Key.ENTER, Key.DELETE);
    await driver.wait(until.stalenessOf(route), 5000);
  };
  const setValue = async (id, label, value) => {
    await click(`[data-component="${id}"] .component-handle`);
    const field = await driver.findElement(By.xpath(`//*[@id="selection-actions"]//label[normalize-space(.)="${label}"]/input`));
    await driver.executeScript("arguments[0].focus(); arguments[0].select()", field);
    await field.sendKeys(value, Key.ENTER);
  };
  const client = new Client({ name: "logic-sim-workspace-firefox", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { LOGIC_SIM_PAIRING_CODE: code },
  }));
  await connect();
  return { ...editor, workspace, code, stopCompanion, client, connect, save, reopen, readCircuit, placeSaved, wire, disconnect, setValue };
}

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

async function saveAdderForAlu(code) {
  const save = async (name, components, connections) => {
    const wires = connections.map(([from, port, to, pin]) => ({ from: { component: from, pin: port }, to: { component: to, pin } }));
    const positions = Object.fromEntries(components.map(({ id }, index) => [id, { x: 90 + index * 36, y: 120 }]));
    const response = await fetch("http://127.0.0.1:43167/circuits", {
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
  // Make room for the result port at x = 1165 without changing the circuit scale.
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
  // Place every gate before wiring them: right-angled routes run along pin rows, where a later placement would land on a wire.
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

test("Firefox can reorder individual bus bits and show an undriven lane", { timeout: 45_000 }, async (t) => {
  const { driver, place, value, wire, disconnect, setValue } = await openSharedEditor(t);
  await place("BUS_INPUT", "A", 145, 180);
  await place("SPLIT", "split", 355, 180);
  await place("JOIN", "join", 595, 180);
  await place("BUS_OUTPUT", "Result", 825, 180);
  await wire("A", "out", "split", "in");
  await wire("join", "out", "Result", "in");
  for (const bit of [0, 1, 2, 3]) await wire("split", `bit${bit}`, "join", `bit${bit}`);
  const expectValue = (expected) => driver.wait(async () => await value("Result") === expected, 5000, `bus result should be ${expected}`);
  await setValue("A", "Value", "0001");
  await expectValue("0001");
  await disconnect("join", "bit0");
  await disconnect("join", "bit3");
  await wire("split", "bit0", "join", "bit3");
  await wire("split", "bit3", "join", "bit0");
  await expectValue("1000");
  await disconnect("join", "bit0");
  await expectValue("100X");
});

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

/** Moves between placements and drafts of the 4-bit CPU example and reads the view of each circuit. */
/**
 * The bar under an opened subcircuit's header counts the saved placements that use it and says that a save reaches
 * every use, even for one placement, whose parent may be used several times. Its tooltip names the parent circuits.
 */
async function expectPlacements(find, count, parents) {
  const placements = await find('#subcircuit-navigation [role="status"]');
  const text = await placements.getText();
  assert.match(text, count === 1 ? /\b1 placement\b/ : new RegExp(`\\b${count} placements\\b`));
  assert.match(text, /\b(sav(e|es|ed|ing)|chang(e|es|ed|ing)|updat(e|es|ed|ing))\b/i, `"${text}" says what a save does`);
  assert.match(text, /\b(all|every|each)\b/i, `"${text}" says that a save reaches every use`);
  assert.match(await placements.getAttribute("title"), parents);
}

function circuitNavigation({ driver, find, click, type, centerOf }) {
  const handle = (id) => find(`[data-component="${id}"] .component-handle`);
  const zoom = async () => (await find('[aria-label="Reset zoom to 100%"]')).getText();
  // Where a component sits on screen. In a window of the same size, a restored view puts it back in the same place,
  // even when a bar above the canvas has come or gone since.
  const viewOf = async (id) => ({ zoom: await zoom(), ...await centerOf(await handle(id)) });
  const expectView = async (id, expected, message) => {
    const actual = await viewOf(id);
    assert.equal(actual.zoom, expected.zoom, `${message}: zoom`);
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 2, `${message}: ${JSON.stringify({ actual, expected })}`);
  };
  /** How far a component's handle sits inside the left edge of the canvas. */
  const clearance = async (id) => (await centerOf(await handle(id))).x - (await (await find("#canvas-scroll")).getRect()).x;
  // Focus without scrolling, so selecting a placement leaves the view where the test put it.
  const select = async (id) => {
    await driver.executeScript("arguments[0].focus({ preventScroll: true })", await handle(id));
    await type(Key.ENTER);
  };
  const openSelected = async (name) => {
    await click('[data-action="open-saved-circuit"]');
    await driver.wait(async () => driver.executeScript(`
      return !document.querySelector("main").inert
        && document.querySelector("header h1")?.textContent === arguments[0];
    `, name), 5000, `open ${name}`);
  };
  const openPlacement = async (id, name) => {
    await select(id);
    await openSelected(name);
  };
  const backTo = async (id) => {
    await (await find("#subcircuit-back")).sendKeys(Key.SPACE);
    await driver.wait(async () => (await find("#status")).getText().then((text) => text === `${id} selected.`), 5000);
  };
  const zoomToward = async (id) => {
    const before = parseInt(await zoom());
    const { x, y } = await centerOf(await handle(id));
    await driver.actions().scroll(Math.round(x), Math.round(y), 0, -120).perform();
    await driver.wait(async () => parseInt(await zoom()) > before, 2000, `zoom toward ${id}`);
  };
  const pan = async (x, y) => {
    await click("#hand-tool");
    const area = await (await find("#canvas-scroll")).getRect();
    const grab = { x: Math.round(area.x + area.width * 0.6), y: Math.round(area.y + area.height * 0.6) };
    await driver.actions().move(grab).press().move({ x: grab.x + x, y: grab.y + y }).release().perform();
    await click("#hand-tool");
  };
  return { zoom, viewOf, expectView, clearance, select, openSelected, openPlacement, backTo, zoomToward, pan };
}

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

  // Pan the subcircuit away from its fitted view, then edit it.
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

  // Another placement of the same saved circuit opens its draft at the view it was left with.
  await reopen(cpu.id);
  await openPlacement("Program", "CPU Program");
  await expectView("One", programView, "the CPU's placement reuses the CPU Program view");
  assert.equal(await (await find('[data-component="Zero"]')).getAttribute("transform"), movedZero);
  await chord("z", process.platform === "darwin" ? Key.COMMAND : Key.CONTROL);
  assert.equal(await (await find('[data-component="Zero"]')).getAttribute("transform"), originalZero);
  await backTo("Program");

  // Each level of a nested path keeps its own view.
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

  // The library opens each draft as it was left.
  await openSelected("4-bit ALU");
  await reopen(program.id);
  assert.equal(await driver.executeScript('return document.querySelector("#subcircuit-back")'), null);
  await expectView("One", programView, "the library reopens CPU Program at its view");
  await openListedDraft(driver, "Untitled circuit");
  assert.equal(await (await find('[data-component="MyProgram"]')).isDisplayed(), true);
  await expectView("MyProgram", untitledView, "the library reopens the untitled draft at its view");
  // The zoomed view leaves MyClock off screen, where the canvas skips painting its value.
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

  // Two direct placements even though Crossroads indirectly uses four copies.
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
  await driver.findElement(By.xpath('//button[contains(., "Restore inputs")]')).click();
  await driver.wait(async () => await value("Word") === "10X1", 3000);
  await expectIdentity(find, "child", "Saved");
  await setValue("Data", "Value", "0010");
  await backTo("Probe");
  assert.equal(await value("Result"), "10X1");
  await reopen(child.id);
  assert.deepEqual(await namedOutputs(driver), { Word: "0000", On: "1" }, "opening directly uses the saved defaults");
  assert.deepEqual(await readCircuit("child"), child);
});

const actionNamed = (driver, name) =>
  driver.findElement(By.xpath(`//button[normalize-space(.)="${name}" or @aria-label="${name}"]`));

async function nameNewCircuit(driver, name) {
  const field = await driver.findElement(By.css("dialog[open] input"));
  await field.clear();
  await field.sendKeys(name, Key.ENTER);
}

/** The circuit's netlist with one placement using another saved circuit, and everything else as it was. */
const relinked = ({ netlist }, id, circuitId) =>
  ({ ...netlist, components: netlist.components.map((part) => part.id === id ? { ...part, circuitId } : part) });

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

/** The bar under the header while a circuit is open from a placement. */
const pathBar = async (find) => (await find("#subcircuit-navigation")).getText();
/** Names the circuit in a dialog that refuses the name, and returns the reason. The dialog stays open. */
async function refusedName(driver, name) {
  await nameNewCircuit(driver, name);
  return (await driver.wait(until.elementLocated(By.css('dialog[open] [role="alert"]')), 5000, `${name} is refused`)).getText();
}
async function makeIndependent(driver) {
  await (await actionNamed(driver, "Make independent")).click();
  return driver.wait(until.elementLocated(By.css("dialog[open] input")), 5000, "Make independent asks for a name");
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
  assert.match(await pathBar(find), /Inputs from DownLights/);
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
  // A second download gets a name like this one, which a new circuit can't have.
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
  // Without a driver the output reads X, which tells the changed copy from the original.
  await disconnect("leafOut", "in");
  await makeIndependent(driver);
  await type(Key.ENTER);
  await circuitOpened(driver, "middle");
  await driver.wait(async () => await value("y") === "X", 3000, "the followed placement uses the changed copy");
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
  assert.match(await pathBar(find), new RegExp(`No saved placements yet.*Inputs from ${placement}`, "s"));
  assert.deepEqual(Object.values(await namedOutputs(driver)).sort(), ["0", "1"], "A is 1 and B is 0, as in the parent");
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
  const expectClearance = (id, before, wide, message) => driver.wait(async () => {
    const shrink = wide.width - (await canvasRect()).width;
    return shrink > 0 && Math.abs(await clearance(id) - Math.max(before - shrink / 2, Math.min(48, before))) < 2;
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

const denseTrace = ["X110011", "X101010", "X101101", "X000100"];
const denseLimit = /a circuit needs 1–256 components and at most 512 wires/;

function generateDenseSheet() {
  const generator = fileURLToPath(new URL("../../examples/dense-sheet/generate.mjs", import.meta.url));
  return JSON.parse(execFileSync(process.execPath, [generator], { encoding: "utf8" }));
}

async function writeDenseWorkspace(t, circuits) {
  const directory = await mkdtemp(join(tmpdir(), "logic-sim-dense-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, circuit] of Object.entries(circuits)) {
    await writeFile(join(directory, `${name}.json`), JSON.stringify(circuit));
  }
  return directory;
}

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

const measurement = process.env.DENSE_SHEET_MEASURE;
test("Firefox measures dense-sheet playback", { skip: !measurement, timeout: 120_000 }, async (t) => {
  assert.equal(measurement, "target", "the only measurement holds the target limits");
  const sheet = generateDenseSheet();
  // Keep the largest component count and leave room for one eligible wire.
  const workload = { ...sheet, id: randomUUID(), netlist: { ...sheet.netlist, wires: sheet.netlist.wires.slice(0, -1) } };
  const directory = await writeDenseWorkspace(t, { Cap: sheet, Workload: workload });
  const editor = await openSharedEditor(t, directory, { browserZoom: true });
  const timings = await measureDensePlayback(t, editor, sheet, workload);
  for (const [interaction, limit] of Object.entries({ wire: 100, pause: 100, pan: 33, zoom: 33 })) {
    const p95 = timings[interaction];
    assert.ok(p95 <= limit, `${interaction} p95 ${p95.toFixed(1)} ms exceeds ${limit} ms`);
  }
});

test("Firefox measures editing a dense sheet and the 4-bit CPU", { skip: !measurement, timeout: 120_000 }, async (t) => {
  assert.equal(measurement, "target", "the only measurement holds the target limits");
  const sheet = generateDenseSheet();
  const directory = await writeDenseWorkspace(t, { Dense: sheet });
  await cp(new URL("../../examples/4-bit-cpu/", import.meta.url), directory, { recursive: true });
  const editor = await openSharedEditor(t, directory, { library: false });
  const cpu = await editor.readCircuit("4-bit CPU");
  for (const circuit of [{ id: sheet.id, name: "Dense sheet", part: "Clock1" }, { id: cpu.id, name: "4-bit CPU", part: "Clock" }]) {
    const timings = await measureEditing(t, editor, circuit);
    // The same limits as for playback: 100 ms to answer a key, 33 ms between frames.
    for (const [interaction, limit] of Object.entries({ nudge: 100, "drag frame": 33 })) {
      const p95 = timings[interaction];
      assert.ok(p95 <= limit, `${circuit.name} ${interaction} p95 ${p95.toFixed(1)} ms exceeds ${limit} ms`);
    }
  }
});

/** The components whose handles show them selected, in drawing order. */
const selectedParts = (driver) => driver.executeScript(`
  return [...document.querySelectorAll('.component-handle[aria-pressed="true"]')].map((handle) => handle.closest('[data-component]').dataset.component);
`);
/** The IDs drawn on the canvas, in netlist order. */
const drawnParts = (driver) => driver.executeScript("return [...document.querySelectorAll('.editor-symbols > [data-component]')].map((group) => group.dataset.component)");
/** A component's origin from its transform. */
const originOf = async (find, id) => (await (await find(`[data-component="${id}"]`)).getAttribute("transform")).match(/-?[\d.]+/g).map(Number);
const shiftClick = (driver, element, offset = {}) =>
  driver.actions().keyDown(Key.SHIFT).move({ origin: element, ...offset }).click().keyUp(Key.SHIFT).perform();
const emptyAt = (driver, { x, y }) => driver.executeScript("return document.elementFromPoint(arguments[0], arguments[1]).id === 'circuit'", x, y);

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

test("Firefox places the same part again with Shift-click and names only the last one", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, click, point, type } = await openEditor(t);
  await click('#dock [data-dock="INPUT"]');
  assert.match(await (await find("#context-bar")).getText(), /Click to place · Shift to repeat/);
  await click('#placement-width option[value="4"]');
  for (const y of [120, 240]) await driver.actions().move(await point(150, y)).keyDown(Key.SHIFT).click().keyUp(Key.SHIFT).perform();
  await driver.wait(async () => (await findAll("[data-component]")).length === 2, 3000, "each Shift-click places a part");
  assert.equal(await (await find("#component-id")).isDisplayed(), false, "Shift-click places without naming");
  await find('[aria-label="4-bit INPUT preview"]');

  await driver.actions().move(await point(150, 360)).click().perform();
  await driver.wait(until.elementIsVisible(await find("#component-id")), 5000, "a plain click places and names the last one");
  assert.equal(await (await find("#component-id")).getAttribute("value"), "C");
  await type("Bus", Key.ENTER);
  for (const id of ["A", "B", "Bus"]) assert.equal(await (await find(pin(id, "out"))).getAttribute("data-width"), "4", `${id} keeps the width`);
  for (const left of [2, 1, 0]) {
    await click('[title^="Undo ("]');
    await driver.wait(async () => (await findAll("[data-component]")).length === left, 3000, "each placement is one undo step");
  }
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

test("Firefox lists the editing shortcuts in a dialog", { timeout: 45_000 }, async (t) => {
  const { driver, find, click } = await openEditor(t);
  await click("#shortcuts-toggle");
  const dialog = await find("#shortcuts");
  assert.ok(await dialog.isDisplayed(), "? opens the editing shortcuts");
  assert.equal(await dialog.getAccessibleName(), "Editing shortcuts");
  assert.match(await dialog.getText(), /Select several[\s\S]*Copy, cut, paste[\s\S]*Duplicate[\s\S]*Place another[\s\S]*Fit all \/ selection/);
  assert.match(await dialog.getText(), /Ignore alignment guides[\s\S]*Alt[\s\S]*drag/);
  assert.match(await dialog.getText(), /Start a branch[\s\S]*Drag from a wire/);
  assert.match(await dialog.getText(), /Reconnect a wire/);
  const modifier = process.platform === "darwin" ? "⌘" : "Ctrl";
  assert.deepEqual((await dialog.getText()).match(/Copy, cut, paste([\s\S]*?)Duplicate/)[1].match(/[⌘\w]+/g),
    ["C", "X", "V"].flatMap((key) => [modifier, key]), "each key comes with its modifier");
  assert.match(await dialog.getText(), /Add a part on a wire's end[\s\S]*Release the wire on empty canvas/);
  await click('#shortcuts [aria-label="Close"]');
  await driver.wait(async () => !await dialog.isDisplayed(), 2000, "Close closes the dialog");
  await driver.executeScript("document.getElementById('circuit').focus({ preventScroll: true })");
  await driver.actions().sendKeys("?").perform();
  await driver.wait(() => dialog.isDisplayed(), 2000, "? opens the dialog from the canvas");
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  await driver.wait(async () => !await dialog.isDisplayed(), 2000, "Esc closes the dialog");
});

test("Firefox selects with a held finger at phone width and still pans with one finger", { timeout: 60_000 }, async (t) => {
  const { driver, find, centerOf, distance, swipe, holdAndDrag, handle, canUndo } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  const dock = await (await find("#dock")).getRect();
  let below = { x: canvas.x + canvas.width / 2, y: dock.y - 30 };
  assert.equal(await emptyAt(driver, below), true, "the spot below the fitted circuit is empty canvas");
  const a = await (await handle("A")).getRect();
  const xor = await centerOf(await handle("XOR"));

  await holdAndDrag(below, { x: a.x + 4, y: a.y + 4 });
  await driver.wait(async () => (await selectedParts(driver)).includes("A"), 2000, "a held finger draws a selection box");
  const chosen = await selectedParts(driver);
  assert.ok(chosen.includes("B") && chosen.length >= 2, `the box selects what it touches: ${chosen}`);
  assert.ok(distance(await centerOf(await handle("XOR")), xor) < 2, "drawing the box does not pan");
  assert.equal(await canUndo(), false, "selecting leaves the circuit unedited");
  const bar = await (await find("#context-bar")).getRect();
  assert.match(await (await find("#selection-count")).getText(), /^\d+ selected$/);
  assert.ok(bar.x >= 0 && bar.x + bar.width <= 390, "the bar for several parts fits a phone");

  // The bar for the selection now covers the spot below the circuit, so pan from clear canvas at the top.
  const controls = await (await find('[aria-label="Canvas navigation"]')).getRect();
  const above = { x: canvas.x + canvas.width / 2, y: (controls.y + controls.height + a.y) / 2 };
  assert.equal(await emptyAt(driver, above), true, "the spot above the fitted circuit is empty canvas");
  await swipe(above, { x: above.x - 40, y: above.y + 30 });
  await driver.wait(async () => distance(await centerOf(await handle("XOR")), { x: xor.x - 40, y: xor.y + 30 }) < 2, 2000,
    "a finger that moves at once still pans");
  assert.deepEqual(await selectedParts(driver), chosen, "panning keeps the selection");
});

/** A viewport point partway along a drawn wire, and whether a press there lands on that wire. */
const alongWire = (driver, selector, fraction = 0.5) => driver.executeScript(`
  const group = document.querySelector(arguments[0]);
  const line = group.querySelector(".wire-line");
  const { x, y } = line.getPointAtLength(line.getTotalLength() * arguments[1]);
  const at = new DOMPoint(x, y).matrixTransform(line.getScreenCTM());
  const point = { x: Math.round(at.x), y: Math.round(at.y) };
  return { ...point, hits: document.elementFromPoint(point.x, point.y)?.closest("[data-wire-to]") === group };
`, selector, fraction);
/** The source and input pin a drawn wire connects, as its title names them before the signal it carries. */
const wireLabel = async (driver, find, id, input) =>
  driver.executeScript("return arguments[0].querySelector('title').textContent.split(', signal')[0]", await find(wireElement(id, input)));
/** The built-in parts the bar above the dock offers for a released wire. */
const attachChoices = async (findAll) =>
  Promise.all((await findAll("#context-bar [data-attach]")).map((button) => button.getAttribute("data-attach")));

/** Two inputs drive an XOR that drives Sum. Probe and Echo wait unconnected. */
async function buildXorSheet({ place, drawWire }) {
  await place("INPUT", "", 120, 165);
  await place("INPUT", "", 120, 330);
  await place("XOR", "xor", 380, 165);
  await place("OUTPUT", "Sum", 650, 165);
  await place("OUTPUT", "Probe", 650, 330);
  await place("OUTPUT", "Echo", 650, 450);
  await drawWire("A", "xor", "a");
  await drawWire("B", "xor", "b");
  await drawWire("xor", "Sum", "in");
}

test("Firefox branches from a wire, joins a wire's signal, and still selects a wire with a click", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, chord, pinCenter, value } = editor;
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  await buildXorSheet(editor);
  const junctions = async () => (await findAll(".editor-junctions .junction")).length;
  const connected = async (id, input) => (await findAll(wireElement(id, input))).length === 1;
  const unbranched = await junctions();

  const onA = await alongWire(driver, wireElement("xor", "a"));
  assert.equal(onA.hits, true, "the press lands on the wire from A");
  await driver.actions().move(onA).click().perform();
  assert.equal(await (await find(wireElement("xor", "a"))).getAttribute("aria-pressed"), "true", "a click selects the wire");
  assert.equal((await findAll(".pending-wire")).length, 0, "a click starts no wire");
  assert.ok(await (await find('#selection-actions [data-action="branch"]')).isDisplayed(), "a selected wire offers Branch");

  await driver.actions().move(onA).press().move({ x: onA.x + 30, y: onA.y + 40, duration: 100 }).perform();
  assert.ok(await (await find(".pending-wire")).isDisplayed(), "a drag from the wire draws a new wire");
  assert.equal(await (await find(pin("Probe", "in"))).getAttribute("data-target"), "compatible");
  await driver.actions().move(await pinCenter("Probe", "in")).release().perform();
  await eventually(() => connected("Probe", "in"), "the branch reaches Probe");
  assert.equal(await wireLabel(driver, find, "Probe", "in"), "A.out → Probe.in", "the branch carries A's signal");
  assert.equal(await connected("xor", "a"), true, "the wire it started from stays");
  assert.ok(await junctions() > unbranched, "a junction marks where the signal branches");
  await click('[data-component="A"] .switch-track');
  await eventually(async () => await value("Probe") === "1", "Probe follows A");
  await chord("z", Key.CONTROL);
  await eventually(async () => !await connected("Probe", "in"), "one undo removes the branch");
  assert.equal(await junctions(), unbranched);
  assert.equal(await connected("xor", "a"), true);
  assert.equal(await value("A"), "1", "undo keeps A's live value");

  // A wire drawn back from an input pin joins a signal when it is released on that signal's wire.
  const echo = await pinCenter("Echo", "in");
  const onSum = await alongWire(driver, wireElement("Sum", "in"));
  assert.equal(onSum.hits, true, "the release lands on the wire to Sum");
  await driver.actions().move(echo).press().move({ x: echo.x - 40, y: echo.y - 30, duration: 100 }).move(onSum).release().perform();
  await eventually(() => connected("Echo", "in"), "a wire released on another wire joins its signal");
  assert.equal(await wireLabel(driver, find, "Echo", "in"), "xor.out → Echo.in");
  assert.equal(await wireLabel(driver, find, "Sum", "in"), "xor.out → Sum.in", "the wire it joined stays");

  // Branch from the keyboard starts at the wire's source pin, and Enter on another pin connects it.
  const again = await alongWire(driver, wireElement("xor", "a"));
  await driver.actions().move(again).click().perform();
  await driver.executeScript("arguments[0].focus()", await find('#selection-actions [data-action="branch"]'));
  await driver.actions().sendKeys(Key.ENTER).perform();
  await eventually(async () => await (await driver.switchTo().activeElement()).getAttribute("aria-label") === "A.out output pin",
    "Branch moves focus to the source pin");
  await driver.executeScript("arguments[0].focus()", await find(pin("Probe", "in")));
  await driver.actions().sendKeys(Key.ENTER).perform();
  await eventually(() => connected("Probe", "in"), "Enter on Probe connects the branch");
  assert.equal(await wireLabel(driver, find, "Probe", "in"), "A.out → Probe.in");
  assert.equal((await findAll("[data-wire-to]")).length, 5);
});

test("Firefox reconnects either end of a wire and keeps a wire whose new end is rejected", { timeout: 90_000 }, async (t) => {
  const editor = await openEditor(t);
  const { driver, find, findAll, click, chord, pinCenter, point, value } = editor;
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  await buildXorSheet(editor);
  const connected = async (id, input) => (await findAll(wireElement(id, input))).length === 1;
  const wireCount = async () => (await findAll("[data-wire-to]")).length;
  const hint = async () => (await find("#canvas-hint")).getText();
  const drag = async (from, to) => driver.actions().move(from).press().move({ x: from.x + 30, y: from.y + 50, duration: 100 })
    .move(to).release().perform();

  // A press on a driven input pin picks up that wire's end.
  const xorA = await pinCenter("xor", "a");
  await driver.actions().move(xorA).press().move({ x: xorA.x - 40, y: xorA.y + 80, duration: 100 }).perform();
  assert.equal(await (await find(wireElement("xor", "a"))).getAttribute("data-replaced"), "", "the picked-up wire shows faintly");
  assert.match(await (await find("#status")).getText(), /reconnect/i);
  assert.equal(await (await find(pin("Probe", "in"))).getAttribute("data-target"), "compatible");
  assert.equal(await (await find(pin("xor", "b"))).getAttribute("data-target"), "blocked", "a driven input cannot take the end");
  await driver.actions().move(await pinCenter("Probe", "in")).release().perform();
  await eventually(async () => await connected("Probe", "in") && !await connected("xor", "a"), "the wire's end moves to Probe");
  assert.equal(await wireLabel(driver, find, "Probe", "in"), "A.out → Probe.in");
  assert.equal(await wireCount(), 3, "reconnecting adds no wire");
  await chord("z", Key.CONTROL);
  await eventually(async () => await connected("xor", "a") && !await connected("Probe", "in"), "one undo puts the end back");
  assert.equal(await (await find(wireElement("xor", "a"))).getAttribute("data-replaced"), null);

  // The selected wire's output end moves to another output.
  const onSum = await alongWire(driver, wireElement("Sum", "in"));
  await driver.actions().move(onSum).click().perform();
  assert.equal(await (await find(wireElement("Sum", "in"))).getAttribute("aria-pressed"), "true");
  await drag(await pinCenter("xor", "out"), await pinCenter("B", "out"));
  await eventually(async () => await wireLabel(driver, find, "Sum", "in") === "B.out → Sum.in", "the source end moves to B");
  assert.equal(await wireCount(), 3);
  await click('[data-component="A"] .switch-track');
  await click('[data-component="B"] .switch-track');
  await eventually(async () => await value("Sum") === "1", "Sum now follows B, not the XOR of A and B");
  await chord("z", Key.CONTROL);
  await eventually(async () => await wireLabel(driver, find, "Sum", "in") === "xor.out → Sum.in", "one undo moves the source end back");
  await eventually(async () => await value("Sum") === "0", "Sum follows the XOR again");
  const redo = await find('button[title^="Redo"]');
  assert.equal(await redo.isEnabled(), true);

  // A rejected pin, or empty canvas, keeps the picked-up wire as it was, without recording an edit.
  await drag(await pinCenter("Sum", "in"), await pinCenter("xor", "b"));
  await eventually(async () => /multiple drivers for xor\.b/.test(await hint()), "the reason shows");
  assert.equal(await wireLabel(driver, find, "Sum", "in"), "xor.out → Sum.in", "a rejected reconnection keeps the wire");
  assert.equal(await (await find(wireElement("Sum", "in"))).getAttribute("data-replaced"), null);
  const empty = await point(520, 560);
  assert.equal(await emptyAt(driver, empty), true);
  await drag(await pinCenter("Sum", "in"), empty);
  await eventually(async () => /Wire kept as it was/.test(await hint()), "a picked-up wire released on empty canvas stays");
  assert.notEqual(await (await find("#context-bar")).getAttribute("data-content"), "attaching", "a picked-up wire offers no parts");
  assert.equal(await wireLabel(driver, find, "Sum", "in"), "xor.out → Sum.in");
  assert.equal(await wireCount(), 3);
  assert.equal(await redo.isEnabled(), true, "neither attempt was an edit");
});

test("Firefox ends a released wire on a part that takes the wire's width, as one undo step", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, click, chord, type, point, pinCenter, value, distance } = await openEditor(t);
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  const placeBus = async (item, x, name) => {
    await click(`#dock [data-dock="${item}"]`);
    await click('#placement-width option[value="4"]');
    await find(`[aria-label="4-bit ${item} preview"]`);
    await driver.actions().move(await point(x, 200)).click().perform();
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await type(name, Key.ENTER);
    await driver.wait(until.elementIsNotVisible(await find("#component-id")), 5000);
  };
  await placeBus("INPUT", 150, "Data");
  await placeBus("OUTPUT", 560, "Shown");
  const bar = await find("#context-bar");
  const parts = async () => (await findAll(".editor-symbols > [data-component]")).length;
  async function release(source, name, at) {
    const from = await pinCenter(source, name);
    await driver.actions().move(from).press().move({ x: from.x + 20, y: from.y + 40, duration: 100 }).move(at).release().perform();
    await eventually(async () => await bar.getAttribute("data-content") === "attaching", "the released wire offers parts");
  }
  const spot = await point(330, 330);
  assert.equal(await emptyAt(driver, spot), true);

  await release("Data", "out", spot);
  assert.match(await bar.getText(), /Connect 4 bits/);
  assert.deepEqual(await attachChoices(findAll), ["OUTPUT", "SPLIT"], "a bus output offers an Output or a Split");
  assert.equal((await findAll("[data-wire-to]")).length, 0, "nothing connects before a part is chosen");
  await click('#context-bar [data-attach="SPLIT"]');
  await eventually(async () => (await findAll(wireElement("SPLIT1", "in"))).length === 1, "the Split arrives connected");
  assert.equal(await (await find(pin("SPLIT1", "in"))).getAttribute("data-width"), "4", "the Split takes the wire's width");
  assert.equal((await findAll('[data-component="SPLIT1"] [data-pin^="bit"]')).length, 4);
  assert.ok(distance(await pinCenter("SPLIT1", "in"), spot) < 3, "its pin sits where the wire was released");
  assert.equal(await (await find('[data-component="SPLIT1"] .component-handle')).getAttribute("aria-pressed"), "true",
    "the new part is selected");
  await chord("z", Key.CONTROL);
  await eventually(async () => await parts() === 2, "one undo removes the Split");
  assert.equal((await findAll("[data-wire-to]")).length, 0, "and its wire");

  // A press on the canvas puts the waiting wire away.
  await release("Data", "out", spot);
  await driver.actions().move(await point(330, 470)).click().perform();
  await eventually(async () => await bar.getAttribute("data-content") !== "attaching", "a press on the canvas cancels the wire");
  assert.equal((await findAll(".pending-wire")).length, 0);
  assert.deepEqual([await parts(), (await findAll("[data-wire-to]")).length], [2, 0]);

  await release("Data", "out", spot);
  await click('#context-bar [data-attach="OUTPUT"]');
  await eventually(async () => (await findAll(wireElement("OUT1", "in"))).length === 1, "the Output arrives connected");
  assert.equal(await (await find(pin("OUT1", "in"))).getAttribute("data-width"), "4", "the Output takes the wire's width");
  await click('[data-component="Data"] .component-handle');
  const live = await driver.findElement(By.xpath('//*[@id="selection-actions"]//label[normalize-space(.)="Value"]/input'));
  await driver.executeScript("arguments[0].focus(); arguments[0].select()", live);
  await live.sendKeys("10x1", Key.ENTER);
  await eventually(async () => await value("OUT1") === "10X1", "the new Output shows the bus value");

  // A wire drawn back from a bus input offers an Input or a Join.
  const before = await point(380, 470);
  assert.equal(await emptyAt(driver, before), true);
  await release("Shown", "in", before);
  assert.deepEqual(await attachChoices(findAll), ["INPUT", "JOIN"], "a bus input offers an Input or a Join");
  await click('#context-bar [data-attach="JOIN"]');
  await eventually(async () => (await findAll(wireElement("Shown", "in"))).length === 1, "the Join arrives connected");
  assert.equal(await wireLabel(driver, find, "Shown", "in"), "JOIN1.out → Shown.in");
  assert.equal(await (await find(pin("JOIN1", "out"))).getAttribute("data-width"), "4", "the Join takes the wire's width");
});

test("Firefox ends a released wire on a chosen pin of a saved circuit from a paired companion", { timeout: 90_000 }, async (t) => {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-attach-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  const save = async (name, components, links) => {
    const wires = links.map(([source, output, target, input]) => ({
      from: { component: source, pin: output }, to: { component: target, pin: input },
    }));
    const positions = Object.fromEntries(components.map(({ id }, index) => [id, { x: 100, y: 80 + index * 36 }]));
    await writeFile(join(workspace, `${name}.json`), JSON.stringify({
      version: 1, id: randomUUID(), revision: randomUUID(), netlist: { components, wires }, positions,
    }));
  };
  await save("Full adder", [
    { id: "a", type: "INPUT", initial: 0 }, { id: "b", type: "INPUT", initial: 0 }, { id: "carry_in", type: "INPUT", initial: 0 },
    { id: "xor_ab", type: "XOR" }, { id: "xor_sum", type: "XOR" }, { id: "and_ab", type: "AND" }, { id: "and_carry", type: "AND" },
    { id: "or_carry", type: "OR" }, { id: "sum", type: "OUTPUT" }, { id: "carry_out", type: "OUTPUT" },
  ], [
    ["a", "out", "xor_ab", "a"], ["b", "out", "xor_ab", "b"], ["xor_ab", "out", "xor_sum", "a"], ["carry_in", "out", "xor_sum", "b"],
    ["a", "out", "and_ab", "a"], ["b", "out", "and_ab", "b"], ["xor_ab", "out", "and_carry", "a"], ["carry_in", "out", "and_carry", "b"],
    ["and_ab", "out", "or_carry", "a"], ["and_carry", "out", "or_carry", "b"], ["xor_sum", "out", "sum", "in"],
    ["or_carry", "out", "carry_out", "in"],
  ]);
  await save("Pass through", [{ id: "out", type: "INPUT", initial: 0 }, { id: "in", type: "OUTPUT" }], [["out", "out", "in", "in"]]);
  await save("Wide", [{ id: "bus", type: "INPUT", width: 4, initial: "0000" }, { id: "shown", type: "OUTPUT", width: 4 }],
    [["bus", "out", "shown", "in"]]);
  await save("Clock", [{ id: "clock", type: "CLOCK" }], []);
  const code = await startCompanion(t, workspace);
  const { driver, find, findAll, click, chord, place, point, pinCenter } = await openEditor(t);
  const eventually = (check, message) => driver.wait(check, 5_000, message);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code);
  await click("#workspace-connect");
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await click("#workspace-close");
  await place("INPUT", "A", 100, 145);

  const from = await pinCenter("A", "out");
  const spot = await point(420, 300);
  await driver.actions().move(from).press().move({ x: from.x + 30, y: from.y + 40, duration: 100 }).move(spot).release().perform();
  const saved = await driver.wait(until.elementLocated(By.css("#context-bar select#attach-saved")), 5000,
    "the bar lists saved circuits with a matching pin");
  const options = async () => Promise.all((await saved.findElements(By.css("option"))).map((option) => option.getText()));
  assert.deepEqual(await options(), ["Saved circuit…", "Full adder · a", "Full adder · b", "Full adder · carry_in", "Pass through"],
    "one-bit inputs of saved circuits, named by pin when a circuit has several, without a bus input or a stateful circuit");
  await (await saved.findElement(By.xpath('.//option[normalize-space(.)="Full adder · b"]'))).click();

  const wire = await driver.wait(until.elementLocated(By.css('[data-wire-to$=".b"]')), 5000, "the saved circuit arrives connected");
  const placement = (await wire.getAttribute("data-wire-to")).slice(0, -2);
  assert.match(await (await find(`[data-component="${placement}"] .component-handle`)).getAttribute("aria-label"), /\(Full adder\)$/);
  assert.equal(await wireLabel(driver, find, placement, "b"), `A.out → ${placement}.b`, "the wire ends on the chosen pin");
  await click('[data-component="A"] .switch-track');
  await eventually(async () => await (await find(wireElement(placement, "b"))).getAttribute("data-level") === "1", "A drives pin b");

  // The saved file keeps connections and positions only, with no wire geometry.
  await showWorkspace(driver);
  await (await driver.wait(until.elementLocated(By.id("circuit-name")), 5000)).sendKeys("Attached");
  await click("#workspace-save");
  await driver.wait(until.elementLocated(By.id("workspace-status")), 5000);
  await click("#workspace-close");
  const file = JSON.parse(await readFile(join(workspace, "Attached.json"), "utf8"));
  assert.deepEqual(Object.keys(file).sort(), ["id", "netlist", "positions", "revision", "version"]);
  assert.deepEqual(Object.keys(file.netlist).sort(), ["components", "wires"]);
  assert.deepEqual(file.netlist.wires, [{ from: { component: "A", pin: "out" }, to: { component: placement, pin: "b" } }]);
  assert.deepEqual(Object.keys(file.positions).sort(), ["A", placement].sort());

  await chord("z", Key.CONTROL);
  await eventually(async () => (await findAll(`[data-component="${placement}"]`)).length === 0, "one undo removes the placement");
  assert.equal((await findAll("[data-wire-to]")).length, 0, "and its wire");
});

test("Firefox shows a pin's or wire's name, direction, width and live value on hover and focus", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, place, drawWire, pinCenter, centerOf, distance, type } = await openEditor(t);
  await place("CLOCK", "clock", 120, 165);
  await place("OUTPUT", "Y", 420, 165);
  await place("OUTPUT", "Free", 420, 330);
  await drawWire("clock", "Y", "in");
  const tip = await find("#inspection");
  const shows = (text, message) => driver.wait(async () => await tip.isDisplayed() && await tip.getText() === text, 3000,
    message ?? `the tip reads ${text}`);
  assert.equal(await tip.getAttribute("role"), "tooltip");

  await driver.actions().move(await pinCenter("Free", "in")).perform();
  await shows("Free.in · input · 1 bit · unconnected");
  const clockOut = await pinCenter("clock", "out");
  await driver.actions().move(clockOut).perform();
  await shows("clock.out · output · 1 bit · 0");
  assert.ok(distance(await centerOf(tip), clockOut) < 60, "the tip sits beside the pin");
  await type("c");
  await shows("clock.out · output · 1 bit · 1", "the tip follows the live value");

  const onWire = await alongWire(driver, wireElement("Y", "in"));
  assert.equal(onWire.hits, true);
  await driver.actions().move(onWire).perform();
  await shows("clock.out → Y.in · 1 bit · 1");

  // Keyboard focus shows the same tip.
  await driver.executeScript("arguments[0].focus()", await find(pin("Y", "in")));
  await shows("Y.in · input · 1 bit · 1");

  // The tip hides while a wire is being drawn.
  const free = await pinCenter("Free", "in");
  await driver.actions().move(free).press().move({ x: free.x - 60, y: free.y + 50, duration: 100 }).perform();
  await driver.wait(async () => !await tip.isDisplayed(), 2000, "drawing a wire hides the tip");
  await driver.actions().release().perform();
  await type(Key.ESCAPE);
  assert.equal((await findAll(wireElement("Free", "in"))).length, 0);
});

test("Firefox lines a dragged part up with guides, lets Alt drag freely, and undoes each move in one step", { timeout: 90_000 }, async (t) => {
  const { driver, find, findAll, chord, point, centerOf } = await openEditor(t, { example: true });
  const eventually = (check, message) => driver.wait(check, 3_000, message);
  const guides = async () => Promise.all((await findAll(".alignment-guides path")).map((path) => path.getAttribute("d")));
  const handle = await find('[data-component="Carry"] .component-handle');
  const placed = await originOf(find, "Carry");
  assert.deepEqual(placed, [440, 192]);
  // Carry's pin row lands 3 below the top row's pin rows and edges, 60 left of Sum's edges and clear of the gates' edges.
  const shift = async () => {
    const [from, to] = [await point(440, 192), await point(380, 99)];
    const start = await centerOf(handle);
    return { start, end: { x: Math.round(start.x + to.x - from.x), y: Math.round(start.y + to.y - from.y) } };
  };

  const { start, end } = await shift();
  await driver.actions().move(start).press().move({ ...end, duration: 200 }).perform();
  const shown = await guides();
  assert.ok(shown.length >= 1, "a guide shows while the part lines up");
  // The top row's pin rows and top edges all sit 3 away, and a pin row wins, so a wire to the part would run straight.
  assert.ok(shown.some((d) => { const [, y1, , y2] = d.match(/-?[\d.]+/g).map(Number); return y1 === 96 && y2 === 96; }),
    `a guide runs along the pin row the part snaps to: ${shown}`);
  await driver.actions().release().perform();
  const [x, y] = await originOf(find, "Carry");
  assert.equal(y, 96, "the part snaps onto the row");
  assert.ok(Math.abs(x - 380) < 1.5, `the part keeps its own x: ${x}`);
  assert.equal((await findAll(".alignment-guides path")).length, 0, "the guides go once the part is dropped");
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await originOf(find, "Carry")) === String(placed), "one undo puts the part back");

  const again = await shift();
  await driver.actions().keyDown(Key.ALT).move(again.start).press().move({ ...again.end, duration: 200 }).perform();
  assert.deepEqual(await guides(), [], "Alt hides the guides");
  await driver.actions().release().keyUp(Key.ALT).perform();
  const [, free] = await originOf(find, "Carry");
  assert.ok(Math.abs(free - 99) < 1.5, `Alt drops the part where the pointer put it: ${free}`);
  await chord("z", Key.CONTROL);
  await eventually(async () => String(await originOf(find, "Carry")) === String(placed), "one undo puts the free move back");
});

test("Firefox keeps a stepped or playing flip-flop running when a move is undone", { timeout: 90_000 }, async (t) => {
  const { driver, find, click, chord, place, drawWire, value, type } = await openEditor(t);
  const eventually = (check, message) => driver.wait(check, 5_000, message);
  await place("CLOCK", "clock", 110, 165);
  await place("DFF", "memory", 380, 165);
  await place("NOT", "invert", 380, 360);
  await place("OUTPUT", "Q", 650, 165);
  await click('[data-component="memory"] .component-handle');
  await click('#selection-actions select option[value="0"]');
  // Each wire starts from a different output, so none picks up the wire just drawn.
  await drawWire("clock", "memory", "clk");
  await click(pin("memory", "q"));
  await click(pin("Q", "in"));
  await drawWire("invert", "memory", "d");
  await click(pin("memory", "q"));
  await click(pin("invert", "in"));
  const state = async () => `${await value("clock")}${await value("Q")}`;
  await eventually(async () => await state() === "00", "the flip-flop starts at 0");

  await type("c");
  await eventually(async () => await state() === "11");
  await type("c");
  await eventually(async () => await state() === "01", "two clock steps leave the clock low and the flip-flop set");
  const position = () => find('[data-component="invert"]').then((group) => group.getAttribute("transform"));
  const placed = await position();
  const moveAndUndo = async () => {
    await driver.actions().dragAndDrop(await find('[data-component="invert"] .component-handle'), { x: 60, y: 60 }).perform();
    assert.notEqual(await position(), placed);
    await chord("z", Key.CONTROL);
    await eventually(async () => await position() === placed, "undo puts the gate back");
  };
  await moveAndUndo();
  await driver.sleep(300);
  assert.equal(await state(), "01", "undoing a move keeps the stepped state instead of resetting it");

  const playback = await find("#clock-playback");
  await type("p");
  await expectName(driver, playback, "Pause");
  await moveAndUndo();
  await expectName(driver, playback, "Pause", "undoing a move keeps the clock playing");
  const seen = new Set([await state()]);
  await eventually(async () => { seen.add(await state()); return seen.size >= 3; }, "the flip-flop keeps toggling after the undo");
  await type("p");
});

test("Firefox branches from a wire with a finger at phone width and ends it on a new part", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, tap, swipe, value } = await openPhoneEditor(t);
  const canvas = await (await find("#canvas-scroll")).getRect();
  const dock = await (await find("#dock")).getRect();
  const below = { x: canvas.x + canvas.width / 2, y: dock.y - 40 };
  assert.equal(await emptyAt(driver, below), true, "the spot below the fitted circuit is empty canvas");
  // Past the junction where A's wires part, so the finger lands on the wire to XOR alone.
  let onA;
  for (const fraction of [0.85, 0.75, 0.65, 0.95]) {
    onA = await alongWire(driver, wireElement("XOR", "a"), fraction);
    if (onA.hits) break;
  }
  assert.equal(onA.hits, true, "the finger lands on the wire from A");

  await swipe(onA, below);
  const bar = await find("#context-bar");
  await driver.wait(async () => await bar.getAttribute("data-content") === "attaching", 3000, "the branch waits for a part");
  assert.match(await bar.getText(), /Connect 1 bit/);
  assert.deepEqual(await smallTouchTargets(driver, "#context-bar button"), [], "the parts are big enough to tap");
  assert.equal(await fitsPhoneWidth(driver), true);
  await tap(await find('#context-bar [data-attach="OUTPUT"]'));
  await driver.wait(async () => (await findAll(wireElement("OUT1", "in"))).length === 1, 3000, "the Output arrives connected");
  assert.equal(await wireLabel(driver, find, "OUT1", "in"), "A.out → OUT1.in", "the branch carries A's signal");
  assert.equal((await findAll(wireElement("XOR", "a"))).length, 1, "the wire it branched from stays");
  await tap(await find('[data-component="A"] .switch-track'));
  await driver.wait(async () => await value("OUT1") === "1", 3000, "the new Output follows A");
  await tap(await find('button[title^="Undo"]'));
  await driver.wait(async () => (await findAll('[data-component="OUT1"]')).length === 0, 3000, "one undo removes the part and its wire");
  assert.equal((await findAll(wireElement("OUT1", "in"))).length, 0);
});

test("Firefox fans a signal out when two wires are drawn from the same output in a row", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, place, drawWire, value, click } = await openEditor(t);
  await place("INPUT", "", 120, 165);
  await place("OUTPUT", "X", 420, 165);
  await place("OUTPUT", "Y", 420, 330);
  await drawWire("A", "X", "in");
  // The wire just drawn is selected, and A.out is its source pin.
  assert.equal(await (await find(wireElement("X", "in"))).getAttribute("aria-pressed"), "true");
  await drawWire("A", "Y", "in");
  await driver.wait(async () => (await findAll(wireElement("Y", "in"))).length === 1, 3000, "the second wire from A reaches Y");
  assert.equal((await findAll(wireElement("X", "in"))).length, 1, "the first wire stays");
  await click('[data-component="A"] .switch-track');
  await driver.wait(async () => await value("X") === "1" && await value("Y") === "1", 3000, "both outputs follow A");
});

test("Firefox explains a half-adder output and follows an unknown wire to its open pin", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type, value } = await openEditor(t, { example: true });
  await click('[data-component="Carry"] .component-handle');
  await showSignals(driver);
  await click('#signal-inputs [aria-label="Toggle input A"]');
  await driver.wait(async () => await value("Sum") === "1", 3000);
  const why = '#signal-inspector [aria-controls="signal-explanation"]';
  await click(why);
  const trace = await find("#signal-explanation");
  assert.match(await trace.getText(), /1 AND 0 = 0/);
  const opacity = async (target, pin) => Number(await (await find(wireElement(target, pin))).getCssValue("opacity"));
  assert.equal(await opacity("AND", "b"), 1);
  assert.ok(await opacity("AND", "a") < 1, "the high input does not hold Carry low");
  assert.ok(await opacity("Sum", "in") < 1, "the other output is unrelated");
  await click('#signal-inputs [aria-label="Toggle input B"]');
  await driver.wait(until.elementTextContains(trace, "1 AND 1 = 1"), 3000);
  assert.equal(await opacity("AND", "a"), 1, "both inputs now matter");

  await focusWire(driver, await find(wireElement("AND", "b")));
  await type(Key.ENTER, Key.DELETE);
  await driver.wait(async () => await value("Carry") === "X", 3000);
  await focusWire(driver, await find(wireElement("Carry", "in")));
  await type(Key.ENTER);
  await click(why);
  assert.match(await (await find("#signal-explanation")).getText(), /AND\.b/);
  assert.equal((await findAll('[data-component="AND"] .pin-dot[data-cause]')).length, 1);
  await click("#signals-tab-history");
  await driver.wait(async () => await opacity("Sum", "in") === 1, 2000, "leaving Live clears the trace");
});

test("Firefox marks a reading in the history only among others, and hints only at an empty or example circuit", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, place } = await openEditor(t);
  await showSignals(driver);
  const panel = await find("#signals");
  assert.match(await panel.getText(), /Add an input or output to see its live value here\./);
  await place("INPUT", "data", 140, 150);
  await place("CLOCK", "pulse", 140, 300);
  await driver.wait(async () => !/Add an input/.test(await panel.getText()), 3000);
  assert.doesNotMatch(await panel.getText(), /Values update|Select a part/);
  await click("#signals-tab-history");
  await driver.wait(until.elementLocated(By.css("#signal-history .wave")), 3000);
  const axis = () => driver.executeScript(`
    return [...document.querySelectorAll("#signals span")].filter((label) => label.childElementCount === 0).map((label) => label.textContent.trim());
  `);
  assert.ok((await axis()).includes("Start"), "the only reading is written out");
  assert.equal((await findAll("#signal-history .wave")).length, 1);
  assert.equal((await findAll("#signal-history .wave-cursor")).length, 0, "nothing marks the only reading");
  await click("#step-clock");
  await driver.wait(until.elementLocated(By.css("#signal-history .wave-cursor")), 3000, "the reading shown is marked among several");
  const [cursor, wave] = await Promise.all([".wave-cursor", ".wave"].map(async (part) => (await find(`#signal-history ${part}`)).getRect()));
  assert.ok(cursor.width <= wave.width / 2 + 1, "the marker is one reading wide");
});

test("Firefox watches a register, reviews a settled reading and plays from the live clock", { timeout: 60_000 }, async (t) => {
  const { driver, find, findAll, click, place, drawWire, value } = await openEditor(t);
  await place("INPUT", "data", 140, 150);
  await place("CLOCK", "pulse", 140, 300);
  await place("DFF", "held", 410, 200);
  await drawWire("data", "held", "d");
  await drawWire("pulse", "held", "clk");
  await click('[data-component="held"] .component-handle');
  await showSignals(driver);
  await click('#signal-inspector [aria-label="Pin held"]');
  await click('#signal-inputs [aria-label="Toggle input data"]');
  await click("#step-clock");
  await click('#signal-inputs [aria-label="Toggle input data"]');
  await driver.wait(until.elementTextContains(await find("#flip-flop-sample"), "sampled D = 1"), 3000);
  assert.equal(await value("data"), "0");
  assert.equal(await (await find("#signal-pinned .signal-value")).getText(), "1");
  await click('[data-component="pulse"] .component-handle');
  await click("#signals-tab-history");
  const title = await find("#history-reading");
  assert.match(await title.getText(), /data = 0/);
  assert.equal((await findAll("#signal-history .wave")).length, 2, "one clock and the pinned register");
  const previous = '[aria-label="Previous reading"]';
  await click(previous);
  assert.equal(await title.getText(), "Step 1 ↑");
  await click(previous);
  assert.match(await title.getText(), /data = 1/);
  assert.equal(await (await find("#signal-history > div:last-child .signal-value")).getText(), "X");
  assert.equal(await value("held"), "1", "review leaves the live register on the canvas");
  assert.equal(await value("pulse"), "1");
  const controls = '[aria-label="Clock playback"]';
  await click(controls + ' [aria-label="Clock speed"] option[value="250"]');
  await click(controls + " button");
  await driver.wait(until.elementTextContains(await find(controls), "Pause"), 3000);
  await driver.wait(async () => /^Step [2-9]/.test(await title.getText()), 3000, "play continues from the latest reading");
  await click(controls + " button");
  assert.deepEqual(await simulationControls(findAll), ["Play", "Step clock", "Reset simulation"]);
  await click("#reset-simulation");
  await driver.wait(until.elementTextContains(title, "Reset"), 3000);
  assert.equal(await (await find(previous)).isEnabled(), false);
  await click('#signal-history [aria-label="Pin held"]');
  assert.equal((await findAll("#signal-history .wave")).length, 1);
  await click("#signals-tab-live");
  assert.equal((await findAll("#signal-pinned")).length, 0);
});

test("Firefox keeps the chosen splitter lane when switching Signals tabs", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, drawWire } = await openEditor(t);
  await place("BUS_INPUT", "data", 140, 180);
  await place("SPLIT", "lanes", 410, 180);
  await drawWire("data", "lanes", "in");
  await click('[data-component="data"] .component-handle');
  await showSignals(driver);
  await click('[aria-label="Set data bit 3 to 1"]');
  await click('[data-component="lanes"] .component-handle');
  await click('#signal-inspector [aria-label="Outputs"] button:last-child');
  await click("#signals-tab-history");
  const history = await find("#signal-history");
  assert.match(await history.getText(), /lanes\.bit3/);
  assert.doesNotMatch(await history.getText(), /lanes\.bit0/);
  assert.equal(await (await find("#signal-history .signal-value")).getText(), "1");
  await click("#signals-tab-live");
  assert.equal(await (await find('#signal-inspector [aria-label="Pin lanes.bit3"]')).getAttribute("aria-pressed"), "false");
});

for (const connection of ["click", "reverse", "drag", "keyboard"]) {
  test(`wiring by ${connection} keeps every symbol and focuses the new wire`, { timeout: 60_000 }, async (t) => {
    const { driver, find, findAll, place, drawWire, click, type, value } = await openEditor(t);
    await place("INPUT", "A", 140, 180);
    await place("OUTPUT", "OUT1", 440, 180);
    await place("NOT", "Later", 680, 300);
    await driver.executeScript(`
      window.removedSymbols = [];
      new MutationObserver(records => {
        for (const record of records) for (const node of record.removedNodes) {
          if (node.nodeType === 1 && node.hasAttribute('data-component')) window.removedSymbols.push(node.getAttribute('data-component'));
        }
      }).observe(document.querySelector('#circuit'), { subtree: true, childList: true });
    `);
    if (connection === "drag") await drawWire("A", "OUT1", "in");
    else if (connection === "keyboard") {
      await driver.executeScript("arguments[0].focus()", await find(pin("A", "out")));
      await type(Key.ENTER);
      // Tab reaches OUT1's body, then its input pin in the canvas's DOM order.
      await type(Key.TAB, Key.TAB);
      assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-pin"), "in");
      await type(Key.ENTER);
    } else {
      const pins = [pin("A", "out"), pin("OUT1", "in")];
      if (connection === "reverse") pins.reverse();
      await click(pins[0]);
      await click(pins[1]);
    }
    assert.equal((await findAll(wireElement("OUT1", "in"))).length, 1);
    for (const id of ["A", "OUT1", "Later"]) {
      assert.equal((await findAll(`[data-component="${id}"]`)).length, 1, `${id} stays attached exactly once`);
      assert.ok(await (await find(`[data-component="${id}"] .component-handle`)).isDisplayed(), `${id} stays visible`);
    }
    assert.deepEqual(await driver.executeScript("return window.removedSymbols"), [], "wiring never detaches existing symbols");
    if (connection === "keyboard") assert.equal(await (await driver.switchTo().activeElement()).getAttribute("data-wire-to"), "OUT1.in", "focus follows the newly connected wire");
    await click('[data-component="A"] .switch-track');
    await driver.wait(async () => await value("OUT1") === "1", 3000);
    await click('button[title^="Undo"]');
    assert.equal((await findAll(wireElement("OUT1", "in"))).length, 0);
    await click('button[title^="Redo"]');
    assert.equal((await findAll(wireElement("OUT1", "in"))).length, 1);
    assert.equal(await value("OUT1"), "1");
    assert.ok(await (await find('[data-component="Later"] .component-handle')).isDisplayed());
  });
}

/** Which of the words that narrow windows leave to icons can be read beside the step count and on the Signals button. */
const headerWords = (driver) => driver.executeScript(`
  return ['button[title="Open signal history"]', "#signals-toggle"].flatMap((selector) =>
    [...document.querySelectorAll(selector + " span")].filter((word) => word.getBoundingClientRect().width > 1).map((word) => word.textContent.trim()));
`);

test("clock actions stay separate from navigation across compact and intermediate widths", { timeout: 60_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t, { example: false });
  await tap(await find('#dock [data-dock="library"]'));
  await tap(await find('#choice-CLOCK'));
  await tap({ x: 180, y: 300 });
  await driver.actions().sendKeys(Key.ENTER).perform();
  for (const width of [360, 390, 416, 480, 640, 820, 1024, 1280, 1440]) {
    await resize(width, 740);
    assert.equal(await driver.executeScript(`
      const selectors = ['header nav', '#clock-playback', '#step-clock', '#reset-simulation', '[aria-label="Canvas navigation"]'];
      return selectors.every(selector => {
        const rect = document.querySelector(selector).getBoundingClientRect();
        return rect.width > 0 && rect.left >= 0 && rect.right <= innerWidth && rect.top >= 0 && rect.bottom <= innerHeight;
      });
    `), true, `all actions fit at ${width}px`);
    assert.equal(await driver.executeScript(`
      const navigation = document.querySelector('[aria-label="Canvas navigation"]').getBoundingClientRect();
      return [...document.querySelectorAll('[aria-label="Simulation"] button')].every(button => {
        const r = button.getBoundingClientRect();
        return r.right <= navigation.left || r.left >= navigation.right || r.bottom <= navigation.top || r.top >= navigation.bottom;
      });
    `), true, `simulation and navigation hit areas are separate at ${width}px`);
    assert.deepEqual(await headerWords(driver), width >= 1024 ? ["steps", "Signals"] : [], `words in the header at ${width}px`);
    if (width <= 390) assert.deepEqual(await smallTouchTargets(driver, 'header nav button, [aria-label="Canvas navigation"] button, [aria-label="Simulation"] button'), []);
  }
});

test("a linked clocked CPU keeps its long name and workspace actions within intermediate headers", { timeout: 45_000 }, async (t) => {
  const source = await mkdtemp(join(tmpdir(), "logic-sim-header-cpu-"));
  t.after(() => rm(source, { recursive: true, force: true }));
  await cp(new URL("../../examples/4-bit-cpu/", import.meta.url), source, { recursive: true });
  const name = ("Long CPU circuit name " + "continued ".repeat(9)).trim();
  await rename(join(source, "4-bit CPU.json"), join(source, `${name}.json`));
  const { driver, find, click, reopen } = await openSharedEditor(t, source, { largeSheet: true });
  const cpu = JSON.parse(await readFile(join(source, `${name}.json`), "utf8"));
  await reopen(cpu.id);
  await driver.executeScript("arguments[0].focus()", await find('[data-component="Clock"] .component-handle'));
  await driver.actions().sendKeys(Key.ENTER, Key.ARROW_DOWN).perform();
  await expectIdentity(find, name, "Unsaved changes");
  for (const width of [640, 820, 1024, 1280, 1440]) {
    await driver.manage().window().setRect({ width, height: 740 });
    await openCircuitMenu(driver);
    assert.equal(await driver.executeScript(`
      const title = document.querySelector('header button[aria-controls="circuit-menu"]');
      const controls = [...document.querySelectorAll('header button, header a')].filter(e => e.getClientRects().length);
      return title.clientWidth > 0 && title.title === arguments[0] && controls.every(e => {
        const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      });
    `, name), true, `clocked linked header fits at ${width}px`);
    assert.deepEqual(await headerWords(driver), width >= 1024 ? ["steps", "Signals"] : [], `words in the header at ${width}px`);
    assert.ok(await (await find('#refresh-subcircuits')).isDisplayed());
    assert.ok(await driver.findElement(By.linkText('Setup')).isDisplayed());
    assert.ok(await (await find('#workspace-toggle')).isDisplayed());
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await expectReachable(driver, ["header button:enabled"]);
  }
});

async function circuitAction(driver, label) {
  await openCircuitMenu(driver);
  // Menu items end in a key hint, such as "⌘ S", so match the label they start with.
  await driver.findElement(By.xpath(`//div[@id="circuit-menu"]//*[self::button or self::a][starts-with(normalize-space(.), "${label}")]`)).click();
}

const expectFocusOn = (driver, id, message) =>
  driver.wait(() => driver.executeScript("return document.activeElement.id === arguments[0]", id), 5000, message);
/** Waits for the circuit name field to take focus, which it can only do once the saved circuits have loaded. */
const expectNameFocus = (driver, message) => expectFocusOn(driver, "circuit-name", message);
/** Waits for a message in Circuit workspace and checks that nothing stands between it and the field above it. */
async function expectReportUnder(driver, field, pattern) {
  const report = await driver.wait(until.elementLocated(By.css("#workspace-dialog :is(#workspace-error, #workspace-status)")), 5000);
  await driver.wait(until.elementTextMatches(report, pattern), 5000);
  const [above, below] = [await (await driver.findElement(By.css(field))).getRect(), await report.getRect()];
  const gap = below.y - above.y - above.height;
  assert.ok(gap >= 0 && gap <= 16, `"${await report.getText()}" stands ${gap} px below ${field}`);
}
/** Checks that a finished save left the keyboard in the drawing: on the canvas itself, or on the selected part or wire. */
async function expectFocusInDrawing(driver, selected = "#circuit") {
  const focused = () => driver.executeScript(`
    const { activeElement } = document;
    return document.querySelector(arguments[0])?.contains(activeElement) || activeElement.cloneNode().outerHTML;
  `, selected);
  // Focus moves once the page has drawn the saved state. Then it must stay there.
  await driver.wait(async () => await focused() === true, 3000).catch(() => undefined);
  assert.equal(await focused(), true, `focus returns to ${selected}`);
}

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

test("the phone title menu uses touch targets, dismisses outside and returns keyboard focus", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t);
  for (const width of [320, 360, 390, 416]) {
    await resize(width, 740);
    await tap(await find(TITLE_MENU));
    await driver.wait(until.elementIsVisible(await find("#workspace-toggle")), 2000);
    assert.deepEqual(await smallTouchTargets(driver, 'header button, header a'), [], `44px targets at ${width}px`);
    const setup = await driver.findElement(By.linkText("Setup"));
    assert.ok(await setup.isDisplayed());
    await driver.executeScript("arguments[0].focus()", setup);
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-controls"), "circuit-menu");
    assert.equal((await driver.findElements(By.linkText("Setup"))).length, 0);
    await tap(await find(TITLE_MENU));
    await tap({ x: width - 10, y: 680 });
    assert.equal((await driver.findElements(By.linkText("Setup"))).length, 0, "outside touch dismisses menu");
  }
});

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
  await writeFile(join(workspace, "first.json"), JSON.stringify(latest));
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
  // A saved revision that takes the draft's changes away needs the row's Discard, which asks first.
  await discardListed(driver, "first");
  await driver.wait(async () => await placeOf(find, "firstIn") !== moved, 5000);
  await expectIdentity(find, "first", "Saved");
  assert.equal(pointIn(await placeOf(find, "firstOut")).x, 480);
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true);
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

/** Reloads the page as the browser's own Reload does. The editor reads its stored drafts before it first draws. */
async function reloadEditor(driver) {
  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000, "the editor starts after a reload");
}
const placeOf = async (find, id) => (await find(`[data-component="${id}"]`)).getAttribute("transform");
/** Moves a part with the keyboard and returns where it now is. */
async function nudge({ driver, find }, id, key = Key.ARROW_DOWN) {
  const before = await placeOf(find, id);
  await driver.executeScript("arguments[0].focus({ preventScroll: true })", await find(`[data-component="${id}"] .component-handle`));
  await driver.actions().sendKeys(Key.ENTER, key).perform();
  await driver.wait(async () => await placeOf(find, id) !== before, 2000, `${id} moves`);
  return placeOf(find, id);
}
const undoEdit = (driver) => driver.findElement(By.css('header button[aria-label="Undo"]')).click();
const warnsBeforeLeaving = (driver) =>
  driver.executeScript("return !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))");
const drawnWires = (driver) => driver.executeScript(
  "return [...document.querySelectorAll('[data-wire-to] title')].map((title) => title.textContent.split(', signal')[0]).sort()");
/** What is drawn: the parts with their places, and the wires between them. */
const drawnCircuit = async (driver) => ({
  parts: await driver.executeScript(`
    return Object.fromEntries([...document.querySelectorAll("[data-component]")].map((part) => [part.dataset.component, part.getAttribute("transform")]));
  `),
  wires: await drawnWires(driver),
});

async function closeWorkspace(driver) {
  const dialog = await driver.findElement(By.id("workspace-dialog"));
  if (!await dialog.isDisplayed()) return;
  const close = await driver.findElement(By.id("workspace-close"));
  await driver.wait(until.elementIsEnabled(close), 5000);
  await close.click();
  await driver.wait(until.elementIsNotVisible(dialog), 3000);
}
/** The unsaved drafts that are not open, as the library's Saved circuits tab offers them, paired or not. */
async function listedDrafts(driver) {
  const open = await (await driver.findElement(By.css("header h1"))).getAttribute("textContent");
  const rows = await inSavedLibrary(driver, () => driver.executeScript(`
    return [
      ...document.querySelectorAll('#library-saved section[aria-labelledby="library-drafts-title"] li'),
      ...[...document.querySelectorAll('#library-saved [role="listitem"]')]
        .filter((row) => /Unsaved changes|Save conflict/.test(row.textContent)),
    ].map((row) => row.querySelector("button").innerText.trim().split(/\\n+/));
  `));
  return rows.filter(([name]) => name !== open)
    .map(([name, status]) => status === "Save conflict" ? `${name}, save conflict` : name).sort();
}
/** Opens a circuit by name, from its saved circuit's row or from the unsaved drafts above. */
async function openListedDraft(driver, name) {
  const draft = await inSavedLibrary(driver, async () => {
    const [row] = await driver.findElements(By.css(`section[aria-labelledby="library-drafts-title"] button[title="Open ${name}"]`));
    if (!row) return false;
    await row.click();
    await circuitOpened(driver, name);
    return true;
  });
  if (draft) return;
  await inSavedLibrary(driver, async () => {
    const row = await driver.wait(until.elementLocated(By.xpath(
      `//button[@data-saved-circuit][.//span[normalize-space(text())="${name}"]]`)), 5000, `the library lists ${name}`);
    await openSaved(driver, await row.getAttribute("data-saved-circuit"));
  });
}
/** Checks the status beside these saved circuits' names in the library, and that Discard is there only for a draft. */
async function expectRowStatus(driver, expected) {
  const actual = await inSavedLibrary(driver, () => driver.executeScript(`
    return Object.fromEntries(arguments[0].map((id) => {
      const row = document.querySelector('[data-saved-circuit="' + id + '"]').closest('[role="listitem"]');
      const [, status = ""] = row.querySelector("[data-saved-circuit]").innerText.trim().split(/\\n+/);
      const offersDiscard = [...row.querySelectorAll("button")].some((button) => button.textContent.trim() === "Discard");
      return [id, offersDiscard === (status !== "") ? status : status + ", Discard " + offersDiscard];
    }));
  `, Object.keys(expected)));
  assert.deepEqual(actual, expected);
}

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

const discardIsOpen = (driver) => driver.executeScript("return document.querySelector('#discard-dialog[open]') !== null");
/** Answers the question that discarding asks first, and returns what it said. */
async function answerDiscard(driver, answer) {
  await driver.wait(() => discardIsOpen(driver), 3000, "discarding asks first");
  const dialog = await driver.findElement(By.id("discard-dialog"));
  const labels = await Promise.all((await dialog.findElements(By.css("button"))).map((button) => button.getText()));
  assert.deepEqual([...labels].sort(), ["Discard draft", "Keep draft"]);
  const question = await dialog.getText();
  await dialog.findElement(By.xpath(`.//button[normalize-space(.)="${answer}"]`)).click();
  await driver.wait(async () => !await discardIsOpen(driver), 3000, `${answer} closes the question`);
  return question;
}
/** Discards the open draft from the title menu and confirms it. */
async function discardOpen(driver) {
  await circuitAction(driver, "Discard draft");
  await answerDiscard(driver, "Discard draft");
}
/** Discards a draft that is not open from its row in the library, and returns what the question said. */
function discardListed(driver, name, answer = "Discard draft") {
  return inSavedLibrary(driver, async () => {
    await driver.findElement(By.css(`#library-saved button[title="Discard the draft of ${name}"]`)).click();
    return answerDiscard(driver, answer);
  });
}

/** A saved circuit whose parts are named after it: an input drives the output, and a spare input waits beside it. */
function smallCircuit(name) {
  return {
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [{ id: `${name}In`, type: "INPUT", initial: 0 }, { id: `${name}Spare`, type: "INPUT", initial: 0 }, { id: `${name}Out`, type: "OUTPUT" }],
      wires: [{ from: { component: `${name}In`, pin: "out" }, to: { component: `${name}Out`, pin: "in" } }],
    },
    positions: { [`${name}In`]: { x: 120, y: 120 }, [`${name}Spare`]: { x: 120, y: 240 }, [`${name}Out`]: { x: 360, y: 120 } },
  };
}
/** An editor paired with a workspace that holds the circuits "first" and "second". */
async function openTwoCircuits(t) {
  const [first, second] = [smallCircuit("first"), smallCircuit("second")];
  const directory = await writeDenseWorkspace(t, { first, second });
  return { ...await openSharedEditor(t, directory, { library: false }), first, second };
}
const pointIn = (transform) => {
  const [x, y] = transform.match(/-?\d+(?:\.\d+)?/g).map(Number);
  return { x, y };
};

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
  assert.equal(await placeOf(find, "secondIn"), original);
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

async function showSavedPins(driver) {
  const summary = await driver.wait(until.elementLocated(By.css('#library-saved details summary')), 3000);
  const text = await summary.getText();
  await summary.click();
  await driver.wait(until.elementLocated(By.css('#library-saved details[open] [aria-label="Saved circuit pins"]')), 3000);
  return text;
}

test("Firefox leaves room for saved circuits beside unsaved drafts on a phone", { timeout: 60_000 }, async (t) => {
  // The selected circuit's pins fill a few lines below the list, as a real circuit's do.
  const ids = Array.from({ length: 8 }, (_, index) => `data${index}`);
  const busy = { ...smallCircuit("busy"), netlist: { components: ids.map((id) => ({ id, type: "INPUT", initial: 0 })), wires: [] },
    positions: Object.fromEntries(ids.map((id, index) => [id, { x: 120, y: 120 + index * 60 }])) };
  const directory = await writeDenseWorkspace(t, { busy, first: smallCircuit("first"), second: smallCircuit("second") });
  const code = await startCompanion(t, directory);
  const { driver, find, tap, resize } = await openPhoneEditor(t, { example: false });
  await driver.executeScript(`
    sessionStorage.setItem("logic-sim-conflicting-draft-v1", JSON.stringify(arguments[0]));
    location.reload();
  `, { base: { name: "Older", id: randomUUID(), revision: randomUUID() },
    netlist: { components: [{ id: "OlderPart", type: "INPUT", initial: 0 }], wires: [] }, positions: { OlderPart: { x: 120, y: 120 } } });
  await driver.wait(until.elementLocated(By.css('[data-component="OlderPart"]')), 5000);
  await circuitAction(driver, "New circuit");
  await driver.wait(async () => (await drawnParts(driver)).length === 0, 3000);
  await (await find('#dock [data-dock="INPUT"]')).sendKeys(Key.ENTER);
  await driver.actions().sendKeys(Key.ENTER, "Mine", Key.ENTER).perform();
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 3000);
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  await openSaved(driver, busy.id);

  await openSavedLibrary(driver);
  assert.match(await showSavedPins(driver), /8 inputs.*0 outputs/);
  await driver.wait(until.elementIsVisible(await find('[aria-label="Saved circuit pins"]')), 5000);
  const draftRow = (name) => driver.findElement(By.xpath(`//div[@id="library-saved"]//button[contains(normalize-space(.), "${name}")]`));
  for (const [width, height] of [[390, 844], [360, 640]]) {
    await resize(width, height);
    for (const row of await driver.findElements(By.css("[data-saved-circuit]"))) {
      assert.equal(await driver.executeScript(`
        arguments[0].scrollIntoView({ block: "nearest" });
        const { left, right, top, bottom } = arguments[0].getBoundingClientRect();
        return [top + 3, (top + bottom) / 2, bottom - 3].every((y) => arguments[0].contains(document.elementFromPoint((left + right) / 2, y)));
      `, row), true, `${await row.getText()} can be scrolled fully into view at ${width} × ${height}`);
    }
    for (const name of ["Untitled circuit", "Older"]) {
      const row = await draftRow(name);
      await driver.executeScript("arguments[0].scrollIntoView({ block: 'nearest' })", row);
      assert.equal(await inViewport(driver, row), true, `${name} can be reached at ${width} × ${height}`);
      assert.ok((await row.getRect()).height >= 44, `${name} is easy to tap`);
    }
  }
  await tap(await draftRow("Untitled circuit"));
  await driver.wait(until.elementLocated(By.css('[data-component="Mine"]')), 5000, "a tap opens the draft");
  await driver.wait(until.elementIsNotVisible(await find('aside[aria-label="Library"]')), 3000, "and puts the sheet away");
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
/** Presses Save in the header and waits until it has saved, or has opened the Circuit workspace dialog to ask or report. */
async function pressSave({ driver, find, click }) {
  await click('header button[aria-label="Save circuit"]');
  const dialog = await find("#workspace-dialog");
  await driver.wait(async () => await dialog.isDisplayed()
    || await (await find('header [role="status"]')).getAttribute("textContent") === "Saved", 5000, "Save finishes or asks");
  return await dialog.isDisplayed() ? dialog.getText() : "";
}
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
  // The library opens again on the tab it was closed on.
  await click('#dock [data-dock="library"]');
  await driver.wait(until.elementIsVisible(library), 2000);
  await expectListed(["added", "first"], "the added circuit is there and the deleted one is gone");
  await showSavedPins(driver);
  await driver.wait(async () => /Renamed/.test(await pins()), 5000, "the changed circuit shows its new pins");
  await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000, "and can be placed");
});

test("Firefox places a saved circuit from the phone's library, which lists changes when it opens again", { timeout: 60_000 }, async (t) => {
  const first = smallCircuit("first");
  const directory = await writeDenseWorkspace(t, { first });
  const code = await startCompanion(t, directory);
  const { driver, find, findAll, tap } = await openPhoneEditor(t, { example: false });
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  const library = await find("#component-library");
  const added = smallCircuit("added");
  for (const [{ id }, name, y] of [[first, "first", 220], [added, "added", 420]]) {
    await openSavedLibrary(driver);
    await tap(await find(`[data-saved-circuit="${id}"]`));
    const preview = await find('svg[aria-label="Circuit preview"]');
    assert.equal(await inViewport(driver, preview), true, "the selected circuit is drawn before placing");
    assert.ok((await (await find("#library-saved summary")).getRect()).height >= 44, "the pin summary is easy to tap");
    await expectReachable(driver, ['#library-saved summary', '[data-action="open-saved"]', '[data-action="place-saved"]']);
    await tap(await driver.wait(until.elementLocated(By.css('[data-action="place-saved"]:enabled')), 5000));
    await driver.wait(until.elementIsNotVisible(library), 3000, "Place puts the sheet away");
    await driver.wait(until.elementLocated(By.css(`[aria-label="${name} preview"]`)), 5000, `${name} waits to be placed`);
    await tap({ x: 195, y });
    await driver.wait(until.elementIsVisible(await find("#component-id")), 5000);
    await driver.actions().sendKeys(`my_${name}`, Key.ENTER).perform();
    await driver.wait(until.elementLocated(By.css(`[data-component="my_${name}"]`)), 5000);
    if (name === "first") await writeFile(join(directory, "added.json"), JSON.stringify(added));
  }
  assert.equal((await findAll("[data-component]")).length, 2);
});

/** Checks that each of these controls is on screen and takes a press at its middle, with nothing over it. */
async function expectReachable(driver, selectors) {
  assert.deepEqual(await driver.executeScript(`
    return arguments[0].filter((selector) => {
      const controls = [...document.querySelectorAll(selector)].filter((control) => control.checkVisibility({ visibilityProperty: true }));
      return !controls.length || controls.some((control) => {
        const { x, y, width, height } = control.getBoundingClientRect();
        return !control.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      });
    });
  `, selectors), [], "out of reach");
}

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
  assert.deepEqual(finished, { parts: { Source: before.parts.Source, [name]: before.parts.Sink }, wires: [`Source.out → ${name}.in`] });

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

test("the title menu supports arrow navigation and opens editing shortcuts with focus return", { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openEditor(t);
  const menu = await find(TITLE_MENU);
  await driver.executeScript("arguments[0].focus()", menu);
  // Arrow Up reaches the last item. Editing shortcuts sits three above it, before Circuit workspace and Setup.
  const focused = async () => (await driver.switchTo().activeElement()).getAccessibleName();
  await driver.actions().sendKeys(Key.ARROW_UP).perform();
  await driver.wait(async () => await focused() === "Setup", 2000);
  await driver.actions().sendKeys(Key.ARROW_UP, Key.ARROW_UP).perform();
  await driver.wait(async () => await focused() === "Editing shortcuts", 2000);
  await driver.actions().sendKeys(Key.ENTER).perform();
  const shortcuts = await find("#shortcuts");
  await driver.wait(until.elementIsVisible(shortcuts), 2000);
  assert.match(await shortcuts.getText(), /Save circuit[\s\S]*S/);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute("aria-controls"), "circuit-menu");
  await driver.actions().sendKeys(Key.ARROW_DOWN).perform();
  await driver.wait(async () => await focused() === "New circuit", 2000);
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  assert.equal(await menu.getAttribute("aria-expanded"), "false");
});

test("context Inspect returns History to Live and follows connections in this drawing", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, click, type } = await openEditor(t, { example: true });
  await showSignals(driver);
  await click('#signals-tab-history');
  await click('[aria-label="Close Signals"]');
  await click('[data-component="XOR"] .component-handle');
  assert.ok(await (await find('#selection-actions [data-action="duplicate"]')).isDisplayed(), "a single component offers Duplicate");
  await click('#selection-actions [data-action="inspect"]');
  await driver.wait(until.elementIsVisible(await find('#signals-live')), 2000);
  assert.equal(await (await find('#signals-tab-live')).getAttribute('aria-selected'), 'true');
  assert.match(await (await find('#signal-inspector-title')).getText(), /XOR/);
  const inspector = await find('#signal-inspector');
  assert.match(await inspector.getText(), /Source · a[\s\S]*A\.out/);
  assert.match(await inspector.getText(), /Destination · out[\s\S]*Sum\.in/);
  const follow = await driver.findElement(By.xpath('//section[@id="signal-inspector"]//button[contains(@aria-label,"Sum.in")]'));
  await follow.click();
  assert.equal(await (await find('[data-component="Sum"] .component-handle')).getAttribute('aria-pressed'), 'true');
  assert.match(await (await find('#signal-inspector-title')).getText(), /Sum/);
  await focusWire(driver, await find(wireElement('Carry', 'in')));
  await type(Key.ENTER);
  await click('#selection-actions [data-action="inspect"]');
  assert.match(await (await find('#signal-inspector-title')).getText(), /AND\.out.*Carry\.in/);
  assert.ok(await (await find('#selection-actions [data-action="branch"]')).isDisplayed());
  const disconnect = await find('#selection-actions [data-action="delete"]');
  assert.match(await disconnect.getAccessibleName(), /Disconnect/);
  await disconnect.click();
  assert.equal((await findAll(wireElement('Carry', 'in'))).length, 0);
});

test("saved details resolve only the selection, discard stale replies and explain placement blocks", { timeout: 45_000 }, async (t) => {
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
  await driver.wait(until.elementTextContains(details, 'clock or flip-flop'), 3000);
  await driver.executeScript('window.heldReplies.splice(0).forEach(reply=>reply())');
  assert.match(await details.getText(), /clock or flip-flop/);
  assert.doesNotMatch(await details.getText(), /Result/);
  assert.equal(await (await find('[data-action="place-saved"]')).isEnabled(), false);
  assert.equal(await (await find('[data-action="open-saved"]')).isEnabled(), true);
  await click(`[data-saved-circuit="${ids.nested}"]`);
  await driver.wait(until.elementTextContains(details, 'clock or flip-flop'), 3000);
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

for (const theme of ['light', 'dark']) test(`context actions remain reachable on short phones in ${theme}`, { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, tap, resize } = await openPhoneEditor(t, { theme });
  await resize(390, 520);
  await tap(await find('[aria-label="Fit circuit"]'));
  await tap(await find('[data-component="XOR"] .component-handle'));
  assert.deepEqual(await smallTouchTargets(driver, '#selection-actions :is(button,select)'), []);
  await tap(await find('#selection-actions [data-action="inspect"]'));
  await driver.wait(until.elementIsVisible(await find('#signals-live')), 2000);
  assert.match(await (await find('#signal-inspector')).getText(), /Source · a[\s\S]*A\.out/);
  assert.deepEqual(await smallTouchTargets(driver, '#signal-inspector button'), []);
  await tap(await find('[aria-label="Close Signals"]'));
  await tap(await find('#selection-actions [data-action="duplicate"]'));
  assert.equal(await (await find('#context-bar')).getAttribute('data-content'), 'pasting');
  await tap(await find('[aria-label="Cancel paste"]'));
  await tap(await find(pin('XOR','out')));
  const bar = await find('#context-bar');
  await driver.wait(until.elementIsVisible(bar), 2000);
  assert.match(await bar.getText(), /XOR\.out/);
  assert.match(await bar.getText(), /pin/i);
  const cancel = await driver.findElement(By.xpath('//div[@id="context-bar"]//button[normalize-space(.)="Cancel wire"]'));
  assert.ok(await cancel.isDisplayed());
  assert.match(await cancel.getText(), /Cancel/);
  assert.deepEqual(await smallTouchTargets(driver, '#context-bar button'), []);
  assert.equal(await fitsPhoneWidth(driver), true);
  await tap(cancel);
  await driver.wait(until.elementIsNotVisible(bar), 2000, 'Cancel ends the pending wire');
  // Short landscape retains a scrollable bar rather than pushing actions outside the drawing.
  await resize(740, 360);
  await driver.executeScript("document.querySelector('[data-component=\"XOR\"] .component-handle').focus({preventScroll:true})");
  await driver.actions().sendKeys(Key.ENTER).perform();
  const duplicate = await find('#selection-actions [data-action="duplicate"]');
  await driver.executeScript("arguments[0].scrollIntoView({block:'nearest'})", duplicate);
  assert.ok(await duplicate.isDisplayed());
});

test("clock count opens History and Inspect restores Live without changing the run", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, value } = await openEditor(t);
  await place('CLOCK', 'Tick', 140, 180);
  await click('#step-clock');
  assert.equal(await value('Tick'), '1');
  await click('[aria-label="1 clock steps · Open History"]');
  await driver.wait(until.elementIsVisible(await find('#signals-history')), 2000);
  assert.match(await (await find('#history-reading')).getText(), /Step 1/);
  await click('[data-component="Tick"] .component-handle');
  await click('#selection-actions [data-action="inspect"]');
  await driver.wait(until.elementIsVisible(await find('#signals-live')), 2000);
  assert.equal(await value('Tick'), '1');
  assert.match(await (await find('#signal-inspector')).getText(), /Tick/);
});

test("Inspect reveals a scrolled subject and follows a non-default splitter source lane", { timeout: 45_000 }, async (t) => {
  const { driver, find, click, place, drawWire, type } = await openEditor(t);
  await place('BUS_INPUT', 'data', 140, 180);
  await place('SPLIT', 'lanes', 410, 180);
  await place('OUTPUT', 'top', 680, 180);
  await drawWire('data', 'lanes', 'in');
  for (const selector of [pin('lanes', 'bit3'), pin('top', 'in')]) {
    await driver.executeScript('arguments[0].focus({preventScroll:true})', await find(selector));
    await type(Key.ENTER);
  }
  await click('[data-component="top"] .component-handle');
  await click('#selection-actions [data-action="inspect"]');
  await click('[aria-label="Follow source lanes.bit3"]');
  assert.match(await (await find('#signal-inspector-title')).getText(), /lanes/);
  assert.equal(await (await find('#signal-inspector [aria-label="Outputs"] button:last-child')).getAttribute('aria-pressed'), 'true');
  assert.ok(await (await find('[aria-label="Pin lanes.bit3"]')).isDisplayed(), 'pinning follows the chosen source lane');
  await click('#signal-inspector [aria-label="Follow destination top.in"]');
  assert.equal(await (await find('[data-component="top"] .component-handle')).getAttribute('aria-pressed'), 'true');
  const inView = await driver.executeScript(`
    const part = document.querySelector('[data-component="top"]').getBoundingClientRect();
    const canvas = document.querySelector('#canvas-scroll').getBoundingClientRect();
    return part.right > canvas.left && part.left < canvas.right && part.bottom > canvas.top && part.top < canvas.bottom;
  `);
  assert.equal(inView, true, 'following reveals the part in this drawing');
  await driver.manage().window().setRect({width:1240,height:500});
  const scrollBottom = () => driver.executeScript('const panel=document.querySelector("#signals"); panel.scrollTop=panel.scrollHeight; return panel.scrollTop');
  assert.ok(await scrollBottom() > 0);
  await click('#selection-actions [data-action="inspect"]');
  await driver.wait(()=>driver.executeScript('return document.querySelector("#signals").scrollTop === 0'), 2000, 'Inspect reveals the same subject even while already on Live');
  await click('#signals-tab-history');
  await click('#selection-actions [data-action="inspect"]');
  assert.equal(await (await find('#signals-tab-live')).getAttribute('aria-selected'), 'true');
});

test('large clock counts keep navigation clear at the stacking boundary', { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, resize } = await openPhoneEditor(t, { example: false });
  await tap(await find('#dock [data-dock="library"]'));
  await tap(await find('#choice-CLOCK'));
  await tap({x:180,y:300});
  await driver.actions().sendKeys(Key.ENTER).perform();
  for (const width of [390,416,417,440,447,448,480]) {
    await resize(width,740);
    // Only the rendered step count changes: reaching this count through playback would make this a slow timing test.
    const geometry = await driver.executeScript(`
      const count = [...document.querySelectorAll('[title="Open signal history"]')].find(button=>button.getBoundingClientRect().width>0);
      count.firstChild.textContent = '1000000 ';
      const navigation = document.querySelector('[aria-label="Canvas navigation"]').getBoundingClientRect();
      const simulation = count.parentElement.getBoundingClientRect();
      return { clear: simulation.right <= navigation.left || simulation.left >= navigation.right
        || simulation.bottom <= navigation.top || simulation.top >= navigation.bottom,
        countFits: count.getBoundingClientRect().right <= innerWidth,
        navigation: navigation.toJSON(), simulation: simulation.toJSON() };
    `);
    assert.equal(geometry.clear, true, `controls overlap at ${width}px: ${JSON.stringify(geometry)}`);
    assert.equal(geometry.countFits, true);
  }
});

test('Signals shows a gate name once and keeps a distinct type', { timeout: 45_000 }, async (t) => {
  const { driver, find, click } = await openEditor(t, { example: true });
  await click('[data-component="XOR"] .component-handle');
  await showSignals(driver);
  assert.equal((await (await find('#signal-inspector-title')).getText()).replace(/\s+/g, ' ').trim(), 'XOR');
  await click('[data-component="Carry"] .component-handle');
  assert.equal((await (await find('#signal-inspector-title')).getText()).replace(/\s+/g, ' ').trim(), 'Carry Output');
});

for (const theme of ['light', 'dark']) test(`connected terminal leads preserve signal weight and unknown dashes in ${theme}`, { timeout: 45_000 }, async (t) => {
  const { driver, find, place, drawWire, click, value } = await openEditor(t, { theme });
  await place('INPUT', 'A', 140, 180);
  await place('OUTPUT', 'Result', 440, 180);
  await drawWire('A', 'Result', 'in');
  const leadStyle = () => driver.executeScript(`
    const wire = document.querySelector('[data-wire-to="Result.in"] .wire-line');
    return [...document.querySelectorAll('[data-component="A"] .fixed-lead, [data-component="Result"] .fixed-lead')]
      .map(lead => [getComputedStyle(lead).strokeWidth, getComputedStyle(lead).strokeDasharray,
        getComputedStyle(wire).strokeWidth, getComputedStyle(wire).strokeDasharray]);
  `);
  for (const level of ['0', '1']) {
    if (level === '1') await click('[data-component="A"] .switch-track');
    await driver.wait(async () => await value('Result') === level, 2000);
    for (const [weight, dash, wireWeight, wireDash] of await leadStyle()) {
      assert.equal(weight, wireWeight, `connected ${level} lead keeps the wire weight`);
      assert.equal(dash, wireDash, `connected ${level} lead keeps the wire pattern`);
    }
  }
  await driver.executeScript('arguments[0].focus({preventScroll:true})', await find('[data-component="A"] .component-handle'));
  await driver.actions().sendKeys(Key.ENTER).perform();
  const initial = await driver.findElement(By.css('#selection-actions select[aria-label="Initial signal"]'));
  await initial.sendKeys('X', Key.ENTER);
  await click('#reset-simulation');
  await driver.wait(async () => await value('Result') === 'X', 2000);
  for (const [weight, dash, wireWeight, wireDash] of await leadStyle()) {
    assert.equal(weight, wireWeight);
    assert.equal(dash, wireDash, 'unknown remains dashed through the lead');
    assert.notEqual(dash, 'none');
  }
  await focusWire(driver, await find(wireElement('Result', 'in')));
  await driver.actions().sendKeys(Key.ENTER, Key.DELETE).perform();
  const disconnected = await driver.executeScript(`
    return [...document.querySelectorAll('[data-component="A"] .fixed-lead, [data-component="Result"] .fixed-lead')]
      .map(lead => [getComputedStyle(lead).strokeWidth, getComputedStyle(lead).strokeDasharray]);
  `);
  for (const [weight, dash] of disconnected) {
    assert.equal(weight, '1.2px', 'a disconnected lead returns to its quiet weight');
    assert.equal(dash, 'none', 'a disconnected lead does not retain the old unknown pattern');
  }
  await place('BUS_INPUT', 'Bus', 140, 400);
  await place('BUS_OUTPUT', 'BusResult', 440, 400);
  await drawWire('Bus', 'BusResult', 'in');
  await driver.executeScript('arguments[0].focus({preventScroll:true})', await find('[data-component="Bus"] .component-handle'));
  await driver.actions().sendKeys(Key.ENTER).perform();
  const liveBus = await find('[aria-label="Value"]');
  await liveBus.click();
  await liveBus.sendKeys('10X1', Key.ENTER);
  await driver.wait(async () => await value('BusResult') === '10X1', 2000);
  const bus = await driver.executeScript(`
    const wire = document.querySelector('[data-wire-to="BusResult.in"] .wire-line');
    return [...document.querySelectorAll('[data-component="Bus"] .fixed-lead, [data-component="BusResult"] .fixed-lead')]
      .map(lead => [getComputedStyle(lead).strokeWidth, getComputedStyle(lead).strokeDasharray,
        getComputedStyle(wire).strokeWidth, getComputedStyle(wire).strokeDasharray]);
  `);
  assert.equal(bus.length, 2);
  for (const [weight, dash, wireWeight, wireDash] of bus) {
    assert.equal(weight, '4.5px', 'bus leads preserve the heavier width');
    assert.equal(weight, wireWeight);
    assert.equal(dash, wireDash);
    assert.notEqual(dash, 'none', 'mixed unknown bus remains dashed');
  }
});

test('a selected flip-flop outline clears its name', { timeout: 45_000 }, async (t) => {
  const { driver, place } = await openEditor(t);
  await place('DFF', 'Stored', 300, 240);
  const gap = await driver.executeScript(`
    const group = document.querySelector('[data-component="Stored"]');
    const name = group.querySelector('.id-label').getBBox();
    const outline = group.querySelector('.component-outline').getBBox();
    return name.y - outline.y;
  `);
  assert.ok(gap >= 2, `the selection's top edge must clear the name, got ${gap}px`);
});

test('a selected saved-circuit placement outline clears its name', { timeout: 45_000 }, async (t) => {
  const { driver, readCircuit, placeSaved } = await openSharedEditor(t, new URL('../../examples/4-bit-cpu/', import.meta.url));
  const program = await readCircuit('CPU Program');
  await placeSaved(program.id, 'Program', 450, 180);
  const gap = await driver.executeScript(`
    const group = document.querySelector('[data-component="Program"]');
    return group.querySelector('.id-label').getBBox().y - group.querySelector('.component-outline').getBBox().y;
  `);
  assert.ok(gap >= 2, `the selection's top edge must clear the placement name, got ${gap}px`);
});

test('title menu actions survive pointer activation without button focus and retain Tab dismissal', { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openEditor(t);
  await openCircuitMenu(driver);
  // WebKit on macOS need not focus buttons on pointer activation. Reproduce
  // the resulting null-relatedTarget blur before click without changing app code.
  await driver.executeScript(`
    const action = [...document.querySelectorAll('#circuit-menu button')].find(button => button.textContent.startsWith('Editing shortcuts'));
    action.addEventListener('mousedown', event => {
      event.preventDefault();
      document.activeElement.blur();
    }, { once: true });
  `);
  const action = await driver.findElement(By.xpath('//div[@id="circuit-menu"]//button[starts-with(normalize-space(.), "Editing shortcuts")]'));
  await driver.actions().move({ origin: action }).press().perform();
  await driver.actions().release().perform();
  const shortcuts = await find('#shortcuts');
  await driver.wait(until.elementIsVisible(shortcuts), 2000, 'inside action must run even when pointer activation does not focus it');
  await driver.actions().sendKeys(Key.ESCAPE).perform();
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute('aria-controls'), 'circuit-menu');
  await openCircuitMenu(driver);
  await driver.actions().sendKeys(Key.TAB).perform();
  assert.equal(await (await driver.switchTo().activeElement()).getAccessibleName(), 'New circuit');
  // Arrow Up from the title wraps to the menu's last item, Setup, below the workspace actions.
  await driver.actions().keyDown(Key.SHIFT).sendKeys(Key.TAB).keyUp(Key.SHIFT).sendKeys(Key.ARROW_UP).perform();
  await driver.wait(async () => await (await driver.switchTo().activeElement()).getAccessibleName() === 'Setup', 2000);
  await driver.actions().sendKeys(Key.TAB).perform();
  assert.equal(await (await driver.switchTo().activeElement()).getAttribute('aria-label'), 'New circuit');
  await driver.wait(async () => await (await find(TITLE_MENU)).getAttribute('aria-expanded') === 'false', 2000);
  assert.equal(await (await find(TITLE_MENU)).getAttribute('aria-expanded'), 'false', 'Tab leaving the menu dismisses it');
});

// Increment 5.5.6: a fitted view refits when the canvas changes size, pins keep a usable target at any zoom, and a
// phone keeps one header row.

/** The zoom label's percentage. */
const zoomPercent = async (find) => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText(), 10);
/** The parts drawn even partly outside the canvas viewport. */
const partsOutsideCanvas = (driver) => driver.executeScript(`
  const area = document.querySelector("#canvas-scroll").getBoundingClientRect();
  return [...document.querySelectorAll("[data-component]")].filter((part) => {
    const { left, right, top, bottom } = part.getBoundingClientRect();
    return left < area.left || right > area.right || top < area.top || bottom > area.bottom;
  }).map((part) => part.dataset.component);
`);
/** The zoom pressing Fit gives now. Fit leaves the view fitted, so the check changes nothing a refit would not. */
async function fitZoom(find) {
  await (await find('[aria-label="Fit circuit"]')).click();
  await new Promise((resolve) => setTimeout(resolve, 150));
  return zoomPercent(find);
}
/** Lets a resize settle, so a refit that should not happen would have happened. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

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

/**
 * Where a pin is drawn on screen, from its dot, and which pin a press started from: the anchor of a new wire, or for
 * an input pin that already has a wire, the input whose wire the press picked up.
 */
function pinTargets(driver) {
  // The pin's focusable circle is centred on the drawn pin. A connected pin's dot may not be drawn at all.
  const dotCenter = (id, name) => driver.executeScript(`
    const { left, top, width, height } = document.querySelector(arguments[0]).getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  `, `[data-component="${id}"] [data-pin="${name}"]`);
  const pressedPin = () => driver.executeScript(`
    if (!document.querySelector("#circuit").hasAttribute("data-wiring")) return null;
    const replaced = document.querySelector("[data-wire-to][data-replaced]");
    if (replaced) return replaced.dataset.wireTo;
    const anchor = document.querySelector(".editor-pin[data-anchor]");
    return anchor && anchor.closest("[data-component]").dataset.component + "." + anchor.dataset.pin;
  `);
  const at = ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) });
  /** A mouse press and release, which leaves a wire started on a pin waiting for its other end. */
  const click = (point) => driver.actions().move(at(point)).press().release().perform();
  const cancel = async () => {
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await driver.wait(async () => await pressedPin() === null, 2000, "Escape puts the pending wire away");
  };
  return { dotCenter, pressedPin, click, cancel };
}

/**
 * A pointer this many CSS px from a pin's centre still reaches it: well inside a 20 px target, near the reference's
 * 21 px. (Probing at exactly half the target would depend on rounding.)
 */
const PIN_TARGET_REACH = 9;

test("Firefox gives each pin a target that does not shrink when a phone zooms out", { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openPhoneEditor(t);
  const { dotCenter, pressedPin, click, cancel } = pinTargets(driver);
  const reachesAbove = async (id, name) => {
    const dot = await dotCenter(id, name);
    // Above an input's output pin is empty canvas: no wire, lead or body.
    await click({ x: dot.x, y: dot.y - PIN_TARGET_REACH });
    const pressed = await pressedPin();
    if (pressed) await cancel();
    return pressed;
  };
  assert.ok(await zoomPercent(find) < 80, "Fit on a 390 px phone shows the half adder below 80%");
  assert.equal(await reachesAbove("A", "out"), "A.out", `a press ${PIN_TARGET_REACH} px above A's output pin at Fit starts a wire from it`);

  await (await find('[aria-label="Zoom out"]')).click();
  await (await find('[aria-label="Zoom out"]')).click();
  assert.ok(await zoomPercent(find) < 50);
  assert.equal(await reachesAbove("A", "out"), "A.out", "zoomed out, the same press still reaches the pin");
});

test("Firefox resolves a press between two close pins to the nearer one at any zoom", { timeout: 45_000 }, async (t) => {
  const { driver, find } = await openPhoneEditor(t);
  const { dotCenter, pressedPin, click, cancel } = pinTargets(driver);
  async function pressBetween(fraction) {
    const a = await dotCenter("XOR", "a");
    const b = await dotCenter("XOR", "b");
    await click({ x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction });
    const pressed = await pressedPin();
    if (pressed) await cancel();
    return pressed;
  }
  for (const zoomOuts of [0, 2]) {
    for (let step = 0; step < zoomOuts; step++) await (await find('[aria-label="Zoom out"]')).click();
    const zoom = await zoomPercent(find);
    // Both XOR inputs carry a wire, so a press on either picks that wire's end up.
    assert.equal(await pressBetween(0.35), "XOR.a", `at ${zoom}%, a press nearer XOR.a picks up its wire`);
    assert.equal(await pressBetween(0.65), "XOR.b", `at ${zoom}%, a press nearer XOR.b picks up its wire`);
  }
});

test("Firefox lets a finger reach an input pin through the end of the wire that meets it", { timeout: 45_000 }, async (t) => {
  const { driver, tap } = await openPhoneEditor(t);
  const { dotCenter, pressedPin } = pinTargets(driver);
  const a = await dotCenter("XOR", "a");
  // The wire from A meets XOR.a from the left. This point is on that wire, inside the pin's target.
  await tap({ x: a.x - 8, y: a.y });
  await driver.wait(async () => await pressedPin() === "XOR.a", 2000, "the tap picks up the wire's end at XOR.a instead of selecting the wire");
});

test("Firefox draws the half adder's pins and leads where they were before pin targets grew", { timeout: 45_000 }, async (t) => {
  const { driver } = await openPhoneEditor(t);
  const drawn = await driver.executeScript(`
    return [...document.querySelectorAll("[data-component]")].map((part) => ({
      id: part.dataset.component,
      at: part.getAttribute("transform"),
      pins: [...part.querySelectorAll(".pin-dot")].map((dot) => [dot.getAttribute("cx"), dot.getAttribute("cy")]),
      leads: [...part.querySelectorAll(".fixed-lead")].map((lead) => [lead.dataset.lead, lead.getAttribute("d")]),
    }));
  `);
  const expected = JSON.parse(await readFile(new URL("fixtures/half-adder-drawn-pins.json", import.meta.url), "utf8"));
  assert.deepEqual(drawn, expected);
});

for (const [width, height] of [[390, 844], [360, 780]]) {
  test(`Firefox keeps a ${width} px phone's header to one row and gives the canvas the room`, { timeout: 45_000 }, async (t) => {
    const { driver, find, resize } = await openPhoneEditor(t);
    if (width !== 390) await resize(width, height);
    const header = await (await find("header")).getRect();
    assert.ok(header.height <= 60, `one header row, like the reference's 50 px (now ${Math.round(header.height)} px)`);
    const canvas = await (await find("#canvas-scroll")).getRect();
    assert.ok(canvas.height >= height - 90, `the canvas keeps the height the header and legend gave up (now ${Math.round(canvas.height)} px)`);
    assert.equal(await driver.executeScript(`
      const legend = document.querySelector('[aria-label="Signal legend"]');
      return !!legend && legend.getClientRects().length > 0 && getComputedStyle(legend).visibility !== "hidden";
    `), false, "no legend in the phone footer");
    assert.equal(await fitsPhoneWidth(driver), true);
    for (const control of await driver.findElements(By.css("header button"))) {
      if (await control.isDisplayed()) assert.equal(await inViewport(driver, control), true, `${await control.getAccessibleName()} stays on screen`);
    }
    assert.deepEqual(await smallTouchTargets(driver, "header button"), []);
  });
}

/** The contrast between two computed colors, as WCAG defines it. */
const contrastScript = `
  const channels = (color) => color.match(/[\\d.]+/g).map(Number).slice(0, 3);
  const luminance = (color) => {
    const [r, g, b] = channels(color).map((value) => {
      const channel = value / 255;
      return channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a, b) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
`;
/** Whether an element takes no visible room, as text kept for screen readers does. */
const offScreen = (driver, element) => driver.executeScript(`
  const { width, height } = arguments[0].getBoundingClientRect();
  return width <= 1 && height <= 1;
`, element);

test("Firefox titles the circuit by name, marks unsaved changes with a dot and lists the title menu like the reference", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll, type } = await openEditor(t, { example: true });
  const title = await find(TITLE_MENU);
  assert.equal(await title.getAccessibleName(), "Half adder", "the title button is named after the circuit");
  assert.equal(await title.getText(), "Half adder");
  const status = await find('header [role="status"]');
  assert.equal(await status.getAttribute("textContent"), "Unsaved draft", "the save state is still announced");
  assert.equal(await offScreen(driver, status), true, "without a conflict, the save state takes no room in the header");
  assert.equal((await findAll('header button[aria-label="Save circuit"]')).length, 0);

  // The toolbar: an icon for New, and Reset without a key badge. The shortcuts stay in tooltips.
  const newCircuit = await find('header button[aria-label="New circuit"]');
  assert.equal(await newCircuit.getText(), "", "New is an icon");
  const reset = await find("#reset-simulation");
  assert.equal(await reset.getAccessibleName(), "Reset simulation");
  assert.ok((await reset.getRect()).width <= 44, "Reset is an icon");
  assert.equal(await reset.getAttribute("aria-keyshortcuts"), "R");
  assert.match(await reset.getAttribute("title"), /\(R\)/);
  assert.equal((await findAll("header kbd")).length, 0);

  // An edit adds the dot after the name, and the Save button appears. The name the button reads out stays the same.
  await driver.executeScript("arguments[0].focus()", await find('[data-component="XOR"] .component-handle'));
  await type(Key.ARROW_RIGHT);
  await driver.wait(async () => await title.getText() === "Half adder •", 2000, "the dot marks unsaved changes");
  assert.equal(await title.getAccessibleName(), "Half adder");
  assert.equal(await status.getAttribute("textContent"), "Unsaved changes");
  assert.equal(await (await find('header button[aria-label="Save circuit"]')).isDisplayed(), true, "Save shows while there are changes");

  // The menu: the reference's order and hints, then the workspace actions below a divider.
  await openCircuitMenu(driver);
  const items = await findAll("#circuit-menu :is(button, a)");
  assert.deepEqual(await Promise.all(items.map((item) => item.getAccessibleName())),
    ["New circuit", "Save circuit", "Save a copy", "Open saved circuit", "Editing shortcuts", "Circuit workspace", "Discard draft", "Setup"]);
  const texts = await Promise.all(items.map((item) => item.getText()));
  assert.match(texts[1], /Save circuit\s*(⌘|Ctrl) S$/);
  assert.match(texts[3], /Open saved circuit\s*\/$/);
  assert.match(texts[4], /Editing shortcuts\s*\?$/);
  assert.deepEqual(await driver.executeScript(`
    return [...document.querySelectorAll("#circuit-menu :is(button, a)")].map((item) => item.querySelector("svg")?.getAttribute("width"));
  `), ["16", "16", "16", "16", "16", "16", "16", "16"], "each item has a 16 px icon");
  assert.equal((await findAll("#circuit-menu .border-t, #circuit-menu [role=separator]")).length >= 1, true);

  // The signal legend moved from the status line into the shortcuts dialog.
  assert.equal((await findAll('footer [aria-label="Signal legend"]')).length, 0);
  await items[4].click();
  const shortcuts = await find("#shortcuts");
  await driver.wait(until.elementIsVisible(shortcuts), 2000);
  assert.match(await shortcuts.getText(), /Signal levels[\s\S]*1 High[\s\S]*0 Low[\s\S]*X Unknown/);
  await type(Key.ESCAPE);

  // Signals is the reference's narrower panel with a segmented Live and History control.
  await showSignals(driver);
  assert.equal((await (await find("#signals")).getRect()).width, 246);
  assert.deepEqual(await Promise.all((await findAll('#signals [role="tab"]')).map((tab) => tab.getText())), ["Live", "History"]);
});

test("Firefox keeps the status line for screen readers until a simulation fails, then shows the failure", { timeout: 45_000 }, async (t) => {
  // The engine refuses to set inputs, as a crashed worker would.
  const url = await servePages(t, { editorScript: `
    const postMessageToWorker = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(request, ...args) {
      if (request.method !== 'setInputs') return postMessageToWorker.call(this, request, ...args);
      queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {
        data: { id: request.id, error: 'the engine stopped' }
      })));
    };
  ` });
  const driver = await openFirefox(t);
  await driver.get(`${url}editor.html?example=half-adder`);
  const footer = await driver.wait(until.elementLocated(By.css("footer")), 5000);
  await driver.wait(until.elementLocated(By.css('[data-component="Carry"]')), 5000);
  const status = await driver.findElement(By.css('#status [aria-live="polite"]'));
  assert.match(await status.getAttribute("textContent"), /\S/, "the status is announced");
  assert.equal(await offScreen(driver, footer), true, "no status line takes room under the canvas");

  const toggle = await (await driver.findElement(By.css('[data-component="A"] .input-switch'))).getRect();
  await driver.actions().move({ x: Math.round(toggle.x + toggle.width / 2), y: Math.round(toggle.y + toggle.height / 2) }).click().perform();
  const alert = await driver.findElement(By.css('#status [role="alert"]'));
  await driver.wait(async () => /Could not toggle A: the engine stopped/.test(await alert.getText()), 3000,
    "a failed toggle shows its reason on screen");
  assert.equal(await offScreen(driver, footer), false);
  assert.ok((await footer.getRect()).height >= 16, "the failure gets a visible line");
});

/** Whether a color reads as warm, blue or neither. The ink and the sheet lean slightly blue. */
function tone(color) {
  const [red, , blue] = Array.isArray(color) ? color : color.match(/[\d.]+/g).map(Number);
  return red - blue > 60 ? "warm" : blue - red > 60 ? "blue" : "neutral";
}
/** Page script: the straight stretches of every wire, in canvas units and in the order the wires are drawn. */
const wireStretches = `
  const stretches = [...document.querySelectorAll(".editor-wires > [data-wire-to]")].flatMap((group, order) => {
    let at;
    const points = group.querySelector(".wire-line").getAttribute("d").match(/[MLHV] [^MLHV]+/g).map((step) => {
      const [a, b] = step.slice(2).split(",").map(Number);
      return at = step[0] === "H" ? { x: a, y: at.y } : step[0] === "V" ? { x: at.x, y: a } : { x: a, y: b };
    });
    const wire = {
      to: group.dataset.wireTo, order, net: group.querySelector("title").textContent.split(" → ")[0],
      weight: group.hasAttribute("data-bus") ? 4.5 : group.dataset.level === "1" ? 2.8 : 1.4,
    };
    return points.slice(1).map((to, index) => {
      const from = points[index];
      const [along, across] = from.y === to.y ? ["x", "y"] : ["y", "x"];
      const [start, end] = [from[along], to[along]].sort((a, b) => a - b);
      return { ...wire, along, across, offset: from[across], start, end };
    }).filter(({ start, end }) => end > start);
  });
  const passes = (stretch, point, reach) => Math.abs(stretch.offset - point[stretch.across]) < reach
    && point[stretch.along] > stretch.start - reach && point[stretch.along] < stretch.end + reach;
`;
/** Brings a point of the canvas to the middle of the view and reads the colors drawn at offsets from it along each axis. */
async function colorsAround(driver, at, offsets) {
  await driver.executeScript(`
    const scroller = document.querySelector("#canvas-scroll");
    const point = new DOMPoint(arguments[0].x, arguments[0].y).matrixTransform(document.querySelector("#circuit").getScreenCTM());
    const { x, y, width, height } = scroller.getBoundingClientRect();
    scroller.scrollBy(point.x - x - width / 2, point.y - y - height / 2);
  `, at);
  return driver.executeAsyncScript(`
    const [png, at, offsets, done] = arguments;
    const image = new Image();
    image.onload = () => {
      const context = new OffscreenCanvas(image.width, image.height).getContext("2d", { willReadFrequently: true });
      context.drawImage(image, 0, 0);
      const matrix = document.querySelector("#circuit").getScreenCTM();
      const read = (x, y) => {
        const point = new DOMPoint(x, y).matrixTransform(matrix);
        const density = image.width / innerWidth;
        return [...context.getImageData(Math.floor(point.x * density), Math.floor(point.y * density), 1, 1).data].slice(0, 3);
      };
      done({ x: offsets.map((offset) => read(at.x + offset, at.y)), y: offsets.map((offset) => read(at.x, at.y + offset)) });
    };
    image.src = "data:image/png;base64," + png;
  `, await driver.takeScreenshot(), at, offsets);
}
const sheetColor = async (driver) => (await driver.executeScript("return getComputedStyle(document.querySelector('#circuit')).backgroundColor"))
  .match(/[\d.]+/g).map(Number).slice(0, 3);
const colorDistance = (a, b) => Math.hypot(...a.map((channel, index) => channel - b[index]));

for (const theme of ["light", "dark"]) {
  test(`Firefox parts crossing wires in ${theme} mode, and keeps each line whole and at its weight elsewhere`, { timeout: 90_000 }, async (t) => {
    const cpu = new URL("../../examples/4-bit-cpu/", import.meta.url);
    const { driver, findAll, click, reopen, setValue } = await openSharedEditor(t, cpu, { theme, largeSheet: true, library: false });
    await reopen(JSON.parse(await readFile(new URL("4-bit ALU.json", cpu), "utf8")).id);

    // Nothing is set yet, so every signal that depends on an input is unknown.
    const unknown = await driver.executeScript(`
      const read = (selector, property) => [...document.querySelectorAll(selector)].map((element) => getComputedStyle(element)[property]);
      const lines = '.editor-wires > :is([data-level="X"], [data-unknown]) > .wire-line, .fixed-lead[data-connected][data-unknown]';
      return {
        lines: read(lines, "stroke"), dashes: read(lines, "strokeDasharray"),
        buses: document.querySelectorAll("[data-bus][data-unknown] > .wire-line").length,
        leads: document.querySelectorAll(".fixed-lead[data-connected][data-unknown]").length,
        boxes: read('.io[data-level="X"] .io-box', "stroke"), marks: read('.io[data-level="X"] .node-value', "fill"),
      };
    `);
    assert.ok(unknown.buses > 0 && unknown.leads > 0 && unknown.lines.length > 20);
    assert.deepEqual([...new Set(unknown.lines.map(tone))], ["neutral"], "unknown wires, leads and buses are drawn in ink");
    assert.ok(unknown.dashes.every((dashes) => dashes !== "none"), "and dashed");
    assert.ok(unknown.boxes.length > 0 && unknown.marks.length > 0);
    assert.deepEqual([...new Set([...unknown.boxes, ...unknown.marks].map(tone))], ["warm"], "the X itself stands out");

    await setValue("A", "Value", "1010");
    await setValue("B", "Value", "0110");
    await click('[data-component="Select"] .switch-track');
    await driver.wait(async () => (await findAll('.editor-wires > [data-level="X"]')).length === 0, 5000, "every signal is known");
    while (await zoomPercent((selector) => driver.findElement(By.css(selector))) < 500) await click('[aria-label="Zoom in"]');

    // Places that show one case, with no other wire within ten units, since a gap reaches a little beside its wire.
    const places = await driver.executeScript(wireStretches + `
      const alone = (point, ...except) => !stretches.some((other) => !except.includes(other) && passes(other, point, 10));
      const crossings = [], neighbors = [], shared = [], junctions = [];
      for (const lower of stretches) for (const upper of stretches) {
        if (lower.order >= upper.order) continue;
        if (lower.along !== upper.along) {
          if (lower.net === upper.net) continue;
          const at = { [lower.along]: upper.offset, [upper.along]: lower.offset };
          const inside = (stretch) => at[stretch.along] > stretch.start + 8 && at[stretch.along] < stretch.end - 8;
          if (inside(lower) && inside(upper) && alone(at, lower, upper)) crossings.push({ at, lower, upper });
          continue;
        }
        const [start, end] = [Math.max(lower.start, upper.start), Math.min(lower.end, upper.end)];
        const at = { [lower.along]: (start + end) / 2, [lower.across]: lower.offset };
        if (end - start < 18) continue;
        if (lower.net === upper.net && lower.offset === upper.offset && alone(at, lower, upper)) shared.push({ at, line: lower });
        if (lower.net !== upper.net && Math.abs(lower.offset - upper.offset) === 4 && lower.weight < 4) neighbors.push({ at, line: lower });
      }
      for (const dot of document.querySelectorAll(".junction")) {
        const at = { x: Number(dot.getAttribute("cx")), y: Number(dot.getAttribute("cy")) };
        const near = stretches.filter((stretch) => passes(stretch, at, 10));
        if (new Set(near.map(({ net }) => net)).size > 1) continue;
        const arms = near.filter(({ across, offset }) => offset === at[across]).flatMap(({ along, start, end }) => [[along, -1, at[along] - start], [along, 1, end - at[along]]])
          .filter(([, , length]) => length >= 7).map(([along, side]) => ({ along, side }));
        junctions.push({ at, arms });
      }
      // A few places of each kind, wires that carry a 1 first.
      const some = (list, weight) => list.sort((a, b) => weight(b) - weight(a)).slice(0, 4);
      return {
        crossings: some(crossings, ({ lower, upper }) => lower.weight * 2 + upper.weight), shared: some(shared, ({ line }) => line.weight),
        neighbors: some(neighbors, ({ line }) => line.weight), junctions: junctions.slice(0, 4),
      };
    `);
    const step = 0.2;
    const offsets = Array.from({ length: 71 }, (_, index) => (index - 35) * step);
    const sheet = await sheetColor(driver);
    const drawnAround = async (at) => {
      const colors = await colorsAround(driver, at, offsets);
      const drawn = (color) => colorDistance(color, sheet) > 90;
      return { x: colors.x.map(drawn), y: colors.y.map(drawn) };
    };
    const lineWidth = (drawn) => {
      const middle = offsets.indexOf(0);
      const [before, after] = [drawn.lastIndexOf(false, middle), drawn.indexOf(false, middle)];
      return drawn[middle] ? (after - before - 1) * step : 0;
    };
    for (const [kind, list] of Object.entries(places)) assert.ok(list.length > 0, `the ALU shows ${kind}`);
    for (const { at, lower, upper } of places.crossings) {
      const drawn = await drawnAround(at);
      const where = `${lower.to} under ${upper.to} at ${at.x},${at.y}`;
      assert.ok(drawn[upper.along].every(Boolean), `${where}: the upper wire is whole`);
      for (const side of [-1, 1]) {
        const lowerFrom = (from, to) => offsets.flatMap((offset, index) =>
          offset * side >= from && offset * side <= to ? [drawn[lower.along][index]] : []);
        assert.ok(lowerFrom(upper.weight / 2, upper.weight / 2 + 1.6).includes(false), `${where}: the lower wire is interrupted`);
        assert.ok(lowerFrom(upper.weight / 2 + 2, 7).every(Boolean), `${where}: only narrowly`);
      }
    }
    for (const { at, line } of [...places.shared, ...places.neighbors]) {
      const width = lineWidth((await drawnAround(at))[line.across]);
      assert.ok(Math.abs(width - line.weight) <= 0.5, `${line.to} at ${at.x},${at.y} is ${width.toFixed(1)} wide, not ${line.weight}`);
    }
    for (const { at, arms } of places.junctions) {
      const drawn = await drawnAround(at);
      assert.ok(arms.length >= 3, "three wires meet");
      for (const { along, side } of arms) {
        assert.ok(offsets.every((offset, index) => offset * side < 0 || drawn[along][index]), `the wires at ${at.x},${at.y} meet without a gap`);
      }
    }
  });

  test(`Firefox makes a hovered, selected or explained wire stand out in ${theme} mode, also where another covers it`, { timeout: 60_000 }, async (t) => {
    const { driver, find, click, type, drawWire, value } = await openEditor(t, { theme, example: true });
    // Drawn anew, B's wire to XOR lies over its wire to AND on the stretch they share.
    await focusWire(driver, await find(wireElement("XOR", "b")));
    await type(Key.ENTER, Key.DELETE);
    await drawWire("B", "XOR", "b");
    await click('[data-component="A"] .switch-track');
    await driver.wait(async () => await value("Sum") === "1", 3000);
    await type(Key.ESCAPE);
    const at = await driver.executeScript(wireStretches + `
      const [under, over] = ["AND.b", "XOR.b"].map((to) => stretches.filter((stretch) => stretch.to === to));
      if (under[0].order > over[0].order) throw new Error("the wire drawn last lies on top");
      const [first, second] = [under[0], over[0]];
      return { x: (first.start + Math.min(first.end, second.end)) / 2, y: first.offset };
    `);
    const sheet = await sheetColor(driver);
    const aside = { x: 620, y: 700 };
    const read = async () => {
      const { y: [halo, line] } = await colorsAround(driver, at, [-3, 0]);
      return { halo, line };
    };
    const quiet = await driver.actions().move(aside).perform().then(read);
    assert.ok(colorDistance(quiet.halo, sheet) < 12, "a quiet wire has only the sheet beside it");
    const standsOut = async (how) => {
      const { halo, line } = await read();
      assert.ok(colorDistance(halo, sheet) > 18, `${how}: a halo shows beside the wire, ${halo} on ${sheet}`);
      assert.ok(halo[2] - sheet[2] > halo[0] - sheet[0], `${how}: the halo is blue`);
      assert.ok(colorDistance(line, halo) > 90, `${how}: the line still reads on its halo`);
    };
    const under = await find(wireElement("AND", "b"));
    await focusWire(driver, under);
    await type(Key.ENTER);
    await standsOut("selected");
    await click('[data-component="Carry"] .component-handle');
    await showSignals(driver);
    await click('#signal-inspector [aria-controls="signal-explanation"]');
    await driver.wait(async () => Number(await (await find(wireElement("XOR", "b"))).getCssValue("opacity")) < 1, 3000, "the wire on top fades");
    assert.equal(Number(await under.getCssValue("opacity")), 1);
    await driver.actions().move(aside).perform();
    await standsOut("explained");
    await click("#signals-tab-history");
    await type(Key.ESCAPE);
    const point = await driver.executeScript(`
      return new DOMPoint(arguments[0].x, arguments[0].y).matrixTransform(document.querySelector("#circuit").getScreenCTM()).toJSON();
    `, at);
    await driver.actions().move({ x: Math.round(point.x), y: Math.round(point.y) }).perform();
    await standsOut("hovered");
  });
}

for (const theme of ["light", "dark"]) {
  test(`Firefox draws ${theme} inputs in ink, quiet gates and dots only where wires join`, { timeout: 45_000 }, async (t) => {
    const { driver, find } = await openEditor(t, { theme, example: true });
    const look = () => driver.executeScript(`${contrastScript}
      const style = (selector) => getComputedStyle(document.querySelector(selector));
      const box = (id) => style('[data-component="' + id + '"] .io-box');
      const digit = (id) => style('[data-component="' + id + '"] .node-value');
      return {
        inputStroke: box("A").stroke, inputFill: box("A").fill,
        inputDigit: contrast(digit("A").fill, box("A").fill), outputDigit: contrast(digit("Sum").fill, box("Sum").fill),
        connectedDots: [...document.querySelectorAll(".pin-dot[data-connected]")].filter((dot) => dot.getBoundingClientRect().width > 0).length,
        junctions: [...document.querySelectorAll(".editor-junctions circle")].filter((dot) => dot.getBoundingClientRect().width > 0).length,
        gateDigits: [...document.querySelectorAll(".symbol-gate .value-tag")].filter((tag) => tag.getBoundingClientRect().width > 0).length,
      };
    `);
    const off = await look();
    assert.equal(tone(off.inputStroke), "neutral", "blue is kept for selection, hover, focus and wiring");
    assert.ok(off.inputDigit >= 4.5, `an input's 0 reads at ${off.inputDigit.toFixed(1)}:1`);
    assert.equal(off.connectedDots, 0, "a pin with a wire carries no dot");
    assert.ok(off.junctions >= 2, "the two junctions where A and B fan out keep their dots");
    assert.equal(off.gateDigits, 0, "gates show no value digit");
    const toggle = await (await find('[data-component="A"] .input-switch')).getRect();
    await driver.actions().move({ x: Math.round(toggle.x + toggle.width / 2), y: Math.round(toggle.y + toggle.height / 2) }).click().perform();
    await driver.wait(async () => (await find('[data-component="A"] .node-value')).getText().then((text) => text === "1"), 2000);
    assert.equal(tone((await look()).inputStroke), "blue", "hover outlines the switch");
    await driver.actions().move({ x: 620, y: 700 }).perform();
    const on = await look();
    assert.equal(tone(on.inputStroke), "neutral");
    assert.equal(tone(on.inputFill), "neutral", "a 1 is filled with ink");
    assert.ok(on.inputDigit >= 4.5, `an input's 1 reads at ${on.inputDigit.toFixed(1)}:1`);
  });
}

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

test("Firefox selects a wire clicked beside a pin, and still starts a wire from empty canvas beside one", { timeout: 45_000 }, async (t) => {
  const { driver, find, findAll } = await openEditor(t, { example: true });
  for (let step = 0; step < 4; step++) await (await find('[aria-label="Zoom out"]')).click();
  assert.equal(await zoomPercent(find), 82);
  const { dotCenter, pressedPin, click, cancel } = pinTargets(driver);

  // The wire from B meets XOR.b from the left. A click on it 9 px from the pin is a click on the wire.
  const b = await dotCenter("XOR", "b");
  const onWire = { x: Math.round(b.x - PIN_TARGET_REACH), y: Math.round(b.y) };
  assert.equal(await driver.executeScript(`
    return document.elementFromPoint(arguments[0], arguments[1])?.closest("[data-wire-to]")?.dataset.wireTo;
  `, onWire.x, onWire.y), "XOR.b", "the point is on the wire's own hit area");
  await click(onWire);
  assert.equal(await pressedPin(), null, "no wire starts from the pin");
  await driver.wait(async () => /B\.out[\s\S]*XOR\.b/.test(await (await find("#selection-actions")).getText()), 2000,
    "the wire is selected");
  assert.equal((await findAll(".editor-pin[data-anchor]")).length, 0);
  await driver.actions().sendKeys(Key.ESCAPE).perform();

  // Above A's output is empty canvas, so a press there 9 px from the pin still starts a wire from it.
  const a = await dotCenter("A", "out");
  await click({ x: a.x, y: a.y - PIN_TARGET_REACH });
  assert.equal(await pressedPin(), "A.out");
  await cancel();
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

test("Firefox fits the half adder above the open Signals sheet on a phone, unless the author moved the view", { timeout: 45_000 }, async (t) => {
  const { driver, find, tap, swipe, resize } = await openPhoneEditor(t);
  const toggleSignals = async () => tap(await find("#signals-toggle"));
  const boxes = () => driver.executeScript(`
    const box = (element) => { const { left, top, right, bottom } = element.getBoundingClientRect(); return { left, top, right, bottom }; };
    const sheet = document.querySelector("#signals");
    return {
      sheet: sheet.getClientRects().length ? box(sheet) : null,
      controls: box(document.querySelector('[aria-label="Fit circuit"]')),
      parts: Object.fromEntries([...document.querySelectorAll("[data-component]")].map((part) => [part.dataset.component, box(part)])),
    };
  `);
  const samePlace = (parts, others) => Object.entries(parts).every(([id, { left, top }]) =>
    Math.hypot(left - others[id].left, top - others[id].top) < 2);

  for (const [width, height] of [[390, 844], [360, 740]]) {
    await resize(width, height);
    await settle();
    const before = await boxes();
    const zoom = await zoomPercent(find);
    await toggleSignals();
    await settle();
    const { sheet, controls, parts } = await boxes();
    assert.deepEqual(Object.keys(parts).sort(), ["A", "AND", "B", "Carry", "Sum", "XOR"]);
    for (const [id, part] of Object.entries(parts)) {
      assert.ok(part.bottom <= sheet.top, `${id} ends at ${Math.round(part.bottom)}, above the sheet at ${Math.round(sheet.top)} (${width} px)`);
      assert.ok(part.top >= controls.bottom, `${id} starts below the zoom controls (${width} px)`);
      assert.ok(part.left >= 0 && part.right <= width, `${id} is not clipped (${width} px)`);
    }
    await toggleSignals();
    await settle();
    assert.equal((await boxes()).sheet, null, "Signals closes");
    assert.equal(await zoomPercent(find), zoom);
    assert.ok(samePlace((await boxes()).parts, before.parts), `closing Signals fits the whole canvas again (${width} px)`);
  }

  // Once the author pans, the view is theirs.
  await swipe({ x: 180, y: 220 }, { x: 150, y: 190 });
  await settle();
  const panned = await boxes();
  const zoom = await zoomPercent(find);
  await toggleSignals();
  await settle();
  assert.notEqual((await boxes()).sheet, null, "Signals opens");
  assert.ok(samePlace((await boxes()).parts, panned.parts), "opening Signals leaves a panned view alone");
  await toggleSignals();
  await settle();
  assert.ok(samePlace((await boxes()).parts, panned.parts), "closing Signals leaves it alone too");
  assert.equal(await zoomPercent(find), zoom);
});

/** Selects a part or wire from the keyboard, which leaves the view where it is, and waits for its bar. */
async function selectForBar(driver, element, name) {
  await focusWire(driver, element);
  await driver.actions().sendKeys(Key.ENTER).perform();
  await driver.wait(() => driver.executeScript(`
    return document.querySelector("#selection-actions")?.textContent.includes(arguments[0]);
  `, name), 2000, `${name}'s bar shows`);
}
/** The selection bar's rows, as the names of the controls on each. */
const selectionBarRows = (driver) => driver.executeScript(`
  const rows = [];
  for (const control of document.querySelectorAll("#selection-actions :is(button, select, input)")) {
    const { top, height } = control.getBoundingClientRect();
    if (!height) continue;
    const middle = top + height / 2;
    const row = rows.find((row) => Math.abs(row.middle - middle) < 12);
    const name = control.getAttribute("aria-label") || control.textContent.trim();
    if (row) row.names.push(name);
    else rows.push({ middle, names: [name] });
  }
  return rows.map(({ names }) => names);
`);
async function expectTidyBar(driver, find, label, { oneRow = false } = {}) {
  const rows = await selectionBarRows(driver);
  const described = `${label}: ${JSON.stringify(rows)}`;
  assert.ok(rows.flat().includes("Clear selection"), described);
  if (oneRow) assert.equal(rows.length, 1, `one row for ${described}`);
  assert.ok(!rows.some((names) => names.length === 1 && names[0] === "Clear selection"), `× is not alone for ${described}`);
  assert.deepEqual(await smallTouchTargets(driver, "#selection-actions button"), [], `44 px targets for ${label}`);
  assert.equal(await inViewport(driver, await find("#context-bar")), true, `${label}'s bar stays on screen`);
}

test("Firefox keeps a gate's selection bar to one row on a phone, and never leaves × alone in a longer one", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, resize } = await openPhoneEditor(t);
  const keys = (...sent) => driver.actions().sendKeys(...sent).perform();
  const rename = async (from, to) => {
    await selectForBar(driver, await handle(from), from);
    await keys(Key.F2);
    await driver.wait(until.elementIsVisible(await find("#component-id")), 2000);
    await driver.executeScript("arguments[0].select()", await find("#component-id"));
    await keys(to, Key.ENTER);
    await find(`[data-component="${to}"]`);
  };
  const phones = [[390, 844], [360, 740]];
  for (const [width, height] of phones) {
    await resize(width, height);
    for (const gate of ["XOR", "AND"]) {
      await selectForBar(driver, await handle(gate), gate);
      await expectTidyBar(driver, find, `${gate} at ${width}`, { oneRow: true });
    }
    for (const port of ["A", "Sum"]) {
      await selectForBar(driver, await handle(port), port);
      await expectTidyBar(driver, find, `${port} at ${width}`);
    }
    await selectForBar(driver, await find(wireElement("Sum", "in")), "Sum.in");
    await expectTidyBar(driver, find, `a wire at ${width}`);
    await driver.actions().keyDown(Key.CONTROL).sendKeys("a").keyUp(Key.CONTROL).perform();
    await driver.wait(until.elementLocated(By.id("selection-count")), 2000);
    await expectTidyBar(driver, find, `six parts at ${width}`);
    await keys(Key.ESCAPE);
  }

  // A longer name shortens to fit. It does not push the actions onto a second row.
  await rename("XOR", "NAND2");
  await rename("AND", "CarryFromTheLowerHalfAdder");
  for (const [width, height] of phones) {
    await resize(width, height);
    for (const gate of ["NAND2", "CarryFromTheLowerHalfAdder"]) {
      await selectForBar(driver, await handle(gate), gate);
      await expectTidyBar(driver, find, `${gate} at ${width}`, { oneRow: true });
    }
  }
});

/**
 * Opens a copy of a folder of circuits at phone size from a paired companion. openSharedEditor cannot, because a
 * Firefox window does not get as narrow as a phone.
 */
async function openPhoneWorkspace(t, source) {
  const workspace = await mkdtemp(join(tmpdir(), "logic-sim-phone-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  await cp(source, workspace, { recursive: true });
  const code = await startCompanion(t, workspace);
  const phone = await openPhoneEditor(t, { example: false });
  const { driver, find } = phone;
  await showWorkspace(driver);
  await (await find("#pairing-code")).sendKeys(code, Key.ENTER);
  await driver.wait(until.elementLocated(By.id("workspace-save")), 5000);
  await closeWorkspace(driver);
  return phone;
}
/** The example 4-bit CPU, open at phone size. */
async function openPhoneCpu(t) {
  const example = new URL("../../examples/4-bit-cpu/", import.meta.url);
  const phone = await openPhoneWorkspace(t, example);
  await openSaved(phone.driver, JSON.parse(await readFile(new URL("4-bit CPU.json", example), "utf8")).id);
  return phone;
}

test("Firefox still draws the selected circuit on a phone whose library lists many", { timeout: 60_000 }, async (t) => {
  const names = Array.from({ length: 40 }, (_, index) => `circuit${index + 10}`);
  const { driver, find } = await openPhoneWorkspace(t, await writeDenseWorkspace(t, Object.fromEntries(names.map((name) => [name, smallCircuit(name)]))));
  await openSavedLibrary(driver);
  await find("#library-saved summary");
  await expectReachable(driver, ['#library-saved svg[aria-label="Circuit preview"]', '[data-action="open-saved"]', '[data-action="place-saved"]']);
});

test("Firefox opens the full circuit path from a phone title and jumps back to the CPU", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, tap, resize } = await openPhoneCpu(t);
  await resize(360, 740);
  for (const [id, name] of [["ALU", "4-bit ALU"], ["Adder", "4-bit adder"], ["add0", "Full adder"]]) {
    await selectForBar(driver, await handle(id), id);
    await tap(await find('[data-action="open-saved-circuit"]'));
    await circuitOpened(driver, name);
  }
  await expectReachable(driver, [TITLE_MENU, "#subcircuit-back"]);
  assert.match(await (await find("#subcircuit-navigation")).getText(), /add0/);
  await circuitAction(driver, "Circuit path");
  const dialog = await find("dialog[open]");
  assert.match(await dialog.getText(), /4-bit CPU.*ALU.*4-bit ALU.*Adder.*4-bit adder.*add0.*Full adder/s);
  await tap(await dialog.findElement(By.xpath('.//button[contains(., "4-bit CPU")]')));
  await circuitOpened(driver, "4-bit CPU");
  assert.equal(await (await find("#status")).getText(), "ALU selected.");
});

test("Firefox restores a placement's inputs and names new circuits within reach on a phone", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, tap, resize } = await openPhoneCpu(t);
  await selectForBar(driver, await handle("ALU"), "ALU");
  await tap(await find('[data-action="open-saved-circuit"]'));
  await circuitOpened(driver, "4-bit ALU");
  assert.doesNotMatch(await pathBar(find), /Inputs from/, "a phone's bar has no room for the text");
  const before = await namedOutputs(driver);
  await selectForBar(driver, await handle("Select"), "Select");
  await tap(await find('[data-action="toggle"]'));
  await driver.wait(async () => /Restore inputs/.test(await pathBar(find)), 3000);
  const expectDialog = async (label) => {
    const dialog = await find("dialog[open]");
    assert.equal(await inViewport(driver, dialog), true, `${label} fits`);
    assert.deepEqual(await smallTouchTargets(driver, "dialog[open] button"), [], label);
    const text = await dialog.getText();
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await driver.wait(until.stalenessOf(dialog), 3000);
    return text;
  };
  for (const [width, height] of [[380, 760], [360, 640]]) {
    await resize(width, height);
    assert.equal(await fitsPhoneWidth(driver), true);
    assert.deepEqual(await smallTouchTargets(driver, "#subcircuit-navigation button"), []);
    for (const button of await driver.findElements(By.css("#subcircuit-navigation button"))) {
      assert.equal(await inViewport(driver, button), true, `${await button.getText()} at ${width}`);
    }
    await tap(await actionNamed(driver, "Make independent"));
    await expectDialog(`Make independent at ${width}`);
    await driver.executeScript("document.getElementById('circuit').focus({ preventScroll: true })");
    await driver.actions().keyDown(Key.CONTROL).sendKeys("a").keyUp(Key.CONTROL).perform();
    await expectReachable(driver, ['[data-action="create-circuit"]']);
    await tap(await find('[data-action="create-circuit"]'));
    assert.match(await expectDialog(`Create circuit at ${width}`), /Inputs.*\bA \(4 bits\).*\bSelect\b(?! \().*Outputs.*Result \(4 bits\)/s);
  }
  await tap(await actionNamed(driver, "Restore inputs"));
  await driver.wait(async () => !/Restore inputs/.test(await pathBar(find)), 3000);
  assert.deepEqual(await namedOutputs(driver), before);
});

test("Firefox keeps × beside other actions for a flip-flop and a linked circuit on a phone", { timeout: 60_000 }, async (t) => {
  const { driver, find, handle, resize } = await openPhoneCpu(t);
  for (const [width, height] of [[390, 844], [360, 740]]) {
    await resize(width, height);
    await selectForBar(driver, await handle("HaltFlag"), "HaltFlag");
    await expectTidyBar(driver, find, `a flip-flop at ${width}`);
    await selectForBar(driver, await handle("ALU"), "ALU");
    assert.equal(await (await find('[data-action="open-saved-circuit"]')).isDisplayed(), true);
    await expectTidyBar(driver, find, `a linked circuit at ${width}`);
  }
});

test("Firefox keeps the 4-bit CPU readable above a tall Signals sheet on a phone", { timeout: 60_000 }, async (t) => {
  const { driver, find, tap, handle, resize } = await openPhoneCpu(t);
  const measure = () => driver.executeScript(`
    const box = (element) => element.getBoundingClientRect();
    const sheet = document.querySelector("#signals");
    const top = Math.max(...[...document.querySelectorAll('[aria-label="Canvas navigation"], [aria-label="Simulation"]')]
      .map((controls) => box(controls).bottom));
    return {
      scrolls: sheet.scrollHeight > sheet.clientHeight,
      hidden: [...document.querySelectorAll("[data-component]")].filter((part) => {
        const { left, right, top: start, bottom } = box(part);
        return start < top || bottom > box(sheet).top || left < 0 || right > innerWidth;
      }).map((part) => part.dataset.component),
    };
  `);
  const shown = async (label) => {
    await settle();
    const { scrolls, hidden } = await measure();
    assert.deepEqual(hidden, [], `${label}: every part is between the controls and the sheet`);
    return { scrolls, zoom: await zoomPercent(find) };
  };

  for (const [width, height] of [[390, 844], [360, 740], [390, 664], [360, 640]]) {
    const at = `at ${width}x${height}`;
    await resize(width, height);
    await tap(await find("#signals-toggle"));
    await tap(await find("#signals-tab-live"));
    const live = await shown(`Live ${at}`);

    await tap(await find("#signals-tab-history"));
    const history = await shown(`History ${at}`);
    await tap(await find('[aria-label="Close Signals"]'));

    await selectForBar(driver, await handle("ALU"), "ALU");
    await tap(await find('#selection-actions [data-action="inspect"]'));
    const inspect = await shown(`Inspect ${at}`);
    await tap(await find('[aria-label="Close Signals"]'));

    for (const [name, { scrolls, zoom }] of Object.entries({ History: history, Inspect: inspect })) {
      assert.ok(scrolls, `${name} ${at} is taller than its sheet`);
      assert.ok(zoom >= 12, `${name} ${at} draws the CPU at ${zoom}%`);
      if (height === 844) assert.ok(live.zoom - zoom <= 5, `${name} ${at} draws the CPU at ${zoom}%, close to Live's ${live.zoom}%`);
    }
  }
});

for (const theme of ["light", "dark"]) {
  test(`Firefox fills the main button with the action color and keeps it readable in ${theme} mode`, { timeout: 45_000 }, async (t) => {
    const { driver, find } = await openEditor(t, { theme, library: true });
    // A pairing code enables Connect. The open library's dock button shows the action color.
    await showWorkspace(driver);
    await (await find("#pairing-code")).sendKeys("code");
    const connect = await find("#workspace-connect");
    const look = () => driver.executeScript(`${contrastScript}
      // Paints a color over the dialog's surface, so any color space or opacity reads back as sRGB.
      const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      const painted = (color) => {
        for (const layer of [getComputedStyle(document.querySelector("#workspace-dialog")).backgroundColor, color]) {
          context.fillStyle = layer;
          context.fillRect(0, 0, 1, 1);
        }
        return "rgb(" + [...context.getImageData(0, 0, 1, 1).data].slice(0, 3).join(", ") + ")";
      };
      const { backgroundColor, color } = getComputedStyle(arguments[0]);
      return {
        fill: painted(backgroundColor),
        action: painted(getComputedStyle(document.querySelector('#dock [data-dock="library"][aria-expanded="true"]')).color),
        contrast: contrast(painted(color), painted(backgroundColor)),
      };
    `, connect);
    await driver.actions().move({ origin: await find("#workspace-title") }).perform();
    await settle();
    const resting = await look();
    assert.equal(resting.fill, resting.action, "the main button is filled with the action color");
    assert.ok(resting.contrast >= 4.5, `its text reads at ${resting.contrast.toFixed(2)}:1`);
    await driver.actions().move({ origin: connect }).perform();
    await settle();
    const hovered = await look();
    assert.notEqual(hovered.fill, resting.fill, "the button answers the pointer");
    assert.ok(hovered.contrast >= 4.5, `its text reads at ${hovered.contrast.toFixed(2)}:1 under the pointer`);
  });
}

test("Firefox names and draws a part the same in the quick picker, the dock and the library", { timeout: 45_000 }, async (t) => {
  const { driver, find, point } = await openEditor(t, { library: true });
  const drawing = `const drawing = (item) => { const svg = item.querySelector("svg"); return svg && svg.getAttribute("viewBox") + svg.innerHTML; };`;
  const library = await driver.executeScript(`${drawing}
    return Object.fromEntries([...document.querySelectorAll('#component-results [role="option"]')]
      .map((item) => [item.textContent.trim(), drawing(item)]));
  `);
  const docked = await driver.executeScript(`${drawing}
    return Object.fromEntries(["INPUT", "OUTPUT"].map((kind) => document.querySelector('#dock [data-dock="' + kind + '"]'))
      .map((item) => [item.textContent.trim(), drawing(item)]));
  `);
  for (const [label, icon] of Object.entries(docked)) assert.equal(icon, library[label], `the dock's ${label}`);

  // Opened near the top left, the picker shares its first rows with the zoom controls.
  await driver.actions().move(await point(40, 120)).doubleClick().perform();
  await driver.wait(until.elementIsVisible(await find("#component-picker")), 2000);
  assert.equal(await pickerOver(driver, "Canvas navigation"), "picker", "the picker opens on top of the zoom controls");
  const picked = await driver.executeScript(`${drawing}
    return [...document.querySelectorAll("#component-picker [data-place]")].map((item) => {
      const key = item.getAttribute("aria-keyshortcuts");
      const text = item.textContent.trim();
      return { kind: item.dataset.place, key, label: key ? text.slice(0, -key.length).trim() : text, icon: drawing(item) };
    });
  `);
  assert.deepEqual(picked.map(({ kind, key }) => [kind, key]), [
    ["INPUT", "I"], ["XOR", "X"], ["AND", "A"], ["OUTPUT", "O"], ["CLOCK", "C"], ["DFF", "D"], ["NOT", "N"], ["OR", "R"],
    ["NAND", "B"], ["NOR", "V"], ["BUS_INPUT", null], ["BUS_OUTPUT", null], ["SPLIT", null], ["JOIN", null], ["LOW", null],
  ], "the picker keeps its order and letter keys");
  // The library has no separate bus input or output: a width makes one from an Input or Output.
  const shared = picked.filter(({ kind }) => !kind.startsWith("BUS_"));
  assert.deepEqual(shared.map(({ label }) => label).sort(), Object.keys(library).sort());
  assert.deepEqual(shared.filter(({ label, icon }) => icon !== library[label]).map(({ label }) => label), [],
    "every part is drawn as the library draws it");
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
