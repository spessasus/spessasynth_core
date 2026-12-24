// Plays tones through the XG effect blocks, for the tests in this folder
import {
    DefaultXGChorus,
    DefaultXGInsertion,
    DefaultXGReverb,
    DefaultXGVariation,
    type XGEffectBlock
} from "../../../src";
import { XG_EFFECT_TYPES } from "../../../src/synthesizer/audio_engine/effects/xg/implementation/dsp/effect_list";
import { checkQuiet } from "../../utils/check";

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
    types: number[];
    create: (rate: number) => { block: XGEffectBlock; process: Process };
}

// What a block sends to the other blocks, which the test does not look at
const sends = new Float32Array(QUANTUM);

function insertionSetup(
    name: string,
    types: number[],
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
    types: [...XG_EFFECT_TYPES.reverb.keys()],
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
    types: [...XG_EFFECT_TYPES.chorus.keys()],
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
    types: [...XG_EFFECT_TYPES.variation.keys()],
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
    [...XG_EFFECT_TYPES.variation.keys()],
    DefaultXGVariation
);
export const INSERTION = insertionSetup(
    "insertion",
    [...XG_EFFECT_TYPES.insertion.keys()],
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
 * Checks every type of a block: the output stays finite and bounded, also with every parameter at its lowest
 * and highest value, the tails die out and 44.1 and 48 kHz are equally loud.
 */
export function checkTypes(setup: Setup) {
    for (const type of setup.types) {
        const name = `${setup.name}, type ${type.toString(16).padStart(4, "0")}`;
        const levels = new Array<number>();
        for (const rate of [44_100, 48_000]) {
            const { block, process } = setup.create(rate);
            block.setType(type);
            const { peak, level } = render(process, rate, 8, 1);
            checkQuiet(peak < 4, `${name}: peak ${peak} at ${rate} Hz`);
            const playing = level(0.5, 1);
            const tail = level(7.5, 8);
            // CANYON has the longest default decay, about 12 s
            checkQuiet(
                tail <= 0.03 * playing,
                `${name}: ${decibels(tail / playing).toFixed(1)} dB left after 7 s`
            );
            levels.push(playing);
        }
        if (levels[0] > 0) {
            const difference = decibels(levels[1] / levels[0]);
            checkQuiet(
                Math.abs(difference) < 1,
                `${name}: 48 kHz is ${difference.toFixed(2)} dB over 44.1 kHz`
            );
        }
        // Values outside of a parameter's range are clamped to it
        for (const value of [0, 127, 16_383]) {
            const { block, process } = setup.create(48_000);
            block.setType(type);
            for (let i = 0; i < 16; i++) block.setParameter(i, value);
            const { peak } = render(process, 48_000, 0.5, 0.5);
            checkQuiet(
                peak < 30,
                `${name}: peak ${peak} with every parameter at ${value}`
            );
        }
    }
}
