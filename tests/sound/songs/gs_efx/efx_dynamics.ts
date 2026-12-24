import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Dynamics");

test.init(0, 0, 27);

// Loud notes and quiet ones, as the gain follows the level
for (const [typeLSB, name, changes] of [
    [
        0x30,
        "Compressor",
        [
            [0x03, 0, "slow recovery"],
            [0x04, 0, "without the makeup gain"],
            [0x05, 3, "post gain +18 dB"]
        ]
    ],
    [
        0x31,
        "Limiter",
        [
            [0x03, 30, "threshold 30"],
            [0x04, 0, "ratio 1:1.5"],
            [0x05, 127, "release 127"],
            [0x06, 3, "post gain +18 dB"]
        ]
    ]
] as const) {
    test.text(name);
    const efx = test.efx(0x01, typeLSB);
    test.chord(60, 127).chord(60, 40);
    for (const [parameter, value, change] of changes) {
        test.text(`${name}, ${change}`);
        efx.setParam(parameter, value);
        test.chord(60, 127).chord(60, 40);
    }
}

export const song = test.make();
