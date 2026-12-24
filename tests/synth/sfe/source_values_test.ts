// Assertion tests for the values of the modulator sources (SFe 4.0, section 7.2).
// With an amount of 16384, a linear source gives its own value: 0 to 16384, the center is 8192.
import { describe, expect, test } from "vitest";
import {
    CustomCurve,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorControllerSources,
    ModulatorCurveTypes,
    ModulatorSource,
    type SpessaSynthProcessor
} from "../../../src";
import { linearCC } from "../../utils/modulators";
import {
    makeBank,
    sineSample,
    synthWith,
    voicesOf
} from "../../utils/render_bank";

const FULL = 16_384;
const {
    brightness,
    modulationWheel,
    modulationWheelLSB,
    sustainPedal,
    undefinedCC20
} = MIDIControllers;
const { concave, convex, linear, switch: step } = ModulatorCurveTypes;
const { noController, pitchWheel } = ModulatorControllerSources;

// Plays a note whose only modulator has the source, and returns a function for its current value
function play(
    source: ModulatorSource,
    setup?: (synth: SpessaSynthProcessor) => void
) {
    const bank = makeBank(sineSample(), {}, (zone, b) => {
        b.defaultModulators = [];
        zone.addModulators(
            new Modulator(
                source,
                new ModulatorSource(),
                GeneratorTypes.initialFilterFc,
                FULL
            )
        );
    });
    const synth = synthWith(bank);
    setup?.(synth);
    synth.noteOn(0, 60, 100);
    const [voice] = voicesOf(synth, 60);
    return { synth, value: () => voice.modulatorValues[0] };
}

describe("a controller", () => {
    const { synth, value } = play(linearCC(undefinedCC20));
    for (const [data, expected] of [
        [0, 0],
        [1, 128],
        [64, 8192],
        [65, 8322],
        [69, 8842],
        [127, FULL]
    ])
        test(`of ${data} is ${expected}`, () => {
            synth.controllerChange(0, undefinedCC20, data);
            expect(value()).toBe(expected);
        });
});

describe("the pitch wheel", () => {
    const { synth, value } = play(new ModulatorSource(pitchWheel));
    for (const [data, expected] of [
        [0, 0],
        [8192, 8192],
        [16_383, FULL]
    ])
        test(`at ${data} is ${expected}`, () => {
            synth.pitchWheel(0, data);
            expect(value()).toBe(expected);
        });
});

describe("the built-in curves at 0, 63, 64 and 127:", () => {
    for (const [name, type, isBipolar, isNegative, expected] of [
        ["linear", linear, false, false, [0, 8064, 8192, FULL]],
        ["linear negative", linear, false, true, [FULL, 8320, 8192, 0]],
        ["linear bipolar", linear, true, false, [-FULL, -256, 0, FULL]],
        ["linear bipolar negative", linear, true, true, [FULL, 256, 0, -FULL]],
        // The negative direction is the exact opposite, so 64 is always on the side of 127
        ["switch", step, false, false, [0, 0, FULL, FULL]],
        ["switch negative", step, false, true, [FULL, FULL, 0, 0]],
        ["switch bipolar", step, true, false, [-FULL, -FULL, FULL, FULL]],
        [
            "switch bipolar negative",
            step,
            true,
            true,
            [FULL, FULL, -FULL, -FULL]
        ]
    ] as const)
        test(name, () => {
            const { synth, value } = play(
                new ModulatorSource(
                    undefinedCC20,
                    type,
                    true,
                    isBipolar,
                    isNegative
                )
            );
            const values = [0, 63, 64, 127].map((data) => {
                synth.controllerChange(0, undefinedCC20, data);
                return value();
            });
            expect(values).toEqual(expected);
        });

    for (const [name, type] of [
        ["concave", concave],
        ["convex", convex]
    ] as const)
        test(`${name} ends exactly at its limits`, () => {
            const { synth, value } = play(
                new ModulatorSource(undefinedCC20, type, true)
            );
            expect(value()).toBe(0);
            synth.controllerChange(0, undefinedCC20, 127);
            expect(value()).toBe(FULL);
        });
});

// It is always at the end of the range, and has a polarity and a direction like the others
describe("No Controller", () => {
    for (const [name, isBipolar, isNegative, expected] of [
        ["unipolar", false, false, FULL],
        ["bipolar", true, false, FULL],
        ["unipolar negative", false, true, 0],
        ["bipolar negative", true, true, -FULL]
    ] as const)
        test(`${name} is ${expected}`, () => {
            const source = new ModulatorSource(
                noController,
                linear,
                false,
                isBipolar,
                isNegative
            );
            expect(play(source).value()).toBe(expected);
        });

    // It is 0 up to 16383
    test("is the last point of a custom curve, or the first one when negative", () => {
        const curve = new CustomCurve([
            { x: 0, y: 0 },
            { x: 16_383, y: 0 },
            { x: 16_384, y: 16_384 }
        ]);
        const valueWith = (isNegative: boolean) =>
            play(
                new ModulatorSource(
                    noController,
                    curve,
                    false,
                    false,
                    isNegative
                )
            ).value();
        expect(valueWith(false)).toBe(FULL);
        expect(valueWith(true)).toBe(0);
    });

    for (const [name, type] of [
        ["a custom type without its curve", 4],
        ["an unknown type", 5]
    ] as const)
        test(`is 0 with ${name}`, () => {
            const source = ModulatorSource.fromSourceEnum(type << 10);
            expect(play(source).value()).toBe(0);
        });
});

// Section 11.3
test("the LSB controllers are sources of their own", () => {
    const { synth, value } = play(linearCC(modulationWheelLSB), (s) => {
        s.controllerChange(0, modulationWheelLSB, 127);
    });
    expect(value()).toBe(FULL);
    synth.controllerChange(0, modulationWheel, 10);
    expect(value()).toBe(FULL);
    synth.controllerChange(0, modulationWheelLSB, 64);
    expect(value()).toBe(8192);
});

// Both also do something else
test("the sustain pedal and the brightness are sources too, also during a note", () => {
    for (const controller of [sustainPedal, brightness]) {
        const { synth, value } = play(linearCC(controller), (s) => {
            s.controllerChange(0, controller, 0);
        });
        expect(value()).toBe(0);
        synth.controllerChange(0, controller, 127);
        expect(value()).toBe(FULL);
    }
});
