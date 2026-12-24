/**
 * Tests AudioFiles without the WAV reader and writer (see wav_test.ts): what it reads from the headers of a file,
 * the length, the format, decoding and the WAV header that the SoundFont writer puts before SFe containers.
 */
import { describe, expect, test } from "vitest";
import { AudioFiles, type WaveWriteFormat } from "../../src";
import { getFormatChunks, getWAVHeader } from "../../src/utils/audio_files/wav";
import { buildWAV, inspectWAV, joinBytes } from "../soundbank/sfe_file_builder";
import { computingTime } from "./computing_time";
import { encodeSquareWave } from "./encode_vorbis";

await AudioFiles.ready;

const ascii = (text: string) =>
    new Uint8Array([...text].map((c) => c.charCodeAt(0)));
const number = (value: number, bytes: number) =>
    new Uint8Array(bytes).map((_, i) => (value >>> (i * 8)) & 0xff);
const bytesOf = (data: ArrayBufferView) =>
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength);

// An ADPCM WAV file. Only the size of its data matters, it's never decoded
const adpcmWAV = (
    tag: number,
    channels: number,
    blockAlign: number,
    dataSize: number,
    fact?: number
) =>
    joinBytes(
        ascii("RIFF"),
        number(0, 4),
        ascii("WAVEfmt "),
        number(20, 4),
        number(tag, 2),
        number(channels, 2),
        number(22_050, 4),
        number(11_100, 4),
        number(blockAlign, 2),
        number(4, 2),
        // CbSize and wSamplesPerBlock, which is wrong on purpose since the length comes from the blocks
        number(2, 2),
        number(1, 2),
        ...(fact === undefined
            ? []
            : [ascii("fact"), number(4, 4), number(fact, 4)]),
        ascii("data"),
        number(dataSize, 4),
        new Uint8Array(dataSize)
    );

const monoVorbis = await encodeSquareWave(1, 0.5);
const stereoVorbis = await encodeSquareWave(2, 0.5);
const secondMono = await encodeSquareWave(1, 0.5, 2);

const OGG_CRC_TABLE = new Uint32Array(256).map((_, i) => {
    let r = i << 24;
    for (let k = 0; k < 8; k++)
        r = r & 0x80_00_00_00 ? (r << 1) ^ 0x04_c1_1d_b7 : r << 1;
    return r >>> 0;
});
/**
 * Sets the position of the last page of an Ogg stream, which tells where its audio ends, and fixes the page's checksum.
 */
const setLastPosition = (file: Uint8Array, position: number) => {
    const copy = file.slice();
    let page = 0;
    let last = 0;
    while (page < copy.length) {
        last = page;
        page += 27 + copy[page + 26];
        for (let i = 0; i < copy[last + 26]; i++) page += copy[last + 27 + i];
    }
    const view = new DataView(copy.buffer);
    view.setUint32(last + 6, position, true);
    view.setUint32(last + 10, 0, true);
    view.setUint32(last + 22, 0, true);
    let crc = 0;
    for (let i = last; i < copy.length; i++)
        crc =
            ((crc << 8) ^ OGG_CRC_TABLE[((crc >>> 24) ^ copy[i]) & 0xff]) >>> 0;
    view.setUint32(last + 22, crc, true);
    return copy;
};

const s16Points = new Int16Array([0, 16_384, -32_768, 8192]);
const wav16 = buildWAV(1, 16, bytesOf(s16Points));
const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0x22]);

describe("reading the headers", () => {
    test("16-bit points", () => {
        const points = AudioFiles.inspect(s16Points);
        expect(points).toMatchObject({
            kind: "points",
            format: "s16le",
            data: { length: 8 }
        });
    });

    test("a 16-bit WAV file", () => {
        const wav = inspectWAV(wav16);
        expect(wav).toMatchObject({
            tag: 1,
            bits: 16,
            channels: 1,
            sampleRate: 12_345,
            format: "s16le"
        });
        expect(wav.data).toEqual(bytesOf(s16Points));
        expect(wav.fact).toBeUndefined();
    });

    for (const [tag, bits, format] of [
        [1, 8, "u8"],
        [1, 24, "s24le"],
        [1, 32, "s32le"],
        [3, 32, "f32le"],
        [3, 64, "f64le"],
        [6, 8, "alaw"]
    ] as const) {
        test(`format tag ${tag} with ${bits} bits is ${format}`, () => {
            const info = inspectWAV(buildWAV(tag, bits, new Uint8Array(8)));
            expect(info.format).toBe(format);
        });
    }

    // So the tag and the chunk always agree, and a writer that keeps the chunk writes the plain header
    test("WAVE_FORMAT_EXTENSIBLE takes the format of its SubFormat, and its fmt chunk is the plain one", () => {
        const tagOf = (fmt: Uint8Array) => fmt[0] | (fmt[1] << 8);
        const mono = inspectWAV(
            buildWAV(3, 32, new Uint8Array(8), { extensible: true })
        );
        expect(mono).toMatchObject({ tag: 3, format: "f32le" });
        expect(mono.fmt).toHaveLength(18);
        expect(tagOf(mono.fmt)).toBe(3);
        expect([...mono.fmt.subarray(16)]).toEqual([0, 0]);

        const stereo = inspectWAV(
            buildWAV(1, 16, new Uint8Array(8), {
                channels: 2,
                extensible: true
            })
        );
        expect(stereo).toMatchObject({ tag: 1, channels: 2 });
        expect(stereo.fmt).toHaveLength(16);
        expect(tagOf(stereo.fmt)).toBe(1);
    });

    // The SubFormat starts at byte 24
    for (const formatSize of [18, 24]) {
        test(`an EXTENSIBLE fmt chunk of ${formatSize} bytes is damaged, and keeps its rate`, () => {
            const short = AudioFiles.inspect(
                buildWAV(1, 16, new Uint8Array(8), {
                    extensible: true,
                    formatSize
                })
            );
            expect(short).toMatchObject({
                kind: "damaged",
                sampleRate: 12_345
            });
            expect(short).toHaveProperty(
                "error",
                expect.stringContaining("WAVE_FORMAT_EXTENSIBLE")
            );
        });
    }

    test("an ADPCM file has no format that core decodes, but its chunks and rate are read", () => {
        const adpcm = inspectWAV(adpcmWAV(2, 1, 256, 600, 1000));
        expect(adpcm).toMatchObject({
            tag: 2,
            sampleRate: 22_050,
            fact: { length: 4 },
            fmt: { length: 20 },
            data: { length: 600 }
        });
        expect(adpcm.format).toBeUndefined();
    });

    test("a stereo file", () => {
        const stereo = inspectWAV(
            buildWAV(1, 16, new Uint8Array(8), { channels: 2 })
        );
        expect(stereo.channels).toBe(2);
    });

    const noData = joinBytes(ascii("RIFF"), number(4, 4), ascii("WAVE"));
    const shortFormat = joinBytes(
        ascii("RIFF"),
        number(0, 4),
        ascii("WAVEfmt "),
        number(8, 4),
        new Uint8Array(8),
        ascii("data"),
        number(2, 4),
        new Uint8Array(2)
    );
    const noChannels = buildWAV(1, 16, new Uint8Array(8), { channels: 0 });

    test("a WAV file without a complete fmt or data chunk, or without channels, is damaged", () => {
        expect(
            [noData, shortFormat, noChannels, wav16.subarray(0, 40)].map(
                (file) => AudioFiles.inspect(file).kind
            )
        ).toEqual(["damaged", "damaged", "damaged", "damaged"]);
    });

    test("the error says what is wrong with it", () => {
        expect(() => AudioFiles.readWAV(noChannels)).toThrow("no channels");
        expect(() => AudioFiles.readWAV(noData)).toThrow(
            "no complete fmt or data chunk"
        );
    });

    // The RIFF header and the fmt chunk, without the data chunk
    test("a damaged file keeps the rate of its fmt chunk, if it has one", () => {
        const damaged = AudioFiles.inspect(
            buildWAV(1, 16, new Uint8Array(0)).subarray(0, 12 + 8 + 16)
        );
        expect(damaged).toMatchObject({ kind: "damaged", sampleRate: 12_345 });
        expect(AudioFiles.inspect(noData)).toMatchObject({
            kind: "damaged",
            sampleRate: undefined
        });
    });

    test("the channels and rate of an Ogg Vorbis stream come from its identification header", () => {
        const mono = AudioFiles.inspect(monoVorbis);
        const two = AudioFiles.inspect(stereoVorbis);
        expect(mono).toMatchObject({
            kind: "vorbis",
            channels: 1,
            sampleRate: 44_100
        });
        expect(two).toMatchObject({ kind: "vorbis", channels: 2 });
    });

    test("anything else is other, and nothing throws", () => {
        const garbage: Uint8Array[] = [
            new Uint8Array(0),
            ascii("RIFF"),
            ascii("OggS"),
            ascii("RIFF\0\0\0\0sfbk"),
            flac,
            monoVorbis.subarray(0, 40),
            new Uint8Array(1000).map((_, i) => (i * 7919) % 256)
        ];
        expect(garbage.map((data) => AudioFiles.inspect(data).kind)).toEqual(
            garbage.map(() => "other")
        );
    });

    // Every check of a sample reads its headers, sometimes at a note-on
    test("the headers of a file are read once", () => {
        expect(AudioFiles.inspect(wav16)).toBe(AudioFiles.inspect(wav16));
    });

    test("a chunk after a long run of zeros is read, and the zeros are walked once", () => {
        const padded = joinBytes(
            adpcmWAV(0x55, 1, 1, 400),
            new Uint8Array(50_000_000),
            ascii("fact"),
            number(4, 4),
            number(1234, 4)
        );
        expect(AudioFiles.getLength(padded)).toBe(1234);
        const time = computingTime(() => {
            for (let i = 0; i < 100; i++) AudioFiles.inspect(padded);
        });
        expect(time, "milliseconds for 100 times").toBeLessThan(500);
    });
});

describe("length", () => {
    test("16-bit points", () => {
        expect(AudioFiles.getLength(s16Points)).toBe(4);
    });

    test("PCM counts whole points of all channels", () => {
        expect(AudioFiles.getLength(buildWAV(1, 16, new Uint8Array(9)))).toBe(
            4
        );
        expect(
            AudioFiles.getLength(
                buildWAV(1, 24, new Uint8Array(12), { channels: 2 })
            )
        ).toBe(2);
    });

    test("A-law", () => {
        expect(AudioFiles.getLength(buildWAV(6, 8, new Uint8Array(5)))).toBe(5);
    });

    // MS ADPCM: 7 bytes of header per channel hold 2 points, then each byte holds 2 nibbles
    test("MS ADPCM counts its blocks, also the last one that is cut", () => {
        expect(AudioFiles.getLength(adpcmWAV(2, 1, 256, 256 * 3 + 100))).toBe(
            3 * 500 + 2 + 93 * 2
        );
        // The fact length counts when it's shorter
        expect(
            AudioFiles.getLength(adpcmWAV(2, 1, 256, 256 * 3 + 100, 1600))
        ).toBe(1600);
        expect(
            AudioFiles.getLength(adpcmWAV(2, 1, 256, 256 * 3 + 100, 9999))
        ).toBe(3 * 500 + 2 + 93 * 2);
    });

    test("stereo MS ADPCM, and a cut block without a whole header", () => {
        expect(AudioFiles.getLength(adpcmWAV(2, 2, 512, 512 * 2 + 50))).toBe(
            2 * 500 + 2 + 36
        );
        expect(AudioFiles.getLength(adpcmWAV(2, 2, 512, 512 * 2 + 10))).toBe(
            2 * 500
        );
    });

    test("IMA ADPCM: 4 bytes of header per channel hold 1 point, then 4 bytes per channel hold 8 points", () => {
        expect(AudioFiles.getLength(adpcmWAV(0x11, 1, 256, 256 * 2 + 36))).toBe(
            2 * 505 + 1 + 8 * 8
        );
        expect(AudioFiles.getLength(adpcmWAV(0x11, 2, 512, 512))).toBe(505);
    });

    test("other formats take the fact length, or have none", () => {
        expect(AudioFiles.getLength(adpcmWAV(0x55, 1, 1, 400, 1234))).toBe(
            1234
        );
        expect(AudioFiles.getLength(adpcmWAV(0x55, 1, 1, 400))).toBeUndefined();
    });

    // Zeros may come between the data and the fact chunk. A stereo A-law file has a format that core decodes,
    // But it plays as silence and DLS keeps its fact chunk
    for (const zeros of [0, 8, 16]) {
        test(`the fact chunk may come after the data and ${zeros} zeros`, () => {
            const factAfter = (file: Uint8Array) =>
                joinBytes(
                    file,
                    new Uint8Array(zeros),
                    ascii("fact"),
                    number(4, 4),
                    number(1234, 4)
                );
            const mp3 = factAfter(adpcmWAV(0x55, 1, 1, 400));
            const alaw = inspectWAV(
                factAfter(buildWAV(6, 8, new Uint8Array(4), { channels: 2 }))
            );
            expect(AudioFiles.getLength(mp3)).toBe(1234);
            expect(alaw.fact).toEqual(number(1234, 4));
        });
    }

    test("ADPCM with blocks too small for a header", () => {
        expect(AudioFiles.getLength(adpcmWAV(2, 1, 0, 400, 300))).toBe(300);
        expect(AudioFiles.getLength(adpcmWAV(2, 1, 0, 400))).toBeUndefined();
        expect(AudioFiles.getLength(adpcmWAV(2, 1, 3, 400))).toBeUndefined();
    });

    test("data core can't read has no length", () => {
        expect(AudioFiles.getLength(flac)).toBeUndefined();
        expect(AudioFiles.getLength(wav16.subarray(0, 40))).toBeUndefined();
    });

    test("Ogg Vorbis", () => {
        expect(AudioFiles.getLength(monoVorbis)).toBe(44_100);
    });

    // A chained stream is streams that follow one another, each one starting with its headers
    test("a chained stream plays all its parts", () => {
        const chain = joinBytes(monoVorbis, secondMono);
        const [decoded] = AudioFiles.decode(chain);
        const [first] = AudioFiles.decode(monoVorbis);
        expect(AudioFiles.getLength(chain)).toBe(88_200);
        expect(decoded).toHaveLength(88_200);
        expect(decoded.subarray(0, 44_100)).toEqual(first);
    });

    // A part can end before its last packet does. It decodes longer than its length then.
    // The next part still starts where the length says
    test("a chained stream starts each part where its length says", () => {
        const shortFirst = setLastPosition(monoVorbis, 40_000);
        const chain = joinBytes(shortFirst, secondMono);
        const [decoded] = AudioFiles.decode(chain);
        const [second] = AudioFiles.decode(secondMono);
        expect(AudioFiles.getLength(chain)).toBe(84_100);
        expect(decoded).toHaveLength(84_100);
        expect(decoded.subarray(40_000)).toEqual(second);
    });

    test("a sample has one channel count and one rate, so the chain ends at a part with others", () => {
        const mixed = joinBytes(monoVorbis, stereoVorbis);
        const channels = AudioFiles.decode(mixed);
        expect(AudioFiles.getLength(mixed)).toBe(44_100);
        expect(channels.map((c) => c.length)).toEqual([44_100]);
    });
});

describe("format", () => {
    const formats: [string, Int16Array | Uint8Array, string][] = [
        ["16-bit points", s16Points, "s16le"],
        ["mono u8", buildWAV(1, 8, new Uint8Array(4)), "u8"],
        ["mono s16", wav16, "s16le"],
        ["mono s24", buildWAV(1, 24, new Uint8Array(6)), "s24le"],
        ["mono s32", buildWAV(1, 32, new Uint8Array(8)), "s32le"],
        ["mono f32", buildWAV(3, 32, new Uint8Array(8)), "f32le"],
        ["mono f64", buildWAV(3, 64, new Uint8Array(8)), "f64le"],
        ["mono A-law", buildWAV(6, 8, new Uint8Array(4)), "alaw"],
        [
            "stereo s16",
            buildWAV(1, 16, new Uint8Array(8), { channels: 2 }),
            "other"
        ],
        ["ADPCM", adpcmWAV(2, 1, 256, 256), "other"],
        ["a damaged WAV file", wav16.subarray(0, 40), "other"],
        ["FLAC", flac, "other"],
        ["no bytes", new Uint8Array(0), "other"],
        ["mono Vorbis", monoVorbis, "vorbis"],
        ["stereo Vorbis", stereoVorbis, "other"]
    ];
    for (const [name, data, format] of formats) {
        test(`${name} is ${format}`, () => {
            expect(AudioFiles.getFormat(data)).toBe(format);
            // A-law is a compression, and data that core can't play may hold any kind of it
            expect(AudioFiles.isCompressed(data)).toBe(
                ["vorbis", "alaw", "other"].includes(format)
            );
        });
    }

    test("a sample without raw data isn't compressed", () => {
        expect(AudioFiles.isCompressed(undefined)).toBe(false);
    });
});

describe("decoding", () => {
    test("A-law", () => {
        const [alaw] = AudioFiles.decode(
            buildWAV(6, 8, new Uint8Array([0x2a, 0xaa, 0x55, 0xd5, 0x80]))
        );
        // The values of the G.711 table, as 16-bit integers
        expect([...alaw.map((v) => v * 32_768)]).toEqual([
            -32_256, 32_256, -8, 8, 5504
        ]);
    });

    test("32-bit integers", () => {
        expect([
            ...AudioFiles.decode(
                buildWAV(1, 32, bytesOf(new Int32Array([2 ** 30, -(2 ** 31)])))
            )[0]
        ]).toEqual([0.5, -1]);
    });

    test("64-bit floats, and one that doesn't fit 32 bits becomes 0", () => {
        expect([
            ...AudioFiles.decode(
                buildWAV(3, 64, bytesOf(new Float64Array([0.25, 1e300, -1])))
            )[0]
        ]).toEqual([0.25, 0, -1]);
    });

    test("floats over 1 are kept, NaN and infinity become 0", () => {
        expect([
            ...AudioFiles.decode(
                buildWAV(
                    3,
                    32,
                    bytesOf(new Float32Array([1.5, NaN, -Infinity, -2]))
                )
            )[0]
        ]).toEqual([1.5, 0, 0, -2]);
    });

    test("every channel of a stereo file", () => {
        const stereo = AudioFiles.decode(
            buildWAV(1, 16, bytesOf(new Int16Array([1, 2, 3, 4])), {
                channels: 2
            })
        );
        expect(stereo.map((c) => [...c])).toEqual([
            [1 / 32_768, 3 / 32_768],
            [2 / 32_768, 4 / 32_768]
        ]);
    });

    test("16-bit points", () => {
        expect([...AudioFiles.decode(s16Points)[0]]).toEqual([
            0, 0.5, -1, 0.25
        ]);
    });

    test("Ogg Vorbis", () => {
        const [vorbis] = AudioFiles.decode(monoVorbis);
        expect(vorbis).toHaveLength(44_100);
        expect(vorbis.every((v) => Number.isFinite(v))).toBe(true);
        expect(Math.abs(vorbis[1000])).toBeGreaterThan(0.3);
    });

    test("ADPCM can't be decoded", () => {
        expect(() => AudioFiles.decode(adpcmWAV(2, 1, 256, 256))).toThrow(
            "Unsupported WAVE format 2"
        );
    });

    test("a damaged WAV file can't be decoded", () => {
        expect(() => AudioFiles.decode(wav16.subarray(0, 40))).toThrow(
            "no complete fmt or data chunk"
        );
    });

    test("the error for other data doesn't name Ogg Vorbis", () => {
        expect(() => AudioFiles.decode(flac)).toThrow(
            /^Invalid or unsupported compressed data\.$/
        );
    });
});

describe("parts for sound bank writers", () => {
    // The way the SoundFont writer makes an SFe container from points
    const wrap = (
        points: Uint8Array,
        format: WaveWriteFormat,
        sampleRate: number
    ) => [
        getWAVHeader(points.length, format, 1, sampleRate, 0, "Test"),
        points
    ];

    test("a wrapped WAV file counts the pad byte and is read back as it was", () => {
        const points = new Uint8Array([1, 2, 3]);
        const file = joinBytes(...wrap(points, "u8", 22_050));
        // The size of the RIFF chunk counts the pad byte that has to follow the odd data
        expect(new DataView(file.buffer).getUint32(4, true)).toBe(
            file.length - 8 + 1
        );
        const wav = AudioFiles.readWAV(joinBytes(file, new Uint8Array(1)));
        expect(wav).toMatchObject({ format: "u8", sampleRate: 22_050 });
        expect([...wav.audioData[0]]).toEqual([
            -127 / 128,
            -126 / 128,
            -125 / 128
        ]);
    });

    test("floats get the cbSize field and a fact chunk", () => {
        const floats = inspectWAV(
            joinBytes(...wrap(new Uint8Array(12), "f32le", 8000))
        );
        expect(floats.format).toBe("f32le");
        expect(floats.fmt).toHaveLength(18);
        expect(floats.fact).toEqual(number(3, 4));
    });

    test("a WAV file can't be larger than 4 GB, and the error names what was written", () => {
        expect(() =>
            getWAVHeader(0xff_ff_ff_f0, "s16le", 1, 44_100, 0, 'Sample "Big"')
        ).toThrow('Sample "Big" is too long for a WAV file.');
    });

    test("the fmt and fact chunks of an A-law wave", () => {
        const chunks = joinBytes(...getFormatChunks("alaw", 1, 8000, 10));
        const alaw = inspectWAV(
            joinBytes(
                ascii("RIFF"),
                number(0, 4),
                ascii("WAVE"),
                chunks,
                ascii("data"),
                number(10, 4),
                new Uint8Array(10)
            )
        );
        expect(alaw).toMatchObject({ format: "alaw", sampleRate: 8000 });
        expect(alaw.fmt).toHaveLength(18);
        expect(alaw.fact).toEqual(number(10, 4));
    });

    test("16-bit PCM gets a short fmt chunk and no fact chunk", () => {
        const chunks = getFormatChunks("s16le", 1, 8000, 10);
        expect(chunks.map((c) => c.length)).toEqual([8 + 16]);
    });
});
