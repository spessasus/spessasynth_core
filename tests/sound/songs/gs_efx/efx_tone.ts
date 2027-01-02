import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Tone");

test.init(0, 0, 81);

test.playEFX(0x01, 0x01, "Spectrum", [
    [0x03, 76, "250 Hz louder"],
    [0x05, 52, "1 kHz quieter"],
    [0x0a, 76, "8 kHz louder"],
    [0x0b, 0, "wide bands"]
]);
test.playEFX(0x01, 0x02, "Enhancer", [
    [0x03, 127, "sensitivity 127"],
    [0x04, 0, "mix level 0"]
]);
test.playEFX(0x01, 0x03, "Humanizer", [
    [0x05, 1, "vowel i"],
    [0x05, 2, "vowel u"],
    [0x05, 3, "vowel e"],
    [0x05, 4, "vowel o"],
    [0x04, 0, "without the drive"]
]);

export const song = test.make();
