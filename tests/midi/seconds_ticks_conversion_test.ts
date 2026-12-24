import { expect, test } from "vitest";
import { MIDIBuilder, MIDIMessageTypes } from "../../src";
import { makeSequencer, playFor } from "../utils/run_sequencer";

const LOOP_END = 4321;

const midi = new MIDIBuilder({ timeDivision: 480, initialTempo: 60 });
// 97.3 is no whole number of microseconds per beat
for (const [ticks, tempo] of [
    [480, 240],
    [1001, 97.3],
    [2477, 300],
    [4000, 20]
])
    midi.setTempo(ticks, tempo);
for (const [ticks, text] of [
    [100, "loopStart"],
    [LOOP_END, "loopEnd"]
] as const)
    midi.addEvent(
        ticks,
        0,
        MIDIMessageTypes.marker,
        new TextEncoder().encode(text)
    );
midi.noteOn(0, 0, 0, 60, 100);
midi.noteOff(5000, 0, 0, 60);
midi.flush();

test("the time follows the tempo changes", () => {
    // One beat at 60 BPM, then half a beat at 240 BPM
    expect(midi.midiTicksToSeconds(480)).toBeCloseTo(1, 10);
    expect(midi.midiTicksToSeconds(720)).toBeCloseTo(1.125, 10);
});

test("a tempo of 0 counts as 120 BPM, also for the note times and the sequencer", () => {
    const midi = new MIDIBuilder({ timeDivision: 480, initialTempo: 60 });
    midi.addEvent(480, 0, MIDIMessageTypes.setTempo, [0, 0, 0]);
    midi.noteOn(960, 0, 0, 60, 100);
    midi.noteOff(1440, 0, 0, 60);
    midi.flush();
    // One beat at 60 BPM, then two at 120
    expect(midi.duration).toBe(2);
    expect(midi.getNoteTimes()[0]).toEqual([
        { midiNote: 60, start: 1.5, length: 0.5, velocity: 100 }
    ]);
    const seq = makeSequencer(midi);
    seq.play();
    playFor(seq, 10);
    expect(seq.synth.currentTime).toBeNear(2, 0.01);
});

test("the loop is read", () => {
    expect(midi.loop).toMatchObject({ start: 100, end: LOOP_END });
});

test.each([
    LOOP_END,
    ...midi.tempoChanges.flatMap(({ ticks }) => [ticks - 1, ticks, ticks + 1])
])("tick %i is the same after converting it to seconds and back", (ticks) => {
    // Nothing is before the start
    const expected = Math.max(0, ticks);
    const seconds = midi.midiTicksToSeconds(expected);
    expect(midi.secondsToMIDITicks(seconds)).toBe(expected);
});
