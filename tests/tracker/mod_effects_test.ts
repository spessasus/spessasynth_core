// Assertion tests for the effects of ProTracker modules. Most of them are shared with the XM format.
// The expected values follow the effect list and the player of ProTracker 2.1A.
import { describe, expect, test } from "vitest";
import { MOD_PERIODS, modFile } from "../utils/tracker_files/mod_file";
import {
    playModule,
    type PlayingVoice,
    startsOf,
    volumesOf
} from "../utils/tracker_files/play_module";

const play = (rows: string[], ...options: Parameters<typeof modFile>[1][]) =>
    playModule(modFile([rows], ...options)).first;

/**
 * The volumes in one row, which has 6 ticks.
 */
const volumesInRow = (rows: string[], row: number) =>
    volumesOf(play(rows), row * 6, row * 6 + 6);

/**
 * Compares the Amiga periods of a channel, a tick for each. Lower is higher in pitch.
 */
function expectPeriods(
    channel: (PlayingVoice | undefined)[],
    from: number,
    periods: number[]
) {
    for (const [i, period] of periods.entries())
        expect(
            3_546_895 / channel[from + i]!.hertz,
            `the period at tick ${from + i}`
        ).toBeNear(period, 0.5);
}

const [C1, C2, D2, B3] = [0, 12, 14, 35].map((note) => MOD_PERIODS[note]);

describe("notes", () => {
    test("play at their Amiga period", () => {
        const channel = play(["C-1 01", "C-2 01", "D-2 01", "B-3 01"]);
        for (const [row, period] of [C1, C2, D2, B3].entries())
            expectPeriods(channel, row * 6, [period]);
    });

    test("without a sample number keep the volume", () => {
        const channel = play(["C-2 01 C10", "D-2 --"]);
        expect(startsOf(channel)).toEqual([0, 6]);
        expect(channel[6]!.volume).toBe(16);
    });

    test("a sample number alone sets the volume, the note plays on", () => {
        const channel = play(["C-2 01 C10", "--- 01"]);
        expect(startsOf(channel)).toEqual([0]);
        expect(channel[6]!.volume).toBe(64);
    });

    test("a sample without data ends the note before", () => {
        const channel = play(["C-2 01", "C-2 02"]);
        expect(channel[5]).toBeDefined();
        expect(channel[6]).toBeUndefined();
    });
});

describe("arpeggio", () => {
    test("0xy adds x and y semitones in turns", () => {
        const channel = play(["C-2 01 047"]);
        const semitones = channel
            .slice(0, 6)
            .map((voice) =>
                Math.round(12 * Math.log2(voice!.hertz / channel[0]!.hertz))
            );
        expect(semitones).toEqual([0, 4, 7, 0, 4, 7]);
    });

    test("ends with its row", () => {
        expectPeriods(play(["C-2 01 047", "--- --"]), 6, [C2, C2, C2]);
    });
});

describe("portamento", () => {
    test("1xx lowers the period on every tick but the first", () => {
        expectPeriods(
            play(["C-2 01 103", "--- --"]),
            0,
            [428, 425, 422, 419, 416, 413, 413]
        );
    });

    test("2xx raises the period", () => {
        expectPeriods(play(["C-2 01 203"]), 0, [428, 431, 434, 437, 440, 443]);
    });

    test("stops at the highest and at the lowest note", () => {
        const channel = play([
            "C-2 01",
            "--- -- 1FF",
            "--- -- 2FF",
            "--- -- 2FF"
        ]);
        expectPeriods(channel, 11, [B3]);
        expectPeriods(channel, 23, [C1]);
    });

    test("100 has no memory", () => {
        expectPeriods(
            play(["C-2 01 103", "--- -- 100"]),
            6,
            [413, 413, 413, 413, 413, 413]
        );
    });

    test("E1x and E2x slide once", () => {
        const channel = play(["C-2 01", "--- -- E13", "--- -- E25"]);
        expectPeriods(channel, 6, [425, 425, 425, 425, 425, 425, 430, 430]);
    });
});

describe("tone portamento", () => {
    test("3xx slides to the note without playing it again", () => {
        const channel = play(["C-2 01", "D-2 01 30A"]);
        expect(startsOf(channel)).toEqual([0]);
        // D-2 is at 381
        expectPeriods(channel, 6, [428, 418, 408, 398, 388, D2]);
    });

    test("300 goes on with the same speed", () => {
        expectPeriods(
            play(["C-2 01", "D-2 01 303", "--- -- 300"]),
            11,
            [413, 413, 410, 407, 404, 401, 398]
        );
    });

    test("slides down as well", () => {
        expectPeriods(play(["D-2 01", "C-2 01 30A"]), 6, [
            381,
            391,
            401,
            411,
            421,
            C2
        ]);
    });

    test("5xy goes on with it and slides the volume", () => {
        const channel = play(["C-2 01", "D-2 01 303", "--- -- 502"]);
        expectPeriods(channel, 12, [413, 410, 407, 404, 401, 398]);
        expect(volumesOf(channel, 12, 18)).toEqual([64, 62, 60, 58, 56, 54]);
    });
});

describe("vibrato", () => {
    // The sine of ProTracker at its positions 0, 8, 16 and 24 is 0, 180, 255 and 180.
    // It's multiplied by the depth and divided by 128
    const [half, full] = [(180 * 15) / 128, (255 * 15) / 128];

    test("4xy moves the period along a sine", () => {
        const channel = play(["C-2 01 48F", "--- -- 48F"]);
        expectPeriods(channel, 0, [
            C2,
            C2,
            C2 + half,
            C2 + full,
            C2 + half,
            C2
        ]);
        // The first tick of a row has no vibrato, then it goes on
        expectPeriods(channel, 6, [C2, C2 - half, C2 - full, C2 - half]);
    });

    test("4xy remembers the speed and the depth on their own", () => {
        const channel = play(["C-2 01 48F", "--- -- 400", "--- -- 440"]);
        expectPeriods(channel, 7, [C2 - half, C2 - full]);
        // The position was 80, so it's at 16. With speed 4, the next one is 20
        expectPeriods(channel, 13, [C2 + full, C2 + (235 * 15) / 128]);
    });

    test("6xy goes on with it and slides the volume", () => {
        const channel = play(["C-2 01 48F", "--- -- 603"]);
        expectPeriods(channel, 6, [C2, C2 - half, C2 - full, C2 - half]);
        expect(volumesOf(channel, 6, 12)).toEqual([64, 61, 58, 55, 52, 49]);
    });

    test("E42 makes it a square", () => {
        const channel = play(["C-2 01 E42", "--- -- 48F"]);
        expectPeriods(channel, 7, [C2 + full, C2 + full]);
        expectPeriods(channel, 11, [C2 - full]);
    });

    // Up in the period, so down in pitch. It's 8 times the position, then divided by 128
    test("E41 makes it a ramp down", () => {
        const channel = play(["C-2 01 E41", "--- -- 48F"]);
        expectPeriods(channel, 7, [C2, C2 + 7.5, C2 + 15, C2 + 22.5]);
        // From position 32 on, it comes from the other side
        expectPeriods(channel, 11, [C2 - (255 * 15) / 128]);
    });

    test("a note starts it again, but not after E44", () => {
        const second = (effect: string) =>
            play([`C-2 01 ${effect}`, "--- -- 48F", "C-2 01 48F"]);
        expectPeriods(second("000"), 13, [C2, C2 + half]);
        expectPeriods(second("E44"), 13, [C2 - half, C2 - full]);
    });
});

describe("volume", () => {
    test("Cxx sets it, up to 64", () => {
        expect(volumesInRow(["C-2 01 C10"], 0)).toEqual(
            new Array<number>(6).fill(16)
        );
        expect(volumesInRow(["C-2 01 C41"], 0)[0]).toBe(64);
    });

    test.each([
        ["Ax0 slides it up", "A30", [16, 19, 22, 25, 28, 31]],
        ["A0y slides it down", "A03", [16, 13, 10, 7, 4, 1]],
        ["Axy slides up when it has both", "A35", [16, 19, 22, 25, 28, 31]],
        ["Ax0 stops at 64", "AF0", [16, 31, 46, 61, 64, 64]],
        ["A0y stops at 0", "A0F", [16, 1, 0, 0, 0, 0]],
        ["A00 has no memory", "A00", [16, 16, 16, 16, 16, 16]],
        ["EAx raises it once", "EA3", [19, 19, 19, 19, 19, 19]],
        ["EBx lowers it once", "EB3", [13, 13, 13, 13, 13, 13]]
    ])("%s", (_, effect, volumes) => {
        expect(volumesInRow(["C-2 01 C10", `--- -- ${effect}`], 1)).toEqual(
            volumes
        );
    });

    // Its sine is the one of the vibrato, divided by 64
    test("7xy moves it along a sine, for its row only", () => {
        const channel = play(["C-2 01 C20", "--- -- 784", "--- --"]);
        expect(volumesOf(channel, 6, 13)).toEqual([
            32,
            32,
            32 + 11,
            32 + 16,
            32 + 11,
            32,
            32
        ]);
    });

    // The first half gets louder. The second one starts at the middle again, and gets quieter
    test("E71 makes the tremolo a ramp", () => {
        const channel = play([
            "C-2 01 C20",
            "--- -- E71",
            "--- -- 784",
            "--- -- 784"
        ]);
        expect(volumesOf(channel, 12, 21)).toEqual([
            32, 32, 36, 40, 44, 32, 32, 28, 24
        ]);
    });

    test("E72 makes the tremolo a square", () => {
        const channel = play(["C-2 01 E72", "--- -- 784"]);
        expect(channel[11]!.volume).toBe(48);
    });
});

describe("pan", () => {
    const pansOf = (rows: string[]) =>
        playModule(modFile([rows])).channels.map((channel) => channel[0]!.pan);

    // The left side is a quarter of the way in, and the same on the right
    test("channels are left, right, right, left", () => {
        const [left, right, right2, left2] = pansOf([
            "C-2 01 | C-2 01 | C-2 01 | C-2 01"
        ]);
        expect(left).toBeLessThan(0.3);
        expect(left2).toBe(left);
        expect(right).toBeNear(1 - left, 0.01);
        expect(right2).toBe(right);
    });

    test("8xx and E8x set it", () => {
        const pans = pansOf([
            "C-2 01 800 | C-2 01 880 | C-2 01 E80 | C-2 01 E8F"
        ]);
        for (const [i, pan] of [0, 0.5, 0, 1].entries())
            expect(pans[i], `on channel ${i + 1}`).toBeNear(pan, 0.01);
    });
});

describe("sample offset", () => {
    const offsets = (rows: string[]) => {
        const channel = play(rows, { samples: [{ length: 8192 }] });
        return startsOf(channel).map((tick) => channel[tick]!.offset);
    };

    test("9xx starts at xx * 256 points", () => {
        expect(offsets(["C-2 01 912", "C-2 01"])).toEqual([0x12_00, 0]);
    });

    test("900 uses the last offset", () => {
        expect(offsets(["C-2 01 912", "C-2 01 900"])).toEqual([
            0x12_00, 0x12_00
        ]);
    });

    test("does nothing to a note that plays already", () => {
        expect(offsets(["C-2 01", "--- -- 912"])).toEqual([0]);
    });
});

describe("the ticks of a note", () => {
    test("E9x plays it again every x ticks", () => {
        expect(startsOf(play(["C-2 01 E92", "--- --"]))).toEqual([0, 2, 4]);
    });

    test("E9x also plays it at the first tick of a row without a note", () => {
        expect(startsOf(play(["C-2 01", "--- -- E93"]))).toEqual([0, 6, 9]);
        expect(startsOf(play(["C-2 01", "--- -- E90"]))).toEqual([0]);
    });

    // ProTracker leaves out tick 0 of a row with a note, also when a pattern delay repeats it
    test("E9x doesn't play it at the first tick of a repeated row with a note", () => {
        const repeated = (cell: string) =>
            startsOf(play(["C-2 01", `${cell} | --- -- EE1`]));
        expect(repeated("C-2 01 E94")).toEqual([0, 6, 10, 16]);
        expect(repeated("--- -- E94")).toEqual([0, 6, 10, 12, 16]);
    });

    test("ECx sets the volume to 0 at tick x", () => {
        expect(volumesInRow(["C-2 01 EC2"], 0)).toEqual([64, 64, 0, 0, 0, 0]);
        expect(volumesInRow(["C-2 01 EC0"], 0)[0]).toBe(0);
    });

    test("EDx plays it at tick x", () => {
        const channel = play(["C-2 01", "D-2 01 ED1", "D-2 01 ED0"]);
        expect(startsOf(channel)).toEqual([0, 7, 12]);
        expectPeriods(channel, 6, [C2, D2]);
    });

    test("EDx after the end of the row never plays it", () => {
        expect(startsOf(play(["C-2 01", "D-2 01 ED6"]))).toEqual([0]);
    });
});

describe("finetune", () => {
    // A step is an eighth of a semitone. ProTracker has rounded periods in its tables, with 450 and 453 for B-1
    const cents = (channel: (PlayingVoice | undefined)[]) =>
        1200 * Math.log2((channel[0]!.hertz * C2) / 3_546_895);

    test("tunes the sample", () => {
        for (const finetune of [-8, 1, 7])
            expect(
                cents(play(["C-2 01"], { samples: [{ finetune }] }))
            ).toBeNear(finetune * 12.5, 0.5);
    });

    test("E5x replaces it, above 7 it is negative", () => {
        for (const [effect, expected] of [
            ["E53", 37.5],
            ["E5F", -12.5]
        ] as const)
            expect(
                cents(
                    play([`C-2 01 ${effect}`], { samples: [{ finetune: 7 }] })
                )
            ).toBeNear(expected, 0.5);
    });
});
