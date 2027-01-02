// Assertion tests for the order in which the rows of a module play, and how long they take.
// The expected values follow the player of ProTracker 2.1A.
import { describe, expect, test } from "vitest";
import { modFile } from "../utils/tracker_files/mod_file";
import {
    markersOf,
    playModule,
    startsOf,
    volumesOf
} from "../utils/tracker_files/play_module";

// Every row has its own volume, so the played rows can be read from it. A row has 6 ticks
const ROWS = Array.from(
    { length: 64 },
    (_, row) => `C-2 01 C${row.toString(16).padStart(2, "0")}`
);

/**
 * Plays patterns that start with these rows and go on with rows of their own volume.
 */
function playedRows(...patterns: string[][]) {
    const { first } = playModule(
        modFile(
            patterns.map((rows) =>
                ROWS.map((row, i) =>
                    i < rows.length ? `${row} | ${rows[i] || "--- --"}` : row
                )
            )
        )
    );
    return startsOf(first).map((tick) => first[tick]!.volume);
}

const from = (row: number) => ROWS.map((_, i) => i).slice(row);

describe("the length of a row", () => {
    const secondsPerRow = (row: string) => {
        const { midi, first } = playModule(modFile([[row, "C-2 01"]]));
        return midi.midiTicksToSeconds(startsOf(first)[1]);
    };

    test("is 6 ticks at tempo 125 by default, so 0.12 seconds", () => {
        expect(secondsPerRow("C-2 01")).toBeNear(0.12, 1e-6);
    });

    test("Fxx below 20 sets the ticks", () => {
        expect(secondsPerRow("C-2 01 F1F")).toBeNear(31 * 0.02, 1e-6);
    });

    test("Fxx from 20 sets the tempo, a tick lasts 2.5 / tempo seconds", () => {
        expect(secondsPerRow("C-2 01 F20")).toBeNear((6 * 2.5) / 32, 1e-6);
    });

    test("one row can set both", () => {
        expect(secondsPerRow("C-2 01 F03 | --- -- FFA")).toBeNear(0.03, 1e-6);
    });
});

describe("pattern break", () => {
    // It's 16 and not 0x16
    test("goes to a decimal row of the next pattern", () => {
        expect(playedRows(["", "--- -- D16"], [])).toEqual([0, 1, ...from(16)]);
    });

    test("goes to the first row when there is no such row", () => {
        expect(playedRows(["--- -- D64"], [])).toEqual([0, ...from(0)]);
    });
});

describe("position jump", () => {
    test("goes to the first row of another position", () => {
        expect(playedRows(["--- -- B02"], ["--- -- F00"], [])).toEqual([
            0,
            ...from(0)
        ]);
    });

    test("with a pattern break after it goes to that row", () => {
        expect(
            playedRows(["--- -- B02 | --- -- D60"], ["--- -- F00"], [])
        ).toEqual([0, 60, 61, 62, 63]);
    });

    test("resets the row of a pattern break before it", () => {
        expect(
            playedRows(["--- -- D60 | --- -- B02"], ["--- -- F00"], [])
        ).toEqual([0, ...from(0)]);
    });
});

describe("pattern loop", () => {
    test("repeats the rows since E60", () => {
        expect(playedRows(["", "--- -- E60", "--- -- E62"])).toEqual([
            0,
            1,
            2,
            1,
            2,
            1,
            2,
            ...from(3)
        ]);
    });

    test("starts at the first row without E60", () => {
        expect(playedRows(["", "--- -- E61"])).toEqual([0, 1, ...from(0)]);
    });

    test("every channel counts its own", () => {
        expect(
            playedRows([
                "--- -- E60 | --- -- 000",
                "--- -- 000 | --- -- E60",
                "--- -- 000 | --- -- E61",
                "--- -- E61"
            ])
        ).toEqual([0, 1, 2, 1, 2, 3, 0, 1, 2, 1, 2, 3, ...from(4)]);
    });
});

describe("pattern delay", () => {
    test("repeats the row without its notes", () => {
        const { first } = playModule(modFile([["C-2 01 EE2", "C-2 01"]]));
        expect(startsOf(first)).toEqual([0, 18]);
    });

    // The source of ProTracker 2.1A: only the first tick of the first time is left out
    test("goes on with slides, also on the first tick of a repeat", () => {
        const { first } = playModule(
            modFile([["C-2 01 C28", "--- -- A01 | --- -- EE1"]])
        );
        expect(volumesOf(first, 6, 18)).toEqual([
            40, 39, 38, 37, 36, 35, 34, 33, 32, 31, 30, 29
        ]);
    });

    test("uses the last one of a row", () => {
        const { first } = playModule(
            modFile([["C-2 01 EE4 | --- -- EE1", "C-2 01"]])
        );
        expect(startsOf(first)).toEqual([0, 12]);
    });
});

describe("the end of the song", () => {
    test("is after the last pattern", () => {
        const { midi, first } = playModule(modFile([["C-2 01"], []]));
        expect(first.length).toBe(2 * 64 * 6);
        expect(markersOf(midi)).toEqual([
            [0, "Pattern 0"],
            [384, "Pattern 1"]
        ]);
    });

    test("can be a loop back to the restart position", () => {
        const { midi } = playModule(
            modFile([["C-2 01"], ["C-2 01"]], { orders: [0, 1, 0], restart: 1 })
        );
        expect(markersOf(midi)).toEqual([
            [0, "Pattern 0"],
            [384, "Pattern 1"],
            [384, "loopStart"],
            [768, "Pattern 0"],
            [1152, "loopEnd"]
        ]);
    });

    test("can be a loop to the middle of a pattern", () => {
        const { midi } = playModule(
            modFile([["", "", "C-2 01"], ["--- -- B00 | --- -- D02"]])
        );
        expect(markersOf(midi)).toEqual([
            [0, "Pattern 0"],
            [12, "loopStart"],
            [384, "Pattern 1"],
            [390, "loopEnd"]
        ]);
    });

    // Some songs only stop this way
    test("is no loop when nothing plays in it", () => {
        const { midi } = playModule(modFile([["C-2 01"], ["--- -- B01"]]));
        expect(markersOf(midi).map(([, text]) => text)).toEqual([
            "Pattern 0",
            "Pattern 1"
        ]);
    });

    test("F00 stops the song", () => {
        const { first } = playModule(modFile([["C-2 01", "--- -- F00"]]));
        expect(first.length).toBe(6);
    });
});
