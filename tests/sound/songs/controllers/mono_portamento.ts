import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Mono Portamento");

test.init(0, 0, 81);

const play = () => {
    // Each note starts before the last one ends, then it goes back to the ones that are still held
    test.noteOn(48, 100).wait(480).noteOn(60, 100).wait(480);
    test.noteOn(72, 100).wait(480).noteOff(72).wait(480);
    test.noteOff(60).wait(480).noteOff(48).wait(240);
    // One after the other
    for (const key of [48, 60, 72]) test.note(key, 100, 360).wait(120);
};

test.text("Mono").cc(MIDIControllers.monoModeOn, 0);
play();
test.text("Mono with portamento")
    .cc(MIDIControllers.portamentoOnOff, 127)
    .cc(MIDIControllers.portamentoTime, 64);
play();
test.text("Poly with portamento").cc(MIDIControllers.polyModeOn, 0);
play();
test.text("Mono without portamento")
    .cc(MIDIControllers.monoModeOn, 0)
    .cc(MIDIControllers.portamentoOnOff, 0);
play();

export const song = test.make();
