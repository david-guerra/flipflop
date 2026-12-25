import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { Builder, By, Capabilities, until } from "selenium-webdriver";
import { connectAgent } from "../agent-cases.mjs";
import { drawnParts } from "../browser/helpers.mjs";

export const program = fileURLToPath(new URL("../../target/debug/bundle/macos/Flipflop.app/Contents/MacOS/flipflop", import.meta.url));
const testApp = "io.github.david-guerra.flipflop.test";
const drafts = join(homedir(), "Library/WebKit", testApp);
const settingsIn = (home) => join(home, "Library/Application Support", testApp);

export async function forgetTheTestApp() {
  for (const folder of [drafts, settingsIn(homedir())]) await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

export async function rememberFolder(folder, home = homedir()) {
  await mkdir(settingsIn(home), { recursive: true });
  await writeFile(join(settingsIn(home), "folder"), folder);
}
export const rememberedFolder = () => readFile(join(settingsIn(homedir()), "folder"), "utf8");

export const connectToApp = (t, { home = homedir(), folder } = {}) =>
  connectAgent(t, program, ["mcp", ...(folder ? [folder] : [])], { HOME: home });

async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

export async function openApp(t) {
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
  const find = (selector) => driver.findElement(By.css(selector));
  const click = async (selector) => (await find(selector)).click();
  const expectParts = (parts, message) =>
    driver.wait(async () => (await drawnParts(driver)).join() === parts.join(), 5000, message);
  const openHalfAdder = async () => {
    await click("#try-half-adder");
    await expectParts(halfAdder, "the half adder opens");
  };
  const deletePart = async (id) => {
    const rest = (await drawnParts(driver)).filter((part) => part !== id);
    await driver.executeScript(`
      document.querySelector('[data-component="' + arguments[0] + '"] .component-handle')
        .dispatchEvent(new MouseEvent("click", { bubbles: true }));
    `, id);
    await click('#selection-actions [data-action="delete"]');
    await expectParts(rest, `${id} is deleted`);
    return rest;
  };
  const quit = async () => {
    await driver.close();
    await closed;
  };
  return { app, closed, driver, find, click, expectParts, openHalfAdder, deletePart, quit };
}

export const whileVisible = ({ driver }, following) => following.catch(async (error) => {
  assert.equal(await driver.executeScript("return document.hidden"), false, "the app's window is hidden, so it waits: is the display off?");
  throw error;
});

export const halfAdder = ["A", "B", "XOR", "AND", "Sum", "Carry"];

export const withRealKeys = { timeout: 90_000, skip: process.env.CI ? false : "real keys would go into this Mac's session and clipboard" };
const tellSystemEvents = (request) => execFileSync("osascript", ["-e", `tell application "System Events" ${request}`], { encoding: "utf8" }).trim();
export const press = (keys) => tellSystemEvents(`to ${keys}`);
export const pressCommand = (letter) => press(`keystroke "${letter}" using command down`);
export const RETURN = "key code 36";
export const BACKSPACE = "key code 51";
const processOf = ({ pid }) => `(first process whose unix id is ${pid})`;

export async function bringToFront({ app, driver }) {
  press(`set frontmost of ${processOf(app)} to true`);
  await driver.wait(() => driver.executeScript("return document.hasFocus()"), 5000, "the app comes to the front");
}

export const isOnScreen = ({ app }, element) => tellSystemEvents(`to exists ${element} of ${processOf(app)}`) === "true";
