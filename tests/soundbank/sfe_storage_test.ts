// Assertion tests for the generators and modulator destinations above endOper: only SFe banks have them.
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    type GeneratorType,
    GeneratorTypes,
    Modulator,
    ModulatorControllerSources,
    ModulatorSource,
    SoundBankLoader
} from "../../src";
import { makeBank, sineSample } from "../utils/render_bank";
import { readBackSF2, readBackSFe, testStorage } from "../utils/read_back";

const values: Partial<Record<GeneratorType, number>> = {
    [GeneratorTypes.filterType]: 2,
    [GeneratorTypes.vibLfoToAmplitude]: -400,
    [GeneratorTypes.vibLfoToFilterFc]: -2000,
    [GeneratorTypes.vibLfoToVolume]: 60,
    [GeneratorTypes.modLfoToAmplitude]: -700,
    [GeneratorTypes.gain]: 120,
    [GeneratorTypes.ignoreNoteOff]: 1,
    [GeneratorTypes.delayVoice]: -1200,
    [GeneratorTypes.fadeVibLFO]: -2400,
    [GeneratorTypes.fadeModLFO]: 0,
    [GeneratorTypes.vibLfoWaveform]: 1,
    [GeneratorTypes.modLfoWaveform]: 1,
    [GeneratorTypes.vibLfoStartPhase]: 90,
    [GeneratorTypes.modLfoStartPhase]: 270,
    [GeneratorTypes.maxFilterFc]: 9000,
    [GeneratorTypes.filterQOffset]: -29,
    [GeneratorTypes.decay2VolEnv]: 1200,
    [GeneratorTypes.sustain2VolEnv]: -200,
    [GeneratorTypes.delayModEnv2]: -6000,
    [GeneratorTypes.attackModEnv2]: -5000,
    [GeneratorTypes.holdModEnv2]: -4000,
    [GeneratorTypes.decayModEnv2]: -3000,
    [GeneratorTypes.sustainModEnv2]: 500,
    [GeneratorTypes.releaseModEnv2]: -2000,
    [GeneratorTypes.keyNumToModEnv2Hold]: 50,
    [GeneratorTypes.keyNumToModEnv2Decay]: -50,
    [GeneratorTypes.modEnv2ToPitch]: 1200,
    [GeneratorTypes.modEnv2ToFilterFc]: -3000,
    [GeneratorTypes.variationEffectsSend]: 300
};
const types = Object.keys(values).map(Number) as GeneratorType[];

const fromVelocity = (destination: GeneratorType, amount: number) =>
    new Modulator(
        new ModulatorSource(ModulatorControllerSources.noteOnVelocity),
        new ModulatorSource(),
        destination,
        amount
    );
const bank = makeBank(sineSample(), values, (zone, b) => {
    zone.addModulators([
        fromVelocity(GeneratorTypes.modEnv2ToPitch, 100),
        fromVelocity(GeneratorTypes.fineTune, 10)
    ]);
    b.defaultModulators = [
        fromVelocity(GeneratorTypes.maxFilterFc, -500),
        fromVelocity(GeneratorTypes.pan, 20)
    ];
});
const modulatorsIn = (b: BasicSoundBank) =>
    b.instruments[0].zones[0].modulators.map(String);

describe("the generators", () => {
    // The writer adds the other two itself
    test("are all in this test", () => {
        const { endOper, instrumentMSB, sampleIDMSB } = GeneratorTypes;
        const above = Object.values(GeneratorTypes).filter(
            (type) =>
                type > endOper && type !== instrumentMSB && type !== sampleIDMSB
        );
        expect(new Set(types)).toEqual(new Set(above));
    });

    testStorage(bank, types);
});

describe("the modulators", () => {
    test("are all in SFe", () => {
        const read = readBackSFe(bank);
        expect(modulatorsIn(read)).toEqual(modulatorsIn(bank));
        expect(read.defaultModulators.map(String)).toEqual(
            bank.defaultModulators.map(String)
        );
    });

    test("to an SFe destination aren't in SF2", () => {
        const read = readBackSF2(bank);
        expect(modulatorsIn(read)).toEqual([
            String(fromVelocity(GeneratorTypes.fineTune, 10))
        ]);
        const destinations = read.defaultModulators.map((m) => m.destination);
        expect(destinations).toContain(GeneratorTypes.pan);
        expect(destinations).not.toContain(GeneratorTypes.maxFilterFc);
    });
});

// An older SpessaSynth wrote such files
describe("a file that says SF2, but has the SFe generators", () => {
    const file = new Uint8Array(bank.writeSFe({ rf64: false }));
    const typeOf = (data: Uint8Array) =>
        String.fromCodePoint(...data.subarray(8, 12));

    test("is made from a file that says SFe4", () => {
        expect(typeOf(file)).toBe("SFe4");
    });

    test("loads without them", () => {
        const relabeled = file.slice();
        relabeled.set([0x73, 0x66, 0x62, 0x6b], 8); // "sfbk"
        const read = SoundBankLoader.fromArrayBuffer(relabeled.buffer);
        expect(read.instruments[0].zones[0].generators).toMatchObject([
            { type: GeneratorTypes.sampleModes, value: 1 },
            { type: GeneratorTypes.releaseVolEnv, value: -7200 }
        ]);
        const destinations = read.instruments[0].zones[0].modulators.map(
            (m) => m.destination
        );
        expect(destinations).toEqual([
            GeneratorTypes.invalid,
            GeneratorTypes.fineTune
        ]);
    });
});
