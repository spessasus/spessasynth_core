// The rules of the XG effect blocks: the THRU levels, what clears a block's old sound and the snapshots
import type { DefaultXGInsertion, DefaultXGVariation } from "../../../src";
import { checkQuiet, finish } from "../../utils/check";
import {
    CHORUS,
    decibels,
    INSERTION,
    render,
    REVERB,
    TONES,
    VARIATION,
    VARIATION_INSERTION
} from "./effect_runs";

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
    checkQuiet(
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
        checkQuiet(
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
    checkQuiet(
        level > 0 === stays,
        `The old echo is ${stays ? "gone" : "still there"} after ${name}`
    );
}

// A snapshot restores the type and its parameters
for (const setup of [
    REVERB,
    CHORUS,
    VARIATION,
    VARIATION_INSERTION,
    INSERTION
]) {
    const type = setup === REVERB ? 0x01_00 : 0x41_00;
    const { block } = setup.create(48_000);
    block.setType(type);
    for (let i = 0; i < 16; i++) block.setParameter(i, 30 + i);
    const copy = setup.create(48_000).block;
    copy.applySnapshot(block.getSnapshot());
    checkQuiet(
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
    checkQuiet(
        late() === defaults,
        "The chorus block ignores parameters 10-16"
    );
}

finish("xg_effects/block_rules_test");
