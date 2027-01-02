import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Variation Drive", { system: "xg" });

test.init(0, 0, 27);
// An insertion effect of the first part
test.xg(0x02, 0x01, 0x5a, [0]).xg(0x02, 0x01, 0x5b, [0]);

// Mutes the part
test.playVariation(0x00, 0x00, "No Effect", []);
test.playVariation(0x40, 0x00, "Thru", []);
test.playVariation(0x49, 0x00, "Distortion", [
    [1, 127, "drive 127"],
    [11, 0, "edge 0"],
    [4, 34, "low-pass filter 34"]
]);
test.playVariation(0x4a, 0x00, "Overdrive", [
    [1, 0, "drive 0"],
    [8, 52, "mid gain -12 dB"]
]);
test.playVariation(0x4b, 0x00, "Amp Simulator", [
    [2, 0, "without the amp"],
    [2, 2, "Combo"],
    [2, 3, "Tube"]
]);
test.playVariation(0x4c, 0x00, "3 Band EQ", [
    [1, 52, "low gain -12 dB"],
    [3, 76, "mid gain +12 dB"],
    [5, 52, "high gain -12 dB"]
]);
test.playVariation(0x4d, 0x00, "2 Band EQ", [
    [2, 52, "low gain -12 dB"],
    [4, 76, "high gain +12 dB"]
]);
test.playVariation(0x4e, 0x00, "Auto Wah", [
    [4, 100, "resonance 10"],
    [3, 100, "cutoff 100"],
    [11, 100, "drive 100"]
]);

export const song = test.make();
