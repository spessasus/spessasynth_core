import {
    BasicPreset,
    BasicSoundBank,
    CustomCurve,
    GeneratorTypes,
    Modulator,
    ModulatorSource,
    SoundBankLoader
} from "../../src";
import { check, finish } from "../utils/check";

// More than V8 takes as call arguments with its default stack
const PRESET_COUNT = 400_000;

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

try {
    const added = new BasicSoundBank();
    added.addCompletePresets(presets);
    check(
        added.presets.length === PRESET_COUNT,
        "addCompletePresets takes them all"
    );
} catch (error) {
    check(false, `addCompletePresets takes them all (${String(error)})`);
}

const curvePresets = new Array<BasicPreset>();
const presetCurves = new Array<CustomCurve>();
for (let i = 0; i < PRESET_COUNT; i++) {
    const preset = new BasicPreset(bank);
    preset.name = `Curve preset ${i}`;
    const curve = new CustomCurve([
        { x: 0, y: 0 },
        { x: 16_384, y: 16_384 }
    ]);
    presetCurves.push(curve);
    preset
        .createZone(instrument)
        .addModulators(
            new Modulator(
                new ModulatorSource(1, curve, true),
                new ModulatorSource(),
                GeneratorTypes.initialAttenuation,
                100,
                0
            )
        );
    curvePresets.push(preset);
}

try {
    const added = new BasicSoundBank();
    const before = added.customCurves.length;
    added.addCompletePresets(curvePresets);
    check(
        added.customCurves.length === before + PRESET_COUNT,
        "addCompletePresets takes all the curves"
    );
    const listed = new BasicSoundBank("sfe", false);
    listed.addPresets(curvePresets);
    listed.addCustomCurves(presetCurves);
    check(
        listed.presets.length === PRESET_COUNT &&
            listed.customCurves.length === PRESET_COUNT,
        "the add methods take long arrays"
    );
    const merged = BasicSoundBank.mergeSoundBanks(added);
    const mergedCurves = new Set(merged.customCurves);
    check(
        merged.customCurves.length === added.customCurves.length &&
            presetCurves.every((c) => mergedCurves.has(c)),
        "mergeSoundBanks keeps all the curves"
    );
} catch (error) {
    check(false, `the curves are added and merged (${String(error)})`);
}

for (const batchSize of [63, 64]) {
    const target = new BasicSoundBank("sfe", false);
    const fresh = Array.from(
        { length: batchSize + 3 },
        () =>
            new CustomCurve([
                { x: 0, y: 0 },
                { x: 16_384, y: 16_384 }
            ])
    );
    const present = fresh.slice(0, 10);
    target.addCustomCurves(present);
    const batch = [...fresh.slice(5), fresh[20], fresh[0]];
    target.addCustomCurves(batch);
    const expected = [...present, ...fresh.slice(10)];
    check(
        target.customCurves.length === expected.length &&
            expected.every((c, index) => target.customCurves[index] === c),
        `a batch of ${batch.length} curves skips the ones already added`
    );
}

for (const preset of presets) {
    bank.presets.push(preset);
}
try {
    const file = bank.writeSFe();
    const loaded = SoundBankLoader.fromArrayBuffer(file);
    check(
        loaded.presets.length === bank.presets.length,
        "the written bank loads with every preset"
    );
} catch (error) {
    check(false, `the written bank loads with every preset (${String(error)})`);
}

finish("large_bank_stack_test");
