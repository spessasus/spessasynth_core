// Assertion tests for what Scream Tracker 3 modules have and ProTracker modules do not.
// The expected values follow the documents of Scream Tracker 3.20, and OpenMPT where they say nothing.
import { describe, expect, test } from "vitest";
import {
    markersOf,
    playModule,
    type PlayingVoice,
    rightOf,
    startsOf,
    volumesOf
} from "../utils/tracker_files/play_module";
import { s3mFile } from "../utils/tracker_files/s3m_file";

type Options = NonNullable<Parameters<typeof s3mFile>[1]>;

const play = (rows: string[], options?: Options) =>
    playModule(s3mFile([rows], options)).first;

/**
 * Compares the period of a channel, a tick for each. It's 1712 at C-4 and gets larger with lower notes.
 */
function expectPeriods(
    channel: (PlayingVoice | undefined)[],
    from: number,
    periods: number[]
) {
    for (const [i, period] of periods.entries())
        expect(
            (1712 * 8363) / channel[from + i]!.hertz,
            `the period at tick ${from + i}`
        ).toBeNear(period, 0.6);
}

describe("the file", () => {
    test("has the speed, the tempo and the global volume", () => {
        const { midi, first } = playModule(
            s3mFile([["C-4 01", "C-4 01 .. V40"]], {
                speed: 3,
                tempo: 250,
                globalVolume: 32
            })
        );
        expect(startsOf(first)).toEqual([0, 3]);
        expect(midi.midiTicksToSeconds(100)).toBeNear(1, 0.001);
        expect(first[0]!.level / first[3]!.level).toBeNear(0.5, 0.01);
    });

    test("has more samples, each with its volume", () => {
        const { first, samples } = playModule(
            s3mFile([["C-4 01", "C-4 02"]], {
                samples: [{ volume: 20 }, { volume: 40, length: 128 }]
            })
        );
        expect([...samples.keys()]).toEqual(["Sample 1", "Sample 2"]);
        expect(samples.get("Sample 2")!.getAudioData()).toHaveLength(128);
        expect([first[0]!.volume, first[6]!.volume]).toEqual([20, 40]);
    });

    test("skips 254 in the order list and ends at 255", () => {
        const { midi } = playModule(
            s3mFile([["C-4 01"], ["C-4 01"]], { orders: [1, 254, 0, 255, 1] })
        );
        expect(markersOf(midi)).toEqual([
            [0, "Pattern 1"],
            [384, "Pattern 0"]
        ]);
    });

    test("leaves out AdLib and disabled channels", () => {
        const { channels } = playModule(
            s3mFile([["C-4 01 | D-4 01 | E-4 01 | F-4 01"]], {
                channels: [0, 16, 255, 1]
            })
        );
        expect(channels).toHaveLength(2);
        expect(channels[1][0]!.hertz).toBeNear(8363 * 2 ** (5 / 12), 5);
    });

    // The left channels are at 3 and the right ones at 12
    test.each([
        ["from the types of the channels", {}, [51, 204]],
        ["in the center in mono", { stereo: false }, [128, 128]],
        ["from the pan table", { pans: [15, 0] }, [255, 0]]
    ])("has the pan %s", (_, options, pans) => {
        const { channels } = playModule(
            s3mFile([["C-4 01 | C-4 01"]], { channels: [0, 8], ...options })
        );
        for (const [c, pan] of pans.entries())
            expect(256 * rightOf(channels[c][0])).toBeNear(pan, 2);
    });

    const pointsOf = (
        sample: NonNullable<Options["samples"]>[number],
        options?: Options
    ) => {
        const { samples } = playModule(
            s3mFile([["C-4 01"]], { ...options, samples: [sample] })
        );
        const read = samples.get("Sample 1")!;
        return {
            points: Array.from(read.getAudioData(), (point) => point * 32_768),
            loop: [read.loopStart, read.loopEnd]
        };
    };

    test("has samples without a sign", () => {
        const data = { flags: 0, bytes: [128, 129, 126, 0] };
        expect(pointsOf({ data, loop: [1, 3] })).toEqual({
            points: [0, 256, -512, -32_768],
            loop: [1, 3]
        });
    });

    test("can have samples with a sign", () => {
        const data = { flags: 0, bytes: [0, 1, 0xfe] };
        expect(pointsOf({ data }, { signed: true }).points).toEqual([
            0, 256, -512
        ]);
    });

    test("has 16 bits in stereo, the left side first", () => {
        const data = { flags: 6, bytes: [2, 0x80, 4, 0x80, 4, 0x80, 8, 0x80] };
        expect(pointsOf({ data, loop: [0, 0] }).points).toEqual([3, 6]);
    });

    // OpenMPT: a table with 16 differences, then two numbers of its entries in each byte, the low one first
    test("can have packed samples from ModPlug", () => {
        const table = [0, 1, 2, 3, 4, 5, 6, 7, -8, -7, -6, -5, -4, -3, -2, -1];
        const data = {
            flags: 0,
            bytes: [...table.map((d) => d & 0xff), 0xf3, 0x02],
            packed: true
        };
        expect(pointsOf({ data, length: 3 })).toEqual({
            points: [3 * 256, 2 * 256, 4 * 256],
            loop: [0, 3]
        });
        // Without the last byte and what fills it up to 16
        const file = s3mFile([["C-4 01"]], { samples: [{ data, length: 3 }] });
        const { samples } = playModule(file.slice(0, -15));
        expect(samples.get("Sample 1")!.getAudioData()).toHaveLength(2);
    });
});

describe("notes", () => {
    test("C-4 plays at the rate of the sample", () => {
        const channel = play(["C-4 01", "C-5 01"], {
            samples: [{ c2Speed: 10_000 }]
        });
        expect(channel[0]!.hertz).toBeNear(10_000, 5);
        expect(channel[6]!.hertz).toBeNear(20_000, 10);
    });

    test("S2x sets the rate, S28 is 8363 Hz", () => {
        const rates = [7895, 8363, 8757];
        const channel = play([
            "C-4 01 .. S20",
            "C-4 01 .. S28",
            "C-4 01 .. S2F"
        ]);
        for (const [row, rate] of rates.entries())
            expect(channel[row * 6]!.hertz).toBeNear(rate, 5);
    });

    test("^^^ stops the note", () => {
        const channel = play(["C-4 01", "^^^ .."]);
        expect(channel[5]).toBeDefined();
        expect(channel[6]).toBeUndefined();
    });

    test("a note with an empty sample stops the one before", () => {
        const channel = play(["C-4 01", "C-4 02"], {
            samples: [{}, { data: { flags: 0, bytes: [] } }]
        });
        expect(channel[5]).toBeDefined();
        expect(channel[6]).toBeUndefined();
    });

    test("SDx plays it later, with its volume", () => {
        const channel = play(["C-4 01", "C-4 01 20 SD3"]);
        expect(startsOf(channel)).toEqual([0, 9]);
        expect(volumesOf(channel, 7, 11)).toEqual([64, 64, 20, 20]);
    });

    test("SCx cuts it, SC0 does nothing", () => {
        const channel = play(["C-4 01 .. SC0", "... .. .. SC2"]);
        expect(volumesOf(channel, 4, 10)).toEqual([64, 64, 64, 64, 0, 0]);
    });
});

describe("pitch", () => {
    test("Exx and Fxx slide by 4 * xx", () => {
        const channel = play(["C-4 01 .. E08", "... .. .. F04"]);
        expectPeriods(channel, 0, [1712, 1744, 1776, 1808, 1840, 1872, 1872]);
        expectPeriods(channel, 7, [1856, 1840]);
    });

    test("EFx and FFx slide once by 4 * x, EEx and FEx by x", () => {
        const channel = play([
            "C-4 01 .. EF8",
            "... .. .. FF4",
            "... .. .. EE8",
            "... .. .. FE4"
        ]);
        for (const [row, period] of [1744, 1728, 1736, 1732].entries())
            expectPeriods(channel, row * 6, [period, period]);
    });

    test("many effects share one memory, but not Gxx", () => {
        const channel = play([
            "C-4 01 32 D08",
            "... .. .. E00",
            "C-4 .. .. J00",
            "C-5 .. .. G10",
            "... .. .. F00",
            "... .. .. D02",
            "... .. .. G00"
        ]);
        // E08
        expectPeriods(channel, 11, [1712 + 160]);
        // J08
        expectPeriods(channel, 12, [1712, 1712, 1712 / 2 ** (8 / 12)]);
        expectPeriods(channel, 23, [1712 - 320]);
        // F10, and G10 after the D02
        expectPeriods(channel, 29, [1392 - 320]);
        expectPeriods(channel, 36, [1072, 1072 - 64]);
    });

    // OpenMPT: ParamMemory.s3m
    test("the effects without a memory fill it too", () => {
        const channel = play(["C-4 01 .. T80", "... .. .. E00"]);
        expectPeriods(channel, 11, [1712 + 5 * 0x80 * 4]);
    });

    test("Jxy has the note, x and then y", () => {
        const channel = play(["C-4 01 .. J37"]);
        expectPeriods(
            channel,
            0,
            [0, 3, 7, 0, 3, 7].map((key) => 1712 / 2 ** (key / 12))
        );
    });

    test("Uxy is four times finer than Hxy and has the same memory", () => {
        const channel = play([
            // A square wave with 8 ticks
            "C-4 01 .. S32",
            "... .. .. H88",
            "C-4 .. .. U88",
            "C-4 .. .. H00"
        ]);
        expectPeriods(channel, 6, [1712 + 63.5, 1712 + 63.5]);
        expectPeriods(channel, 13, [1712 + 16, 1712 + 16]);
        expectPeriods(channel, 19, [1712 + 16, 1712 + 16]);
    });

    // Both halves go towards a higher pitch, from the middle and then from below
    test("S31 is a ramp", () => {
        const channel = play(["C-4 01 .. S31", "... .. .. H88"]);
        expectPeriods(channel, 7, [1712, 1696, 1680, 1664, 1775.5]);
    });

    test("Kxy goes on with the vibrato and Lxy with the slide", () => {
        const channel = play([
            "C-4 01 .. S32",
            "... .. .. H88",
            "C-4 .. .. K04",
            "C-5 .. .. G02",
            "... .. .. L01"
        ]);
        expectPeriods(channel, 13, [1775.5]);
        expect(volumesOf(channel, 12, 18)).toEqual([64, 60, 56, 52, 48, 44]);
        expectPeriods(channel, 23, [1672, 1672, 1664, 1656]);
        expect(volumesOf(channel, 24, 30)).toEqual([44, 43, 42, 41, 40, 39]);
    });
});

describe("volume", () => {
    /**
     * The volumes in the second row, after a note with the volume 16.
     */
    const slide = (effect: string, options?: Options) =>
        volumesOf(play(["C-4 01 16", `... .. .. ${effect}`], options), 6, 12);

    test.each([
        ["D03 goes down", "D03", [16, 13, 10, 7, 4, 1]],
        ["D30 goes up", "D30", [16, 19, 22, 25, 28, 31]],
        ["DF3 goes down once", "DF3", [13, 13, 13, 13, 13, 13]],
        ["D3F goes up once", "D3F", [19, 19, 19, 19, 19, 19]],
        ["DFF goes up once", "DFF", [31, 31, 31, 31, 31, 31]],
        ["D0F also goes down on the first tick", "D0F", [1, 0, 0, 0, 0, 0]],
        ["DF0 also goes up on the first tick", "DF0", [31, 46, 61, 64, 64, 64]]
    ])("%s", (_, effect, volumes) => {
        expect(slide(effect)).toEqual(volumes);
    });

    test.each([
        ["version 3.00", { version: 0x13_00 }],
        ["the flag for it", { flags: 64 }]
    ])("Dxy also slides on the first tick with %s", (_, options) => {
        expect(slide("D02", options)).toEqual([14, 12, 10, 8, 6, 4]);
    });

    test("the volume column can be 0", () => {
        expect(volumesOf(play(["C-4 01 0"]), 0, 2)).toEqual([0, 0]);
    });

    test("Vxx does nothing above 40", () => {
        const channel = play(["C-4 01 .. V20", "... .. .. V41"]);
        expect(channel[6]!.level).toBe(channel[0]!.level);
    });

    test("Ixy is x + 1 ticks on and y + 1 ticks off, in all rows", () => {
        const channel = play(["C-4 01 .. I12", "... .. .. I00", "... .."]);
        expect(volumesOf(channel, 0, 14)).toEqual([
            64, 64, 0, 0, 0, 64, 64, 0, 0, 0, 64, 64, 64, 64
        ]);
    });

    test("Qxy plays the note again every y ticks and changes the volume", () => {
        const channel = play(["C-4 01 12 QC2"]);
        expect(startsOf(channel)).toEqual([0, 2, 4]);
        expect(volumesOf(channel, 0, 6)).toEqual([12, 12, 20, 20, 28, 28]);
    });

    // A square wave with 8 ticks. It's half as deep as in ProTracker
    test("Rxy is a tremolo, the first tick of a row doesn't move it", () => {
        const channel = play([
            "C-4 01 32 S42",
            "... .. .. R88",
            "... .. .. R88",
            "... .."
        ]);
        expect(volumesOf(channel, 7, 19)).toEqual([
            48, 48, 48, 48, 16, 16, 16, 16, 16, 48, 48, 32
        ]);
    });
});

describe("pan", () => {
    test("Xxx goes from 0 to 80, S8x from 0 to F", () => {
        const channel = play([
            "C-4 01 .. X20",
            "... .. .. X81",
            "... .. .. X80",
            "... .. .. S84"
        ]);
        for (const [row, pan] of [64, 64, 255, 68].entries())
            expect(256 * rightOf(channel[row * 6])).toBeNear(pan, 2);
    });
});

describe("the order of the rows", () => {
    test("Axx sets the speed and Txx the tempo", () => {
        const { midi, first } = playModule(
            s3mFile([["C-4 01 .. A02 | ... .. .. TFA", "C-4 01"]])
        );
        expect(startsOf(first)).toEqual([0, 2]);
        expect(midi.midiTicksToSeconds(100)).toBeNear(1, 0.001);
    });

    test("Cxx with a row that doesn't exist does nothing", () => {
        const { first } = playModule(
            s3mFile([
                ["C-4 01 .. C64", "C-4 01 .. C02"],
                ["", "C-4 01", "C-4 01", "... .. .. B00"]
            ])
        );
        expect(startsOf(first)).toEqual([0, 6, 12]);
    });

    test("SEx repeats a row, the first one counts", () => {
        const channel = play(["C-4 01 .. SE1 | ... .. .. SE4", "C-4 01"]);
        expect(startsOf(channel)).toEqual([0, 12]);
    });
});
