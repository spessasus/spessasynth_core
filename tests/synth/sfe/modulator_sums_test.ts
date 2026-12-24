// Assertion tests for several modulators of one generator (SFe 4.0, sections 7.1 and 7.4).
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    MIDIControllers
} from "../../../src";
import { fixed, fromCC } from "../../utils/modulators";
import {
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../../utils/render_bank";

const { attackModEnv, initialFilterFc } = GeneratorTypes;
const { generalPurposeController5, generalPurposeController6 } =
    MIDIControllers;

const bankWithCutoff = (cutoff: number) =>
    makeBank(sineSample(), { [initialFilterFc]: cutoff });
const zoneOf = (bank: BasicSoundBank) => bank.instruments[0].zones[0];

function cutoffOf(bank: BasicSoundBank) {
    const synth = synthWith(bank);
    synth.noteOn(0, 60, 100);
    return voicesOf(synth, 60)[0].modulatedGenerators[initialFilterFc];
}

describe("different modulators are added, at the note on and after a controller change", () => {
    for (const [name, cutoff, amounts, value, expected] of [
        // With a limit after each of them, the first one would do nothing
        ["with one limit for the sum", 13_500, [30_000, -30_000], 127, 13_500],
        // Rounded one by one, both of them would be 0
        ["with one rounding for the sum", 5000, [100, 101], 1, 5001]
    ] as const)
        test(name, () => {
            const bank = bankWithCutoff(cutoff);
            zoneOf(bank).addModulators(
                fromCC(generalPurposeController5, initialFilterFc, amounts[0]),
                fromCC(generalPurposeController6, initialFilterFc, amounts[1])
            );
            const synth = synthWith(bank);
            synth.controllerChange(0, generalPurposeController5, value);
            synth.controllerChange(0, generalPurposeController6, value);
            synth.noteOn(0, 60, 100);
            const [{ modulatedGenerators }] = voicesOf(synth, 60);
            expect(modulatedGenerators[initialFilterFc]).toBe(expected);
            synth.controllerChange(0, generalPurposeController5, 0);
            synth.controllerChange(0, generalPurposeController5, value);
            expect(modulatedGenerators[initialFilterFc]).toBe(expected);
        });
});

describe("only the last one of identical modulators applies", () => {
    const twoIdentical = () => [
        fixed(initialFilterFc, 1000),
        fixed(initialFilterFc, 500)
    ];
    const amountsWhenFlat = (bank: BasicSoundBank) =>
        bank.presets[0]
            .toFlattenedInstrument()
            .zones[0].modulators.filter(
                (m) => m.destination === initialFilterFc
            )
            .map((m) => m.transformAmount);

    test("in an instrument zone", () => {
        const bank = bankWithCutoff(5000);
        zoneOf(bank).addModulators(...twoIdentical());
        expect(cutoffOf(bank)).toBe(5500);
    });

    test("in a preset zone, also when it is flattened", () => {
        const bank = bankWithCutoff(5000);
        bank.presets[0].zones[0].addModulators(...twoIdentical());
        expect(cutoffOf(bank)).toBe(5500);
        expect(amountsWhenFlat(bank)).toEqual([500]);
    });

    test("in the default modulators", () => {
        const bank = bankWithCutoff(5000);
        bank.defaultModulators = twoIdentical();
        expect(cutoffOf(bank)).toBe(5500);
    });

    // The preset adds to the instrument
    test("in the instrument when the preset has it too", () => {
        const bank = bankWithCutoff(5000);
        zoneOf(bank).addModulators(...twoIdentical());
        bank.presets[0].zones[0].addModulators(fixed(initialFilterFc, 100));
        expect(cutoffOf(bank)).toBe(5600);
        expect(amountsWhenFlat(bank)).toEqual([600]);
    });
});

test("a preset adds to the default of a generator, for the attack of the modulation envelope that is -12000", () => {
    const bank = makeBank(sineSample());
    bank.presets[0].zones[0].setGenerator(attackModEnv, 7200);
    const synth = synthWith(bank);
    synth.noteOn(0, 60, 100);
    const [{ modulatedGenerators }] = voicesOf(synth, 60);
    expect(modulatedGenerators[attackModEnv]).toBe(-4800);
});
