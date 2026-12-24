import { MIDITestMaker } from "../../midi_test_maker";

const test = new MIDITestMaker("Tempo Changes");

test.init(0, 0, 27, { reverbDepth: 40 });

for (const bpm of [120, 60, 240, 90]) {
    test.text(`${bpm} BPM`).tempo(bpm);
    test.riff();
}

// A step for every sixteenth note
test.text("Faster and faster");
for (let step = 0; step < 32; step++)
    test.tempo(60 + 8 * step).note(48 + (step % 12), 100, 120);
test.text("Slower and slower");
for (let step = 0; step < 32; step++)
    test.tempo(308 - 8 * step).note(60 - (step % 12), 100, 120);

test.programChangeOnly(16);
test.text("Changes while the notes go on").tempo(120);
for (const bpm of [30, 480, 80]) {
    test.noteOn(60, 100).wait(240);
    test.tempo(bpm).wait(240);
    test.noteOff(60).tempo(120).wait(240);
}

export const song = test.make();
