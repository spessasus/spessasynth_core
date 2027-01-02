import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Macro Switch");

test.init(0, 0, 27, { reverbDepth: 127, chorusDepth: 127 });

// The macros change while the old reverb still sounds
for (const [reverb, chorus, name] of [
    [4, 2, "Hall 2, Chorus 3"],
    [0, 5, "Room 1, Flanger"],
    [5, 7, "Plate, Short Delay with feedback"],
    [6, 0, "Delay, Chorus 1"],
    [3, 4, "Hall 1, Feedback Chorus"],
    [7, 6, "Panning Delay, Short Delay"],
    [2, 1, "Room 3, Chorus 2"]
] as const) {
    test.text(name)
        .gs(0x40, 0x01, 0x30, [reverb])
        .gs(0x40, 0x01, 0x38, [chorus]);
    // First only the old tail, then new notes
    test.wait(480).chord().note(72, 100, 240).note(67, 100, 240);
}

export const song = test.make();
