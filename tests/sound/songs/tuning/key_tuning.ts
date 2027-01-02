import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Key Tuning");

// The tuning belongs to a program. Program 66 sounds the same as 64 and isn't tuned
test.switchChannel(1).init(0, 0, 66).switchChannel(0).init(0, 0, 64);

// The key it should sound like, with a fraction
const getFrequency = (key: number) => {
    const fraction = Math.round((key % 1) * 16_384);
    return [Math.trunc(key), fraction >> 7, fraction & 0x7f];
};
const getChanges = (changes: [key: number, tuned: number][]) => [
    64,
    changes.length,
    ...changes.flatMap(([key, tuned]) => [key, ...getFrequency(tuned)])
];

test.text("Not tuned").playPair();

test.text("Key 60 sounds like key 67");
test.sysEx([0x7f, 0x7f, 0x08, 0x02, ...getChanges([[60, 67]]), 0xf7]);
test.playPair(60, 67);

test.text("Three keys at once");
const threeKeys = getChanges([
    [60, 61.9],
    [64, 64.25],
    [67, 48.95]
]);
test.sysEx([0x7f, 0x7f, 0x08, 0x02, ...threeKeys, 0xf7]);
test.playPair(60, 62).playPair(64).playPair(67, 49);

test.noteOn(60, 100).wait(480);
test.text("Under a held note");
test.sysEx([0x7f, 0x7f, 0x08, 0x02, ...getChanges([[60, 72]]), 0xf7]);
test.wait(480).noteOff(60);

test.text("With a bank number");
test.sysEx([0x7f, 0x7f, 0x08, 0x07, 0, ...getChanges([[60, 55]]), 0xf7]);
test.playPair(60, 55);

test.text("The whole program, 19 keys are an octave");
const name = new TextEncoder().encode("19 keys".padEnd(16));
const keys = Array.from({ length: 128 }, (_, key) =>
    getFrequency(60 + ((key - 60) * 12) / 19)
);
test.sysEx([0x7e, 0x7f, 0x08, 0x01, 64, ...name, ...keys.flat(), 0, 0xf7]);
test.playPair(60).playPair(71, 67).playPair(79, 72).playPair(41, 48);

test.programChange(0, 0, 65);
test.text("Another program").playPair(64);

export const song = test.make();
