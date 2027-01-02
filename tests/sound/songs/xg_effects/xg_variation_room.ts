import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Variation Room", { system: "xg" });

test.init(0, 0, 27, { variationDepth: 127 });
// The variation is a system effect. Dry level 0, so only the effect plays
test.xg(0x02, 0x01, 0x5a, [1]).xg(0x08, 0x00, 0x11, [0]);

test.playVariation(0x09, 0x00, "Early Reflections 1", [
    [1, 1, "L-H"],
    [1, 2, "Random"],
    [1, 3, "Reverse"],
    [1, 4, "Plate"],
    [1, 5, "Spring"],
    [2, 44, "larger room"]
]);
test.playVariation(0x09, 0x01, "Early Reflections 2", [
    [5, 110, "feedback 110"]
]);
test.playVariation(0x0a, 0x00, "Gate Reverb", [[1, 1, "type B"]]);
test.playVariation(0x0b, 0x00, "Reverse Gate", [[1, 0, "type A"]]);
test.playVariation(0x14, 0x00, "Karaoke 1", [[1, 20, "shorter delay"]]);
test.playVariation(0x14, 0x01, "Karaoke 2", [[2, 64, "without feedback"]]);
test.playVariation(0x14, 0x02, "Karaoke 3", [[3, 34, "high-pass filter 34"]]);

export const song = test.make();
