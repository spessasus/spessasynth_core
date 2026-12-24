// RMIDI files with odd chunk layouts: zeros after the chunks, a 64-bit bank and an INFO size past the end
import { describe, expect, test } from "vitest";
import { BasicMIDI, SpessaLog } from "../../src";
import { computingTime } from "../utils/computing_time";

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

function rmid(...parts: number[][]) {
    const body = [...text("RMID"), ...chunk("data", smf), ...parts.flat()];
    return new Uint8Array([...text("RIFF"), ...le(body.length, 4), ...body]);
}

function load(file: Uint8Array) {
    return BasicMIDI.fromArrayBuffer(file.buffer as ArrayBuffer, "test.rmi");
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
