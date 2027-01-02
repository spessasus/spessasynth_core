// Assertion tests for the SFe custom curves: their points, the files (CURV, XMOD), the curve list of a bank and the sound.
import { describe, expect, test } from "vitest";
import {
    BasicSoundBank,
    CustomCurve,
    type GeneratorType,
    GeneratorTypes,
    Modulator,
    ModulatorSource
} from "../../../src";
import { levelDb } from "../../utils/measure_audio";
import {
    makeBank,
    note,
    renderLeft,
    sineSample
} from "../../utils/render_bank";
import { readBackSF2, readBackSFe } from "../../utils/read_back";

const CC = 20;

// 0 below CC 64, full above
const stepCurve = () =>
    new CustomCurve([
        { x: 0, y: 0 },
        { x: 8191, y: 0 },
        { x: 8192, y: 16_384 },
        { x: 16_383, y: 16_384 }
    ]);
// Rises over the lower half only
const halfRamp = () =>
    new CustomCurve([
        { x: 0, y: 0 },
        { x: 8192, y: 16_384 },
        { x: 16_383, y: 16_384 }
    ]);
const curveModulator = (
    curve: CustomCurve,
    destination: GeneratorType,
    amount: number,
    isNegative = false
) =>
    new Modulator(
        new ModulatorSource(CC, curve, true, false, isNegative),
        new ModulatorSource(),
        destination,
        amount,
        0
    );
const zoneOf = (bank: BasicSoundBank) => bank.instruments[0].zones[0];

describe("the points of a curve", () => {
    test("can make a vertical step", () => {
        const step = stepCurve();
        expect(step.getY(8191)).toBe(0);
        expect(step.getY(8192)).toBe(16_384);
    });

    test("are joined by straight lines", () => {
        expect(halfRamp().getY(4096)).toBe(8192);
        expect(halfRamp().getY(16_383)).toBe(16_384);
    });

    test("are whole numbers from 0 to 16384", () => {
        for (const wrong of [-1, 0.5, 16_385]) {
            for (const point of [
                { x: wrong, y: 0 },
                { x: 0, y: wrong }
            ])
                expect(
                    () => new CustomCurve([{ x: 0, y: 0 }, point]),
                    `x ${point.x}, y ${point.y}`
                ).toThrow("out of range");
        }
    });

    test("can't be edited one by one", () => {
        const { points } = stepCurve();
        expect(() => {
            (points as { x: number; y: number }[])[0].y = 1;
        }).toThrow(TypeError);
        expect(points[0].y).toBe(0);
    });
});

describe("a modulator with a custom curve", () => {
    const step = stepCurve();
    const ramp = halfRamp();
    const zoneModulator = curveModulator(
        step,
        GeneratorTypes.initialAttenuation,
        200
    );
    const defaultModulator = curveModulator(
        ramp,
        GeneratorTypes.fineTune,
        100,
        true
    );
    const bank = makeBank(sineSample(), {}, (zone, b) => {
        zone.addModulators([zoneModulator]);
        b.defaultModulators = [...b.defaultModulators, defaultModulator];
        b.addCustomCurves([step, ramp]);
    });

    test("comes back from SFe the same", () => {
        const read = readBackSFe(bank);
        const { modulators } = zoneOf(read);
        expect(modulators).toHaveLength(1);
        expect(Modulator.isIdentical(modulators[0], zoneModulator, true)).toBe(
            true
        );
        expect(modulators[0].primarySource.curve).toMatchObject({
            points: step.points
        });
    });

    // It comes after the ones that every bank has
    test("comes back from SFe as a default modulator (DMOD)", () => {
        const last = readBackSFe(bank).defaultModulators.at(-1)!;
        expect(Modulator.isIdentical(last, defaultModulator, true)).toBe(true);
    });

    test("isn't in SF2", () => {
        const read = readBackSF2(bank);
        expect(zoneOf(read).modulators).toEqual([]);
        expect(
            read.defaultModulators.filter((m) => m.primarySource.index === CC)
        ).toEqual([]);
    });
});

describe("the curve list of a bank", () => {
    const NAME = "Falling ramp with a long name that is cut at forty";
    // Two modulators with the named curve, and an unused curve before it
    function listBank() {
        const points = [
            { x: 0, y: 16_384 },
            { x: 16_383, y: 0 }
        ];
        const named = new CustomCurve(points, NAME);
        const bank = makeBank(sineSample(), {}, (zone, b) => {
            zone.addModulators([
                curveModulator(named, GeneratorTypes.pan, 100),
                curveModulator(named, GeneratorTypes.fineTune, 10, true)
            ]);
            b.addCustomCurves([new CustomCurve(points, "Unused"), named]);
        });
        return { bank, named };
    }
    const namesOf = (bank: BasicSoundBank) =>
        bank.customCurves.map((c) => c.name);

    // A new bank starts with its two envelope time curves
    test("keeps its order, unused curves and names of 40 characters", () => {
        const read = readBackSFe(listBank().bank);
        expect(namesOf(read)).toEqual([
            "Attack time",
            "Decay and release time",
            "Unused",
            "Falling ramp with a long name that is cu"
        ]);
    });

    test("has the curves that the modulators use, also after reading a file", () => {
        const read = readBackSFe(listBank().bank);
        const named = read.customCurves[3];
        const [first, second] = zoneOf(read).modulators;
        expect(first.primarySource.curve).toBe(named);
        expect(second.primarySource.curve).toBe(named);
    });

    test("counts the uses of a curve and knows its instruments and presets", () => {
        const { bank, named } = listBank();
        const [instrument] = bank.instruments;
        expect(named.useCount).toBe(2);
        expect(named.linkedTo).toEqual([instrument, instrument]);
    });

    test("only deletes unused curves", () => {
        const { bank, named } = listBank();
        const unused = bank.customCurves[2];
        expect(() => {
            bank.deleteCustomCurve(named);
        }).toThrow("used");
        bank.deleteCustomCurve(unused);
        expect(bank.customCurves).toHaveLength(3);
        expect(bank.customCurves).not.toContain(unused);
    });

    test("follows the modulators of a zone", () => {
        const { bank, named } = listBank();
        const zone = zoneOf(bank);
        const [first, second] = zone.modulators;
        zone.deleteModulator(first);
        expect(named.useCount).toBe(1);

        const [other] = bank.customCurves;
        const uses = other.useCount;
        // It is in no zone any more
        first.primarySource.curve = other;
        expect(other.useCount).toBe(uses);

        second.primarySource.curve = other;
        expect(named.useCount).toBe(0);
        expect(other.useCount).toBe(uses + 1);

        bank.deletePreset(bank.presets[0]);
        bank.deleteInstrument(bank.instruments[0]);
        expect(other.useCount).toBe(uses);
    });

    test("isn't shared with a copy of the bank", () => {
        const { bank, named } = listBank();
        const copy = BasicSoundBank.copyFrom(bank);
        const copied = copy.customCurves[3];
        expect(namesOf(copy)).toEqual(namesOf(bank));
        expect(copied).not.toBe(named);
        expect(zoneOf(copy).modulators[0].primarySource.curve).toBe(copied);
    });

    test("loses the unused curves with removeUnusedElements", () => {
        const { bank } = listBank();
        bank.removeUnusedElements();
        expect(namesOf(bank)).toEqual([
            "Attack time",
            "Decay and release time",
            NAME
        ]);
    });

    test("has to have every used curve before the bank is written", () => {
        const curve = halfRamp();
        const bank = makeBank(sineSample(), {}, (zone) => {
            zone.addModulators([
                curveModulator(curve, GeneratorTypes.pan, 100)
            ]);
        });
        expect(curve.useCount).toBe(1);
        expect(() => bank.writeSFe()).toThrow(
            "is not in the bank's customCurves"
        );
    });
});

test("a modulator can only be in one zone", () => {
    const modulator = curveModulator(halfRamp(), GeneratorTypes.pan, 100);
    const bank = makeBank(sineSample(), {}, (zone) => {
        zone.addModulators([modulator]);
    });
    expect(() => {
        bank.instruments[0].globalZone.addModulators([modulator]);
    }).toThrow("already belongs to a zone");
});

describe("the sound of a step of 20 dB at CC 64", () => {
    const step = stepCurve();
    const bank = makeBank(sineSample(), {}, (zone) => {
        zone.addModulators([
            curveModulator(step, GeneratorTypes.initialAttenuation, 200)
        ]);
    });
    const levelAt = async (value: number) => {
        const left = await renderLeft(
            bank,
            [
                { time: 0, run: (s) => s.controllerChange(0, CC, value) },
                ...note(0.01)
            ],
            0.3
        );
        return levelDb(left, 0.1, 0.3);
    };

    test("is louder below it", async () => {
        expect((await levelAt(63)) - (await levelAt(64))).toBeNear(20, 0.1);
    });

    test("changes with setPoints", async () => {
        const low = await levelAt(63);
        step.setPoints([
            { x: 0, y: 0 },
            { x: 16_383, y: 0 }
        ]);
        expect(await levelAt(64)).toBeNear(low, 0.01);
    });
});
