// Messages scheduled with the `time` option, and removing them before their time comes
import { expect, test } from "vitest";
import { MIDIControllers, SpessaSynthProcessor } from "../../src";
import {
    controllerValue,
    makeBank,
    QUANTUM,
    SAMPLE_RATE,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";

const { brightness } = MIDIControllers;
const LATER = 0.05;

/**
 * A synthesizer with a note and a controller scheduled for later.
 */
function scheduled() {
    const synth = synthWith(makeBank(sineSample()));
    synth.processMessages(
        [
            [0xb0, brightness, 100],
            [0x90, 60, 100]
        ],
        { time: LATER }
    );
    return synth;
}

/**
 * Plays until the scheduled messages are due.
 */
function playUntilLater(synth: SpessaSynthProcessor) {
    const left = new Float32Array(QUANTUM);
    const right = new Float32Array(QUANTUM);
    while (synth.currentTime < LATER * 2) synth.process(left, right);
}

const state = (synth: SpessaSynthProcessor) => ({
    brightness: controllerValue(synth, 0, brightness),
    notes: voicesOf(synth, 60).length
});

test("a scheduled message plays when its time comes", () => {
    const synth = scheduled();
    expect(state(synth)).toEqual({ brightness: 64, notes: 0 });
    playUntilLater(synth);
    expect(state(synth)).toEqual({ brightness: 100, notes: 1 });
});

test("clearEventQueue removes all scheduled messages", () => {
    const synth = scheduled();
    synth.clearEventQueue();
    playUntilLater(synth);
    expect(state(synth)).toEqual({ brightness: 64, notes: 0 });
});

test("clearEventQueue leaves the playing notes alone", () => {
    const synth = scheduled();
    synth.processMessage([0x90, 60, 100]);
    synth.clearEventQueue();
    playUntilLater(synth);
    expect(state(synth).notes).toBe(1);
});

test("messages can be scheduled again after clearEventQueue", () => {
    const synth = scheduled();
    synth.clearEventQueue();
    synth.processMessage([0xb0, brightness, 20], { time: LATER });
    playUntilLater(synth);
    expect(state(synth)).toEqual({ brightness: 20, notes: 0 });
});

// The sequencer stops all notes when it pauses, which must not remove what the host has scheduled
test("stopAll keeps the scheduled messages", () => {
    const synth = scheduled();
    synth.stopAll(true);
    playUntilLater(synth);
    expect(state(synth)).toEqual({ brightness: 100, notes: 1 });
});

test("scheduled messages play by their time, and in the order they came in at the same time", () => {
    const synth = new SpessaSynthProcessor(SAMPLE_RATE);
    const played = new Array<number>();
    synth.onEventCall = (e) => {
        if (e.type === "controllerChange") played.push(e.data.value);
    };
    for (const [value, time] of [
        [3, 0.02],
        [5, 0.03],
        [1, 0.01],
        [4, 0.02],
        [2, 0.01],
        [6, 0.03]
    ])
        synth.processMessage([0xb0, brightness, value], { time });
    playUntilLater(synth);
    expect(played).toEqual([1, 2, 3, 4, 5, 6]);
});
