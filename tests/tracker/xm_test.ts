// Assertion tests for what Fast Tracker 2 modules have and ProTracker modules do not.
// The expected values follow the XM document of Triton, and OpenMPT where it says nothing.
import { describe, expect, test } from "vitest";
import {
    playModule,
    type PlayingVoice,
    startsOf,
    volumesOf
} from "../utils/tracker_files/play_module";
import { xmFile } from "../utils/tracker_files/xm_file";

type Options = NonNullable<Parameters<typeof xmFile>[1]>;
type Instrument = NonNullable<Options["instruments"]>[number];

const play = (rows: string[], options?: Options) =>
    playModule(xmFile([rows], options)).first;
const playInstrument = (rows: string[], instrument: Instrument) =>
    play(rows, { instruments: [instrument] });

/**
 * Compares the pitch of a channel in units of linear slides above C-4, a tick for each. A semitone has 64.
 */
function expectPitch(
    channel: (PlayingVoice | undefined)[],
    from: number,
    units: number[]
) {
    for (const [i, unit] of units.entries())
        expect(
            768 * Math.log2(channel[from + i]!.hertz / 8363),
            `the pitch at tick ${from + i}`
        ).toBeNear(unit, 0.5);
}

/**
 * Compares the level of a channel with its first tick, a tick for each.
 */
function expectLevels(
    channel: (PlayingVoice | undefined)[],
    from: number,
    levels: number[]
) {
    for (const [i, level] of levels.entries())
        expect(
            (channel[from + i]?.level ?? 0) / channel[0]!.level,
            `the level at tick ${from + i}`
        ).toBeNear(level, 0.02);
}

/**
 * Compares the pan of a channel, from 0 to 256. Both sides together always have the same power.
 */
function expectPans(
    channel: (PlayingVoice | undefined)[],
    from: number,
    pans: number[]
) {
    for (const [i, pan] of pans.entries())
        expect(
            256 * Math.pow(Math.sin((channel[from + i]!.pan * Math.PI) / 2), 2),
            `the pan at tick ${from + i}`
        ).toBeNear(pan, 2);
}

describe("the file", () => {
    test("has the speed and the tempo", () => {
        const { midi, first } = playModule(
            xmFile([["C-4 01", "C-4 01"]], { speed: 3, tempo: 250 })
        );
        expect(startsOf(first)).toEqual([0, 3]);
        expect(midi.midiTicksToSeconds(100)).toBeNear(1, 0.001);
    });

    const pointsOf = (sample: NonNullable<Instrument["samples"]>[number]) => {
        const { samples } = playModule(
            xmFile([["C-4 01"]], { instruments: [{ samples: [sample] }] })
        );
        const read = samples.get("Sample 1.1")!;
        return {
            points: Array.from(read.getAudioData(), (point) => point * 32_768),
            loop: [read.loopStart, read.loopEnd]
        };
    };

    test("stores the differences between the points of a sample", () => {
        expect(
            pointsOf({ loop: [1, 2], data: { type: 0, bytes: [1, 2, 0xff] } })
        ).toEqual({ points: [256, 768, 512], loop: [1, 3] });
    });

    // The loop is in bytes as well
    test("stores 16 bits in the same way", () => {
        expect(
            pointsOf({
                loop: [2, 4],
                data: { type: 0x10, bytes: [1, 2, 1, 0, 0xff, 0xff] }
            })
        ).toEqual({ points: [0x2_01, 0x2_02, 0x2_01], loop: [1, 3] });
    });

    test("has the left and then the right side, they are mixed", () => {
        expect(
            pointsOf({
                loop: [0, 0],
                data: { type: 0x20, bytes: [2, 2, 4, 4] }
            }).points
        ).toEqual([3 * 256, 6 * 256]);
    });

    // OpenMPT: BidiPrecision.xm
    test("writes a ping-pong loop out, with both ends twice", () => {
        expect(
            pointsOf({
                loop: [1, 4],
                pingPong: true,
                data: { type: 0, bytes: [1, 1, 1, 1, 1] }
            })
        ).toEqual({
            points: [1, 2, 3, 4, 5, 5, 4, 3, 2].map((point) => point * 256),
            loop: [1, 9]
        });
    });

    // OpenMPT: a table with 16 differences, then two numbers of its entries in each byte, the low one first
    test("can have packed samples", () => {
        const table = [0, 1, 2, 3, 4, 5, 6, 7, -8, -7, -6, -5, -4, -3, -2, -1];
        expect(
            pointsOf({
                length: 3,
                loop: [0, 0],
                data: {
                    type: 0,
                    bytes: [...table.map((d) => d & 0xff), 0xf3, 0x02],
                    packed: true
                }
            }).points
        ).toEqual([3 * 256, 2 * 256, 4 * 256]);
    });

    test("has more instruments with more samples", () => {
        const sample = (point: number): Instrument["samples"] => [
            { data: { type: 0, bytes: [point] } },
            { data: { type: 0, bytes: [point + 1] } }
        ];
        const { samples } = playModule(
            xmFile([["C-4 01", "C-5 01", "C-4 02", "C-5 02"]], {
                instruments: [1, 3].map((point) => ({
                    keys: (key) => (key < 60 ? 0 : 1),
                    samples: sample(point)
                }))
            })
        );
        expect(
            [...samples].map(([name, sample]) => [
                name,
                sample.getAudioData()[0] * 128
            ])
        ).toEqual([
            ["Sample 1.1", 1],
            ["Sample 1.2", 2],
            ["Sample 2.1", 3],
            ["Sample 2.2", 4]
        ]);
    });

    test("has the tracker, and also a message and the artist from OpenMPT", () => {
        const { midi } = playModule(
            xmFile([["C-4 01"]], {
                extensions: [
                    ["text", "Hello\rthere"],
                    ["PNAM", "A pattern name"],
                    ["XTPM", ""],
                    ["STPM", ""],
                    ["AUTH", "Somebody"]
                ]
            })
        );
        expect(midi.getRMIDInfo("artist")).toBe("Somebody");
        expect(midi.getRMIDInfo("software")).toBe("Test");
        expect(midi.getRMIDInfo("comment")).toContain(
            "Hello\nthere\n\nInstrument 1"
        );
    });

    test("has a sample for each key, with its own tuning", () => {
        const channel = playInstrument(["C-4 01", "C-5 01"], {
            // The key C-5 is 60
            keys: (key) => (key < 60 ? 0 : 1),
            samples: [{ relativeNote: 2 }, { relativeNote: -12, finetune: 64 }]
        });
        expect(channel[0]!.sample).toBe("Sample 1.1");
        expect(channel[6]!.sample).toBe("Sample 1.2");
        expectPitch(channel, 0, [128]);
        expectPitch(channel, 6, [32]);
    });
});

describe("pitch", () => {
    test("1xx and 2xx slide by 4 * xx, and have their own memory", () => {
        const channel = play([
            "C-4 01 .. 104",
            "... .. .. 208",
            "... .. .. 100",
            "... .. .. 200"
        ]);
        expectPitch(channel, 0, [0, 16, 32, 48, 64, 80]);
        expectPitch(channel, 11, [80 - 160]);
        expectPitch(channel, 17, [0]);
        expectPitch(channel, 23, [-160]);
    });

    test("slides change the period with the Amiga table, C-4 is 1712", () => {
        const channel = play(["C-4 01 .. 104"], { linear: false });
        for (const [tick, period] of [1712, 1696, 1680].entries())
            expect((1712 * 8363) / channel[tick]!.hertz).toBeNear(period, 1);
    });

    // Half a semitone up
    test("the Amiga table has the finetune too", () => {
        expectPitch(
            playModule(
                xmFile([["C-4 01"]], {
                    linear: false,
                    instruments: [{ samples: [{ finetune: 64 }] }]
                })
            ).first,
            0,
            [32]
        );
    });

    test("E1x and E2x slide once by 4 * x, X1x and X2x by x", () => {
        const channel = play([
            "C-4 01 .. E14",
            "... .. .. E10",
            "... .. .. E22",
            "... .. .. X13",
            "... .. .. X10",
            "... .. .. X21"
        ]);
        for (const [row, units] of [16, 32, 24, 27, 30, 29].entries())
            expectPitch(channel, row * 6, [units, units]);
    });

    // OpenMPT: it counts the ticks from the end of the row
    test("0xy starts with y", () => {
        expectPitch(play(["C-4 01 .. 047"]), 0, [0, 448, 256, 0, 448, 256]);
    });

    test("Fx in the volume column is a tone portamento by 64 * x", () => {
        const channel = play(["C-4 01", "D#4 .. F1"]);
        expect(startsOf(channel)).toEqual([0]);
        expectPitch(channel, 6, [0, 64, 128, 192, 192]);
    });

    test("5xy slides to its note too", () => {
        const channel = play(["C-4 01 .. 310", "D#4 .. .. 501"]);
        expect(startsOf(channel)).toEqual([0]);
        expectPitch(channel, 6, [0, 64, 128, 192, 192]);
    });

    test("4xy and 6xy stay in place on the first tick of a row", () => {
        const channel = play([
            "C-4 01 .. E42",
            "... .. .. 48F",
            "... .. .. 48F",
            "... .. .. 600"
        ]);
        expectPitch(channel, 11, [119, 119, 119, 119, 119, -119, -119]);
        expectPitch(channel, 18, [-119]);
    });

    // A square wave with 8 ticks and a depth of 15 * 8 units, down at first
    test("Ax and Bx in the volume column are the vibrato", () => {
        const channel = play([
            "C-4 01 .. E42",
            "... .. A8",
            "... .. BF",
            "... .. B0"
        ]);
        expectPitch(channel, 6, [0, 0]);
        expectPitch(channel, 12, [-119, -119, -119, -119, -119, 119]);
        // The first tick of a row doesn't move it
        expectPitch(channel, 18, [119, 119, 119, 119, -119]);
    });

    test("E5x sets the finetune, E58 is the middle", () => {
        const channel = playInstrument(["C-4 01 .. E50", "C-4 01 .. E5C"], {
            samples: [{ finetune: 100 }]
        });
        // A semitone has 8 steps
        expectPitch(channel, 0, [-64]);
        expectPitch(channel, 6, [32]);
    });

    test("the vibrato of the instrument gets deeper in its sweep", () => {
        const channel = playInstrument(["C-4 01"], {
            // A square wave with 4 ticks
            vibrato: [1, 4, 16, 64]
        });
        expectPitch(channel, 0, [4, -8, -12, 16, 16, -16]);
    });

    // OpenMPT: AutoVibratoSweepKeyOff.xm
    test("a note off in the sweep goes back to its first step", () => {
        const channel = playInstrument(["C-4 01 .. K03"], {
            volumeEnvelope: { points: [[0, 64]] },
            vibrato: [1, 4, 16, 64]
        });
        expectPitch(channel, 0, [4, -8, -12, 4, 4, -4]);
    });

    test("a note off after the sweep changes nothing", () => {
        const channel = playInstrument(["C-4 01 .. K05"], {
            volumeEnvelope: { points: [[0, 64]] },
            vibrato: [1, 4, 16, 64]
        });
        expectPitch(channel, 4, [16, -16]);
    });

    // OpenMPT: at a quarter, a half, three quarters and the end of the waveform. A longer period is a lower pitch
    test.each([
        ["a sine wave", 0, [16, 0, -16, 0]],
        ["a ramp", 2, [-8, 16, 8, 0]],
        ["a ramp in the other direction", 3, [8, 16, -8, 0]]
    ])("the vibrato of the instrument can be %s", (_, type, units) => {
        expectPitch(
            playInstrument(["C-4 01"], { vibrato: [type, 0, 16, 64] }),
            0,
            units
        );
    });
});

describe("volume", () => {
    /**
     * The volumes in the second row, after a note with the volume 16.
     */
    const slide = (cell: string) => volumesOf(play(["C-4 01 20", cell]), 6, 12);

    test.each([
        ["10 to 50 sets it", "... .. 38", [40, 40, 40, 40, 40, 40]],
        ["6x slides it down", "... .. 63", [16, 13, 10, 7, 4, 1]],
        ["7x slides it up", "... .. 73", [16, 19, 22, 25, 28, 31]],
        ["8x lowers it once", "... .. 83", [13, 13, 13, 13, 13, 13]],
        ["9x raises it once", "... .. 93", [19, 19, 19, 19, 19, 19]]
    ])("%s in the volume column", (_, cell, volumes) => {
        expect(slide(cell)).toEqual(volumes);
    });

    test("Axy, 5xy and 6xy have the same memory", () => {
        const channel = play([
            "C-4 01 .. A02",
            "... .. .. A00",
            "... .. .. 500",
            "... .. .. 600"
        ]);
        expect([5, 11, 17, 23].map((tick) => channel[tick]!.volume)).toEqual([
            54, 44, 34, 24
        ]);
    });

    test("EAx and EBx each have a memory", () => {
        const channel = play([
            "C-4 01 20 EA4",
            "... .. .. EB1",
            "... .. .. EA0",
            "... .. .. EB0"
        ]);
        expect([0, 6, 12, 18].map((tick) => channel[tick]!.volume)).toEqual([
            20, 19, 23, 22
        ]);
    });

    test("Gxx sets the global volume, Hxy slides it", () => {
        const { channels } = playModule(
            xmFile([
                [
                    "C-4 01 | C-4 01",
                    "| ... .. .. G20",
                    "| ... .. .. H04",
                    "| ... .. .. H00"
                ]
            ])
        );
        for (const channel of channels) {
            expectLevels(channel, 6, [0.5]);
            expectLevels(channel, 12, [0.5, 28 / 64]);
            expectLevels(channel, 18, [12 / 64, 8 / 64]);
        }
    });

    // A square wave with 8 ticks and a depth of 8 * 4
    test("7xy stays in place on the first tick of a row", () => {
        const channel = play([
            "C-4 01 30 E72",
            "... .. .. 788",
            "... .. .. 788",
            "... .."
        ]);
        expect(volumesOf(channel, 7, 19)).toEqual([
            64, 64, 64, 64, 0, 0, 0, 0, 0, 64, 64, 32
        ]);
    });

    test("Txy is x + 1 ticks on and y + 1 ticks off", () => {
        // It starts at the second tick
        expect(volumesOf(play(["C-4 01 .. T12"]), 0, 6)).toEqual([
            64, 64, 64, 0, 0, 0
        ]);
    });

    // ProTracker doesn't play a row with a note again at the first tick of a repeat, but Fast Tracker 2 does
    test("E9x plays the note at the first tick of a repeated row", () => {
        const channel = play(["C-4 01 .. E94 | --- .. .. EE1"]);
        expect(startsOf(channel)).toEqual([0, 4, 6, 10]);
    });

    // Fast Tracker 2 also counts the first tick, see TrackerChannel.multiRetrigger
    test("Rxy plays the note again every y ticks and changes the volume", () => {
        const channel = play(["C-4 01 .. R22"]);
        expect(startsOf(channel)).toEqual([0, 2, 4]);
        expect(volumesOf(channel, 0, 6)).toEqual([64, 64, 62, 62, 60, 60]);
    });
});

describe("pan", () => {
    test("comes from the sample, with the instrument number", () => {
        const channel = playInstrument(["C-4 01", "C-4 .. .. 8C0", "C-4 01"], {
            samples: [{ pan: 64 }]
        });
        expectPans(channel, 0, [64]);
        expectPans(channel, 6, [192]);
        expectPans(channel, 12, [64]);
    });

    test("Cx in the volume column sets it, Dx and Ex slide it", () => {
        expectPans(play(["C-4 01 C4"]), 0, [64, 64]);
        expectPans(play(["C-4 01 D9"]), 0, [128, 119, 110, 101]);
        expectPans(play(["C-4 01 E9"]), 0, [128, 137, 146, 155]);
    });

    test("Pxy slides it, x to the right and y to the left", () => {
        const channel = play(["C-4 01 .. P90", "... .. .. P08"]);
        expectPans(channel, 0, [128, 137]);
        expectPans(channel, 6, [173, 165]);
    });
});

describe("instruments", () => {
    const envelope: Instrument["volumeEnvelope"] = {
        points: [
            [0, 64],
            [4, 32],
            [8, 0]
        ]
    };

    test("the volume envelope goes along straight lines", () => {
        expectLevels(
            playInstrument(["C-4 01", "... .."], { volumeEnvelope: envelope }),
            0,
            [1, 0.875, 0.75, 0.625, 0.5, 0.375, 0.25, 0.125, 0, 0]
        );
    });

    test("it stays at its sustain point until the note off", () => {
        const channel = playInstrument(["C-4 01", "=== ..", "... .."], {
            volumeEnvelope: { ...envelope, sustain: 1 }
        });
        expectLevels(channel, 3, [0.625, 0.5, 0.5, 0.5, 0.375, 0.25]);
    });

    // OpenMPT: the end of the loop is its start already
    test("it repeats its loop", () => {
        expectLevels(
            playInstrument(["C-4 01", "... .."], {
                volumeEnvelope: { ...envelope, loop: [0, 1] }
            }),
            0,
            [1, 0.875, 0.75, 0.625, 1, 0.875, 0.75, 0.625, 1]
        );
    });

    // OpenMPT: Fast Tracker leaves the loop when it ends at the sustain point
    test("a note off ends a loop with the sustain point at its end", () => {
        const channel = playInstrument(["C-4 01", "=== ..", "... .."], {
            volumeEnvelope: { ...envelope, sustain: 1, loop: [0, 1] }
        });
        expectLevels(channel, 3, [0.625, 1, 0.875, 0.75, 0.625, 0.5, 0.375]);
    });

    test("Lxx jumps in it, an instrument number starts it again", () => {
        const channel = playInstrument(
            ["C-4 01 .. L04", "C-4 01", "C-4 ..", "... 01"],
            { volumeEnvelope: envelope }
        );
        // Compared to the start of the second row
        const levels = [0, 1, 6, 12, 18].map(
            (tick) => channel[tick]!.level / channel[6]!.level
        );
        for (const [i, level] of [0.5, 0.375, 1, 0.25, 1].entries())
            expect(levels[i], `level ${i}`).toBeNear(level, 0.02);
    });

    test("a note off fades it out, when it has a volume envelope", () => {
        const channel = playInstrument(["C-4 01", "=== ..", "... .."], {
            // An eighth on each tick
            fadeout: 4096,
            volumeEnvelope: { points: [[0, 64]] }
        });
        expectLevels(channel, 5, [1, 0.875, 0.75, 0.625]);
        expectLevels(channel, 13, [0]);
    });

    test("without one, a note off is silent", () => {
        const channel = playInstrument(["C-4 01", "=== .."], { fadeout: 1 });
        expect(volumesOf(channel, 5, 7)).toEqual([64, 0]);
    });

    // Fast Tracker 2 sets the volume of the sample again
    test.each([
        ["with", { points: [[0, 64]] }],
        ["without", undefined]
    ] satisfies [string, Instrument["volumeEnvelope"]][])(
        "next to an instrument number it fades out from the full volume %s an envelope",
        (_, volumeEnvelope) => {
            const channel = playInstrument(["C-4 01 30", "=== 01", "... .."], {
                fadeout: 4096,
                volumeEnvelope
            });
            expect(volumesOf(channel, 5, 8)).toEqual([32, 64, 64]);
            expectLevels(channel, 5, [1, 0.875, 0.75]);
        }
    );

    test("Kxx is a note off at tick xx", () => {
        expect(volumesOf(play(["C-4 01 .. K02"]), 0, 3)).toEqual([64, 64, 0]);
        expect(volumesOf(play(["C-4 01 .. K00"]), 0, 1)).toEqual([0]);
    });

    // FinalPan = Pan + (EnvelopePan - 32) * (128 - Abs(Pan - 128)) / 32
    test("the pan envelope goes as far as the nearer side is away", () => {
        const channel = playInstrument(["C-4 01"], {
            samples: [{ pan: 192 }],
            panEnvelope: {
                points: [
                    [0, 0],
                    [2, 32],
                    [4, 64]
                ]
            }
        });
        expectPans(channel, 0, [128, 160, 192, 224, 256]);
    });
});

describe("a pattern loop", () => {
    // OpenMPT: Fast Tracker 2 keeps the row of the loop and starts the next pattern there
    test("also moves the start of the next pattern", () => {
        const { first } = playModule(
            xmFile([
                ["...", "C-4 01 .. E60", "... .. .. E61"],
                ["C-4 01", "D-4 01", "..."]
            ])
        );
        // The rows 0, 1, 2, 1, 2, and then 1
        expect(startsOf(first)).toEqual([6, 18, 30]);
        expectPitch(first, 30, [128]);
    });

    test("does not after a pattern break", () => {
        const { first } = playModule(
            xmFile([
                ["...", "C-4 01 .. E60", "... .. .. E61", "... .. .. D00"],
                ["C-4 01", "D-4 01", "..."]
            ])
        );
        expect(startsOf(first)).toEqual([6, 18, 36, 42]);
    });
});
