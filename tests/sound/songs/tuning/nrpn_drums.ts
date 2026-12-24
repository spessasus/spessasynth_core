import {
    MIDIControllers,
    NonRegisteredParameterTypesMSB
} from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("NRPN Drums", { channel: 9 });

const set = (
    parameter: "drumPitch" | "drumPitchFine" | "drumLevel" | "drumPan",
    key: number,
    value: number
) =>
    test
        .text(`${parameter} of key ${key} = ${value}`)
        .nrpn((NonRegisteredParameterTypesMSB[parameter] << 7) | key, value);

const SNARE = 38;
const LOW_TOM = 45;
const HIGH_TOM = 47;

test.text("Unchanged").note(SNARE, 100, 240).wait(240);
for (const pan of [1, 127, 30, 100])
    set("drumPan", SNARE, pan).note(SNARE, 100, 240).wait(240);
// It adds up with the pan of the part
test.text("Pan 30").cc(MIDIControllers.pan, 30);
for (const pan of [100, 40])
    set("drumPan", SNARE, pan).note(SNARE, 100, 240).wait(240);
test.text("Pan 64").cc(MIDIControllers.pan, 64);
// The random numbers are the same every time
set("drumPan", SNARE, 0);
for (let i = 0; i < 8; i++) test.note(SNARE, 100, 240).wait(240);

// Two toms with the same pitch add up. If one of them is a few cents off, they beat
const playToms = () =>
    test
        .noteOn(LOW_TOM, 100)
        .note(HIGH_TOM, 100, 480)
        .noteOff(LOW_TOM)
        .wait(240);
test.text("Two toms");
playToms();
set("drumPitch", LOW_TOM, 68);
playToms();
for (const cents of [84, 104, 50, 0]) {
    set("drumPitchFine", LOW_TOM, cents);
    playToms();
}
for (const level of [30, 127]) {
    set("drumLevel", HIGH_TOM, level);
    playToms();
}

export const song = test.make();
