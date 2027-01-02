/**
 * Reads and writes WAV files, and tells what audio the raw data of a sample holds.
 *
 * @group Utilities
 * @module
 */
import type { WaveWriteOptions } from "../types";
import { decodeFLAC, getFLACLength, readFLACHeader } from "./flac";
import { decodePCM } from "./pcm";
import { decodeVorbis, getVorbisLength, readVorbisHeader } from "./vorbis";
import {
    checkDecodable,
    DEFAULT_WAV_WRITE_OPTIONS,
    getWAVLength,
    isWAVFile,
    readChunks,
    readWAVFile,
    readWAVInfo,
    type WAVFileInfo,
    writeWAVFile
} from "./wav";

// The one place that knows the audio files core uses. Supporting another format only needs changes
// In this folder, and in the rules of the sound bank writers for what their format can carry

/**
 * Said for every sample that can't be decoded. A sample decodes, or it doesn't, the library doesn't tell failures apart.
 * @internal
 */
export const DECODING_HINT =
    "The data is damaged or unsupported, or BasicSoundBank.ready wasn't awaited.";

// What inspect read from each file. Every check of a sample reads its headers, sometimes at a note-on,
// And the bytes of raw data never change after they were read. A WeakMap lets a file go with its sample
const INFO_CACHE = new WeakMap<Uint8Array, AudioFileInfo>();

/**
 * What {@link inspect} reads from the headers of a file.
 * @internal
 */
export type AudioFileInfo =
    | WAVFileInfo
    // 16-bit points, as SoundFont 2 stores them. They aren't a file
    | { kind: "points"; format: "s16le"; channels: 1; data: Uint8Array }
    | {
          kind: "vorbis";
          channels: number;
          sampleRate: number;
          data: Uint8Array;
      }
    | {
          kind: "flac";
          channels: number;
          sampleRate: number;
          bits: number;
          data: Uint8Array;
      }
    // Anything else, such as MP3. Core can't decode it
    | { kind: "other" };

/**
 * Resolves when compressed data can be decoded. Only Ogg Vorbis needs it.
 * @internal
 */
export { VORBIS_READY as ready } from "./vorbis";

/**
 * Reads a WAV file into PCM audio data, the counterpart of {@link writeWAV}.
 *
 * It reads all the formats of {@link WaveFormat}, including `WAVE_FORMAT_EXTENSIBLE` files.
 * The loop is read from the first loop of the `smpl` chunk. Without one, a `cue ` chunk with exactly two points
 * is taken as the loop start and end, which is how {@link writeWAV} writes it.
 *
 * @param file The binary WAV file.
 * @returns The audio data as 32-bit floats, its format in the file, the sample rate, the loop and the metadata.
 * @throws Error if the file is not a valid or supported WAV file.
 */
export function readWAV(file: ArrayBuffer | Uint8Array) {
    return readWAVFile(file);
}

/**
 * Converts PCM audio data into a fully valid WAV file.
 *
 * The metadata uses the `INFO` chunk to write the information. It is encoded with `utf-8`.
 *
 * > **Tip**
 * >
 * > To write the audio of {@link readWAV} without changing it, turn `normalizeAudio` off:
 * > `AudioFiles.writeWAV(wav.audioData, wav.sampleRate, { ...wav, normalizeAudio: false })`
 *
 * @example
 * Refer to `examples/midi_to_wav_node.ts` for an example of rendering audio data to a WAV file.
 *
 * @param audioData The PCM audio data. For stereo, pass `[leftData, rightData]`.
 * @param sampleRate The sample rate, in Hertz.
 * @param options Additional options for writing the file.
 * @returns The binary file.
 * @throws Error if the file would be larger than 4 GB.
 */
export function writeWAV(
    audioData: Float32Array[],
    sampleRate: number,
    options: Partial<WaveWriteOptions> = DEFAULT_WAV_WRITE_OPTIONS
) {
    return writeWAVFile(audioData, sampleRate, options);
}

/**
 * Tells how the raw data of a sample stores its audio, from its headers only. Nothing is decoded.
 *
 * > **Tip**
 * >
 * > [Sample Data](../../../docs/extra/sample-data.md) lists what each format is and what the sound bank
 * > writers do with it.
 *
 * @param rawData The raw data of a sample, see {@link BasicSample.getRawData}.
 * Core reads the headers of an array only once, so its bytes must not change after this.
 * @returns The format, see {@link AudioFileFormat}.
 */
export function getFormat(rawData: Int16Array | Uint8Array) {
    const info = inspect(rawData);
    switch (info.kind) {
        case "points": {
            return info.format;
        }
        case "wav": {
            return info.channels === 1 && info.format ? info.format : "other";
        }
        case "vorbis": {
            return info.channels === 1 ? "vorbis" : "other";
        }
        case "flac": {
            return info.channels === 1 ? "flac" : "other";
        }
        default: {
            return "other";
        }
    }
}

/**
 * Tells if the raw data of a sample is compressed, from its headers only: an Ogg Vorbis or FLAC stream,
 * an A-law WAV file, or data that core can't play, which may hold any kind of compression.
 * SoundFont 3 files store compressed data unchanged and the rest as 16-bit points.
 *
 * @param rawData The raw data of a sample, see {@link BasicSample.getRawData}.
 * Undefined, for a sample without raw data, isn't compressed.
 * Core reads the headers of an array only once, so its bytes must not change after this.
 * @returns If the data is compressed.
 */
export function isCompressed(rawData: Int16Array | Uint8Array | undefined) {
    if (!rawData) return false;
    const format = getFormat(rawData);
    return (
        format === "vorbis" ||
        format === "flac" ||
        format === "alaw" ||
        format === "other"
    );
}

/**
 * Reads what a file holds from its headers, once for each array. It never throws and decodes nothing.
 * @param rawData The raw data of a sample. Its bytes must not change after this.
 * @internal
 */
export function inspect(rawData: Int16Array | Uint8Array): AudioFileInfo {
    if (rawData instanceof Int16Array) {
        const { buffer, byteOffset, byteLength } = rawData;
        return {
            kind: "points",
            format: "s16le",
            channels: 1,
            data: new Uint8Array(buffer, byteOffset, byteLength)
        };
    }
    let info = INFO_CACHE.get(rawData);
    if (info) return info;
    if (isWAVFile(rawData)) info = readWAVInfo(readChunks(rawData, 12));
    else {
        const vorbis = readVorbisHeader(rawData);
        const flac = readFLACHeader(rawData);
        if (vorbis) info = { kind: "vorbis", ...vorbis, data: rawData };
        // SFe lists no other bit depths (SFe 4.0, section 6.3), so core treats them like any unknown data
        else if (flac && [8, 16, 24].includes(flac.bits))
            info = { kind: "flac", ...flac, data: rawData };
        else info = { kind: "other" };
    }
    INFO_CACHE.set(rawData, info);
    return info;
}

/**
 * Reads the length of a file without decoding it.
 * @param rawData The raw data of a sample.
 * @returns The length in sample points, or undefined for data that core can't read the length of.
 * A damaged Ogg Vorbis stream can still get a result.
 * @internal
 */
export function getLength(rawData: Int16Array | Uint8Array) {
    const info = inspect(rawData);
    switch (info.kind) {
        case "points": {
            return rawData.length;
        }
        case "wav": {
            return getWAVLength(info);
        }
        case "vorbis": {
            return getVorbisLength(info.data);
        }
        case "flac": {
            return getFLACLength(info.data);
        }
        default: {
            return undefined;
        }
    }
}

/**
 * Decodes a whole file.
 * @param rawData The raw data of a sample.
 * @returns The audio of each channel.
 * @throws Error if the data can't be decoded.
 * @internal
 */
export function decode(rawData: Int16Array | Uint8Array) {
    const info = inspect(rawData);
    if (info.kind === "points") return decodePCM(info.data, "s16le");
    if (info.kind === "wav" || info.kind === "damaged") {
        checkDecodable(info);
        return decodePCM(info.data, info.format, info.channels);
    }
    let channels: Float32Array[] | undefined;
    if (info.kind === "vorbis") channels = decodeVorbis(info.data);
    else if (info.kind === "flac") channels = decodeFLAC(info.data);
    if (!channels) throw new Error("Invalid or unsupported compressed data.");
    return channels;
}
