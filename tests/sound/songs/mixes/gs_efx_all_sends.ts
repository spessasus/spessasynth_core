import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS EFX All Sends");

test.init(0, 0, 27);

const play = () => test.riff().wait(960);

test.text("Overdrive alone");
const efx = test.efx(0x01, 0x10);
play();
test.text("Into reverb");
efx.setParam(0x17, 127);
play();
test.text("Into chorus");
efx.setParam(0x17, 0).setParam(0x18, 127);
play();
test.text("Into delay");
efx.setParam(0x18, 0).setParam(0x19, 127);
play();
test.text("Into all of them");
efx.setParam(0x17, 127).setParam(0x18, 127);
play();

export const song = test.make();
