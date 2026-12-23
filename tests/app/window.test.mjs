import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { By, until } from "selenium-webdriver";
import { drawnCircuit, namedOutputs, selectedParts, showSignals } from "../browser/helpers.mjs";
import { BACKSPACE, bringToFront, forgetTheTestApp, halfAdder, openApp, press, pressCommand, RETURN, withRealKeys } from "./helpers.mjs";

const twoHalfAdders = [...halfAdder, ...halfAdder.map((id) => `${id}2`)];

beforeEach(forgetTheTestApp);
after(forgetTheTestApp);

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
  const { driver, openHalfAdder, deletePart, quit } = await openApp(t);
  await openHalfAdder();
  const rest = await deletePart("XOR");
  const drawn = await drawnCircuit(driver);
  await quit();

  const again = await openApp(t);
  await again.expectParts(rest, "the draft is back");
  assert.deepEqual(await drawnCircuit(again.driver), drawn);
});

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
