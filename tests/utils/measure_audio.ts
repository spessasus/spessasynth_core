import type { SpessaSynthProcessor } from "../../src";
import { QUANTUM, SAMPLE_RATE } from "./render_bank";

// None of these may take a broken sound (NaN) for silence, or the checks for silence would pass with it

/**
 * RMS level in dB of the buffer between the two times, -Infinity for silence.
 */
export function levelDb(buffer: Float32Array, from: number, to: number) {
    const start = Math.floor(from * SAMPLE_RATE);
    const end = Math.min(buffer.length, Math.floor(to * SAMPLE_RATE));
    let sum = 0;
    for (let i = start; i < end; i++) sum += buffer[i] * buffer[i];
    const rms = Math.sqrt(sum / Math.max(1, end - start));
    return 20 * Math.log10(rms);
}

/**
 * The highest absolute sample between the two times.
 */
export function loudest(buffer: Float32Array, from: number, to: number) {
    // A loop and not Math.max(...), which runs out of stack for a few seconds of audio
    let max = 0;
    const range = buffer.subarray(from * SAMPLE_RATE, to * SAMPLE_RATE);
    for (const v of range) max = Math.max(max, Math.abs(v));
    return max;
}

/**
 * Frequency in Hz from the rising zero crossings between the two times.
 */
export function frequency(buffer: Float32Array, from: number, to: number) {
    const start = Math.floor(from * SAMPLE_RATE);
    const end = Math.min(buffer.length, Math.floor(to * SAMPLE_RATE));
    let first = -1;
    let last = -1;
    let crossings = 0;
    for (let i = start + 1; i < end; i++) {
        if (!(buffer[i - 1] <= 0 && buffer[i] > 0)) {
            continue;
        }

        // Interpolate the crossing point
        const t = i - 1 + -buffer[i - 1] / (buffer[i] - buffer[i - 1]);
        if (first < 0) first = t;
        else crossings++;
        last = t;
    }
    return crossings > 0 ? (crossings * SAMPLE_RATE) / (last - first) : 0;
}

/**
 * Plays key 69 on a channel of the synthesizer.
 * @returns The pitch in cents from 440 Hz, which is the note of the sine sample.
 */
export function pitchOf(synth: SpessaSynthProcessor, channel: number) {
    synth.noteOn(channel, 69, 127);
    const left = new Float32Array(SAMPLE_RATE / 2);
    const right = new Float32Array(left.length);
    for (let i = 0; i + QUANTUM <= left.length; i += QUANTUM)
        synth.process(left, right, i, QUANTUM);
    return 1200 * Math.log2(frequency(left, 0.1, 0.4) / 440);
}

/**
 * Index of the first sample with an absolute value above the threshold, or -1.
 */
export function firstSound(buffer: Float32Array, threshold = 1e-4) {
    return buffer.findIndex((v) => !(Math.abs(v) <= threshold));
}

/**
 * Index of the last sample with an absolute value above the threshold, or -1.
 */
export function lastSound(buffer: Float32Array, threshold = 1e-4) {
    for (let i = buffer.length - 1; i >= 0; i--)
        if (!(Math.abs(buffer[i]) <= threshold)) return i;
    return -1;
}

/**
 * Largest absolute difference between two buffers of the same length.
 */
export function maxDifference(a: Float32Array, b: Float32Array) {
    if (a.length !== b.length)
        throw new Error("The buffers have different lengths.");
    let diff = 0;
    for (let i = 0; i < a.length; i++)
        diff = Math.max(diff, Math.abs(a[i] - b[i]));
    return diff;
}
