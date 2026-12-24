import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Bends And Pressure");

test.switchChannel(1).init(0, 0, 81, { mainVolume: 100 });
test.switchChannel(0).init(0, 0, 81, { mainVolume: 100 });
// Channel pressure makes the part louder, polyphonic pressure closes the filter of its key
test.gs(0x40, 0x21, 0x22, [127]).gs(0x40, 0x21, 0x31, [0]);

const KEYS = [48, 55, 64];

// Channel 2 plays the same chord without any of it
const play = (change: (step: number) => void) => {
    for (const channel of [1, 0]) {
        test.switchChannel(channel);
        for (const key of KEYS) test.noteOn(key, 80);
    }
    for (let step = 0; step < 32; step++) {
        change(step);
        test.wait(60);
    }
    change(0);
    for (const channel of [1, 0]) {
        test.switchChannel(channel);
        for (const key of KEYS) test.noteOff(key);
    }
    test.wait(480);
};
const bend = (step: number) => test.pitch(8192 + 128 * step);
const wheel = (step: number) =>
    test.cc(MIDIControllers.modulationWheel, 4 * step);

test.text("Pitch wheel");
play(bend);
test.text("Modulation wheel");
play(wheel);
test.text("Channel pressure");
play((step) => test.pressure(4 * step));
test.text("Polyphonic pressure on one key");
play((step) => test.poly(48, 4 * step));
test.text("All of them");
play((step) => {
    bend(step);
    wheel(step);
    test.pressure(4 * step).poly(48, 4 * step);
});

export const song = test.make();
