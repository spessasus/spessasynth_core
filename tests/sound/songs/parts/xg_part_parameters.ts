import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Part Parameters", { system: "xg" });

const set = (address: number, value: number) =>
    test.xg(0x08, 0x00, address, [value]);

test.text("Program 56 through the part");
set(0x03, 56).chord();

// The address, the name, the value and what it goes back to
for (const [address, name, value, next] of [
    [0x0b, "Volume 40", 40, 100],
    [0x0e, "Pan left", 1, 64],
    [0x0e, "Pan right", 127, 64],
    [0x08, "Note shift, an octave up", 76, 64],
    [0x0c, "Velocity sense depth 32", 32, 64],
    [0x0d, "Velocity sense offset 40", 40, 64],
    [0x18, "Cutoff down", 20, 64],
    [0x18, "Cutoff up", 100, 64],
    [0x19, "Resonance up", 127, 64],
    [0x1a, "Slower attack", 127, 64],
    [0x1c, "Slower release", 127, 64]
] as const) {
    test.text(name);
    set(address, value).chord().wait(-1);
    set(address, next).wait(1);
}

// The random numbers are the same every time
test.text("Random pan");
set(0x0e, 0);
for (let i = 0; i < 8; i++) test.note(60, 100, 120).wait(120);
set(0x0e, 64);

// Only the crash has a decay
const CRASH = 49;
test.text("Crash").switchChannel(9).note(CRASH, 100).wait(480);
test.text("Crash with a faster decay").xg(0x08, 0x09, 0x1b, [30]);
test.note(CRASH, 100).wait(480).switchChannel(0);

test.text("Vibrato from the channel pressure");
set(0x50, 127).pressure(127).chord();
test.text("Slower vibrato");
set(0x15, 44).chord();
set(0x50, 0).pressure(0);
test.text("Bend range 12");
set(0x23, 76).pitch(16_383).chord();
test.pitch(8192);

// Two notes at once, then the first one again
const playNotes = () =>
    test
        .noteOn(48, 100)
        .wait(240)
        .note(64, 100, 240)
        .note(48, 100, 240)
        .noteOff(48)
        .wait(240);
set(0x03, 81).text("Poly");
playNotes();
test.text("Mono");
set(0x05, 0);
playNotes();
test.text("Mono with portamento");
set(0x67, 1);
set(0x68, 60);
playNotes();
set(0x67, 0);
set(0x05, 1);
test.text("Same note number key on assign, single");
set(0x06, 0);
playNotes();

test.text("Bank MSB 1 through the part");
set(0x01, 1);
set(0x03, 80).chord();
test.text("Bank LSB 6 through the part");
set(0x01, 0);
set(0x02, 6);
set(0x03, 80).chord();

export const song = test.make();
