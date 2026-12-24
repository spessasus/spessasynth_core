// Plays tones through the XG effect blocks, for the tests in this folder
import { describe, expect, test } from "vitest";
import {
    DefaultXGChorus,
    DefaultXGInsertion,
    DefaultXGReverb,
    DefaultXGVariation,
    type XGEffectBlock
} from "../../../src";
import { XG_EFFECT_TYPES } from "../../../src/synthesizer/audio_engine/effects/xg/implementation/dsp/effect_list";
import { XGNoEffect } from "../../../src/synthesizer/audio_engine/effects/xg/implementation/dsp/effects/no_effect";

const QUANTUM = 128;
// Tones over a few octaves, the same at every rate
export const TONES = [110, 247, 523, 1109, 2349, 4699, 8869];

type Process = (
    inputLeft: Float32Array,
    inputRight: Float32Array,
    outputLeft: Float32Array,
    outputRight: Float32Array
) => void;

interface Setup {
    name: string;
    // The types with their names, without NO EFFECT
    types: [number, string][];
    create: (rate: number) => { block: XGEffectBlock; process: Process };
}

const typesOf = (block: keyof typeof XG_EFFECT_TYPES) =>
    [...XG_EFFECT_TYPES[block]]
        .filter(([, constructor]) => constructor !== XGNoEffect)
        .map(([type, { name }]): [number, string] => [
            type,
            `${type.toString(16).padStart(4, "0")} ${name.replace("XG", "")}`
        ]);

// What a block sends to the other blocks, which the test does not look at
const sends = new Float32Array(QUANTUM);

function insertionSetup(
    name: string,
    types: [number, string][],
    Constructor: typeof DefaultXGVariation | typeof DefaultXGInsertion
): Setup {
    return {
        name,
        types,
        create: (rate) => {
            const block = new Constructor(rate, QUANTUM);
            return {
                block,
                process: (left, right, outputLeft, outputRight) => {
                    outputLeft.set(left);
                    outputRight.set(right);
                    block.processInsertion(outputLeft, outputRight, QUANTUM);
                }
            };
        }
    };
}

export const REVERB: Setup = {
    name: "reverb",
    types: typesOf("reverb"),
    create: (rate) => {
        const block = new DefaultXGReverb(rate, QUANTUM);
        return {
            block,
            process: (left, right, outputLeft, outputRight) => {
                block.process(left, right, outputLeft, outputRight, 0, QUANTUM);
            }
        };
    }
};
export const CHORUS: Setup = {
    name: "chorus",
    types: typesOf("chorus"),
    create: (rate) => {
        const block = new DefaultXGChorus(rate, QUANTUM);
        return {
            block,
            process: (left, right, outputLeft, outputRight) => {
                block.process(
                    left,
                    right,
                    outputLeft,
                    outputRight,
                    sends,
                    sends,
                    0,
                    QUANTUM
                );
            }
        };
    }
};
export const VARIATION: Setup = {
    name: "variation (system)",
    types: typesOf("variation"),
    create: (rate) => {
        const block = new DefaultXGVariation(rate, QUANTUM);
        return {
            block,
            process: (left, right, outputLeft, outputRight) => {
                block.process(
                    left,
                    right,
                    outputLeft,
                    outputRight,
                    sends,
                    sends,
                    sends,
                    sends,
                    0,
                    QUANTUM
                );
            }
        };
    }
};
export const VARIATION_INSERTION = insertionSetup(
    "variation (insertion)",
    typesOf("variation"),
    DefaultXGVariation
);
export const INSERTION = insertionSetup(
    "insertion",
    typesOf("insertion"),
    DefaultXGInsertion
);
// One second of the tones for each sample rate. Making them takes longer than most effects, so it's done once
const inputs = new Map<number, Float64Array>();

function getInput(rate: number) {
    let input = inputs.get(rate);
    if (!input) {
        input = Float64Array.from({ length: rate }, (_, i) =>
            TONES.reduce(
                (sum, tone) =>
                    sum + 0.04 * Math.sin(2 * Math.PI * tone * (i / rate)),
                0
            )
        );
        inputs.set(rate, input);
    }
    return input;
}

/**
 * Plays tones into a block and measures its output.
 * @param process The block's processing.
 * @param rate The sample rate.
 * @param seconds The length.
 * @param playSeconds When the tones end, at most one second.
 */
export function render(
    process: Process,
    rate: number,
    seconds: number,
    playSeconds: number
) {
    const input = getInput(rate);
    const levels = new Float64Array(Math.ceil((seconds * rate) / QUANTUM));
    let peak = 0;
    let loudest = 0;
    let quiet = 0;
    const left = new Float32Array(QUANTUM);
    const right = new Float32Array(QUANTUM);
    const outputLeft = new Float32Array(QUANTUM);
    const outputRight = new Float32Array(QUANTUM);
    // The longest delay is 1.5 seconds, so nothing loud comes after 2 quiet seconds
    for (let n = 0; n < levels.length && quiet < 2 * rate; n++) {
        const start = n * QUANTUM;
        for (let i = 0; i < QUANTUM; i++) {
            const plays = (start + i) / rate < playSeconds;
            left[i] = plays ? input[start + i] : 0;
            right[i] = plays ? 0.7 * input[start + i] : 0;
        }
        outputLeft.fill(0);
        outputRight.fill(0);
        process(left, right, outputLeft, outputRight);
        let energy = 0;
        for (let i = 0; i < QUANTUM; i++) {
            energy += outputLeft[i] ** 2 + outputRight[i] ** 2;
            // NaN fails every comparison, so it ends up in the peak and stays
            const top = Math.max(
                Math.abs(outputLeft[i]),
                Math.abs(outputRight[i])
            );
            if (!(top <= peak)) peak = top;
        }
        levels[n] = Math.sqrt(energy / (2 * QUANTUM));
        if (start < playSeconds * rate) loudest = Math.max(loudest, levels[n]);
        else quiet = levels[n] <= 0.01 * loudest ? quiet + QUANTUM : 0;
    }
    return {
        peak,
        // The level from one second to another
        level: (from: number, to: number) => {
            const part = levels.subarray(
                Math.floor((from * rate) / QUANTUM),
                Math.ceil((to * rate) / QUANTUM)
            );
            return Math.sqrt(
                part.reduce((sum, x) => sum + x * x, 0) / part.length
            );
        }
    };
}

export const decibels = (ratio: number) => 20 * Math.log10(ratio);

/**
 * Makes the tests that every type of a block has to pass.
 */
export function testTypes({ name: blockName, types, create }: Setup) {
    describe(`in the ${blockName} block, a type`, () => {
        describe("dies out, and is as loud at 44.1 kHz as at 48 kHz:", () => {
            for (const [type, name] of types)
                test(name, () => {
                    const levels = new Array<number>();
                    for (const rate of [44_100, 48_000]) {
                        const { block, process } = create(rate);
                        block.setType(type);
                        const { peak, level } = render(process, rate, 8, 1);
                        expect(peak, `${rate} Hz`).toBeLessThan(4);
                        const playing = level(0.5, 1);
                        // CANYON has the longest default decay, about 12 s
                        expect(
                            level(7.5, 8) / playing,
                            `${rate} Hz`
                        ).toBeLessThan(0.03);
                        levels.push(playing);
                    }
                    expect(decibels(levels[1] / levels[0])).toBeNear(0, 1);
                });
        });

        // Values outside of the range of a parameter are clamped to it
        describe("has a limited level with all parameters at 0, 127 or 16383:", () => {
            for (const [type, name] of types)
                test(name, () => {
                    for (const value of [0, 127, 16_383])
                        expect(
                            peakWithAll(create(48_000), type, value, 0.5),
                            `all at ${value}`
                        ).toBeLessThan(30);
                });
        });
    });
}

/**
 * The highest point of the sound with the same value in all parameters.
 */
export function peakWithAll(
    { block, process }: ReturnType<Setup["create"]>,
    type: number,
    value: number,
    seconds: number,
    rate = 48_000
) {
    block.setType(type);
    for (let i = 0; i < 16; i++) block.setParameter(i, value);
    return render(process, rate, seconds, 0.5).peak;
}
