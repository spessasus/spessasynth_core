import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Reverb Types", { system: "xg" });

test.init(0, 0, 27, { reverbDepth: 127 });
// Dry level 0, so only the reverb plays. It works while the variation is a system effect
test.xg(0x02, 0x01, 0x5a, [1]).xg(0x08, 0x00, 0x11, [0]);

const play = () => test.chord().wait(480);

// Similar types aren't next to each other, so every change can be heard
for (const [typeMSB, typeLSB, name] of [
    [0x01, 0x00, "Hall 1"],
    [0x02, 0x00, "Room 1"],
    [0x01, 0x01, "Hall 2"],
    [0x02, 0x01, "Room 2"],
    [0x03, 0x00, "Stage 1"],
    [0x02, 0x02, "Room 3"],
    [0x03, 0x01, "Stage 2"],
    [0x10, 0x00, "White Room"],
    [0x04, 0x00, "Plate"],
    [0x11, 0x00, "Tunnel"],
    [0x13, 0x00, "Basement"],
    [0x12, 0x00, "Canyon"],
    // The types of GM2
    [0x02, 0x05, "Room S"],
    [0x01, 0x06, "Hall M"],
    [0x02, 0x06, "Room M"],
    [0x01, 0x07, "Hall L"],
    [0x02, 0x07, "Room L"],
    [0x04, 0x07, "GM Plate"]
] as const) {
    test.text(name).xg(0x02, 0x01, 0x00, [typeMSB, typeLSB]);
    play();
}

for (const [address, value, name] of [
    [0x02, 40, "reverb time 40"],
    [0x04, 63, "initial delay 63"],
    [0x12, 1, "only early reflections"],
    [0x06, 34, "low-pass filter 34"],
    [0x05, 28, "high-pass filter 28"]
] as const) {
    test.text(`GM Plate, ${name}`).xg(0x02, 0x01, address, [value]);
    play();
}

test.text("No effect").xg(0x02, 0x01, 0x00, [0x00, 0x00]);
play();

export const song = test.make();
