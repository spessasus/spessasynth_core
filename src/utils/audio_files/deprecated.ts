import type { WaveWriteOptions } from "../types";
import { DEFAULT_WAV_WRITE_OPTIONS } from "./wav";
import { readWAV, writeWAV } from "./audio_files";

/**
 * Deprecated.ts
 * purpose: the old names of the WAV functions, outside of the AudioFiles namespace. They are removed in 4.5.0
 */

/**
 * Converts PCM audio data into a fully valid wave file.
 * @param audioData The PCM audio data. For stereo, pass `[leftData, rightData]`.
 * @param sampleRate The sample rate, in Hertz.
 * @param options Additional options for writing the file.
 * @returns The binary file.
 * @deprecated Use {@link AudioFiles.writeWAV}, which works the same. This function is removed in 4.5.0.
 *
 * @group Utilities
 */
export function audioToWav(
    audioData: Float32Array[],
    sampleRate: number,
    options: Partial<WaveWriteOptions> = DEFAULT_WAV_WRITE_OPTIONS
) {
    return writeWAV(audioData, sampleRate, options);
}

/**
 * Reads a WAVE file into PCM audio data.
 * @param file The binary WAVE file.
 * @returns The audio data as 32-bit floats, its format in the file, the sample rate, the loop and the metadata.
 * @deprecated Use {@link AudioFiles.readWAV}, which works the same. This function is removed in 4.5.0.
 *
 * @group Utilities
 */
export function wavToAudio(file: ArrayBuffer | Uint8Array) {
    return readWAV(file);
}
