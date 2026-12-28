// Assertion tests for SongLoader: MIDI files give the same song as BasicMIDI, and only it reads tracker modules.
import { expect, test } from "vitest";
import { BasicMIDI, SongLoader } from "../../src";
import { addNote, midiFile } from "../utils/midi_file";
import { itFile } from "../utils/tracker_files/it_file";

const song = midiFile([0], (m) => {
    addNote(m, 0, 480, 1, 0);
});

test.each([
    ["an SMF file", song.writeMIDI()],
    ["an RMIDI file", song.writeRMIDI(new ArrayBuffer(16), {})]
])("%s is read like BasicMIDI does", (_, file) => {
    expect(SongLoader.fromArrayBuffer(file, "song")).toEqual(
        BasicMIDI.fromArrayBuffer(file, "song")
    );
});

test("a tracker module becomes a MIDI with a sound bank", () => {
    const { buffer } = itFile([["C-5 01"]]);
    const midi = SongLoader.fromArrayBuffer(buffer, "module.it");
    expect(midi.fileName).toBe("module.it");
    expect(midi.embeddedSoundBank).toBeDefined();
    expect(midi.firstNoteOn).toBeLessThan(midi.lastVoiceEventTick);
});

test("BasicMIDI refuses a tracker module", () => {
    expect(() =>
        BasicMIDI.fromArrayBuffer(itFile([["C-5 01"]]).buffer, "module.it")
    ).toThrow("Invalid MIDI Header");
});

test("a file that is no song at all is refused", () => {
    expect(() => SongLoader.fromArrayBuffer(new ArrayBuffer(2000))).toThrow(
        "Invalid MIDI Header"
    );
});
