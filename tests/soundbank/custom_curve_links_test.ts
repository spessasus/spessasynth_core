// Assertion tests for the links between the custom curves of a bank and the modulators that use them.
// A curve can only be deleted when no modulator uses it.
import { describe, expect, test } from "vitest";
import {
    BasicSoundBank,
    CustomCurve,
    GeneratorTypes,
    type MIDIController,
    MIDIControllers,
    Modulator,
    ModulatorCurveTypes,
    ModulatorSource,
    SoundBankCloner,
    SoundBankLoader
} from "../../src";
import { fromCC } from "../utils/modulators";
import { makeBank, sineSample } from "../utils/render_bank";

const { chorusEffectsSend, pan } = GeneratorTypes;
const { undefinedCC20, undefinedCC21 } = MIDIControllers;

const curveTo = (y: number) =>
    new CustomCurve([
        { x: 0, y: 0 },
        { x: 16_384, y }
    ]);
const withCurve = (curve: CustomCurve, cc: MIDIController = undefinedCC20) =>
    new Modulator(
        new ModulatorSource(cc, curve, true),
        new ModulatorSource(),
        pan,
        100
    );
// How many sources of the bank's modulators really use each curve
function usesOf(bank: BasicSoundBank) {
    const zones = [...bank.presets, ...bank.instruments].flatMap((element) => [
        element.globalZone,
        ...element.zones
    ]);
    const curves = [
        ...bank.defaultModulators,
        ...zones.flatMap((zone) => zone.modulators)
    ].flatMap((m) => [m.primarySource.curve, m.secondarySource.curve]);
    return bank.customCurves.map(
        (curve) => curves.filter((c) => c === curve).length
    );
}
const countsOf = (bank: BasicSoundBank) =>
    bank.customCurves.map((curve) => curve.useCount);

describe("a merged bank", () => {
    const first = new BasicSoundBank();
    const merged = BasicSoundBank.mergeSoundBanks(first, new BasicSoundBank());

    test("has its own copies of the curves", () => {
        expect(merged.customCurves).toHaveLength(2);
        for (const curve of merged.customCurves)
            expect(first.customCurves).not.toContain(curve);
        expect(countsOf(merged)).toEqual([1, 2]);
        expect(usesOf(merged)).toEqual([1, 2]);
    });

    test("doesn't use the curves of the first bank", () => {
        expect(countsOf(first)).toEqual([1, 2]);
        const [curve] = first.customCurves;
        expect(() => {
            first.deleteCustomCurve(curve);
        }).toThrow("is still used by 1 modulator sources");
        first.defaultModulators = [];
        for (const c of first.customCurves.slice()) first.deleteCustomCurve(c);
        expect(first.customCurves).toEqual([]);
    });
});

test("deleting an instrument or a preset takes its uses of a curve away, restoring brings them back", () => {
    const curve = curveTo(16_384);
    const bank = makeBank(sineSample(), {}, (_, b) => {
        b.addCustomCurves([curve]);
    });
    const [instrument] = bank.instruments;
    const [preset] = bank.presets;
    for (const { globalZone, zones } of [instrument, preset])
        for (const zone of [globalZone, zones[0]])
            zone.addModulators([withCurve(curve)]);
    expect(curve.useCount).toBe(4);

    bank.deletePreset(preset);
    expect(curve.useCount).toBe(2);
    bank.deleteInstrument(instrument);
    expect(curve.useCount).toBe(0);

    bank.addInstruments([instrument]);
    instrument.restore();
    expect(curve.useCount).toBe(2);
    bank.addPresets([preset]);
    preset.restore();
    expect(curve.useCount).toBe(4);
});

// A modulator can only be in one place. When one of them can't be added, none is
describe("a modulator that is in a zone already", () => {
    const TAKEN = "already belongs to a zone or to the default modulators";
    const makeZones = () => {
        const curve = curveTo(16_384);
        const taken = withCurve(curve);
        const bank = makeBank(sineSample(), {}, (zone, b) => {
            b.addCustomCurves([curve]);
            zone.addModulators([taken]);
        });
        const [{ globalZone, zones }] = bank.instruments;
        return { bank, curve, taken, zone: zones[0], globalZone };
    };

    test("makes addModulators add none of its modulators", () => {
        const { curve, globalZone, taken } = makeZones();
        const other = withCurve(curve, undefinedCC21);
        expect(() => {
            globalZone.addModulators([other, taken]);
        }).toThrow(TAKEN);
        expect(globalZone.modulators).toEqual([]);
        expect(curve.useCount).toBe(1);

        globalZone.addModulators([other]);
        expect(globalZone.modulators).toEqual([other]);
        expect(curve.useCount).toBe(2);
        // Also not into the same zone again
        expect(() => {
            globalZone.addModulators([other]);
        }).toThrow(TAKEN);
    });

    test("makes setModulators keep the old ones", () => {
        const { curve, globalZone, taken } = makeZones();
        const old = withCurve(curve, undefinedCC21);
        globalZone.addModulators([old]);
        expect(() => {
            globalZone.setModulators([taken]);
        }).toThrow(TAKEN);
        expect(globalZone.modulators).toEqual([old]);
        expect(curve.useCount).toBe(2);
    });

    test("makes the default modulators stay the same", () => {
        const { bank, taken } = makeZones();
        const old = bank.defaultModulators;
        expect(() => {
            bank.defaultModulators = [...old, taken];
        }).toThrow(TAKEN);
        expect(bank.defaultModulators).toEqual(old);
        expect(countsOf(bank)).toEqual([1, 2, 1]);
        expect(usesOf(bank)).toEqual([1, 2, 1]);
    });

    test("is refused, and so is a new one that is twice in one call", () => {
        const { curve, zone } = makeZones();
        const twice = withCurve(curve, undefinedCC21);
        expect(() => {
            zone.addModulators([twice, twice]);
        }).toThrow(TAKEN);
        expect(curve.useCount).toBe(1);
    });
});

describe("a clone", () => {
    const curves = [curveTo(16_384), curveTo(8192)];
    const source = makeBank(sineSample(), {}, (zone, b) => {
        b.addCustomCurves(curves);
        zone.addModulators([
            withCurve(curves[0]),
            withCurve(curves[1], undefinedCC21)
        ]);
    });

    // With a name for each copy, the next clone would copy them again
    test("copies curves without a name only the first time", () => {
        const target = new BasicSoundBank();
        const [preset] = source.presets;
        for (let i = 0; i < 3; i++)
            new SoundBankCloner(target, { reuseByName: true }).clonePreset(
                preset
            );
        const copied = target.customCurves.slice(2);
        expect(copied.map(({ name, points }) => ({ name, points }))).toEqual(
            curves.map(({ points }) => ({ name: "", points }))
        );
    });

    test("of the whole bank keeps the names", () => {
        expect(
            BasicSoundBank.copyFrom(source).customCurves.map((c) => c.name)
        ).toEqual(source.customCurves.map((c) => c.name));
    });
});

// The writer makes zones of its own from the bank's modulators
test("writing DLS leaves the modulators and the links alone", () => {
    const send = fromCC(MIDIControllers.chorusDepth, chorusEffectsSend, 350);
    const bank = makeBank(sineSample(), {}, (zone) => {
        zone.addModulators([send]);
    });
    const read = SoundBankLoader.fromArrayBuffer(bank.writeDLS());
    expect(bank.instruments[0].zones[0].modulators).toEqual([send]);
    expect(countsOf(bank)).toEqual([1, 2]);
    expect(usesOf(bank)).toEqual([1, 2]);
    // It can be written again
    const second = SoundBankLoader.fromArrayBuffer(read.writeDLS());
    expect(second.presets).toHaveLength(1);
});

test("a curve isn't identical to a source whose curve is missing", () => {
    const real = new ModulatorSource(undefinedCC20, curveTo(16_384), true);
    const CC = 0x80;
    const missing = ModulatorSource.fromSourceEnum(
        (ModulatorCurveTypes.custom << 10) | CC | undefinedCC20
    );
    expect(missing.curveType).toBe(ModulatorCurveTypes.custom);
    expect(real.isIdentical(missing)).toBe(false);
    expect(missing.isIdentical(real)).toBe(false);
});
