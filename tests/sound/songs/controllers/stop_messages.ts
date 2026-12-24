import { MIDIControllers } from "../../../../src";
import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Stop Messages");

// Strings, which need a moment to fade out
test.init(0, 0, 48);

const KEYS = [48, 60, 67];

for (const pedal of [0, 127]) {
    for (const [controller, name] of [
        [MIDIControllers.allSoundOff, "All Sound Off"],
        [MIDIControllers.allNotesOff, "All Notes Off"],
        [MIDIControllers.monoModeOn, "Mono On"],
        [MIDIControllers.polyModeOn, "Poly On"]
    ] as const) {
        for (const key of KEYS) test.noteOn(key, 100);
        test.cc(MIDIControllers.sustainPedal, pedal).wait(720);
        test.text(`${name}, pedal ${pedal === 0 ? "up" : "down"}`);
        test.cc(controller, 0).wait(480);
        // The keys and the pedal go up at last
        for (const key of KEYS) test.noteOff(key);
        test.cc(MIDIControllers.sustainPedal, 0).wait(480);
    }
}

export const song = test.make();
