// Assertion tests for a whole bank that is written and read again. It is the bank of the sound tests, whose sounds use
// Nearly everything that a bank can have.
import { describe, expect, test } from "vitest";
import {
    type BasicInstrument,
    type BasicPreset,
    type BasicSample,
    type BasicSoundBank,
    SoundBankLoader
} from "../../src";
import { makeTestBank } from "../sound/test_bank";
import { readBackSF2, readBackSFe } from "../utils/read_back";

const zonesOf = (element: BasicPreset | BasicInstrument) =>
    [element.globalZone, ...element.zones].map((zone) => ({
        keyRange: zone.keyRange,
        velRange: zone.velRange,
        generators: zone.generators.map(String),
        modulators: zone.modulators.map(String)
    }));
// By name, because the writer changes the order
const byName = <T extends BasicPreset | BasicInstrument | BasicSample>(
    list: T[],
    describeElement: (element: T) => unknown
) => Object.fromEntries(list.map((e) => [e.name, describeElement(e)]));

const contentOf = (bank: BasicSoundBank) => ({
    presets: byName(bank.presets, (preset) => ({
        patch: preset.toMIDIString(),
        instruments: preset.zones.map((zone) => zone.instrument.name),
        zones: zonesOf(preset)
    })),
    instruments: byName(bank.instruments, (instrument) => ({
        samples: instrument.zones.map((zone) => zone.sample.name),
        zones: zonesOf(instrument)
    })),
    samples: byName(bank.samples, (sample) => ({
        rate: sample.sampleRate,
        key: sample.originalKey,
        cents: sample.pitchCorrection,
        loop: [sample.loopStart, sample.loopEnd],
        length: sample.sampleLength,
        type: sample.sampleType,
        partner: sample.linkedSample?.name
    })),
    defaultModulators: bank.defaultModulators.map(String)
});

const bank = await makeTestBank();

test("no name is there twice, so everything is compared", () => {
    for (const list of [bank.presets, bank.instruments, bank.samples])
        expect(new Set(list.map((e) => e.name)).size).toBe(list.length);
});

test("SFe keeps everything", () => {
    expect(contentOf(readBackSFe(bank))).toEqual(contentOf(bank));
});

// SF2 can't store the SFe features, so they are lost the first time
describe("a bank that was SF2 stays the same", () => {
    const old = readBackSF2(bank);
    const content = contentOf(old);

    test("in SF2", () => {
        expect(contentOf(readBackSF2(old))).toEqual(content);
    });

    test("in SFe, and in SF2 after it", () => {
        const sfe = readBackSFe(old);
        expect(contentOf(sfe)).toEqual(content);
        expect(contentOf(readBackSF2(sfe))).toEqual(content);
    });
});

// DLS has no zones in its presets and only some of the generators
test("a bank that was DLS stays the same in DLS", () => {
    const readBackDLS = (b: BasicSoundBank) =>
        SoundBankLoader.fromArrayBuffer(b.writeDLS());
    const old = readBackDLS(bank);
    expect(old.presets).toHaveLength(bank.presets.length);
    expect(contentOf(readBackDLS(old))).toEqual(contentOf(old));
});
