import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Four Insertions", { system: "xg" });

// The held sounds are louder, so they get a lower volume
const parts = [
    {
        program: 27,
        mainVolume: 127,
        key: 48,
        typeMSB: 0x49,
        typeLSB: 0x00,
        name: "Distortion"
    },
    {
        program: 16,
        mainVolume: 50,
        key: 60,
        typeMSB: 0x45,
        typeLSB: 0x00,
        name: "Rotary"
    },
    {
        program: 81,
        mainVolume: 40,
        key: 67,
        typeMSB: 0x48,
        typeLSB: 0x08,
        name: "Phaser 2"
    },
    {
        program: 0,
        mainVolume: 127,
        key: 76,
        typeMSB: 0x01,
        typeLSB: 0x00,
        name: "Hall 1"
    }
];

const playTogether = () => {
    for (const [part, { key }] of parts.entries())
        test.switchChannel(part).noteOn(key, 90);
    test.wait(960);
    for (const [part, { key }] of parts.entries())
        test.switchChannel(part).noteOff(key);
    test.wait(480);
};

for (const [part, options] of parts.entries()) {
    const { program, mainVolume, typeMSB, typeLSB, name } = options;
    test.switchChannel(part).init(0, 0, program, { mainVolume });
    test.text(`Part ${part + 1} through ${name}`)
        .xg(0x03, part, 0x00, [typeMSB, typeLSB])
        .xg(0x03, part, 0x0c, [part]);
    test.riff();
}
test.text("All parts");
playTogether();

for (const [block, address, value, name] of [
    [1, 0x0b, 1, "Rotary, only dry"],
    [2, 0x05, 20, "Phaser 2, negative feedback"],
    [3, 0x0b, 127, "Hall 1, without the dry sound"],
    [0, 0x06, 0, "Distortion, output level 0"]
] as const) {
    test.text(name).xg(0x03, block, address, [value]);
    playTogether();
}

test.text("Part 1 through Rotary, part 2 without an effect")
    .xg(0x03, 0x00, 0x0c, [127])
    .xg(0x03, 0x01, 0x0c, [0]);
playTogether();

export const song = test.make();
