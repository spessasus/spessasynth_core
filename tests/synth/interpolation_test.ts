// Assertion tests for the interpolation types with samples that end.
// The loops are tested in sfe/alternating_loop_test.ts.
import { describe, expect, test } from "vitest";
import {
    BasicSample,
    type GeneratorType,
    GeneratorTypes,
    InterpolationTypes,
    SampleTypes
} from "../../src";
import { loudest, maxDifference } from "../utils/measure_audio";
import {
    makeBank,
    noiseSample,
    note,
    render,
    SAMPLE_RATE
} from "../utils/render_bank";

type TypeName = keyof typeof InterpolationTypes;
const TYPES = Object.keys(InterpolationTypes) as TypeName[];

const LENGTH = 2000;
// It's loud up to both ends, so a wrong point there is heard too
const noise = noiseSample().getAudioData().slice(0, LENGTH);

/**
 * Plays a sample once.
 * @param type The interpolation type.
 * @param audio The points of the sample.
 * @param step How many points it goes on with every rendered one.
 * @param generators More generators of the zone.
 * @param loop The start and the end of the loop.
 * @param length The length of the note in seconds, without it the note is held.
 */
function play(
    type: TypeName,
    audio: Float32Array,
    step: number,
    generators: Partial<Record<GeneratorType, number>> = {},
    [loopStart, loopEnd] = [0, 0],
    length?: number
) {
    const sample = new BasicSample(
        "test",
        SAMPLE_RATE,
        69,
        0,
        SampleTypes.monoSample,
        loopStart,
        loopEnd
    );
    sample.setAudioData(audio, SAMPLE_RATE * step);
    const bank = makeBank(sample, {
        [GeneratorTypes.sampleModes]: 0,
        ...generators
    });
    return render(
        bank,
        [
            {
                time: 0,
                run: (synth) => {
                    synth.setSystemParameter(
                        "interpolationType",
                        InterpolationTypes[type]
                    );
                }
            },
            ...note(0, length)
        ],
        0.2
    );
}

// The nearest type with a step of 1 plays exactly these points
const playPoints = (points: Float32Array) => play("nearestNeighbor", points, 1);

describe("between two points", () => {
    const last = LENGTH - 1;
    // The value in the middle between a point and the next one
    test.each([
        ["nearestNeighbor", LENGTH, (i: number) => noise[i]],
        ["linear", last, (i: number) => (noise[i] + noise[i + 1]) / 2],
        [
            "hermite",
            last,
            // The first and the last point count twice, there is none next to them
            (i: number) =>
                (9 * (noise[i] + noise[i + 1]) -
                    noise[Math.max(i - 1, 0)] -
                    noise[Math.min(i + 2, last)]) /
                16
        ]
    ] as const)("%s", async (type, count, middle) => {
        const points = new Float32Array(2 * count);
        for (let i = 0; i < count; i++) {
            points[2 * i] = noise[i];
            points[2 * i + 1] = middle(i);
        }
        const expected = await playPoints(points);
        expect(loudest(expected.left, 0, 0.2)).toBeGreaterThan(0.05);
        const played = await play(type, noise, 0.5);
        expect(maxDifference(played.left, expected.left)).toBeLessThan(1e-6);
        expect(played.voicesAtEnd).toBe(0);
    });

    // A sine that starts and ends smoothly, it's known between the points too.
    // With 8 points in each cycle hermite is 1 % off, and linear 8 %
    const tone = (step: number) =>
        Float32Array.from(
            { length: 6000 / step },
            (_, i) =>
                Math.sin(0.8 * i * step) *
                Math.sin((Math.PI * i * step) / 6000) ** 2
        );

    describe.each(["sinc32", "sinc128"] as const)("%s", (type) => {
        // Above a step of 1 sinc128 also takes out what would be too high after it, the sine stays below that
        test.each([0.5, 1.5, 2.5])("with a step of %s", async (step) => {
            const expected = await playPoints(tone(step));
            expect(loudest(expected.left, 0, 0.2)).toBeGreaterThan(0.05);
            const played = await play(type, tone(1), step);
            expect(maxDifference(played.left, expected.left)).toBeLessThan(
                1e-5
            );
        });

        // It needs many points around the one it plays
        test.each([0.5, 1.5, 2.5])(
            "takes silence before and after the sample, with a step of %s",
            async (step) => {
                const silence = 300;
                const longer = new Float32Array(LENGTH + 2 * silence);
                longer.set(noise, silence);
                const expected = await play(type, longer, step, {
                    [GeneratorTypes.startAddrsOffset]: silence
                });
                const played = await play(type, noise, step);
                // It ends at the last point
                const count = Math.ceil((LENGTH - 1) / step);
                expect(
                    maxDifference(
                        played.left.subarray(0, count),
                        expected.left.subarray(0, count)
                    )
                ).toBeLessThan(1e-6);
                expect(Math.abs(played.left[count - 1])).toBeGreaterThan(1e-3);
                expect(loudest(played.left.subarray(count), 0, 0.2)).toBe(0);
                expect(played.voicesAtEnd).toBe(0);
            }
        );
    });
});

// The note ends in the third round, far enough from the loop start that no type takes points before it
test.each(TYPES)(
    "a loop that ends with the note (sampleModes 3) goes on to the end with %s",
    async (type) => {
        const [start, end] = [700, 1212];
        const loop = noise.subarray(start, end);
        const rounds = 3;
        const unrolled = new Float32Array(LENGTH + (rounds - 1) * loop.length);
        unrolled.set(noise.subarray(0, start));
        for (let i = 0; i < rounds; i++)
            unrolled.set(loop, start + i * loop.length);
        unrolled.set(noise.subarray(end), start + rounds * loop.length);

        const length = 1920 / SAMPLE_RATE;
        const release = { [GeneratorTypes.releaseVolEnv]: 0 };
        const played = await play(
            type,
            noise,
            1,
            { ...release, [GeneratorTypes.sampleModes]: 3 },
            [start, end],
            length
        );
        const expected = await play(
            type,
            unrolled,
            1,
            release,
            undefined,
            length
        );
        expect(loudest(expected.left, 2500 / SAMPLE_RATE, 0.2)).toBeGreaterThan(
            0.05
        );
        expect(maxDifference(played.left, expected.left)).toBeLessThan(1e-6);
        expect(played.voicesAtEnd).toBe(0);
    }
);
