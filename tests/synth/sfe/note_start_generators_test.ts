// Assertion tests for the generators that a voice reads once, when it starts (SFe 4.0, section 7.1).
import { describe, expect, test } from "vitest";
import {
    BasicSample,
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers,
    type Modulator,
    SampleTypes
} from "../../../src";
import { fixed, fromCC } from "../../utils/modulators";
import {
    makeBank,
    SAMPLE_RATE,
    sineSample,
    synthWith,
    voicesOf
} from "../../utils/render_bank";

const {
    exclusiveClass,
    keyNum,
    overridingRootKey,
    sampleModes,
    startAddrsCoarseOffset,
    startAddrsOffset
} = GeneratorTypes;
const { generalPurposeController1 } = MIDIControllers;

function voiceWith(
    generators: Partial<Record<GeneratorType, number>>,
    modulators: Modulator[] = [],
    sample = sineSample()
) {
    const bank = makeBank(sample, generators, (zone) => {
        zone.addModulators(...modulators);
    });
    const synth = synthWith(bank);
    // Half
    synth.controllerChange(0, generalPurposeController1, 64);
    synth.noteOn(0, 60, 100);
    return voicesOf(synth, 60)[0];
}

test("modulators to those that aren't plain values are ignored", () => {
    const voice = voiceWith({ [sampleModes]: 0, [exclusiveClass]: 5 }, [
        fixed(sampleModes, 1),
        fixed(exclusiveClass, 3),
        fixed(overridingRootKey, 61),
        fixed(keyNum, 30)
    ]);
    expect(voice).toMatchObject({
        loopingMode: 0,
        exclusiveClass: 5,
        rootKey: 69,
        targetKey: 60
    });
});

describe("the start offset", () => {
    test("can be modulated", () => {
        const voice = voiceWith({}, [fixed(startAddrsOffset, 100)]);
        expect(voice.wavetable.cursor).toBe(100);
    });

    test("is rounded toward 0", () => {
        const voice = voiceWith({}, [
            fromCC(generalPurposeController1, startAddrsOffset, 101)
        ]);
        expect(voice.wavetable.cursor).toBe(50);
    });

    // The limits are for each of the two generators, not for their sum
    test("can be negative when the coarse one is positive", () => {
        const sample = new BasicSample(
            "long",
            SAMPLE_RATE,
            60,
            0,
            SampleTypes.monoSample,
            0,
            70_000
        );
        sample.setAudioData(new Float32Array(70_000).fill(0.5), SAMPLE_RATE);
        const voice = voiceWith(
            { [startAddrsCoarseOffset]: 1, [startAddrsOffset]: -100 },
            [],
            sample
        );
        expect(voice.wavetable.cursor).toBe(32_668);
    });
});
