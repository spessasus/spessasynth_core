import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Portamento");

const play = (...keys: number[]) => {
    for (const key of keys) test.note(key, 100, 960).wait(120);
};

test.init(0, 0, 81);
test.text("Fast")
    .cc(MIDIControllers.portamentoOnOff, 127)
    .cc(MIDIControllers.portamentoTime, 40);
play(48, 72, 48);
test.text("Time 0 doesn't glide").cc(MIDIControllers.portamentoTime, 0);
play(72);
test.text("Slow").cc(MIDIControllers.portamentoTime, 80);
play(60, 48);
test.text("Switched off").cc(MIDIControllers.portamentoOnOff, 0);
play(72, 48);
// CC 84 works without the switch, but only for the next note
test.text("CC 84, from key 72").cc(MIDIControllers.portamentoControl, 72);
play(60, 48);

// In XG the first note glides too, from key 60
test.reset("xg").init(0, 0, 81);
test.text("XG, the first note")
    .cc(MIDIControllers.portamentoOnOff, 127)
    .cc(MIDIControllers.portamentoTime, 80);
play(48);

export const song = test.make();
