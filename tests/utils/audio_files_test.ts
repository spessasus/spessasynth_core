/**
 * Tests AudioFiles without the WAV reader and writer (see wav_test.ts): what it reads from the headers of a file,
 * the length, the format, decoding and the WAV header that the SoundFont writer puts before SFe containers.
 */
import { spawnSync } from "node:child_process";
import { AudioFiles, type WaveWriteFormat } from "../../src";
import { getFormatChunks, getWAVHeader } from "../../src/utils/audio_files/wav";
import { buildWAV, joinBytes } from "../soundbank/sfe_file_builder";
import { check, finish } from "../synth/sfe/sfe_test_utils";

await AudioFiles.ready;

const ascii = (text: string) =>
    new Uint8Array([...text].map((c) => c.charCodeAt(0)));
const number = (value: number, bytes: number) =>
    new Uint8Array(bytes).map((_, i) => (value >>> (i * 8)) & 0xff);
const bytesOf = (data: ArrayBufferView) =>
    new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
const equals = (a: ArrayLike<number>, b: ArrayLike<number>) =>
    a.length === b.length && Array.from(a).every((v, i) => Object.is(v, b[i]));
const errorOf = (run: () => unknown) => {
    try {
        run();
        return "";
    } catch (error) {
        return String(error);
    }
};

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
const monoVorbis = encodeVorbis(1);
const stereoVorbis = encodeVorbis(2);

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
if (!monoVorbis || !stereoVorbis)
    console.warn("ffmpeg can't encode Ogg Vorbis, so its checks are left out.");

const s16Points = new Int16Array([0, 16_384, -32_768, 8192]);
const wav16 = buildWAV(1, 16, bytesOf(s16Points));
const flac = new Uint8Array([0x66, 0x4c, 0x61, 0x43, 0, 0, 0, 0x22]);

console.info("Reading the headers:");
{
    const points = AudioFiles.inspect(s16Points);
    check(
        points.kind === "points" &&
            points.format === "s16le" &&
            points.data.length === 8,
        "16-bit points"
    );
    const wav = AudioFiles.inspect(wav16);
    check(
        wav.kind === "wav" &&
            wav.tag === 1 &&
            wav.bits === 16 &&
            wav.channels === 1 &&
            wav.sampleRate === 12_345 &&
            wav.format === "s16le" &&
            equals(wav.data, bytesOf(s16Points)) &&
            wav.fact === undefined,
        "a 16-bit WAV file"
    );
    for (const [tag, bits, format] of [
        [1, 8, "u8"],
        [1, 24, "s24le"],
        [1, 32, "s32le"],
        [3, 32, "f32le"],
        [3, 64, "f64le"],
        [6, 8, "alaw"]
    ] as const) {
        const info = AudioFiles.inspect(buildWAV(tag, bits, new Uint8Array(8)));
        check(
            info.kind === "wav" && info.format === format,
            `format tag ${tag} with ${bits} bits is ${format}`
        );
    }
    const extensible = AudioFiles.inspect(
        buildWAV(3, 32, new Uint8Array(8), { extensible: true })
    );
    check(
        extensible.kind === "wav" &&
            extensible.tag === 3 &&
            extensible.format === "f32le",
        "WAVE_FORMAT_EXTENSIBLE takes the format of its SubFormat"
    );
    // So the tag and the chunk always agree, and a writer that keeps the chunk writes the plain header
    const tagOf = (fmt: Uint8Array) => fmt[0] | (fmt[1] << 8);
    const stereoExtensible = AudioFiles.inspect(
        buildWAV(1, 16, new Uint8Array(8), { channels: 2, extensible: true })
    );
    check(
        stereoExtensible.kind === "wav" &&
            stereoExtensible.tag === 1 &&
            stereoExtensible.fmt.length === 16 &&
            tagOf(stereoExtensible.fmt) === 1 &&
            stereoExtensible.channels === 2 &&
            extensible.kind === "wav" &&
            extensible.fmt.length === 18 &&
            tagOf(extensible.fmt) === 3 &&
            extensible.fmt[16] === 0 &&
            extensible.fmt[17] === 0,
        "and its fmt chunk is the plain one of that format"
    );
    // The SubFormat starts at byte 24
    for (const formatSize of [18, 24]) {
        const short = AudioFiles.inspect(
            buildWAV(1, 16, new Uint8Array(8), { extensible: true, formatSize })
        );
        check(
            short.kind === "damaged" &&
                short.error.includes("WAVE_FORMAT_EXTENSIBLE") &&
                short.sampleRate === 12_345,
            `an EXTENSIBLE fmt chunk of ${formatSize} bytes is damaged, and keeps its rate`
        );
    }
    const adpcm = AudioFiles.inspect(adpcmWAV(2, 1, 256, 600, 1000));
    check(
        adpcm.kind === "wav" &&
            adpcm.tag === 2 &&
            adpcm.format === undefined &&
            adpcm.sampleRate === 22_050 &&
            adpcm.fact?.length === 4 &&
            adpcm.fmt.length === 20 &&
            adpcm.data.length === 600,
        "an ADPCM file has no format that core decodes, but its chunks and rate are read"
    );
    const stereo = AudioFiles.inspect(
        buildWAV(1, 16, new Uint8Array(8), { channels: 2 })
    );
    check(stereo.kind === "wav" && stereo.channels === 2, "a stereo file");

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
    check(
        [noData, shortFormat, noChannels, wav16.subarray(0, 40)].every(
            (file) => AudioFiles.inspect(file).kind === "damaged"
        ),
        "a WAV file without a complete fmt or data chunk, or without channels, is damaged"
    );
    check(
        errorOf(() => AudioFiles.readWAV(noChannels)).includes("no channels") &&
            errorOf(() => AudioFiles.readWAV(noData)).includes(
                "no complete fmt or data chunk"
            ),
        `the error says what is wrong with it (${errorOf(() => AudioFiles.readWAV(noChannels))})`
    );
    // The RIFF header and the fmt chunk, without the data chunk
    const damaged = AudioFiles.inspect(
        buildWAV(1, 16, new Uint8Array(0)).subarray(0, 12 + 8 + 16)
    );
    const empty = AudioFiles.inspect(noData);
    check(
        damaged.kind === "damaged" &&
            damaged.sampleRate === 12_345 &&
            empty.kind === "damaged" &&
            empty.sampleRate === undefined,
        "a damaged file keeps the rate of its fmt chunk, if it has one"
    );

    if (monoVorbis && stereoVorbis) {
        const mono = AudioFiles.inspect(monoVorbis);
        const two = AudioFiles.inspect(stereoVorbis);
        check(
            mono.kind === "vorbis" &&
                mono.channels === 1 &&
                mono.sampleRate === 44_100 &&
                two.kind === "vorbis" &&
                two.channels === 2,
            "the channels and rate of an Ogg Vorbis stream come from its identification header"
        );
    }

    const garbage: Uint8Array[] = [
        new Uint8Array(0),
        ascii("RIFF"),
        ascii("OggS"),
        ascii("RIFF\0\0\0\0sfbk"),
        flac,
        monoVorbis?.subarray(0, 40) ?? ascii("OggS"),
        new Uint8Array(1000).map((_, i) => (i * 7919) % 256)
    ];
    check(
        garbage.every((data) => {
            const info = AudioFiles.inspect(data);
            return info.kind === "other";
        }),
        "anything else is other, and nothing throws"
    );

    // Every check of a sample reads its headers, sometimes at a note-on
    check(
        AudioFiles.inspect(wav16) === AudioFiles.inspect(wav16),
        "the headers of a file are read once"
    );
    // So a long run of zeros after the audio is walked once too
    const padded = joinBytes(
        adpcmWAV(0x55, 1, 1, 400),
        new Uint8Array(50_000_000),
        ascii("fact"),
        number(4, 4),
        number(1234, 4)
    );
    check(
        AudioFiles.getLength(padded) === 1234,
        `a chunk after a long run of zeros is read (${AudioFiles.getLength(padded)})`
    );
    const start = performance.now();
    for (let i = 0; i < 100; i++) AudioFiles.inspect(padded);
    const time = performance.now() - start;
    check(time < 500, `and the zeros are walked once (${time.toFixed(1)} ms)`);
}

console.info("Length:");
{
    check(AudioFiles.getLength(s16Points) === 4, "16-bit points");
    check(
        AudioFiles.getLength(buildWAV(1, 16, new Uint8Array(9))) === 4 &&
            AudioFiles.getLength(
                buildWAV(1, 24, new Uint8Array(12), { channels: 2 })
            ) === 2,
        "PCM counts whole points of all channels"
    );
    check(
        AudioFiles.getLength(buildWAV(6, 8, new Uint8Array(5))) === 5,
        "A-law"
    );
    // MS ADPCM: 7 bytes of header per channel hold 2 points, then each byte holds 2 nibbles
    check(
        AudioFiles.getLength(adpcmWAV(2, 1, 256, 256 * 3 + 100)) ===
            3 * 500 + 2 + 93 * 2,
        "MS ADPCM counts its blocks, also the last one that is cut"
    );
    check(
        AudioFiles.getLength(adpcmWAV(2, 1, 256, 256 * 3 + 100, 1600)) ===
            1600 &&
            AudioFiles.getLength(adpcmWAV(2, 1, 256, 256 * 3 + 100, 9999)) ===
                3 * 500 + 2 + 93 * 2,
        "and takes the fact length when it's shorter"
    );
    check(
        AudioFiles.getLength(adpcmWAV(2, 2, 512, 512 * 2 + 50)) ===
            2 * 500 + 2 + 36 &&
            AudioFiles.getLength(adpcmWAV(2, 2, 512, 512 * 2 + 10)) === 2 * 500,
        "stereo MS ADPCM, and a cut block without a whole header"
    );
    // IMA ADPCM: 4 bytes of header per channel hold 1 point, then 4 bytes per channel hold 8 points
    check(
        AudioFiles.getLength(adpcmWAV(0x11, 1, 256, 256 * 2 + 36)) ===
            2 * 505 + 1 + 8 * 8 &&
            AudioFiles.getLength(adpcmWAV(0x11, 2, 512, 512)) === 505,
        "IMA ADPCM"
    );
    check(
        AudioFiles.getLength(adpcmWAV(0x55, 1, 1, 400, 1234)) === 1234 &&
            AudioFiles.getLength(adpcmWAV(0x55, 1, 1, 400)) === undefined,
        "other formats take the fact length, or have none"
    );
    // Zeros may come between the data and the fact chunk. A stereo A-law file has a format that core decodes,
    // But it plays as silence and DLS keeps its fact chunk
    for (const zeros of [0, 8, 16]) {
        const factAfter = (file: Uint8Array) =>
            joinBytes(
                file,
                new Uint8Array(zeros),
                ascii("fact"),
                number(4, 4),
                number(1234, 4)
            );
        const mp3 = factAfter(adpcmWAV(0x55, 1, 1, 400));
        const alaw = AudioFiles.inspect(
            factAfter(buildWAV(6, 8, new Uint8Array(4), { channels: 2 }))
        );
        check(
            AudioFiles.getLength(mp3) === 1234 &&
                alaw.kind === "wav" &&
                equals(alaw.fact ?? [], number(1234, 4)),
            `and the fact chunk may come after the data and ${zeros} zeros (${AudioFiles.getLength(mp3)})`
        );
    }
    check(
        AudioFiles.getLength(adpcmWAV(2, 1, 0, 400, 300)) === 300 &&
            AudioFiles.getLength(adpcmWAV(2, 1, 0, 400)) === undefined &&
            AudioFiles.getLength(adpcmWAV(2, 1, 3, 400)) === undefined,
        "ADPCM with blocks too small for a header"
    );
    check(
        AudioFiles.getLength(flac) === undefined &&
            AudioFiles.getLength(wav16.subarray(0, 40)) === undefined,
        "data core can't read has no length"
    );
    if (monoVorbis)
        check(
            AudioFiles.getLength(monoVorbis) === 44_100,
            `Ogg Vorbis (${AudioFiles.getLength(monoVorbis)})`
        );
    // A chained stream is streams that follow one another, each one starting with its headers
    const secondMono = encodeVorbis(1);
    if (monoVorbis && secondMono && stereoVorbis) {
        const chain = joinBytes(monoVorbis, secondMono);
        const decoded = AudioFiles.decode(chain)?.[0];
        const first = AudioFiles.decode(monoVorbis)?.[0];
        check(
            AudioFiles.getLength(chain) === 88_200 &&
                decoded?.length === 88_200 &&
                first !== undefined &&
                equals(decoded.subarray(0, 44_100), first),
            `a chained stream plays all its parts (length ${AudioFiles.getLength(chain)}, decoded ${decoded?.length})`
        );
        // A part that ends before its last packet does decodes longer than its length.
        // The next part still starts where the length says
        const shortFirst = setLastPosition(monoVorbis, 40_000);
        const shortChain = AudioFiles.decode(
            joinBytes(shortFirst, secondMono)
        )?.[0];
        const second = AudioFiles.decode(secondMono)?.[0];
        check(
            AudioFiles.getLength(joinBytes(shortFirst, secondMono)) ===
                84_100 &&
                shortChain?.length === 84_100 &&
                second !== undefined &&
                equals(shortChain.subarray(40_000), second),
            `a chained stream starts each part where its length says (decoded ${shortChain?.length})`
        );
        // A sample has one channel count and one rate, so the chain ends at a part with others
        const mixed = joinBytes(monoVorbis, stereoVorbis);
        const mixedDecoded = AudioFiles.decode(mixed);
        check(
            AudioFiles.getLength(mixed) === 44_100 &&
                mixedDecoded?.length === 1 &&
                mixedDecoded[0].length === 44_100,
            `a chained stream ends at a part with other channels (length ${AudioFiles.getLength(mixed)}, decoded ${mixedDecoded?.[0].length})`
        );
    }
}

console.info("Format:");
{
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
        ["no bytes", new Uint8Array(0), "other"]
    ];
    if (monoVorbis && stereoVorbis)
        formats.push(
            ["mono Vorbis", monoVorbis, "vorbis"],
            ["stereo Vorbis", stereoVorbis, "other"]
        );
    for (const [name, data, format] of formats) {
        check(
            AudioFiles.getFormat(data) === format,
            `${name} is ${AudioFiles.getFormat(data)}`
        );
        // A-law is a compression, and data that core can't play may hold any kind of it
        const compressed = ["vorbis", "alaw", "other"].includes(format);
        check(
            AudioFiles.isCompressed(data) === compressed,
            `and ${compressed ? "is" : "isn't"} compressed`
        );
    }
    check(
        !AudioFiles.isCompressed(undefined),
        "a sample without raw data isn't compressed"
    );
}

console.info("Decoding:");
{
    const [alaw] = AudioFiles.decode(
        buildWAV(6, 8, new Uint8Array([0x2a, 0xaa, 0x55, 0xd5, 0x80]))
    );
    // The values of the G.711 table, as 16-bit integers
    check(
        equals(
            alaw.map((v) => v * 32_768),
            [-32_256, 32_256, -8, 8, 5504]
        ),
        "A-law"
    );
    check(
        equals(
            AudioFiles.decode(
                buildWAV(1, 32, bytesOf(new Int32Array([2 ** 30, -(2 ** 31)])))
            )[0],
            [0.5, -1]
        ),
        "32-bit integers"
    );
    check(
        equals(
            AudioFiles.decode(
                buildWAV(3, 64, bytesOf(new Float64Array([0.25, 1e300, -1])))
            )[0],
            [0.25, 0, -1]
        ),
        "64-bit floats, and one that doesn't fit 32 bits becomes 0"
    );
    check(
        equals(
            AudioFiles.decode(
                buildWAV(
                    3,
                    32,
                    bytesOf(new Float32Array([1.5, NaN, -Infinity, -2]))
                )
            )[0],
            [1.5, 0, 0, -2]
        ),
        "floats over 1 are kept, NaN and infinity become 0"
    );
    const stereo = AudioFiles.decode(
        buildWAV(1, 16, bytesOf(new Int16Array([1, 2, 3, 4])), {
            channels: 2
        })
    );
    check(
        stereo.length === 2 && equals(stereo[1], [2 / 32_768, 4 / 32_768]),
        "every channel of a stereo file"
    );
    check(
        equals(AudioFiles.decode(s16Points)[0], [0, 0.5, -1, 0.25]),
        "16-bit points"
    );
    if (monoVorbis) {
        const [vorbis] = AudioFiles.decode(monoVorbis);
        check(
            vorbis.length === 44_100 &&
                vorbis.every((v) => Number.isFinite(v)) &&
                Math.abs(vorbis[1000]) > 0.3,
            "Ogg Vorbis"
        );
    }
    check(
        errorOf(() => AudioFiles.decode(adpcmWAV(2, 1, 256, 256))).includes(
            "Unsupported WAVE format 2"
        ),
        "ADPCM can't be decoded"
    );
    check(
        errorOf(() => AudioFiles.decode(wav16.subarray(0, 40))).includes(
            "no complete fmt or data chunk"
        ),
        "a damaged WAV file can't be decoded"
    );
    check(
        errorOf(() => AudioFiles.decode(flac)).endsWith(
            "Invalid or unsupported compressed data."
        ),
        "and the error for other data doesn't name Ogg Vorbis"
    );
}

console.info("Parts for sound bank writers:");
{
    // The way the SoundFont writer makes an SFe container from points
    const wrap = (
        points: Uint8Array,
        format: WaveWriteFormat,
        sampleRate: number
    ) => [
        getWAVHeader(points.length, format, 1, sampleRate, 0, "Test"),
        points
    ];
    const points = new Uint8Array([1, 2, 3]);
    const file = joinBytes(...wrap(points, "u8", 22_050));
    // The size of the RIFF chunk counts the pad byte that has to follow the odd data
    check(
        new DataView(file.buffer).getUint32(4, true) === file.length - 8 + 1,
        "a wrapped WAV file counts the pad byte"
    );
    const wav = AudioFiles.readWAV(joinBytes(file, new Uint8Array(1)));
    check(
        wav.format === "u8" &&
            wav.sampleRate === 22_050 &&
            equals(wav.audioData[0], [-127 / 128, -126 / 128, -125 / 128]),
        "and it's read back as it was"
    );
    const floats = AudioFiles.inspect(
        joinBytes(...wrap(new Uint8Array(12), "f32le", 8000))
    );
    check(
        floats.kind === "wav" &&
            floats.format === "f32le" &&
            floats.fmt.length === 18 &&
            floats.fact !== undefined &&
            new DataView(floats.fact.buffer, floats.fact.byteOffset).getUint32(
                0,
                true
            ) === 3,
        "floats get the cbSize field and a fact chunk"
    );
    check(
        errorOf(() =>
            getWAVHeader(0xff_ff_ff_f0, "s16le", 1, 44_100, 0, 'Sample "Big"')
        ).includes('Sample "Big" is too long for a WAV file.'),
        "a WAV file can't be larger than 4 GB, and the error names what was written"
    );

    const chunks = joinBytes(...getFormatChunks("alaw", 1, 8000, 10));
    const alaw = AudioFiles.inspect(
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
    check(
        alaw.kind === "wav" &&
            alaw.format === "alaw" &&
            alaw.sampleRate === 8000 &&
            alaw.fmt.length === 18 &&
            alaw.fact !== undefined &&
            new DataView(alaw.fact.buffer, alaw.fact.byteOffset).getUint32(
                0,
                true
            ) === 10,
        "the fmt and fact chunks of an A-law wave"
    );
    check(
        getFormatChunks("s16le", 1, 8000, 10).length === 1 &&
            getFormatChunks("s16le", 1, 8000, 10)[0].length === 8 + 16,
        "16-bit PCM gets neither"
    );
}

finish("audio_files_test");
