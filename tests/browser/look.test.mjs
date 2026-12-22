import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cp, readFile } from "node:fs/promises";
import { test } from "node:test";
import { By, Key } from "selenium-webdriver";
import { measureDensePlayback, measureEditing } from "./dense-measurement.mjs";
import {
  openEditor, showWorkspace, wireElement, focusWire, showSignals, openPhoneEditor, openSharedEditor, generateDenseSheet,
  writeDenseWorkspace, zoomPercent, settle, contrastScript,
} from "./helpers.mjs";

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
  const expected = JSON.parse(await readFile(new URL("half-adder-drawn-pins.json", import.meta.url), "utf8"));
  assert.deepEqual(drawn, expected);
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
