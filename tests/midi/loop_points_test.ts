// Assertion tests for the loop that is found in a song.
import { expect, test } from "vitest";
import { MIDIControllers, SpessaLog } from "../../src";
import { addMarker, addNote, midiFile } from "../utils/midi_file";

SpessaLog.setLogLevel(false, false, false);

const { breathController, footController } = MIDIControllers;

// Some songs set the controller back at their end, which looks like the loop start of Touhou songs
test("a loop start at the end of the song doesn't count, the whole song loops", () => {
    const midi = midiFile([0], (m) => {
        addNote(m, 20, 480, 1, 0);
        m.controllerChange(960, 1, 0, breathController, 0);
    });
    expect(midi.loop).toEqual({ start: 20, end: 960, type: "hard" });
});

test("a loop start after the loop end drops both, the song isn't cut there", () => {
    const midi = midiFile([0], (m) => {
        addNote(m, 20, 960, 1, 0);
        m.controllerChange(100, 1, 0, footController, 0);
        addMarker(m, 200, 1, "loopStart");
    });
    expect(midi.loop).toEqual({ start: 20, end: 960, type: "hard" });
});

// ZUN's songs have more than one
test("the last CC 2 with 0 is the loop start", () => {
    const midi = midiFile([0], (m) => {
        addNote(m, 20, 960, 1, 0);
        m.controllerChange(100, 1, 0, breathController, 0);
        m.controllerChange(200, 1, 0, breathController, 0);
        m.controllerChange(900, 1, 0, footController, 0);
    });
    expect(midi.loop).toEqual({ start: 200, end: 900, type: "soft" });
});
