// Assertion tests for what an SF2 file can't store (SFe 4.0, section 9.1) and the report about it (getSF2Losses).
// The sends, the vibrato and the default modulators have their own files.
import { describe, expect, test } from "vitest";
import {
    CustomCurve,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorSource
} from "../../src";
import { readBackSF2, zoneGenerator } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";

const { gain, pan, sampleModes } = GeneratorTypes;

const NO_LOSSES = {
    generators: 0,
    alternatingLoops: 0,
    modulators: 0,
    defaultModulators: 0,
    customCurves: 0,
    addedModulators: 0,
    sendAmounts: 0,
    bankNumbers: 0,
    sampleFormats: 0,
    silentSamples: 0
};
const makeCurve = () =>
    new CustomCurve([
        { x: 0, y: 0 },
        { x: 16_383, y: 16_384 }
    ]);

test("a bank without SFe features loses nothing, also after it was SF2", () => {
    const bank = makeBank(sineSample());
    expect(bank.getSF2Losses()).toEqual(NO_LOSSES);
    expect(readBackSF2(bank).getSF2Losses()).toEqual(NO_LOSSES);
});

test("generators, alternating loops, modulators and custom curves are counted", () => {
    const curve = makeCurve();
    const bank = makeBank(
        sineSample(),
        { [sampleModes]: 4, [gain]: 30 },
        (zone, b) => {
            b.addCustomCurves([curve]);
            zone.addModulators([
                new Modulator(
                    new ModulatorSource(
                        MIDIControllers.undefinedCC20,
                        curve,
                        true
                    ),
                    new ModulatorSource(),
                    pan,
                    100
                )
            ]);
        }
    );
    expect(bank.getSF2Losses()).toEqual({
        ...NO_LOSSES,
        generators: 1,
        alternatingLoops: 1,
        modulators: 1,
        customCurves: 1
    });
});

// A bank from SF2 has the two curves of the default modulators
test("a custom curve is counted, also when nothing uses it", () => {
    const bank = makeBank(sineSample(), {}, (_, b) => {
        b.addCustomCurves([makeCurve()]);
    });
    expect(bank.getSF2Losses()).toEqual({ ...NO_LOSSES, customCurves: 1 });
    expect(readBackSF2(bank).customCurves).toHaveLength(2);
});

test("a bank LSB is counted, because SF2 has only one bank number", () => {
    const bank = makeBank(sineSample());
    bank.presets[0].bankLSB = 5;
    expect(bank.getSF2Losses()).toEqual({ ...NO_LOSSES, bankNumbers: 1 });
});

describe("the sample mode", () => {
    for (const [name, value, stored] of [
        ["3 stays 3", 3, 3],
        ["4, the alternating loop, becomes a forward loop", 4, 1],
        ["5, which doesn't exist, becomes 0", 5, 0]
    ] as const)
        test(name, () => {
            const bank = makeBank(sineSample(), {}, (zone) => {
                // Like a value from a file, without its limits
                zone.setGenerator(sampleModes, value, false);
            });
            expect(zoneGenerator(readBackSF2(bank), sampleModes)).toBe(stored);
        });
});
