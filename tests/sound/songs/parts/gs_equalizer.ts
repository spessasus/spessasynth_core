import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Equalizer");

// A narrow pulse has strong overtones, so both ends of the equalizer can be heard
test.switchChannel(1).init(0, 0, 16);
test.switchChannel(0).init(0, 3, 81).text("Flat").chord(36);

for (const [name, address, frequencies, key] of [
    ["Low", 0x00, ["200 Hz", "400 Hz"], 36],
    ["High", 0x02, ["3 kHz", "6 kHz"], 84]
] as const) {
    for (const [i, frequency] of frequencies.entries()) {
        test.gs(0x40, 0x02, address, [i]);
        for (const gain of [52, 58, 64, 70, 76])
            test.text(`${name} gain at ${frequency} = ${gain - 64} dB`)
                .gs(0x40, 0x02, address + 1, [gain])
                .note(key, 100, 360)
                .wait(120);
    }
    test.gs(0x40, 0x02, address + 1, [64]);
}

test.text("Low and high")
    .gs(0x40, 0x02, 0x01, [76])
    .gs(0x40, 0x02, 0x03, [76])
    .playPair(36, 48);
test.text("Part 1 without it").gs(0x40, 0x41, 0x20, [0]).playPair(36, 48);
test.text("Both parts without it").gs(0x40, 0x42, 0x20, [0]).playPair(36, 48);
test.text("Part 1 with it again").gs(0x40, 0x41, 0x20, [1]).playPair(36, 48);
test.reset("gs").programChange(0, 3, 81).chord(36);

export const song = test.make();
