// Assertion tests for the data entry (CC 6 and CC 38) of registered and non-registered parameters.
import { describe, expect, test } from "vitest";
import {
    GeneratorTypes,
    type MIDIController,
    MIDIControllers
} from "../../src";
import {
    controllerValue,
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";

const {
    attackTime,
    brightness,
    dataEntryLSB,
    dataEntryMSB,
    decayTime,
    filterResonance,
    nonRegisteredParameterLSB,
    nonRegisteredParameterMSB,
    registeredParameterLSB,
    registeredParameterMSB,
    releaseTime,
    vibratoDelay,
    vibratoDepth,
    vibratoRate
} = MIDIControllers;

test("either half sets an RPN, together with the other one", () => {
    const synth = synthWith();
    synth.controllerChange(0, registeredParameterMSB, 0);
    synth.controllerChange(0, registeredParameterLSB, 0);
    const { midiParameters } = synth.midiChannels[0];
    synth.controllerChange(0, dataEntryLSB, 50);
    expect(midiParameters.pitchWheelRange).toBe(0.5);
    synth.controllerChange(0, dataEntryMSB, 12);
    expect(midiParameters.pitchWheelRange).toBe(12.5);
});

// SFe 4.0, section 11.4. The Sound Canvas manuals say the same about CC 38
describe("the LSB does nothing for the NRPN of the", () => {
    for (const [name, lsb, controller] of [
        ["vibrato rate", 0x08, vibratoRate],
        ["vibrato depth", 0x09, vibratoDepth],
        ["vibrato delay", 0x0a, vibratoDelay],
        ["filter cutoff", 0x20, brightness],
        ["filter resonance", 0x21, filterResonance],
        ["attack time", 0x63, attackTime],
        ["decay time", 0x64, decayTime],
        ["release time", 0x66, releaseTime]
    ] as const)
        test(name, () => {
            const synth = synthWith();
            const value = () => controllerValue(synth, 0, controller);
            synth.controllerChange(0, nonRegisteredParameterMSB, 1);
            synth.controllerChange(0, nonRegisteredParameterLSB, lsb);
            synth.controllerChange(0, dataEntryLSB, 5);
            expect(value()).toBe(64);
            synth.controllerChange(0, dataEntryMSB, 100);
            expect(value()).toBe(100);
            synth.controllerChange(0, controller, 30);
            synth.controllerChange(0, dataEntryLSB, 6);
            expect(value()).toBe(30);
        });

    test("level of a drum", () => {
        const synth = synthWith();
        const [drum] = synth.midiChannels[9].drumParams.slice(36);
        synth.controllerChange(9, nonRegisteredParameterMSB, 0x1a);
        synth.controllerChange(9, nonRegisteredParameterLSB, 36);
        synth.controllerChange(9, dataEntryLSB, 5);
        expect(drum.level).toBe(120);
        synth.controllerChange(9, dataEntryMSB, 100);
        expect(drum.level).toBe(100);
    });
});

// The value of a generator during a note, after each of the controllers
function valuesAfter(
    generator: number,
    ...controllers: [MIDIController, number][]
) {
    const synth = synthWith(makeBank(sineSample()));
    synth.noteOn(0, 60, 100);
    const [{ modulatedGenerators }] = voicesOf(synth, 60);
    return controllers.map(([controller, value]) => {
        synth.controllerChange(0, controller, value);
        return modulatedGenerators[generator];
    });
}

describe("the data entry", () => {
    // SF2 section 9.6.3: the MSB applies it "with the most recently sent LSB message"
    test("of an SF2 NRPN is applied by its MSB, with the last LSB", () => {
        const { pan } = GeneratorTypes;
        expect(
            valuesAfter(
                pan,
                [nonRegisteredParameterMSB, 120],
                [nonRegisteredParameterLSB, pan],
                [dataEntryLSB, 100],
                [dataEntryMSB, 64],
                [dataEntryLSB, 50],
                [dataEntryMSB, 65]
            )
        ).toEqual([0, 0, 0, 100, 100, 128 + 50]);
    });

    test("of an SF2 NRPN also takes an LSB from before the selection", () => {
        const { pan } = GeneratorTypes;
        expect(
            valuesAfter(
                pan,
                [dataEntryLSB, 100],
                [nonRegisteredParameterMSB, 120],
                [nonRegisteredParameterLSB, pan],
                [dataEntryMSB, 64]
            )
        ).toEqual([0, 0, 0, 100]);
    });

    test("of an AWE32 NRPN is applied by both halves", () => {
        const { fineTune } = GeneratorTypes;
        expect(
            valuesAfter(
                fineTune,
                [nonRegisteredParameterMSB, 127],
                [nonRegisteredParameterLSB, 16],
                [dataEntryMSB, 64],
                [dataEntryLSB, 50]
            )
        ).toEqual([0, 0, 0, 50]);
    });
});
