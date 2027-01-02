import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Lo-Fi");

test.init(0, 0, 81);

test.playEFX(0x01, 0x72, "Lo-Fi 1", [
    [0x04, 0, "type 1"],
    [0x04, 8, "type 9"],
    [0x03, 5, "pre filter 6"],
    [0x05, 5, "post filter 6"]
]);
test.playEFX(0x01, 0x73, "Lo-Fi 2", [
    [0x03, 5, "type 6"],
    [0x04, 2, "high-pass filter"],
    [0x11, 0, "mono"],
    [0x06, 127, "radio detune 127"]
]);

// The noises without notes, because a chord covers the clicks of the disc
const noises = test.efx(0x01, 0x73);
// High gain +12 dB, as the clicks are quiet
noises.setParam(0x14, 76);
for (const [parameter, value, name] of [
    [0x0d, 127, "disc noise"],
    [0x0b, 3, "random disc noise"],
    [0x10, 127, "hum"],
    [0x0a, 127, "white noise"],
    [0x08, 0, "pink noise"]
] as const) {
    test.text(`Lo-Fi 2, ${name}`);
    noises.setParam(parameter, value);
    test.wait(1920);
}

export const song = test.make();
