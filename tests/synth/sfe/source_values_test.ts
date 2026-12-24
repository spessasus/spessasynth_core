// Assertion tests for the values of the modulator sources (SFe 4.0, section 7.2).
// The amount is 16384, so a source that is 1 gives 16384. A controller of 127 is only 127/128, as in SoundFont 2.
import { describe, expect, test } from "vitest";
import {
    CustomCurve,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorControllerSources,
    type ModulatorCurveType,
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
const HIGHEST = 16_256;
const {
    brightness,
    dataEntryLSB,
    dataEntryMSB,
    modulationWheel,
    modulationWheelLSB,
    registeredParameterLSB,
    registeredParameterMSB,
    sustainPedal,
    undefinedCC20
} = MIDIControllers;
const { concave, convex, linear, switch: step } = ModulatorCurveTypes;
const { noController, pitchWheel, pitchWheelRange } =
    ModulatorControllerSources;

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
        [65, 8320],
        [127, HIGHEST]
    ])
        test(`of ${data} is ${expected}`, () => {
            synth.controllerChange(0, undefinedCC20, data);
            expect(value()).toBe(expected);
        });
});

// It has 14 bits, so its highest value is closer to 1
describe("the pitch wheel", () => {
    for (const [name, isBipolar, isNegative, expected] of [
        ["unipolar", false, false, [0, 8192, 16_383]],
        ["unipolar negative", false, true, [16_383, 8191, 0]],
        ["bipolar", true, false, [-FULL, 0, 16_382]],
        ["bipolar negative", true, true, [16_383, 0, -16_382]]
    ] as const)
        test(`${name} at 0, 8192 and 16383`, () => {
            const { synth, value } = play(
                new ModulatorSource(
                    pitchWheel,
                    linear,
                    false,
                    isBipolar,
                    isNegative
                )
            );
            const values = [0, 8192, 16_383].map((data) => {
                synth.pitchWheel(0, data);
                return value();
            });
            expect(values).toEqual(expected);
        });
});

describe("the range of the pitch wheel", () => {
    for (const [semitones, cents, expected] of [
        [2, 0, 256],
        [1, 50, 192],
        // Rounded down from 129.28
        [1, 1, 129],
        [127, 127, 16_383]
    ])
        test(`of ${semitones} semitones and ${cents} cents is ${expected}`, () => {
            const { value } = play(
                new ModulatorSource(pitchWheelRange),
                (synth) => {
                    synth.controllerChange(0, registeredParameterMSB, 0);
                    synth.controllerChange(0, registeredParameterLSB, 0);
                    synth.controllerChange(0, dataEntryMSB, semitones);
                    synth.controllerChange(0, dataEntryLSB, cents);
                }
            );
            expect(value()).toBe(expected);
        });
});

// Plays a note with the source on a controller and returns its value for each value of the controller
function valuesAt(
    data: readonly number[],
    ...[type, isBipolar, isNegative]: [ModulatorCurveType, boolean, boolean]
) {
    const { synth, value } = play(
        new ModulatorSource(undefinedCC20, type, true, isBipolar, isNegative)
    );
    return data.map((v) => {
        synth.controllerChange(0, undefinedCC20, v);
        return value();
    });
}

describe("the built-in curves at 0, 63, 64 and 127:", () => {
    for (const [name, type, isBipolar, isNegative, expected] of [
        ["linear", linear, false, false, [0, 8064, 8192, HIGHEST]],
        ["linear negative", linear, false, true, [HIGHEST, 8192, 8064, 0]],
        // A straight line through 0 at the center
        ["linear bipolar", linear, true, false, [-FULL, -256, 0, 16_128]],
        [
            "linear bipolar negative",
            linear,
            true,
            true,
            [HIGHEST, 256, 0, -16_128]
        ],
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
            expect(
                valuesAt([0, 63, 64, 127], type, isBipolar, isNegative)
            ).toEqual(expected);
        });
});

describe("the logarithmic curves", () => {
    // 1 at 1/251 and 0 at 1
    const log = (position: number) => -FULL * (5 / 12) * Math.log10(position);
    for (const [name, type, isNegative, expected] of [
        ["concave", concave, false, log(63 / 127)],
        ["concave negative", concave, true, log(64 / 127)],
        ["convex", convex, false, FULL - log(64 / 127)],
        ["convex negative", convex, true, FULL - log(63 / 127)]
    ] as const) {
        test(`${name} goes from 0 to 127/128`, () => {
            const ends = isNegative ? [127, 0] : [0, 127];
            expect(valuesAt(ends, type, false, isNegative)).toEqual([
                0,
                HIGHEST
            ]);
        });

        test(`${name} follows the logarithm`, () => {
            const [middle] = valuesAt([64], type, false, isNegative);
            expect(middle).toBeNear(expected, 0.01);
        });

        test(`${name} bipolar goes as far down as up from 64`, () => {
            const [center, up, down] = valuesAt(
                [64, 100, 28],
                type,
                true,
                isNegative
            );
            const isConcave = type === concave;
            const distance = 36 / 64;
            const expectedUp = isConcave
                ? log(1 - distance)
                : FULL - log(distance);
            expect(center).toBe(0);
            expect(up).toBeNear(isNegative ? -expectedUp : expectedUp, 0.01);
            expect(down).toBe(-up);
        });
    }

    // Its first step is far below the 1/251
    test("end at their limits also with the 14 bits of the pitch wheel", () => {
        for (const [type, isNegative, data, expected] of [
            [concave, true, 1, 16_383],
            [concave, false, 16_383, 16_383],
            [convex, false, 1, 0],
            [convex, false, 16_383, 16_383]
        ] as const) {
            const { synth, value } = play(
                new ModulatorSource(pitchWheel, type, false, false, isNegative)
            );
            synth.pitchWheel(0, data);
            expect(value()).toBe(expected);
        }
    });
});

// A 7-bit value is at 128 times that value
describe("a custom curve that gives the source value", () => {
    const curve = new CustomCurve([
        { x: 0, y: 0 },
        { x: FULL, y: FULL }
    ]);
    const at127 = (isBipolar: boolean, isNegative: boolean) => {
        const source = new ModulatorSource(
            undefinedCC20,
            curve,
            true,
            isBipolar,
            isNegative
        );
        const { value } = play(source, (synth) => {
            synth.controllerChange(0, undefinedCC20, 127);
        });
        return value();
    };

    test("is 16256 at 127, and 128 with the negative direction", () => {
        expect(at127(false, false)).toBe(16_256);
        expect(at127(false, true)).toBe(128);
    });

    test("ends below 1 with a bipolar source", () => {
        expect(at127(true, false)).toBe(16_128);
        expect(at127(true, true)).toBe(-16_128);
    });

    test("has the 14 bits of the pitch wheel", () => {
        const { synth, value } = play(
            new ModulatorSource(pitchWheel, curve, false)
        );
        synth.pitchWheel(0, 16_383);
        expect(value()).toBe(16_383);
    });
});

// "It should not be a means to turn off a modulator" (SoundFont 2, section 8.2.1)
describe("No Controller", () => {
    for (const [name, type] of [
        ["linear", linear],
        ["concave", concave],
        ["convex", convex],
        ["switch", step]
    ] as const)
        test(`is 1 with a ${name} type, whatever the polarity and direction`, () => {
            for (const isBipolar of [false, true])
                for (const isNegative of [false, true]) {
                    const source = new ModulatorSource(
                        noController,
                        type,
                        false,
                        isBipolar,
                        isNegative
                    );
                    expect(play(source).value()).toBe(FULL);
                }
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
    expect(value()).toBe(HIGHEST);
    synth.controllerChange(0, modulationWheel, 10);
    expect(value()).toBe(HIGHEST);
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
        expect(value()).toBe(HIGHEST);
    }
});
