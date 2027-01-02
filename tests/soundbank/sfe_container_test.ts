// Reading SFe files: form types, sample containers and addresses (SFe 4.0, sections 3 to 6)
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { StbVorbis } from "stb-vorbis";
import {
    AudioFiles,
    type BasicSample,
    BasicSoundBank,
    GeneratorTypes,
    InterpolationTypes,
    Modulator,
    CustomCurve,
    ModulatorSource,
    type SoundBankLoadOptions,
    SoundBankLoader,
    SpessaLog,
    SpessaSynthProcessor
} from "../../src";
import { DownloadableSoundsSample } from "../../src/soundbank/downloadable_sounds/sample";
import { RIFFChunk } from "../../src/utils/riff_chunk";
import { loudest } from "../utils/measure_audio";
import { note, render, renderLeft } from "../utils/render_bank";
import { encodeSquareWave } from "../utils/encode_vorbis";
import { getOggPages, setOggPosition } from "../utils/ogg_pages";
import { warningsOf } from "../utils/warnings_of";
import {
    buildTestFile,
    buildWAV,
    inspectWAV,
    joinBytes,
    packContainers,
    type TestFileOptions,
    type TestSampleHeader
} from "./sfe_file_builder";

SpessaLog.setLogLevel(false, false, false);
await BasicSoundBank.ready;

const load = (
    options: TestFileOptions,
    loadOptions?: Partial<SoundBankLoadOptions>
) => SoundBankLoader.fromArrayBuffer(buildTestFile(options), loadOptions);

// Loads a bank with one sample per container
const loadBank = (
    containers: Uint8Array[],
    header: Partial<TestSampleHeader> = {},
    loadOptions?: Partial<SoundBankLoadOptions>
) => {
    const { smpl, headers } = packContainers(containers);
    return load(
        { smpl, samples: headers.map((h) => ({ ...h, ...header })) },
        loadOptions
    );
};

// The format of the 16-bit points or the WAV file of a sample
const formatOf = (sample: BasicSample) => {
    const rawData = sample.getRawData();
    return rawData && AudioFiles.getFormat(rawData);
};

const bytesOf = (points: ArrayBufferView) =>
    new Uint8Array(points.buffer, points.byteOffset, points.byteLength);
const s16 = (...values: number[]) => bytesOf(new Int16Array(values));
const s32 = (...values: number[]) => bytesOf(new Int32Array(values));
const f32 = (...values: number[]) => bytesOf(new Float32Array(values));

const wav16 = buildWAV(1, 16, s16(0, 16_384, -32_768, 8192));
const wav16Points = [0, 0.5, -1, 0.25];
const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0, 1, 2, 3, 4]);

// A square wave overshoots full scale when it is encoded
const monoVorbis = await encodeSquareWave(1, 1);
const stereoVorbis = await encodeSquareWave(2, 1);

describe("before the decoder is ready", () => {
    // It is ready by now, so we make it fail like one that isn't. Compressed data then fails like any other
    // Decode and that is remembered, since awaiting BasicSoundBank.ready is the caller's job. The error says so
    beforeEach(() => {
        vi.spyOn(StbVorbis, "decode").mockImplementation(() => {
            throw new Error("The decoder isn't ready");
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    test("compressed data fails like any other, and SF2 stores silence", () => {
        const bank = loadBank([mp3]);
        expect(() => bank.samples[0].getAudioData()).toThrow(
            "BasicSoundBank.ready"
        );
        bank.writeSF2();
        expect(bank.getSF2Losses().silentSamples).toBe(1);
        bank.presets[0].preload(60, 60);
    });

    test("a WAV file that can't be decoded fails the same way, with one warning", () => {
        const bank = loadBank([buildWAV(2, 16, s16(1, 2, 3, 4))]);
        const warnings = warningsOf(() => {
            bank.writeSF2();
            bank.writeDLS();
            bank.getSF2Losses();
        });
        expect(bank.getSF2Losses().silentSamples).toBe(1);
        expect(
            warnings.filter((w) => w.includes("decoding error"))
        ).toHaveLength(1);
    });

    test("a stream stays silent after the decoder is ready, until it gets new data", () => {
        const [stream] = loadBank([monoVorbis]).samples;
        expect(() => stream.getAudioData()).toThrow("BasicSoundBank.ready");
        vi.restoreAllMocks();
        expect(() => stream.getAudioData()).toThrow();
        stream.setRawData(monoVorbis, stream.sampleLength);
        expect(() => stream.getAudioData()).not.toThrow();
    });
});

describe("form types", () => {
    const { smpl, headers: samples } = packContainers([wav16]);
    const file = { smpl, samples };

    test("SFe4 with version 4 is an SFe file", () => {
        expect(load(file).type).toBe("sfe");
    });

    test("a higher minor version loads", () => {
        expect(load({ ...file, minor: 7 }).type).toBe("sfe");
    });

    test("64-bit chunk sizes load", () => {
        const bank = load({ ...file, magic: "RIFS" });
        expect(bank.type).toBe("sfe");
        expect([...bank.samples[0].getAudioData()]).toEqual(wav16Points);
    });

    for (const major of [2, 3, 5]) {
        test(`SFe4 with version ${major} is rejected`, () => {
            expect(() => load({ ...file, major })).toThrow(
                `SFe version ${major}.0`
            );
        });
    }

    test("the case of SFe4 matters, and the error names it", () => {
        expect(() => load({ ...file, form: "sfe4" })).toThrow("SFe4");
    });

    test("the ROM chunks are ignored", () => {
        const { soundBankInfo } = load({
            ...file,
            info: [
                ["irom", new Uint8Array([0x52, 0x4f, 0x4d, 0])],
                ["iver", new Uint8Array([1, 0, 2, 0])]
            ]
        });
        expect(soundBankInfo.romInfo).toBeUndefined();
        expect(soundBankInfo.romVersion).toBeUndefined();
    });

    // Raw samples, as in SoundFont 2
    const raw = {
        smpl: new Uint8Array(400),
        samples: [{ start: 0, end: 100 }]
    };
    const isfe: [string, Uint8Array][] = [
        ["LIST", new Uint8Array([0x49, 0x53, 0x46, 0x65])]
    ];
    for (const magic of ["RIFF", "RIFS"] as const) {
        test(`a ${magic} sfen file with an ISFe list is read as SoundFont 2`, () => {
            expect(load({ ...raw, magic, form: "sfen", info: isfe }).type).toBe(
                "sf2"
            );
        });

        test(`a ${magic} sfen file without it is refused as an old draft`, () => {
            expect(() => load({ ...raw, magic, form: "sfen" })).toThrow(
                "older"
            );
        });
    }

    test("sfen with a version below 4 is read as SoundFont 2", () => {
        expect(load({ ...raw, form: "sfen", major: 2 }).type).toBe("sf2");
    });

    test("an sfbk file with 64-bit chunk sizes is read as SoundFont 2", () => {
        expect(load({ ...raw, magic: "RIFS", form: "sfbk" }).type).toBe("sf2");
    });
});

describe("WAV formats", () => {
    const formats: [string, Uint8Array, number[], string][] = [
        [
            "8-bit",
            buildWAV(1, 8, new Uint8Array([128, 255, 0])),
            [0, 127 / 128, -1],
            "u8"
        ],
        ["16-bit", wav16, wav16Points, "s16le"],
        [
            "24-bit",
            buildWAV(
                1,
                24,
                new Uint8Array([1, 0, 0, 255, 255, 255, 0, 0, 128])
            ),
            [1 / 8_388_608, -1 / 8_388_608, -1],
            "s24le"
        ],
        [
            "float",
            buildWAV(3, 32, f32(1.5, -2, NaN, Infinity)),
            [1.5, -2, 0, 0],
            "f32le"
        ]
    ];
    for (const [name, wav, points, format] of formats) {
        test(`${name} samples keep the WAV file, and can decode it again`, () => {
            const [sample] = loadBank([wav]).samples;
            expect(sample.getRawData()).toEqual(wav);
            expect(formatOf(sample)).toBe(format);
            expect([...sample.getAudioData()]).toEqual(points);
            expect(sample.releaseDecoded()).toBe(true);
            expect([...sample.getAudioData()]).toEqual(points);
        });
    }

    test("WAVE_FORMAT_EXTENSIBLE uses the format in SubFormat", () => {
        const [sample] = loadBank([
            buildWAV(3, 32, f32(0.25), { extensible: true })
        ]).samples;
        expect([...sample.getAudioData()]).toEqual([0.25]);
    });

    test("the rate inside the WAV file is ignored", () => {
        const [sample] = loadBank([wav16], { rate: 22_050 }).samples;
        expect(sample.sampleRate).toBe(22_050);
    });

    // The decoded audio of a large bank takes a lot of memory
    test("counting the SF2 losses and writing SF2 or DLS keep no decoded copy", () => {
        const bank = loadBank(formats.map(([, wav]) => wav));
        bank.getSF2Losses();
        bank.writeSF2();
        bank.writeDLS();
        expect(bank.samples.map((s) => s.isDecoded)).toEqual(
            formats.map(() => false)
        );
    });

    test("SF2 stores 16-bit points as they are, without decoding them", () => {
        const bank = SoundBankLoader.fromArrayBuffer(
            BasicSoundBank.getSampleSoundBankFile()
        );
        const [sample] = bank.samples;
        const getPlayableAudio = vi.spyOn(sample, "getPlayableAudio");
        const [written] = SoundBankLoader.fromArrayBuffer(
            bank.writeSF2()
        ).samples;
        expect(getPlayableAudio).not.toHaveBeenCalled();
        expect(sample.getRawData()).toBeInstanceOf(Int16Array);
        expect(written.getRawData()).toEqual(sample.getRawData());
    });

    test("counting the SF2 losses keeps the audio that samples held before", () => {
        // An 8-bit sample has to be converted for SF2. New audio would be lost
        const bank = loadBank([buildWAV(1, 8, new Uint8Array(4)), wav16]);
        const [held, edited] = bank.samples;
        held.getAudioData();
        edited.setAudioData(new Float32Array(1000).fill(0.5), 44_100);
        expect(bank.getSF2Losses().silentSamples).toBe(0);
        expect(held.isDecoded).toBe(true);
        expect(edited.isDecoded).toBe(true);
    });
});

describe("DLS samples", () => {
    // Reads a wave of a DLS file. It has the same chunks as a WAV file
    const readWave = (wav: Uint8Array) => {
        const wave = RIFFChunk.write("wave", wav.subarray(12), false, true);
        wave.currentIndex = 0;
        return DownloadableSoundsSample.read(RIFFChunk.read(wave));
    };
    // The sample of the wave in a bank, and the same one after SFe saved it
    const addWave = (wav: Uint8Array) => {
        const bank = loadBank([wav16]);
        readWave(wav).toSFSample(bank);
        const saved = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
        return [bank.samples[1], saved.samples[1]];
    };
    const adpcm = buildWAV(2, 4, new Uint8Array(64));

    test("a 24-bit sample can be decoded again, and stays 24-bit in SFe", () => {
        const [sample, saved] = addWave(
            buildWAV(1, 24, new Uint8Array([1, 2, 3, 0xfe, 0xff, 0xff]))
        );
        const points = [0x03_02_01 / 0x80_00_00, -2 / 0x80_00_00];
        expect([...sample.getAudioData()]).toEqual(points);
        expect(sample.releaseDecoded()).toBe(true);
        expect([...sample.getAudioData()]).toEqual(points);
        expect(formatOf(saved)).toBe("s24le");
        expect([...saved.getAudioData()]).toEqual(points);
    });

    test("a 32-bit sample is saved as floats", () => {
        const [, saved] = addWave(buildWAV(1, 32, s32(0x1_23_00, -256)));
        expect(formatOf(saved)).toBe("f32le");
        expect([...saved.getAudioData()]).toEqual([
            0x1_23_00 / 2 ** 31,
            -256 / 2 ** 31
        ]);
    });

    test("an A-law sample is saved as 16-bit", () => {
        const [, saved] = addWave(buildWAV(6, 8, new Uint8Array([0x2a, 0x55])));
        expect(formatOf(saved)).toBe("s16le");
        expect([...saved.getAudioData()]).toEqual([
            -32_256 / 32_768,
            -8 / 32_768
        ]);
    });

    for (const [name, wav] of [
        ["an ADPCM", adpcm],
        ["a stereo", buildWAV(1, 16, s16(1, 2, 3, 4), { channels: 2 })]
    ] as const) {
        test(`${name} sample keeps its wave and its rate, and plays as silence`, () => {
            for (const sample of addWave(wav)) {
                // The size of the RIFF chunk is filled in
                expect(sample.getRawData()?.subarray(12)).toEqual(
                    wav.subarray(12)
                );
                expect(AudioFiles.isCompressed(sample.getRawData())).toBe(true);
                expect(() => sample.getAudioData()).toThrow();
                expect(sample.sampleRate).toBe(12_345);
            }
        });

        test(`${name} sample says so when it's loaded`, () => {
            expect(warningsOf(() => addWave(wav))).toContainEqual(
                expect.stringContaining("plays as silence")
            );
        });
    }

    test("a stereo sample keeps its length", () => {
        const wav = buildWAV(1, 16, s16(1, 2, 3, 4), { channels: 2 });
        expect(addWave(wav).map((s) => s.sampleLength)).toEqual([2, 2]);
    });

    // Like the waves of a damaged copy of a bank, which have zeros where the data chunk should be
    test("a sample whose wave has no data chunk keeps the rate of its fmt chunk", () => {
        const formatOnly = buildWAV(1, 16, new Uint8Array(0)).subarray(
            0,
            12 + 8 + 16
        );
        expect(addWave(formatOnly)[0].sampleRate).toBe(12_345);
    });

    test("a wave that was read writes the same list again", () => {
        const list = RIFFChunk.write("wave", adpcm.subarray(12), false, true);
        expect([...joinBytes(...readWave(adpcm).write())]).toEqual([...list]);
    });

    test("a sample made for writing keeps the rate and turns back into the same sample", () => {
        const bank = loadBank([wav16], { rate: 12_345 });
        const wave = DownloadableSoundsSample.fromSFSample(bank.samples[0]);
        expect(wave.sampleRate).toBe(12_345);
        wave.toSFSample(bank);
        expect([...bank.samples[1].getAudioData()]).toEqual(wav16Points);
    });
});

describe("empty samples", () => {
    test("they stay empty in SFe and don't play", async () => {
        const bank = load({
            form: "sfbk",
            smpl: new Uint8Array(8),
            samples: [
                { start: 2, end: 2 },
                // An SF3 stream without any data
                { start: 0, end: 0, type: 0x11 }
            ]
        });
        const file = bank.writeSFe();
        expect(warningsOf(() => SoundBankLoader.fromArrayBuffer(file))).toEqual(
            []
        );
        // The 16-bit points become a WAV file without points, and the SF3 stream stays empty
        const [points, stream] = SoundBankLoader.fromArrayBuffer(file).samples;
        expect(points.sampleLength).toBe(0);
        expect(formatOf(points)).toBe("s16le");
        expect(stream.sampleLength).toBe(0);
        expect(stream.getRawData()).toHaveLength(0);
        expect(AudioFiles.isCompressed(stream.getRawData())).toBe(true);
        const audio = await renderLeft(bank, note(0, 1, 60), 0.5);
        expect(loudest(audio, 0, 0.5)).toBe(0);
    });

    // Such a sample can be a key that ends another note of its exclusive class.
    // A sample that is played as silence starts no voice, but its zone still does that (SFe 4.0, section 6.3)
    for (const [name, silent, data] of [
        ["without points", { start: 5, end: 5 }, undefined],
        ["with a rate of 0", { start: 0, end: 44_000, rate: 0 }, undefined],
        // With a length, so the voice tries to decode it
        ["that can't be decoded", { start: 0, end: 100 }, mp3]
    ] as const) {
        test(`a sample ${name} still ends other notes of its exclusive class`, async () => {
            const bank = load({
                form: "sfbk",
                smpl: s16(...new Array<number>(44_100).fill(16_384)),
                samples: [{ start: 0, end: 44_000 }, silent]
            });
            if (data) bank.samples[1].setRawData(data, 100);
            const [long, short] = bank.instruments[0].zones;
            for (const [zone, key] of [
                [long, 60],
                [short, 62]
            ] as const) {
                zone.keyRange = { min: key, max: key };
                zone.setGenerator(GeneratorTypes.exclusiveClass, 1);
            }
            const { left, voicesAtEnd } = await render(
                bank,
                [...note(0, 1, 60), ...note(0.2, 0.3, 62)],
                0.6
            );
            expect(left[4410]).not.toBe(0);
            expect(left.slice(-441).every((v) => v === 0)).toBe(true);
            expect(voicesAtEnd).toBe(0);
        });
    }
});

// A reader may decode them (section 6.3), and a writer converts what it can decode to a format that SFe lists
describe("WAV formats that SFe doesn't list", () => {
    for (const [name, wav, format, points] of [
        [
            "32-bit integers",
            buildWAV(1, 32, s32(2 ** 30, -(2 ** 31))),
            "f32le",
            [0.5, -1]
        ],
        [
            "64-bit floats",
            buildWAV(3, 64, bytesOf(new Float64Array([0.25, -1]))),
            "f32le",
            [0.25, -1]
        ],
        [
            "A-law points",
            buildWAV(6, 8, new Uint8Array([0xd5, 0x2a])),
            "s16le",
            [8 / 32_768, -32_256 / 32_768]
        ]
    ] as const) {
        test(`${name} play, and SFe saves them as ${format}`, () => {
            const bank = loadBank([wav], { length: 2 });
            const [saved] = SoundBankLoader.fromArrayBuffer(
                bank.writeSFe()
            ).samples;
            expect([...bank.samples[0].getAudioData()]).toEqual(points);
            expect(formatOf(saved)).toBe(format);
            expect([...saved.getAudioData()]).toEqual(points);
        });
    }
});

describe("samples that play as silence", () => {
    const bad: [string, Uint8Array][] = [
        ["stereo", buildWAV(1, 16, s16(1, 2, 3, 4), { channels: 2 })],
        ["MP3", mp3],
        ["raw data", s16(9000, 9000, 9000, 9000, 9000, 9000, 9000, 9000)],
        ["a broken Ogg stream", new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2])]
    ];

    test("the samples around them still play", () => {
        const samples = loadBank([wav16, ...bad.map(([, b]) => b), wav16], {
            length: 4,
            loopStart: 1,
            loopEnd: 0xff_ff_ff_ff
        }).samples;
        for (const [i, [name]] of bad.entries())
            expect(() => samples[i + 1].getAudioData(), name).toThrow();
        expect([...samples[0].getAudioData()]).toEqual(wav16Points);
        expect([...samples[5].getAudioData()]).toEqual(wav16Points);
    });

    // ADPCM, with a length in its fact chunk: "fact", a size of 4 and 100 points
    const adpcm = buildWAV(2, 4, new Uint8Array(64), {
        before: new Uint8Array([
            0x66, 0x61, 0x63, 0x74, 4, 0, 0, 0, 100, 0, 0, 0
        ])
    });
    const inSF3 = (smpl: Uint8Array): TestFileOptions => ({
        form: "sfbk",
        smpl,
        samples: [{ start: 0, end: smpl.length, type: 0x11 }]
    });
    const inSFe: TestFileOptions = {
        smpl: adpcm,
        samples: [{ start: 0, end: adpcm.length }]
    };
    for (const [name, file] of [
        ["an SF3 sample whose length core can't read", inSF3(mp3)],
        ["an SF3 sample with a length that core can't play", inSF3(adpcm)],
        ["an SFe sample with a length that core can't play", inSFe]
    ] as const) {
        test(`${name} says so when it's loaded`, () => {
            expect(warningsOf(() => load(file))).toContainEqual(
                expect.stringContaining("plays as silence")
            );
        });
    }

    // The data is dropped right after loading, on purpose
    test("they say nothing when the bank is loaded without sample data", () => {
        for (const smpl of [adpcm, mp3])
            expect(
                warningsOf(() => load(inSF3(smpl), { sampleData: false }))
            ).not.toContainEqual(expect.stringContaining("plays as silence"));
    });

    test("the error for MP3 doesn't name Ogg Vorbis", () => {
        expect(() => AudioFiles.decode(mp3)).toThrow(
            /^Invalid or unsupported compressed data\.$/
        );
    });

    const bank = loadBank([wav16, ...bad.map(([, b]) => b)], {
        length: 4,
        loopStart: 1,
        loopEnd: 5000
    });
    const saved = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
    const versionOf = (file: ArrayBuffer) =>
        new Uint8Array(file)[Buffer.from(file).indexOf("ifil") + 8];

    // Later versions of the format may be able to play them, so they survive opening and saving
    test("they are kept, and written back unchanged to SFe", () => {
        for (const { samples } of [bank, saved])
            for (const [i, [name, container]] of bad.entries()) {
                expect(samples[i + 1].getRawData(), name).toEqual(container);
                expect(samples[i + 1], name).toMatchObject({
                    sampleLength: 4,
                    loopEnd: 5000
                });
            }
    });

    // The SF3 flag allows any kind of compression, so another player may be able to decode them
    test("SF3 gets them unchanged too, marked as compressed", () => {
        const file = saved.writeSF3();
        expect(versionOf(file)).toBe(3);
        const { samples } = SoundBankLoader.fromArrayBuffer(file);
        for (const [i, [name, container]] of bad.entries()) {
            const rawData = samples[i + 1].getRawData();
            expect(rawData, name).toEqual(container);
            expect(AudioFiles.isCompressed(rawData), name).toBe(true);
        }
    });

    test("SF2 gets one silent point for each, counted as a loss", () => {
        const file = saved.writeSF2();
        expect(versionOf(file)).toBe(2);
        const { samples } = SoundBankLoader.fromArrayBuffer(file);
        for (const [i, [name]] of bad.entries()) {
            expect([...samples[i + 1].getAudioData()], name).toEqual([0]);
            expect(samples[i + 1], name).toMatchObject({
                loopStart: 0,
                loopEnd: 0
            });
        }
        expect(saved.getSF2Losses()).toMatchObject({
            silentSamples: bad.length,
            sampleFormats: 0
        });
    });

    test("each of them is decoded once until it gets new data", () => {
        const again = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
        const warnings = warningsOf(() => {
            again.getSF2Losses();
            again.writeSF2();
            again.writeSF2();
        });
        expect(
            warnings.filter((w) => w.startsWith("Sample decoding error"))
        ).toHaveLength(bad.length);
    });

    // DLS carries 16-bit PCM, so the stereo wave is kept with its loop
    test("DLS gets silence without a loop, except for the stereo wave that it keeps", () => {
        const looped = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
        const { zones } = looped.instruments[0];
        for (const zone of zones)
            zone.setGenerator(GeneratorTypes.sampleModes, 1);
        const { samples, instruments } = SoundBankLoader.fromArrayBuffer(
            looped.writeDLS()
        );
        const stereo = inspectWAV(samples[1].getRawData());
        expect(stereo.channels).toBe(2);
        expect(stereo.data).toEqual(s16(1, 2, 3, 4));
        for (const [i, [name]] of bad.entries()) {
            if (i === 0) continue;
            expect([...samples[i + 1].getAudioData()], name).toEqual([0]);
            expect(samples[i + 1].loopEnd, name).toBe(0);
        }
        expect(
            instruments[0].zones.map((z) =>
                z.getGenerator(GeneratorTypes.sampleModes, 0)
            )
        ).toEqual([1, 1, 0, 0, 0]);
    });

    test("a container outside the smpl chunk becomes empty, also when saved again", () => {
        const { smpl, headers } = packContainers([wav16, wav16]);
        const outside = load({
            smpl,
            samples: [
                headers[0],
                { start: headers[1].start, end: headers[1].end + 1 },
                { start: headers[1].end, end: headers[1].start }
            ]
        });
        const again = SoundBankLoader.fromArrayBuffer(outside.writeSFe());
        for (const { samples } of [outside, again]) {
            expect(
                [...samples[0].getAudioData()],
                "the other sample still plays"
            ).toEqual(wav16Points);
            for (const sample of samples.slice(1)) {
                expect(sample.getRawData()).toHaveLength(0);
                expect(sample.sampleLength).toBe(0);
                expect(() => sample.getAudioData()).toThrow();
            }
        }
        expect(outside.getSF2Losses().silentSamples).toBe(2);
    });

    // SoundFont 2 doesn't allow a rate of 0 (section 7.10), so SF2 and SF3 get silence, which is how it plays
    test("a sample with a rate of 0 is kept in SFe, and one silent point in SF2 and SF3", () => {
        const zero = loadBank([wav16], { rate: 0 });
        const [sfe, sf2, sf3] = [
            zero.writeSFe(),
            zero.writeSF2(),
            zero.writeSF3()
        ].map((file) => SoundBankLoader.fromArrayBuffer(file).samples[0]);
        for (const sample of [zero.samples[0], sfe]) {
            expect([...sample.getAudioData()]).toEqual(wav16Points);
            expect(sample.sampleRate).toBe(0);
        }
        for (const sample of [sf2, sf3]) {
            expect([...sample.getAudioData()]).toEqual([0]);
            expect(sample).toMatchObject({ sampleRate: 44_100, loopEnd: 0 });
        }
        expect(zero.getSF2Losses().silentSamples).toBe(1);
    });

    // The budget takes the size of a sample from its voice, so nothing decodes when a cached note plays again
    test("with a decoded sample budget, a cached note doesn't throw after its sample got data that can't be decoded", () => {
        const edited = loadBank([wav16]);
        const [sample] = edited.samples;
        sample.setAudioData(new Float32Array(1000).fill(0.5), 44_100);
        const synth = new SpessaSynthProcessor(44_100, {
            decodedSampleBudget: 1024 * 1024
        });
        synth.soundBankManager.addSoundBank(edited, "main");
        synth.noteOn(0, 60, 100);
        sample.setRawData(mp3, 1000);
        expect(() => synth.noteOn(0, 60, 100)).not.toThrow();
    });
});

describe("containers", () => {
    test("an incomplete last point is ignored", () => {
        const [cut] = loadBank([
            buildWAV(1, 16, new Uint8Array([0, 64, 0, 32, 7]))
        ]).samples;
        expect([...cut.getAudioData()]).toEqual([0.5, 0.25]);
    });

    test("data past the end of the container ends there", () => {
        const [long] = loadBank([
            buildWAV(1, 16, s16(16_384), { dataSize: 0xff_ff_ff_ff })
        ]).samples;
        expect([...long.getAudioData()]).toEqual([0.5]);
    });

    test("other chunks are skipped", () => {
        const junk = new Uint8Array([
            0x6a, 0x75, 0x6e, 0x6b, 3, 0, 0, 0, 1, 2, 3, 0
        ]);
        const [extra] = loadBank([
            buildWAV(1, 16, s16(16_384), { before: junk })
        ]).samples;
        expect([...extra.getAudioData()]).toEqual([0.5]);
    });

    test("an odd offset works, and two headers may share a container", () => {
        const { samples } = load({
            smpl: joinBytes(new Uint8Array(3), wav16),
            samples: [
                { start: 3, end: 3 + wav16.length },
                { start: 3, end: 3 + wav16.length, loopStart: 2 }
            ]
        });
        expect(samples.map((s) => [...s.getAudioData()])).toEqual([
            wav16Points,
            wav16Points
        ]);
    });

    test("an odd offset works without copying", () => {
        const [view] = load(
            {
                smpl: joinBytes(new Uint8Array(3), wav16),
                samples: [{ start: 3, end: 3 + wav16.length }]
            },
            { copySampleData: false }
        ).samples;
        expect([...view.getAudioData()]).toEqual(wav16Points);
    });

    test("loop points count from the first point and are kept past the end", () => {
        const [sample] = loadBank([wav16], {
            loopStart: 2,
            loopEnd: 900
        }).samples;
        expect(sample).toMatchObject({ loopStart: 2, loopEnd: 900 });
    });

    test("bits 4 and 15 of the sample type are ignored", () => {
        const [sample] = loadBank([wav16], { type: 0x80_11 }).samples;
        expect(sample.sampleType).toBe(1);
        expect([...sample.getAudioData()]).toEqual(wav16Points);
    });
});

describe("xdta", () => {
    const { smpl, headers } = packContainers([wav16, wav16]);

    test("the top 32 bits of the addresses are used", () => {
        const high = 0x1_00_00_00_00;
        const [near, far] = load({
            smpl,
            xdta: "sound",
            samples: [
                headers[0],
                { start: headers[1].start + high, end: headers[1].end + high }
            ]
        }).samples;
        expect([...near.getAudioData()]).toEqual(wav16Points);
        expect(far.getRawData()).toHaveLength(0);
    });

    test("an SFe file without xdta is rejected", () => {
        expect(() => load({ smpl, samples: headers, xdta: "none" })).toThrow(
            "xdta"
        );
    });

    test("an unsound xdta rejects an SFe file, also one with 64-bit chunk sizes", () => {
        for (const magic of ["RIFF", "RIFS"] as const)
            expect(
                () => load({ magic, smpl, samples: headers, xdta: "unsound" }),
                magic
            ).toThrow("xdta");
    });

    test("an unsound xdta is ignored in an SF2 file", () => {
        const [sample] = load({
            form: "sfbk",
            smpl: new Uint8Array(400),
            samples: [{ start: 0, end: 100 }],
            xdta: "unsound"
        }).samples;
        expect(sample.sampleLength).toBe(100);
    });

    for (const form of ["SFe4", "sfbk"]) {
        test(`a stereo pair stays linked in an ${form} file with xdta`, () => {
            const [left, right] = load({
                form,
                xdta: "sound",
                smpl: form === "SFe4" ? smpl : new Uint8Array(400),
                samples: [
                    {
                        ...headers[0],
                        name: "a name of 30 characters, left",
                        type: 4,
                        link: 1
                    },
                    { ...headers[1], name: "right", type: 2, link: 0 }
                ]
            }).samples;
            expect(left.linkedSample).toBe(right);
            expect(right.linkedSample).toBe(left);
            expect(left.name).toBe("a name of 30 characters, left");
        });
    }
});

describe("sample lengths", () => {
    // The container has four points
    const { smpl, headers } = packContainers([wav16]);
    const lengths = [2, 6, 4 + 8193];
    const file = {
        smpl,
        samples: lengths.map((length) => ({ ...headers[0], length }))
    };

    test("samples are cut or filled to their length, with any number of missing points", () => {
        const bank = load(file);
        const saved = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
        for (const { samples } of [bank, saved]) {
            const [short, long, far] = samples;
            expect(samples.map((s) => s.sampleLength)).toEqual(lengths);
            expect([...short.getAudioData()]).toEqual(wav16Points.slice(0, 2));
            expect([...long.getAudioData()]).toEqual([...wav16Points, 0, 0]);
            expect([...far.getAudioData()]).toEqual([
                ...wav16Points,
                ...new Array<number>(8193).fill(0)
            ]);
        }
    });

    test("none of them is a loss in SF2", () => {
        expect(load(file).getSF2Losses().silentSamples).toBe(0);
    });

    // SF3 has no sample length for compressed data, but these are PCM, so they become 16-bit points with every point
    test("SF3 converts all of them to their length", () => {
        const [short, long, far] = SoundBankLoader.fromArrayBuffer(
            load(file).writeSF3()
        ).samples;
        expect(short.getRawData()).toBeInstanceOf(Int16Array);
        expect([...short.getAudioData()]).toEqual(wav16Points.slice(0, 2));
        expect([...long.getAudioData()]).toEqual([...wav16Points, 0, 0]);
        expect(far.getRawData()).toBeInstanceOf(Int16Array);
        expect(far.sampleLength).toBe(4 + 8193);
    });

    test("a 24-bit sample that misses points only loses its precision in SF2", () => {
        const bank = loadBank([buildWAV(1, 24, new Uint8Array(30))], {
            length: 10 + 8193
        });
        expect(bank.getSF2Losses()).toMatchObject({
            sampleFormats: 1,
            silentSamples: 0
        });
        // One that SF2 stores as silence loses everything, not its precision
        bank.samples[0].sampleRate = 0;
        expect(bank.getSF2Losses()).toMatchObject({
            sampleFormats: 0,
            silentSamples: 1
        });
    });

    // A sample without data is the only one that SFe stores as silence
    test("a sample without data is one silent point without a loop in SFe, so SF2 gets no loop later", () => {
        const bank = load(file);
        const [sample] = bank.samples;
        sample.releaseData();
        // This loop would point past the one silent point
        sample.loopStart = 2;
        sample.loopEnd = 8;
        const saved = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
        expect(saved.samples[0]).toMatchObject({ sampleLength: 1, loopEnd: 0 });
        expect([...saved.samples[0].getAudioData()]).toEqual([0]);
        const [inSF2] = SoundBankLoader.fromArrayBuffer(
            saved.writeSF2()
        ).samples;
        expect(inSF2.loopEnd).toBe(0);
    });

    test("a real sample of one point keeps its loop in SF2", () => {
        const bank = load(file);
        const [sample] = bank.samples;
        sample.setRawData(new Int16Array([8192]));
        sample.loopStart = 0;
        sample.loopEnd = 1;
        const [inSF2] = SoundBankLoader.fromArrayBuffer(
            bank.writeSF2()
        ).samples;
        expect(inSF2.loopEnd).toBe(1);
        expect([...inSF2.getAudioData()]).toEqual([0.25]);
    });
});

describe("SoundFont 2 samples", () => {
    const smpl = s16(...new Array<number>(200).fill(16_384));
    const [normal, , looped] = load({
        form: "sfbk",
        smpl,
        // Right after smpl, so reading past the end of the sample would find it
        sm24: new Uint8Array(200).fill(1),
        samples: [
            { start: 0, end: 50 },
            { start: 50, end: 100, type: 0x80_01 },
            { start: 100, end: 150, loopStart: 90, loopEnd: 1000 },
            { start: 150, end: 200, rate: 0 }
        ]
    }).samples;

    test("a normal sample plays", () => {
        expect(normal.getAudioData()[0]).toBe(0.5);
    });

    test("a loop start before the sample is 0, a loop end past it is kept", () => {
        expect(looped).toMatchObject({ loopStart: 0, loopEnd: 900 });
    });

    test("an SF3 sample that isn't Ogg Vorbis, such as MP3, is written back unchanged", () => {
        const bank = load({
            form: "sfbk",
            smpl: mp3,
            samples: [{ start: 0, end: mp3.length, type: 0x11 }]
        });
        const [again] = SoundBankLoader.fromArrayBuffer(
            bank.writeSF3()
        ).samples;
        expect(again.getRawData()).toEqual(mp3);
        expect(AudioFiles.isCompressed(again.getRawData())).toBe(true);
    });

    describe("with a rate of 0", () => {
        const zero = {
            form: "sfbk",
            smpl,
            samples: [{ start: 0, end: 50, rate: 0 }]
        };

        test("a sample plays as silence", async () => {
            const audio = await renderLeft(load(zero), note(0, 1, 60), 0.5);
            expect(loudest(audio, 0, 0.5)).toBe(0);
        });

        test("it leaves no voice with any interpolation", async () => {
            const bank = load(zero);
            // Otherwise the release ends the voice
            bank.instruments[0].zones[0].setGenerator(
                GeneratorTypes.ignoreNoteOff,
                1
            );
            const { voicesAtEnd } = await render(
                bank,
                [
                    {
                        time: 0,
                        run: (s) => {
                            s.setSystemParameter(
                                "interpolationType",
                                InterpolationTypes.nearestNeighbor
                            );
                        }
                    },
                    ...note(0, 0.1, 60)
                ],
                0.5
            );
            expect(voicesAtEnd).toBe(0);
        });

        // SF2 can't store the rate, see "samples that play as silence"
        test("it is not resampled, and saving it as SFe keeps its data", () => {
            const bank = load(zero);
            const [sample] = bank.samples;
            const { sampleLength } = sample;
            sample.resampleData(44_100);
            expect(sample).toMatchObject({ sampleRate: 0, sampleLength });
            const [saved] = SoundBankLoader.fromArrayBuffer(
                bank.writeSFe()
            ).samples;
            expect(saved.sampleRate).toBe(0);
            expect(saved.getAudioData()[0]).toBe(0.5);
        });
    });
});

describe("damaged samples", () => {
    test("NaN is saved as silence", () => {
        const bank = loadBank([wav16]);
        bank.samples[0].setAudioData(new Float32Array([0, NaN, 0.5]), 44_100);
        for (const file of [
            bank.writeSFe(),
            bank.writeSF2(),
            bank.writeDLS()
        ]) {
            const [sample] = SoundBankLoader.fromArrayBuffer(file).samples;
            expect([...sample.getAudioData()]).toEqual([0, 0, 0.5]);
        }
    });

    test("resampling a sample core can't play keeps its data", () => {
        const bank = loadBank([mp3]);
        bank.samples[0].resampleData(22_050);
        const [saved] = SoundBankLoader.fromArrayBuffer(
            bank.writeSFe()
        ).samples;
        expect(saved.getRawData()).toEqual(mp3);
    });

    test("a sample without data gets a rate that SF2 allows", () => {
        const bank = load({
            smpl: mp3,
            samples: [{ start: 0, end: 100, rate: 192_000 }]
        });
        const [saved] = SoundBankLoader.fromArrayBuffer(
            bank.writeSF2()
        ).samples;
        expect(saved.sampleRate).toBeLessThanOrEqual(50_000);
    });

    // A loop end of 0xFFFFFFFF means the end of the sample, and it must not wrap around in SF2
    test("a loop end past the file stays past the sample", () => {
        const { smpl, headers } = packContainers([wav16, wav16]);
        const bank = load({
            smpl,
            samples: [
                headers[0],
                { ...headers[1], loopStart: 1, loopEnd: 0xff_ff_ff_ff }
            ]
        });
        const [, saved] = SoundBankLoader.fromArrayBuffer(
            bank.writeSF2()
        ).samples;
        expect(saved.loopStart).toBe(1);
        expect(saved.loopEnd).toBeGreaterThan(wav16Points.length);
    });
});

describe("the log groups", () => {
    const { smpl, headers: samples } = packContainers([wav16]);
    const file = { smpl, samples };
    let open = 0;
    beforeEach(() => {
        open = 0;
        for (const method of ["group", "groupCollapsed"] as const)
            vi.spyOn(SpessaLog, method).mockImplementation(() => {
                open++;
            });
        vi.spyOn(SpessaLog, "groupEnd").mockImplementation(() => {
            open--;
        });
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    test("writing a DLS file closes them", () => {
        load(file).writeDLS();
        expect(open).toBe(0);
    });

    test("rejecting a file closes them", () => {
        expect(() => load({ ...file, form: "sfe4" })).toThrow();
        expect(() =>
            load({ ...file, info: [["DMOD", new Uint8Array(10)]] })
        ).toThrow();
        // More curves than the chunk holds
        expect(() =>
            load({ ...file, info: [["CURV", new Uint8Array([99, 0, 0, 0])]] })
        ).toThrow();
        expect(open).toBe(0);
    });

    test("failing to save a file closes them", () => {
        const large = load(file);
        // More modulators than 16-bit indices allow
        for (let i = 0; i < 66_000; i++)
            large.instruments[0].globalZone.addModulators([
                new Modulator(
                    new ModulatorSource(),
                    new ModulatorSource(),
                    GeneratorTypes.pan,
                    1
                )
            ]);
        expect(() => large.writeSF2({ writeExtendedLimits: false })).toThrow();

        const curved = load(file);
        const source = new ModulatorSource(
            0,
            new CustomCurve(
                [
                    { x: 0, y: 0 },
                    { x: 16_384, y: 16_384 }
                ],
                "not in the bank"
            )
        );
        curved.instruments[0].globalZone.addModulators([
            new Modulator(source, new ModulatorSource(), GeneratorTypes.pan, 1)
        ]);
        expect(() => curved.writeSFe()).toThrow();
        expect(open).toBe(0);
    });
});

// The library treats a sample without data like one that can't be decoded
describe("a bank loaded without sample data", () => {
    test("is written as silence, with one warning and one loss per sample", () => {
        const bank = loadBank([wav16], {}, { sampleData: false });
        const warnings = warningsOf(() => {
            bank.writeSF2();
            bank.writeDLS();
            bank.writeSFe();
        });
        expect(
            warnings.filter((w) => w.includes("has no audio data"))
        ).toHaveLength(1);
        expect(bank.getSF2Losses().silentSamples).toBe(1);
        expect(() => bank.samples[0].getAudioData()).toThrow(
            "has no audio data"
        );
    });

    // Counting the losses only asks, so it logs nothing for samples that have no data on purpose.
    // Releasing the data makes the samples log again when they are used
    test("logs nothing when its losses are counted", () => {
        const bank = loadBank([wav16], {}, { sampleData: false });
        const warnings = warningsOf(() => {
            bank.getSF2Losses();
            bank.samples[0].releaseData();
            bank.getSF2Losses();
        });
        expect(warnings).not.toContainEqual(
            expect.stringContaining("has no audio data")
        );
        expect(bank.getSF2Losses().silentSamples).toBe(1);
    });
});

// A broken SF3 stream, which plays as silence, and a real sample of one point, whose playback SFe leaves open
describe("loops of silent samples", () => {
    const bank = load({
        form: "sfbk",
        smpl: new Uint8Array(400),
        samples: [
            { start: 0, end: 50, loopStart: 10, loopEnd: 40, type: 0x11 },
            { start: 100, end: 101, loopStart: 100, loopEnd: 140 }
        ]
    });
    const { zones } = bank.instruments[0];
    for (const zone of zones) zone.setGenerator(GeneratorTypes.sampleModes, 1);

    // A loop could play the next sample
    test("SF2 gets one silent point without a loop, and the real sample keeps its loop", () => {
        const [silent, real] = SoundBankLoader.fromArrayBuffer(
            bank.writeSF2()
        ).samples;
        expect(silent).toMatchObject({
            sampleLength: 1,
            loopStart: 0,
            loopEnd: 0
        });
        expect(real).toMatchObject({
            sampleLength: 1,
            loopStart: 0,
            loopEnd: 40
        });
    });

    test("DLS gets no loop for the silent one either", () => {
        const { samples, instruments } = SoundBankLoader.fromArrayBuffer(
            bank.writeDLS()
        );
        const [zone] = instruments[0].zones;
        expect(samples.map((s) => s.loopEnd)).toEqual([0, 40]);
        expect(zone.getGenerator(GeneratorTypes.sampleModes, 0)).toBe(0);
    });
});

// Their addresses point into the ROM of a sound card, even if they are inside smpl (SFe 4.0, section 9.2)
describe("ROM samples", () => {
    const bank = load({
        form: "sfbk",
        smpl: s16(...new Array<number>(200).fill(16_384)),
        samples: [
            { start: 0, end: 50 },
            { start: 60, end: 100, loopStart: 70, loopEnd: 90, type: 0x80_01 },
            { start: 60, end: 100, type: 0x80_02 },
            { start: 5000, end: 5040, type: 0x80_01 },
            { start: 100, end: 60, type: 0x80_01 }
        ]
    });
    const [normal, rom, right, outside, backwards] = bank.samples;

    test("play as silence and keep their length and loop", () => {
        for (const sample of [rom, right, outside])
            expect(sample.getAudioData()).toEqual(new Float32Array(40));
        expect(rom).toMatchObject({
            name: "sample 1",
            loopStart: 10,
            loopEnd: 30
        });
        expect(backwards.sampleLength).toBe(0);
        expect(normal.getAudioData()).toEqual(new Float32Array(50).fill(0.5));
    });

    test("become ordinary mono samples in every format", () => {
        for (const file of [
            bank.writeSF2(),
            bank.writeSF3(),
            bank.writeSFe()
        ]) {
            const { samples } = SoundBankLoader.fromArrayBuffer(file);
            expect(samples.map((s) => s.sampleType)).toEqual([1, 1, 1, 1, 1]);
            expect(samples[1].getAudioData()).toEqual(new Float32Array(40));
        }
    });

    test("two that link each other stay a pair", () => {
        const { samples } = load({
            form: "sfbk",
            smpl: new Uint8Array(400),
            samples: [
                { start: 0, end: 50, type: 0x80_02, link: 1 },
                { start: 60, end: 100, type: 0x80_04, link: 0 }
            ]
        });
        expect(samples[0].linkedSample).toBe(samples[1]);
        expect(samples.map((s) => s.sampleType)).toEqual([2, 4]);
    });

    // A compressed stream is always in the file
    test("the flag does nothing on a compressed SF3 sample", () => {
        const [sample] = load({
            form: "sfbk",
            smpl: monoVorbis,
            samples: [{ start: 0, end: monoVorbis.length, type: 0x80_11 }]
        }).samples;
        expect(sample.getRawData()).toEqual(monoVorbis);
    });
});

test("a valid bank loads without warnings", () => {
    expect(warningsOf(() => loadBank([wav16]))).toEqual([]);
});

test("samples have the same length when the bank is loaded without sample data", () => {
    const containers = [
        buildWAV(1, 8, new Uint8Array(33)),
        wav16,
        buildWAV(1, 24, new Uint8Array(31)),
        buildWAV(3, 32, f32(1, 2, 3)),
        buildWAV(1, 32, new Uint8Array(16)),
        monoVorbis,
        stereoVorbis
    ];
    const full = loadBank(containers).samples;
    const empty = loadBank(containers, {}, { sampleData: false }).samples;
    expect(empty.map((s) => s.hasData)).toEqual(containers.map(() => false));
    expect(empty.map((s) => s.sampleLength)).toEqual(
        full.map((s) => s.sampleLength)
    );
});

describe("Ogg Vorbis", () => {
    test("a mono stream stays compressed, and values beyond full scale are kept", () => {
        const [sample] = loadBank([monoVorbis]).samples;
        expect(AudioFiles.isCompressed(sample.getRawData())).toBe(true);
        let peak = 0;
        for (const v of sample.getAudioData())
            peak = Math.max(peak, Math.abs(v));
        expect(peak).toBeGreaterThan(1);
    });

    test("a stereo stream can't be decoded", () => {
        const [sample] = loadBank([stereoVorbis]).samples;
        expect(() => sample.getAudioData()).toThrow();
    });

    // An editor can retune a sample without touching its container
    test("a different rate in the container is ignored", () => {
        const warnings = warningsOf(() =>
            loadBank([monoVorbis], { rate: 48_000 }).samples[0].getAudioData()
        );
        expect(warnings).toEqual([]);
    });

    // SF3 files don't store the length
    const sf3Bank = (stream: Uint8Array) =>
        load({
            form: "sfbk",
            smpl: stream,
            samples: [{ start: 0, end: stream.length, type: 0x11 }]
        });

    // Core can't decode the stereo one
    for (const [name, stream] of [
        ["mono", monoVorbis],
        ["stereo", stereoVorbis]
    ] as const) {
        test(`a ${name} stream stays compressed in SF3`, () => {
            const [sample] = SoundBankLoader.fromArrayBuffer(
                sf3Bank(stream).writeSF3()
            ).samples;
            expect(AudioFiles.isCompressed(sample.getRawData())).toBe(true);
            expect(sample.getRawData()).toEqual(stream);
        });
    }

    test("SF2 decodes a mono stream to 16-bit", () => {
        const [sample] = SoundBankLoader.fromArrayBuffer(
            sf3Bank(monoVorbis).writeSF2()
        ).samples;
        expect(AudioFiles.isCompressed(sample.getRawData())).toBe(false);
        expect(sample.sampleLength).toBe(44_100);
        expect(sample.getAudioData().some((v) => v !== 0)).toBe(true);
    });

    test("only the stereo stream counts as a loss in SF2", () => {
        const lossesOf = (stream: Uint8Array) =>
            sf3Bank(stream).getSF2Losses().silentSamples;
        expect(lossesOf(monoVorbis)).toBe(0);
        expect(lossesOf(stereoVorbis)).toBe(1);
    });

    test("an SF3 stream ends at its last granule position", () => {
        expect(sf3Bank(monoVorbis).samples[0].sampleLength).toBe(44_100);
    });

    // The header pages are at 0
    const pages = getOggPages(monoVorbis).filter((p) => p.position > 0);
    // Adds an offset to the positions of all audio pages after the first ones
    const moved = (offset: number, skip = 0) => {
        const stream = monoVorbis.slice();
        for (const page of pages.slice(skip))
            setOggPosition(stream, page, page.position + offset);
        return stream;
    };
    // The sample keeps the length that its packets add up to. What the decoder can't read is silent
    for (const [name, stream, end] of [
        ["starts late", moved(1e6), 44_100],
        ["has a gap", moved(5000, 1), 44_100],
        ["has a damaged position", moved(0x7f_00_00_00), 44_100],
        // The last page is lost
        [
            "is cut off",
            monoVorbis.subarray(0, -20),
            pages[pages.length - 2].position
        ]
    ] as const) {
        test(`an SF3 stream that ${name} plays up to point ${end}`, () => {
            const [sample] = sf3Bank(stream).samples;
            const audio = sample.getAudioData();
            expect(sample.sampleLength).toBe(44_100);
            expect(audio).toHaveLength(44_100);
            expect(
                audio.subarray(end - 500, end).some((v) => Math.abs(v) > 0.1)
            ).toBe(true);
            expect(audio.subarray(end).every((v) => v === 0)).toBe(true);
        });
    }
});

describe("writing", () => {
    // Every chunk of a 32-bit RIFF file, with the ones inside of lists
    const chunks = (file: ArrayBuffer) => {
        const bytes = new Uint8Array(file);
        const view = new DataView(file);
        const found = new Map<string, Uint8Array>();
        const walk = (from: number, to: number) => {
            for (let i = from; i + 8 <= to;) {
                const id = String.fromCodePoint(...bytes.subarray(i, i + 4));
                const size = view.getUint32(i + 4, true);
                if (id === "LIST") {
                    const type = String.fromCodePoint(
                        ...bytes.subarray(i + 8, i + 12)
                    );
                    // The records of xdta have the same names as the ones of pdta
                    if (type !== "xdta") walk(i + 12, i + 8 + size);
                } else found.set(id, bytes.subarray(i + 8, i + 8 + size));
                i += 8 + size + (size % 2);
            }
        };
        walk(12, bytes.length);
        return found;
    };
    const headers = (file: ArrayBuffer) => {
        const shdr = chunks(file).get("shdr")!;
        const view = new DataView(shdr.buffer, shdr.byteOffset);
        return Array.from({ length: shdr.length / 46 - 1 }, (_, i) => ({
            start: view.getUint32(i * 46 + 20, true),
            end: view.getUint32(i * 46 + 24, true),
            loopStart: view.getUint32(i * 46 + 28, true),
            loopEnd: view.getUint32(i * 46 + 32, true),
            rate: view.getUint32(i * 46 + 36, true),
            type: view.getUint16(i * 46 + 44, true)
        }));
    };

    const bank = loadBank(
        [
            buildWAV(1, 8, new Uint8Array([128, 255, 0])),
            wav16,
            buildWAV(1, 24, new Uint8Array([1, 0, 0, 255, 255, 255])),
            buildWAV(3, 32, f32(1.5, -2))
        ],
        { loopStart: 1, loopEnd: 70 }
    );
    const sfe = bank.writeSFe();

    test("the form type is SFe4", () => {
        expect(String.fromCodePoint(...new Uint8Array(sfe, 8, 4))).toBe("SFe4");
    });

    test("every format comes back with the same points and loops, also after an odd length", () => {
        const { samples } = SoundBankLoader.fromArrayBuffer(sfe);
        expect(samples).toHaveLength(bank.samples.length);
        for (const [i, sample] of samples.entries()) {
            const original = bank.samples[i];
            const format = formatOf(original);
            expect(formatOf(sample)).toBe(format);
            expect(sample.getAudioData(), format).toEqual(
                original.getAudioData()
            );
            expect(sample, format).toMatchObject({ loopStart: 1, loopEnd: 70 });
        }
    });

    test("containers start at even offsets, and the sample type has no flags", () => {
        for (const { start, type } of headers(sfe)) {
            expect(start % 2).toBe(0);
            expect(type & 0x80_10).toBe(0);
        }
    });

    test("WAV files are written back unchanged", () => {
        const smpl = chunks(sfe).get("smpl")!;
        expect(
            headers(sfe).map(({ start, end }) => smpl.subarray(start, end))
        ).toEqual(bank.samples.map((s) => s.getRawData()));
    });

    test("copied samples keep their data", () => {
        const copy = BasicSoundBank.copyFrom(bank);
        for (const [i, sample] of copy.samples.entries())
            expect(sample.getRawData()).toBe(bank.samples[i].getRawData());
    });

    test("new audio is saved as floats, and SF2 gets 16-bit points, rounded and limited", () => {
        const edited = loadBank([wav16]);
        const points = new Float32Array([0.6 / 32_768, -0.6 / 32_768, 2, -2]);
        edited.samples[0].setAudioData(points, 44_100);
        const [inSFe] = SoundBankLoader.fromArrayBuffer(
            edited.writeSFe()
        ).samples;
        const [inSF2] = SoundBankLoader.fromArrayBuffer(
            edited.writeSF2()
        ).samples;
        expect(formatOf(inSFe)).toBe("f32le");
        expect(inSFe.getAudioData()).toEqual(points);
        expect([...inSF2.getAudioData()]).toEqual([
            1 / 32_768,
            -1 / 32_768,
            32_767 / 32_768,
            -1
        ]);
    });

    test("a WAV file from AudioFiles.writeWAV keeps its format", () => {
        const edited = loadBank([wav16]);
        const wav24 = new Uint8Array(
            AudioFiles.writeWAV([new Float32Array(4)], 44_100, {
                format: "s24le",
                normalizeAudio: false
            })
        );
        edited.samples[0].setRawData(wav24, 4);
        const [saved] = SoundBankLoader.fromArrayBuffer(
            edited.writeSFe()
        ).samples;
        expect(saved.getRawData()).toEqual(wav24);
    });

    test("24-bit and float samples count as losses in SF2", () => {
        expect(bank.getSF2Losses().sampleFormats).toBe(2);
    });

    test("SF2 gets 46 zero points after each sample, and the loops past the end are kept", () => {
        const file = bank.writeSF2();
        const smpl = chunks(file).get("smpl")!;
        const written = headers(file);
        for (const [
            i,
            { start, end, loopStart, loopEnd }
        ] of written.entries()) {
            const next = written[i + 1]?.start ?? smpl.length / 2;
            expect(loopStart - start).toBe(1);
            expect(loopEnd - start).toBe(70);
            expect(next - end).toBeGreaterThanOrEqual(46);
            expect(smpl.subarray(end * 2, next * 2).every((b) => b === 0)).toBe(
                true
            );
        }
    });

    test("a float sample is limited to 16 bits in SF2", () => {
        const { samples } = SoundBankLoader.fromArrayBuffer(bank.writeSF2());
        expect([...samples[3].getAudioData()]).toEqual([32_767 / 32_768, -1]);
    });

    // FluidSynth's SoundFont 3 format asks for it. PCM samples count in points and compressed ones in bytes
    test("SF3 puts the PCM samples first in the file and keeps the order of the bank", () => {
        const file = loadBank([mp3, wav16, mp3, wav16]).writeSF3();
        const [mp3First, pcm1, mp3Second, pcm2] = headers(file);
        expect(Math.max(pcm1.end, pcm2.end) * 2).toBeLessThanOrEqual(
            Math.min(mp3First.start, mp3Second.start)
        );
        expect(headers(file).map((h) => h.type & 0x10)).toEqual([
            0x10, 0, 0x10, 0
        ]);
        const { samples } = SoundBankLoader.fromArrayBuffer(file);
        for (const i of [0, 2]) expect(samples[i].getRawData()).toEqual(mp3);
        for (const i of [1, 3])
            expect([...samples[i].getAudioData()]).toEqual(wav16Points);
    });

    test("the ROM chunks are only written to SF2", () => {
        const rom = loadBank([wav16]);
        rom.soundBankInfo.romInfo = "ROM";
        rom.soundBankInfo.romVersion = { major: 1, minor: 2 };
        const inSFe = [...chunks(rom.writeSFe()).keys()];
        for (const id of ["irom", "iver", "sm24"])
            expect(inSFe).not.toContain(id);
        const inSF2 = [...chunks(rom.writeSF2()).keys()];
        expect(inSF2).toContain("irom");
        expect(inSF2).toContain("iver");
    });

    test("a file over 4 GB is refused without 64-bit chunk sizes", () => {
        const huge = load({
            smpl: wav16,
            samples: Array.from({ length: 5 }, () => ({ start: 0, end: 52 }))
        });
        // The same gigabyte in all of them, so it doesn't use that much memory
        const gigabyte = new Int16Array(1 << 29);
        for (const s of huge.samples) s.setRawData(gigabyte);
        expect(() => huge.writeSFe()).toThrow("rf64");
        expect(() => huge.writeSF2()).toThrow("4 GB");
        expect(() => huge.writeDLS()).toThrow("4 GB");
    });
});
