// Assertion tests for the modulators from the filter resonance (CC 71) to initialFilterQ in an SF2 file.
// Such an instrument zone also gets a modulator to filterQOffset with the amount 0, which replaces the default one.
// So it has only the resonance of the file (SFe 4.0, section 9.2).
import { describe, expect, test } from "vitest";
import {
    type GeneratorType,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../src";
import { readBackSF2 } from "../utils/read_back";
import {
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";

const { filterQOffset, initialFilterQ, pan } = GeneratorTypes;
const { filterResonance } = MIDIControllers;
const { linear, switch: step } = ModulatorCurveTypes;

const resonance = (
    destination: GeneratorType,
    amount: number,
    source = new ModulatorSource()
) =>
    new Modulator(
        new ModulatorSource(filterResonance, linear, true, true),
        source,
        destination,
        amount
    );
const toQ = resonance(initialFilterQ, 200);
const replacement = resonance(
    filterQOffset,
    0,
    new ModulatorSource(filterResonance, step, true)
);

// The modulator is in the instrument zone and in the preset zone
function makeResonanceBank() {
    const bank = makeBank(sineSample(), {}, (zone) => {
        zone.addModulators([Modulator.copyFrom(toQ)]);
    });
    bank.presets[0].zones[0].addModulators([Modulator.copyFrom(toQ)]);
    return bank;
}
const zonesOf = ({ instruments, presets }: ReturnType<typeof makeBank>) => ({
    instrument: instruments[0].zones[0].modulators.map(String),
    preset: presets[0].zones[0].modulators.map(String)
});

describe("reading an SF2 file", () => {
    const bank = readBackSF2(makeResonanceBank());

    test("adds the modulator to the instrument zone, also only once the second time", () => {
        const expected = {
            instrument: [toQ, replacement].map(String),
            preset: [String(toQ)]
        };
        expect(zonesOf(bank)).toEqual(expected);
        expect(zonesOf(readBackSF2(bank))).toEqual(expected);
    });

    test("turns the default modulator off", () => {
        const synth = synthWith(bank);
        // 32 of 64 steps above the center, so half of both modulators
        synth.controllerChange(0, filterResonance, 96);
        synth.noteOn(0, 60, 100);
        const [voice] = voicesOf(synth, 60);
        expect(voice.modulatedGenerators[filterQOffset]).toBe(0);
        expect(voice.modulatedGenerators[initialFilterQ]).toBe(200);
    });

    // The next reader adds it again
    test("doesn't make it count as lost", () => {
        expect(bank.getSF2Losses()).toMatchObject({
            modulators: 0,
            addedModulators: 0
        });
    });

    test("adds nothing when the file has its own default modulators", () => {
        const other = makeResonanceBank();
        other.defaultModulators = other.defaultModulators.filter(
            (m) => m.destination !== pan
        );
        expect(zonesOf(readBackSF2(other))).toEqual(zonesOf(other));
    });
});
