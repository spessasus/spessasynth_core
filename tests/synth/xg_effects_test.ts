/**
 * Runs every XG effect type in every block, without a sound bank: the output stays finite and bounded, also with every
 * parameter at its lowest and highest value, the tails die out and 44.1 and 48 kHz are equally loud.
 * Then the rules of the blocks: the THRU levels, what clears a block's old sound and the snapshots.
 */
import {
    DefaultXGChorus,
    DefaultXGInsertion,
    DefaultXGReverb,
    DefaultXGVariation,
    type XGEffectBlock
} from "../../src";
import { XG_EFFECT_TYPES } from "../../src/synthesizer/audio_engine/effects/xg/implementation/dsp/effect_list";

const QUANTUM = 128;
// Tones over a few octaves, the same at every rate
const TONES = [110, 247, 523, 1109, 2349, 4699, 8869];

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

let checks = 0;
let failures = 0;
function check(condition: boolean, message: string) {
    checks++;
    if (condition) return;
    failures++;
    console.error(`FAIL ${message}`);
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

const REVERB: Setup = {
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
const CHORUS: Setup = {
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
const VARIATION: Setup = {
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
const VARIATION_INSERTION = insertionSetup(
    "variation (insertion)",
    [...XG_EFFECT_TYPES.variation.keys()],
    DefaultXGVariation
);
const INSERTION = insertionSetup(
    "insertion",
    [...XG_EFFECT_TYPES.insertion.keys()],
    DefaultXGInsertion
);
const SETUPS = [REVERB, CHORUS, VARIATION, VARIATION_INSERTION, INSERTION];

/**
 * Plays tones into a block and measures its output.
 * @param process The block's processing.
 * @param rate The sample rate.
 * @param seconds The length.
 * @param playSeconds When the tones end.
 */
function render(
    process: Process,
    rate: number,
    seconds: number,
    playSeconds: number
) {
    const levels = new Array<number>();
    let peak = 0;
    const left = new Float32Array(QUANTUM);
    const right = new Float32Array(QUANTUM);
    const outputLeft = new Float32Array(QUANTUM);
    const outputRight = new Float32Array(QUANTUM);
    for (let start = 0; start < seconds * rate; start += QUANTUM) {
        for (let i = 0; i < QUANTUM; i++) {
            const time = (start + i) / rate;
            let sample = 0;
            if (time < playSeconds)
                for (const tone of TONES)
                    sample += 0.04 * Math.sin(2 * Math.PI * tone * time);
            left[i] = sample;
            right[i] = 0.7 * sample;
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
        levels.push(Math.sqrt(energy / (2 * QUANTUM)));
    }
    return {
        peak,
        // The level from one second to another
        level: (from: number, to: number) => {
            const part = levels.slice(
                Math.floor((from * rate) / QUANTUM),
                Math.ceil((to * rate) / QUANTUM)
            );
            return Math.sqrt(
                part.reduce((sum, x) => sum + x * x, 0) / part.length
            );
        }
    };
}

const decibels = (ratio: number) => 20 * Math.log10(ratio);

for (const setup of SETUPS) {
    for (const type of setup.types) {
        const name = `${setup.name}, type ${type.toString(16).padStart(4, "0")}`;
        const levels = new Array<number>();
        for (const rate of [44_100, 48_000]) {
            const { block, process } = setup.create(rate);
            block.setType(type);
            const { peak, level } = render(process, rate, 8, 1);
            check(peak < 4, `${name}: peak ${peak} at ${rate} Hz`);
            const playing = level(0.5, 1);
            const tail = level(7.5, 8);
            // CANYON has the longest default decay, about 12 s
            check(
                tail <= 0.03 * playing,
                `${name}: ${decibels(tail / playing).toFixed(1)} dB left after 7 s`
            );
            levels.push(playing);
        }
        if (levels[0] > 0) {
            const difference = decibels(levels[1] / levels[0]);
            check(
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
            check(
                peak < 30,
                `${name}: peak ${peak} with every parameter at ${value}`
            );
        }
    }
}

// Extreme values at low rates, where the shortest delays are under one sample and a strong feedback must not grow
for (const type of INSERTION.types) {
    for (const rate of [8000, 16_000, 24_000]) {
        for (const value of [0, 1, 127]) {
            const { block, process } = INSERTION.create(rate);
            block.setType(type);
            for (let i = 0; i < 16; i++) block.setParameter(i, value);
            const { peak } = render(process, rate, 1, 0.5);
            check(
                peak < 60,
                `Insertion type ${type.toString(16)} with every parameter at ${value}: peak ${peak} at ${rate} Hz`
            );
        }
    }
}

// The shortest delay with the strongest feedback, parameter by parameter
for (const [name, type, values] of [
    ["FLANGER 1", 0x43_00, { 1: 1, 2: 1, 3: 0 }],
    ["DELAY L,C,R", 0x05_00, { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1 }]
] as const) {
    for (const rate of [16_000, 24_000, 32_000]) {
        const { block, process } = INSERTION.create(rate);
        block.setType(type);
        for (const [parameter, value] of Object.entries(values))
            block.setParameter(Number(parameter), value);
        const { peak } = render(process, rate, 4, 0.5);
        check(peak < 4, `${name} grows: peak ${peak} at ${rate} Hz`);
    }
}

// THRU is the input in the insertion connection and about as loud as the part's dry signal in the system connection
for (const [setup, type, tolerance] of [
    [INSERTION, 0x00_00, 0.1],
    [VARIATION_INSERTION, 0x40_00, 0.1],
    [VARIATION, 0x40_00, 1]
] as const) {
    const { block, process } = setup.create(48_000);
    block.setType(type);
    const dry = 0.04 * Math.sqrt((TONES.length * (1 + 0.7 ** 2)) / 4);
    const difference = decibels(
        render(process, 48_000, 0.5, 0.5).level(0.1, 0.4) / dry
    );
    check(
        Math.abs(difference) < tolerance,
        `${setup.name}: THRU is ${difference.toFixed(2)} dB over the input`
    );
}

// What a block was playing is gone after a new type, part or connection, and stays otherwise
for (const [name, change, stays] of [
    ["the same type", (block) => block.setType(0x05_00), true],
    [
        "the same type after writing an unchanged parameter",
        (block) => {
            block.setParameter(0, block.getSnapshot().params[0]);
            block.setType(0x05_00);
        },
        true
    ],
    [
        "the same type after an edit",
        (block) => {
            block.setParameter(0, 100);
            block.setType(0x05_00);
        },
        false
    ],
    ["another type", (block) => block.setType(0x06_00), false],
    ["the same part", (block) => (block.partNumber = 3), true],
    ["another part", (block) => (block.partNumber = 4), false],
    [
        "no part and the same one again",
        (block) => {
            block.partNumber = 127;
            block.partNumber = 3;
        },
        false
    ],
    ["a reset", (block) => block.reset(), false]
] as [
    string,
    (block: DefaultXGInsertion | DefaultXGVariation) => void,
    boolean
][]) {
    for (const setup of [INSERTION, VARIATION_INSERTION]) {
        const { block, process } = setup.create(48_000);
        const insertion = block as DefaultXGInsertion | DefaultXGVariation;
        insertion.partNumber = 3;
        insertion.setType(0x05_00);
        render(process, 48_000, 0.3, 0.3);
        change(insertion);
        const level = render(process, 48_000, 1, 0).level(0, 1);
        check(
            level > 0 === stays,
            `${setup.name}: the old echo is ${stays ? "gone" : "still there"} after ${name}`
        );
    }
}

// The variation block only has a part in the insertion connection
for (const [name, change, stays] of [
    ["a part in the system connection", { partNumber: 4 }, true],
    ["another connection", { insertionMode: true }, false]
] as const) {
    const { block, process } = VARIATION.create(48_000);
    Object.assign(block, { insertionMode: false });
    block.setType(0x05_00);
    render(process, 48_000, 0.3, 0.3);
    Object.assign(block, change);
    const level = render(process, 48_000, 1, 0).level(0, 1);
    check(
        level > 0 === stays,
        `The old echo is ${stays ? "gone" : "still there"} after ${name}`
    );
}

// A snapshot restores the type and its parameters
for (const setup of SETUPS) {
    const type = setup === REVERB ? 0x01_00 : 0x41_00;
    const { block } = setup.create(48_000);
    block.setType(type);
    for (let i = 0; i < 16; i++) block.setParameter(i, 30 + i);
    const copy = setup.create(48_000).block;
    copy.applySnapshot(block.getSnapshot());
    check(
        copy.getType() === type &&
            copy.getSnapshot().params.join(",") ===
                block.getSnapshot().params.join(","),
        `${setup.name}: a snapshot keeps the type and its parameters`
    );
}

// The chorus block keeps parameters 10-16 at their defaults
{
    const { block } = CHORUS.create(48_000);
    const late = () => block.getSnapshot().params.slice(9).join(",");
    const defaults = late();
    for (let i = 0; i < 16; i++) block.setParameter(i, 64 + i);
    check(late() === defaults, "The chorus block ignores parameters 10-16");
}

if (failures > 0) {
    console.error(`XG effects: ${failures} of ${checks} checks failed!`);
    process.exitCode = 1;
} else {
    console.info(`XG effects: all ${checks} checks passed!`);
}
