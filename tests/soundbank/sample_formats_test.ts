/**
 * Every kind of sample data through playing and the four writers (SF2, SF3, SFe, DLS).
 * Each writer keeps what its format can carry and converts the rest, so what core can decode
 * doesn't change what gets written for data that format carries.
 * The table in docs/extra/sample-data.md shows the same rows.
 */
import { spawnSync } from "node:child_process";
import {
    AudioFiles,
    type BasicSample,
    EmptySample,
    SoundBankLoader,
    SpessaLog
} from "../../src";
import { buildWAV, joinBytes } from "./sfe_file_builder";
import { check, finish, makeBank } from "../synth/sfe/sfe_test_utils";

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
const throws = (run: () => unknown) => {
    try {
        run();
        return false;
    } catch {
        return true;
    }
};

// One second of a square wave as an Ogg Vorbis stream, made with ffmpeg. Undefined without ffmpeg
const encodeVorbis = (channels: number) => {
    const points = new Float32Array(44_100 * channels);
    for (let i = 0; i < points.length; i++)
        points[i] = Math.floor(i / channels / 50) % 2 === 0 ? 0.5 : -0.5;
    const result = spawnSync(
        "ffmpeg",
        [
            ..."-hide_banner -loglevel error -f f32le -ar 44100 -ac".split(" "),
            String(channels),
            ..."-i pipe:0 -c:a libvorbis -f ogg pipe:1".split(" ")
        ],
        {
            input: new Uint8Array(
                points.buffer,
                points.byteOffset,
                points.byteLength
            ),
            maxBuffer: 1e8
        }
    );
    return result.status === 0 ? new Uint8Array(result.stdout) : undefined;
};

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
const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0x22]);
const monoVorbis = encodeVorbis(1);
const stereoVorbis = encodeVorbis(2);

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
        name: "FLAC",
        data: flac,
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
    }
];
if (monoVorbis && stereoVorbis) {
    rows.push(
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
        }
    );
} else
    console.warn("ffmpeg can't encode Ogg Vorbis, so its rows are left out.");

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
    if (!expected || throws(() => sample.getAudioData())) return "broken";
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

console.info("Every kind of sample data:");
for (const row of rows) {
    const sample = makeSample(row);
    const bank = makeBank(sample);
    const expected = audioOf(row);
    check(
        row.plays
            ? expected !== undefined &&
                  closeTo(sample.getAudioData(), expected, 0)
            : throws(() => makeSample(row).getAudioData()),
        `${row.name} ${row.plays ? "plays" : "plays as silence"}`
    );
    // SF3 keeps exactly the files that are compressed
    const compressed = AudioFiles.isCompressed(sample.getRawData());
    check(
        compressed === (row.sf3 === "kept" && row.data instanceof Uint8Array),
        `and it ${compressed ? "is" : "isn't"} compressed`
    );
    const losses = bank.getSF2Losses();
    check(
        losses.sampleFormats === (row.lossy ? 1 : 0) &&
            losses.silentSamples === (row.sf2 === "silent" ? 1 : 0),
        `and SF2 loses ${losses.sampleFormats} sample format(s) and ${losses.silentSamples} sample(s) of it`
    );
    for (const [writer, write, expect] of [
        ["SF2", () => bank.writeSF2(), row.sf2],
        ["SF3", () => bank.writeSF3(), row.sf3],
        ["SFe", () => bank.writeSFe(), row.sfe],
        ["DLS", () => bank.writeDLS(), row.dls]
    ] as const) {
        const [written] = SoundBankLoader.fromArrayBuffer(write()).samples;
        const outcome = outcomeOf(row, written, writer === "DLS");
        check(
            outcome === expect,
            `${writer} writes it as ${outcome}${outcome === expect ? "" : `, expected ${expect}`}`
        );
    }
}

console.info("Details:");
{
    // A-law in DLS gets the sample's rate and length. A wave that is kept gets the sample's rate too,
    // Since DLS has no other place for it
    const alaw = makeSample(rows.find((r) => r.name === "mono A-law")!);
    alaw.sampleRate = 8000;
    alaw.setRawData(alaw.getRawData() as Uint8Array, 3);
    const [writtenAlaw] = SoundBankLoader.fromArrayBuffer(
        makeBank(alaw).writeDLS()
    ).samples;
    check(
        writtenAlaw.sampleRate === 8000 &&
            equals(
                dataOf(writtenAlaw.getRawData() as Uint8Array),
                pcm.alaw.subarray(0, 3)
            ),
        "an A-law wave in DLS gets the sample's rate and is cut to its length"
    );
    const kept = makeSample(rows.find((r) => r.name === "MS ADPCM")!);
    kept.sampleRate = 8000;
    const [writtenADPCM] = SoundBankLoader.fromArrayBuffer(
        makeBank(kept).writeDLS()
    ).samples;
    const info = AudioFiles.inspect(writtenADPCM.getRawData() as Uint8Array);
    const original = AudioFiles.inspect(adpcm);
    // The rate and the average bytes per second change, the rest of the fmt chunk stays
    const averageOf = (fmt: Uint8Array) =>
        new DataView(fmt.buffer, fmt.byteOffset).getUint32(8, true);
    check(
        info.kind === "wav" &&
            original.kind === "wav" &&
            equals(info.fmt.subarray(0, 4), original.fmt.subarray(0, 4)) &&
            equals(info.fmt.subarray(12), original.fmt.subarray(12)) &&
            info.sampleRate === 8000 &&
            averageOf(info.fmt) === Math.round((11_100 * 8000) / 22_050) &&
            equals(info.data, original.data) &&
            equals(info.fact ?? [], original.fact ?? [1]) &&
            writtenADPCM.sampleRate === 8000 &&
            writtenADPCM.loopEnd === 3,
        "an ADPCM wave keeps its data, its fact chunk and its loop, and gets the sample's rate"
    );
    // The DLS reader reads the length from the blocks
    check(
        writtenADPCM.sampleLength === 2 * 500,
        `and its length is counted from its blocks (${writtenADPCM.sampleLength})`
    );
    // A fact chunk after the data is kept too, also for a format that core decodes
    const lateFact = makeSample({
        ...rows.find((r) => r.name === "stereo A-law")!,
        data: joinBytes(
            wav(6, 8, pcm.alaw, 2),
            new Uint8Array(16),
            ascii("fact"),
            number(4, 4),
            number(2, 4)
        )
    });
    const [writtenLateFact] = SoundBankLoader.fromArrayBuffer(
        makeBank(lateFact).writeDLS()
    ).samples;
    const lateInfo = AudioFiles.inspect(
        writtenLateFact.getRawData() as Uint8Array
    );
    check(
        lateInfo.kind === "wav" && equals(lateInfo.fact, number(2, 4)),
        "a stereo A-law wave keeps the fact chunk that came after its data and zeros"
    );
    const [writtenExtensible] = SoundBankLoader.fromArrayBuffer(
        makeBank(
            makeSample(rows.find((r) => r.name === "stereo s16 EXTENSIBLE")!)
        ).writeDLS()
    ).samples;
    // Read by hand, since reading the file gives every EXTENSIBLE chunk as a plain one.
    // A written wave starts with its fmt chunk, right after "RIFF", the size and "WAVE"
    const file = writtenExtensible.getRawData() as Uint8Array;
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    check(
        equals(file.subarray(12, 16), ascii("fmt ")) &&
            view.getUint32(16, true) === 16 &&
            view.getUint16(20, true) === 1 &&
            view.getUint16(22, true) === 2,
        "a kept EXTENSIBLE wave gets the plain fmt chunk of its format"
    );
}

finish("sample_formats_test");
