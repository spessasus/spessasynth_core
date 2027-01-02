import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Reverb");

test.init(0, 0, 27);

// A chord, then the reverb alone
const play = () => test.chord().wait(480);

// Similar types aren't next to each other, so every change can be heard
const reverb = test.efx(0x01, 0x55);
for (const [type, name] of [
    [0, "Room 1"],
    [2, "Stage 1"],
    [4, "Hall 1"],
    [1, "Room 2"],
    [3, "Stage 2"],
    [5, "Hall 2"]
] as const) {
    test.text(`Reverb, ${name}`);
    reverb.setParam(0x03, type);
    play();
}
test.text("Reverb, damped");
reverb.setParam(0x06, 0);
play();
test.text("Reverb, time 40");
reverb.setParam(0x05, 40);
play();

test.text("Gate Reverb, Normal");
const gate = test.efx(0x01, 0x56);
gate.setParam(0x05, 60);
play();
for (const [type, name] of ["Reverse", "Sweep 1", "Sweep 2"].entries()) {
    test.text(`Gate Reverb, ${name}`);
    gate.setParam(0x03, type + 1);
    play();
}
test.text("Gate Reverb, gate time 10");
gate.setParam(0x05, 10);
play();

export const song = test.make();
