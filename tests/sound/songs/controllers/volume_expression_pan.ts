import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Volume Expression Pan");

test.init(0, 0, 16);

const set = (volume: number, expression: number, pan: number) => {
    test.text(`Volume ${volume}, expression ${expression}, pan ${pan}`)
        .cc(MIDIControllers.mainVolume, volume)
        .cc(MIDIControllers.expression, expression)
        .cc(MIDIControllers.pan, pan);
    return test.wait(480);
};

test.noteOn(48, 100).noteOn(55, 100);
for (const volume of [127, 90, 50])
    for (const expression of [127, 80, 40])
        for (const pan of [0, 40, 100]) set(volume, expression, pan);
set(0, 127, 64);
set(127, 127, 64);
set(127, 0, 64);
test.noteOff(48).noteOff(55).wait(240);

test.text("All of them move at once").noteOn(48, 100).noteOn(55, 100);
for (let i = 0; i < 128; i++) {
    test.cc(MIDIControllers.mainVolume, 127 - i)
        .cc(MIDIControllers.expression, i)
        .cc(MIDIControllers.pan, i)
        .wait(30);
}
test.noteOff(48).noteOff(55);

export const song = test.make();
