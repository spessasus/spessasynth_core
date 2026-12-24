// Assertion tests for filterType: the RBJ highpass, bandpass, peak and notch,
// Measured with a sine at, below and above the cutoff.
import { describe, expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes } from "../../../src";
import { levelDb, maxDifference } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

type Generators = Partial<Record<GeneratorType, number>>;

// The sine is 440 Hz at key 69, which is a cutoff of 6900 cents. The others are two octaves away
const AT_CUTOFF = 69;
const BELOW = 45;
const ABOVE = 93;
const CUTOFF = { [GeneratorTypes.initialFilterFc]: 6900 };

const play = (generators: Generators, key = AT_CUTOFF) =>
    renderLeft(makeBank(sineSample(), generators), note(0, 2, key), 1);
// The level of a key, compared with the same key without a filter
const response = async (
    filterType: number,
    key: number,
    generators: Generators = {}
) => {
    const filtered = await play(
        { ...CUTOFF, [GeneratorTypes.filterType]: filterType, ...generators },
        key
    );
    return levelDb(filtered, 0.3, 1) - levelDb(await play({}, key), 0.3, 1);
};

// A Q of 7.07, which raises the cutoff by 17 dB. SF2 lowers everything by 10 dB then
const RESONANCE = { [GeneratorTypes.initialFilterQ]: 200 };

describe("the lowpass (0)", () => {
    test("is 3 dB down at the cutoff", async () => {
        expect(await response(0, AT_CUTOFF)).toBeNear(-3.01, 0.3);
    });

    test("is the default", async () => {
        const chosen = await play({
            ...CUTOFF,
            [GeneratorTypes.filterType]: 0
        });
        expect(maxDifference(chosen, await play(CUTOFF))).toBe(0);
    });
});

// A file can have any value
test("an unknown type (9) is the lowpass", async () => {
    const bank = makeBank(sineSample(), CUTOFF, (zone) => {
        zone.setGenerator(GeneratorTypes.filterType, 9, false);
    });
    const left = await renderLeft(bank, note(0, 2), 1);
    expect(maxDifference(left, await play(CUTOFF))).toBe(0);
});

describe("the highpass (1)", () => {
    test("is 3 dB down at the cutoff", async () => {
        expect(await response(1, AT_CUTOFF)).toBeNear(-3.01, 0.3);
    });

    test("lets everything above through and takes 12 dB per octave below", async () => {
        expect(await response(1, ABOVE)).toBeNear(0, 0.3);
        expect(await response(1, BELOW)).toBeNear(-24, 1);
    });

    // Only the lowpass can be skipped there
    test("still filters with the highest cutoff", async () => {
        const level = await response(1, AT_CUTOFF, {
            [GeneratorTypes.initialFilterFc]: 13_500
        });
        expect(level).toBeLessThan(-40);
    });
});

describe("the bandpass (2)", () => {
    test("raises the cutoff by the resonance", async () => {
        expect(await response(2, AT_CUTOFF, RESONANCE)).toBeNear(6.99, 0.3);
    });

    test("falls off away from the cutoff", async () => {
        expect(await response(2, ABOVE, RESONANCE)).toBeLessThan(-10);
    });
});

describe("the peak (3)", () => {
    test("raises the cutoff by twice the resonance", async () => {
        expect(await response(3, AT_CUTOFF, RESONANCE)).toBeNear(13, 0.3);
    });

    // Two octaves out it is still 1.08 dB up: |w^2 + w^2/16| / |w^2 - w^2/16 + j * w^2/(4Q)|
    test("does little away from the cutoff", async () => {
        expect(await response(3, BELOW, RESONANCE)).toBeNear(-8.92, 0.2);
        expect(await response(3, ABOVE, RESONANCE)).toBeNear(-8.92, 0.2);
    });
});

describe("the notch (4)", () => {
    test("takes the cutoff away", async () => {
        expect(await response(4, AT_CUTOFF)).toBeLessThan(-30);
    });

    test("does little away from the cutoff", async () => {
        expect(await response(4, ABOVE)).toBeNear(0, 0.6);
    });
});

test("gain changes the level by its value in centibels", async () => {
    const levelOf = async (gain: number) =>
        levelDb(await play({ [GeneratorTypes.gain]: gain }), 0.3, 1);
    expect((await levelOf(60)) - (await levelOf(0))).toBeNear(6, 0.05);
    expect((await levelOf(-60)) - (await levelOf(0))).toBeNear(-6, 0.05);
});

testStorage(
    makeBank(sineSample(), {
        [GeneratorTypes.filterType]: 3,
        [GeneratorTypes.gain]: 120
    }),
    [GeneratorTypes.filterType, GeneratorTypes.gain]
);
