// Assertion tests for the default modulators of a sound bank: the list of a new bank (SFe 4.0, section 7.3),
// The standard list that programs compare with, and replacing the list.
import { describe, expect, test } from "vitest";
import {
    BasicSoundBank,
    CustomCurve,
    GeneratorTypes,
    Modulator,
    SPESSASYNTH_DEFAULT_MODULATORS
} from "../../src";
import { fixed } from "../utils/modulators";
import { readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";

const { attackVolEnv, initialFilterFc } = GeneratorTypes;
const STANDARD = SPESSASYNTH_DEFAULT_MODULATORS.map(String);
const curveUses = (bank: BasicSoundBank) =>
    bank.customCurves.map((c) => c.useCount);

describe("a new bank", () => {
    const bank = new BasicSoundBank();

    test("is an SFe bank", () => {
        expect(bank.type).toBe("sfe");
    });

    // The channel pressure isn't one of them, unlike in SF2
    test("has 15 default modulators", () => {
        const none = "noController linear unipolar positive";
        const list = bank.defaultModulators.map((m) => {
            const amountSource = String(m.secondarySource);
            return [
                String(m.primarySource),
                m.destination,
                m.transformAmount,
                ...(amountSource === none ? [] : [amountSource])
            ];
        });
        const g = GeneratorTypes;
        expect(list).toEqual([
            [
                "noteOnVelocity concave unipolar negative",
                g.initialAttenuation,
                960
            ],
            [
                "modulationWheel linear unipolar positive",
                g.vibLfoToPitch,
                1600,
                "modulationDepthRange linear unipolar positive"
            ],
            ["mainVolume concave unipolar negative", g.initialAttenuation, 960],
            [
                "pitchWheel linear bipolar positive",
                g.fineTune,
                12_700,
                "pitchWheelRange linear unipolar positive"
            ],
            ["pan linear bipolar positive", g.pan, 500],
            ["expression concave unipolar negative", g.initialAttenuation, 960],
            ["reverbDepth linear unipolar positive", g.reverbEffectsSend, 1000],
            ["chorusDepth linear unipolar positive", g.chorusEffectsSend, 1000],
            ["attackTime Attack time bipolar positive", g.attackVolEnv, 9600],
            [
                "decayTime Decay and release time bipolar positive",
                g.decayVolEnv,
                9600
            ],
            [
                "releaseTime Decay and release time bipolar positive",
                g.releaseVolEnv,
                9600
            ],
            ["brightness linear bipolar positive", g.initialFilterFc, 4800],
            [
                "filterResonance linear bipolar positive",
                g.filterQOffset,
                250,
                "filterResonance switch unipolar positive"
            ],
            ["softPedal switch unipolar positive", g.initialFilterFc, -1200],
            [
                "variationDepth linear unipolar positive",
                g.variationEffectsSend,
                1000
            ]
        ]);
    });

    test("has the standard list with its own two curves", () => {
        expect(bank.defaultModulators.map(String)).toEqual(STANDARD);
        expect(curveUses(bank)).toEqual([1, 2]);
    });
});

// Their points are at the source values of the controller (SFe 4.0, section 7.2)
test("the curve of the attack time is in the middle at CC 69 and ends at CC 127", () => {
    const [curve] = new BasicSoundBank().customCurves;
    expect(curve.name).toBe("Attack time");
    expect(curve.points).toContainEqual({ x: 128 * 69, y: 8192 });
    expect(curve.points.at(-1)!.x).toBe(128 * 127);
});

describe("the standard list", () => {
    const attack = SPESSASYNTH_DEFAULT_MODULATORS.find(
        (m) => m.destination === attackVolEnv
    )!;
    const standardCurve = attack.primarySource.curve as CustomCurve;

    test("can't be changed", () => {
        expect(() => {
            SPESSASYNTH_DEFAULT_MODULATORS[0].transformAmount = 1;
        }).toThrow(TypeError);
    });

    test("can't be given to a bank", () => {
        expect(() => {
            new BasicSoundBank().defaultModulators =
                SPESSASYNTH_DEFAULT_MODULATORS;
        }).toThrow("The standard default modulators are for comparing only");
    });

    test("can be copied into a bank, also a single modulator", () => {
        const copy = Modulator.copyFrom(attack);
        const curve = copy.primarySource.curve as CustomCurve;
        expect(curve).not.toBe(standardCurve);
        expect(curve.isIdentical(standardCurve)).toBe(true);

        const bank = makeBank(sineSample(), {}, (zone) => {
            zone.addModulators([copy]);
        });
        bank.addCustomCurves([curve]);
        const [read] = readBackSFe(bank).instruments[0].zones[0].modulators;
        expect(Modulator.isIdentical(read, attack, true)).toBe(true);
    });

    test("isn't linked to a bank by its copies", () => {
        const bank = new BasicSoundBank("sfe", false);
        bank.defaultModulators = SPESSASYNTH_DEFAULT_MODULATORS.map((m) =>
            Modulator.copyFrom(m)
        );
        expect(bank.defaultModulators.map(String)).toEqual(STANDARD);
        expect(standardCurve.useCount).toBe(0);
    });
});

describe("resetDefaultModulators", () => {
    test("restores the list and its curves, also the second time", () => {
        const bank = makeBank(sineSample());
        bank.defaultModulators = bank.defaultModulators.slice(0, 12);
        for (let i = 0; i < 2; i++) {
            bank.resetDefaultModulators();
            expect(bank.defaultModulators.map(String)).toEqual(STANDARD);
            expect(curveUses(bank)).toEqual([1, 2]);
        }
        expect(readBackSFe(bank).defaultModulators.map(String)).toEqual(
            STANDARD
        );
    });
});

test("destroySoundBank removes the default modulators and their curves", () => {
    const bank = makeBank(sineSample());
    bank.destroySoundBank();
    expect(bank.defaultModulators).toEqual([]);
    expect(bank.customCurves).toEqual([]);
});

// Every voice looks at this list, so it is made only once
test("of identical modulators only the last one is in the effective list, which follows a new list", () => {
    const bank = makeBank(sineSample());
    expect(bank.effectiveDefaultModulators.map(String)).toEqual(STANDARD);
    bank.defaultModulators = [
        fixed(initialFilterFc, -100),
        fixed(initialFilterFc, -200)
    ];
    const effective = bank.effectiveDefaultModulators;
    expect(effective.map((m) => m.transformAmount)).toEqual([-200]);
    expect(bank.effectiveDefaultModulators).toBe(effective);
});
