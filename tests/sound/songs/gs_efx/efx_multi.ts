import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Multi");

test.init(0, 0, 81);

test.playEFX(0x03, 0x00, "Rotary Multi", [[0x13, 127, "fast"]]);
test.playEFX(0x04, 0x00, "Guitar Multi 1", [[0x07, 1, "distortion"]]);
test.playEFX(0x04, 0x01, "Guitar Multi 2", [[0x15, 127, "with the chorus"]]);
test.playEFX(0x04, 0x02, "Guitar Multi 3", [[0x04, 20, "wah manual 20"]]);
test.playEFX(0x04, 0x03, "Clean Guitar Multi 1", [[0x14, 127, "delay 127"]]);
test.playEFX(0x04, 0x04, "Clean Guitar Multi 2", [
    [0x08, 0, "without the wah"]
]);
test.playEFX(0x04, 0x05, "Bass Multi", [[0x0a, 1, "with the amp"]]);
test.playEFX(0x04, 0x06, "Rhodes Multi", [[0x0b, 0, "without the phaser"]]);
test.playEFX(0x05, 0x00, "Keyboard Multi", [
    [0x04, 127, "only the ring modulator"]
]);

export const song = test.make();
