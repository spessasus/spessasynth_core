import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Effect Chain");

// The part only sends to the chorus
test.init(0, 0, 27, { chorusDepth: 127 });

const play = () => test.riff().wait(960);

test.text("Chorus alone");
play();
test.text("Chorus into delay").gs(0x40, 0x01, 0x40, [127]);
play();
test.text("Chorus into delay into reverb").gs(0x40, 0x01, 0x5a, [127]);
play();
test.text("Chorus into reverb")
    .gs(0x40, 0x01, 0x40, [0])
    .gs(0x40, 0x01, 0x3f, [127]);
play();
test.text("Chorus into delay and reverb").gs(0x40, 0x01, 0x40, [127]);
play();
test.text("Chorus level 0").gs(0x40, 0x01, 0x3a, [0]);
play();

export const song = test.make();
