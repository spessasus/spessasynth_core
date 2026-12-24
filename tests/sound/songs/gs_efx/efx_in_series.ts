import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX in series");

test.init(0, 0, 81);

test.playEFX(0x02, 0x00, "Overdrive, Chorus", [[0x0c, 127, "only the chorus"]]);
test.playEFX(0x02, 0x01, "Overdrive, Flanger", [
    [0x0c, 127, "only the flanger"]
]);
test.playEFX(0x02, 0x02, "Overdrive, Delay", [[0x0c, 127, "only the delay"]]);
test.playEFX(0x02, 0x03, "Distortion, Chorus", [
    [0x04, 0, "drive on the left"]
]);
test.playEFX(0x02, 0x04, "Distortion, Flanger", [
    [0x04, 0, "drive on the left"]
]);
test.playEFX(0x02, 0x05, "Distortion, Delay", [[0x04, 0, "drive on the left"]]);
test.playEFX(0x02, 0x06, "Enhancer, Chorus", [
    [0x04, 0, "without the enhancer"]
]);
test.playEFX(0x02, 0x07, "Enhancer, Flanger", [
    [0x04, 0, "without the enhancer"]
]);
test.playEFX(0x02, 0x08, "Enhancer, Delay", [
    [0x04, 0, "without the enhancer"]
]);
test.playEFX(0x02, 0x09, "Chorus, Delay", [[0x0c, 127, "only the delay"]]);
test.playEFX(0x02, 0x0a, "Flanger, Delay", [[0x06, 0, "feedback -98%"]]);
test.playEFX(0x02, 0x0b, "Chorus, Flanger", [[0x0b, 0, "feedback -98%"]]);

export const song = test.make();
