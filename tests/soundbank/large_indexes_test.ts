// Assertion tests for indexes above 65535. SF2 has 16 bits for them, the xdta list has the other 16.
// For the sample of a zone, SFe has the generator sampleIDMSB in front of sampleID (SFe 4.0, section 7.1.1).
import { describe, expect, test } from "vitest";
import {
    BasicInstrument,
    BasicSample,
    BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    SampleTypes,
    SoundBankLoader
} from "../../src";
import { fromCC } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import { chunkData, findChunk } from "../utils/sf2_file";

const { instrumentMSB, releaseVolEnv, sampleID, sampleIDMSB, sampleModes } =
    GeneratorTypes;
const WITHOUT_XDTA = { writeExtendedLimits: false };
const TOO_MANY = "modulators or samples than 16-bit indices allow";

test("SF2 has 65,536 modulators only with extended limits", () => {
    const COUNT = 32_768;
    const bank = makeBank(sineSample(), {}, (zone) => {
        const second = zone.parentInstrument.createZone(zone.sample);
        for (const z of [zone, second])
            z.addModulators(
                ...Array.from({ length: COUNT }, (_, i) =>
                    fromCC(
                        MIDIControllers.expression,
                        GeneratorTypes.pan,
                        i % 100
                    )
                )
            );
    });
    expect(() => bank.writeSF2(WITHOUT_XDTA)).toThrow(TOO_MANY);
    const { zones } = readBackSF2(bank).instruments[0];
    expect(zones.map((zone) => zone.modulators.length)).toEqual([COUNT, COUNT]);
});

describe("a bank with 65,537 samples", () => {
    const bank = new BasicSoundBank();
    const samples = Array.from({ length: 65_537 }, (_, i) => {
        const sample = new BasicSample(
            `Sample ${i}`,
            44_100,
            60,
            0,
            SampleTypes.monoSample,
            0,
            0
        );
        sample.setAudioData(new Float32Array(1), 44_100);
        return sample;
    });
    bank.samples = samples;

    test("can't link one to the last one in SF2 without extended limits", () => {
        samples[0].linkedSample = samples[65_536];
        samples[0].sampleType = SampleTypes.leftSample;
        expect(() => bank.writeSF2(WITHOUT_XDTA)).toThrow(TOO_MANY);
        samples[0].linkedSample = undefined;
        samples[0].sampleType = SampleTypes.monoSample;
    });

    test("can play the last one in SFe, but not in SF2", () => {
        const instrument = new BasicInstrument();
        instrument.createZone(samples[65_536]);
        // Its number would be negative with a sign
        instrument.createZone(samples[40_000]);
        bank.addInstruments([instrument]);
        expect(() => bank.writeSF2()).toThrow("65535");
        const { zones } = readBackSFe(bank).instruments[0];
        expect(zones.map((zone) => zone.sample.name)).toEqual([
            "Sample 65536",
            "Sample 40000"
        ]);
    });
});

describe("sampleIDMSB in a file", () => {
    // The first bank has these three generators in its zone, here they are replaced with other ones
    const file = new Uint8Array(makeBank(sineSample()).writeSFe());
    function zonesWith(generators: [number, number][]) {
        const changed = file.slice();
        const records = chunkData(changed, "igen", findChunk(changed, "pdta"));
        const view = new DataView(records.buffer, records.byteOffset);
        for (const [i, [type, value]] of generators.entries()) {
            view.setUint16(i * 4, type, true);
            view.setInt16(i * 4 + 2, value, true);
        }
        const bank = SoundBankLoader.fromArrayBuffer(changed.buffer);
        return bank.instruments[0].zones.map((zone) => ({
            sample: zone.sample.name,
            generators: zone.generators.map(({ type, value }) => [type, value])
        }));
    }
    const LOOP: [number, number] = [sampleModes, 1];
    const FIRST: [number, number] = [sampleID, 0];

    test("removes the zone when the bank doesn't have the sample", () => {
        expect(zonesWith([LOOP, [sampleIDMSB, 1], FIRST])).toEqual([]);
    });

    for (const [name, generators, expected] of [
        ["0 changes nothing", [LOOP, [sampleIDMSB, 0], FIRST], [LOOP]],
        [
            "only counts right in front of sampleID",
            [[sampleIDMSB, 1], LOOP, FIRST],
            [LOOP]
        ],
        [
            "isn't the same as instrumentMSB, which an instrument zone ignores",
            [LOOP, [instrumentMSB, 1], FIRST],
            [LOOP]
        ],
        [
            "is ignored after sampleID, like every generator there",
            [LOOP, FIRST, [sampleIDMSB, 1]],
            [LOOP]
        ],
        [
            "isn't there in SF2, which ignores the generators after sampleID too",
            [LOOP, FIRST, [releaseVolEnv, -1234]],
            [LOOP]
        ]
    ] satisfies [string, [number, number][], [number, number][]][])
        test(name, () => {
            expect(zonesWith(generators)).toEqual([
                { sample: "sine", generators: expected }
            ]);
        });
});
