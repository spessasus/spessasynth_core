import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Chorus Macros");

test.init(0, 0, 27, { chorusDepth: 127 });

// Similar macros aren't next to each other, so every change can be heard
for (const [macro, name] of [
    [0, "Chorus 1"],
    [4, "Feedback Chorus"],
    [1, "Chorus 2"],
    [5, "Flanger"],
    [2, "Chorus 3"],
    [6, "Short Delay"],
    [3, "Chorus 4"],
    [7, "Short Delay with feedback"]
] as const) {
    test.text(name).gs(0x40, 0x01, 0x38, [macro]);
    test.riff().wait(480);
}

export const song = test.make();
