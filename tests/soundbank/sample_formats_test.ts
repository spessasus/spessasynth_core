/**
 * Every kind of sample data through playing and the four writers (SF2, SF3, SFe, DLS).
 * Each writer keeps what its format can carry and converts the rest, so what core can decode
 * doesn't change what gets written for data that format carries.
 * The table in docs/extra/sample-data.md shows the same rows.
 */
import { describe, expect, test } from "vitest";
import {
    AudioFiles,
    type BasicSample,
    EmptySample,
    SoundBankLoader,
    SpessaLog
} from "../../src";
import { buildWAV, inspectWAV, joinBytes } from "./sfe_file_builder";
import { makeBank } from "../utils/render_bank";
import { encodeSquareWave } from "../utils/encode_vorbis";
import { flac16, flac24, stereoFLAC } from "../utils/flac_files";

SpessaLog.setLogLevel(false, false, false);
await AudioFiles.ready;

const ascii = (text: string) =>
    new Uint8Array([...text].map((c) => c.charCodeAt(0)));
const number = (value: number, bytes: number) =>
    new Uint8Array(bytes).map((_, i) => (value >>> (i * 8)) & 0xff);
const bytesOf = (data: ArrayBufferView) =>
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
const equals = (a: ArrayLike<number> | undefined, b: ArrayLike<number>) =>
    a?.length === b.length && Array.from(a).every((v, i) => v === b[i]);

// An MS ADPCM wave with a fact chunk. Core doesn't decode it
const adpcm = joinBytes(
    ascii("RIFF"),
    number(0, 4),
    ascii("WAVEfmt "),
    number(20, 4),
    number(2, 2),
    number(1, 2),
    number(22_050, 4),
    number(11_100, 4),
    number(256, 2),
    number(4, 2),
    number(2, 2),
    number(500, 2),
    ascii("fact"),
    number(4, 4),
    number(1000, 4),
    ascii("data"),
    number(512, 4),
    new Uint8Array(512).map((_, i) => i % 251)
);

// The points 0, 0.5, -1 and 0.25 in each format
const audio = new Float32Array([0, 0.5, -1, 0.25]);
const points = new Int16Array([0, 16_384, -32_768, 8192]);
const pcm = {
    u8: new Uint8Array([128, 192, 0, 160]),
    s16: bytesOf(points),
    s24: new Uint8Array([0, 0, 0, 0, 0, 0x40, 0, 0, 0x80, 0, 0, 0x20]),
    s32: bytesOf(new Int32Array([0, 2 ** 30, -(2 ** 31), 2 ** 29])),
    f32: bytesOf(audio),
    f64: bytesOf(new Float64Array(audio)),
    alaw: new Uint8Array([0xd5, 0xa5, 0x2a, 0xb5])
};
const mp3 = new Uint8Array([0xff, 0xfb, 0x90, 0, 1, 2, 3, 4]);
const monoVorbis = await encodeSquareWave(1, 0.5);
const stereoVorbis = await encodeSquareWave(2, 0.5);

// What a writer does with the data:
// - kept: the same bytes. A DLS wave counts as kept when its data chunk and format are the same
// - points: 16-bit points (SF2, SF3) with the audio of the sample
// - s16le, f32le: a WAV file in that format (SFe, DLS) with the audio of the sample
// - silent: one silent point
type Outcome = "kept" | "silent" | "points" | "s16le" | "f32le";

interface Row {
    name: string;
    // Gives the sample its data
    data: Int16Array | Uint8Array | Float32Array | undefined;
    // The length for a file. Undefined takes the length core reads
    length?: number;
    plays: boolean;
    sf2: Outcome;
    sf3: Outcome;
    sfe: Outcome;
    dls: Outcome;
    // If writeSF2 loses bits of the audio
    lossy?: boolean;
}

const wav = (tag: number, bits: number, data: Uint8Array, channels = 1) =>
    buildWAV(tag, bits, data, { channels });

const rows: Row[] = [
    {
        name: "16-bit points",
        data: points,
        plays: true,
        sf2: "kept",
        sf3: "kept",
        sfe: "s16le",
        dls: "s16le"
    },
    {
        name: "mono u8",
        data: wav(1, 8, pcm.u8),
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "kept",
        dls: "kept"
    },
    {
        name: "mono s16",
        data: wav(1, 16, pcm.s16),
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "kept",
        dls: "kept"
    },
    {
        name: "mono s24",
        data: wav(1, 24, pcm.s24),
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "kept",
        dls: "s16le",
        lossy: true
    },
    {
        name: "mono f32",
        data: wav(3, 32, pcm.f32),
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "kept",
        dls: "s16le",
        lossy: true
    },
    {
        name: "mono s32",
        data: wav(1, 32, pcm.s32),
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "f32le",
        dls: "s16le",
        lossy: true
    },
    {
        name: "mono f64",
        data: wav(3, 64, pcm.f64),
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "f32le",
        dls: "s16le",
        lossy: true
    },
    {
        name: "mono A-law",
        data: wav(6, 8, pcm.alaw),
        plays: true,
        sf2: "points",
        sf3: "kept",
        sfe: "s16le",
        dls: "kept"
    },
    {
        name: "MS ADPCM",
        data: adpcm,
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "kept"
    },
    {
        name: "stereo s16",
        data: wav(1, 16, pcm.s16, 2),
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "kept"
    },
    {
        name: "stereo s24",
        data: wav(1, 24, pcm.s24, 2),
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "silent"
    },
    // DLS gets the plain fmt chunk of the format, see the details below
    {
        name: "stereo s16 EXTENSIBLE",
        data: buildWAV(1, 16, pcm.s16, { channels: 2, extensible: true }),
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "kept"
    },
    // DLS carries a format that is neither PCM nor floats with any number of channels
    {
        name: "stereo A-law",
        data: wav(6, 8, pcm.alaw, 2),
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "kept"
    },
    // Missing points are zeros, however many there are. SFe keeps a file in a format it lists with its length,
    // The others get every point. SF3 keeps compressed data, which has no length there
    {
        name: "mono s16 missing points",
        data: wav(1, 16, pcm.s16),
        length: 9000,
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "kept",
        dls: "s16le"
    },
    {
        name: "mono A-law missing points",
        data: wav(6, 8, pcm.alaw),
        length: 9000,
        plays: true,
        sf2: "points",
        sf3: "kept",
        sfe: "s16le",
        dls: "s16le"
    },
    {
        name: "mono s24 missing points",
        data: wav(1, 24, pcm.s24),
        length: 9000,
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "kept",
        dls: "s16le",
        lossy: true
    },
    {
        name: "a damaged WAV file",
        data: wav(1, 16, pcm.s16).subarray(0, 40),
        length: 4,
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "silent"
    },
    // Too short to hold the SubFormat, so the format is unknown
    {
        name: "a short EXTENSIBLE fmt chunk",
        data: buildWAV(1, 16, pcm.s16, { extensible: true, formatSize: 24 }),
        length: 4,
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "silent"
    },
    {
        name: "MP3",
        data: mp3,
        length: 4,
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "silent"
    },
    {
        name: "new audio",
        data: audio,
        plays: true,
        sf2: "points",
        sf3: "points",
        sfe: "f32le",
        dls: "s16le"
    },
    {
        name: "no data",
        data: undefined,
        plays: false,
        sf2: "silent",
        sf3: "silent",
        sfe: "silent",
        dls: "silent"
    },
    {
        name: "mono Vorbis",
        data: monoVorbis,
        plays: true,
        sf2: "points",
        sf3: "kept",
        sfe: "kept",
        dls: "s16le"
    },
    {
        name: "stereo Vorbis",
        data: stereoVorbis,
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "silent"
    },
    {
        name: "mono FLAC, 16-bit",
        data: flac16,
        plays: true,
        sf2: "points",
        sf3: "kept",
        sfe: "kept",
        dls: "s16le"
    },
    {
        name: "mono FLAC, 24-bit",
        data: flac24,
        plays: true,
        sf2: "points",
        sf3: "kept",
        sfe: "kept",
        dls: "s16le",
        lossy: true
    },
    {
        name: "stereo FLAC",
        data: stereoFLAC,
        plays: false,
        sf2: "silent",
        sf3: "kept",
        sfe: "kept",
        dls: "silent"
    }
];

const makeSample = (row: Row) => {
    const sample = new EmptySample();
    sample.name = "test";
    sample.sampleRate = 22_050;
    sample.loopStart = 1;
    sample.loopEnd = 3;
    const { data } = row;
    if (data instanceof Float32Array) sample.setAudioData(data, 22_050);
    else if (data instanceof Int16Array) sample.setRawData(data);
    else if (data)
        sample.setRawData(data, row.length ?? AudioFiles.getLength(data) ?? 0);
    else {
        sample.setRawData(new Uint8Array(0), 4);
        sample.releaseData();
    }
    return sample;
};

// The audio of the data as it was given, if it decodes, cut or filled with zeros to the length of the row
const audioOf = (row: Row) => {
    if (row.data instanceof Float32Array) return row.data;
    let decoded: Float32Array | undefined;
    try {
        decoded = row.data && AudioFiles.decode(row.data)[0];
    } catch {
        return undefined;
    }
    if (!decoded || row.length === undefined) return decoded;
    const fitted = new Float32Array(row.length);
    fitted.set(decoded.subarray(0, row.length));
    return fitted;
};

const closeTo = (a: ArrayLike<number>, b: ArrayLike<number>, step: number) =>
    a.length === b.length &&
    Array.from(a).every(
        (v, i) => Math.abs(v - Math.max(-1, Math.min(1, b[i]))) <= step
    );

// The data chunk of a WAV file, or of the WAV file that a DLS wave becomes
const dataOf = (file: Uint8Array) => {
    const info = AudioFiles.inspect(file);
    return info.kind === "wav" ? info.data : undefined;
};

/**
 * Tells what happened to the data of a written sample.
 * @param row The data that was written.
 * @param sample The sample read back from the written file.
 * @param isDLS If the file is a DLS file, whose waves are read as WAV files.
 */
const outcomeOf = (row: Row, sample: BasicSample, isDLS: boolean) => {
    const raw = sample.getRawData();
    const silent =
        sample.sampleLength === 1 &&
        equals(sample.getAudioData(), [0]) &&
        sample.loopStart === 0 &&
        sample.loopEnd === 0;
    if (silent) return "silent";
    if (row.data instanceof Uint8Array && raw instanceof Uint8Array) {
        const kept = isDLS
            ? // A DLS wave keeps its chunks, so the fmt and data chunks are the same
              equals(dataOf(raw), dataOf(row.data) ?? []) &&
              AudioFiles.getFormat(raw) === AudioFiles.getFormat(row.data)
            : equals(raw, row.data);
        if (kept) return "kept";
    }
    if (row.data instanceof Int16Array && equals(raw, row.data)) return "kept";
    const expected = audioOf(row);
    if (!expected) return "broken";
    const written = sample.getAudioData();
    if (raw instanceof Int16Array)
        return closeTo(written, expected, 1 / 32_768)
            ? "points"
            : "wrong audio";
    const format = raw && AudioFiles.getFormat(raw);
    const step =
        format === "u8" ? 1 / 128 : format === "s16le" ? 1 / 32_768 : 0;
    return closeTo(written, expected, step)
        ? format
        : `wrong audio in ${format}`;
};

describe("every kind of sample data", () => {
    for (const row of rows) {
        test(`${row.name} ${row.plays ? "plays" : "plays as silence"}`, () => {
            const sample = makeSample(row);
            if (row.plays) expect(sample.getAudioData()).toEqual(audioOf(row));
            else expect(() => sample.getAudioData()).toThrow();
        });

        test(`${row.name} is written to every format`, () => {
            const sample = makeSample(row);
            const bank = makeBank(sample);
            // SF3 keeps exactly the files that are compressed
            expect(AudioFiles.isCompressed(sample.getRawData())).toBe(
                row.sf3 === "kept" && row.data instanceof Uint8Array
            );
            expect(bank.getSF2Losses()).toMatchObject({
                sampleFormats: row.lossy ? 1 : 0,
                silentSamples: row.sf2 === "silent" ? 1 : 0
            });
            const written = (file: ArrayBuffer, isDLS = false) =>
                outcomeOf(
                    row,
                    SoundBankLoader.fromArrayBuffer(file).samples[0],
                    isDLS
                );
            expect({
                sf2: written(bank.writeSF2()),
                sf3: written(bank.writeSF3()),
                sfe: written(bank.writeSFe()),
                dls: written(bank.writeDLS(), true)
            }).toEqual({
                sf2: row.sf2,
                sf3: row.sf3,
                sfe: row.sfe,
                dls: row.dls
            });
        });
    }
});

describe("waves in DLS", () => {
    const rowOf = (name: string) => rows.find((r) => r.name === name)!;
    const throughDLS = (sample: BasicSample) =>
        SoundBankLoader.fromArrayBuffer(makeBank(sample).writeDLS()).samples[0];

    test("A-law gets the sample's rate and is cut to its length", () => {
        const sample = makeSample(rowOf("mono A-law"));
        sample.sampleRate = 8000;
        sample.setRawData(sample.getRawData() as Uint8Array, 3);
        const written = throughDLS(sample);
        expect(written.sampleRate).toBe(8000);
        expect(inspectWAV(written.getRawData()).data).toEqual(
            pcm.alaw.subarray(0, 3)
        );
    });

    // DLS has no other place for the rate
    test("ADPCM keeps its data, its fact chunk and its loop, and gets the sample's rate", () => {
        const sample = makeSample(rowOf("MS ADPCM"));
        sample.sampleRate = 8000;
        const written = throughDLS(sample);
        const info = inspectWAV(written.getRawData());
        const original = inspectWAV(adpcm);
        expect(info.sampleRate).toBe(8000);
        // The rate and the average bytes per second change, the rest of the fmt chunk stays
        expect(info.fmt.subarray(0, 4)).toEqual(original.fmt.subarray(0, 4));
        expect(info.fmt.subarray(12)).toEqual(original.fmt.subarray(12));
        expect(info.fmt.subarray(8, 12)).toEqual(
            number(Math.round((11_100 * 8000) / 22_050), 4)
        );
        expect(info.data).toEqual(original.data);
        expect(original.fact).toBeDefined();
        expect(info.fact).toEqual(original.fact);
        expect(written).toMatchObject({ sampleRate: 8000, loopEnd: 3 });
        // The DLS reader reads the length from the blocks
        expect(written.sampleLength).toBe(2 * 500);
    });

    // Also for a format that core decodes
    test("a stereo A-law wave keeps the fact chunk that came after its data and zeros", () => {
        const sample = makeSample({
            ...rowOf("stereo A-law"),
            data: joinBytes(
                wav(6, 8, pcm.alaw, 2),
                new Uint8Array(16),
                ascii("fact"),
                number(4, 4),
                number(2, 4)
            )
        });
        const { fact } = inspectWAV(throughDLS(sample).getRawData());
        expect(fact).toEqual(number(2, 4));
    });

    test("a kept EXTENSIBLE wave gets the plain fmt chunk of its format", () => {
        const written = throughDLS(makeSample(rowOf("stereo s16 EXTENSIBLE")));
        // Read by hand, since reading the file gives every EXTENSIBLE chunk as a plain one.
        // A written wave starts with its fmt chunk, right after "RIFF", the size and "WAVE"
        const file = written.getRawData() as Uint8Array;
        const view = new DataView(file.buffer, file.byteOffset);
        expect(file.subarray(12, 16)).toEqual(ascii("fmt "));
        expect(view.getUint32(16, true)).toBe(16);
        expect(view.getUint16(20, true)).toBe(1);
        expect(view.getUint16(22, true)).toBe(2);
    });
});
