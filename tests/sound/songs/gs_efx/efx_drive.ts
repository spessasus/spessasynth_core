import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Drive");

test.init(0, 0, 27);

for (const [typeLSB, name] of [
    [0x10, "Overdrive"],
    [0x11, "Distortion"]
] as const) {
    test.playEFX(0x01, typeLSB, name, [
        [0x04, 0, "small amp"],
        [0x04, 1, "built-in amp"],
        [0x04, 2, "2-stack amp"],
        [0x04, 3, "3-stack amp"],
        [0x05, 0, "without the amp"],
        [0x03, 0, "drive 0"],
        [0x03, 127, "drive 127"]
    ]);
}

export const song = test.make();
