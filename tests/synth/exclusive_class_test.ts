// Assertion tests for exclusive classes: a note ends the other notes of its class.
import { expect, test } from "vitest";
import {
    GeneratorTypes,
    MIDIControllers,
    type SpessaSynthProcessor
} from "../../src";
import {
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../utils/render_bank";

const { exclusiveClass } = GeneratorTypes;
const { allNotesOff, monoModeOn, sustainPedal } = MIDIControllers;

// Two zones of the same class for every key
const bank = makeBank(sineSample(), { [exclusiveClass]: 5 }, (zone) => {
    zone.parentInstrument
        .createZone(zone.sample)
        .setGenerator(exclusiveClass, 5);
});
const play = (synth: SpessaSynthProcessor, key: number) => {
    synth.noteOn(0, key, 100);
    return voicesOf(synth, key);
};

// The class ends a voice with a short release of its own
const isCut = (voices: ReturnType<typeof play>) =>
    voices.map((v) => v.overrideReleaseVolEnv !== 0);

test("the voices of one note keep playing until the next note of the class", () => {
    const synth = synthWith(bank);
    const voices = play(synth, 70);
    expect(isCut(voices)).toEqual([false, false]);
    synth.noteOn(0, 72, 100);
    expect(isCut(voices)).toEqual([true, true]);
});

// All Notes Off starts the numbers of the notes again, so the new note could look like the old one
test("a note that the pedal holds ends with the same key, also after All Notes Off", () => {
    const synth = synthWith(bank);
    synth.controllerChange(0, sustainPedal, 127);
    const held = play(synth, 74);
    synth.controllerChange(0, allNotesOff, 0);
    expect(isCut(held)).toEqual([false, false]);
    synth.noteOn(0, 74, 100);
    expect(isCut(held)).toEqual([true, true]);
});

test("a note that the pedal holds ends in mono mode too", () => {
    const synth = synthWith(bank);
    synth.controllerChange(0, sustainPedal, 127);
    const held = play(synth, 46);
    synth.controllerChange(0, monoModeOn, 0);
    expect(isCut(held)).toEqual([false, false]);
    synth.noteOn(0, 42, 100);
    expect(isCut(held)).toEqual([true, true]);
});
