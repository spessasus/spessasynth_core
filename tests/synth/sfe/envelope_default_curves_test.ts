// Assertion tests for the default modulators of CC 73, 75 and 72 (attack, decay and release time).
// They use custom curves that the bank owns, like any other curves.
// SFe always writes them, SF2 drops them and restores them on load.
import { describe, expect, test } from "vitest";
import {
    BasicSoundBank,
    CustomCurve,
    GeneratorTypes,
    type MIDIController,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource
} from "../../../src";
import { makeBank, sineSample } from "../../utils/render_bank";
import { readBackSF2, readBackSFe } from "../../utils/read_back";

const defaultsFor = (bank: BasicSoundBank, cc: MIDIController) =>
    bank.defaultModulators.filter((m) => m.primarySource.isController(cc));
const defaultsOf = (bank: BasicSoundBank) => bank.defaultModulators.map(String);
const curvesOf = (bank: BasicSoundBank) =>
    bank.customCurves.map((c) => `${c.name}: ${c.useCount}`);

// Decay and release share a curve
const BANK_CURVES = ["Attack time: 1", "Decay and release time: 2"];

for (const [name, cc, destination] of [
    ["attack", MIDIControllers.attackTime, GeneratorTypes.attackVolEnv],
    ["decay", MIDIControllers.decayTime, GeneratorTypes.decayVolEnv],
    ["release", MIDIControllers.releaseTime, GeneratorTypes.releaseVolEnv]
] as const)
    describe(`the ${name} time (CC ${cc})`, () => {
        const modulators = defaultsFor(new BasicSoundBank(), cc);
        const [{ primarySource, transformAmount }] = modulators;
        const timecentsAt = (value: number) =>
            (primarySource.curve as CustomCurve).getValue(
                value << 7,
                true,
                false
            ) * transformAmount;

        test("only changes its own stage", () => {
            expect(modulators.map((m) => m.destination)).toEqual([destination]);
        });

        test("is neutral at 64 and much shorter at 0", () => {
            expect(timecentsAt(0)).toBeNear(-9600, 1);
            expect(timecentsAt(48)).toBeNear(-2400, 1);
            expect(timecentsAt(64)).toBeNear(0, 1);
        });

        test("never gets shorter as the controller goes up", () => {
            const times = Array.from({ length: 128 }, (_, v) => timecentsAt(v));
            const sorted = [...times];
            sorted.sort((a, b) => a - b);
            expect(times).toEqual(sorted);
        });
    });

describe("every bank", () => {
    test("has its own two curves", () => {
        const bank = new BasicSoundBank();
        expect(curvesOf(bank)).toEqual(BANK_CURVES);
        const [attack] = bank.customCurves;
        expect(attack.linkedTo).toEqual([bank]);
        expect(defaultsFor(bank, MIDIControllers.attackTime)).toMatchObject([
            { primarySource: { curve: attack } }
        ]);
        expect(new BasicSoundBank().customCurves[0]).not.toBe(attack);
    });

    test("has its own two curves when it is a copy", () => {
        const bank = new BasicSoundBank();
        const copy = BasicSoundBank.copyFrom(bank);
        expect(curvesOf(copy)).toEqual(BANK_CURVES);
        expect(copy.customCurves[0]).not.toBe(bank.customCurves[0]);
    });

    test("unlinks them when the modulators go", () => {
        const bank = new BasicSoundBank();
        bank.defaultModulators = bank.defaultModulators.filter(
            (m) => !m.usesCustomCurve
        );
        expect(curvesOf(bank)).toEqual([
            "Attack time: 0",
            "Decay and release time: 0"
        ]);
    });
});

describe("a file", () => {
    test("in SFe has all default modulators and both curves", () => {
        const bank = makeBank(sineSample());
        const read = readBackSFe(bank);
        expect(defaultsOf(read)).toEqual(defaultsOf(bank));
        expect(curvesOf(read)).toEqual(BANK_CURVES);
    });

    test("in SF2 without a DMOD chunk gets them on load", () => {
        const bank = makeBank(sineSample());
        const read = readBackSF2(bank);
        expect(defaultsOf(read)).toEqual(defaultsOf(bank));
        expect(curvesOf(read)).toEqual(BANK_CURVES);
    });

    // SF2 writes a DMOD chunk only when the default modulators aren't the usual ones
    describe("with other default modulators", () => {
        const withoutSoftPedal = () => {
            const bank = makeBank(sineSample());
            bank.defaultModulators = bank.defaultModulators.filter(
                (m) => m.primarySource.index !== MIDIControllers.softPedal
            );
            return bank;
        };

        test("in SFe has the same ones and the curves", () => {
            const bank = withoutSoftPedal();
            const read = readBackSFe(bank);
            expect(defaultsOf(read)).toEqual(defaultsOf(bank));
            expect(curvesOf(read)).toEqual(BANK_CURVES);
            expect(read.customCurves[0].points).toEqual(
                bank.customCurves[0].points
            );
        });

        // CC 71 to filterQOffset is SFe only. SF2 drops it and the reader doesn't add it back (SFe 4.0, section 9.2)
        test("in SF2 gets the envelope ones back, but not CC 71", () => {
            const bank = withoutSoftPedal();
            const read = readBackSF2(bank);
            const sorted = (modulators: string[]) => {
                modulators.sort((a, b) => a.localeCompare(b));
                return modulators;
            };
            expect(sorted(defaultsOf(read))).toEqual(
                sorted(
                    defaultsOf(bank).filter(
                        (m) => !m.includes("to: filterQOffset")
                    )
                )
            );
            expect(curvesOf(read)).toEqual(BANK_CURVES);
        });

        test("in SF2 doesn't get them back when there is a CC 73 modulator already", () => {
            const bank = makeBank(sineSample());
            bank.defaultModulators = [
                ...bank.defaultModulators.filter((m) => !m.usesCustomCurve),
                new Modulator(
                    new ModulatorSource(
                        MIDIControllers.attackTime,
                        ModulatorCurveTypes.linear,
                        true,
                        true
                    ),
                    new ModulatorSource(),
                    GeneratorTypes.attackVolEnv,
                    0
                )
            ];
            const read = readBackSF2(bank);
            expect(defaultsFor(read, MIDIControllers.attackTime)).toMatchObject(
                [{ transformAmount: 0 }]
            );
            expect(defaultsFor(read, MIDIControllers.releaseTime)).toEqual([]);
            expect(read.defaultModulators.some((m) => m.usesCustomCurve)).toBe(
                false
            );
        });
    });
});
