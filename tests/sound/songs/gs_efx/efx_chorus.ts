import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Chorus");

test.init(0, 0, 81);

test.playEFX(0x01, 0x42, "Stereo Chorus", [
    [0x05, 127, "pre delay 127"],
    [0x06, 127, "rate 127"],
    [0x03, 2, "high-pass filter"],
    [0x12, 127, "without the dry sound"]
]);
test.playEFX(0x01, 0x43, "Space D", [
    [0x04, 127, "rate 127"],
    [0x12, 127, "without the dry sound"]
]);
test.playEFX(0x01, 0x40, "Hexa Chorus", [
    [0x06, 20, "pre delay deviation 20"],
    [0x08, 0, "pan deviation 0"]
]);
test.playEFX(0x01, 0x41, "Tremolo Chorus", [
    [0x07, 127, "tremolo rate 127"],
    [0x08, 0, "tremolo separation 0"]
]);
test.playEFX(0x01, 0x44, "3D Chorus", [
    [0x11, 1, "headphones"],
    [0x05, 0, "depth 0"]
]);

export const song = test.make();
