// XMF files made here byte by byte: a folder with one file node per content
import { expect, test } from "vitest";
import { SongLoader, SpessaLog } from "../../src";
import { addNote, midiFile } from "../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const text = (s: string) => [...s].map((c) => c.charCodeAt(0));
// A variable length quantity that always takes 3 bytes, so the sizes don't depend on the content
const vlq = (n: number) => [
    0x80 | (n >> 14),
    0x80 | ((n >> 7) & 0x7f),
    n & 0x7f
];

/**
 * An XMF node: its length, item count, header length, metadata, no unpackers, and the data in the file itself.
 */
function node(items: number, metadata: number[], data: number[]) {
    const header = [...vlq(metadata.length), ...metadata, 0];
    const headerLength = 3 + 1 + 3 + header.length;
    return [
        ...vlq(headerLength + 1 + data.length),
        items,
        ...vlq(headerLength),
        ...header,
        1,
        ...data
    ];
}

/**
 * A file node with the resource format metadata (field 3): format 0 of a format type.
 */
const file = (type: number, data: number[]) =>
    node(0, [0, 3, 0, 3, 4, type, 0], data);

function load(...files: number[][]) {
    const root = node(files.length, [], files.flat());
    // The file length, no metadata table and the start of the tree
    const start = 8 + 3 + 3 + 3;
    return SongLoader.fromArrayBuffer(
        new Uint8Array([
            ...text("XMF_1.00"),
            ...vlq(start + root.length),
            ...vlq(0),
            ...vlq(start),
            ...root
        ]).buffer
    );
}

const song = [
    ...new Uint8Array(
        midiFile([0], (m) => {
            addNote(m, 0, 100, 1, 0);
        }).writeMIDI()
    )
];

test("a standard MIDI file in it is loaded", () => {
    expect(load(file(0, song)).tracks).toHaveLength(2);
});

test("a manufacturer's own format isn't read as the standard one with its number", () => {
    // Format type 1 is the MMA manufacturer one, and its format 0 is no MIDI file
    const midi = load(file(0, song), file(1, text("not a song")));
    expect(midi.tracks).toHaveLength(2);
});
