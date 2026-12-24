import { MIDITestMaker } from "../../midi_test_maker";
import { MIDIControllers } from "../../../../src";

const test = new MIDITestMaker("Two Drum Parts");

const SNARE = 38;
const TOM = 45;

// The kit of channel 10 is on the left, the one of channel 11 on the right
const panKits = () =>
    test
        .switchChannel(10)
        .cc(MIDIControllers.pan, 127)
        .switchChannel(9)
        .cc(MIDIControllers.pan, 1);
const play = () => {
    for (const key of [SNARE, TOM]) {
        test.switchChannel(10).noteOn(key, 100);
        test.switchChannel(9).note(key, 100, 240);
        test.switchChannel(10).noteOff(key);
    }
};

test.text("Only channel 10 has drums");
panKits();
play();
test.text("Channel 11 has drum map 2").gs(0x40, 0x1a, 0x15, [2]);
play();
test.text("Another kit on channel 11").switchChannel(10).programChangeOnly(16);
play();
test.text("Map 1, tom higher").gs(0x41, 0x01, TOM, [84]);
play();
test.text("Map 2, tom lower").gs(0x41, 0x11, TOM, [36]);
play();
test.text("Map 1, quiet snare").gs(0x41, 0x02, SNARE, [40]);
play();
test.text("Map 2, no snare").gs(0x41, 0x18, SNARE, [0]);
play();
test.text("Both have map 1").gs(0x40, 0x1a, 0x15, [1]);
play();
test.text("Map 1, both toms lower").gs(0x41, 0x01, TOM, [36]);
play();

// The first setup is 2 in XG, because 1 is a kit that can't be edited
test.reset("xg");
panKits();
test.text("XG, channel 11 has drum setup 2").xg(0x08, 0x0a, 0x07, [3]);
play();
test.text("Setup 1, tom higher").xg(0x30, TOM, 0x00, [76]);
play();
test.text("Setup 2, tom lower").xg(0x31, TOM, 0x00, [52]);
play();
test.text("Setup 2, quiet snare").xg(0x31, SNARE, 0x02, [40]);
play();
test.text("Channel 11 has setup 1").xg(0x08, 0x0a, 0x07, [2]);
play();
test.text("Setup 1, both snares are quiet").xg(0x30, SNARE, 0x02, [40]);
play();
test.text("Channel 11 can't be edited").xg(0x08, 0x0a, 0x07, [1]);
test.xg(0x30, TOM, 0x00, [40]);
play();

export const song = test.make();
