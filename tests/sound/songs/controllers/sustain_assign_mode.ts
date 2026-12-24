import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Sustain Assign Mode");

// The organ sounds for as long as it is held
test.init(0, 0, 16);

// The synth plays limited and full multi alike
for (const [mode, name] of [
    [2, "Full Multi"],
    [0, "Single"],
    [1, "Limited Multi"]
] as const) {
    test.text(name).gs(0x40, 0x11, 0x14, [mode]);
    test.cc(MIDIControllers.sustainPedal, 127);
    for (const velocity of [70, 80, 90, 100, 110])
        test.note(60, velocity, 120).wait(360);
    test.cc(MIDIControllers.sustainPedal, 0).wait(480);
}

export const song = test.make();
