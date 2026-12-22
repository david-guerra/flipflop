import { describe, expect, test } from "vitest";
import { fitFraming, resizedFraming } from "./framing";

describe("fitting a circuit", () => {
  test("a half adder fills the view around its drawn bounds with clear space at the edges", () => {
    const framing = fitFraming({ x: 40, y: 100, width: 600, height: 250 }, { width: 1000, height: 400 });

    expect(framing.center).toEqual({ x: 340, y: 225 });
    expect(framing.scale).toBeCloseTo(1.408);
  });

  test("a single small gate is magnified at most twice", () => {
    expect(fitFraming({ x: 200, y: 140, width: 100, height: 60 }, { width: 1000, height: 800 }))
      .toEqual({ center: { x: 250, y: 170 }, scale: 2 });
  });

  test("controls floating over the top and bottom of the view leave the circuit in the clear space between them", () => {
    const framing = fitFraming({ x: 40, y: 100, width: 600, height: 250 }, { width: 1000, height: 400 }, { top: 48, bottom: 96 });

    expect(framing.scale).toBeCloseTo(0.832);
    // The circuit's middle shows halfway between the controls: at y 176 of the 400 px view.
    expect(200 + (225 - framing.center.y) * framing.scale, "the circuit's middle shows halfway between the controls").toBeCloseTo(176);
    expect(framing.center.x).toBe(340);
  });

  test("an empty sheet opens at 100% with its origin in the top-left corner", () => {
    expect(fitFraming({ x: 0, y: 0, width: 0, height: 0 }, { width: 1000, height: 800 }))
      .toEqual({ center: { x: 500, y: 400 }, scale: 1 });
  });
});

describe("resizing the canvas", () => {
  const zoomedIn = { center: { x: 300, y: 200 }, scale: 1.5 };

  test("a smaller window keeps the zoom and the circuit point in the middle of the view", () => {
    expect(resizedFraming(zoomedIn, { top: 100, width: 1000, height: 700 }, { top: 80, width: 800, height: 500 }))
      .toEqual(zoomedIn);
  });

  test("a taller signal strip above the canvas leaves the circuit still on screen", () => {
    // At 200%, the strip pushing the top edge down 40 px hides 20 circuit units, so the middle moves down 10.
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 1000, height: 660 }),
      "the strip hides 20 circuit units at the top, so the middle moves down by half of that")
      .toEqual({ center: { x: 300, y: 210 }, scale: 2 });
  });

  test("a status line that wraps one line shorter below the canvas leaves the circuit still on screen", () => {
    // At 200%, the bottom edge moving down 16 px shows 8 more circuit units below, so the middle moves down 4.
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 390, height: 577 }, { top: 100, width: 390, height: 593 }),
      "8 more circuit units show at the bottom, so the middle moves down by half of that")
      .toEqual({ center: { x: 300, y: 204 }, scale: 2 });
  });

  test("an on-screen keyboard that would cover the selection lifts it to its clear space above the keyboard", () => {
    // The keyboard takes the bottom 300 px. The selection, 350 px below the top edge, ends 48 px above the keyboard.
    expect(resizedFraming({ center: { x: 200, y: 350 }, scale: 1 },
      { top: 100, width: 400, height: 700 }, { top: 100, width: 400, height: 400 }, { x: 200, y: 600 }),
      "the selection ends 48 px above the keyboard")
      .toEqual({ center: { x: 200, y: 448 }, scale: 1 });
  });

  test("a narrower window pans just far enough to keep the selected component reachable", () => {
    // At 400 px wide the view spans x 300–700. The selection at 760 needs 48 px of clear space at the right edge.
    expect(resizedFraming({ center: { x: 500, y: 300 }, scale: 1 },
      { top: 0, width: 1000, height: 600 }, { top: 0, width: 400, height: 300 }, { x: 760, y: 300 }),
      "the selection gets 48 px of clear space at the right edge")
      .toEqual({ center: { x: 608, y: 300 }, scale: 1 });
  });

  test("a narrower window that also wraps the signal strip keeps the middle of the view", () => {
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 900, height: 660 }))
      .toEqual({ center: { x: 300, y: 200 }, scale: 2 });
  });

  test("a component just placed near the top stays under the pointer when the signal strip opens", () => {
    // The new component sits 60 px below the top edge, which the strip then pushes down 40 px.
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 1000, height: 660 }, { x: 300, y: 55 }),
      "60 px below the top edge, the component stays clear of a 40 px strip")
      .toEqual({ center: { x: 300, y: 210 }, scale: 2 });
  });

  test("a signal strip that would cover the selection pulls it back to its clear space", () => {
    // The selection sits 30 px below the top edge, so a 40 px strip would hide it. It keeps 30 px below the strip.
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 1000, height: 660 }, { x: 300, y: 40 }),
      "the selection keeps its 30 px, now below the strip")
      .toEqual({ center: { x: 300, y: 190 }, scale: 2 });
  });

  test("a selection the author panned away from does not pull the view back", () => {
    // The 1000 px view spans x 0–1000, so the selection at 1200 is already off screen.
    expect(resizedFraming({ center: { x: 500, y: 300 }, scale: 1 },
      { top: 0, width: 1000, height: 600 }, { top: 0, width: 400, height: 300 }, { x: 1200, y: 300 }),
      "the selection was already off screen, past x 1000")
      .toEqual({ center: { x: 500, y: 300 }, scale: 1 });
  });

  test("a selection close to the edge keeps the clear space it had instead of jumping inward", () => {
    // The selection sits 20 px inside the right edge. Shrinking the view 20 px would leave it 10 px inside.
    expect(resizedFraming({ center: { x: 500, y: 300 }, scale: 1 },
      { top: 0, width: 1000, height: 600 }, { top: 0, width: 980, height: 600 }, { x: 980, y: 300 }),
      "the selection keeps its 20 px inside the right edge")
      .toEqual({ center: { x: 510, y: 300 }, scale: 1 });
  });
});
