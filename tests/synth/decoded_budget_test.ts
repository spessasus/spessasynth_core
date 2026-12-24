// Assertion tests for SynthProcessorOptions.decodedSampleBudget, the memory for decoded samples.
import { describe, expect, test } from "vitest";
import {
    BasicInstrument,
    BasicPreset,
    BasicSoundBank,
    EmptySample,
    SoundBankLoader,
    SpessaSynthProcessor
} from "../../src";
import { encodeVorbis } from "../utils/encode_vorbis";
import { loudest } from "../utils/measure_audio";
import { QUANTUM, SAMPLE_RATE } from "../utils/render_bank";

const PROGRAMS = 12;
// A sample has one second, so two of them fit and a third one doesn't
const BUDGET = 3 * SAMPLE_RATE * Float32Array.BYTES_PER_ELEMENT - 1;

await BasicSoundBank.ready;

// Each program plays its own compressed sample
const bank = new BasicSoundBank();
for (let program = 0; program < PROGRAMS; program++) {
    const step = (2 * Math.PI * 110 * (program + 1)) / SAMPLE_RATE;
    const wave = new Float32Array(SAMPLE_RATE);
    for (let i = 0; i < wave.length; i++) wave[i] = 0.5 * Math.sin(step * i);
    const sample = new EmptySample();
    sample.name = `Sine ${program}`;
    sample.setRawData(await encodeVorbis([wave], SAMPLE_RATE), SAMPLE_RATE);
    const instrument = new BasicInstrument();
    instrument.createZone(sample);
    const preset = new BasicPreset(bank);
    preset.program = program;
    preset.createZone(instrument);
    bank.addSamples([sample]);
    bank.addInstruments([instrument]);
    bank.addPresets([preset]);
}
bank.flush();
const file = bank.writeSF3();

// Plays two programs at a time and all of them twice, so that released samples play again
function play(decodedSampleBudget?: number) {
    // Nothing is decoded in a new bank
    const { presets, samples } = SoundBankLoader.fromArrayBuffer(file);
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        decodedSampleBudget,
        effectsEnabled: false
    });
    synth.soundBankManager.addSoundBank(presets[0].parentSoundBank, "main");
    const steps = 2 * PROGRAMS;
    const quanta = 40;
    const left = new Float32Array(steps * quanta * QUANTUM);
    const right = new Float32Array(left.length);
    let mostBytes = 0;
    for (let i = 0; i < left.length; i += QUANTUM) {
        if (i % (quanta * QUANTUM) === 0) {
            const program = i / (quanta * QUANTUM);
            for (const channel of [0, 1]) {
                synth.noteOff(channel, 60);
                synth.programChange(
                    channel,
                    (program + channel * 5) % PROGRAMS
                );
                synth.noteOn(channel, 60, 100);
            }
        }
        synth.process(left, right, i, QUANTUM);
        mostBytes = Math.max(mostBytes, synth.decodedSampleBytes);
    }
    return {
        left,
        mostBytes,
        decoded: samples.filter((sample) => sample.releaseDecoded()).length
    };
}

const free = play();

test("without a budget all samples stay decoded, and their size isn't counted", () => {
    expect(free.decoded).toBe(PROGRAMS);
    expect(free.mostBytes).toBe(0);
});

describe("with a budget", () => {
    const limited = play(BUDGET);

    test("only the last samples stay decoded", () => {
        expect(limited.decoded).toBe(2);
    });

    test("their size stays under it", () => {
        expect(limited.mostBytes).toBeGreaterThan(0);
        expect(limited.mostBytes).toBeLessThanOrEqual(BUDGET);
    });

    test("the sound is the same", () => {
        expect(loudest(free.left, 0, 0.1)).toBeGreaterThan(0.02);
        expect(limited.left).toEqual(free.left);
    });
});

test("the samples of a removed bank don't count, unless it's still there under another ID", () => {
    const sameBank = SoundBankLoader.fromArrayBuffer(file);
    const synth = new SpessaSynthProcessor(SAMPLE_RATE, {
        decodedSampleBudget: BUDGET
    });
    const { soundBankManager } = synth;
    soundBankManager.addSoundBank(sameBank, "main");
    soundBankManager.addSoundBank(sameBank, "other");
    synth.noteOn(0, 60, 100);
    const oneSample = SAMPLE_RATE * Float32Array.BYTES_PER_ELEMENT;
    expect(synth.decodedSampleBytes).toBe(oneSample);
    soundBankManager.deleteSoundBank("other");
    expect(synth.decodedSampleBytes).toBe(oneSample);
    soundBankManager.deleteSoundBank("main");
    expect(synth.decodedSampleBytes).toBe(0);
});
