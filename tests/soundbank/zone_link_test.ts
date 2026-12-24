import { expect, test } from "vitest";
import {
    BasicInstrument,
    BasicPreset,
    BasicSoundBank,
    SoundBankLoader
} from "../../src";

const bank = SoundBankLoader.fromArrayBuffer(
    BasicSoundBank.getSampleSoundBankFile()
);
const preset = bank.presets[0];
const inst = bank.instruments[0];
const sample = bank.samples[0];

// The tests run in this order, each one leaves the links as it found them
test("a loaded bank links the instrument once and the sample twice", () => {
    expect(inst.useCount).toBe(1);
    expect(sample.useCount).toBe(2);
});

test("a preset is deleted and restored, like an undo would", () => {
    bank.deletePreset(preset);
    expect(inst.useCount, "deleting the preset unlinks the instrument").toBe(0);
    expect(
        inst.zones.map((z) => z.useCount),
        "zone use counts drop"
    ).toEqual([0, 0]);
    bank.addPresets([preset]);
    preset.restore();
    // It's linked to the same preset again
    expect(inst.useCount).toBe(1);
    expect(inst.linkedTo[0]).toBe(preset);
    expect(
        inst.zones.map((z) => z.useCount),
        "zone use counts come back"
    ).toEqual([1, 1]);
});

test("an instrument is deleted and restored (its preset goes first)", () => {
    bank.deletePreset(preset);
    bank.deleteInstrument(inst);
    expect(sample.useCount, "deleting the instrument unlinks the sample").toBe(
        0
    );
    bank.addInstruments([inst]);
    inst.restore();
    bank.addPresets([preset]);
    preset.restore();
    // The sample is linked to the same instrument again
    expect(sample.useCount).toBe(2);
    expect(sample.linkedTo.every((i) => i === inst)).toBe(true);
    expect(inst.useCount, "instrument is linked again").toBe(1);
});

test("unlinked zones, like the ones of a preview, never change the links", () => {
    const wrapperInst = new BasicInstrument();
    wrapperInst.name = "Preview";
    const iz = wrapperInst.createZone(sample, false);
    expect(
        sample.useCount,
        "unlinked instrument zone keeps the sample count"
    ).toBe(2);
    const wrapperPreset = new BasicPreset(bank);
    wrapperPreset.name = "Preview";
    const pz = wrapperPreset.createZone(inst, false);
    expect(
        inst.useCount,
        "unlinked preset zone keeps the instrument count"
    ).toBe(1);

    // Swapping the child of an unlinked zone must not link either
    iz.sample = bank.samples[0];
    pz.instrument = inst;
    expect(sample.useCount).toBe(2);
    expect(inst.useCount).toBe(1);

    // Deleting the wrappers must not unlink anything real
    wrapperPreset.delete();
    wrapperInst.delete();
    expect(sample.useCount).toBe(2);
    expect(inst.useCount).toBe(1);
});

test("swapping the child of a linked zone moves the link", () => {
    const other = new BasicInstrument();
    other.name = "Other";
    other.createZone(sample);
    expect(sample.useCount, "a normal zone links the sample").toBe(3);
    preset.zones[0].instrument = other;
    expect(inst.useCount).toBe(0);
    expect(other.useCount).toBe(1);
});
