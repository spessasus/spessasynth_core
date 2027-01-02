import { expect, test } from "vitest";
import {
    firstSound,
    frequency,
    lastSound,
    levelDb,
    loudest,
    maxDifference
} from "./measure_audio";
import { SAMPLE_RATE } from "./render_bank";

// One second, a sine from 0.25 to 0.75 seconds
const sine = (hertz: number, amplitude = 1) =>
    Float32Array.from({ length: SAMPLE_RATE }, (_, i) => {
        const time = i / SAMPLE_RATE;
        return time > 0.25 && time < 0.75
            ? amplitude * Math.sin(2 * Math.PI * hertz * time)
            : 0;
    });

test("frequency measures the pitch in hertz", () => {
    expect(frequency(sine(440), 0.3, 0.7)).toBeNear(440, 0.01);
    expect(frequency(sine(440.5), 0.3, 0.7)).toBeNear(440.5, 0.01);
    expect(frequency(sine(440), 0, 0.2)).toBe(0);
});

test("levelDb measures the RMS level", () => {
    // The RMS of a sine is 3 dB below its peak
    expect(levelDb(sine(440), 0.3, 0.7)).toBeNear(-3.01, 0.01);
    expect(levelDb(sine(440, 0.5), 0.3, 0.7)).toBeNear(-9.03, 0.01);
    expect(levelDb(sine(440), 0, 0.2)).toBe(-Infinity);
});

test("loudest finds the peak between the two times", () => {
    expect(loudest(sine(440, -0.5), 0, 1)).toBeNear(0.5, 0.001);
    expect(loudest(sine(440, 0.5), 0, 0.2)).toBe(0);
});

test("firstSound and lastSound find where a sound starts and ends", () => {
    const data = new Float32Array(10);
    data[3] = -0.5;
    data[7] = 0.01;
    expect(firstSound(data)).toBe(3);
    expect(lastSound(data)).toBe(7);
    expect(lastSound(data, 0.1)).toBe(3);
    expect(firstSound(new Float32Array(10))).toBe(-1);
    expect(lastSound(new Float32Array(10))).toBe(-1);
});

test("maxDifference finds the largest difference", () => {
    const a = new Float32Array([0, 0.5, 0.25]);
    const b = new Float32Array([0, 0.25, 0.75]);
    expect(maxDifference(a, b)).toBe(0.5);
    expect(maxDifference(b, a)).toBe(0.5);
});

test("maxDifference refuses buffers of different lengths", () => {
    const short = new Float32Array(2);
    const long = new Float32Array(3);
    expect(() => maxDifference(short, long)).toThrow("different lengths");
    expect(() => maxDifference(long, short)).toThrow("different lengths");
});

// Otherwise a synthesizer that only gives NaN would pass every check for silence
test("a sound with NaN isn't silence", () => {
    const broken = new Float32Array(SAMPLE_RATE);
    broken[100] = NaN;
    expect(levelDb(broken, 0, 1)).toBeNaN();
    expect(loudest(broken, 0, 1)).toBeNaN();
    expect(firstSound(broken)).toBe(100);
    expect(lastSound(broken)).toBe(100);
    expect(maxDifference(broken, new Float32Array(SAMPLE_RATE))).toBeNaN();
});
