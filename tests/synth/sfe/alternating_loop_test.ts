// Assertion tests for sampleModes 4, the alternating loop (SFe 4.0, section 9.1).
// It must play exactly like the same loop unrolled into a forward loop, with every interpolation.
import { describe, expect, test } from "vitest";
import {
    BasicSample,
    GeneratorTypes,
    InterpolationTypes,
    SampleTypes,
    type SpessaSynthProcessor
} from "../../../src";
import { loudest, maxDifference } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    renderLeft,
    SAMPLE_RATE
} from "../../utils/render_bank";
import { readBackSF2, readBackSFe, zoneGenerator } from "../../utils/read_back";

const LENGTH = 3000;

// Smooth noise, so the interpolators have something to do
const data = new Float32Array(LENGTH);
let seed = 4321;
let value = 0;
for (let i = 0; i < LENGTH; i++) {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    value = value * 0.9 + (seed / 2_147_483_648 - 0.5) * 0.4;
    data[i] = value;
}

function bankWith(
    audio: Float32Array,
    loopStart: number,
    loopEnd: number,
    sampleModes: number
) {
    const sample = new BasicSample(
        "noise",
        SAMPLE_RATE,
        60,
        0,
        SampleTypes.monoSample,
        loopStart,
        loopEnd
    );
    sample.setAudioData(audio, SAMPLE_RATE);
    return makeBank(sample, { [GeneratorTypes.sampleModes]: sampleModes });
}

// The same loop unrolled: forward to the end turn, then back without repeating either turn point
function unrolledBank(loopStart: number, loopEnd: number) {
    // Back from the point before the end turn to the point after the start turn
    const backLength = loopEnd - loopStart - 2;
    const unrolled = new Float32Array(loopEnd + backLength);
    unrolled.set(data.subarray(0, loopEnd));
    for (let i = 0; i < backLength; i++)
        unrolled[loopEnd + i] = data[loopEnd - 2 - i];
    return bankWith(unrolled, loopStart, unrolled.length, 1);
}

// The turn points of the short loop are 700 and 702
for (const [name, loopStart, loopEnd] of [
    ["a long loop", 700, 1900],
    ["a loop of 3 points", 700, 703]
] as const)
    describe(`${name} plays like the unrolled one`, () => {
        const alternating = bankWith(data, loopStart, loopEnd, 4);
        const unrolled = unrolledBank(loopStart, loopEnd);
        for (const [type, interpolation] of Object.entries(InterpolationTypes))
            test(`with ${type} interpolation`, async () => {
                // Key 60 plays at the root, 79 more than 3 points per output sample, 41 below one
                for (const key of [60, 79, 41]) {
                    const events = [
                        {
                            time: 0,
                            run: (s: SpessaSynthProcessor) => {
                                s.setSystemParameter(
                                    "interpolationType",
                                    interpolation
                                );
                            }
                        },
                        ...note(0, undefined, key)
                    ];
                    const played = await renderLeft(alternating, events, 1);
                    const expected = await renderLeft(unrolled, events, 1);
                    expect(
                        loudest(expected, 0, 1),
                        `key ${key}`
                    ).toBeGreaterThan(0.001);
                    expect(
                        maxDifference(played, expected),
                        `key ${key}`
                    ).toBeLessThan(1e-6);
                }
            });
    });

test("SFe stores the mode, SF2 a forward loop instead", () => {
    const bank = bankWith(data, 700, 1900, 4);
    const { sampleModes } = GeneratorTypes;
    expect(zoneGenerator(readBackSFe(bank), sampleModes)).toBe(4);
    expect(zoneGenerator(readBackSF2(bank), sampleModes)).toBe(1);
});
