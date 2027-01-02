// Assertion tests for the sound of custom curves while many controllers change.
// The same modulators play with SF2 linear curves and with custom curves of the same shape.
import { expect, test } from "vitest";
import { maxDifference } from "../../utils/measure_audio";
import { renderCurve } from "./curve_render";

test("a custom curve sounds exactly like the SF2 curve of the same shape", async () => {
    const { left: custom } = await renderCurve("custom", 5);
    const { left: sf2 } = await renderCurve("sf2", 5);
    expect(maxDifference(custom, sf2)).toBe(0);
});

test("a curve with many points plays without NaN", async () => {
    const { left } = await renderCurve("wiggly", 5);
    expect(left.every((v) => Number.isFinite(v))).toBe(true);
});
