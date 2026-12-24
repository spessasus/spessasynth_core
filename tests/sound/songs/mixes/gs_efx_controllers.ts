import { GSInsertionControlSources, MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS EFX Controllers");

test.init(0, 0, 16);

test.text("Rotary, the mod wheel sets the speed");
const rotary = test.efx(0x01, 0x22);
rotary.setParam(0x1b, MIDIControllers.modulationWheel).setParam(0x1c, 127);
test.riff().cc(MIDIControllers.modulationWheel, 127).riff().riff();
test.text("Rotary, slow again");
test.cc(MIDIControllers.modulationWheel, 0).riff();

test.programChange(0, 0, 81);
test.text("Auto Wah, channel pressure moves the manual");
const wah = test.efx(0x01, 0x21);
// Low manual, no depth
wah.setParam(0x05, 10).setParam(0x08, 0);
wah.setParam(0x1b, GSInsertionControlSources.channelPressure);
wah.setParam(0x1c, 127);
test.noteOn(48, 100);
for (let pressure = 0; pressure < 128; pressure += 8)
    test.pressure(pressure).wait(60);
test.pressure(0).noteOff(48).wait(240);

// The pitch wheel only moves the effect
test.rpn(0, 0);
test.text("Overdrive, the pitch wheel moves the pan");
const drive = test.efx(0x01, 0x10);
drive.setParam(0x1d, GSInsertionControlSources.pitchBend).setParam(0x1e, 127);
test.noteOn(48, 100);
for (const wheel of [0, 4096, 8192, 12_288, 16_383])
    test.pitch(wheel).wait(240);
test.noteOff(48).pitch(8192).wait(240);

export const song = test.make();
