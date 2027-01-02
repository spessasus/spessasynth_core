import * as AudioFiles from "../utils/audio_files/audio_files";
import {
    BYTES_PER_POINT,
    encodePCM,
    getWriteFormat
} from "../utils/audio_files/pcm";
import type { WaveFormat, WaveWriteFormat } from "../utils/types";
import type { BasicSample } from "./basic_soundbank/basic_sample";
import type { SampleRawData } from "./types";

/**
 * Sample_data.ts
 * purpose: reads the raw data of samples, for decoding it and for writing it to files
 */

/**
 * Decodes raw data to exactly the given length.
 * @param rawData The data.
 * @param length The length in sample points. Longer audio is cut, and missing points become 0.
 * @throws Error if the data can't be decoded.
 */
export function decodeRawData(rawData: SampleRawData, length: number) {
    const info = AudioFiles.inspect(rawData);
    // Checked first, since decoding every channel only to drop them takes long, and this can run on the audio thread
    if (
        (info.kind === "wav" ||
            info.kind === "vorbis" ||
            info.kind === "flac") &&
        info.channels !== 1
    )
        throw new Error(`Expected one channel, got ${info.channels}.`);
    const [audioData] = AudioFiles.decode(rawData);
    if (audioData.length === length) return audioData;
    // Any number of points may be missing. A huge length takes as much memory as a stream that long would,
    // And if it can't be had, the sample fails to decode like any other
    const fitted = new Float32Array(length);
    fitted.set(audioData.subarray(0, length));
    return fitted;
}

/**
 * Gets the points of a sample that has them in the given format already, without copying them.
 * @returns The points, or undefined if the audio has to be converted.
 */
function getStoredPoints(sample: BasicSample, format: WaveFormat) {
    const rawData = sample.getRawData();
    const info = rawData && AudioFiles.inspect(rawData);
    const size = sample.sampleLength * BYTES_PER_POINT[format];
    return (info?.kind === "points" ||
        (info?.kind === "wav" && info.channels === 1)) &&
        info.format === format &&
        info.data.length >= size
        ? info.data.subarray(0, size)
        : undefined;
}

/**
 * Gets the audio of a sample for converting it.
 * The decoded audio of a large bank takes a lot of memory, so a copy decoded here isn't kept.
 * @returns The audio, or undefined if the sample plays as silence.
 */
function getAudioToConvert(sample: BasicSample) {
    const wasDecoded = sample.isDecoded;
    const audioData = sample.getPlayableAudio();
    if (!wasDecoded) sample.releaseDecoded();
    return audioData;
}

/**
 * Gets the sample points for writing a file. Data that has the given format already is not copied.
 * Other audio is converted to the closest format that can be written: the given one, except that A-law becomes 16-bit,
 * and 32-bit integers and 64-bit floats become 32-bit floats.
 * A sample that plays as silence, because its data can't be decoded or it has none, becomes one silent point.
 * @returns The points, their format, and if they are that silent point.
 */
export function getPCMData(sample: BasicSample, format: WaveFormat) {
    const stored = getStoredPoints(sample, format);
    if (stored) return { data: stored, format, silent: false };
    const audioData = getAudioToConvert(sample);
    const writeFormat = getWriteFormat(format);
    return {
        data: encodePCM([audioData ?? new Float32Array(1)], writeFormat),
        format: writeFormat,
        silent: audioData === undefined
    };
}

/**
 * Checks if {@link getPCMData} writes a sample as one silent point, without converting its audio.
 * A sample without data isn't decoded, so nothing is logged for it.
 */
export function isWrittenAsSilence(
    sample: BasicSample,
    format: WaveWriteFormat
) {
    // A sample without data is always silent. Decoding it would log a warning for each one,
    // But a bank loaded without sample data has none on purpose
    return (
        !sample.hasData ||
        (!getStoredPoints(sample, format) &&
            getAudioToConvert(sample) === undefined)
    );
}
