import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Delay");

test.init(0, 0, 0);

test.playEFX(0x01, 0x50, "Stereo Delay", [
    [0x03, 40, "delay left 40"],
    [0x06, 0, "without the crossed feedback"],
    [0x0a, 0, "damped"]
]);
test.playEFX(0x01, 0x51, "Modulation Delay", [
    [0x08, 127, "depth 127"],
    [0x05, 120, "feedback 120"]
]);
test.playEFX(0x01, 0x52, "Triple Tap Delay", [
    [0x04, 60, "delay left 60"],
    [0x07, 0, "center 0"]
]);
test.playEFX(0x01, 0x53, "Quad Tap Delay", [
    [0x03, 20, "delay 1 20"],
    [0x0b, 64, "feedback 0%"]
]);
test.playEFX(0x01, 0x54, "Time Control Delay", [
    [0x03, 20, "delay 20"],
    [0x07, 0, "pan left"]
]);
test.playEFX(0x01, 0x57, "3D Delay", [
    [0x04, 40, "delay left 40"],
    [0x11, 1, "headphones"]
]);

export const song = test.make();
