import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Rx. Channel Layers");

const OFF = 0x10;

test.switchChannel(9).cc(7, 100);
test.switchChannel(2).init(0, 0, 32);
test.switchChannel(1).init(0, 0, 40);
test.switchChannel(0).init(0, 0, 0).text("One part").riff();
test.text("Part 2 joins channel 1").gs(0x40, 0x12, 0x02, [0]).riff();
test.text("Part 3 joins channel 1").gs(0x40, 0x13, 0x02, [0]).riff();
test.text("All three bend").pitch(16_383).riff().pitch(8192);
test.text("All three change their program").programChangeOnly(81).riff();
test.text("Channel 2 has no part").switchChannel(1).riff();
test.text("Part 1 leaves").switchChannel(0).gs(0x40, 0x11, 0x02, [OFF]).riff();
test.text("Part 2 goes back")
    .gs(0x40, 0x12, 0x02, [1])
    .programChangeOnly(16)
    .switchChannel(1)
    .riff();
test.text("The drums join channel 1")
    .gs(0x40, 0x10, 0x02, [0])
    .switchChannel(0)
    .note(36, 100, 240)
    .note(38, 100, 240)
    .note(41, 100, 240)
    .note(49, 100, 240)
    .wait(480);

test.reset("xg").init(0, 0, 0);
test.switchChannel(1).init(0, 0, 40);
test.switchChannel(0).text("XG, part 2 joins channel 1");
test.xg(0x08, 0x01, 0x04, [0]).riff();
test.text("XG, part 1 leaves").xg(0x08, 0x00, 0x04, [0x7f]).riff();

export const song = test.make();
