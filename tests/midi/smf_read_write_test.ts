// Assertion tests for reading and writing Standard MIDI Files, built from raw bytes (damaged files included).
// Usage: npx tsx tests/midi/smf_read_write_test.ts
import { BasicMIDI, IndexedByteArray, MIDIMessage, SpessaLog } from "../../src";

SpessaLog.setLogLevel(false, false, false);

let failed = 0;
function check(name: string, condition: boolean, detail = "") {
    if (condition) {
        console.info(`ok   ${name}`);
    } else {
        failed++;
        console.error(`FAIL ${name} ${detail}`);
    }
}

const u32 = (n: number) => [
    (n >>> 24) & 0xff,
    (n >> 16) & 0xff,
    (n >> 8) & 0xff,
    n & 0xff
];

// A file from track bodies. A declared size overrides the real length (a truncated file),
// And the header can promise more tracks than there are. 96 ticks per quarter note
function smf(
    tracks: { body: number[]; declared?: number }[],
    trackCount = tracks.length,
    format = 1
) {
    const bytes = [
        0x4d,
        0x54,
        0x68,
        0x64,
        ...u32(6),
        0,
        format,
        0,
        trackCount,
        0,
        96
    ];
    for (const t of tracks) {
        bytes.push(0x4d, 0x54, 0x72, 0x6b, ...u32(t.declared ?? t.body.length));
        // A loop, a big body would overflow push's arguments
        for (const b of t.body) bytes.push(b);
    }
    return BasicMIDI.fromArrayBuffer(new Uint8Array(bytes).buffer);
}

// Every event except End of Track (the writer adds one to a track without it)
const events = (midi: BasicMIDI) =>
    midi.tracks.flatMap((t) => t.events).filter((e) => e.statusByte !== 0x2f);
const describe = (e: MIDIMessage) =>
    `${e.ticks}:${e.statusByte}:${[...e.data].join(",")}`;
const valid = (midi: BasicMIDI) =>
    midi.tracks.every((t) =>
        t.events.every(
            (e, i) =>
                e.statusByte !== undefined &&
                e.ticks >= 0 &&
                (i === 0 || e.ticks >= t.events[i - 1].ticks)
        )
    );

const END = [0x00, 0xff, 0x2f, 0x00];

// A truncated track: the chunk declares more bytes than the file has, and the last event is cut in the middle
{
    const body = [
        0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, 0x00, 0xf0, 0x81, 0x00,
        0x41
    ];
    const midi = smf([{ body, declared: 4000 }]);
    const evs = events(midi);
    check(
        "a truncated track keeps the complete events and drops the cut one",
        valid(midi) && evs.length === 2 && evs.every((e) => e.data.length <= 2),
        evs.map((e) => describe(e)).join(" ")
    );
    check(
        "a truncated track writes and reads back the same events",
        events(BasicMIDI.fromArrayBuffer(midi.writeMIDI()))
            .map((e) => describe(e))
            .join(" ") === evs.map((e) => describe(e)).join(" ")
    );
}

// A file cut inside its first track keeps that track instead of failing on the missing second one
{
    const body = [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c];
    const midi = smf([{ body, declared: 40 }], 2);
    const evs = events(midi);
    check(
        "a file cut before its last track loads the tracks it has",
        valid(midi) && midi.tracks.length === 1 && evs.length === 2,
        evs.map((e) => describe(e)).join(" ")
    );
    check(
        "a cut voice message is kept with its missing data byte as 0",
        evs[1]?.statusByte === 0x80 &&
            evs[1].data[0] === 0x3c &&
            evs[1].data[1] === 0
    );
}

// A track cut after a meta type, inside a length or after a SysEx status adds no empty event (an empty tempo would be infinite)
{
    const cutLength = smf([
        { body: [0x00, 0x90, 0x3c, 0x64, 0x00, 0xff, 0x51, 0x80] }
    ]);
    check(
        "a track cut inside a meta length drops the event",
        events(cutLength).length === 1 &&
            cutLength.tempoChanges.every((t) => Number.isFinite(t.tempo))
    );
    // A damaged meta type that looks like a note on, with a length past the end
    const fakeVoice = smf([
        {
            body: [
                0x00, 0x90, 0x3c, 0x64, 0x00, 0xff, 0x90, 0x8f, 0xff, 0xff, 0x7f
            ]
        }
    ]);
    check(
        "a cut meta event with a voice-like type is dropped, not padded",
        events(fakeVoice).length === 1
    );
    // A cut pitch bend would bend everything down
    const bend = smf([{ body: [0x00, 0x90, 0x3c, 0x64, 0x60, 0xe0, 0x00] }]);
    check("a cut pitch bend is dropped", events(bend).length === 1);
    // Junk after the last track, shorter than a chunk header
    // The declared size leaves the last 3 bytes (a cut "MTr") outside the chunk
    const junk = smf(
        [
            {
                body: [0x00, 0x90, 0x3c, 0x64, ...END, 0x4d, 0x54, 0x72],
                declared: 8
            }
        ],
        2
    );
    check(
        "a few bytes after the last track don't fail the file",
        junk.tracks.length === 1
    );
    let threw = false;
    try {
        smf([], 1);
    } catch {
        threw = true;
    }
    check("a file that ends right after its header throws", threw);

    const tempo = smf([{ body: [0x00, 0x90, 0x3c, 0x64, 0x00, 0xff, 0x51] }]);
    const sysex = smf([{ body: [0x00, 0x90, 0x3c, 0x64, 0x00, 0xf0] }]);
    check(
        "a track cut inside a meta or SysEx event header drops it",
        events(tempo).length === 1 && events(sysex).length === 1,
        [...events(tempo), ...events(sysex)].map((e) => describe(e)).join(" ")
    );
}

// A track that ends right after a delta time has no event without a status byte
{
    const midi = smf([{ body: [0x00, 0x90, 0x3c, 0x64, 0x60] }]);
    check(
        "a track ending after a delta time adds no event",
        valid(midi) && events(midi).length === 1
    );
}

// A delta time longer than 4 bytes (a damaged file) doesn't make ticks negative or desync the reader
{
    const body = [
        0x00,
        0x90,
        0x3c,
        0x64,
        0x8f,
        0xff,
        0xff,
        0xff,
        0x7f,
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
    ];
    const midi = smf([{ body }]);
    const evs = events(midi);
    check(
        "a 5 byte delta time keeps ticks positive and the following events intact",
        valid(midi) &&
            evs.length === 3 &&
            evs[1].statusByte === 0x51 &&
            evs[2].statusByte === 0x80 &&
            evs[1].ticks === 0x0f_ff_ff_ff,
        evs.map((e) => describe(e)).join(" ")
    );
}

// A SysEx length past the end of the track is dropped instead of reading the next track's bytes
{
    const body = [
        0x00, 0x90, 0x3c, 0x64, 0x00, 0xf0, 0xff, 0xff, 0xff, 0x7f, 0x41, 0x10
    ];
    const midi = smf([{ body }, { body: [0x00, 0x91, 0x3c, 0x64, ...END] }]);
    check(
        "a SysEx longer than its track is dropped and the next track still parses",
        valid(midi) &&
            midi.tracks[0].events.length === 1 &&
            (midi.tracks[1].events[0]?.statusByte as number) === 0x91,
        events(midi)
            .map((e) => describe(e))
            .join(" ")
    );
}

// Writing

const reparse = (midi: BasicMIDI) =>
    BasicMIDI.fromArrayBuffer(midi.writeMIDI());
const allEvents = (midi: BasicMIDI) =>
    midi.tracks
        .map((t) => t.events.map((e) => describe(e)).join(" "))
        .join(" | ");

// End of Track keeps its tick, the silence after the last note is part of the song
{
    const midi = smf([
        {
            body: [
                0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, 0x83, 0x00,
                0xff, 0x2f, 0x00
            ]
        }
    ]);
    const back = reparse(midi);
    const end = back.tracks[0].events.at(-1);
    check(
        "End of Track keeps its tick through a write",
        end?.statusByte === 0x2f &&
            end.ticks === 96 + 384 &&
            back.duration === midi.duration,
        allEvents(back)
    );
}

// Writing, reading and writing again gives the same bytes, also for a track without End of Track
{
    const midi = smf([
        { body: [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40] },
        {
            body: [
                0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20, 0x81, 0x00, 0xff,
                0x2f, 0x00
            ]
        }
    ]);
    const first = new Uint8Array(midi.writeMIDI());
    const second = new Uint8Array(
        BasicMIDI.fromArrayBuffer(first.buffer).writeMIDI()
    );
    check(
        "a second write gives the same bytes",
        first.length === second.length && first.every((b, i) => b === second[i])
    );
}

// A data byte of 0x80 or higher (a broken value in the file) keeps its message through a write.
// Running status would leave out the status byte and the reader would take the data byte for one
{
    const body = [
        0x00,
        0x91,
        0x37,
        0x6e,
        0x30,
        0x91,
        0xb7,
        0x00,
        0x00,
        0x91,
        0x37,
        0x6e,
        0x30,
        0x81,
        0x37,
        0x40,
        ...END
    ];
    const midi = smf([{ body }]);
    const back = reparse(midi);
    check(
        "a data byte of 0x80 or higher survives a write with running status",
        allEvents(back) === allEvents(midi),
        `${allEvents(midi)} -> ${allEvents(back)}`
    );
}

// Format 2 tracks play one after another, writing and reading the file keeps every tick
{
    const track = {
        body: [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, ...END]
    };
    const midi = smf([track, track, track], 3, 2);
    const back = reparse(midi);
    check(
        "a format 2 file read back keeps every tick and the duration",
        allEvents(back) === allEvents(midi) && back.duration === midi.duration,
        `${allEvents(midi)} -> ${allEvents(back)}`
    );
}

// A big SysEx (a sample dump) doesn't overflow the stack on write
{
    const length = 1_000_000;
    const sysex = [
        0x00,
        0xf0,
        0xbd,
        0x84,
        0x40,
        ...new Array<number>(length - 1).fill(0x10),
        0xf7
    ];
    for (const b of END) sysex.push(b);
    const midi = smf([{ body: sysex }]);
    let written: BasicMIDI | undefined;
    try {
        written = reparse(midi);
    } catch {
        written = undefined;
    }
    check(
        "a 1 MB SysEx is written",
        written?.tracks[0].events[0]?.data.length === length
    );
}

// System realtime and common messages always get their status byte, running status doesn't cover them
{
    const body = [
        0x00,
        0x90,
        0x3c,
        0x64,
        0x10,
        0xf8,
        0x10,
        0xf8,
        0x10,
        0x80,
        0x3c,
        0x40,
        ...END
    ];
    const midi = smf([{ body }]);
    const back = reparse(midi);
    check(
        "two realtime messages in a row survive a write",
        allEvents(back) === allEvents(midi),
        `${allEvents(midi)} -> ${allEvents(back)}`
    );
}

// A meta event with a type of 0x80 or higher is damage and is skipped, it would look like a voice message
{
    const body = [
        0x00,
        0xff,
        0x90,
        0x01,
        0x3c,
        0x10,
        0x90,
        0x40,
        0x64,
        0x10,
        0x80,
        0x40,
        0x00,
        ...END
    ];
    const midi = smf([{ body }]);
    const voice = events(midi).filter((e) => e.statusByte >= 0x80);
    check(
        "a meta event with an invalid type is skipped and the events after it keep their timing",
        allEvents(midi) === allEvents(reparse(midi)) &&
            voice.length === 2 &&
            voice[0].ticks === 16 &&
            voice[1].ticks === 32,
        allEvents(midi)
    );
}

// A format 2 file with an empty track keeps the offset chain, the next track starts after the one before it
{
    const track = {
        body: [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, ...END]
    };
    const midi = smf([track, { body: [] }, track], 3, 2);
    const first = midi.tracks[2].events[0];
    check(
        "a format 2 track after an empty one starts where the last track ended",
        first?.ticks === 96 &&
            events(reparse(midi))
                .map((e) => describe(e))
                .join(" ") ===
                events(midi)
                    .map((e) => describe(e))
                    .join(" "),
        allEvents(midi)
    );
}

// A stray system common byte in a damaged file takes no data, the next delta time and events stay in step
{
    const body = [
        0x00,
        0x90,
        0x3c,
        0x64,
        0x10,
        0xf3,
        0x00,
        0x80,
        0x3c,
        0x40,
        ...END
    ];
    const midi = smf([{ body }]);
    check(
        "a stray song select byte doesn't take the next event's bytes",
        events(midi)
            .map((e) => describe(e))
            .join(" ") === "0:144:60,100 16:243: 16:128:60,64",
        allEvents(midi)
    );
}

// A system common message built in code with data is written without it, the reader takes no data after one
{
    const midi = smf([
        { body: [0x00, 0x90, 0x3c, 0x64, 0x10, 0x80, 0x3c, 0x40, ...END] }
    ]);
    midi.tracks[0].addEvents(
        1,
        new MIDIMessage(5, 0xf2, new IndexedByteArray([0x10, 0x20]))
    );
    midi.flush();
    const back = reparse(midi);
    check(
        "a song position with data is written without it and the track stays in step",
        events(back)
            .map((e) => describe(e))
            .join(" ") === "0:144:60,100 5:242: 16:128:60,64",
        allEvents(back)
    );
}

// Edge cases from the SMF spec and damaged files, built chunk by chunk

// A file from raw chunks, each a 4 letter type and a body
const chunks = (list: { type: number[]; body: number[] }[]) => {
    const bytes = new Array<number>();
    for (const c of list) {
        bytes.push(...c.type, ...u32(c.body.length));
        for (const b of c.body) bytes.push(b);
    }
    return BasicMIDI.fromArrayBuffer(new Uint8Array(bytes).buffer);
};
const MTHD = [0x4d, 0x54, 0x68, 0x64];
const MTRK = [0x4d, 0x54, 0x72, 0x6b];
const header = (tracks: number) => [0, 1, 0, tracks, 0, 96];
const noteTrack = [0x00, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, ...END];

// The spec says to honor a longer header length (future parameters)
{
    const midi = chunks([
        { type: MTHD, body: [...header(1), 0x12, 0x34] },
        { type: MTRK, body: noteTrack }
    ]);
    check(
        "a header longer than 6 bytes is read, its extra bytes skipped",
        midi.timeDivision === 96 && events(midi).length === 2
    );
}

// Alien chunks are skipped and don't count as tracks
{
    const midi = chunks([
        { type: MTHD, body: header(2) },
        { type: MTRK, body: noteTrack },
        { type: [0x58, 0x46, 0x49, 0x48], body: [1, 2, 3, 4, 5] },
        { type: MTRK, body: noteTrack }
    ]);
    check(
        "an unknown chunk between tracks is skipped",
        midi.tracks.length === 2 && events(midi).length === 4
    );
}

// Junk after the last track when the header promises more tracks keeps the tracks that were read
{
    const bytes = [
        ...MTHD,
        ...u32(6),
        ...header(3),
        ...MTRK,
        ...u32(noteTrack.length),
        ...noteTrack
    ];
    for (let i = 0; i < 16; i++) bytes.push(0);
    const midi = BasicMIDI.fromArrayBuffer(new Uint8Array(bytes).buffer);
    check(
        "zero padding instead of the promised tracks keeps the tracks read",
        midi.tracks.length === 1
    );
}

// Zero padding after End of Track is not read as running status events, real events after it still are
{
    const padded = chunks([
        { type: MTHD, body: header(1) },
        { type: MTRK, body: [...noteTrack, 0x00, 0x00, 0x00, 0x00] }
    ]);
    const late = chunks([
        { type: MTHD, body: header(1) },
        {
            type: MTRK,
            body: [
                0x00,
                0x90,
                0x3c,
                0x64,
                0x00,
                0xff,
                0x2f,
                0x00,
                0x60,
                0x80,
                0x3c,
                0x40,
                ...END
            ]
        }
    ]);
    check(
        "zero padding after End of Track adds no events",
        events(padded).length === 2,
        allEvents(padded)
    );
    check(
        "events after an early End of Track are kept",
        events(late).length === 2 && events(late)[1].ticks === 96,
        allEvents(late)
    );
}

// A data byte with no running status drops the rest of its track, the other tracks load
{
    const midi = chunks([
        { type: MTHD, body: header(3) },
        { type: MTRK, body: noteTrack },
        {
            type: MTRK,
            body: [0x00, 0xff, 0x03, 0x01, 0x41, 0x00, 0x3c, 0x64, ...END]
        },
        { type: MTRK, body: noteTrack }
    ]);
    check(
        "a data byte with no running status only drops the rest of its track",
        midi.tracks.length === 3 &&
            midi.tracks[0].events.length > 1 &&
            midi.tracks[2].events.length > 1,
        allEvents(midi)
    );
}

// A gap longer than the 4 byte delta maximum keeps its exact timing, also as the start of the next format 2 track
{
    const gap = 0x0f_ff_ff_ff + 500;
    const midi = smf([{ body: noteTrack }, { body: noteTrack }], 2, 2);
    // Track 0 ends after the gap, track 1 follows it
    const end = midi.tracks[0].events.at(-1);
    if (end) end.ticks = gap;
    const followers = midi.tracks[1].events;
    for (const e of followers) e.ticks += gap - 96;
    midi.flush();
    const voice = (m: BasicMIDI) =>
        m.tracks
            .flatMap((t) => t.events.filter((e) => e.statusByte >= 0x80))
            .map((e) => e.ticks)
            .join(",");
    const back = reparse(midi);
    const second = new Uint8Array(back.writeMIDI());
    const third = new Uint8Array(reparse(back).writeMIDI());
    check(
        "a gap past the delta maximum keeps its ticks in format 2",
        back.tracks[0].events.at(-1)?.ticks === gap &&
            voice(back) === voice(midi),
        `${voice(midi)} -> ${voice(back)}`
    );
    check(
        "a split long gap writes the same bytes again",
        second.length === third.length && second.every((b, k) => b === third[k])
    );
}

// A tick the file format can't hold throws instead of hanging the writer
{
    const fails = (tick: number) => {
        const midi = smf([{ body: noteTrack }]);
        const end = midi.tracks[0].events.at(-1);
        if (end) end.ticks = tick;
        const start = performance.now();
        let threw = false;
        try {
            midi.writeMIDI();
        } catch {
            threw = true;
        }
        return threw && performance.now() - start < 1000;
    };
    check("an infinite tick throws on write", fails(Infinity));
    check("a NaN tick throws on write instead of becoming delta 0", fails(NaN));
    check("a gap too big for a track throws quickly on write", fails(1e19));
}

// A track header with the wrong letter case is read as a track, not skipped as an alien chunk
{
    const midi = chunks([
        { type: MTHD, body: header(2) },
        { type: [0x4d, 0x54, 0x72, 0x4b], body: noteTrack },
        { type: MTRK, body: noteTrack }
    ]);
    check(
        "a damaged MTrK header is read as a track",
        midi.tracks.length === 2 && events(midi).length === 4
    );
}

// The header stores the track count and the time division in 16 bits, more throws instead of wrapping
{
    const midi = smf([{ body: noteTrack }]);
    midi.timeDivision = 70_000;
    let threw = false;
    try {
        midi.writeMIDI();
    } catch {
        threw = true;
    }
    check("a time division over 16 bits throws on write", threw);
}

// A format 2 track that starts before the previous one ends (an edit made it longer) moves later as a whole
{
    const midi = smf([{ body: noteTrack }, { body: noteTrack }], 2, 2);
    // Track 0 now ends 50 ticks into track 1
    midi.tracks[0].events.at(-1)!.ticks = 96 + 50;
    midi.flush();
    const back = reparse(midi);
    const spacing = (m: BasicMIDI) => {
        const t = m.tracks[1].events.filter((e) => e.statusByte >= 0x80);
        return t.map((e) => e.ticks - t[0].ticks).join(",");
    };
    check(
        "a format 2 track overlapped by the previous one keeps its spacing",
        spacing(back) === spacing(midi) &&
            back.tracks[1].events[0].ticks === 146,
        `${spacing(midi)} -> ${spacing(back)}, starts at ${back.tracks[1].events[0]?.ticks}`
    );
}

// A format 2 track after a moved one keeps its leading silence
{
    // Track 2 starts with 50 ticks of silence after track 1
    const late = [0x32, 0x90, 0x3c, 0x64, 0x60, 0x80, 0x3c, 0x40, ...END];
    const midi = smf(
        [{ body: noteTrack }, { body: noteTrack }, { body: late }],
        3,
        2
    );
    // Track 0 now ends 50 ticks into track 1, which moves later
    midi.tracks[0].events.at(-1)!.ticks = 96 + 50;
    midi.flush();
    const back = reparse(midi);
    const end1 = back.tracks[1].events.at(-1)?.ticks ?? 0;
    const first2 =
        back.tracks[2].events.find((e) => e.statusByte >= 0x80)?.ticks ?? 0;
    check(
        "a format 2 track after a moved one keeps its leading silence",
        first2 - end1 === 50,
        `track 1 ends ${end1}, track 2 starts ${first2}`
    );
}

if (failed > 0) {
    console.error(`${failed} check(s) failed!`);
    process.exit(1);
}
console.info("smf_read_write_test: all checks passed!");
