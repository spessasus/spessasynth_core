// Assertion tests for the sound bank that the reader makes from a tracker module (IT), and the controllers for it.
import { describe, expect, test } from "vitest";
import {
    BasicMIDI,
    type BasicSoundBank,
    GeneratorTypes,
    SongLoader,
    SoundBankLoader
} from "../../src";
import {
    FILTER_CUTOFF_CC,
    FILTER_CUTOFF_FINE_CC,
    FILTER_RESONANCE_CC,
    FILTER_RESONANCE_FINE_CC
} from "../../src/tracker/tracker_midi_track";
import { buildITFile } from "../utils/it_file_builder";
import { readBackSF2 } from "../utils/read_back";
import { synthWith, voicesOf } from "../utils/render_bank";
import { makeSequencer, playFor } from "../utils/run_sequencer";

const midi = SongLoader.fromArrayBuffer(buildITFile().buffer, "test.it");
const file = midi.embeddedSoundBank!;
const bank = SoundBankLoader.fromArrayBuffer(file);

const attenuationIn = ({ instruments }: BasicSoundBank) =>
    instruments[0].globalZone.getGenerator(
        GeneratorTypes.initialAttenuation,
        null
    );

test("it is an SFe bank", () => {
    expect(bank.type).toBe("sfe");
});

// SF2 has 2.5 times the value
test("it has the attenuation of the module, also after it was SF2", () => {
    expect(attenuationIn(bank)).toBe(39);
    expect(attenuationIn(readBackSF2(bank))).toBe(39);
});

test("an RMI file made from the module has the same bank", () => {
    const rmi = midi.writeRMIDI(file, { correctBankOffset: false });
    expect(BasicMIDI.fromArrayBuffer(rmi).embeddedSoundBank).toEqual(file);
});

// Plays a module until its first note and returns the generators of the voice
function playNote(...module: Parameters<typeof buildITFile>) {
    const { buffer } = buildITFile(...module);
    const seq = makeSequencer(SongLoader.fromArrayBuffer(buffer, "test.it"));
    seq.play();
    const voices = () => voicesOf(seq.synth, 60);
    playFor(seq, 1, () => voices().length > 0);
    return voices()[0].modulatedGenerators;
}

describe("the first note of a module", () => {
    test("can be completely on one side", () => {
        for (const [pan, expected] of [
            [0, -500],
            [32, 0],
            [64, 500]
        ])
            expect(playNote(undefined, pan)[GeneratorTypes.pan]).toBe(expected);
    });

    test("starts at the sample offset of its effects", () => {
        const generators = playNote(
            [
                // SA1 and then O12 with the note, so the offset is 0x1_12_00
                [0x81, 8, 19, 0xa1],
                [0x81, 11, 60, 1, 15, 0x12]
            ],
            undefined,
            0x2_00_00
        );
        const start =
            Math.trunc(generators[GeneratorTypes.startAddrsOffset]) +
            Math.trunc(generators[GeneratorTypes.startAddrsCoarseOffset]) *
                32_768;
        // One point early, because the largest amount is one below 32768
        expect(start).toBe(0x1_12_00 - 1);
    });
});

// The high and the low 7 bits have their own controllers
describe("the filter has 14 bits", () => {
    const synth = synthWith(bank);
    synth.noteOn(0, 60, 127);
    const [{ modulatedGenerators }] = voicesOf(synth, 60);
    for (const [name, controller, fine, generator, start, range] of [
        [
            "cutoff",
            FILTER_CUTOFF_CC,
            FILTER_CUTOFF_FINE_CC,
            GeneratorTypes.initialFilterFc,
            13_500,
            -8960
        ],
        [
            "resonance",
            FILTER_RESONANCE_CC,
            FILTER_RESONANCE_FINE_CC,
            GeneratorTypes.initialFilterQ,
            0,
            512
        ]
    ] as const)
        test(`for the ${name}`, () => {
            for (const value of [1, 127, 128, 10_000, 16_383]) {
                synth.controllerChange(0, controller, value >> 7);
                synth.controllerChange(0, fine, value & 0x7f);
                expect(modulatedGenerators[generator], `at ${value}`).toBeNear(
                    start + (range * value) / 16_384,
                    1
                );
            }
        });
});
