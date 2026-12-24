// Assertion tests for maxFilterFc: the summed cutoff can't go above the ceiling.
import { expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes } from "../../../src";
import { levelDb, maxDifference } from "../../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    renderLeft
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

const play = (generators: Partial<Record<GeneratorType, number>>) =>
    renderLeft(makeBank(noiseSample(), generators), note(0, 2, 60), 1);
const levelOf = (left: Float32Array) => levelDb(left, 0.2, 1);

const open = await play({});
const at8000 = await play({ [GeneratorTypes.initialFilterFc]: 8000 });

test("a ceiling closes an open filter down to it", async () => {
    const left = await play({ [GeneratorTypes.maxFilterFc]: 8000 });
    expect(levelOf(left)).toBeLessThan(levelOf(open) - 6);
    expect(maxDifference(left, at8000)).toBeLessThan(1e-6);
});

test("a ceiling limits the modulation envelope", async () => {
    // From 5000 up to 11000, where it stays
    const sweep = {
        [GeneratorTypes.initialFilterFc]: 5000,
        [GeneratorTypes.modEnvToFilterFc]: 6000,
        [GeneratorTypes.holdModEnv]: 2000
    };
    expect(levelOf(await play(sweep))).toBeGreaterThan(levelOf(at8000) + 3);
    const limited = await play({
        ...sweep,
        [GeneratorTypes.maxFilterFc]: 8000
    });
    expect(levelOf(limited)).toBeNear(levelOf(at8000), 0.3);
});

test("a ceiling above the cutoff changes nothing", async () => {
    const left = await play({
        [GeneratorTypes.initialFilterFc]: 8000,
        [GeneratorTypes.maxFilterFc]: 12_000
    });
    expect(maxDifference(left, at8000)).toBe(0);
});

test("13500 is no ceiling", async () => {
    const left = await play({ [GeneratorTypes.maxFilterFc]: 13_500 });
    expect(maxDifference(left, open)).toBe(0);
});

testStorage(makeBank(noiseSample(), { [GeneratorTypes.maxFilterFc]: 7000 }), [
    GeneratorTypes.maxFilterFc
]);
