import { checkQuiet, finish } from "../../utils/check";
import { checkTypes, INSERTION, render } from "./effect_runs";

checkTypes(INSERTION);

// Extreme values at low rates, where the shortest delays are under one sample and a strong feedback must not grow
for (const type of INSERTION.types) {
    for (const rate of [8000, 16_000, 24_000]) {
        for (const value of [0, 1, 127]) {
            const { block, process } = INSERTION.create(rate);
            block.setType(type);
            for (let i = 0; i < 16; i++) block.setParameter(i, value);
            const { peak } = render(process, rate, 1, 0.5);
            checkQuiet(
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
        checkQuiet(peak < 4, `${name} grows: peak ${peak} at ${rate} Hz`);
    }
}

finish("xg_effects/insertion_test");
