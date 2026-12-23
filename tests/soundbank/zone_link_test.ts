import {
    BasicInstrument,
    BasicPreset,
    BasicSoundBank,
    SoundBankLoader
} from "../../src";
import { check, finish } from "../utils/check";

const bank = SoundBankLoader.fromArrayBuffer(
    BasicSoundBank.getSampleSoundBankFile()
);
const preset = bank.presets[0];
const inst = bank.instruments[0];
const sample = bank.samples[0];

check(inst.useCount === 1, "loaded bank links the instrument");
check(sample.useCount === 2, "loaded bank links the sample twice");

// Delete and restore a preset, like an undo would
bank.deletePreset(preset);
check(inst.useCount === 0, "deleting the preset unlinks the instrument");
check(
    inst.zones.every((z) => z.useCount === 0),
    "zone use counts drop"
);
bank.addPresets([preset]);
preset.restore();
check(
    inst.useCount === 1 && inst.linkedTo[0] === preset,
    "restore relinks the same preset"
);
check(
    inst.zones.every((z) => z.useCount === 1),
    "zone use counts come back"
);

// Delete and restore an instrument (its preset goes first)
bank.deletePreset(preset);
bank.deleteInstrument(inst);
check(sample.useCount === 0, "deleting the instrument unlinks the sample");
bank.addInstruments([inst]);
inst.restore();
bank.addPresets([preset]);
preset.restore();
check(
    sample.useCount === 2 && sample.linkedTo.every((i) => i === inst),
    "restore relinks the sample to the same instrument"
);
check(inst.useCount === 1, "instrument is linked again");

// Unlinked zones (preview wrappers)
const wrapperInst = new BasicInstrument();
wrapperInst.name = "Preview";
const iz = wrapperInst.createZone(sample, false);
check(sample.useCount === 2, "unlinked instrument zone keeps the sample count");
const wrapperPreset = new BasicPreset(bank);
wrapperPreset.name = "Preview";
const pz = wrapperPreset.createZone(inst, false);
check(inst.useCount === 1, "unlinked preset zone keeps the instrument count");

// Swapping the child of an unlinked zone must not link either
iz.sample = bank.samples[0];
pz.instrument = inst;
check(
    sample.useCount === 2 && inst.useCount === 1,
    "swapping children of unlinked zones links nothing"
);

// Deleting the wrappers must not unlink anything real
wrapperPreset.delete();
wrapperInst.delete();
check(
    sample.useCount === 2 && inst.useCount === 1,
    "deleting the wrappers keeps the real links"
);

// A linked zone swap still moves the link
const other = new BasicInstrument();
other.name = "Other";
other.createZone(sample);
check(sample.useCount === 3, "a normal zone links the sample");
preset.zones[0].instrument = other;
check(
    inst.useCount === 0 && other.useCount === 1,
    "a normal swap moves the link"
);

finish("zone_link_test");
