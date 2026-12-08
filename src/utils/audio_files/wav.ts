import type {
    WaveFormat,
    WaveMetadata,
    WaveReadResult,
    WaveWriteFormat,
    WaveWriteOptions
} from "../types";
import {
    readLittleEndian,
    writeDword,
    writeWord
} from "../byte_functions/little_endian";
import {
    readBinaryString,
    writeBinaryStringIndexed
} from "../byte_functions/string";
import { encodeUTF8, readInfoText } from "../byte_functions/utf8";
import { fillWithDefaults } from "../fill_with_defaults";
import { IndexedByteArray } from "../indexed_array";
import { type FourCC, RIFFChunk } from "../riff_chunk";
import { BYTES_PER_POINT, decodePCM, encodePCM, getWriteFormat } from "./pcm";

/**
 * Wav.ts
 * purpose: reads and writes WAV files
 */

export const DEFAULT_WAV_WRITE_OPTIONS: WaveWriteOptions = {
    format: "s16le",
    normalizeAudio: true,
    loopStart: undefined,
    loopEnd: undefined,
    metadata: {}
};

// The INFO chunks of the metadata, in the order they are written
const WAV_INFO_CHUNKS: [FourCC, keyof WaveMetadata][] = [
    ["IART", "artist"],
    ["IPRD", "album"],
    ["IGNR", "genre"],
    ["INAM", "title"]
];

// The format tag of each point format. The bits per sample come from the size of a point
const FORMAT_TAGS: Record<WaveFormat, number> = {
    u8: 1,
    s16le: 1,
    s24le: 1,
    s32le: 1,
    f32le: 3,
    f64le: 3,
    alaw: 6
};

// WAVE_FORMAT_EXTENSIBLE has the real format tag in its SubFormat field
const EXTENSIBLE_TAG = 0xff_fe;

export interface WAVChunk {
    id: string;
    data: Uint8Array;
}

/**
 * A WAV file with a complete `fmt ` and `data` chunk.
 */
export interface WAVInfo {
    kind: "wav";
    /**
     * The format tag. For `WAVE_FORMAT_EXTENSIBLE` it's the one of its SubFormat.
     */
    tag: number;
    channels: number;
    sampleRate: number;
    bits: number;
    /**
     * The size of a block. A PCM block holds one point of each channel, a compressed one holds more.
     */
    blockAlign: number;
    /**
     * The format of the points, only if core can decode them.
     */
    format?: WaveFormat;
    /**
     * The first `fmt `, `fact` and `data` chunks without their headers. The data is cut where the file ends.
     * A `WAVE_FORMAT_EXTENSIBLE` chunk is given as the plain one of its SubFormat, which is a copy.
     */
    fmt: Uint8Array;
    fact?: Uint8Array;
    data: Uint8Array;
}

/**
 * A WAV file, or one without a complete `fmt ` or `data` chunk or without channels.
 * Such a damaged file still has the sample rate if its `fmt ` chunk holds it, since a DLS sample takes its rate from there,
 * and the error that says what is wrong with it.
 */
export type WAVFileInfo =
    WAVInfo | { kind: "damaged"; sampleRate?: number; error: string };

/**
 * Checks if the data starts like a WAV file.
 */
export function isWAVFile(data: Uint8Array) {
    return (
        readBinaryString(data, 4) === "RIFF" &&
        readBinaryString(data, 4, 8) === "WAVE"
    );
}

/**
 * Splits data into RIFF chunks, up to the end of the data. A chunk that is too long ends with the data.
 * @param data The data. The chunks are views into it.
 * @param offset Where the first chunk starts.
 */
export function readChunks(data: Uint8Array, offset: number) {
    // Chunk IDs are letters and digits with optional trailing spaces, a pad byte is usually zero
    const isFourCC = (at: number) =>
        /^(?=.{4}$)[\dA-Za-z]+ *$/.test(readBinaryString(data, 4, at));
    const fits = (at: number) =>
        at + 8 + readLittleEndian(data, 4, at + 4) <= data.length;
    const chunks = new Array<WAVChunk>();
    while (offset + 8 <= data.length) {
        // Some files have a lot of zeros between or after the chunks, and no chunk name starts with one.
        // A name of four zeros followed by a size that fits is a chunk though, and it is skipped whole.
        // Its pad byte, if there is one, is zero and gets skipped here next
        if (data[offset] === 0) {
            const size = readLittleEndian(data, 4, offset + 4);
            offset +=
                readLittleEndian(data, 4, offset) === 0 &&
                size > 0 &&
                fits(offset)
                    ? 8 + size
                    : 1;
            continue;
        }
        const size = readLittleEndian(data, 4, offset + 4);
        const end = offset + 8 + size;
        chunks.push({
            id: readBinaryString(data, 4, offset),
            data: data.subarray(offset + 8, end)
        });
        if (size % 2 === 0) {
            offset = end;
            continue;
        }
        // An odd size is followed by a pad byte, but some files don't have it.
        // If a name could start both at the end and one byte later, the one whose size fits the data wins.
        // A missing pad byte is still missed when both fit, as with a "data" chunk under 256 bytes whose audio starts with 0
        const nameAtEnd = isFourCC(end);
        const nameAfterPad = isFourCC(end + 1);
        const hasPad =
            !nameAtEnd || (nameAfterPad && (fits(end + 1) || !fits(end)));
        offset = hasPad ? end + 1 : end;
    }
    return chunks;
}

/**
 * Reads the format of a WAV file from its chunks, without decoding anything.
 */
export function readWAVInfo(chunks: WAVChunk[]): WAVFileInfo {
    // The first chunk of each kind counts
    let fmt = chunks.find((c) => c.id === "fmt ")?.data;
    const data = chunks.find((c) => c.id === "data")?.data;
    const damaged = (error: string) =>
        ({
            kind: "damaged",
            sampleRate:
                fmt && fmt.length >= 8
                    ? readLittleEndian(fmt, 4, 4)
                    : undefined,
            error
        }) as const;
    if (!fmt || fmt.length < 16 || !data)
        return damaged("The WAVE file has no complete fmt or data chunk.");
    const channels = readLittleEndian(fmt, 2, 2);
    if (channels === 0) return damaged("The WAVE file has no channels.");
    let tag = readLittleEndian(fmt, 2);
    if (tag === EXTENSIBLE_TAG) {
        // The real tag starts the SubFormat at byte 24
        if (fmt.length < 26)
            return damaged(
                "The WAVE file has an incomplete WAVE_FORMAT_EXTENSIBLE fmt chunk."
            );
        tag = readLittleEndian(fmt, 2, 24);
        // The chunk becomes the plain one of that format, so the tag and the chunk agree.
        // PCM has no cbSize and the other formats have it as 0. Nothing reads the rest of the extension
        const plain = new Uint8Array(tag === 1 ? 16 : 18);
        plain.set(fmt.subarray(0, 16));
        plain.set([tag & 0xff, tag >> 8]);
        fmt = plain;
    }
    const bits = readLittleEndian(fmt, 2, 14);
    return {
        kind: "wav",
        tag,
        channels,
        sampleRate: readLittleEndian(fmt, 4, 4),
        bits,
        blockAlign: readLittleEndian(fmt, 2, 12),
        format: (Object.keys(FORMAT_TAGS) as WaveFormat[]).find(
            (f) => FORMAT_TAGS[f] === tag && BYTES_PER_POINT[f] * 8 === bits
        ),
        fmt,
        fact: chunks.find((c) => c.id === "fact")?.data,
        data
    };
}

/**
 * Counts the points in an MS or IMA ADPCM block of the given size, the way ffmpeg does.
 * A block starts with a header for each channel that holds the first points, and every point after it takes 4 bits.
 * @returns The points, or 0 if the block is too small for its headers.
 */
function getADPCMPoints(tag: number, channels: number, size: number) {
    // MS ADPCM: 7 bytes of header per channel hold 2 points
    if (tag === 2) {
        const rest = size - 7 * channels;
        return rest < 0 ? 0 : 2 + Math.floor((rest * 2) / channels);
    }
    // IMA ADPCM: 4 bytes of header per channel hold 1 point, then every 4 bytes of a channel hold 8 points
    const rest = size - 4 * channels;
    return rest < 0 ? 0 : 1 + Math.floor(rest / (4 * channels)) * 8;
}

/**
 * Gets the length of a WAV file in sample points, without decoding it.
 * @returns The length, or undefined if a compressed format has no length that core can read.
 */
export function getWAVLength(info: WAVInfo) {
    const { format, channels, data, tag, bits, blockAlign, fact } = info;
    if (format)
        return Math.floor(data.length / (BYTES_PER_POINT[format] * channels));
    // Compressed formats store the length in the fact chunk
    const factLength =
        fact && fact.length >= 4 ? readLittleEndian(fact, 4) : undefined;
    const isADPCM = tag === 2 || (tag === 0x11 && bits === 4);
    const blockPoints = isADPCM ? getADPCMPoints(tag, channels, blockAlign) : 0;
    if (blockPoints === 0) return factLength;
    // The fact length of ADPCM is often a little too long, so the points of the blocks limit it
    const length =
        Math.floor(data.length / blockAlign) * blockPoints +
        getADPCMPoints(tag, channels, data.length % blockAlign);
    return Math.min(length, factLength ?? length);
}

/**
 * Checks that core can decode the points of a WAV file.
 * @throws Error if the file is damaged or core can't decode its format.
 */
export function checkDecodable(
    info: WAVFileInfo
): asserts info is WAVInfo & { format: WaveFormat } {
    if (info.kind === "damaged") throw new Error(info.error);
    if (!info.format)
        throw new Error(
            `Unsupported WAVE format ${info.tag} with ${info.bits} bits per sample.`
        );
}

/**
 * Gets the `fmt ` chunk of a WAV file and, for formats other than integers, the `fact` chunk with the length.
 * @param format The format of the points.
 * @param channels The amount of channels.
 * @param sampleRate The sample rate, in Hertz.
 * @param length The length in sample points.
 * @returns The chunks with their headers.
 */
export function getFormatChunks(
    format: WaveFormat,
    channels: number,
    sampleRate: number,
    length: number
) {
    const tag = FORMAT_TAGS[format];
    const blockAlign = channels * BYTES_PER_POINT[format];
    // Formats other than integers need the cbSize field and the fact chunk
    const isPCM = tag === 1;
    const fmt = new IndexedByteArray(isPCM ? 16 : 18);
    writeWord(fmt, tag);
    writeWord(fmt, channels);
    writeDword(fmt, sampleRate);
    writeDword(fmt, sampleRate * blockAlign);
    writeWord(fmt, blockAlign);
    writeWord(fmt, BYTES_PER_POINT[format] * 8);
    const chunks = [RIFFChunk.write("fmt ", fmt)];
    if (!isPCM) {
        const fact = new IndexedByteArray(4);
        writeDword(fact, length);
        chunks.push(RIFFChunk.write("fact", fact));
    }
    return chunks;
}

/**
 * Gets everything of a WAV file that comes before its sample data.
 * If the sample data has an odd length, one byte has to follow it.
 * @param dataSize The size of the sample data, in bytes.
 * @param format The format of the sample data.
 * @param channels The amount of channels.
 * @param sampleRate The sample rate, in Hertz.
 * @param extraSize The size of the chunks after the sample data, in bytes.
 * @param name What is written, for the error.
 * @throws Error if the file would be larger than 4 GB, which the 32-bit sizes of a WAV file can't hold.
 */
export function getWAVHeader(
    dataSize: number,
    format: WaveWriteFormat,
    channels: number,
    sampleRate: number,
    extraSize: number,
    name: string
) {
    const formatChunks = getFormatChunks(
        format,
        channels,
        sampleRate,
        dataSize / (channels * BYTES_PER_POINT[format])
    );
    const formatSize = formatChunks.reduce((sum, c) => sum + c.length, 0);
    const riffSize = 4 + formatSize + 8 + dataSize + (dataSize % 2) + extraSize;
    if (riffSize > 0xff_ff_ff_ff)
        throw new Error(`${name} is too long for a WAV file.`);
    const header = new IndexedByteArray(12 + formatSize + 8);
    writeBinaryStringIndexed(header, "RIFF");
    writeDword(header, riffSize);
    writeBinaryStringIndexed(header, "WAVE");
    for (const chunk of formatChunks) {
        header.set(chunk, header.currentIndex);
        header.currentIndex += chunk.length;
    }
    writeBinaryStringIndexed(header, "data");
    writeDword(header, dataSize);
    return header;
}

/**
 * Reads a WAV file with its loop and metadata. See {@link AudioFiles.readWAV}.
 */
export function readWAVFile(file: ArrayBuffer | Uint8Array) {
    const bytes = ArrayBuffer.isView(file)
        ? new Uint8Array(file.buffer, file.byteOffset, file.byteLength)
        : new Uint8Array(file);
    if (!isWAVFile(bytes)) throw new Error("Not a WAVE file.");
    // The size of the RIFF chunk is ignored
    const chunks = readChunks(bytes, 12);
    const info = readWAVInfo(chunks);
    checkDecodable(info);
    const audioData = decodePCM(info.data, info.format, info.channels);
    const result: WaveReadResult = {
        audioData,
        sampleRate: info.sampleRate,
        format: info.format,
        metadata: {}
    };

    let loop: { start: number; end: number } | undefined;
    const cuePoints = new Array<{ id: number; offset: number }>();
    const namedCues = new Set<number>();
    for (const { id, data } of chunks) {
        switch (id) {
            case "smpl": {
                // 36 bytes of header, then the loops of 24 bytes each
                if (data.length >= 36 + 24 && readLittleEndian(data, 4, 28) > 0)
                    loop = {
                        start: readLittleEndian(data, 4, 36 + 8),
                        // The smpl end point is played too, so +1 for an exclusive end
                        end: readLittleEndian(data, 4, 36 + 12) + 1
                    };
                break;
            }

            case "cue ": {
                const count = data.length >= 4 ? readLittleEndian(data, 4) : 0;
                for (
                    let i = 0;
                    i < count && 4 + (i + 1) * 24 <= data.length;
                    i++
                ) {
                    // The ID comes first and the sample offset last
                    cuePoints.push({
                        id: readLittleEndian(data, 4, 4 + i * 24),
                        offset: readLittleEndian(data, 4, 4 + i * 24 + 20)
                    });
                }
                break;
            }

            case "LIST": {
                const type = readBinaryString(data, 4);
                for (const c of readChunks(data, 4)) {
                    if (type === "adtl") {
                        if (
                            ["labl", "note", "ltxt"].includes(c.id) &&
                            c.data.length >= 4
                        )
                            namedCues.add(readLittleEndian(c.data, 4));
                    } else if (type === "INFO") {
                        const field = WAV_INFO_CHUNKS.find(
                            ([fourCC]) => fourCC === c.id
                        )?.[1];
                        if (field)
                            result.metadata[field] = readInfoText(c.data);
                    }
                }
                break;
            }
        }
    }

    const [cueStart, cueEnd] = cuePoints;
    if (
        !loop &&
        cuePoints.length === 2 &&
        !namedCues.has(cueStart.id) &&
        !namedCues.has(cueEnd.id)
    ) {
        loop = { start: cueStart.offset, end: cueEnd.offset };
    }
    const length = audioData[0].length;
    if (loop && loop.start < loop.end && loop.start < length) {
        result.loopStart = loop.start;
        result.loopEnd = Math.min(loop.end, length);
    }
    return result;
}

/**
 * Writes PCM audio data as a WAV file. See {@link AudioFiles.writeWAV}.
 */
export function writeWAVFile(
    audioData: Float32Array[],
    sampleRate: number,
    options: Partial<WaveWriteOptions>
) {
    const fullOptions = fillWithDefaults(options, DEFAULT_WAV_WRITE_OPTIONS);
    const { loopStart, loopEnd, metadata } = fullOptions;
    const format = getWriteFormat(fullOptions.format);

    // The chunks after the audio
    const extra = new Array<Uint8Array>();
    const info = new Array<Uint8Array>();
    for (const [fourCC, field] of WAV_INFO_CHUNKS) {
        const text = metadata[field];
        if (text)
            info.push(RIFFChunk.writeParts(fourCC, [encodeUTF8(text), [0]]));
    }
    if (info.length > 0) {
        info.unshift(
            RIFFChunk.writeParts("ICMT", [
                encodeUTF8("Created with SpessaSynth"),
                [0]
            ])
        );
        extra.push(RIFFChunk.writeParts("INFO", info, false, true));
    }
    if (loopStart !== undefined && loopEnd !== undefined) {
        const cue = new IndexedByteArray(4 + 2 * 24);
        writeDword(cue, 2); // Cue points count
        for (const [id, point] of [loopStart, loopEnd].entries()) {
            writeDword(cue, id); // DwIdentifier
            writeDword(cue, 0); // DwPosition
            writeBinaryStringIndexed(cue, "data"); // FccChunk
            writeDword(cue, 0); // ChunkStart, always 0
            writeDword(cue, 0); // BlockStart, always 0
            writeDword(cue, point); // SampleOffset
        }
        extra.push(RIFFChunk.write("cue ", cue));
    }

    let gain = 1;
    if (fullOptions.normalizeAudio) {
        let peak = 0;
        for (const channel of audioData) {
            for (const point of channel) {
                const value = Math.abs(point);
                if (value > peak) peak = value;
            }
        }
        if (peak > 0) {
            // The largest integer is one step below 1
            const limit =
                format === "f32le"
                    ? 1
                    : 1 - 2 ** (1 - BYTES_PER_POINT[format] * 8);
            gain = limit / peak;
        }
    }

    const dataSize =
        audioData.length * audioData[0].length * BYTES_PER_POINT[format];
    const extraSize = extra.reduce((sum, c) => sum + c.length, 0);
    const header = getWAVHeader(
        dataSize,
        format,
        audioData.length,
        sampleRate,
        extraSize,
        "The audio"
    );
    const file = new Uint8Array(
        header.length + dataSize + (dataSize % 2) + extraSize
    );
    file.set(header);
    // Encoded right into the file, since a long song takes a lot of memory
    encodePCM(
        audioData,
        format,
        file.subarray(header.length, header.length + dataSize),
        gain
    );
    let offset = file.length - extraSize;
    for (const chunk of extra) {
        file.set(chunk, offset);
        offset += chunk.length;
    }
    return file.buffer;
}
