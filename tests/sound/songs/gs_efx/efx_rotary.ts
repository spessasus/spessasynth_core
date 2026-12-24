import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("EFX Rotary");

test.init(0, 0, 16);

test.text("Rotary, slow");
const efx = test.efx(0x01, 0x22);
test.riff().riff();
test.text("Rotary, fast");
efx.setParam(0x0d, 127);
test.riff().riff().riff();
test.text("Rotary, slow again");
efx.setParam(0x0d, 0);
test.riff().riff();
test.text("Rotary, only the high rotor");
efx.setParam(0x06, 0);
test.riff();
test.text("Rotary, separation 0");
efx.setParam(0x0b, 0);
test.riff();

export const song = test.make();
