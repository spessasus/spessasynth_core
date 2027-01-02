import { MIDITestMaker } from "../../midi_test_maker";
import { MIDIControllers, type MIDISystem } from "../../../../src";

const test = new MIDITestMaker("System Switch");

// The same messages mean something else in every system
function play(system: MIDISystem) {
    test.switchChannel(0);
    // Only GS looks for a similar sound if the bank doesn't have these numbers. GM has no banks at all
    for (const [msb, lsb] of [
        [16, 3],
        [8, 3],
        [1, 6]
    ])
        test.programChange(msb, lsb, 80).note(60, 100, 360).wait(120);
    test.text(`${system}, the cutoff NRPN`).nrpn(0xa0, 0);
    test.note(60, 100, 360).wait(120);
    // The drum banks of XG and GM2 turn channel 11 into a drum part. Channel 10 turns melodic only in GM2
    for (const [channel, msb] of [
        [10, 127],
        [10, 0],
        [10, 120],
        [9, 0]
    ]) {
        test.switchChannel(channel).programChange(msb, 0, 0);
        test.note(38, 100, 240).note(36, 100, 240);
    }
}

play("gs");
for (const system of ["xg", "gm2", "gm", "gs"] as const) {
    // The reset takes this back too
    test.text("Changed controllers").switchChannel(0);
    test.cc(MIDIControllers.pan, 0).pitch(16_383).chord();
    test.reset(system);
    play(system);
}

export const song = test.make();
