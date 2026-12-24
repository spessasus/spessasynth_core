import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Variation Delay", { system: "xg" });

test.init(0, 0, 81, { variationDepth: 127 });
// The variation is a system effect. Dry level 0, so only the effect plays
test.xg(0x02, 0x01, 0x5a, [1]).xg(0x08, 0x00, 0x11, [0]);

test.playVariation(0x05, 0x00, "Delay L,C,R", [
    [1, 1000, "delay left 100 ms"],
    [6, 0, "without the center"],
    [5, 110, "feedback 110"],
    [4, 1000, "feedback delay 100 ms"],
    [7, 1, "damped"]
]);
test.playVariation(0x06, 0x00, "Delay L,R", [
    [2, 1500, "delay right 150 ms"],
    [5, 64, "without feedback"]
]);
test.playVariation(0x07, 0x00, "Echo", [
    [8, 127, "delay 2 level 127"],
    [6, 600, "delay 2 left 60 ms"],
    [4, 120, "feedback right 120"]
]);
test.playVariation(0x08, 0x00, "Cross Delay", [
    [4, 0, "input left"],
    [1, 3000, "delay left to right 300 ms"],
    [14, 52, "low gain -12 dB"]
]);

export const song = test.make();
