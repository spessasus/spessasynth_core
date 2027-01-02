// Assertion tests for the Modulation Depth Range (RPN 5), which is the amount source of the vibrato from the modulation
// Wheel (SFe 4.0, sections 7.2 and 11.4). The wheel is always at its end here.
import { describe, expect, test } from "vitest";
import {
    GeneratorTypes,
    MIDIControllers,
    MIDIUtils,
    type SpessaSynthProcessor
} from "../../../src";
import {
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../../utils/render_bank";

function setRange(synth: SpessaSynthProcessor, semitones: number, lsb = 0) {
    synth.controllerChange(0, MIDIControllers.registeredParameterMSB, 0);
    synth.controllerChange(0, MIDIControllers.registeredParameterLSB, 5);
    synth.controllerChange(0, MIDIControllers.dataEntryMSB, semitones);
    synth.controllerChange(0, MIDIControllers.dataEntryLSB, lsb);
}

// The vibrato in cents
function play(setup?: (synth: SpessaSynthProcessor) => void) {
    const synth = synthWith(makeBank(sineSample()));
    synth.controllerChange(0, MIDIControllers.modulationWheel, 127);
    setup?.(synth);
    synth.noteOn(0, 69, 100);
    const [voice] = voicesOf(synth, 69);
    return {
        synth,
        depth: () => voice.modulatedGenerators[GeneratorTypes.vibLfoToPitch]
    };
}

test("the default range is 50 cents", () => {
    expect(play().depth()).toBeNear(50, 1);
});

describe("a range of", () => {
    for (const [semitones, cents] of [
        [0, 0],
        [1, 100],
        [16, 1600],
        // The source ends at 16 semitones
        [24, 1600]
    ])
        test(`${semitones} semitones is ${cents} cents`, () => {
            const { depth } = play((synth) => {
                setRange(synth, semitones);
            });
            expect(depth()).toBeNear(cents, cents / 100);
        });
});

test("a playing voice follows the range", () => {
    const { depth, synth } = play();
    setRange(synth, 2);
    expect(depth()).toBeNear(200, 2);
});

describe("the System Exclusive with 5 cents per step", () => {
    const rangeOf = (synth: SpessaSynthProcessor) =>
        synth.midiChannels[0].midiParameters.modulationDepth;
    for (const [name, message, limit] of [
        [
            "of GS (MOD LFO1 PITCH DEPTH)",
            (value) => MIDIUtils.gs(0x40, 0x21, 0x04, [value]),
            127
        ],
        [
            "of XG (MW LFO PMOD DEPTH), which ends at 200 cents,",
            (value) => MIDIUtils.xg(0x08, 0x00, 0x20, [value]),
            40
        ]
    ] satisfies [string, (value: number) => number[], number][])
        test(`${name} stores the closest range that RPN 5 has`, () => {
            const synth = synthWith();
            const withRPN = synthWith();
            const ranges = new Array<number>();
            const expected = new Array<number>();
            for (let value = 0; value < 128; value++) {
                synth.systemExclusive(message(value));
                ranges.push(rangeOf(synth));
                // RPN 5 has 128 steps per semitone
                const steps = Math.round(6.4 * Math.min(value, limit));
                setRange(withRPN, steps >> 7, steps & 127);
                expected.push(rangeOf(withRPN));
            }
            expect(ranges).toEqual(expected);
            expect(ranges[10]).toBe(50);
        });
});
