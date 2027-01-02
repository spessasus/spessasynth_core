// Assertion tests for the types of the XG insertion block.
import { describe, expect, test } from "vitest";
import { INSERTION, peakWithAll, render, testTypes } from "./effect_runs";

testTypes(INSERTION);

// The shortest delays are under one sample there, and a strong feedback must not grow
describe("at a low sample rate, all parameters at 0, 1 or 127 have a limited level:", () => {
    for (const [type, name] of INSERTION.types)
        test(name, () => {
            for (const rate of [8000, 16_000, 24_000])
                for (const value of [0, 1, 127])
                    expect(
                        peakWithAll(
                            INSERTION.create(rate),
                            type,
                            value,
                            1,
                            rate
                        ),
                        `all at ${value}, ${rate} Hz`
                    ).toBeLessThan(60);
        });
});

describe("the shortest delay with the strongest feedback doesn't grow:", () => {
    for (const [name, type, values] of [
        ["FLANGER 1", 0x43_00, { 1: 1, 2: 1, 3: 0 }],
        ["DELAY L,C,R", 0x05_00, { 0: 1, 1: 1, 2: 1, 3: 1, 4: 1 }]
    ] as const)
        for (const rate of [16_000, 24_000, 32_000])
            test(`${name} at ${rate} Hz`, () => {
                const { block, process } = INSERTION.create(rate);
                block.setType(type);
                for (const [parameter, value] of Object.entries(values))
                    block.setParameter(Number(parameter), value);
                expect(render(process, rate, 4, 0.5).peak).toBeLessThan(4);
            });
});
