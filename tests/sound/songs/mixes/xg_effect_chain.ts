import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("XG Effect Chain", { system: "xg" });

// The part only sends to the variation, which is a system effect
test.init(0, 0, 27, { variationDepth: 127 });
test.xg(0x02, 0x01, 0x5a, [1]);

const play = () => test.riff().wait(960);

test.text("Variation alone, Delay L,C,R");
play();
test.text("Variation into chorus").xg(0x02, 0x01, 0x59, [127]);
play();
test.text("Variation into chorus into reverb").xg(0x02, 0x01, 0x2e, [127]);
play();
test.text("Variation into reverb")
    .xg(0x02, 0x01, 0x59, [0])
    .xg(0x02, 0x01, 0x58, [127]);
play();
test.text("Variation return 0").xg(0x02, 0x01, 0x56, [0]);
play();
test.text("Returns on the left and the right")
    .xg(0x02, 0x01, 0x56, [100])
    .xg(0x02, 0x01, 0x57, [1])
    .xg(0x02, 0x01, 0x0d, [127]);
play();

export const song = test.make();
