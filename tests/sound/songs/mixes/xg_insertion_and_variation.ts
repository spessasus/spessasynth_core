import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Insertion And Variation", { system: "xg" });

test.init(0, 0, 27);

const play = () => test.riff().wait(480);

test.text("Insertion 1, Distortion")
    .xg(0x03, 0x00, 0x00, [0x49, 0x00])
    .xg(0x03, 0x00, 0x0c, [0]);
play();
test.text("Then the variation, Cross Delay")
    .xg(0x02, 0x01, 0x40, [0x08, 0x00])
    .xg(0x02, 0x01, 0x5a, [0])
    .xg(0x02, 0x01, 0x5b, [0]);
play();
test.text("Insertion 2 between them, Tremolo")
    .xg(0x03, 0x01, 0x00, [0x46, 0x00])
    .xg(0x03, 0x01, 0x0c, [0]);
play();
test.text("The part sends to the reverb").cc(MIDIControllers.reverbDepth, 127);
play();
test.text("Variation as a system effect")
    .xg(0x02, 0x01, 0x5a, [1])
    .cc(MIDIControllers.variationDepth, 127);
play();
test.text("Without the insertions")
    .xg(0x03, 0x00, 0x0c, [127])
    .xg(0x03, 0x01, 0x0c, [127]);
play();

export const song = test.make();
