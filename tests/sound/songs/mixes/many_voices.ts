import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Many Voices");

const BASS = 0;
const DRUMS = 9;
const KEYS = [48, 52, 55, 60, 64, 67, 72, 76, 79, 84, 88, 91];

const forStrings = (play: (channel: number) => void) => {
    for (let channel = 1; channel < 16; channel++) {
        if (channel === DRUMS) continue;
        test.switchChannel(channel);
        play(channel);
    }
};

test.init(0, 0, 81);
// Soft and dark, so the bass and the cymbal can be heard
forStrings(() =>
    test.init(0, 0, 48, { mainVolume: 20, reverbDepth: 20, brightness: 40 })
);

// The strings take two voices for each key, so 14 of these chords need 336 of the 350 voices
const start = () => {
    test.text("A quiet bass").switchChannel(BASS).noteOn(28, 40).wait(480);
    test.text("336 more voices");
    forStrings(() => {
        for (const key of KEYS) test.noteOn(key, 100);
    });
    test.wait(960);
};

// One note after the other, so each one takes the least important voice
const goOver = () => {
    test.switchChannel(1);
    for (const key of KEYS) test.wait(10).noteOn(key + 1, 100);
    test.wait(1200);
};

start();
test.text("A cymbal").switchChannel(DRUMS).noteOn(57, 70).wait(120);
test.text("Over the limit, the bass goes and the cymbal stays");
goOver();

test.text("All notes end").switchChannel(BASS).noteOff(28);
for (const key of KEYS) test.switchChannel(1).noteOff(key + 1);
forStrings(() => {
    for (const key of KEYS) test.noteOff(key);
});
test.wait(960);

start();
test.text("Over the limit, released strings go and the bass stays");
forStrings((channel) => {
    if (channel < 4) for (const key of KEYS) test.noteOff(key);
});
goOver();

export const song = test.make();
