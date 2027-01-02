// Assertion tests for filterQOffset: it is added to the clamped initialFilterQ, so the resonance can go below 0.
import { describe, expect, test } from "vitest";
import {
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers
} from "../../../src";
import { levelDb, maxDifference } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    sineSample,
    synthWith,
    voicesOf
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

const play = (generators: Partial<Record<GeneratorType, number>>) =>
    renderLeft(makeBank(sineSample(), generators), note(0, 2), 1);
const levelOf = async (rendered: Promise<Float32Array>) =>
    levelDb(await rendered, 0.2, 1);

test("0 changes nothing", async () => {
    const left = await play({ [GeneratorTypes.filterQOffset]: 0 });
    expect(maxDifference(left, await play({}))).toBe(0);
});

// It lowers the level by half of its value (SFe 4.0, section 7.1.1)
describe("only initialFilterQ changes the level", () => {
    for (const [resonance, offset, change] of [
        [400, 0, -20],
        [100, -100, -5],
        [0, 400, 0],
        [0, -30, 0]
    ])
        test(`${resonance} with an offset of ${offset} is ${change} dB`, async () => {
            const level = await levelOf(
                play({
                    [GeneratorTypes.initialFilterQ]: resonance,
                    [GeneratorTypes.filterQOffset]: offset
                })
            );
            expect(level).toBeNear((await levelOf(play({}))) + change, 0.2);
        });
});

// A low Q rounds off the knee, so less noise comes through
test("a negative resonance lets less through above the cutoff", async () => {
    const playNoise = (offset: number) =>
        renderLeft(
            makeBank(noiseSample(), {
                [GeneratorTypes.initialFilterFc]: 5000,
                [GeneratorTypes.filterQOffset]: offset
            }),
            note(0, 2, 60),
            1
        );
    expect(await levelOf(playNoise(-100))).toBeLessThan(
        (await levelOf(playNoise(0))) - 1
    );
});

// Lower values leave the resonance of the sound alone (SFe 4.0, section 7.3)
describe("the default modulator from CC 71 only adds above 64:", () => {
    for (const [value, offset] of [
        [0, 0],
        [32, 0],
        [64, 0],
        [96, 125],
        // 63 of the 64 steps to 250
        [127, 246]
    ])
        test(`${value} adds ${offset}`, () => {
            const synth = synthWith(makeBank(sineSample()));
            synth.controllerChange(0, MIDIControllers.filterResonance, value);
            synth.noteOn(0, 60, 100);
            const [{ modulatedGenerators }] = voicesOf(synth, 60);
            expect(modulatedGenerators[GeneratorTypes.filterQOffset]).toBe(
                offset
            );
        });
});

testStorage(makeBank(sineSample(), { [GeneratorTypes.filterQOffset]: -29 }), [
    GeneratorTypes.filterQOffset
]);
