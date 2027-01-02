import { RegisteredParameterTypes } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Scale Tuning");

test.switchChannel(1).init(0, 0, 81).switchChannel(0).init(0, 0, 81);

// The cents of every note from C to B, each message takes them from another note on
const CENTS = [-50, 10, 40, -20, 60, -64, 30, -10, 50, -40, 20, 63];
const getCents = (start: number) =>
    CENTS.map((_, note) => CENTS[(start + note) % 12]);
const oneByte = (start: number) => getCents(start).map((c) => c + 64);

const play = (...keys: number[]) => {
    for (const key of keys) test.playPair(key);
};

// Channel 2 stays 70 cents flat, below everything that channel 1 plays. So each tuning beats at its own speed
test.switchChannel(1).rpn(
    RegisteredParameterTypes.fineTuning,
    Math.round(8192 - 70 * 81.92)
);
play(36);

test.text("GS").gs(0x40, 0x11, 0x40, oneByte(0));
play(36, 37, 38);

test.text("XG");
for (const [note, value] of oneByte(3).entries())
    test.xg(0x08, 0x00, 0x41 + note, [value]);
play(39, 40, 41);

// The first three bytes choose the channels, here only channel 1
test.text("MIDI Tuning Standard, one byte per note");
test.sysEx([0x7f, 0x7f, 0x08, 0x08, 0, 0, 1, ...oneByte(6), 0xf7]);
play(42, 43, 44);

test.text("MIDI Tuning Standard, two bytes per note");
const twoBytes = getCents(9).flatMap((cents) => {
    // These go up to 100 cents
    const value = Math.round(8192 + 1.5 * cents * 81.92);
    return [value >> 7, value & 0x7f];
});
test.sysEx([0x7e, 0x7f, 0x08, 0x09, 0, 0, 1, ...twoBytes, 0xf7]);
play(45, 46, 47);

test.switchChannel(1).noteOn(36, 100).switchChannel(0).noteOn(36, 100);
test.wait(480);
test.text("GS, under a held note").gs(0x40, 0x11, 0x40, [64]);
test.wait(960).noteOff(36).switchChannel(1).noteOff(36);

export const song = test.make();
