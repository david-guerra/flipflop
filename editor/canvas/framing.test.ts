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
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 1000, height: 660 }),
      "the strip hides 20 circuit units at the top, so the middle moves down by half of that")
      .toEqual({ center: { x: 300, y: 210 }, scale: 2 });
  });

  test("a status line that wraps one line shorter below the canvas leaves the circuit still on screen", () => {
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 390, height: 577 }, { top: 100, width: 390, height: 593 }),
      "8 more circuit units show at the bottom, so the middle moves down by half of that")
      .toEqual({ center: { x: 300, y: 204 }, scale: 2 });
  });

  test("an on-screen keyboard that would cover the selection lifts it to its clear space above the keyboard", () => {
    expect(resizedFraming({ center: { x: 200, y: 350 }, scale: 1 },
      { top: 100, width: 400, height: 700 }, { top: 100, width: 400, height: 400 }, { x: 200, y: 600 }),
      "the selection ends 48 px above the keyboard")
      .toEqual({ center: { x: 200, y: 448 }, scale: 1 });
  });

  test("a narrower window pans just far enough to keep the selected component reachable", () => {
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
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 1000, height: 660 }, { x: 300, y: 55 }),
      "60 px below the top edge, the component stays clear of a 40 px strip")
      .toEqual({ center: { x: 300, y: 210 }, scale: 2 });
  });

  test("a signal strip that would cover the selection pulls it back to its clear space", () => {
    expect(resizedFraming({ center: { x: 300, y: 200 }, scale: 2 },
      { top: 100, width: 1000, height: 700 }, { top: 140, width: 1000, height: 660 }, { x: 300, y: 40 }),
      "the selection keeps its 30 px, now below the strip")
      .toEqual({ center: { x: 300, y: 190 }, scale: 2 });
  });

  test("a selection the author panned away from does not pull the view back", () => {
    expect(resizedFraming({ center: { x: 500, y: 300 }, scale: 1 },
      { top: 0, width: 1000, height: 600 }, { top: 0, width: 400, height: 300 }, { x: 1200, y: 300 }),
      "the selection was already off screen, past x 1000")
      .toEqual({ center: { x: 500, y: 300 }, scale: 1 });
  });

  test("a selection close to the edge keeps the clear space it had instead of jumping inward", () => {
    expect(resizedFraming({ center: { x: 500, y: 300 }, scale: 1 },
      { top: 0, width: 1000, height: 600 }, { top: 0, width: 980, height: 600 }, { x: 980, y: 300 }),
      "the selection keeps its 20 px inside the right edge")
      .toEqual({ center: { x: 510, y: 300 }, scale: 1 });
  });
});
