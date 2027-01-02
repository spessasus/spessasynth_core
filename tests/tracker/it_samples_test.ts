// Assertion tests for the samples of Impulse Tracker modules: their data formats, loops and playback.
import { describe, expect, test } from "vitest";
import { GeneratorTypes } from "../../src";
import { itFile } from "../utils/tracker_files/it_file";
import { playModule, startsOf } from "../utils/tracker_files/play_module";

type ITSample = NonNullable<
    NonNullable<Parameters<typeof itFile>[1]>["samples"]
>[number];

// A tick has 100 sample points at C-5 with this rate
const c5Speed = 5000;

const playSample = (sample: ITSample, rows = ["C-5 01"]) =>
    playModule(itFile([rows], { samples: [{ c5Speed, ...sample }] }));

/**
 * The points of a sample in the bank, as 16-bit numbers.
 */
const pointsOf = (sample: ITSample, name = "Sample 1") => {
    const { bank } = playSample(sample);
    const found = bank.samples.find((s) => s.name === name)!;
    return Array.from(found.getAudioData(), (point) => point * 32_768);
};

describe("the data", () => {
    // The flag 2 is for 16 bits and 4 for stereo, the first bit of the other byte is for signed points
    test.each([
        ["signed bytes", 0, 1, [1, 0xff, 0x80, 0], [256, -256, -32_768, 0]],
        [
            "unsigned bytes",
            0,
            0,
            [0x81, 0x7f, 0, 0x80],
            [256, -256, -32_768, 0]
        ],
        ["16 bits", 2, 1, [1, 2, 0xff, 0xff], [0x2_01, -1]],
        ["unsigned 16 bits", 2, 0, [1, 0x82, 0, 0], [0x2_01, -32_768]]
    ])("is read as %s", (_, flags, convert, bytes, points) => {
        expect(
            pointsOf({
                length: points.length,
                loop: [0, 0],
                data: { flags, convert, bytes }
            })
        ).toEqual(points);
    });

    test("is the left and then the right side in stereo", () => {
        const sample = {
            length: 2,
            loop: [0, 0] satisfies [number, number],
            data: { flags: 4, convert: 1, bytes: [1, 2, 3, 4] }
        };
        expect(pointsOf(sample, "Sample 1 L")).toEqual([256, 512]);
        expect(pointsOf(sample, "Sample 1 R")).toEqual([768, 1024]);
    });

    // Each side is 3 dB lower, together they are as loud as a sample in the center
    test("plays on both sides in stereo", () => {
        const { bank } = playSample({
            length: 2,
            data: { flags: 4, convert: 1, bytes: [1, 2, 3, 4] }
        });
        const [{ zones, globalZone }] = bank.instruments;
        expect(
            zones.map((zone) => [
                zone.sample.name,
                zone.getGenerator(GeneratorTypes.pan, null),
                zone.getGenerator(GeneratorTypes.initialAttenuation, 0) -
                    globalZone.getGenerator(
                        GeneratorTypes.initialAttenuation,
                        0
                    )
            ])
        ).toEqual([
            ["Sample 1 L", -500, 30],
            ["Sample 1 R", 500, 30]
        ]);
    });
});

/**
 * A block of a compressed sample starts with its length in bytes.
 * @param values How many bits, and the value.
 */
function block(values: [number, number][]) {
    const bits = values.flatMap(([width, value]) =>
        Array.from({ length: width }, (_, bit) => (value >> bit) & 1)
    );
    const bytes = new Uint8Array(Math.ceil(bits.length / 8));
    for (const [i, bit] of bits.entries()) bytes[i >> 3] |= bit << (i & 7);
    return [bytes.length & 0xff, bytes.length >> 8, ...bytes];
}

// Each number is the difference to the one before. One range of them changes how many bits the next ones have
describe("compressed data", () => {
    const bytes8 = block([
        [9, 10],
        // 7 bits from here, then 3, then 9 again
        [9, 0x1_06],
        [7, -3],
        [7, 0x3e],
        [3, 2],
        [3, 4],
        [3, 7],
        [9, 0x80]
    ]);
    const bytes16 = block([
        [17, 1000],
        // 10 bits from here, then 5, then 17 again
        [17, 0x1_00_09],
        [10, 508],
        [5, -4],
        [5, 16],
        [4, 15],
        [17, 0x80_00]
    ]);

    test.each([
        ["8 bits", 8, 1, bytes8, [10, 7, 9, -119]],
        ["8 bits of version 2.15", 8, 5, bytes8, [10, 17, 26, -93]],
        ["16 bits", 10, 1, bytes16, [1000, 996, -31_772]]
    ])("with %s", (_, flags, convert, bytes, points) => {
        const unit = flags & 2 ? 1 : 256;
        expect(
            pointsOf({
                length: points.length,
                loop: [0, 0],
                data: { flags, convert, bytes }
            })
        ).toEqual(points.map((point) => point * unit));
    });

    test("starts again after 32 KB", () => {
        const points = pointsOf({
            length: 0x80_01,
            loop: [0, 0],
            data: {
                flags: 8,
                convert: 1,
                bytes: [
                    ...block([
                        [9, 10],
                        // One bit for each of the others
                        [9, 0x1_00],
                        [0x7f_ff, 0]
                    ]),
                    ...block([[9, 5]])
                ]
            }
        });
        expect(points.slice(-2)).toEqual([10 * 256, 5 * 256]);
    });
});

test("C-5 plays at the rate of the sample, whole octaves away from it double it", () => {
    const { first } = playSample({}, ["C-5 01", "C-6 01", "C-4 01"]);
    for (const [row, hertz] of [5000, 10_000, 2500].entries())
        expect(first[row * 6]!.hertz).toBeNear(hertz, 1);
});

test("the pan of a sample is only for its own notes", () => {
    const { first } = playModule(
        itFile([["C-5 01", "C-5 02"]], { samples: [{ pan: 48 }, {}] })
    );
    // The right side has three times the level of the left one
    expect(first[0]!.pan).toBeNear(Math.atan(3) / (Math.PI / 2), 0.005);
    expect(first[6]!.pan).toBe(0.5);
});

test("the vibrato of a sample gets deeper with time", () => {
    // A square wave with 4 ticks. It gets almost one deeper in each tick, up to 32
    const { first } = playSample({ vibrato: [64, 32, 255, 2] });
    const depths = first.map((voice) =>
        Math.round(768 * Math.log2(voice!.hertz / c5Speed))
    );
    expect(depths.slice(16, 20)).toEqual([16, 17, 0, 0]);
    expect(depths.slice(40, 44)).toEqual([32, 32, 0, 0]);
});

describe("loops", () => {
    // OpenMPT: Impulse Tracker plays the last point of a ping-pong loop twice
    test("a ping-pong loop is written out in both directions", () => {
        const points = [1, 2, 3, 4, 5, 6];
        const { samples } = playSample({
            length: 6,
            loop: [1, 5],
            pingPong: true,
            data: { flags: 0, convert: 1, bytes: points }
        });
        const sample = samples.get("Sample 1")!;
        expect(
            Array.from(sample.getAudioData(), (point) => point * 128)
        ).toEqual([1, 2, 3, 4, 5, 5, 4, 3]);
        expect([sample.loopStart, sample.loopEnd]).toEqual([1, 8]);
    });

    test("a note off leaves the sustain loop where the sample is", () => {
        const { samples, first } = playSample(
            { length: 3200, sustainLoop: [64, 256], loop: [1600, 3200] },
            ["C-5 01", "=== .."]
        );
        const loopOf = (name: string) => {
            const { loopStart, loopEnd } = samples.get(name)!;
            return [loopStart, loopEnd];
        };
        expect(loopOf("Sample 1")).toEqual([64, 256]);
        expect(loopOf("Sample 1 (release)")).toEqual([1600, 3200]);
        expect(first[5]!.sample).toBe("Sample 1");
        expect(first[6]!.sample).toBe("Sample 1 (release)");
        // 600 points were played, so it's 152 behind the loop start
        expect(first[6]!.offset).toBeNear(64 + 152, 2);
    });

    test("a note off finds the place in a ping-pong loop that goes back", () => {
        const { first } = playSample(
            {
                length: 1000,
                sustainLoop: [0, 350],
                sustainPingPong: true,
                loop: [0, 0]
            },
            ["C-5 01", "=== .."]
        );
        // After 350 of the 600 points it turned around
        expect(first[6]!.offset).toBeNear(350 - 250, 2);
    });

    test("without another loop the note ends with the sample", () => {
        const { first } = playSample(
            { length: 1000, sustainLoop: [0, 200], loop: [0, 0] },
            ["C-5 01", "=== .."]
        );
        expect(first[15]).toBeDefined();
        expect(first[16]).toBeUndefined();
    });
});

// An effect of OpenMPT
describe("S9F plays backwards", () => {
    test("from the end next to a note", () => {
        const { first, samples } = playSample(
            { length: 640, loop: [64, 128] },
            ["C-5 01 ... S9F"]
        );
        expect(first[0]).toMatchObject({
            sample: "Sample 1 (reverse)",
            offset: 0
        });
        const { loopStart, loopEnd } = samples.get("Sample 1 (reverse)")!;
        expect([loopStart, loopEnd]).toEqual([640 - 128, 640 - 64]);
    });

    test("from the current position in a note, and S9E forwards again", () => {
        const { first } = playSample({ length: 2000, loop: [0, 0] }, [
            "C-5 01",
            "... .. ... S9F",
            "... .. ... S9E"
        ]);
        expect(startsOf(first)).toEqual([0, 6, 12]);
        // 600 points were played, there are 1399 after it
        expect(first[6]!.offset).toBeNear(1399, 2);
        // Back at the start
        expect(first[12]!.offset).toBeNear(0, 2);
    });
});
