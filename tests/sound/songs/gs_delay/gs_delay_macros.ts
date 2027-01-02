import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Delay Macros");

test.init(0, 0, 27, { variationDepth: 127 });

// Similar macros aren't next to each other, so every change can be heard
for (const [macro, name] of [
    [0, "Delay 1"],
    [4, "Pan Delay 1"],
    [1, "Delay 2"],
    [5, "Pan Delay 2"],
    [2, "Delay 3"],
    [6, "Pan Delay 3"],
    [3, "Delay 4"],
    [7, "Pan Delay 4"],
    [8, "Delay to Reverb"],
    [9, "Pan Repeat"]
] as const) {
    test.text(name).gs(0x40, 0x01, 0x50, [macro]);
    test.riff().wait(480);
}

export const song = test.make();
