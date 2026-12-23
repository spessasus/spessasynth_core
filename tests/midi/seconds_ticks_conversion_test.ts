import { expect, test } from "vitest";
import { MIDIBuilder, MIDIMessageTypes } from "../../src";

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
