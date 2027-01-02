// RMIDI files with odd chunk layouts: zeros after the chunks, a 64-bit bank and an INFO size past the end,
// And the bank offset of files with a DLS bank
import { describe, expect, test } from "vitest";
import {
    type BasicMIDI,
    MIDIControllers,
    MIDIMessage,
    SongLoader,
    SpessaLog
} from "../../src";
import { computingTime } from "../utils/computing_time";
import { addNote, midiFile } from "../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const text = (s: string) => [...s].map((c) => c.charCodeAt(0));

function le(value: number, bytes: number) {
    const out = new Array<number>();
    for (let i = 0; i < bytes; i++)
        out.push(Math.floor(value / 256 ** i) % 256);
    return out;
}

function chunk(id: string, data: number[], size = data.length) {
    return [
        ...text(id),
        ...le(size, 4),
        ...data,
        ...(data.length % 2 ? [0] : [])
    ];
}

// One note, so the song has something to play. MIDI chunk sizes are big-endian
const track = [0, 0x90, 60, 100, 96, 0x80, 60, 0, 0, 0xff, 0x2f, 0];
const smf = [
    ...text("MThd"),
    0,
    0,
    0,
    6,
    0,
    0,
    0,
    1,
    0,
    96,
    ...text("MTrk"),
    0,
    0,
    0,
    track.length,
    ...track
];

function rmidOf(song: number[], ...parts: number[][]) {
    const body = [...text("RMID"), ...chunk("data", song), ...parts.flat()];
    return new Uint8Array([...text("RIFF"), ...le(body.length, 4), ...body]);
}
const rmid = (...parts: number[][]) => rmidOf(smf, ...parts);

function load(file: Uint8Array) {
    return SongLoader.fromArrayBuffer(file.buffer as ArrayBuffer, "test.rmi");
}

function name(mid: BasicMIDI) {
    const data = mid.rmidiInfo.name;
    return data ? String.fromCharCode(...data).replace(/\0+$/, "") : undefined;
}

const bank = chunk("RIFF", [...text("DLS "), ...chunk("colh", le(0, 4))]);
const info = chunk("LIST", [...text("INFO"), ...chunk("INAM", text("Song\0"))]);

describe("zeros after the last chunk or between chunks are skipped", () => {
    for (const zeros of [1, 2, 3, 8, 10]) {
        test(`${zeros} after the bank`, () => {
            const mid = load(rmid(bank, new Array<number>(zeros).fill(0)));
            expect(mid.embeddedSoundBank?.byteLength).toBe(bank.length);
        });
    }

    for (const zeros of [2, 6, 10]) {
        test(`${zeros} between the bank and the INFO list`, () => {
            const mid = load(
                rmid(bank, new Array<number>(zeros).fill(0), info)
            );
            expect(mid.embeddedSoundBank?.byteLength).toBe(bank.length);
            expect(name(mid)).toBe("Song");
        });
    }
});

// An SFe bank written with 64-bit sizes (RIFS) has a 12-byte header
test("a RIFS bank is embedded whole, and the INFO list after it is read", () => {
    const body = [...text("SFe4"), 1, 2, 3, 4, 5];
    const bigBank = [...text("RIFS"), ...le(body.length, 8), ...body, 0];
    const mid = load(rmid(bigBank, info));
    // Without the zero after a chunk with an odd size
    expect(mid.embeddedSoundBank).toEqual(
        new Uint8Array(bigBank.slice(0, 12 + body.length))
    );
    expect(name(mid)).toBe("Song");
});

test("an unknown chunk with 64-bit sizes is written back with them", () => {
    const body = [...text("ABCD"), 1, 2, 3];
    const unknown = [...text("RIFS"), ...le(body.length, 8), ...body, 0];
    const written = load(rmid(unknown, info)).writeRMIDI(new ArrayBuffer(0));
    const again = load(new Uint8Array(written));
    expect(name(again)).toBe("Song");
    expect(again.rmidiExtraChunks.file[0]).toEqual(new Uint8Array(unknown));
});

test("a cut off RIFS header at the end is not a chunk", () => {
    const mid = load(rmid(info, [...text("RIFS"), 4, 0, 0, 0, 0, 0]));
    expect(name(mid)).toBe("Song");
    expect(mid.rmidiExtraChunks.file).toHaveLength(0);
});

test("an INFO list that claims to be much larger than the file loads in under a second", () => {
    const broken = rmid(
        chunk(
            "LIST",
            [...text("INFO"), ...chunk("INAM", text("Song\0"))],
            0x7f_ff_ff_f0
        )
    );
    const time = computingTime(() => {
        expect(name(load(broken))).toBe("Song");
    });
    expect(time).toBeLessThan(1000);
});

// Without a DBNK chunk the song decides about it
describe("the bank offset of a DLS file", () => {
    const { bankSelect } = MIDIControllers;
    const dbnk = chunk("LIST", [...text("INFO"), ...chunk("DBNK", [0, 0])]);
    // One note after a bank select
    const songWith = (bankMSB: number) => {
        const midi = midiFile([0], (m) => {
            m.controllerChange(0, 1, 0, bankSelect, bankMSB);
            addNote(m, 0, 100, 1, 0);
        });
        return [...new Uint8Array(midi.writeMIDI())];
    };

    test.each([
        ["1 when the song selects bank 8", 8, [bank], 1],
        ["0 when it only selects bank 0", 0, [bank], 0],
        ["0 when it only selects the drum bank 127", 127, [bank], 0],
        ["the one of the DBNK chunk", 8, [bank, dbnk], 0]
    ])("is %s", (_, bankMSB, parts, expected) => {
        const midi = load(rmidOf(songWith(bankMSB), ...parts));
        expect(midi.bankOffset).toBe(expected);
        midi.flush();
        expect(midi.bankOffset).toBe(expected);
    });

    test("stays when an edit adds a bank select", () => {
        const midi = load(rmid(bank));
        midi.tracks[0].addEvents(0, [
            MIDIMessage.controllerChange(0, 0, bankSelect, 8)
        ]);
        midi.flush();
        expect(midi.bankOffset).toBe(0);
    });
});

test.each([
    ["the RMID header", [...text("RIFF"), ...le(4, 4), ...text("ABCD")]],
    ["the data chunk", chunk("RIFF", [...text("RMID"), ...chunk("fact", smf)])]
])("a file without %s closes no log group of the caller", (_, file) => {
    let open = 0;
    const functions = { ...SpessaLog.logFunctions };
    SpessaLog.logFunctions.group = () => open++;
    SpessaLog.logFunctions.groupCollapsed = () => open++;
    SpessaLog.logFunctions.groupEnd = () => open--;
    SpessaLog.groupEnabled = true;
    try {
        expect(() => load(new Uint8Array(file))).toThrow("Invalid RMIDI");
    } finally {
        SpessaLog.groupEnabled = false;
        Object.assign(SpessaLog.logFunctions, functions);
    }
    expect(open).toBe(0);
});
