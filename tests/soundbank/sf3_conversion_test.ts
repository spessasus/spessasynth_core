// Assertion tests for a bank with compressed samples. The rules for writing SF2 (SFe 4.0, section 9.1) are the same in
// SF3, and SFe still has everything.
import { describe, expect, test } from "vitest";
import {
    AudioFiles,
    BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    SoundBankLoader
} from "../../src";
import { encodeVorbis } from "../utils/encode_vorbis";
import { loudest } from "../utils/measure_audio";
import { fromCC, vibrato } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import {
    makeBank,
    noiseSample,
    SAMPLE_RATE,
    sineSample
} from "../utils/render_bank";
import { chunkData } from "../utils/sf2_file";

const {
    chorusEffectsSend,
    initialAttenuation,
    reverbEffectsSend,
    vibLfoToVolume
} = GeneratorTypes;
const { chorusDepth, modulationWheel, reverbDepth } = MIDIControllers;

// With two samples, the smpl chunk has more than one stream
const bank = makeBank(
    sineSample(),
    { [initialAttenuation]: 120 },
    (zone, b) => {
        const noise = noiseSample();
        b.addSamples([noise]);
        zone.parentInstrument.createZone(noise);
        zone.addModulators([
            fromCC(reverbDepth, reverbEffectsSend, 1000),
            // SF2 can't store it exactly
            fromCC(chorusDepth, chorusEffectsSend, 503),
            vibrato(1600),
            // SF2 doesn't have the destination
            fromCC(modulationWheel, vibLfoToVolume, 100)
        ]);
    }
);
bank.presets[0].zones[0].setGenerator(initialAttenuation, 60);

const contentOf = (b: BasicSoundBank) => ({
    instrumentGenerators: b.instruments[0].zones[0].generators.map(String),
    presetGenerators: b.presets[0].zones[0].generators.map(String),
    modulators: b.instruments[0].zones[0].modulators.map(String),
    defaultModulators: b.defaultModulators.map(String),
    samples: b.samples.map(
        ({ name, loopStart, loopEnd, sampleRate, sampleLength }) =>
            `${name} ${loopStart} ${loopEnd} ${sampleRate} ${sampleLength}`
    )
});
// The same bank with uncompressed samples
const plainSF2 = readBackSF2(bank);
const plainSFe = readBackSFe(bank);
const plainSize = bank.writeSF2().byteLength;
const losses = bank.getSF2Losses();

await BasicSoundBank.ready;
for (const sample of bank.samples)
    sample.setRawData(
        await encodeVorbis([sample.getAudioData()], sample.sampleRate),
        sample.sampleLength
    );

test("compressing the samples loses nothing more", () => {
    expect(losses).toMatchObject({ modulators: 1, sendAmounts: 1 });
    expect(bank.getSF2Losses()).toEqual(losses);
});

for (const [name, file, version, type, plain, amounts, lost] of [
    [
        "SF3",
        bank.writeSF3(),
        "3.0",
        "sf2",
        plainSF2,
        [1000, 505, 1600],
        plainSF2.getSF2Losses()
    ],
    [
        "SFe",
        bank.writeSFe(),
        "4.0",
        "sfe",
        plainSFe,
        [1000, 503, 1600, 100],
        losses
    ]
] as const)
    describe(`an ${name} file`, () => {
        const read = SoundBankLoader.fromArrayBuffer(file);

        test(`has the version ${version}`, () => {
            const { major, minor } = read.soundBankInfo.version;
            expect(`${major}.${minor}`).toBe(version);
            expect(read.type).toBe(type);
        });

        test("has the compressed samples", () => {
            const smpl = chunkData(new Uint8Array(file), "smpl");
            expect(String.fromCodePoint(...smpl.slice(0, 4))).toBe("OggS");
            expect(file.byteLength).toBeLessThan(plainSize);
            for (const sample of read.samples)
                expect(AudioFiles.isCompressed(sample.getRawData())).toBe(true);
        });

        test("has the same content as one with uncompressed samples", () => {
            const [{ modulators }] = read.instruments[0].zones;
            expect(modulators.map((m) => m.transformAmount)).toEqual(amounts);
            expect(contentOf(read)).toEqual(contentOf(plain));
            expect(read.getSF2Losses()).toEqual(lost);
        });

        test("plays its samples", () => {
            for (const sample of read.samples) {
                const audio = sample.getAudioData();
                expect(audio).toHaveLength(SAMPLE_RATE);
                expect(loudest(audio, 0, 1)).toBeGreaterThan(0.4);
            }
        });
    });
