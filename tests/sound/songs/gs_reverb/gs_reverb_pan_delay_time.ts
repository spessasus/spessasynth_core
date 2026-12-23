import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("GS Reverb Pan Delay Time Test");

// Panning delay
test.gs(0x40, 0x01, 0x30, [7])
    // Level
    .gs(0x40, 0x01, 0x33, [127])
    // Delay feedback
    .gs(0x40, 0x01, 0x35, [0]);

test.init(8, 1, 80, { reverbDepth: 127 });

let time = 0;
while (time <= 128) {
    test.text(`Time = ${time}`)
        // Time
        .gs(0x40, 0x01, 0x34, [Math.min(127, time)])
        .wait(480)
        .noteOn(60, 120)
        .wait(40)
        .noteOff(60)
        .wait(960);
    time += 16;
}

export const song = test.make();
