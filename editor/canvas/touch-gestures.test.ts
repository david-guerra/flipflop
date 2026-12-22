import { describe, expect, test } from "vitest";
import type { Point } from "../model/layout";
import { TouchGestures, type ViewStep } from "./touch-gestures";

/** The editor's drag threshold, in pixels. */
const TAP_SLOP = 4;

/** Where the circuit shown at a screen point appears after the view scrolls, then zooms around the anchor. */
function follow(at: Point, steps: (ViewStep | undefined)[]) {
  return steps.reduce((point, step) => {
    if (!step) return point;
    const { scrollBy, zoom, anchor } = step;
    return {
      x: anchor.x + zoom * (point.x - scrollBy.x - anchor.x),
      y: anchor.y + zoom * (point.y - scrollBy.y - anchor.y),
    };
  }, at);
}

function expectNear(actual: Point, expected: Point) {
  expect(actual.x).toBeCloseTo(expected.x);
  expect(actual.y).toBeCloseTo(expected.y);
}

describe("one finger", () => {
  test("a finger on empty canvas pans the view with the finger", () => {
    const touches = new TouchGestures(TAP_SLOP);

    expect(touches.press(1, { x: 100, y: 100 }, "canvas")).toBe("pan");
    expect(touches.handles(1)).toBe(true);
    expect(touches.move(1, { x: 130, y: 140 })).toEqual({ scrollBy: { x: -30, y: -40 }, zoom: 1, anchor: { x: 130, y: 140 } });
    expect(touches.move(1, { x: 120, y: 150 })).toEqual({ scrollBy: { x: 10, y: -10 }, zoom: 1, anchor: { x: 120, y: 150 } });
    expect(touches.release(1)).toBe(true);
  });

  test("a tap on empty canvas that barely moves stays a tap, so it can still select or place", () => {
    const touches = new TouchGestures(TAP_SLOP);

    touches.press(1, { x: 100, y: 100 }, "canvas");
    expect(touches.move(1, { x: 102, y: 101 })).toBeUndefined();
    expect(touches.release(1)).toBe(false);
  });

  test("a finger on the circuit is left to the editor, even right after a pan", () => {
    const touches = new TouchGestures(TAP_SLOP);
    touches.press(1, { x: 100, y: 100 }, "canvas");
    touches.move(1, { x: 160, y: 100 });
    touches.release(1);

    expect(touches.press(2, { x: 200, y: 200 }, "circuit")).toBe("editor");
    expect(touches.handles(2)).toBe(false);
    expect(touches.move(2, { x: 260, y: 200 })).toBeUndefined();
    expect(touches.release(2)).toBe(false);
  });
});

describe("two fingers", () => {
  test("a second finger turns the touch into a pinch that keeps the circuit under both fingers", () => {
    const touches = new TouchGestures(TAP_SLOP);
    expect(touches.press(1, { x: 100, y: 200 }, "circuit")).toBe("editor");
    expect(touches.press(2, { x: 200, y: 200 }, "canvas")).toBe("pinch");
    expect([touches.handles(1), touches.handles(2)]).toEqual([true, true]);

    // Spread to twice the distance while sliding down, one finger at a time as touch events arrive.
    const steps = [touches.move(1, { x: 50, y: 230 }), touches.move(2, { x: 250, y: 230 })];

    expectNear(follow({ x: 100, y: 200 }, steps), { x: 50, y: 230 });
    expectNear(follow({ x: 200, y: 200 }, steps), { x: 250, y: 230 });
  });

  test("a two-finger touch is never a tap, even when the fingers stay still", () => {
    const touches = new TouchGestures(TAP_SLOP);
    touches.press(1, { x: 100, y: 200 }, "canvas");
    touches.press(2, { x: 200, y: 200 }, "canvas");

    expect(touches.release(2)).toBe(true);
    expect(touches.release(1)).toBe(true);
  });

  test("lifting one finger of a pinch lets the other keep panning from where it is", () => {
    const touches = new TouchGestures(TAP_SLOP);
    touches.press(1, { x: 100, y: 200 }, "circuit");
    touches.press(2, { x: 200, y: 200 }, "canvas");
    touches.move(2, { x: 300, y: 200 });
    touches.release(2);

    expect(touches.move(1, { x: 102, y: 201 })).toEqual({ scrollBy: { x: -2, y: -1 }, zoom: 1, anchor: { x: 102, y: 201 } });
    expect(touches.release(1)).toBe(true);
  });

  test("a third finger leaves the pinch alone and joins it without a jump when a pinching finger lifts", () => {
    const touches = new TouchGestures(TAP_SLOP);
    touches.press(1, { x: 100, y: 200 }, "canvas");
    touches.press(2, { x: 200, y: 200 }, "canvas");
    touches.press(3, { x: 300, y: 300 }, "canvas");

    expect(touches.move(3, { x: 320, y: 300 })).toBeUndefined();
    touches.release(1);
    expect(touches.move(2, { x: 200, y: 200 })).toEqual({ scrollBy: { x: 0, y: 0 }, zoom: 1, anchor: { x: 260, y: 250 } });
  });
});

describe("holding a finger still", () => {
  test("a finger held still on empty canvas can pass to the editor, which then follows it without panning", () => {
    const touches = new TouchGestures(TAP_SLOP);
    touches.press(1, { x: 100, y: 100 }, "canvas");
    touches.move(1, { x: 102, y: 101 });

    expect(touches.claim(1)).toBe(true);
    expect(touches.handles(1)).toBe(false);
    expect(touches.move(1, { x: 160, y: 140 })).toBeUndefined();
    expect(touches.release(1)).toBe(false);
  });

  test("a finger that already panned, or joined a pinch, stays with the view", () => {
    const panned = new TouchGestures(TAP_SLOP);
    panned.press(1, { x: 100, y: 100 }, "canvas");
    panned.move(1, { x: 120, y: 100 });
    expect(panned.claim(1)).toBe(false);
    expect(panned.handles(1)).toBe(true);

    const pinched = new TouchGestures(TAP_SLOP);
    pinched.press(1, { x: 100, y: 100 }, "canvas");
    pinched.press(2, { x: 200, y: 100 }, "canvas");
    pinched.release(2);
    expect(pinched.claim(1)).toBe(false);
    expect(pinched.claim(3)).toBe(false);
  });

  test("a second finger takes a claimed finger back for a pinch", () => {
    const touches = new TouchGestures(TAP_SLOP);
    touches.press(1, { x: 100, y: 100 }, "canvas");
    touches.claim(1);

    expect(touches.press(2, { x: 200, y: 100 }, "canvas")).toBe("pinch");
    expect(touches.handles(1)).toBe(true);
  });
});
