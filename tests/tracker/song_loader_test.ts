// Assertion tests for SongLoader: each kind of file is recognized by its first bytes.
import { expect, test } from "vitest";
import { SongLoader } from "../../src";
import { addNote, midiFile } from "../utils/midi_file";
import { itFile } from "../utils/tracker_files/it_file";

const song = midiFile([0], (m) => {
    addNote(m, 0, 480, 1, 0);
});

test.each([
    ["an SMF file", song.writeMIDI()],
    ["an RMIDI file", song.writeRMIDI(new ArrayBuffer(16), {})]
])("%s is read", (_, file) => {
    const read = SongLoader.fromArrayBuffer(file, "song");
    expect(read.fileName).toBe("song");
    expect(read.tracks).toEqual(song.tracks);
});

test("a tracker module becomes a MIDI with a sound bank", () => {
    const { buffer } = itFile([["C-5 01"]]);
    const midi = SongLoader.fromArrayBuffer(buffer, "module.it");
    expect(midi.fileName).toBe("module.it");
    expect(midi.embeddedSoundBank).toBeDefined();
    expect(midi.firstNoteOn).toBeLessThan(midi.lastVoiceEventTick);
});

test("a file that is no song at all is refused", () => {
    expect(() => SongLoader.fromArrayBuffer(new ArrayBuffer(2000))).toThrow(
        "Unknown song format"
    );
});
