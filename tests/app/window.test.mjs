import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Builder, By, Capabilities, until } from "selenium-webdriver";
import { drawnCircuit, drawnParts, namedOutputs, selectedParts, showSignals } from "../browser/helpers.mjs";

const program = fileURLToPath(new URL("../../target/debug/bundle/macos/Flipflop.app/Contents/MacOS/flipflop", import.meta.url));
const storageOfTheTestApp = join(homedir(), "Library/WebKit/io.github.david-guerra.flipflop.test");
const halfAdder = ["A", "B", "XOR", "AND", "Sum", "Carry"];
const twoHalfAdders = [...halfAdder, ...halfAdder.map((id) => `${id}2`)];

beforeEach(() => rm(storageOfTheTestApp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

async function openApp(t) {
  const port = await freePort();
  const app = spawn(program, { env: { ...process.env, TAURI_WEBDRIVER_PORT: String(port) }, stdio: "ignore" });
  const closed = once(app, "close");
  t.after(async () => {
    app.kill("SIGKILL");
    await closed;
  });
  const answers = () => fetch(`http://127.0.0.1:${port}/status`).then(({ ok }) => ok, () => false);
  for (let tries = 0; !await answers(); tries += 1) {
    assert.ok(tries < 300 && app.exitCode === null, "the app did not start");
    await sleep(100);
  }
  const driver = await new Builder().usingServer(`http://127.0.0.1:${port}`)
    .withCapabilities(new Capabilities({ browserName: "webkit" })).build();
  await driver.wait(until.elementLocated(By.id("circuit")), 10_000, "the app shows the editor");
  const click = async (selector) => (await driver.findElement(By.css(selector))).click();
  const expectParts = (parts, message) =>
    driver.wait(async () => (await drawnParts(driver)).join() === parts.join(), 5000, message);
  const openHalfAdder = async () => {
    await click("#try-half-adder");
    await expectParts(halfAdder, "the half adder opens");
  };
  return { app, closed, driver, click, expectParts, openHalfAdder };
}

test("the app opens the half adder and simulates it", { timeout: 60_000 }, async (t) => {
  const { driver, click, openHalfAdder } = await openApp(t);
  const expectOutputs = (Sum, Carry) => driver.wait(async () => {
    const outputs = await namedOutputs(driver);
    return outputs.Sum === Sum && outputs.Carry === Carry;
  }, 5000, `Sum is ${Sum} and Carry is ${Carry}`);
  await openHalfAdder();
  await showSignals(driver);
  await expectOutputs("0", "0");
  await click('#signal-inputs [aria-label="Toggle input A"]');
  await expectOutputs("1", "0");
  await click('#signal-inputs [aria-label="Toggle input B"]');
  await expectOutputs("0", "1");
});

test("an unsaved draft is back after the app was closed and started again", { timeout: 60_000 }, async (t) => {
  const { closed, driver, click, expectParts, openHalfAdder } = await openApp(t);
  await openHalfAdder();
  await driver.executeScript(`
    document.querySelector('[data-component="XOR"] .component-handle').dispatchEvent(new MouseEvent("click", { bubbles: true }));
  `);
  await click('#selection-actions [data-action="delete"]');
  const rest = halfAdder.filter((id) => id !== "XOR");
  await expectParts(rest, "XOR is deleted");
  const drawn = await drawnCircuit(driver);
  await driver.close();
  await closed;

  const again = await openApp(t);
  await again.expectParts(rest, "the draft is back");
  assert.deepEqual(await drawnCircuit(again.driver), drawn);
});

const withRealKeys = { timeout: 90_000, skip: process.env.CI ? false : "real keys would go into this Mac's session and clipboard" };
const press = (keys) => execFileSync("osascript", ["-e", `tell application "System Events" to ${keys}`]);
const pressCommand = (letter) => press(`keystroke "${letter}" using command down`);
const RETURN = "key code 36";
const BACKSPACE = "key code 51";

async function bringToFront({ app, driver }) {
  press(`set frontmost of (first process whose unix id is ${app.pid}) to true`);
  await driver.wait(() => driver.executeScript("return document.hasFocus()"), 5000, "the app comes to the front");
}

test("real keys copy, paste and undo on the canvas, and the draft is back after ⌘Q", withRealKeys, async (t) => {
  const editor = await openApp(t);
  const { closed, driver, expectParts, openHalfAdder } = editor;
  const paste = async () => {
    pressCommand("v");
    await driver.wait(until.elementLocated(By.css(".placement-preview")), 5000, "⌘V offers the copy");
    press(RETURN);
    await expectParts(twoHalfAdders, "Return places the copy");
  };
  await openHalfAdder();
  await bringToFront(editor);
  pressCommand("a");
  await driver.wait(async () => (await selectedParts(driver)).length === halfAdder.length, 5000, "⌘A selects every part");
  pressCommand("c");
  await paste();
  pressCommand("z");
  await expectParts(halfAdder, "⌘Z takes the copy back");
  await paste();
  pressCommand("q");
  await closed;

  const again = await openApp(t);
  await again.expectParts(twoHalfAdders, "the draft is back");
});

test("real keys select, copy and paste text in a field", withRealKeys, async (t) => {
  const editor = await openApp(t);
  const { driver, click } = editor;
  await click('#dock [data-dock="library"]');
  const field = await driver.findElement(By.css('[aria-label="Find a component"]'));
  const expectText = (text, message) =>
    driver.wait(async () => await driver.executeScript("return arguments[0].value", field) === text, 5000, message);
  await bringToFront(editor);
  await field.click();
  press('keystroke "xor"');
  await expectText("xor", "the field takes typed text");
  pressCommand("a");
  pressCommand("c");
  press(BACKSPACE);
  await expectText("", "⌘A selects all of it");
  pressCommand("v");
  await expectText("xor", "⌘V pastes what ⌘C copied");
});
