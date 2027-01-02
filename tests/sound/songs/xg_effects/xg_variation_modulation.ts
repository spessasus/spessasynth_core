import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Variation Modulation", { system: "xg" });

test.init(0, 0, 81);
// An insertion effect of the first part
test.xg(0x02, 0x01, 0x5a, [0]).xg(0x02, 0x01, 0x5b, [0]);

// The chorus block has these types too, but without the mid band
test.playVariation(0x41, 0x00, "Chorus 1", [
    [12, 76, "mid gain +12 dB"],
    [10, 127, "without the dry sound"]
]);
test.playVariation(0x44, 0x00, "Symphonic", [
    [2, 127, "depth 127"],
    [1, 60, "faster"],
    [10, 1, "only dry"]
]);
test.playVariation(0x45, 0x00, "Rotary Speaker", [
    [1, 20, "slower"],
    [2, 127, "depth 127"],
    [12, 64, "without the notch"]
]);
test.playVariation(0x46, 0x00, "Tremolo", [
    [2, 127, "AM depth 127"],
    [1, 40, "slower"],
    [14, 124, "phase difference 180"]
]);
test.playVariation(0x47, 0x00, "Auto Pan", [
    [2, 127, "L/R depth 127"],
    [1, 40, "slower"],
    [4, 2, "only from left to right"]
]);
test.playVariation(0x48, 0x00, "Phaser 1", [
    [3, 20, "offset 20"],
    [11, 12, "12 stages"],
    [12, 0, "mono"]
]);
test.playVariation(0x48, 0x08, "Phaser 2", [
    [4, 20, "negative feedback"],
    [2, 0, "depth 0"],
    [11, 3, "3 stages"]
]);

export const song = test.make();
