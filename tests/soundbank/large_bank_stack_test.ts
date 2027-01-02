import { expect, test } from "vitest";
import {
    BasicPreset,
    BasicSoundBank,
    CustomCurve,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorSource,
    SoundBankLoader
} from "../../src";
import { fromCC } from "../utils/modulators";

// More than V8 takes as call arguments with its default stack
const PRESET_COUNT = 400_000;
const MODULATOR_COUNT = 200_000;

const makeCurve = () =>
    new CustomCurve([
        { x: 0, y: 0 },
        { x: 16_384, y: 16_384 }
    ]);

const bank = SoundBankLoader.fromArrayBuffer(
    BasicSoundBank.getSampleSoundBankFile()
);
const [instrument] = bank.instruments;
const presets = new Array<BasicPreset>();
for (let i = 0; i < PRESET_COUNT; i++) {
    const preset = new BasicPreset(bank);
    preset.name = `Preset ${i}`;
    preset.program = i % 128;
    preset.bankMSB = Math.floor(i / 128) % 128;
    preset.bankLSB = Math.floor(i / 16_384);
    preset.createZone(instrument);
    presets.push(preset);
}

test("addCompletePresets takes them all", () => {
    const added = new BasicSoundBank();
    added.addCompletePresets(presets);
    expect(added.presets).toHaveLength(PRESET_COUNT);
});

test("presets with a curve each are added, listed and merged", () => {
    const curvePresets = new Array<BasicPreset>();
    const presetCurves = new Array<CustomCurve>();
    for (let i = 0; i < PRESET_COUNT; i++) {
        const preset = new BasicPreset(bank);
        preset.name = `Curve preset ${i}`;
        const curve = makeCurve();
        presetCurves.push(curve);
        preset
            .createZone(instrument)
            .addModulators([
                new Modulator(
                    new ModulatorSource(1, curve, true),
                    new ModulatorSource(),
                    GeneratorTypes.initialAttenuation,
                    100,
                    0
                )
            ]);
        curvePresets.push(preset);
    }

    const added = new BasicSoundBank();
    const before = added.customCurves.length;
    added.addCompletePresets(curvePresets);
    expect(added.customCurves).toHaveLength(before + PRESET_COUNT);

    const listed = new BasicSoundBank("sfe", false);
    listed.addPresets(curvePresets);
    listed.addCustomCurves(presetCurves);
    expect(listed.presets).toHaveLength(PRESET_COUNT);
    expect(listed.customCurves).toHaveLength(PRESET_COUNT);

    const merged = BasicSoundBank.mergeSoundBanks(added);
    const mergedCurves = new Set(merged.customCurves);
    expect(merged.customCurves).toHaveLength(added.customCurves.length);
    expect(presetCurves.every((c) => mergedCurves.has(c))).toBe(true);
});

// Short and long batches are compared in different ways, the limit is 64
for (const batchSize of [63, 64]) {
    test(`a batch of ${batchSize} curves skips the ones already added`, () => {
        const target = new BasicSoundBank("sfe", false);
        const fresh = Array.from({ length: batchSize + 3 }, () => makeCurve());
        const present = fresh.slice(0, 10);
        target.addCustomCurves(present);
        // Six of them are in the bank already, and one is in the batch twice
        const batch = [...fresh.slice(5), fresh[20], fresh[0]];
        expect(batch).toHaveLength(batchSize);
        target.addCustomCurves(batch);
        const expected = [...present, ...fresh.slice(10)];
        expect(target.customCurves).toHaveLength(expected.length);
        expect(target.customCurves.every((c, i) => c === expected[i])).toBe(
            true
        );
    });
}

test("the written bank loads with every preset", () => {
    for (const preset of presets) bank.presets.push(preset);
    const loaded = SoundBankLoader.fromArrayBuffer(bank.writeSFe());
    expect(loaded.presets).toHaveLength(bank.presets.length);
});

test("a zone with this many modulators is written and read back", () => {
    const small = SoundBankLoader.fromArrayBuffer(
        BasicSoundBank.getSampleSoundBankFile()
    );
    const { globalZone } = small.instruments[0];
    globalZone.setModulators(
        Array.from({ length: MODULATOR_COUNT }, (_, i) =>
            fromCC(MIDIControllers.expression, GeneratorTypes.pan, i % 100)
        )
    );
    const loaded = SoundBankLoader.fromArrayBuffer(small.writeSFe());
    const { modulators } = loaded.instruments[0].globalZone;
    expect(modulators).toHaveLength(MODULATOR_COUNT);
    expect(modulators[MODULATOR_COUNT - 1].transformAmount).toBe(
        (MODULATOR_COUNT - 1) % 100
    );
});
