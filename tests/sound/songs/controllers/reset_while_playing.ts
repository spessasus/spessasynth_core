import { MIDIControllers, type MIDISystem } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Reset While Playing");

// Changes everything it can, a chord sounds during the reset and another one after it
const play = (system: string, reset: () => void) => {
    test.switchChannel(0).programChange(0, 0, 81);
    test.text(`Changes before ${system}`)
        .cc(MIDIControllers.modulationWheel, 127)
        .cc(MIDIControllers.mainVolume, 80)
        .cc(MIDIControllers.pan, 20)
        .cc(MIDIControllers.expression, 90)
        .cc(MIDIControllers.brightness, 40)
        .cc(MIDIControllers.sustainPedal, 127)
        .pitch(12_288);
    test.noteOn(48, 100).noteOn(55, 100).wait(120).noteOff(55).wait(480);
    reset();
    test.noteOff(48).chord(60);
};

play("CC 121", () => {
    test.text("Reset All Controllers")
        .cc(MIDIControllers.resetAllControllers, 0)
        .wait(480);
});
for (const system of ["gs", "xg", "gm", "gm2"] satisfies MIDISystem[])
    play(system.toUpperCase(), () => test.reset(system));

export const song = test.make();
