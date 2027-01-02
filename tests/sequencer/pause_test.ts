// Assertion tests for the notes and the hold pedal when a song is paused, and for a playback rate that would stop it.
import { describe, expect, test } from "vitest";
import { MIDIControllers } from "../../src";
import { bankOfPatches } from "../utils/bank_of_patches";
import { addNote, midiFile } from "../utils/midi_file";
import {
    controllerOf,
    makeExternalSequencer,
    makeSequencer,
    playFor
} from "../utils/run_sequencer";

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

describe("the hold pedal", () => {
    const song = midiFile([0], (m) => {
        m.controllerChange(0, 1, 0, MIDIControllers.sustainPedal, 127);
        addNote(m, 0, 480, 1, 0);
    });

    test("is still down when the song goes on", () => {
        const seq = makeSequencer(song);
        seq.play();
        playFor(seq, 0.2);
        seq.pause();
        seq.play();
        expect(controllerOf(seq, 0, MIDIControllers.sustainPedal)).toBe(127);
    });

    test("goes up when the song ends", () => {
        const seq = makeSequencer(song);
        seq.play();
        playFor(seq, song.duration + 1);
        expect(seq.isFinished).toBe(true);
        expect(controllerOf(seq, 0, MIDIControllers.sustainPedal)).toBe(0);
    });

    const paused = () => {
        const seq = makeSequencer(song);
        seq.play();
        playFor(seq, 0.2);
        seq.pause();
        return seq;
    };

    test("goes up when a paused song is taken out", () => {
        const seq = paused();
        seq.loadNewSongList([]);
        expect(controllerOf(seq, 0, MIDIControllers.sustainPedal)).toBe(0);
    });

    // The synthesizer gets nothing from the song anymore
    test("goes up when an external device goes on with the song", () => {
        const seq = paused();
        seq.externalMIDIPlayback = true;
        expect(controllerOf(seq, 0, MIDIControllers.sustainPedal)).toBe(0);
    });
});

test("the notes of an external device end when the synthesizer goes on with the song", () => {
    const { seq, sent } = makeExternalSequencer(
        midiFile([0], (m) => addNote(m, 0, 960, 1, 3, 64))
    );
    seq.play();
    playFor(seq, 0.2);
    sent.length = 0;
    seq.externalMIDIPlayback = false;
    // All Notes Off
    expect(sent).toContain("cc123 ch3=0");
});

test.each([0, -1, NaN, Infinity])(
    "a playback rate of %d is refused, the song keeps its rate",
    (rate) => {
        const seq = makeSequencer(
            midiFile([0], (m) => addNote(m, 0, 960, 1, 0))
        );
        seq.play();
        expect(() => {
            seq.playbackRate = rate;
        }).toThrow("above 0");
        expect(seq.playbackRate).toBe(1);
    }
);
