// Assertion tests for reading and writing Standard MIDI Files, built from raw bytes (damaged files included).
import { describe, expect, test } from "vitest";
import {
    type BasicMIDI,
    IndexedByteArray,
    MIDIMessage,
    MIDIMessageTypes,
    type MIDITrack,
    SongLoader,
    SpessaLog
} from "../../src";
import { computingTime } from "../utils/computing_time";

SpessaLog.setLogLevel(false, false, false);

const u32 = (n: number) => [
    (n >>> 24) & 0xff,
    (n >> 16) & 0xff,
    (n >> 8) & 0xff,
    n & 0xff
];

// A chunk with a 4 letter type. A declared size overrides the real length (a truncated file)
const chunk = (type: string, body: number[], declared = body.length) => [
    ...[...type].map((c) => c.charCodeAt(0)),
    ...u32(declared),
    ...body
];
const mtrk = (body: number[], declared?: number) =>
    chunk("MTrk", body, declared);

// The header can promise more tracks than there are. 96 ticks per quarter note
const mthd = (tracks: number, format = 1) =>
    chunk("MThd", [0, format, 0, tracks, 0, 96]);

const read = (...chunks: number[][]) =>
    SongLoader.fromArrayBuffer(new Uint8Array(chunks.flat()).buffer);
const writeAndRead = (midi: BasicMIDI) =>
    SongLoader.fromArrayBuffer(midi.writeMIDI());

// The events of each track as "tick: status and data bytes in hex"
const tracksOf = (midi: BasicMIDI) =>
    midi.tracks.map((t) =>
        t.events.map((e) => {
            const bytes = [e.statusByte, ...e.data].map((b) =>
                b.toString(16).padStart(2, "0")
            );
            return `${e.ticks}: ${bytes.join(" ")}`;
        })
    );

const NOTE_ON = [0x00, 0x90, 0x3c, 0x64];
const NOTE_OFF = [0x60, 0x80, 0x3c, 0x40];
const END = [0x00, 0xff, 0x2f, 0x00];
// One note of 96 ticks
const NOTE = [...NOTE_ON, ...NOTE_OFF, ...END];
const NOTE_READ = ["0: 90 3c 64", "96: 80 3c 40", "96: 2f"];

describe("a cut off track", () => {
    // The chunk declares more bytes than the file has
    test("keeps the complete events and drops a SysEx cut in the middle", () => {
        const cutSysEx = [0x00, 0xf0, 0x81, 0x00, 0x41];
        const midi = read(
            mthd(1),
            mtrk([...NOTE_ON, ...NOTE_OFF, ...cutSysEx], 4000)
        );
        expect(tracksOf(midi)).toEqual([["0: 90 3c 64", "96: 80 3c 40"]]);
        // The writer adds the End of Track
        expect(tracksOf(writeAndRead(midi))).toEqual([NOTE_READ]);
    });

    test("loads without the tracks after it, a missing data byte of its last voice message is 0", () => {
        const midi = read(mthd(2), mtrk([...NOTE_ON, 0x60, 0x80, 0x3c], 40));
        expect(tracksOf(midi)).toEqual([["0: 90 3c 64", "96: 80 3c 00"]]);
    });

    for (const [name, end] of [
        ["a delta time", [0x60]],
        ["a SysEx status", [0x00, 0xf0]],
        // An empty tempo event would be infinite
        ["a meta type", [0x00, 0xff, 0x51]],
        ["half of a meta length", [0x00, 0xff, 0x51, 0x80]],
        // The type looks like a note on, so it must not be padded like one
        [
            "a damaged meta event with a length past the end",
            [0x00, 0xff, 0x90, 0x8f, 0xff, 0xff, 0x7f]
        ],
        // Padded with a 0 it would bend everything down
        ["half of a pitch bend", [0x60, 0xe0, 0x00]]
    ] as const) {
        test(`gets no event from ${name} at its end`, () => {
            const midi = read(mthd(1), mtrk([...NOTE_ON, ...end]));
            expect(tracksOf(midi)).toEqual([["0: 90 3c 64"]]);
            expect(midi.tempoChanges).toEqual([{ ticks: 0, tempo: 120 }]);
        });
    }

    test("drops a SysEx with a length past its end, the next track still loads", () => {
        const longSysEx = [0x00, 0xf0, 0xff, 0xff, 0xff, 0x7f, 0x41, 0x10];
        const midi = read(
            mthd(2),
            mtrk([...NOTE_ON, ...longSysEx]),
            mtrk(NOTE)
        );
        expect(tracksOf(midi)).toEqual([["0: 90 3c 64"], NOTE_READ]);
    });
});

describe("a damaged file", () => {
    test("throws when it ends right after its header", () => {
        expect(() => read(mthd(1))).toThrow("ends before its first track");
    });

    test("keeps its tracks with a few bytes after the last one", () => {
        // Shorter than a chunk header
        const junk = [0x4d, 0x54, 0x72];
        expect(tracksOf(read(mthd(2), mtrk(NOTE), junk))).toEqual([NOTE_READ]);
    });

    test("keeps its tracks with zeros instead of the promised ones", () => {
        const zeros = new Array<number>(16).fill(0);
        expect(tracksOf(read(mthd(3), mtrk(NOTE), zeros))).toEqual([NOTE_READ]);
    });

    // Some programs write a negative time as 32 bits
    test("can go back in a track, the events are read in the order of their time", () => {
        const midi = read(
            mthd(1),
            mtrk([
                ...NOTE_ON,
                ...NOTE_OFF,
                // -32 ticks
                0x8f,
                0xff,
                0xff,
                0xff,
                0x60,
                0xb0,
                0x07,
                0x50
            ])
        );
        expect(tracksOf(midi)).toEqual([
            ["0: 90 3c 64", "64: b0 07 50", "96: 80 3c 40"]
        ]);
    });

    test("can't go back before its start", () => {
        const midi = read(
            mthd(1),
            mtrk([0x8f, 0xff, 0xff, 0xff, 0x60, 0xb0, 0x07, 0x50, ...NOTE])
        );
        expect(tracksOf(midi)).toEqual([["0: b0 07 50", ...NOTE_READ]]);
    });

    test("can have a delta time longer than 4 bytes, the events after it stay intact", () => {
        const midi = read(
            mthd(1),
            mtrk([
                ...NOTE_ON,
                0x81,
                0x80,
                0x80,
                0x80,
                0x00,
                0xff,
                0x51,
                0x03,
                0x07,
                0xa1,
                0x20,
                0x10,
                0x80,
                0x3c,
                0x40,
                ...END
            ])
        );
        expect(tracksOf(midi)).toEqual([
            [
                "0: 90 3c 64",
                `268435455: 51 07 a1 20`,
                `${0x0f_ff_ff_ff + 16}: 80 3c 40`,
                `${0x0f_ff_ff_ff + 16}: 2f`
            ]
        ]);
    });

    describe("with a data byte above 127", () => {
        for (const [name, message, expected] of [
            ["a controller", [0xb0, 0x07, 0x80], "b0 07 7f"],
            ["a pitch wheel", [0xe0, 0x1e, 0x81], "e0 1e 7f"],
            ["a channel pressure", [0xd0, 0xfd], "d0 7f"],
            ["a poly pressure", [0xa0, 0x3c, 0xff], "a0 3c 7f"],
            ["a velocity", [0x90, 0x3c, 0x80], "90 3c 7f"]
        ] satisfies [string, number[], string][]) {
            test(`plays ${name} at its maximum`, () => {
                const midi = read(
                    mthd(1),
                    mtrk([0x00, ...message, ...NOTE_OFF, ...END])
                );
                expect(tracksOf(midi)).toEqual([
                    [`0: ${expected}`, "96: 80 3c 40", "96: 2f"]
                ]);
            });
        }

        // The highest one would be another key, controller or preset
        for (const [name, message] of [
            ["key", [0x90, 0xb7, 0x64]],
            ["controller", [0xb0, 0xf9, 0x0c]],
            ["program", [0xc0, 0xff]],
            ["bank", [0xb0, 0x00, 0x80]],
            ["bank LSB", [0xb0, 0x20, 0xff]]
        ] satisfies [string, number[]][]) {
            test(`loses a message with that ${name}`, () => {
                const midi = read(
                    mthd(1),
                    mtrk([...NOTE_ON, 0x20, ...message, 0x40, 0x80, 0x3c, 0x40])
                );
                expect(tracksOf(midi)).toEqual([NOTE_READ.slice(0, 2)]);
            });
        }
    });

    test("throws when the damage leaves it without a note", () => {
        const name = [0x00, 0xff, 0x03, 0x01, 0x41];
        expect(() => read(mthd(1), mtrk([...name, 0x00, 0x3c, 0x64]))).toThrow(
            "no running byte"
        );
    });

    test("loses the rest of a track after a data byte with no running status, the other tracks load", () => {
        const name = [0x00, 0xff, 0x03, 0x01, 0x41];
        const midi = read(
            mthd(3),
            mtrk(NOTE),
            mtrk([...name, 0x00, 0x3c, 0x64, ...END]),
            mtrk(NOTE)
        );
        expect(tracksOf(midi)).toEqual([NOTE_READ, ["0: 03 41"], NOTE_READ]);
    });

    // It would look like a voice message
    test("loses a meta event with a type of 0x80 or higher", () => {
        const meta = [0x00, 0xff, 0x90, 0x01, 0x3c];
        const midi = read(
            mthd(1),
            mtrk([...NOTE_ON, ...meta, ...NOTE_OFF, ...END])
        );
        expect(tracksOf(midi)).toEqual([NOTE_READ]);
        expect(tracksOf(writeAndRead(midi))).toEqual([NOTE_READ]);
    });

    test("can have a stray system common byte, which takes no data", () => {
        const midi = read(
            mthd(1),
            mtrk([...NOTE_ON, 0x10, 0xf3, 0x00, 0x80, 0x3c, 0x40, ...END])
        );
        expect(tracksOf(midi)).toEqual([
            ["0: 90 3c 64", "16: f3", "16: 80 3c 40", "16: 2f"]
        ]);
    });

    test("can have a track header with the wrong letter case", () => {
        const midi = read(mthd(2), chunk("MTrK", NOTE), mtrk(NOTE));
        expect(tracksOf(midi)).toEqual([NOTE_READ, NOTE_READ]);
    });
});

// The spec says to honor a longer header length (future parameters)
test("a header longer than 6 bytes is read, its extra bytes are skipped", () => {
    const header = chunk("MThd", [0, 1, 0, 1, 0, 96, 0x12, 0x34]);
    const midi = read(header, mtrk(NOTE));
    expect(midi.timeDivision).toBe(96);
    expect(tracksOf(midi)).toEqual([NOTE_READ]);
});

test("an unknown chunk between tracks is skipped and doesn't count as a track", () => {
    const unknown = chunk("XFIH", [1, 2, 3, 4, 5]);
    const midi = read(mthd(2), mtrk(NOTE), unknown, mtrk(NOTE));
    expect(tracksOf(midi)).toEqual([NOTE_READ, NOTE_READ]);
});

describe("after an early End of Track", () => {
    test("zeros are not read as running status events", () => {
        const midi = read(mthd(1), mtrk([...NOTE, 0, 0, 0, 0]));
        expect(tracksOf(midi)).toEqual([NOTE_READ]);
    });

    test("real events are kept", () => {
        const midi = read(
            mthd(1),
            mtrk([...NOTE_ON, ...END, ...NOTE_OFF, ...END])
        );
        expect(tracksOf(midi)).toEqual([NOTE_READ]);
    });
});

describe("a written file", () => {
    test("keeps the tick of its End of Track, so the silence after the last note stays", () => {
        const midi = read(
            mthd(1),
            mtrk([...NOTE_ON, ...NOTE_OFF, 0x83, 0x00, 0xff, 0x2f, 0x00])
        );
        const back = writeAndRead(midi);
        expect(tracksOf(back)).toEqual([
            ["0: 90 3c 64", "96: 80 3c 40", `${96 + 384}: 2f`]
        ]);
        expect(back.duration).toBe(midi.duration);
    });

    test("has the same bytes when it is read and written again, also for a track without End of Track", () => {
        const midi = read(
            mthd(2),
            mtrk([...NOTE_ON, ...NOTE_OFF]),
            mtrk([
                0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x81, 0x00, 0xff,
                0x2f, 0x00
            ])
        );
        const written = midi.writeMIDI();
        expect(SongLoader.fromArrayBuffer(written).writeMIDI()).toEqual(
            written
        );
    });

    // Running status would leave out the status byte, and the reader would take the data byte for one
    test("stays readable after a data byte of 0x80 or higher", () => {
        const midi = read(mthd(1), mtrk(NOTE));
        midi.tracks[0].addEvents(1, [
            new MIDIMessage(
                48,
                MIDIMessageTypes.noteOn,
                new IndexedByteArray([0xb7, 0x00])
            )
        ]);
        expect(tracksOf(writeAndRead(midi))).toEqual([NOTE_READ]);
    });

    // They always get their status byte, running status doesn't cover them
    test("keeps two realtime messages in a row", () => {
        const midi = read(
            mthd(1),
            mtrk([
                ...NOTE_ON,
                0x10,
                0xf8,
                0x10,
                0xf8,
                0x10,
                0x80,
                0x3c,
                0x40,
                ...END
            ])
        );
        expect(tracksOf(writeAndRead(midi))).toEqual([
            ["0: 90 3c 64", "16: f8", "32: f8", "48: 80 3c 40", "48: 2f"]
        ]);
    });

    // The reader takes no data after one
    test("has a system common message without its data", () => {
        const midi = read(mthd(1), mtrk(NOTE));
        midi.tracks[0].addEvents(1, [
            new MIDIMessage(5, 0xf2, new IndexedByteArray([0x10, 0x20]))
        ]);
        midi.flush();
        expect(tracksOf(writeAndRead(midi))).toEqual([
            ["0: 90 3c 64", "5: f2", "96: 80 3c 40", "96: 2f"]
        ]);
    });

    // A sample dump can be that big, it must not overflow the stack
    test("can hold a 1 MB SysEx", () => {
        const length = 1_000_000;
        const midi = read(mthd(1), mtrk(NOTE));
        const data = new Uint8Array(length).fill(0x10);
        midi.tracks[0].addEvents(0, [
            new MIDIMessage(0, 0xf0, new IndexedByteArray(data))
        ]);
        midi.flush();
        expect(writeAndRead(midi).tracks[0].events[0].data).toHaveLength(
            length
        );
    });
});

describe("format 2 tracks", () => {
    // The first tick of a track is the last one of the track before it
    test("play one after another and keep every tick in a written file", () => {
        const midi = read(mthd(3, 2), mtrk(NOTE), mtrk(NOTE), mtrk(NOTE));
        const back = writeAndRead(midi);
        expect(tracksOf(back)).toEqual([
            NOTE_READ,
            ["96: 90 3c 64", "192: 80 3c 40", "192: 2f"],
            ["192: 90 3c 64", "288: 80 3c 40", "288: 2f"]
        ]);
        expect(back.duration).toBe(1.5);
    });

    test("start after the one before an empty track", () => {
        const midi = read(mthd(3, 2), mtrk(NOTE), mtrk([]), mtrk(NOTE));
        const last = ["96: 90 3c 64", "192: 80 3c 40", "192: 2f"];
        expect(tracksOf(midi)).toEqual([NOTE_READ, [], last]);
        expect(tracksOf(writeAndRead(midi))).toEqual([
            NOTE_READ,
            ["96: 2f"],
            last
        ]);
    });

    test("start after the latest event of a track that goes back in time", () => {
        // A controller 32 ticks before the end of the note
        const back = [0x8f, 0xff, 0xff, 0xff, 0x60, 0xb0, 0x07, 0x40];
        const midi = read(
            mthd(2, 2),
            mtrk([...NOTE.slice(0, 8), ...back]),
            mtrk(NOTE)
        );
        expect(tracksOf(midi)[1][0]).toBe("96: 90 3c 64");
    });

    describe("after an edit made the first one 50 ticks longer", () => {
        const edited = (...others: number[][]) => {
            const midi = read(
                mthd(others.length + 1, 2),
                mtrk(NOTE),
                ...others.map((body) => mtrk(body))
            );
            midi.tracks[0].events.at(-1)!.ticks += 50;
            midi.flush();
            return tracksOf(writeAndRead(midi));
        };
        const moved = ["146: 90 3c 64", "242: 80 3c 40", "242: 2f"];

        test("the second one moves later as a whole", () => {
            expect(edited(NOTE)[1]).toEqual(moved);
        });

        test("the third one keeps its silence at the start", () => {
            const late = [0x32, ...NOTE.slice(1)];
            expect(edited(NOTE, late).slice(1)).toEqual([
                moved,
                ["292: 90 3c 64", "388: 80 3c 40", "388: 2f"]
            ]);
        });
    });
});

// The writer splits it with empty text events
test("a gap longer than the 4 byte delta maximum keeps its exact timing, also before the next format 2 track", () => {
    const gap = 0x0f_ff_ff_ff + 500;
    const midi = read(mthd(2, 2), mtrk(NOTE), mtrk(NOTE));
    // Track 0 ends after the gap, track 1 follows it
    const [first, second] = midi.tracks;
    first.events.at(-1)!.ticks = gap;
    for (const e of second.events) e.ticks += gap - 96;
    midi.flush();
    const back = writeAndRead(midi);
    expect(tracksOf(back)).toEqual([
        [
            "0: 90 3c 64",
            "96: 80 3c 40",
            `${96 + 0x0f_ff_ff_ff}: 01`,
            `${gap}: 2f`
        ],
        [`${gap}: 90 3c 64`, `${gap + 96}: 80 3c 40`, `${gap + 96}: 2f`]
    ]);
    expect(writeAndRead(back).writeMIDI()).toEqual(back.writeMIDI());
});

// Instead of hanging the writer or becoming a delta of 0
describe("a tick the file can't hold throws quickly on write", () => {
    const throwsAt = (tick: number, error: string) => {
        const midi = read(mthd(1), mtrk(NOTE));
        midi.tracks[0].events.at(-1)!.ticks = tick;
        const time = computingTime(() => {
            expect(() => midi.writeMIDI()).toThrow(error);
        });
        expect(time).toBeLessThan(1000);
    };

    test("infinite", () => {
        throwsAt(Infinity, "Can not write an event at tick Infinity");
    });

    test("NaN", () => {
        throwsAt(NaN, "Can not write an event at tick NaN");
    });

    test("a gap too big for a track", () => {
        throwsAt(1e19, "Track 1 is too long for a MIDI file");
    });
});

// The header stores both in 16 bits
test("too many tracks or a too big time division throws on write instead of wrapping", () => {
    const midi = read(mthd(1), mtrk(NOTE));
    midi.timeDivision = 65_536;
    expect(() => midi.writeMIDI()).toThrow("got 1 and 65536");
    midi.timeDivision = 96;
    midi.tracks = new Array<MIDITrack>(65_536).fill(midi.tracks[0]);
    expect(() => midi.writeMIDI()).toThrow("got 65536 and 96");
});
