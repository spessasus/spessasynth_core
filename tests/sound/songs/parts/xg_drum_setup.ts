import { MIDITestMaker } from "../../midi_test_maker";
import { MIDIControllers } from "../../../../src";

const test = new MIDITestMaker("XG Drum Setup", { system: "xg", channel: 9 });

const KICK = 36;
const SNARE = 38;
const CLOSED_HAT = 42;
const TOM = 45;
const OPEN_HAT = 46;
const HIGH_TOM = 47;
const CRASH = 49;

const set = (key: number, parameter: number, value: number) =>
    test.xg(0x30, key, parameter, [value]);
const play = (...keys: number[]) => {
    for (const key of keys) test.note(key, 100, 240);
    test.wait(240);
};

test.text("Snare and tom");
play(SNARE, TOM);
// The key, the parameter, the name, the value and what it goes back to
for (const [key, parameter, name, value, next] of [
    [TOM, 0, "Tom an octave up", 76, 64],
    [TOM, 0, "Tom an octave down", 52, 64],
    [SNARE, 2, "Quiet snare", 40, 127],
    [SNARE, 4, "Snare left", 1, 64],
    [SNARE, 4, "Snare right", 127, 64],
    [SNARE, 10, "No snare", 0, 1]
] as const) {
    test.text(name);
    set(key, parameter, value);
    play(SNARE, TOM);
    test.wait(-1);
    set(key, parameter, next).wait(1);
}
// The random numbers are the same every time
test.text("Random pan");
set(SNARE, 4, 0);
play(SNARE, SNARE, SNARE, SNARE, SNARE);

// Two toms with the same pitch add up. If one of them is a few cents off, they beat
const playToms = () =>
    test.noteOn(TOM, 100).note(HIGH_TOM, 100, 480).noteOff(TOM).wait(240);
test.text("Two toms with the same pitch");
set(HIGH_TOM, 0, 62);
playToms();
test.text("One is 40 cents lower");
set(HIGH_TOM, 1, 24);
playToms();

test.text("Crash and kick");
play(CRASH, KICK);
test.text("The kick stops the crash");
set(CRASH, 3, 7);
set(KICK, 3, 7);
play(CRASH, KICK);

// The bank has both hi-hats in one group. A longer decay makes them easier to hear
test.cc(MIDIControllers.decayTime, 127);
const playHats = () =>
    test
        .noteOn(OPEN_HAT, 100)
        .wait(120)
        .note(CLOSED_HAT, 30, 600)
        .noteOff(OPEN_HAT)
        .wait(240);
test.text("The closed hi-hat stops the open one");
playHats();
test.text("The open hi-hat goes on");
set(OPEN_HAT, 3, 5);
playHats();
test.text("A tom");
play(TOM);
test.text("The tom ends at once with its key");
set(TOM, 9, 1);
play(TOM);

test.text("A program change takes everything back").programChangeOnly(0);
playHats();
playToms();

export const song = test.make();
