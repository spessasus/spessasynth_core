// Assertion tests for the fade in, the waveform and the start phase of the LFOs, measured on a tremolo.
import { describe, expect, test } from "vitest";
import { type GeneratorType, GeneratorTypes } from "../../../src";
import { levelDb } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { testStorage } from "../../utils/read_back";

const WINDOW = 0.01;

// The level in dB of each 10 ms
function levels(left: Float32Array, from: number, to: number) {
    const out = new Array<number>();
    for (let t = from; t + WINDOW <= to; t += WINDOW)
        out.push(levelDb(left, t, t + WINDOW));
    return out;
}
const swing = (left: Float32Array, from: number, to: number) => {
    const all = levels(left, from, to);
    return Math.max(...all) - Math.min(...all);
};
const biggestStep = (left: Float32Array) => {
    const all = levels(left, 0.05, 1);
    return Math.max(...all.slice(1).map((v, i) => Math.abs(v - all[i])));
};

const play = (generators: Partial<Record<GeneratorType, number>>) =>
    renderLeft(makeBank(sineSample(), generators), note(0), 2);
const STEADY_LEVEL = levelDb(await play({}), 0.05, 0.2);

for (const [name, lfo] of [
    [
        "the modulation LFO",
        {
            frequency: GeneratorTypes.freqModLFO,
            toVolume: GeneratorTypes.modLfoToVolume,
            fade: GeneratorTypes.fadeModLFO,
            waveform: GeneratorTypes.modLfoWaveform,
            phase: GeneratorTypes.modLfoStartPhase
        }
    ],
    [
        "the vibrato LFO",
        {
            frequency: GeneratorTypes.freqVibLFO,
            toVolume: GeneratorTypes.vibLfoToVolume,
            fade: GeneratorTypes.fadeVibLFO,
            waveform: GeneratorTypes.vibLfoWaveform,
            phase: GeneratorTypes.vibLfoStartPhase
        }
    ]
] as const)
    describe(name, async () => {
        // About 4 Hz, 12 dB up and down
        const tremolo: Partial<Record<GeneratorType, number>> = {
            [lfo.frequency]: -1238,
            [lfo.toVolume]: 120
        };
        const plain = await play(tremolo);

        test("fades in over a second", async () => {
            const faded = await play({ ...tremolo, [lfo.fade]: 0 });
            expect(swing(faded, 0, 0.25)).toBeLessThan(
                0.4 * swing(plain, 0, 0.25)
            );
            expect(swing(faded, 1.25, 1.75)).toBeNear(
                swing(plain, 1.25, 1.75),
                1
            );
        });

        test("jumps as a sawtooth, with the same depth", async () => {
            const sawtooth = await play({ ...tremolo, [lfo.waveform]: 1 });
            expect(biggestStep(plain)).toBeLessThan(4);
            expect(biggestStep(sawtooth)).toBeGreaterThan(10);
            expect(swing(sawtooth, 0.05, 1)).toBeNear(swing(plain, 0.05, 1), 2);
        });

        // A positive depth gets louder first by default
        test("starts at its phase", async () => {
            const levelAt = (left: Float32Array, from: number, to: number) =>
                levelDb(left, from, to) - STEADY_LEVEL;
            expect(levelAt(plain, 0.02, 0.05)).toBeGreaterThan(2);
            const opposite = await play({ ...tremolo, [lfo.phase]: 180 });
            expect(levelAt(opposite, 0.02, 0.05)).toBeLessThan(-2);
            const top = await play({ ...tremolo, [lfo.phase]: 90 });
            expect(levelAt(top, 0, 0.01)).toBeGreaterThan(8);
        });
    });

const stored: Partial<Record<GeneratorType, number>> = {
    [GeneratorTypes.fadeVibLFO]: 100,
    [GeneratorTypes.fadeModLFO]: -100,
    [GeneratorTypes.vibLfoWaveform]: 1,
    [GeneratorTypes.modLfoWaveform]: 1,
    [GeneratorTypes.vibLfoStartPhase]: 45,
    [GeneratorTypes.modLfoStartPhase]: 300
};
testStorage(
    makeBank(sineSample(), stored),
    Object.keys(stored).map(Number) as GeneratorType[]
);
