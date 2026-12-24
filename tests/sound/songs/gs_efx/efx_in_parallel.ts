import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX in parallel");

test.init(0, 0, 81);

// The first effect plays on the left, the second on the right
test.playEFX(0x11, 0x00, "Chorus and Delay", [[0x0c, 127, "only the delay"]]);
test.playEFX(0x11, 0x01, "Flanger and Delay", [[0x06, 0, "feedback -98%"]]);
test.playEFX(0x11, 0x02, "Chorus and Flanger", [[0x0b, 0, "feedback -98%"]]);
test.playEFX(0x11, 0x03, "Overdrive 1 and 2", [[0x09, 0, "drive 2 0"]]);
test.playEFX(0x11, 0x04, "Overdrive and Rotary", [[0x11, 127, "fast"]]);
test.playEFX(0x11, 0x05, "Overdrive and Phaser", [
    [0x0b, 127, "resonance 127"]
]);
test.playEFX(0x11, 0x06, "Overdrive and Auto Wah", [[0x0a, 20, "manual 20"]]);
test.playEFX(0x11, 0x07, "Phaser and Rotary", [[0x06, 127, "resonance 127"]]);
test.playEFX(0x11, 0x08, "Phaser and Auto Wah", [[0x08, 0, "low-pass filter"]]);

export const song = test.make();
