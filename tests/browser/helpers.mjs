import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { Builder, By, Key, until } from "selenium-webdriver";
import { Pointer } from "selenium-webdriver/lib/input.js";
import firefox from "selenium-webdriver/firefox.js";
import { launchCompanion } from "../companion-process.mjs";

export const site = new URL("../../dist/site/", import.meta.url);
const prefix = "/flipflop/";

export async function openFirefox(t, { theme, browserZoom = false, largeSheet = false } = {}) {
  const options = new firefox.Options();
  if (!process.env.FIREFOX_HEADED) options.addArguments("-headless");
  if (process.env.FIREFOX_BINARY) options.setBinary(process.env.FIREFOX_BINARY);
  if (theme) options.setPreference("layout.css.prefers-color-scheme.content-override", theme === "dark" ? 0 : 1);
  const builder = new Builder().forBrowser("firefox").setFirefoxOptions(options);
  if (browserZoom) builder.setFirefoxService(new firefox.ServiceBuilder().addArguments("--allow-system-access"));
  const driver = await builder.build();
  t.after(() => driver.quit());
  await driver.manage().window().setRect(largeSheet ? { width: 1440, height: 1000 } : { width: 1240, height: 900 });
  return driver;
}

export async function servePages(t, { editorScript } = {}) {
  const pages = new Map(await Promise.all(["index.html", "editor.html"].map(async (name) => [
    prefix + name,
    await readFile(new URL(name, site), "utf8"),
  ])));
  if (editorScript) {
    const path = `${prefix}editor.html`;
    pages.set(path, pages.get(path).replace("<head>", `<head><script>${editorScript}</script>`));
  }
  pages.set(prefix, pages.get(`${prefix}index.html`));
  const downloads = new Set(["flipflop.tgz", "flipflop.mcpb"]);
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

export async function openEditor(t, { theme, fromSetupPage = false, browserZoom = false, example = false, largeSheet = false, library = false, editorScript } = {}) {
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

export async function openLibraryBeside(driver) {
  const canvas = await driver.findElement(By.id("canvas-scroll"));
  const wide = (await canvas.getRect()).width;
  await driver.findElement(By.css('#dock [data-dock="library"]')).click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.css('aside[aria-label="Library"]'))), 2000);
  await driver.wait(async () => (await canvas.getRect()).width < wide, 2000, "the library takes room from the canvas");
}

export async function openSavedLibrary(driver) {
  const library = await driver.findElement(By.css('#dock [data-dock="library"]'));
  if (await library.getAttribute("aria-expanded") !== "true") await library.click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.id("library-tab-saved"))), 2000);
  await driver.findElement(By.id("library-tab-saved")).click();
}
export const reloadSavedLibrary = (driver) =>
  driver.findElement(By.xpath('//div[@id="library-saved"]//button[normalize-space(.)="Reload"]')).click();
export async function inSavedLibrary(driver, action) {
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
export const circuitOpened = (driver, name) => driver.wait(() => driver.executeScript(`
  return !document.querySelector("main").inert && document.querySelector("header h1").textContent === arguments[0];
`, name), 5000, `${name} opens`);
export function openSaved(driver, id) {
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

export const TITLE_MENU = 'header button[aria-controls="circuit-menu"]';

export async function openCircuitMenu(driver) {
  const menu = await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000);
  if (await menu.getAttribute("aria-expanded") !== "true") await menu.click();
}
export function workspaceButton(driver, label) {
  return driver.wait(until.elementLocated(By.xpath(`//dialog[@id="workspace-dialog"]//button[normalize-space(.)="${label}"]`)), 5000);
}
export async function showWorkspace(driver) {
  await openCircuitMenu(driver);
  await driver.findElement(By.id("workspace-toggle")).click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.id("workspace-dialog"))), 5000);
}

export async function expectIdentity(find, name, status) {
  assert.equal(await (await find(TITLE_MENU)).getAttribute("aria-label"), name);
  assert.equal(await (await find("header h1")).getAttribute("textContent"), name);
  assert.equal(await (await find('header [role="status"]')).getAttribute("textContent"), status);
}

export const pin = (id, name) => `[data-component="${id}"] [data-pin="${name}"]`;
export const wireElement = (id, input) => `[data-wire-to="${id}.${input}"]`;
export const focusWire = (driver, wire) => driver.executeScript("arguments[0].focus({ preventScroll: true })", wire);
export const simulationControls = async (findAll) => Promise.all((await findAll('[role="group"][aria-label="Simulation"] button:not([title="Open signal history"])'))
  .map((control) => control.getAccessibleName()));
export const namedOutputs = (driver) => driver.executeScript(`
  return Object.fromEntries([...document.querySelectorAll('#signal-outputs > div')].map((row) => [
    row.querySelector('dt').textContent, row.querySelector('.signal-value').textContent,
  ]));
`);
export const expectName = (driver, element, name, message) =>
  driver.wait(async () => await element.getAccessibleName() === name, 2000, message ?? `accessible name ${name}`);
export async function showSignals(driver) {
  const toggle = await driver.findElement(By.id("signals-toggle"));
  if (await toggle.getAttribute("aria-pressed") !== "true") await toggle.click();
  await driver.wait(until.elementIsVisible(await driver.findElement(By.id("signals"))), 2000, "Signals opens");
}

export const pickerOver = (driver, controls) => driver.executeScript(`
  const picker = document.getElementById("component-picker");
  const [a, b] = [picker, document.querySelector('[role="group"][aria-label="' + arguments[0] + '"]')]
    .map((element) => element.getBoundingClientRect());
  const [left, right] = [Math.max(a.left, b.left), Math.min(a.right, b.right)];
  const [top, bottom] = [Math.max(a.top, b.top), Math.min(a.bottom, b.bottom)];
  if (left >= right || top >= bottom) return "no overlap";
  const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
  return picker.contains(hit) ? "picker" : hit.closest("button")?.getAttribute("aria-label") ?? hit.outerHTML;
`, controls);

export async function openPhoneEditor(t, { theme, example = true } = {}) {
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
  const tap = async (target) => {
    if (!("x" in target)) await driver.executeScript("arguments[0].scrollIntoView({ block: 'nearest' })", target);
    const point = "x" in target ? target : await centerOf(target);
    await driver.actions().insert(finger, finger.move(at(point)), finger.press(), finger.release()).perform();
  };
  const swipe = (from, to) => driver.actions()
    .insert(finger, finger.move(at(from)), finger.press(), finger.move({ ...at(to), duration: 250 }), finger.release()).perform();
  const holdAndDrag = (from, to) => driver.actions()
    .insert(finger, finger.move(at(from)), finger.press(), { type: "pause", duration: 700 }, finger.move({ ...at(to), duration: 300 }),
      finger.release()).perform();
  const twoFingers = ([fingerFrom, fingerTo], [thumbFrom, thumbTo]) => driver.actions()
    .insert(finger, finger.move(at(fingerFrom)), finger.press(), finger.move({ ...at(fingerTo), duration: 300 }), finger.release())
    .insert(thumb, thumb.move(at(thumbFrom)), thumb.press(), thumb.move({ ...at(thumbTo), duration: 300 }), thumb.release())
    .perform();
  const handle = (id) => find(`[data-component="${id}"] .component-handle`);
  const value = async (id) => (await find(`[data-component="${id}"] .node-value`)).getText();
  const zoom = async () => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText(), 10);
  const canUndo = async () => (await find('button[title^="Undo"]')).isEnabled();
  async function resize(width, height) {
    await driver.switchTo().defaultContent();
    await driver.executeScript("Object.assign(arguments[0], { width: arguments[1], height: arguments[2] })", frame, width, height);
    await driver.switchTo().frame(frame);
    await driver.wait(() => driver.executeScript("return innerWidth === arguments[0] && innerHeight === arguments[1]", width, height), 2000);
  }
  return { driver, frame, find, findAll, centerOf, distance, tap, swipe, holdAndDrag, twoFingers, resize, handle, value, zoom, canUndo };
}

export const smallTouchTargets = (driver, selector) => driver.executeScript(`
  return [...document.querySelectorAll(arguments[0])].filter((control) => control.getClientRects().length)
    .map((control) => {
      const { width, height } = control.getBoundingClientRect();
      return [control.getAttribute("aria-label") || control.textContent.trim(), Math.round(width), Math.round(height)];
    })
    .filter(([, width, height]) => Math.min(width, height) < 44);
`, selector);

export const inViewport = (driver, element) => driver.executeScript(`
  const { left, right, top, bottom, width } = arguments[0].getBoundingClientRect();
  return width > 0 && left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
`, element);

export const counterCounts = ["101", "001", "110", "010", "111", "011", "100", "000"];

export async function wireCounter({ click, drawWire }) {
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

export function counterReader({ driver, value }) {
  const readCount = async () => (await Promise.all(["clock", "high", "low"].map(value))).join("");
  const expectCount = (signals, message = `clock and count should be ${signals}`) =>
    driver.wait(async () => await readCount() === signals, 5000, message);
  return { readCount, expectCount };
}

export async function openSharedEditor(t, sourceWorkspace, options) {
  const workspace = await mkdtemp(join(tmpdir(), "flipflop-workspace-firefox-"));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  if (sourceWorkspace) await cp(sourceWorkspace, workspace, { recursive: true });
  const { code, stop: stopCompanion } = await launchCompanion(t, workspace);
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
  const client = new Client({ name: "flipflop-workspace-firefox", version: "1.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [fileURLToPath(new URL("../../dist/stdio.mjs", import.meta.url))], cwd: tmpdir(),
    env: { FLIPFLOP_PAIRING_CODE: code },
  }));
  await connect();
  return { ...editor, workspace, code, stopCompanion, client, connect, save, reopen, readCircuit, placeSaved, wire, disconnect, setValue };
}

export async function expectRestartNotice({ driver, find }) {
  const hint = await find("#canvas-hint");
  await driver.wait(until.elementTextIs(hint, "A saved circuit changed, so stored bits went back to their starting values."), 5000);
  assert.equal(await hint.isDisplayed(), true);
  const { x, y, width, height } = await hint.getRect();
  const canvas = await (await find("#canvas-scroll")).getRect();
  assert.ok(width > 100 && height > 20, `the notice has a readable size: ${width} by ${height}`);
  assert.ok(x >= canvas.x && y >= canvas.y && x + width <= canvas.x + canvas.width && y + height <= canvas.y + canvas.height,
    "the notice is inside the canvas");
  assert.equal(await driver.executeScript(`
    const hint = arguments[0];
    const { x, y, width, height } = hint.getBoundingClientRect();
    hint.style.pointerEvents = "auto";
    const onTop = [0.05, 0.5, 0.95].every((across) => [0.2, 0.8].every((down) =>
      document.elementFromPoint(x + width * across, y + height * down) === hint));
    hint.style.pointerEvents = "";
    return onTop;
  `, hint), true, "nothing covers the notice");
}

export function circuitNavigation({ driver, find, click, type, centerOf }) {
  const handle = (id) => find(`[data-component="${id}"] .component-handle`);
  const zoom = async () => (await find('[aria-label="Reset zoom to 100%"]')).getText();
  const viewOf = async (id) => ({ zoom: await zoom(), ...await centerOf(await handle(id)) });
  const expectView = async (id, expected, message) => {
    const actual = await viewOf(id);
    assert.equal(actual.zoom, expected.zoom, `${message}: zoom`);
    assert.ok(Math.hypot(actual.x - expected.x, actual.y - expected.y) < 2, `${message}: ${JSON.stringify({ actual, expected })}`);
  };
  const clearance = async (id) => (await centerOf(await handle(id))).x - (await (await find("#canvas-scroll")).getRect()).x;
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

export const actionNamed = (driver, name) =>
  driver.findElement(By.xpath(`//button[normalize-space(.)="${name}" or @aria-label="${name}"]`));

export const pathBar = async (find) => (await find("#subcircuit-navigation")).getText();

export function generateDenseSheet() {
  const generator = fileURLToPath(new URL("../dense-sheet.mjs", import.meta.url));
  return JSON.parse(execFileSync(process.execPath, [generator], { encoding: "utf8" }));
}

export async function writeDenseWorkspace(t, circuits) {
  const directory = await mkdtemp(join(tmpdir(), "flipflop-dense-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, circuit] of Object.entries(circuits)) {
    await writeFile(join(directory, `${name}.json`), JSON.stringify(circuit));
  }
  return directory;
}

export const selectedParts = (driver) => driver.executeScript(`
  return [...document.querySelectorAll('.component-handle[aria-pressed="true"]')].map((handle) => handle.closest('[data-component]').dataset.component);
`);
export const drawnParts = (driver) => driver.executeScript("return [...document.querySelectorAll('.editor-symbols > [data-component]')].map((group) => group.dataset.component)");

export const shiftClick = (driver, element, offset = {}) =>
  driver.actions().keyDown(Key.SHIFT).move({ origin: element, ...offset }).click().keyUp(Key.SHIFT).perform();
export const emptyAt = (driver, { x, y }) => driver.executeScript("return document.elementFromPoint(arguments[0], arguments[1]).id === 'circuit'", x, y);

export const alongWire = (driver, selector, fraction = 0.5) => driver.executeScript(`
  const group = document.querySelector(arguments[0]);
  const line = group.querySelector(".wire-line");
  const { x, y } = line.getPointAtLength(line.getTotalLength() * arguments[1]);
  const at = new DOMPoint(x, y).matrixTransform(line.getScreenCTM());
  const point = { x: Math.round(at.x), y: Math.round(at.y) };
  return { ...point, hits: document.elementFromPoint(point.x, point.y)?.closest("[data-wire-to]") === group };
`, selector, fraction);
export const wireLabel = async (driver, find, id, input) =>
  driver.executeScript("return arguments[0].querySelector('title').textContent.split(', signal')[0]", await find(wireElement(id, input)));

export async function circuitAction(driver, label) {
  await openCircuitMenu(driver);
  await driver.findElement(By.xpath(`//div[@id="circuit-menu"]//*[self::button or self::a][starts-with(normalize-space(.), "${label}")]`)).click();
}

export const expectFocusOn = (driver, id, message) =>
  driver.wait(() => driver.executeScript("return document.activeElement.id === arguments[0]", id), 5000, message);
export const expectNameFocus = (driver, message) => expectFocusOn(driver, "circuit-name", message);
export async function expectReportUnder(driver, field, pattern) {
  const report = await driver.wait(until.elementLocated(By.css("#workspace-dialog :is(#workspace-error, #workspace-status)")), 5000);
  await driver.wait(until.elementTextMatches(report, pattern), 5000);
  const [above, below] = [await (await driver.findElement(By.css(field))).getRect(), await report.getRect()];
  const gap = below.y - above.y - above.height;
  assert.ok(gap >= 0 && gap <= 16, `"${await report.getText()}" stands ${gap} px below ${field}`);
}
export async function expectFocusInDrawing(driver, selected = "#circuit") {
  const focused = () => driver.executeScript(`
    const { activeElement } = document;
    return document.querySelector(arguments[0])?.contains(activeElement) || activeElement.cloneNode().outerHTML;
  `, selected);
  await driver.wait(async () => await focused() === true, 3000).catch(() => undefined);
  assert.equal(await focused(), true, `focus returns to ${selected}`);
}

export async function reloadEditor(driver) {
  await driver.navigate().refresh();
  await driver.wait(until.elementLocated(By.css(TITLE_MENU)), 5000, "the editor starts after a reload");
}
export const placeOf = async (find, id) => (await find(`[data-component="${id}"]`)).getAttribute("transform");
export async function nudge({ driver, find }, id, key = Key.ARROW_DOWN) {
  const before = await placeOf(find, id);
  await driver.executeScript("arguments[0].focus({ preventScroll: true })", await find(`[data-component="${id}"] .component-handle`));
  await driver.actions().sendKeys(Key.ENTER, key).perform();
  await driver.wait(async () => await placeOf(find, id) !== before, 2000, `${id} moves`);
  return placeOf(find, id);
}
export const undoEdit = (driver) => driver.findElement(By.css('header button[aria-label="Undo"]')).click();

export const drawnWires = (driver) => driver.executeScript(
  "return [...document.querySelectorAll('[data-wire-to] title')].map((title) => title.textContent.split(', signal')[0]).sort()");
export const highlightedWires = (driver) => driver.executeScript(`
  return [...document.querySelectorAll("[data-wire-to]")].flatMap((wire) => {
    const halo = wire.querySelector(".wire-halo");
    const { visibility, stroke } = getComputedStyle(halo);
    return halo.getAnimations().map(({ effect }) => ({
      wire: wire.dataset.wireTo, visibility, duration: effect.getTiming().duration, color: stroke.match(/[\\d.]+/g).map(Number),
    }));
  });
`);
export const newerVersionNotice = (driver) => driver.executeScript(`
  return [...document.querySelectorAll('[role="status"]')].find(({ textContent }) => /newer version/.test(textContent))?.textContent ?? "";
`);
export const expectNewerVersion = (driver, name) => driver.wait(async () => await newerVersionNotice(driver) ===
  `There is a newer version of ${name} in the folder. Your unsaved changes are kept.`, 5000, "the notice offers the newer version");
export const drawnCircuit = async (driver) => ({
  parts: await driver.executeScript(`
    return Object.fromEntries([...document.querySelectorAll("[data-component]")].map((part) => [part.dataset.component, part.getAttribute("transform")]));
  `),
  wires: await drawnWires(driver),
});

export async function closeWorkspace(driver) {
  const dialog = await driver.findElement(By.id("workspace-dialog"));
  if (!await dialog.isDisplayed()) return;
  const close = await driver.findElement(By.id("workspace-close"));
  await driver.wait(until.elementIsEnabled(close), 5000);
  await close.click();
  await driver.wait(until.elementIsNotVisible(dialog), 3000);
}
export async function listedDrafts(driver) {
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
export async function openListedDraft(driver, name) {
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
export async function expectRowStatus(driver, expected) {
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

export const discardIsOpen = (driver) => driver.executeScript("return document.querySelector('#discard-dialog[open]') !== null");
export async function answerDiscard(driver, answer) {
  await driver.wait(() => discardIsOpen(driver), 3000, "discarding asks first");
  const dialog = await driver.findElement(By.id("discard-dialog"));
  const labels = await Promise.all((await dialog.findElements(By.css("button"))).map((button) => button.getText()));
  assert.deepEqual([...labels].sort(), ["Discard draft", "Keep draft"]);
  const question = await dialog.getText();
  await dialog.findElement(By.xpath(`.//button[normalize-space(.)="${answer}"]`)).click();
  await driver.wait(async () => !await discardIsOpen(driver), 3000, `${answer} closes the question`);
  return question;
}

export function discardListed(driver, name, answer = "Discard draft") {
  return inSavedLibrary(driver, async () => {
    await driver.findElement(By.css(`#library-saved button[title="Discard the draft of ${name}"]`)).click();
    return answerDiscard(driver, answer);
  });
}

export function smallCircuit(name) {
  return {
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: {
      components: [{ id: `${name}In`, type: "INPUT", initial: 0 }, { id: `${name}Spare`, type: "INPUT", initial: 0 }, { id: `${name}Out`, type: "OUTPUT" }],
      wires: [{ from: { component: `${name}In`, pin: "out" }, to: { component: `${name}Out`, pin: "in" } }],
    },
    positions: { [`${name}In`]: { x: 120, y: 120 }, [`${name}Spare`]: { x: 120, y: 240 }, [`${name}Out`]: { x: 360, y: 120 } },
  };
}
export function savedFlipFlop(gate = "XOR") {
  const components = [
    { id: "T", type: "INPUT", initial: 1 }, { id: "Clock", type: "CLOCK" }, { id: "Flip", type: gate },
    { id: "Bit", type: "DFF", initial: 0 }, { id: "Q", type: "OUTPUT" },
  ];
  const wires = [["T", "out", "Flip", "a"], ["Bit", "q", "Flip", "b"], ["Flip", "out", "Bit", "d"], ["Clock", "out", "Bit", "clk"], ["Bit", "q", "Q", "in"]];
  return {
    version: 1, id: randomUUID(), revision: randomUUID(),
    netlist: { components, wires: wires.map(([source, output, target, input]) => ({
      from: { component: source, pin: output }, to: { component: target, pin: input },
    })) },
    positions: { T: { x: 48, y: 96 }, Clock: { x: 48, y: 240 }, Flip: { x: 216, y: 105 }, Bit: { x: 384, y: 114 }, Q: { x: 552, y: 114 } },
  };
}
export async function openTwoCircuits(t) {
  const [first, second] = [smallCircuit("first"), smallCircuit("second")];
  const directory = await writeDenseWorkspace(t, { first, second });
  return { ...await openSharedEditor(t, directory, { library: false }), first, second };
}
export const pointIn = (transform) => {
  const [x, y] = transform.match(/-?\d+(?:\.\d+)?/g).map(Number);
  return { x, y };
};

export async function showSavedPins(driver) {
  const summary = await driver.wait(until.elementLocated(By.css('#library-saved details summary')), 3000);
  const text = await summary.getText();
  await summary.click();
  await driver.wait(until.elementLocated(By.css('#library-saved details[open] [aria-label="Saved circuit pins"]')), 3000);
  return text;
}

export async function pressSave({ driver, find, click }) {
  await click('header button[aria-label="Save circuit"]');
  const dialog = await find("#workspace-dialog");
  await driver.wait(async () => await dialog.isDisplayed()
    || await (await find('header [role="status"]')).getAttribute("textContent") === "Saved", 5000, "Save finishes or asks")
    .catch(async ({ message }) => assert.fail(`${message}\nThe window shows:\n${await driver.executeScript("return document.body.innerText")}`));
  return await dialog.isDisplayed() ? dialog.getText() : "";
}

export async function expectReachable(driver, selectors) {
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

export const zoomPercent = async (find) => parseInt(await (await find('[aria-label="Reset zoom to 100%"]')).getText(), 10);
export const partsOutsideCanvas = (driver) => driver.executeScript(`
  const area = document.querySelector("#canvas-scroll").getBoundingClientRect();
  return [...document.querySelectorAll("[data-component]")].filter((part) => {
    const { left, right, top, bottom } = part.getBoundingClientRect();
    return left < area.left || right > area.right || top < area.top || bottom > area.bottom;
  }).map((part) => part.dataset.component);
`);

export const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

export function pinTargets(driver) {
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
  const click = (point) => driver.actions().move(at(point)).press().release().perform();
  const cancel = async () => {
    await driver.actions().sendKeys(Key.ESCAPE).perform();
    await driver.wait(async () => await pressedPin() === null, 2000, "Escape puts the pending wire away");
  };
  return { dotCenter, pressedPin, click, cancel };
}

export const PIN_TARGET_REACH = 9;

export const contrastScript = `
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

export async function selectForBar(driver, element, name) {
  await focusWire(driver, element);
  await driver.actions().sendKeys(Key.ENTER).perform();
  await driver.wait(() => driver.executeScript(`
    return document.querySelector("#selection-actions")?.textContent.includes(arguments[0]);
  `, name), 2000, `${name}'s bar shows`);
}
