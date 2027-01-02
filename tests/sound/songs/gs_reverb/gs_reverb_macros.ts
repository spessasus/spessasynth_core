import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Reverb Macros");

test.init(0, 0, 27, { reverbDepth: 127 });

// Similar macros aren't next to each other, so every change can be heard
for (const [macro, name] of [
    [0, "Room 1"],
    [3, "Hall 1"],
    [1, "Room 2"],
    [4, "Hall 2"],
    [2, "Room 3"],
    [5, "Plate"],
    [8, "Spessa 1"],
    [6, "Delay"],
    [7, "Panning Delay"]
] as const) {
    test.text(name).gs(0x40, 0x01, 0x30, [macro]);
    test.riff().wait(480);
}

export const song = test.make();
