// Assertion tests for clicks and thumps of the voice filter: a filter that closes in the middle of a note,
// And filters that get very loud.
import { describe, expect, test } from "vitest";
import {
    type BasicSample,
    type GeneratorType,
    GeneratorTypes
} from "../../../src";
import { loudest } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    SAMPLE_RATE,
    sineSample
} from "../../utils/render_bank";

// The biggest jump between two samples, which is what a click looks like
const biggestStep = (buffer: Float32Array, from: number, to: number) => {
    let step = 0;
    for (let i = Math.ceil(from * SAMPLE_RATE); i < to * SAMPLE_RATE; i++)
        step = Math.max(step, Math.abs(buffer[i] - buffer[i - 1]));
    return step;
};

// The modulation envelope changes an open filter at once in the middle of the note
const closeFilter = (sample: BasicSample, amount: number, delay = -1200) =>
    renderLeft(
        makeBank(sample, {
            [GeneratorTypes.initialFilterFc]: 13_500,
            [GeneratorTypes.modEnvToFilterFc]: amount,
            [GeneratorTypes.delayModEnv]: delay,
            [GeneratorTypes.holdModEnv]: 2000
        }),
        note(0, 2, 60),
        1
    );

describe("an open filter that closes at once", () => {
    // It continues from the sound that it let through.
    // The delays close it at different places of the wave. The sine itself moves by less than 0.005 per sample
    test("doesn't click", async () => {
        for (const delay of [-1200, -1190, -1180, -1170, -1160, -1150]) {
            const left = await closeFilter(sineSample(), -4000, delay);
            expect(
                biggestStep(left, 0.4, 0.7),
                `after ${delay} timecents`
            ).toBeLessThan(0.01);
        }
    });

    // Noise makes the output jump between samples, which a low cutoff can amplify
    for (const amount of [-6000, -8000, -10_000])
        test(`by ${-amount} cents doesn't thump`, async () => {
            const left = await closeFilter(noiseSample(), amount);
            expect(loudest(left, 0.45, 0.9)).toBeLessThanOrEqual(
                loudest(left, 0.1, 0.45) * 1.05
            );
        });
});

// It can make the filter grow without limit. NaN would stay in the effects and break everything after the note
test("a fast LFO on a filter with high resonance doesn't make NaN", async () => {
    const left = await renderLeft(
        makeBank(noiseSample(), {
            [GeneratorTypes.initialFilterFc]: 8000,
            [GeneratorTypes.initialFilterQ]: 400,
            [GeneratorTypes.freqModLFO]: 3971,
            [GeneratorTypes.delayModLFO]: -12_000,
            [GeneratorTypes.modLfoToFilterFc]: 12_000
        }),
        note(0, 2, 60),
        2
    );
    expect(left.every((v) => Number.isFinite(v))).toBe(true);
});

// The filter itself is very loud in both, the attenuation lowers it only afterwards.
// A filter that starts over when it is too loud would click again and again
describe("a loud filter doesn't click in a steady note", () => {
    // A sample can be far above 1 when it has floats
    const loudSample = sineSample();
    loudSample.setAudioData(
        loudSample.getAudioData().map((v) => v * 32_768),
        SAMPLE_RATE
    );
    for (const [name, sample, generators] of [
        [
            "with high resonance",
            sineSample(),
            {
                [GeneratorTypes.initialFilterFc]: 6900,
                [GeneratorTypes.filterQOffset]: 800,
                [GeneratorTypes.initialAttenuation]: 600
            }
        ],
        [
            "with a loud sample",
            loudSample,
            {
                [GeneratorTypes.initialFilterFc]: 8000,
                [GeneratorTypes.initialAttenuation]: 903
            }
        ]
    ] satisfies [string, BasicSample, Partial<Record<GeneratorType, number>>][])
        test(name, async () => {
            const bank = makeBank(sample, generators);
            const left = await renderLeft(bank, note(0, 2), 2);
            const peak = loudest(left, 1, 2);
            expect(peak).toBeGreaterThan(0.01);
            expect(biggestStep(left, 1, 2)).toBeLessThan(peak * 0.1);
        });
});
