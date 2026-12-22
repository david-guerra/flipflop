import assert from "node:assert/strict";
import { Key } from "selenium-webdriver";
import firefox from "selenium-webdriver/firefox.js";

export async function measureDensePlayback(t, { driver, click, type, value, reopen }, sheet, workload) {
  const windowSize = { width: 1240, height: 900 };
  await reopen(workload.id);
  async function inBrowserChrome(work) {
    await driver.setContext(firefox.Context.CHROME);
    try {
      return await work();
    } finally {
      await driver.setContext(firefox.Context.CONTENT);
    }
  }
  await inBrowserChrome(() => driver.executeScript(
    "window.browsingContext.topChromeWindow.gBrowser.selectedBrowser.browsingContext.fullZoom = 0.5;",
  ));
  const firefoxVersion = (await driver.getCapabilities()).get("browserVersion");

  // The editor pads the sheet for panning. Compare the same circuit origin at 100% editor zoom.
  const showOrigin = `
    const scroller = document.querySelector('#canvas-scroll');
    const origin = new DOMPoint(0, 0).matrixTransform(document.querySelector('#circuit').getScreenCTM());
    const rect = scroller.getBoundingClientRect();
    scroller.scrollBy(origin.x - rect.left, origin.y - rect.top);
  `;

  async function reportViewport(netlist) {
    await driver.manage().window().setRect(windowSize);
    const viewport = await driver.executeScript(`
      document.querySelector('[aria-label="Reset zoom to 100%"]')?.click();
      ${showOrigin}
      const canvas = scroller.getBoundingClientRect();
      const visible = [...document.querySelectorAll('[data-component] .component-handle')].filter((handle) => {
        const { left, right, top, bottom } = handle.getBoundingClientRect();
        return left >= canvas.left && right <= canvas.right && top >= canvas.top && bottom <= canvas.bottom;
      }).length;
      return { width: innerWidth, height: innerHeight, canvasWidth: canvas.width, canvasHeight: canvas.height, visible,
        devicePixelRatio, outerWidth, outerHeight };
    `);
    assert.ok(viewport.visible > 0, "the canvas should show part of the sheet");
    t.diagnostic(JSON.stringify({ firefoxVersion, viewport, components: netlist.components.length, wires: netlist.wires.length }));
  }

  async function activationLatency(source, event, selector, text) {
    await driver.executeScript(`
      const [source, event, selector, text] = arguments;
      // The label a person reads and hears, without icons or shortcut hints.
      const label = (element) => element && [...element.childNodes]
        .filter((node) => node.nodeType !== Node.ELEMENT_NODE || node.getAttribute("aria-hidden") !== "true")
        .map((node) => node.textContent).join("").trim();
      window.activationLatency = new Promise((resolve) => {
        const aborter = new AbortController();
        let activated = false;
        let frame;
        const timeout = setTimeout(() => {
          aborter.abort();
          cancelAnimationFrame(frame);
          resolve({
            activated,
            text: label(document.querySelector(selector)),
            wiring: document.querySelector('#circuit').hasAttribute('data-wiring'),
            status: document.querySelector('#status').textContent.trim(),
          });
        }, 3000);
        document.addEventListener(event, (activation) => {
          if (!activation.target.closest(source)) return;
          activated = true;
          aborter.abort();
          function waitForFeedback() {
            const target = document.querySelector(selector);
            if (!target || (text && label(target) !== text)) {
              frame = requestAnimationFrame(waitForFeedback);
              return;
            }
            frame = requestAnimationFrame(() => {
              clearTimeout(timeout);
              resolve(performance.now() - activation.timeStamp);
            });
          }
          frame = requestAnimationFrame(waitForFeedback);
        }, { capture: true, signal: aborter.signal });
      });
    `, source, event, selector, text ?? null);
    if (event === "pointerdown") {
      const { x, y } = await driver.executeScript(`
        ${showOrigin}
        const { left, top, width, height } = document.querySelector(arguments[0]).getBoundingClientRect();
        return { x: Math.round(left + width / 2), y: Math.round(top + height / 2) };
      `, source);
      await driver.actions().move({ x, y }).press().perform();
    } else {
      await click(source);
    }
    const latency = await driver.executeAsyncScript("window.activationLatency.then(arguments[0]);");
    if (event === "pointerdown") await driver.actions().release().perform();
    assert.ok(Number.isFinite(latency) && latency >= 0, `measure ${source} feedback, got ${JSON.stringify(latency)}`);
    return latency;
  }

  const arm = '[data-component="Clock1"] [data-pin="out"]';
  const eligible = '[data-component="Join1"] [data-pin="bit6"][data-target="compatible"]';
  const play = "#clock-playback";
  async function startPlayback() {
    const { width, height } = await driver.manage().window().getRect();
    if (width !== windowSize.width || height !== windowSize.height) await driver.manage().window().setRect(windowSize);
    const before = await value("Result1");
    await click(play);
    await driver.wait(async () => await value("Result1") !== before, 3000, "playback should change the running sheet", 25);
  }

  await reportViewport(workload.netlist);
  const wireSamples = [];
  for (let sample = 0; sample < 30; sample++) {
    await startPlayback();
    wireSamples.push(await activationLatency(arm, "pointerdown", eligible));
    await type(Key.ESCAPE);
    await click(play);
  }

  await reopen(sheet.id);
  await reportViewport(sheet.netlist);
  const pauseSamples = [];
  for (let sample = 0; sample < 30; sample++) {
    await startPlayback();
    pauseSamples.push(await activationLatency(play, "click", play, "Play"));
  }

  await startPlayback();
  const panSamples = await driver.executeAsyncScript(`
    const done = arguments[0];
    const viewport = document.querySelector('#canvas-scroll');
    const intervals = [];
    const origin = viewport.scrollLeft;
    let runs = 0;
    function pan() {
      if (runs === 6) return done(intervals);
      const destination = runs++ % 2 === 0 ? Math.min(origin + 640, viewport.scrollWidth - viewport.clientWidth) : origin;
      if (destination === viewport.scrollLeft) return done([]);
      let previousPosition = viewport.scrollLeft;
      let previousFrame;
      const deadline = performance.now() + 2000;
      function frame(now) {
        const position = viewport.scrollLeft;
        if (position !== previousPosition) {
          if (previousFrame !== undefined) intervals.push(now - previousFrame);
          previousFrame = now;
          previousPosition = position;
        }
        if (position === destination) return pan();
        if (now > deadline) return done([]);
        requestAnimationFrame(frame);
      }
      viewport.scrollTo({ left: destination, behavior: 'smooth' });
      requestAnimationFrame(frame);
    }
    pan();
  `);

  const zoomUpdates = 120;
  await driver.executeScript(`
    const updates = arguments[0];
    window.zoomIntervals = new Promise((resolve) => {
      const intervals = [];
      const deadline = performance.now() + 8000;
      let scale = visualViewport.scale;
      let previousFrame;
      function frame(now) {
        if (visualViewport.scale !== scale) {
          if (previousFrame !== undefined) intervals.push(now - previousFrame);
          previousFrame = now;
          scale = visualViewport.scale;
        }
        if (intervals.length === updates - 1 || now > deadline) return resolve(intervals);
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
  `, zoomUpdates);
  // Drive Firefox's continuous visual zoom from the content process while keeping page zoom fixed.
  await inBrowserChrome(() => driver.executeScript(`
    const browser = window.browsingContext.topChromeWindow.gBrowser.selectedBrowser;
    browser.messageManager.loadFrameScript('data:application/javascript,' + encodeURIComponent(arguments[0]), false);
  `, `
    let step = 0;
    function zoom() {
      const phase = ++step % 24;
      content.windowUtils.setResolutionAndScaleTo(1 + Math.min(phase, 24 - phase) * 0.025);
      if (step < ${zoomUpdates}) content.requestAnimationFrame(zoom);
    }
    content.requestAnimationFrame(zoom);
  `));
  const zoomSamples = await driver.executeAsyncScript("window.zoomIntervals.then(arguments[0]);");
  const wheel = await driver.executeAsyncScript(`
    const [updates, done] = arguments;
    const canvas = document.querySelector('#circuit');
    const zoom = document.querySelector('[aria-label="Reset zoom to 100%"]');
    // The historical builds to compare with, up to df261d4, have no editor zoom.
    if (!zoom && !document.querySelector('[aria-label="Zoom in"], [aria-label="Zoom out"], #hand-tool')) return done(null);
    if (!zoom) throw new Error("Editor zoom controls are missing the scale readout");
    const intervals = [];
    const scales = [];
    let last;
    function frame(now) {
      // Check the previous update without forcing a layout during the measurement.
      scales.push(parseInt(zoom.textContent, 10));
      if (scales.length > updates) return done({ intervals, scales });
      if (last !== undefined) intervals.push(now - last);
      last = now;
      const deltaY = intervals.length % 24 < 12 ? -11 : 11;
      canvas.dispatchEvent(new WheelEvent('wheel', { clientX: 400, clientY: 400, deltaY, cancelable: true }));
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  `, zoomUpdates);
  await click(play);
  assert.equal(zoomSamples.length, zoomUpdates - 1, "measure every zoom frame interval");
  const results = {};
  const measurements = { wire: wireSamples, pause: pauseSamples, pan: panSamples, zoom: zoomSamples };
  if (wheel) {
    const { intervals, scales } = wheel;
    assert.equal(intervals.length, zoomUpdates - 1, "measure every editor wheel frame interval");
    assert.equal(scales[0], 100, "start at 100% editor zoom after Firefox visual zoom");
    for (let i = 0; i < zoomUpdates; i++) {
      assert.ok(i % 24 < 12 ? scales[i + 1] > scales[i] : scales[i + 1] < scales[i],
        `wheel event ${i + 1} should zoom in the requested direction, got ${scales[i]}% → ${scales[i + 1]}%`);
    }
    assert.equal(scales.at(-1), scales[0], "opposite wheel movements restore the editor scale");
    measurements.wheel = intervals;
  } else t.diagnostic("No editor zoom controls in this build, skipping wheel measurement");
  for (const [name, samples] of Object.entries(measurements)) {
    assert.ok(samples.length >= 30 && samples.every((sample) => Number.isFinite(sample) && sample >= 0), name);
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * 0.95) - 1];
    t.diagnostic(`${name} p95 ${p95.toFixed(1)} ms (${samples.length} samples)`);
    results[name] = p95;
  }
  return results;
}

/**
 * Times edits of one part of an open saved circuit: 40 keyboard nudges, then 6 pointer drags. It watches only what the
 * author sees, the part's place and the animation frames, so any build can be compared.
 */
export async function measureEditing(t, { driver, find, click, type, reopen }, { id, name, part }) {
  await reopen(id);
  await click('[aria-label="Reset zoom to 100%"]');
  const handle = `[data-component="${part}"] .component-handle`;
  await driver.executeScript(`
    const handle = document.querySelector(arguments[0]);
    handle.scrollIntoView({ block: "center", inline: "center" });
    handle.focus({ preventScroll: true });
  `, handle);
  await type(Key.ENTER);
  const results = {};
  const report = (interaction, samples, minimum) => {
    assert.ok(samples.length >= minimum && samples.every((sample) => Number.isFinite(sample) && sample >= 0),
      `${interaction} on ${name}: ${JSON.stringify(samples)}`);
    samples.sort((a, b) => a - b);
    results[interaction] = samples[Math.ceil(samples.length * 0.95) - 1];
    t.diagnostic(`${name} ${interaction} p95 ${results[interaction].toFixed(1)} ms, longest ${samples.at(-1).toFixed(1)} ms (${samples.length} samples)`);
  };

  // From the key press through the first frame after one that finds the part in its new place, as for playback above.
  // The frames of the next 300 ms show whether work put off until after the edit holds up the page.
  const nudges = [];
  const after = [];
  for (let sample = 0; sample < 40; sample++) {
    await driver.executeScript(`
      const part = document.querySelector(arguments[0]).closest("[data-component]");
      window.nudgeTiming = new Promise((resolve) => document.addEventListener("keydown", (press) => {
        const before = part.getAttribute("transform");
        const frames = [];
        let moved = false, latency, last;
        requestAnimationFrame(function frame(now) {
          if (latency !== undefined) frames.push(now - last);
          else if (moved) latency = performance.now() - press.timeStamp;
          moved ||= part.getAttribute("transform") !== before;
          last = now;
          const elapsed = performance.now() - press.timeStamp;
          if (elapsed > 2000 || elapsed > latency + 300) return resolve({ latency, longest: Math.max(...frames) });
          requestAnimationFrame(frame);
        });
      }, { capture: true, once: true }));
    `, handle);
    await type(sample % 2 === 0 ? Key.ARROW_DOWN : Key.ARROW_UP);
    const { latency, longest } = await driver.executeAsyncScript("window.nudgeTiming.then(arguments[0])");
    nudges.push(latency);
    after.push(longest);
  }
  report("nudge", nudges, 40);
  report("longest frame after a nudge", after, 40);

  // Every frame between the press and the release, then the longest frame while the drop settles.
  const drags = [];
  const drops = [];
  for (let drag = 0; drag < 6; drag++) {
    const { x, y, width, height } = await (await find(handle)).getRect();
    const start = { x: Math.round(x + width / 2), y: Math.round(y + height / 2) };
    const before = await (await find(`[data-component="${part}"]`)).getAttribute("transform");
    await driver.executeScript(`
      window.dragTiming = new Promise((resolve) => document.addEventListener("pointerdown", () => {
        const frames = [], settling = [];
        let last, released;
        document.addEventListener("pointerup", (event) => { released = event.timeStamp; }, { capture: true, once: true });
        requestAnimationFrame(function frame(now) {
          if (last !== undefined) (released === undefined ? frames : settling).push(now - last);
          last = now;
          if (released !== undefined && now - released > 300) return resolve({ frames, drop: Math.max(...settling) });
          requestAnimationFrame(frame);
        });
      }, { capture: true, once: true }));
    `);
    const away = drag % 2 === 0 ? 1 : -1;
    await driver.actions().move(start).press().move({ x: start.x + 60 * away, y: start.y + 24 * away, duration: 700 }).release().perform();
    const { frames, drop } = await driver.executeAsyncScript("window.dragTiming.then(arguments[0])");
    assert.notEqual(await (await find(`[data-component="${part}"]`)).getAttribute("transform"), before, `drag ${drag + 1} moves ${part} on ${name}`);
    drags.push(...frames);
    drops.push(drop);
  }
  report("drag frame", drags, 60);
  report("longest frame after a drop", drops, 6);
  return results;
}
