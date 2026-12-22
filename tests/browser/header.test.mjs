import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { By, Key, until } from "selenium-webdriver";
import { startCompanion } from "../companion-process.mjs";
import {
  openFirefox, servePages, openEditor, TITLE_MENU, openCircuitMenu, showWorkspace, expectIdentity, showSignals,
  openPhoneEditor, smallTouchTargets, openSharedEditor, expectReachable,
} from "./helpers.mjs";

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
  assert.equal((await (await find("#signals")).getRect()).width, 246, "Signals is as wide as the library");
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
