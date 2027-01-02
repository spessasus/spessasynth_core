import { MIDIControllers } from "../../../../src";
import { splitmix32 } from "../../../../src/utils/other";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Random XG Effects", { system: "xg" });

const random = splitmix32(4502);
const pick = (count: number) => Math.floor(random() * count);

const REVERBS = [
    0x01_00, 0x01_01, 0x02_00, 0x02_01, 0x02_02, 0x03_00, 0x03_01, 0x04_00,
    0x10_00, 0x11_00, 0x12_00, 0x13_00
];
const CHORUSES = [
    0x41_00, 0x41_01, 0x41_02, 0x41_08, 0x42_00, 0x42_01, 0x42_02, 0x42_08,
    0x43_00, 0x43_01, 0x43_08
];
const OTHERS = [
    0x05_00, 0x06_00, 0x07_00, 0x08_00, 0x09_00, 0x09_01, 0x0a_00, 0x0b_00,
    0x14_00, 0x14_01, 0x14_02, 0x44_00, 0x45_00, 0x46_00, 0x47_00, 0x48_00,
    0x48_08, 0x49_00, 0x4a_00, 0x4b_00, 0x4c_00, 0x4d_00, 0x4e_00
];
const ALL_TYPES = [...REVERBS, ...CHORUSES, ...OTHERS];

// The keys of the three parts, from the lowest one
const KEYS = [0, 16, 31];

for (const [part, program] of [27, 16, 81].entries())
    test.switchChannel(part).init(0, 0, program, { mainVolume: 90 });

// Another mix of types and sends every second
for (let second = 0; second < 30; second++) {
    const types = [
        REVERBS[pick(REVERBS.length)],
        CHORUSES[pick(CHORUSES.length)],
        ALL_TYPES[pick(ALL_TYPES.length)],
        ALL_TYPES[pick(ALL_TYPES.length)]
    ];
    const names = types.map((type) => type.toString(16).padStart(4, "0"));
    const [reverb, chorus, variation, insertion] = types.map((type) => [
        type >> 8,
        type & 0x7f
    ]);
    // The variation is a system effect or an insertion effect of part 3
    const connection = pick(2);
    test.text(
        `Reverb ${names[0]}, chorus ${names[1]}, variation ${names[2]}, connection ${connection}, insertion ${names[3]}`
    )
        .xg(0x02, 0x01, 0x00, reverb)
        .xg(0x02, 0x01, 0x20, chorus)
        .xg(0x02, 0x01, 0x2e, [pick(128)])
        .xg(0x02, 0x01, 0x40, variation)
        .xg(0x02, 0x01, 0x58, [pick(128)])
        .xg(0x02, 0x01, 0x59, [pick(128)])
        .xg(0x02, 0x01, 0x5a, [connection])
        .xg(0x02, 0x01, 0x5b, [2])
        .xg(0x03, 0x00, 0x00, insertion)
        .xg(0x03, 0x00, 0x0c, [0]);

    const lowest = 48 + pick(12);
    for (const [part, key] of KEYS.entries()) {
        test.switchChannel(part)
            .cc(MIDIControllers.reverbDepth, pick(128))
            .cc(MIDIControllers.chorusDepth, pick(128))
            .cc(MIDIControllers.variationDepth, pick(128))
            .noteOn(lowest + key, 90);
    }
    test.wait(720);
    for (const [part, key] of KEYS.entries())
        test.switchChannel(part).noteOff(lowest + key);
    test.wait(240);
}

export const song = test.make();
