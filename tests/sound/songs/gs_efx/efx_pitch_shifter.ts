import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Pitch Shifter");

test.init(0, 0, 16);

test.playEFX(0x01, 0x60, "2 Voice Pitch Shifter", [
    [0x03, 52, "voice 1 -12"],
    [0x07, 76, "voice 2 +12"],
    [0x0c, 0, "only voice 1"],
    [0x0b, 0, "mode 1"]
]);
test.playEFX(0x01, 0x61, "Feedback Pitch Shifter", [
    [0x03, 57, "-7"],
    [0x05, 64, "feedback 0%"],
    [0x06, 60, "pre delay 60"]
]);

export const song = test.make();
