import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Sound Controllers");

const play = (
    controller: (typeof MIDIControllers)[
        | "filterResonance"
        | "brightness"
        | "attackTime"
        | "releaseTime"
        | "decayTime"
        | "vibratoRate"],
    name: string,
    values: number[],
    key = 48
) => {
    test.text(`${name} unchanged`).note(key, 100, 840).wait(360);
    for (const value of values) {
        test.text(`${name} ${value}`).cc(controller, value);
        test.note(key, 100, 840).wait(360);
    }
    test.cc(controller, 64);
};

// This sound has a filter with an envelope. Values below 64 don't lower the resonance
test.init(0, 0, 56);
play(MIDIControllers.filterResonance, "Resonance", [90, 127]);
play(MIDIControllers.brightness, "Brightness", [20, 100]);
// The strings start and end slowly
test.init(0, 0, 48);
play(MIDIControllers.attackTime, "Attack", [20, 90]);
play(MIDIControllers.releaseTime, "Release", [20, 125]);
// Only the drums have a decay
test.switchChannel(9);
play(MIDIControllers.decayTime, "Decay", [30, 124], 57);
// The vibrato rate only counts when the controller matrix is on, here channel pressure moves the pitch.
// The synth ignores the depth and the delay, CC 77 and 78
test.switchChannel(0).init(0, 0, 81);
test.gs(0x40, 0x21, 0x24, [127]).pressure(127);
play(MIDIControllers.vibratoRate, "Vibrato rate", [20, 40]);

export const song = test.make();
