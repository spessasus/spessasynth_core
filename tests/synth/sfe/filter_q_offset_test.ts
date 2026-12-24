// Assertion tests for filterQOffset: it is added to the clamped initialFilterQ, so the resonance can go below 0.
import { describe, expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes } from "../../../src";
import { levelDb, maxDifference } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "./read_back";

const play = (generators: Partial<Record<GeneratorType, number>>) =>
    renderLeft(makeBank(sineSample(), generators), note(0, 2), 1);
const levelOf = async (rendered: Promise<Float32Array>) =>
    levelDb(await rendered, 0.2, 1);

test("0 changes nothing", async () => {
    const left = await play({ [GeneratorTypes.filterQOffset]: 0 });
    expect(maxDifference(left, await play({}))).toBe(0);
});

// Only initialFilterQ lowers the level, by half of its value (SFe 4.0, section 7.1.1)
describe("the offset doesn't change the gain", () => {
    test("when it takes the whole resonance away", async () => {
        const level = await levelOf(
            play({
                [GeneratorTypes.initialFilterQ]: 100,
                [GeneratorTypes.filterQOffset]: -100
            })
        );
        expect(level).toBeNear((await levelOf(play({}))) - 5, 0.2);
    });

    test("when the resonance gets negative", async () => {
        const level = await levelOf(
            play({ [GeneratorTypes.filterQOffset]: -30 })
        );
        expect(level).toBeNear(await levelOf(play({})), 0.2);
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

testStorage(makeBank(sineSample(), { [GeneratorTypes.filterQOffset]: -29 }), [
    GeneratorTypes.filterQOffset
]);
