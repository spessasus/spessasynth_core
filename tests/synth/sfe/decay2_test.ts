// Assertion tests for decay2VolEnv and sustain2VolEnv: a second decay segment from sustain to sustain + sustain2.
import { describe, expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes } from "../../../src";
import { levelDb } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    render,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

const play = async (
    gens: Partial<Record<GeneratorType, number>>,
    length?: number
) => renderLeft(makeBank(sineSample(), gens), note(0, length), 1);

// The level at a time over 5 periods of the sine, compared with a voice without an envelope
const peak = levelDb(await play({}), 0.05, 0.1);
const levelAt = (left: Float32Array, time: number) =>
    levelDb(left, time, time + 5 / 440) - peak;

// Decay 1: 0.25 s per 100 dB down to 20 dB, so it takes 0.052 s
// Decay 2: 1 s per 100 dB, 30 dB more, so it takes 0.3125 s
const DECAY1_END = (0.25 * 200) / 960;
const DECAY2_LENGTH = 300 / 960;
const oneSegment = {
    [GeneratorTypes.decayVolEnv]: -2400,
    [GeneratorTypes.sustainVolEnv]: 200
};
const twoSegments = {
    ...oneSegment,
    [GeneratorTypes.decay2VolEnv]: 0,
    [GeneratorTypes.sustain2VolEnv]: 300
};

test("without a second decay the level stays at sustain", async () => {
    expect(levelAt(await play(oneSegment), 0.5)).toBeNear(-20, 0.1);
});

describe("the second decay", () => {
    test("falls to sustain + sustain 2 in its own time and stays there", async () => {
        const left = await play(twoSegments);
        for (const time of [0.1, 0.2, 0.3]) {
            const expected = -20 - (30 * (time - DECAY1_END)) / DECAY2_LENGTH;
            expect(levelAt(left, time), `at ${time} s`).toBeNear(expected, 1);
        }
        expect(levelAt(left, 0.6)).toBeNear(-50, 0.1);
        expect(levelAt(left, 0.9)).toBeNear(-50, 0.1);
    });

    test("rises with a negative sustain 2", async () => {
        const left = await play({
            ...twoSegments,
            [GeneratorTypes.sustain2VolEnv]: -150
        });
        expect(levelAt(left, 0.5)).toBeNear(-5, 0.1);
    });

    test("ends the voice when it gets to silence", async () => {
        const bank = makeBank(sineSample(), {
            ...oneSegment,
            [GeneratorTypes.decay2VolEnv]: -2400,
            [GeneratorTypes.sustain2VolEnv]: 1000
        });
        const { voicesAtEnd } = await render(bank, note(0), 1);
        expect(voicesAtEnd).toBe(0);
    });

    // The release is slow, so the level right after the note off can be measured
    test("goes over into the release at its current level", async () => {
        const slowRelease = {
            ...twoSegments,
            [GeneratorTypes.releaseVolEnv]: 0
        };
        const released = await play(slowRelease, 0.2);
        const held = await play(slowRelease);
        // The decay before and the release after the note off both lose 1.6 dB in this time
        expect(levelAt(released, 0.205)).toBeNear(
            levelAt(released, 0.188) - 1.6,
            0.2
        );
        expect(levelAt(released, 0.5)).toBeLessThan(levelAt(held, 0.5) - 5);
    });

    testStorage(makeBank(sineSample(), twoSegments), [
        GeneratorTypes.decay2VolEnv,
        GeneratorTypes.sustain2VolEnv
    ]);
});
