// RMIDI files with odd chunk layouts: zeros after the chunks, a 64-bit bank and an INFO size past the end
import { BasicMIDI, SpessaLog } from "../../src";
import { check, finish } from "../synth/sfe/sfe_test_utils";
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

// Some files have zeros after the last chunk, or between chunks
for (const zeros of [1, 2, 3, 8, 10]) {
    let mid: BasicMIDI | undefined;
    try {
        mid = load(rmid(bank, new Array<number>(zeros).fill(0)));
    } catch (error) {
        console.error(error);
    }
    check(
        mid?.embeddedSoundBank?.byteLength === bank.length,
        `${zeros} zero bytes after the bank`
    );
}
for (const zeros of [2, 6, 10]) {
    let mid: BasicMIDI | undefined;
    try {
        mid = load(rmid(bank, new Array<number>(zeros).fill(0), info));
    } catch (error) {
        console.error(error);
    }
    check(
        mid?.embeddedSoundBank?.byteLength === bank.length &&
            name(mid) === "Song",
        `${zeros} zero bytes between the bank and the INFO list`
    );
}

// An SFe bank written with 64-bit sizes (RIFS) has a 12-byte header
const sfeBody = [...text("SFe4"), 1, 2, 3, 4, 5];
const bigBank = [
    ...text("RIFS"),
    ...le(sfeBody.length, 8),
    ...sfeBody,
    ...(sfeBody.length % 2 ? [0] : [])
];
{
    let mid: BasicMIDI | undefined;
    try {
        mid = load(rmid(bigBank, info));
    } catch (error) {
        console.error(error);
    }
    const embedded = mid?.embeddedSoundBank
        ? new Uint8Array(mid.embeddedSoundBank)
        : undefined;
    check(
        embedded?.length === 12 + sfeBody.length &&
            embedded.every((b, i) => b === bigBank[i]),
        "a RIFS bank is embedded whole"
    );
    check(
        mid !== undefined && name(mid) === "Song",
        "the INFO list after a RIFS bank is read"
    );
}

// An unknown chunk with 64-bit sizes is kept with them, so the file can be written and read back
{
    const unknownBody = [...text("ABCD"), 1, 2, 3];
    const unknown = [
        ...text("RIFS"),
        ...le(unknownBody.length, 8),
        ...unknownBody,
        0
    ];
    let error = "";
    let again: BasicMIDI | undefined;
    try {
        const written = load(rmid(unknown, info)).writeRMIDI(
            new ArrayBuffer(0)
        );
        again = load(new Uint8Array(written));
    } catch (error_) {
        error = String(error_);
    }
    const kept = again?.rmidiExtraChunks.file[0];
    check(
        again !== undefined &&
            name(again) === "Song" &&
            kept?.length === unknown.length &&
            kept.every((b, i) => b === unknown[i]),
        `an unknown RIFS chunk is written back with 64-bit sizes (${error || kept?.length})`
    );
}

// A cut off RIFS header at the end is not a chunk
{
    const cut = [...text("RIFS"), 4, 0, 0, 0, 0, 0];
    let error = "";
    let mid: BasicMIDI | undefined;
    try {
        mid = load(rmid(info, cut));
    } catch (error_) {
        error = String(error_);
    }
    check(
        mid !== undefined &&
            name(mid) === "Song" &&
            mid.rmidiExtraChunks.file.length === 0,
        `a cut off RIFS header at the end is skipped (${error || mid?.rmidiExtraChunks.file.length})`
    );
}

// An INFO list that claims to be much larger than the file
{
    const broken = chunk(
        "LIST",
        [...text("INFO"), ...chunk("INAM", text("Song\0"))],
        0x7f_ff_ff_f0
    );
    let mid: BasicMIDI | undefined;
    const time = computingTime(() => {
        try {
            mid = load(rmid(broken));
        } catch (error) {
            console.error(error);
        }
    });
    check(
        mid !== undefined && name(mid) === "Song" && time < 1000,
        `an INFO size past the end of the file loads in ${time.toFixed(0)} ms`
    );
}

finish("rmidi_chunks_test");
