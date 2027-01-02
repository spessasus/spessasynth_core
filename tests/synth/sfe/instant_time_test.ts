// Assertion tests for an envelope time of -32768 timecents, which is zero time.
import { expect, test } from "vitest";
import { GeneratorTypes } from "../../../src";
import { loudest, maxDifference } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    renderLeft,
    SAMPLE_RATE,
    sineSample
} from "../../utils/render_bank";

const play = (attack: number, delay: number) =>
    renderLeft(
        makeBank(sineSample(), {
            [GeneratorTypes.attackVolEnv]: attack,
            [GeneratorTypes.delayVolEnv]: delay
        }),
        note(0, 0.5),
        0.1
    );
// The first 32 samples, compared with the level later on
const start = (left: Float32Array) =>
    loudest(left, 0, 32 / SAMPLE_RATE) / loudest(left, 0.05, 0.1);

test("without a delay and an attack the voice starts at its peak", async () => {
    expect(start(await play(-32_768, -32_768))).toBeGreaterThan(0.95);
});

test("an attack of -12000 still fades in for 1 ms", async () => {
    expect(start(await play(-12_000, -32_768))).toBeLessThan(0.8);
});

test("the defaults are -12000", async () => {
    const left = await renderLeft(makeBank(sineSample()), note(0, 0.5), 0.1);
    expect(maxDifference(left, await play(-12_000, -12_000))).toBe(0);
});

// Like the SF2 times
test("everything between them counts as -12000", async () => {
    const left = await play(-20_000, -32_768);
    expect(maxDifference(left, await play(-12_000, -32_768))).toBe(0);
});
