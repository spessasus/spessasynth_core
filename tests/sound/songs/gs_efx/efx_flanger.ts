import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Flanger");

test.init(0, 0, 81);

test.playEFX(0x01, 0x23, "Stereo Flanger", [
    [0x06, 80, "rate 80"],
    [0x08, 0, "feedback -98%"],
    [0x05, 80, "pre delay 80"],
    [0x03, 1, "low-pass filter"]
]);
test.playEFX(0x01, 0x24, "Step Flanger", [
    [0x04, 80, "rate 80"],
    [0x08, 100, "step rate 100"],
    [0x06, 64, "feedback 0%"]
]);

export const song = test.make();
