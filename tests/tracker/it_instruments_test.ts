// Assertion tests for the instruments of Impulse Tracker modules: key tables, envelopes and the fadeout.
// The expected values follow ITTECH.TXT of Impulse Tracker 2.14, and OpenMPT where the document says nothing.
import { describe, expect, test } from "vitest";
import { itFile } from "../utils/tracker_files/it_file";
import {
    playModule,
    type PlayingVoice,
    rightOf,
    startsOf
} from "../utils/tracker_files/play_module";

type Options = NonNullable<Parameters<typeof itFile>[1]>;
type Instrument = NonNullable<Options["instruments"]>[number];

const play = (rows: string[], instrument: Instrument, options?: Options) =>
    playModule(itFile([rows], { instruments: [instrument], ...options })).first;

// The level of a note without any instrument settings
const full = play(["C-5 01"], {})[0]!.level;

/**
 * Compares the level of a channel with a plain note, a tick for each. 0 is no note.
 */
function expectLevels(
    channel: (PlayingVoice | undefined)[],
    from: number,
    levels: number[]
) {
    for (const [i, level] of levels.entries())
        expect(
            (channel[from + i]?.level ?? 0) / full,
            `the level at tick ${from + i}`
        ).toBeNear(level, 0.02);
}

describe("the keys", () => {
    const twoSamples = { samples: [{}, {}] };

    test("each have a sample and a note", () => {
        const channel = play(
            ["C-5 01", "D-5 01"],
            // The key D-5 is 62
            { keys: (key) => (key === 62 ? [72, 2] : [key, 1]) },
            twoSamples
        );
        expect(channel[0]).toMatchObject({ sample: "Sample 1" });
        expect(channel[6]).toMatchObject({ sample: "Sample 2" });
        expect(channel[6]!.hertz).toBeNear(8363 * 2, 1);
    });

    // OpenMPT
    test("without a sample leave out the whole cell", () => {
        const channel = play(["C-5 01 v32", "D-5 01 v10"], {
            keys: (key) => [key, key === 62 ? 0 : 1]
        });
        expect(startsOf(channel)).toEqual([0]);
        expect(channel[6]!.volume).toBe(32);
    });
});

test("the volume of the instrument goes to 128", () => {
    expectLevels(play(["C-5 01"], { volume: 64 }), 0, [0.5]);
});

describe("pan", () => {
    const panOf = (note: string, instrument: Instrument, options?: Options) =>
        rightOf(play([`${note} 01`], instrument, options)[0]);

    test("comes from the instrument, or from the sample if it has one", () => {
        expect(panOf("C-5", { pan: 16 })).toBeNear(0.25, 0.01);
        expect(panOf("C-5", { pan: 16 }, { samples: [{ pan: 48 }] })).toBeNear(
            0.75,
            0.01
        );
    });

    test("moves with the key by the separation / 8", () => {
        // C-4 is 48
        const separation = { pitchPanSeparation: 8, pitchPanCenter: 48 };
        expect(panOf("C-4", separation)).toBeNear(0.5, 0.01);
        expect(panOf("C-5", separation)).toBeNear((32 + 12) / 64, 0.01);
        expect(panOf("C-3", separation)).toBeNear((32 - 12) / 64, 0.01);
    });
});

describe("the volume envelope", () => {
    test("goes along straight lines", () => {
        const channel = play(["C-5 01"], {
            volumeEnvelope: {
                points: [
                    [0, 64],
                    [4, 32],
                    [6, 64],
                    [100, 64]
                ]
            }
        });
        expectLevels(channel, 0, [1, 0.875, 0.75, 0.625, 0.5, 0.75, 1, 1]);
    });

    // OpenMPT: the first one counts
    test("can have two points at the same tick", () => {
        const channel = play(["C-5 01"], {
            volumeEnvelope: {
                points: [
                    [0, 64],
                    [0, 32],
                    [2, 32],
                    [2, 0]
                ]
            }
        });
        expectLevels(channel, 0, [1, 0.5, 0.5, 0]);
    });

    test("repeats its loop, with both ends", () => {
        const channel = play(["C-5 01"], {
            volumeEnvelope: {
                points: [
                    [0, 64],
                    [1, 48],
                    [3, 16],
                    [5, 0]
                ],
                loop: [1, 2]
            }
        });
        expectLevels(channel, 0, [1, 0.75, 0.5, 0.25, 0.75, 0.5, 0.25, 0.75]);
    });

    test("stays in the sustain loop until the note off", () => {
        const channel = play(["C-5 01", "=== .."], {
            volumeEnvelope: {
                points: [
                    [0, 64],
                    [2, 32],
                    [4, 0]
                ],
                sustainLoop: [1, 1]
            }
        });
        // The note off counts from the next tick on. A volume of 0 at the end stops the note
        expectLevels(channel, 0, [1, 0.75, 0.5, 0.5, 0.5, 0.5, 0.5, 0.25]);
        expect(channel[10]).toBeUndefined();
    });

    test("fades out after its last point", () => {
        const channel = play(["C-5 01"], {
            fadeout: 256,
            volumeEnvelope: {
                points: [
                    [0, 64],
                    [2, 32]
                ]
            }
        });
        expectLevels(channel, 0, [1, 0.75, 0.5]);
        const levels = channel.slice(3, 8).map((voice) => voice?.level ?? 0);
        // A quarter less on each tick
        expect(levels[1] / levels[0]).toBeNear(2 / 3, 0.03);
        expect(channel[8]).toBeUndefined();
    });

    const down: Instrument["volumeEnvelope"] = {
        points: [
            [0, 64],
            [12, 16],
            [50, 16]
        ]
    };

    test("starts again with each note, or goes on with carry", () => {
        const rows = ["C-5 01", "C-5 01"];
        expectLevels(play(rows, { volumeEnvelope: down }), 5, [0.6875, 1]);
        expectLevels(
            play(rows, { volumeEnvelope: { ...down, carry: true } }),
            5,
            [0.6875, 0.625]
        );
    });

    test("starts again with a number alone in Old Effects", () => {
        const rows = ["C-5 01", "... 01"];
        const instrument = { volumeEnvelope: down };
        expectLevels(play(rows, instrument), 6, [0.625]);
        expectLevels(play(rows, instrument, { oldEffects: true }), 6, [1]);
    });

    test("starts again next to a slide in Compatible Gxx", () => {
        const rows = ["C-5 01", "D-5 01 ... G01"];
        const instrument = { volumeEnvelope: down };
        expectLevels(play(rows, instrument), 6, [0.625]);
        expectLevels(play(rows, instrument, { compatibleGxx: true }), 6, [1]);
    });

    test("S77 stops it, S78 goes on", () => {
        const channel = play(["C-5 01", "... .. ... S77", "... .. ... S78"], {
            volumeEnvelope: down
        });
        expectLevels(channel, 5, [0.6875, 0.6875]);
        expectLevels(channel, 11, [0.6875, 0.625]);
    });
});

// OpenMPT
test("the pan envelope goes as far as the nearer side is away", () => {
    const channel = play(["C-5 01"], {
        pan: 48,
        panEnvelope: {
            points: [
                [0, -32],
                [2, 0],
                [4, 32]
            ]
        }
    });
    for (const [tick, right] of [0.5, 0.625, 0.75, 0.875, 1].entries())
        expect(rightOf(channel[tick]), `tick ${tick}`).toBeNear(right, 0.01);
});

test("the pitch envelope has half semitones", () => {
    const channel = play(["C-5 01"], {
        pitchEnvelope: {
            points: [
                [0, 0],
                [4, 8],
                [6, -4]
            ]
        }
    });
    for (const [tick, semitones] of [0, 1, 2, 3, 4, 1, -2].entries())
        expect(
            12 * Math.log2(channel[tick]!.hertz / 8363),
            `tick ${tick}`
        ).toBeNear(semitones, 0.01);
});

// S79 and S7A are the same for the pan envelope
test("S7B stops the pitch envelope, S7C goes on", () => {
    const channel = play(["C-5 01", "... .. ... S7B", "... .. ... S7C"], {
        pitchEnvelope: {
            points: [
                [0, 0],
                [64, 32]
            ]
        }
    });
    for (const [tick, semitones] of [
        [5, 1.25],
        [6, 1.25],
        [11, 1.25],
        [12, 1.5],
        [13, 1.75]
    ])
        expect(
            12 * Math.log2(channel[tick]!.hertz / 8363),
            `tick ${tick}`
        ).toBeNear(semitones, 0.01);
});

describe("the fadeout", () => {
    // 128 of 1024 on each tick
    const levels = [1, 0.875, 0.75, 0.625, 0.5, 0.375, 0.25, 0.125, 0];

    test("starts with a note off without a volume envelope", () => {
        expectLevels(play(["C-5 01", "=== .."], { fadeout: 128 }), 5, levels);
    });

    test("starts with a note off in an envelope loop, but not without one", () => {
        const rows = ["C-5 01", "=== .."];
        const points: [number, number][] = [
            [0, 64],
            [50, 64]
        ];
        expectLevels(
            play(rows, {
                fadeout: 128,
                volumeEnvelope: { points, loop: [0, 1] }
            }),
            5,
            levels
        );
        expectLevels(
            play(rows, { fadeout: 128, volumeEnvelope: { points } }),
            5,
            [1, 1, 1, 1]
        );
    });

    test("starts with ~~~", () => {
        expectLevels(
            play(["C-5 01", "~~~ .."], {
                fadeout: 128,
                volumeEnvelope: {
                    points: [
                        [0, 64],
                        [50, 64]
                    ]
                }
            }),
            5,
            levels
        );
    });
});

describe("random", () => {
    const rows = Array.from({ length: 32 }, () => "C-5 01");

    test("volume is different for each note, in its range", () => {
        const channel = play(rows, { randomVolume: 20 });
        const levels = startsOf(channel).map(
            (tick) => channel[tick]!.level / full
        );
        expect(new Set(levels).size).toBeGreaterThan(8);
        expect(Math.min(...levels)).toBeGreaterThan(0.78);
        expect(Math.min(...levels)).toBeLessThan(0.9);
        // It can't be louder than the full volume
        expect(Math.max(...levels)).toBeNear(1, 0.02);
    });

    test("pan is different for each note, in its range", () => {
        const channel = play(rows, { randomPan: 16 });
        const pans = startsOf(channel).map((tick) => rightOf(channel[tick]));
        expect(new Set(pans).size).toBeGreaterThan(8);
        expect(Math.min(...pans)).toBeGreaterThan(0.24);
        expect(Math.min(...pans)).toBeLessThan(0.4);
        expect(Math.max(...pans)).toBeGreaterThan(0.6);
        expect(Math.max(...pans)).toBeLessThan(0.76);
    });
});
