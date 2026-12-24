import { MIDIControllers } from "../../src";
import type { MIDITestMaker } from "./midi_test_maker";

const BAR = 1920;

// C, A minor, F and G, counted from a C. Each lasts one bar
const CHORDS = [
    [0, 4, 7],
    [-3, 0, 4],
    [-7, -3, 0],
    [-5, -1, 2]
];

// The drums of each eighth note: kick, snare, hi-hat and tom
const DRUMS = [
    [36, 42],
    [42],
    [38, 42],
    [42],
    [36, 42],
    [36, 46],
    [38, 42],
    [45]
];

type PlayBar = (test: MIDITestMaker, chord: number[]) => void;

// How each role plays one bar
const ROLES = {
    drums: (test) => {
        for (const keys of DRUMS) {
            // Back to the start of the note for the next one
            for (const key of keys) test.note(key, 100, 120).wait(-120);
            test.wait(240);
        }
    },
    bass: (test, chord) => {
        for (const note of [0, 0, 2, 1])
            test.note(36 + chord[note], 100, 400).wait(80);
    },
    chords: (test, chord) => {
        for (const key of chord) test.noteOn(60 + key, 80);
        test.wait(1800);
        for (const key of chord) test.noteOff(60 + key);
        test.wait(120);
    },
    arpeggio: (test, chord) => {
        for (let i = 0; i < 16; i++)
            test.note(72 + chord[i % 3], 70, 100).wait(20);
    },
    // The last note bends up and gets vibrato
    melody: (test, chord) => {
        test.note(72 + chord[2], 100, 440).wait(40);
        test.note(72 + chord[1], 90, 200).wait(40);
        test.note(72 + chord[0], 90, 200).wait(40);
        test.pitch(4096)
            .noteOn(72 + chord[2], 110)
            .wait(120);
        test.pitch(8192).wait(360);
        test.cc(MIDIControllers.modulationWheel, 100).wait(400);
        test.noteOff(72 + chord[2]);
        test.cc(MIDIControllers.modulationWheel, 0).wait(80);
    }
} satisfies Record<string, PlayBar>;

export type BandRole = keyof typeof ROLES;

/**
 * Plays many parts at once. The parts have to be set up before.
 * @param test The song to add it to.
 * @param parts The role of each channel, or none.
 * @param bars How many bars to play, 2 seconds each at 120 BPM.
 */
export function playBand(
    test: MIDITestMaker,
    parts: readonly (BandRole | undefined)[],
    bars: number
) {
    for (const [channel, role] of parts.entries()) {
        if (!role) continue;
        test.switchChannel(channel);
        for (let bar = 0; bar < bars; bar++)
            ROLES[role](test, CHORDS[bar % CHORDS.length]);
        // Back to the start for the next part
        test.wait(-bars * BAR);
    }
    return test.wait(bars * BAR);
}
