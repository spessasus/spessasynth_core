// Assertion tests for the rules of the XG effect blocks: the levels of THRU and NO EFFECT, what clears the old sound of
// A block, and the snapshots.
import { describe, expect, test } from "vitest";
import type { DefaultXGInsertion, DefaultXGVariation } from "../../../src";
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

const RATE = 48_000;
const DELAY_LCR = 0x05_00;

// Plays 0.3 s, and tells if the block still sounds after a change
function hasEchoAfter<T extends DefaultXGInsertion | DefaultXGVariation>(
    { process, block }: ReturnType<typeof INSERTION.create>,
    change: (block: T) => void
) {
    block.setType(DELAY_LCR);
    render(process, RATE, 0.3, 0.3);
    change(block as T);
    return render(process, RATE, 1, 0).level(0, 1) > 0;
}

// In the system connection, the input is one of the sends of the parts
describe("THRU is as loud as the input in the block", () => {
    for (const [setup, type, tolerance] of [
        [INSERTION, 0x00_00, 0.1],
        [VARIATION_INSERTION, 0x40_00, 0.1],
        [VARIATION, 0x40_00, 1]
    ] as const)
        test(setup.name, () => {
            const { block, process } = setup.create(RATE);
            block.setType(type);
            const input = 0.04 * Math.sqrt((TONES.length * (1 + 0.7 ** 2)) / 4);
            const output = render(process, RATE, 0.5, 0.5).level(0.1, 0.4);
            expect(decibels(output / input)).toBeNear(0, tolerance);
        });
});

describe("NO EFFECT is silent in the block", () => {
    for (const setup of [REVERB, CHORUS, VARIATION])
        test(setup.name, () => {
            const { block, process } = setup.create(RATE);
            block.setType(0x00_00);
            expect(render(process, RATE, 0.5, 0.5).peak).toBe(0);
        });
});

describe("the old echo", () => {
    for (const [name, change, stays] of [
        [
            "the same type",
            (block) => {
                block.setType(DELAY_LCR);
            },
            true
        ],
        [
            "the same type and an unchanged parameter",
            (block) => {
                block.setParameter(0, block.getSnapshot().params[0]);
                block.setType(DELAY_LCR);
            },
            true
        ],
        [
            "the same type and a changed parameter",
            (block) => {
                block.setParameter(0, 100);
                block.setType(DELAY_LCR);
            },
            false
        ],
        [
            "another type",
            (block) => {
                block.setType(0x06_00);
            },
            false
        ],
        [
            "the same part",
            (block) => {
                block.partNumber = 3;
            },
            true
        ],
        [
            "another part",
            (block) => {
                block.partNumber = 4;
            },
            false
        ],
        [
            "no part and the same one again",
            (block) => {
                block.partNumber = 127;
                block.partNumber = 3;
            },
            false
        ],
        [
            "a reset",
            (block) => {
                block.reset();
            },
            false
        ]
    ] satisfies [
        string,
        (block: DefaultXGInsertion | DefaultXGVariation) => void,
        boolean
    ][])
        for (const setup of [INSERTION, VARIATION_INSERTION])
            test(`${stays ? "stays" : "is gone"} after ${name} in the block ${setup.name}`, () => {
                const created = setup.create(RATE);
                Object.assign(created.block, { partNumber: 3 });
                expect(hasEchoAfter(created, change)).toBe(stays);
            });

    // The block only has a part in the insertion connection
    for (const [name, change, stays] of [
        [
            "another part",
            (block) => {
                block.partNumber = 4;
            },
            true
        ],
        [
            "a change of the connection",
            (block) => {
                block.insertionMode = true;
            },
            false
        ]
    ] satisfies [string, (block: DefaultXGVariation) => void, boolean][])
        test(`${stays ? "stays" : "is gone"} after ${name} in the block ${VARIATION.name}`, () => {
            const created = VARIATION.create(RATE);
            Object.assign(created.block, { insertionMode: false });
            expect(hasEchoAfter(created, change)).toBe(stays);
        });
});

describe("a snapshot keeps the type and its parameters in the block", () => {
    for (const [setup, type] of [
        [REVERB, 0x01_00],
        [CHORUS, 0x41_00],
        [VARIATION, 0x41_00],
        [VARIATION_INSERTION, 0x41_00],
        [INSERTION, 0x41_00]
    ] as const)
        test(setup.name, () => {
            const { block } = setup.create(RATE);
            const { params: defaults } = block.getSnapshot();
            block.setType(type);
            for (let i = 0; i < 16; i++) block.setParameter(i, 30 + i);
            const { block: copy } = setup.create(RATE);
            copy.applySnapshot(block.getSnapshot());
            expect(copy.getType()).toBe(type);
            expect(copy.getSnapshot()).toEqual(block.getSnapshot());
            expect(copy.getSnapshot().params).not.toEqual(defaults);
        });
});

test("the chorus block ignores the parameters 10 to 16", () => {
    const { block } = CHORUS.create(RATE);
    const { params: defaults } = block.getSnapshot();
    for (let i = 0; i < 16; i++) block.setParameter(i, 64 + i);
    const { params } = block.getSnapshot();
    expect(params.slice(0, 9)).not.toEqual(defaults.slice(0, 9));
    expect(params.slice(9)).toEqual(defaults.slice(9));
});
