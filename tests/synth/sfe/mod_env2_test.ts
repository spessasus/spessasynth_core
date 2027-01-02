// Assertion tests for the second modulation envelope: its pitch and filter depths.
import { describe, expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes } from "../../../src";
import { frequency, levelDb } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

// At its full level for 0.3 s (-2084 timecents), then at 0 right away
const HOLD = {
    [GeneratorTypes.holdModEnv2]: -2084,
    [GeneratorTypes.sustainModEnv2]: 1000
};

describe("the pitch", () => {
    const play = (
        generators: Partial<Record<GeneratorType, number>>,
        length?: number
    ) => renderLeft(makeBank(sineSample(), generators), note(0, length), 1);
    // In cents above the note
    const pitchOf = (left: Float32Array, from: number, to: number) =>
        1200 * Math.log2(frequency(left, from, to) / 440);

    test("goes up while the envelope holds and back afterwards", async () => {
        const left = await play({
            ...HOLD,
            [GeneratorTypes.modEnv2ToPitch]: 1200
        });
        expect(pitchOf(left, 0.05, 0.25)).toBeNear(1200, 5);
        expect(pitchOf(left, 0.4, 0.9)).toBeNear(0, 5);
    });

    test("is the sum of both envelopes", async () => {
        const left = await play({
            [GeneratorTypes.holdModEnv]: -2084,
            [GeneratorTypes.sustainModEnv]: 1000,
            [GeneratorTypes.modEnvToPitch]: 1200,
            // 0.6 s
            [GeneratorTypes.holdModEnv2]: -884,
            [GeneratorTypes.sustainModEnv2]: 1000,
            [GeneratorTypes.modEnv2ToPitch]: 700
        });
        expect(pitchOf(left, 0.05, 0.25)).toBeNear(1900, 5);
        expect(pitchOf(left, 0.35, 0.55)).toBeNear(700, 5);
        expect(pitchOf(left, 0.7, 0.95)).toBeNear(0, 5);
    });

    test("glides back in the release", async () => {
        // The release takes 1 s
        const left = await play(
            {
                [GeneratorTypes.releaseModEnv2]: 0,
                [GeneratorTypes.modEnv2ToPitch]: 1200,
                [GeneratorTypes.releaseVolEnv]: 1200
            },
            0.3
        );
        expect(pitchOf(left, 0.75, 0.85)).toBeNear(600, 30);
    });
});

test("the filter opens while the envelope holds", async () => {
    const left = await renderLeft(
        makeBank(noiseSample(), {
            ...HOLD,
            [GeneratorTypes.initialFilterFc]: 5000,
            [GeneratorTypes.modEnv2ToFilterFc]: 6000
        }),
        note(0, undefined, 60),
        1
    );
    expect(levelDb(left, 0.05, 0.25)).toBeGreaterThan(
        levelDb(left, 0.5, 0.9) + 6
    );
});

const stored: Partial<Record<GeneratorType, number>> = {
    [GeneratorTypes.delayModEnv2]: -3000,
    [GeneratorTypes.attackModEnv2]: -4000,
    [GeneratorTypes.holdModEnv2]: -2084,
    [GeneratorTypes.decayModEnv2]: -1000,
    [GeneratorTypes.sustainModEnv2]: 300,
    [GeneratorTypes.releaseModEnv2]: -500,
    [GeneratorTypes.keyNumToModEnv2Hold]: 20,
    [GeneratorTypes.keyNumToModEnv2Decay]: -20,
    [GeneratorTypes.modEnv2ToPitch]: 500,
    [GeneratorTypes.modEnv2ToFilterFc]: -500
};
testStorage(
    makeBank(sineSample(), stored),
    Object.keys(stored).map(Number) as GeneratorType[]
);
