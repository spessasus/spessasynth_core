import { expect, test } from "vitest";
import {
    compareLoudness,
    measureLoudness,
    readLoudness,
    writeLoudness
} from "./loudness";

const SAMPLE_RATE = 44_100;
const silence = new Float32Array(SAMPLE_RATE);

function sine(level: number, seconds: number, frequency = 1131) {
    const step = (2 * Math.PI * frequency) / SAMPLE_RATE;
    return Float32Array.from(
        { length: seconds * SAMPLE_RATE },
        (_, i) => level * Math.sin(i * step)
    );
}

const measure = (left: Float32Array, right = left) =>
    measureLoudness([left, right], SAMPLE_RATE);

const compare = (actual: Float32Array, expected: Float32Array) =>
    compareLoudness(measure(actual), measure(expected));

test("a sine is loudest in its own band", () => {
    const [, row] = measure(sine(0.5, 1));
    expect(row.indexOf(Math.max(...row))).toBe(4);
});

test("0.3 dB more is the same sound", () => {
    expect(compare(sine(0.518, 1), sine(0.5, 1))).toEqual([]);
});

test("a louder part is found with its place", () => {
    const quiet = sine(0.25, 2);
    const louder = quiet.map((v, i) => (i < SAMPLE_RATE ? v : v * 2));
    const [change] = compareLoudness(
        measure(louder, quiet),
        measure(quiet, quiet)
    );
    expect(change).toMatchObject({
        seconds: 1,
        channel: "left",
        band: "800 to 1600 Hz"
    });
    expect(change.difference).toBeCloseTo(6, 0);
});

test("a quieter right channel is found", () => {
    const loud = sine(0.5, 1);
    const changes = compareLoudness(
        measure(loud, sine(0.25, 1)),
        measure(loud, loud)
    );
    expect(changes).toHaveLength(4);
    expect(changes[0]).toMatchObject({ seconds: 0, channel: "right" });
    expect(changes[0].difference).toBeCloseTo(-6, 0);
});

test("loud bass doesn't hide quiet treble", () => {
    const bass = sine(0.5, 1, 262);
    const withTreble = (level: number) => {
        const treble = sine(level, 1, 15_000);
        return bass.map((v, i) => v + treble[i]);
    };
    const [change] = compare(withTreble(0.01), withTreble(0.005));
    expect(change.band).toBe("12800 to 22050 Hz");
    expect(change.difference).toBeCloseTo(6, 0);
});

test("noise at -90 dB is silence", () => {
    const noise = silence.map((_, i) => Math.sin(i * i) * 10 ** (-90 / 20));
    expect(compare(noise, silence)).toEqual([]);
});

test("a missing end counts as silence", () => {
    const short = sine(0.5, 1);
    const long = sine(0.5, 2);
    for (const changes of [compare(short, long), compare(long, short)]) {
        expect(changes).toHaveLength(4);
        expect(changes[0]).toMatchObject({ seconds: 1 });
    }
});

test("the last row can be shorter", () => {
    const loudness = measure(sine(0.5, 1).subarray(0, 40_000));
    expect(loudness).toHaveLength(4);
    expect(loudness[3][4]).toBeCloseTo(loudness[2][4], 0);
});

test("NaN is never the same", () => {
    const broken = sine(0.5, 1);
    broken[30_000] = NaN;
    expect(compare(broken, broken)).not.toEqual([]);
});

test("the text reads back as the same numbers", () => {
    const rounded = measure(sine(0.5, 1), silence).map((row) =>
        row.map((level) => Math.round(level * 10) / 10)
    );
    expect(readLoudness(writeLoudness(rounded))).toEqual(rounded);
});
