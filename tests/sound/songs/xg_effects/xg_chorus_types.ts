import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Chorus Types", { system: "xg" });

test.init(0, 0, 81, { chorusDepth: 127 });

// Similar types aren't next to each other, so every change can be heard
for (const [typeMSB, typeLSB, name] of [
    [0x41, 0x00, "Chorus 1"],
    [0x43, 0x00, "Flanger 1"],
    [0x42, 0x00, "Celeste 1"],
    [0x41, 0x01, "Chorus 2"],
    [0x43, 0x01, "Flanger 2"],
    [0x42, 0x01, "Celeste 2"],
    [0x41, 0x02, "Chorus 3"],
    [0x43, 0x08, "Flanger 3"],
    [0x42, 0x02, "Celeste 3"],
    [0x41, 0x08, "Chorus 4"],
    [0x42, 0x08, "Celeste 4"],
    // The types of GM2
    [0x41, 0x03, "GM Chorus 1"],
    [0x43, 0x07, "GM Flanger"],
    [0x41, 0x04, "GM Chorus 2"],
    [0x41, 0x05, "GM Chorus 3"],
    [0x41, 0x06, "GM Chorus 4"],
    [0x41, 0x07, "Feedback Chorus"]
] as const) {
    test.text(name).xg(0x02, 0x01, 0x20, [typeMSB, typeLSB]);
    test.chord();
}

for (const [address, value, name] of [
    [0x22, 60, "faster"],
    [0x23, 127, "depth 127"],
    [0x24, 64, "without feedback"],
    [0x25, 40, "delay offset 40"],
    [0x28, 76, "low gain +12 dB"],
    [0x2a, 52, "high gain -12 dB"]
] as const) {
    test.text(`Feedback Chorus, ${name}`).xg(0x02, 0x01, address, [value]);
    test.chord();
}

test.text("No effect").xg(0x02, 0x01, 0x20, [0x00, 0x00]);
test.chord();

export const song = test.make();
