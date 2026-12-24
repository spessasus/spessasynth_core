// Assertion tests for the notes that are held when a song is paused.
import { expect, test } from "vitest";
import { bankOfPatches } from "../utils/bank_of_patches";
import { addNote, midiFile } from "../utils/midi_file";
import { makeSequencer, playFor } from "../utils/run_sequencer";

// Pauses a song after 0.2 seconds and returns the notes that start when it goes on
function notesAfterPause(retriggerPausedNotes: boolean) {
    const midi = midiFile([0], (m) => {
        // This one ends before the pause
        addNote(m, 0, 96, 1, 0);
        m.noteOn(0, 1, 3, 64, 90);
        m.noteOff(960, 1, 3, 64);
    });
    const seq = makeSequencer(midi);
    seq.retriggerPausedNotes = retriggerPausedNotes;
    seq.synth.soundBankManager.addSoundBank(
        bankOfPatches([[0, 0, 0, false]]),
        "main"
    );
    seq.play();
    playFor(seq, 0.2);
    seq.pause();
    const notes = new Array<object>();
    seq.synth.onEventCall = (e) => {
        if (e.type === "noteOn") notes.push(e.data);
    };
    seq.play();
    return notes;
}

test("they play again with their velocity when the song goes on", () => {
    expect(notesAfterPause(true)).toEqual([
        { channel: 3, midiNote: 64, velocity: 90 }
    ]);
});

test("they don't with retriggerPausedNotes off", () => {
    expect(notesAfterPause(false)).toEqual([]);
});
