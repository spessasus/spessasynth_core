// Assertion tests for the effects and the volume column of Impulse Tracker modules.
// The expected values follow ITTECH.TXT of Impulse Tracker 2.14, and OpenMPT where the document says nothing.
import { describe, expect, test } from "vitest";
import { itFile } from "../utils/tracker_files/it_file";
import {
    playModule,
    type PlayingVoice,
    rightOf,
    startsOf,
    volumesOf
} from "../utils/tracker_files/play_module";

type Options = Parameters<typeof itFile>[1];

const play = (rows: string[], options?: Options) =>
    playModule(itFile([rows], options)).first;

/**
 * Compares the pitch of a channel in units of linear slides above C-5, a tick for each. A semitone has 64.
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
            channel[from + i]!.level / channel[0]!.level,
            `the level at tick ${from + i}`
        ).toBeNear(level, 0.015);
}

describe("linear slides", () => {
    test("Fxx goes up by 4 * xx on every tick but the first", () => {
        expectPitch(play(["C-5 01 ... F04"]), 0, [0, 16, 32, 48, 64, 80]);
    });

    test("Exx goes down, and has the same memory", () => {
        expectPitch(
            play(["C-5 01 ... F04", "... .. ... E00"]),
            6,
            [80, 64, 48, 32, 16, 0]
        );
    });

    test("FFx is 4 * x and FEx is x, only once", () => {
        expectPitch(play(["C-5 01 ... FF4"]), 0, [16, 16]);
        expectPitch(play(["C-5 01 ... FE4"]), 0, [4, 4]);
        expectPitch(play(["C-5 01 ... EF4"]), 0, [-16, -16]);
    });

    test("fx and ex in the volume column are four times as much", () => {
        expectPitch(play(["C-5 01 f09"]), 0, [0, 144, 288]);
        expectPitch(play(["C-5 01 e09"]), 0, [0, -144, -288]);
    });
});

// C-5 has the period 1712 here
describe("Amiga slides", () => {
    const expectPeriods = (effect: string, periods: number[]) => {
        const channel = play([`C-5 01 ... ${effect}`], { linearSlides: false });
        for (const [tick, period] of periods.entries())
            expect(
                (1712 * 8363) / channel[tick]!.hertz,
                `the period at tick ${tick}`
            ).toBeNear(period, 1);
        return channel;
    };

    test("Fxx and Exx change the period by 4 * xx", () => {
        expectPeriods("F04", [1712, 1696, 1680, 1664]);
        expectPeriods("E04", [1712, 1728, 1744, 1760]);
    });

    test("a period below 0 ends the note", () => {
        expect(expectPeriods("F80", [1712, 1200, 688, 176])[4]).toBeUndefined();
    });
});

describe("tone portamento", () => {
    test("Gxx slides to the note without playing it again", () => {
        const channel = play(["C-5 01", "E-5 .. ... G10"]);
        expect(startsOf(channel)).toEqual([0]);
        expectPitch(channel, 6, [0, 64, 128, 192, 256, 256]);
        expectPitch(
            play(["C-5 01", "B-4 .. ... G08", "... .. ... G00"]),
            6,
            [0, -32, -64, -64]
        );
    });

    test("Gxx plays the note when there is none", () => {
        const channel = play(["C-5 01 ... G10"]);
        expect(startsOf(channel)).toEqual([0]);
        expectPitch(channel, 0, [0, 0]);
    });

    test("Lxy goes on with it and slides the volume", () => {
        const channel = play(["C-5 01", "C-6 .. ... G04", "... .. ... L02"]);
        expectPitch(channel, 12, [80, 96, 112]);
        expect(volumesOf(channel, 12, 15)).toEqual([64, 62, 60]);
    });

    // The speeds are 1, 4, 8, 16, 32, 64, 96, 128 and 255
    test("gx in the volume column has its own speeds", () => {
        expectPitch(play(["C-5 01", "C-6 .. g04"]), 6, [0, 64, 128]);
        expectPitch(play(["C-5 01", "C-6 .. g01"]), 6, [0, 4, 8]);
    });

    // OpenMPT, the document has it the other way around
    test("shares the memory of Exx and Fxx without Compatible Gxx", () => {
        const rows = ["C-5 01 ... F02", "C-6 .. ... G00"];
        expectPitch(play(rows), 6, [40, 48, 56]);
        expectPitch(play(rows, { compatibleGxx: true }), 6, [40, 40, 40]);
        const back = ["C-5 01", "C-6 .. ... G02", "... .. ... F00"];
        expectPitch(play(back), 12, [40, 48, 56]);
        expectPitch(play(back, { compatibleGxx: true }), 12, [40, 40, 40]);
    });

    test("S11 makes it go in semitones", () => {
        expectPitch(
            play(["C-5 01 ... S11", "E-5 .. ... G08"]),
            6,
            [0, 64, 64, 128, 128, 192]
        );
    });
});

// The sine of Impulse Tracker at its positions 16, 32, 48 and 64 is 24, 45, 59 and 64
describe("vibrato", () => {
    // From 16 on, a slide is rounded down to a multiple of 4
    const wave = [20, 40, 52, 60, 52, 40];

    test("Hxy moves the pitch on every tick", () => {
        expectPitch(play(["C-5 01 ... H4F"]), 0, wave);
    });

    test("Hxy is twice as deep with Old Effects, without the first tick", () => {
        expectPitch(
            play(["C-5 01 ... H4F"], { oldEffects: true }),
            0,
            [0, -44, -84, -108, -120, -108]
        );
    });

    test("Uxy has a quarter of the depth", () => {
        expectPitch(play(["C-5 01 ... U4F"]), 0, [5, 10, 13, 15, 13, 10]);
    });

    test("Hxy remembers the speed and the depth on their own", () => {
        const channel = play(["C-5 01 ... H4F", "... .. ... H80"]);
        // It goes on at the position 96 + 32
        expectPitch(channel, 6, [0, -40, -60]);
    });

    test("Kxy goes on with it and slides the volume", () => {
        const channel = play(["C-5 01 ... H4F", "... .. ... K02"]);
        expectPitch(channel, 6, [20, 0, -20]);
        expect(volumesOf(channel, 6, 9)).toEqual([64, 62, 60]);
    });

    test("hx in the volume column sets the depth", () => {
        const channel = play(["C-5 01 ... H4F", "... .. h05"]);
        // 24 and 45 of 64, times 20
        expectPitch(channel, 7, [0, -7, -14]);
    });

    test("S31 makes it a ramp down, and S32 a square without a lower half", () => {
        expectPitch(play(["C-5 01 ... S31", "... .. ... H4F"]), 6, [52, 44]);
        expectPitch(
            play(["C-5 01 ... S32", "... .. ... H8F"]),
            6,
            [60, 60, 60, 0, 0, 0]
        );
    });
});

test("Jxy adds x and y semitones in turns, and J00 repeats it", () => {
    const channel = play(["C-5 01 ... J47", "... .. ... J00", "..."]);
    const semitones = [0, 256, 448, 0, 256, 448];
    expectPitch(channel, 0, [...semitones, ...semitones, 0, 0]);
});

describe("volume", () => {
    /**
     * The volumes in the second row, after a note with the volume 16.
     */
    const slide = (cell: string) =>
        volumesOf(play(["C-5 01 v16", cell]), 6, 12);

    test.each([
        ["Dx0 slides it up", "... .. ... D30", [16, 19, 22, 25, 28, 31]],
        ["D0y slides it down", "... .. ... D03", [16, 13, 10, 7, 4, 1]],
        ["DxF raises it once", "... .. ... D3F", [19, 19, 19, 19, 19, 19]],
        ["DFy lowers it once", "... .. ... DF3", [13, 13, 13, 13, 13, 13]],
        [
            "Dxy with both does nothing",
            "... .. ... D35",
            [16, 16, 16, 16, 16, 16]
        ],
        // These could also be fine slides, so they do both
        ["DF0 uses the first tick", "... .. ... DF0", [31, 46, 61, 64, 64, 64]],
        ["D0F uses the first tick", "... .. ... D0F", [1, 0, 0, 0, 0, 0]],
        ["ax raises it once", "... .. a09", [25, 25, 25, 25, 25, 25]],
        ["bx lowers it once", "... .. b09", [7, 7, 7, 7, 7, 7]],
        ["cx slides it up", "... .. c09", [16, 25, 34, 43, 52, 61]],
        ["dx slides it down", "... .. d09", [16, 7, 0, 0, 0, 0]]
    ])("%s", (_, cell, volumes) => {
        expect(slide(cell)).toEqual(volumes);
    });

    test("the slides of the volume column have a memory without Dxy", () => {
        const channel = play([
            "C-5 01 v32 D01",
            "... .. a05",
            "... .. d00",
            "... .. ... D00",
            "... .. c03",
            "... .. c00"
        ]);
        // 32 - 5 + 5, then 5 down on 5 ticks, then 1 down
        expect(volumesOf(channel, 12, 20)).toEqual([
            32, 27, 22, 17, 12, 7, 7, 6
        ]);
        expect(volumesOf(channel, 29, 36)).toEqual([
            17, 17, 20, 23, 26, 29, 32
        ]);
    });

    // A quarter of the vibrato's sine, as the depth is 8 of 32
    test("Rxy moves it along a sine", () => {
        const rows = ["C-5 01 v32", "... .. ... R48"];
        expect(volumesOf(play(rows), 6, 12)).toEqual([32, 38, 43, 47, 48, 47]);
        // The first tick doesn't count with Old Effects
        expect(volumesOf(play(rows, { oldEffects: true }), 6, 12)).toEqual([
            32, 32, 38, 43, 47, 48
        ]);
    });

    test("Ixy is x ticks on and y ticks off", () => {
        expect(volumesOf(play(["C-5 01 ... I21"]), 0, 6)).toEqual([
            64, 64, 0, 64, 64, 0
        ]);
        // One more of each with Old Effects
        expect(
            volumesOf(play(["C-5 01 ... I21"], { oldEffects: true }), 0, 6)
        ).toEqual([64, 64, 64, 0, 0, 64]);
    });

    test("Mxx sets the channel volume and Nxy slides it", () => {
        const channel = play([
            "C-5 01",
            "... .. ... M20",
            "... .. ... M41",
            "... .. ... N04"
        ]);
        expectLevels(channel, 6, [0.5]);
        // Above 40, it's ignored
        expectLevels(channel, 12, [0.5]);
        expectLevels(channel, 18, [0.5, 28 / 64, 24 / 64]);
    });

    test("Vxx sets the global volume and Wxy slides it", () => {
        const { channels } = playModule(
            itFile([
                [
                    "C-5 01 | C-5 01",
                    "| ... .. ... V40",
                    "| ... .. ... V81",
                    "| ... .. ... W08",
                    "| ... .. ... WF8"
                ]
            ])
        );
        for (const channel of channels) {
            expectLevels(channel, 6, [0.5]);
            expectLevels(channel, 12, [0.5]);
            expectLevels(channel, 18, [0.5, 56 / 128, 48 / 128]);
            // It was 24 at the end
            expectLevels(channel, 24, [16 / 128, 16 / 128]);
        }
    });
});

describe("pan", () => {
    test.each([
        ["X00", 0],
        ["X40", 0.25],
        ["XFF", 1],
        ["S80", 0],
        ["S8F", 1]
    ])("%s sets it", (effect, expected) => {
        const channel = play([`C-5 01 ... ${effect}`]);
        expect(rightOf(channel[0])).toBeNear(expected, 0.01);
    });

    test("pxx in the volume column sets it, from 0 to 64", () => {
        expect(rightOf(play(["C-5 01 p48"])[0])).toBeNear(0.75, 0.01);
    });

    test("Pxy slides it, x to the left and y to the right", () => {
        const pans = (effect: string) =>
            play(["C-5 01", `... .. ... ${effect}`])
                .slice(6, 9)
                .map((voice) => rightOf(voice));
        for (const [effect, step, first] of [
            ["P80", -8, 0],
            ["P08", 8, 0],
            ["P8F", 0, -8],
            ["PF8", 0, 8]
        ] as const)
            for (const [i, pan] of pans(effect).entries())
                expect(pan, `${effect} at tick ${i}`).toBeNear(
                    (32 + first + step * i) / 64,
                    0.01
                );
    });

    // Its sine has the values 0, 23, 43 and 57 at the positions 0, 15, 30 and 45. They are worth 15 / 8
    test("Yxy moves it along a slower sine", () => {
        const channel = play(["C-5 01 ... YFF"]);
        for (const [tick, sine] of [0, 23, 43, 57].entries())
            expect(rightOf(channel[tick]), `tick ${tick}`).toBeNear(
                (128 + (sine * 15) / 8) / 256,
                0.01
            );
    });
});

describe("sample offset", () => {
    const offsets = (rows: string[], options?: Options) => {
        const channel = play(rows, {
            samples: [{ length: 8192, loop: [0, 0] }],
            ...options
        });
        return startsOf(channel).map((tick) => channel[tick]!.offset);
    };

    test("Oxx starts at xx * 256 points, and O00 there again", () => {
        expect(offsets(["C-5 01 ... O12", "C-5 01 ... O00"])).toEqual([
            0x12_00, 0x12_00
        ]);
    });

    test("behind the sample it's ignored, with Old Effects there is no sound", () => {
        const rows = ["C-5 01 ... O20"];
        expect(offsets(rows)).toEqual([0]);
        expect(offsets(rows, { oldEffects: true })).toEqual([]);
    });
});

describe("the ticks of a note", () => {
    test("Qxy plays it again every y ticks, across the rows", () => {
        const channel = play(["C-5 01 ... Q04", "... .. ... Q00"]);
        expect(startsOf(channel)).toEqual([0, 4, 8]);
    });

    test("Qxy keeps the pitch of a slide", () => {
        expectPitch(play(["C-5 01 ... F04", "... .. ... Q02"]), 7, [80, 80]);
    });

    test("Qxy changes the volume each time", () => {
        // 1 less and half of it
        for (const [effect, volumes] of [
            ["Q12", [64, 64, 63, 63, 62, 62]],
            ["Q72", [64, 64, 32, 32, 16, 16]]
        ] as const)
            expect(
                volumesOf(play([`C-5 01 ... ${effect}`]), 0, 6),
                effect
            ).toEqual(volumes);
    });

    test("SCx ends it at tick x, SC0 at tick 1", () => {
        for (const [effect, tick] of [
            ["SC2", 2],
            ["SC0", 1]
        ] as const) {
            const channel = play([`C-5 01 ... ${effect}`]);
            expect(channel[tick - 1], effect).toBeDefined();
            expect(channel[tick], effect).toBeUndefined();
        }
    });

    test("SDx plays it at tick x, SD0 at tick 1", () => {
        const channel = play([
            "C-5 01",
            "D-5 01 v20 SD2",
            "D-5 01 ... SD0",
            // The row is over before that
            "C-5 01 ... SD6"
        ]);
        expect(startsOf(channel)).toEqual([0, 8, 13]);
        expectPitch(channel, 7, [0, 128]);
        expect(volumesOf(channel, 7, 9)).toEqual([64, 20]);
    });

    test("S00 repeats the last Sxy", () => {
        expect(startsOf(play(["C-5 01 ... SD2", "C-5 01 ... S00"]))).toEqual([
            2, 8
        ]);
    });
});

describe("notes", () => {
    test("^^^ ends the note, === without an instrument does not", () => {
        const channel = play(["C-5 01", "=== ..", "^^^ .."]);
        expect(channel[11]).toBeDefined();
        expect(channel[12]).toBeUndefined();
    });

    test("without a number keep the volume, a number alone resets it", () => {
        const channel = play(["C-5 01 v20", "D-5 ..", "... 01"]);
        expect(startsOf(channel)).toEqual([0, 6]);
        expect(volumesOf(channel, 6, 13)).toEqual([20, 20, 20, 20, 20, 20, 64]);
    });
});

test("another sample number alone plays the last note again", () => {
    const channel = play(["D-5 01", "... 02"], {
        samples: [{}, { volume: 32 }]
    });
    expect(startsOf(channel)).toEqual([0, 6]);
    expect(channel[6]).toMatchObject({ sample: "Sample 2", volume: 32 });
    expectPitch(channel, 6, [128]);
});

describe("speed and tempo", () => {
    /**
     * When the rows start that have a note.
     */
    const rowsOf = (rows: string[]) => startsOf(play(rows));

    test("SEx repeats the row x times, only the first one counts", () => {
        expect(rowsOf(["C-5 01 ... SE2 | ... .. ... SE5", "C-5 01"])).toEqual([
            0, 18
        ]);
    });

    test("S6x adds x ticks to the row, for all channels together", () => {
        expect(rowsOf(["C-5 01 ... S62 | ... .. ... S63", "C-5 01"])).toEqual([
            0, 11
        ]);
    });

    test("Bxx jumps to the pattern xx of the order list", () => {
        const { first } = playModule(
            itFile([["C-5 01 ... B02"], ["C-5 01"], ["C-6 01"]])
        );
        expect(startsOf(first)).toEqual([0, 6]);
        expectPitch(first, 6, [768]);
    });

    test("Cxx has a hexadecimal row", () => {
        const { first } = playModule(
            itFile([
                ["C-5 01 ... C10"],
                [...new Array<string>(16).fill("..."), "C-5 01"]
            ])
        );
        expect(startsOf(first)).toEqual([0, 6]);
    });

    test("T1x and T0x slide the tempo on every tick but the first", () => {
        const { midi } = playModule(
            itFile([["C-5 01 ... T12", "... .. ... T01"]])
        );
        const lengthOf = (tick: number) =>
            midi.midiTicksToSeconds(tick + 1) - midi.midiTicksToSeconds(tick);
        for (const [tick, tempo] of [
            [0, 125],
            [1, 127],
            [5, 135],
            [6, 135],
            [11, 130]
        ])
            expect(2.5 / lengthOf(tick), `the tempo at tick ${tick}`).toBeNear(
                tempo,
                0.01
            );
    });
});
