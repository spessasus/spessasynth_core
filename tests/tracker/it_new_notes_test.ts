// Assertion tests for what a new note does to the one before it in Impulse Tracker modules with instruments.
// The expected values follow ITTECH.TXT and the manual of Impulse Tracker 2.14.
import { describe, expect, test } from "vitest";
import { itFile } from "../utils/tracker_files/it_file";
import { playModule } from "../utils/tracker_files/play_module";

type Options = NonNullable<Parameters<typeof itFile>[1]>;
type Instrument = NonNullable<Options["instruments"]>[number];

/**
 * The samples that play at a tick, and how loud they are next to a full note. The older note comes first.
 */
function voicesAt(
    tick: number,
    rows: string[],
    instrument: Instrument,
    options?: Options
) {
    const { channels } = playModule(
        itFile([rows], {
            instruments: [{ fadeout: 128, ...instrument }, {}],
            // The first one shows if it had a note off
            samples: [{ length: 128, sustainLoop: [0, 64] }, {}],
            ...options
        })
    );
    const full = channels[0][0]!.level;
    return channels
        .flatMap((channel) => channel[tick] ?? [])
        .map(({ sample, level }) => [
            sample,
            // In steps of the fadeout
            Math.round((level / full) * 8) / 8
        ]);
}

// Three ticks into the second note
const actions = [
    ["cut", []],
    ["continue", [["Sample 1", 1]]],
    ["note off", [["Sample 1 (release)", 0.625]]],
    ["fade", [["Sample 1", 0.625]]]
] as const;

describe.each(actions.map(([name, voices], i) => [name, i, voices] as const))(
    "%s",
    (_, action, voices) => {
        const expected = [...voices, ["Sample 2", 1]];

        test("as the new note action of the instrument", () => {
            expect(
                voicesAt(8, ["C-5 01", "C-5 02"], { newNoteAction: action })
            ).toEqual(expected);
        });

        test("as S73 to S76, for this note only", () => {
            expect(
                voicesAt(8, [`C-5 01 ... S7${action + 3}`, "C-5 02"], {
                    // Something else
                    newNoteAction: (action + 1) % 4
                })
            ).toEqual(expected);
        });
    }
);

test("without instruments, a note always ends the one before", () => {
    expect(voicesAt(8, ["C-5 01", "C-5 02"], {}, { instruments: [] })).toEqual([
        ["Sample 2", 1]
    ]);
});

test.each([
    ["S70 ends", 0, []],
    ["S71 gives a note off to", 1, [["Sample 1 (release)", 0.625]]],
    ["S72 fades out", 2, [["Sample 1", 0.625]]]
])("%s the notes in the background", (_, value, voices) => {
    expect(
        voicesAt(14, ["C-5 01", "C-5 02", `... .. ... S7${value}`], {
            newNoteAction: 1
        })
    ).toEqual([...voices, ["Sample 2", 1]]);
});

describe("the duplicate check", () => {
    const count = (second: string, instrument: Instrument) =>
        voicesAt(8, ["C-5 01", second], { newNoteAction: 1, ...instrument })
            .length;
    // The octave below has the same sample, D-5 has another one
    const keys = (key: number): [number, number] => [key, key === 62 ? 2 : 1];

    test.each([
        ["nothing", 0, [2, 2, 2, 2]],
        ["the note", 1, [1, 2, 2, 2]],
        ["the sample", 2, [1, 1, 2, 2]],
        ["the instrument", 3, [1, 1, 1, 2]]
    ])("can look at %s", (_, duplicateCheck, counts) => {
        expect(
            ["C-5 01", "C-4 01", "D-5 01", "C-5 02"].map((second) =>
                count(second, { duplicateCheck, keys })
            )
        ).toEqual(counts);
    });

    test.each([
        ["note off", 1, ["Sample 1 (release)", 0.625]],
        ["fade", 2, ["Sample 1", 0.625]]
    ])("can lead to a %s", (_, duplicateAction, voice) => {
        expect(
            voicesAt(8, ["C-5 01", "C-5 01"], {
                newNoteAction: 1,
                duplicateCheck: 3,
                duplicateAction
            })
        ).toContainEqual(voice);
    });
});

test("more than 256 notes at once stop the quietest one", () => {
    const notes = new Array<string>(64).fill("C-5 01");
    const { channels } = playModule(
        itFile([["C-5 01 ... A01", "C-5 01 v10", ...notes.slice(2)], notes], {
            instruments: [{ newNoteAction: 1 }],
            orders: [0, 1, 1, 1, 1]
        })
    );
    const volumesAt = (tick: number) =>
        channels.flatMap((channel) => channel[tick]?.volume ?? []);
    expect(volumesAt(255)).toHaveLength(256);
    expect(volumesAt(255)).toContain(10);
    expect(volumesAt(256)).toEqual(new Array<number>(256).fill(64));
});

test("a note at volume 0 does not go to the background", () => {
    expect(
        voicesAt(8, ["C-5 01", "... .. v00", "C-5 02"], { newNoteAction: 1 })
            .length
    ).toBe(1);
    expect(
        voicesAt(14, ["C-5 01", "... .. v00", "C-5 02"], { newNoteAction: 1 })
    ).toEqual([["Sample 2", 1]]);
});
