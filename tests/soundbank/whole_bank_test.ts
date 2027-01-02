// Assertion tests for a whole bank that is copied, or written and read again. It is the bank of the sound tests, whose
// Sounds use nearly everything that a bank can have.
import { describe, expect, test } from "vitest";
import {
    type BasicInstrument,
    type BasicPreset,
    type BasicSample,
    BasicSoundBank,
    GeneratorLimits,
    GeneratorTypes,
    MIDIControllers,
    SoundBankLoader
} from "../../src";
import { makeTestBank } from "../sound/test_bank";
import { fromCC } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";

const readBackDLS = (bank: BasicSoundBank) =>
    SoundBankLoader.fromArrayBuffer(bank.writeDLS());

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
    // Each format sets its own version and engine
    info: {
        ...bank.soundBankInfo,
        version: undefined,
        soundEngine: undefined
    },
    presets: byName(bank.presets, (preset) => ({
        patch: preset.toMIDIString(),
        numbers: [preset.library, preset.genre, preset.morphology],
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
// The songs don't need these
Object.assign(bank.soundBankInfo, {
    engineer: "Engineer",
    product: "Product",
    copyright: "Copyright",
    comment: "Comment",
    creationDate: new Date(2026, 0, 2)
});
const [preset] = bank.presets;
preset.library = 1;
preset.genre = 2;
preset.morphology = 3;
const [sample] = bank.samples;
sample.sampleRate = 22_050;
sample.pitchCorrection = -10;
for (const zone of [
    preset.globalZone,
    preset.zones[0],
    bank.instruments[0].globalZone
]) {
    zone.velRange = { min: 1, max: 100 };
    zone.setGenerator(GeneratorTypes.coarseTune, 2);
    zone.addModulators([
        fromCC(MIDIControllers.modulationWheel, GeneratorTypes.fineTune, 50)
    ]);
}

test("no name is there twice, so everything is compared", () => {
    for (const list of [bank.presets, bank.instruments, bank.samples])
        expect(new Set(list.map((e) => e.name)).size).toBe(list.length);
});

test("a copy has everything", () => {
    expect(contentOf(BasicSoundBank.copyFrom(bank))).toEqual(contentOf(bank));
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
    const old = readBackDLS(bank);
    expect(old.presets).toHaveLength(bank.presets.length);
    expect(contentOf(readBackDLS(old))).toEqual(contentOf(old));
});

describe("a zone with every generator", () => {
    // Without the ranges and the links, which a zone sets on its own
    const types = Object.values(GeneratorTypes).filter(
        (type) =>
            GeneratorLimits[type].min < GeneratorLimits[type].max &&
            type !== GeneratorTypes.instrumentMSB &&
            type !== GeneratorTypes.sampleIDMSB
    );
    const full = makeBank(sineSample(), {}, (zone) => {
        for (const type of types) {
            // One step away from the default, because DLS can't store every value
            const { def, max } = GeneratorLimits[type];
            zone.setGenerator(type, def < max ? def + 1 : def - 1);
        }
    });
    // DLS moves them to the global zone
    const valueIn = (b: BasicSoundBank, type: (typeof types)[number]) => {
        const [{ globalZone, zones }] = b.instruments;
        return zones[0].getGenerator(type, globalZone.getGenerator(type, null));
    };
    const lostIn = (read: BasicSoundBank) =>
        types.filter((type) => valueIn(read, type) !== valueIn(full, type));
    const onlySFe = types.filter((type) => type > GeneratorTypes.endOper);

    test("keeps all of them in SFe", () => {
        expect(lostIn(readBackSFe(full))).toEqual([]);
    });

    test("only loses those of SFe in SF2", () => {
        expect(lostIn(readBackSF2(full))).toEqual(onlySFe);
    });

    test("also loses the sample offsets and the velocity in DLS", () => {
        expect(lostIn(readBackDLS(full))).toEqual([
            GeneratorTypes.startAddrsOffset,
            GeneratorTypes.endAddrOffset,
            GeneratorTypes.startAddrsCoarseOffset,
            GeneratorTypes.endAddrsCoarseOffset,
            GeneratorTypes.velocity,
            ...onlySFe
        ]);
    });
});
