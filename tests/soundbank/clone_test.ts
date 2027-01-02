import { expect, test } from "vitest";
import {
    BasicInstrument,
    BasicPreset,
    BasicSample,
    BasicSoundBank,
    SampleTypes,
    SoundBankCloner,
    SpessaLog
} from "../../src";
import { makeTestBank } from "../sound/test_bank";

// Checks the clone options and SoundBankCloner

SpessaLog.setLogLevel(false, false, false);
await BasicSoundBank.ready;

const makeSample = (name: string) => {
    const s = new BasicSample(
        name,
        44_100,
        60,
        0,
        SampleTypes.monoSample,
        0,
        10
    );
    s.setAudioData(new Float32Array(20).fill(0.5), 44_100);
    return s;
};

// Source bank: two presets sharing one instrument with a stereo pair
const source = new BasicSoundBank();
const left = makeSample("Pad L");
const right = makeSample("Pad R");
left.setLinkedSample(right, SampleTypes.leftSample);
const mono = makeSample("Mono");
const inst = new BasicInstrument();
inst.name = "Pad";
inst.createZone(left);
inst.createZone(mono);
const p1 = new BasicPreset(source);
p1.name = "Pad 1";
p1.createZone(inst);
const p2 = new BasicPreset(source);
p2.name = "Pad 2";
p2.program = 1;
p2.createZone(inst);
source.addSamples([left, right, mono]);
source.addInstruments([inst]);
source.addPresets([p1, p2]);

test("by default, elements with the same name are reused", () => {
    const target = new BasicSoundBank();
    const a = target.clonePreset(p1);
    const b = target.clonePreset(p1);
    expect(a, "the second clone gives the same preset").toBe(b);
    // The pair, the mono sample and the instrument come with it
    expect(target.samples).toHaveLength(3);
    expect(target.instruments).toHaveLength(1);
    const l = target.samples.find((s) => s.name === "Pad L");
    // The stereo pair is copied and linked to each other
    expect(l?.linkedSample?.name).toBe("Pad R");
    expect(l?.linkedSample).not.toBe(right);
    expect(right.linkedSample, "the original pair stays linked").toBe(left);
});

test("a paste into the same bank, like in SpessaFont, copies the element and reuses its children", () => {
    const cloner = new SoundBankCloner(source, {
        reuseByName: false,
        addToBank: false
    });
    const pasted = cloner.clonePreset(p1);
    expect(pasted.name, "a duplicate gets a free name").toBe("Pad 1-1");
    expect(pasted.zones[0].instrument, "children are reused by name").toBe(
        inst
    );
    // With addToBank false, the preset isn't added
    expect(source.presets).toHaveLength(2);
    expect(source.presets).not.toContain(pasted);
    // The list of created elements holds only the new preset
    expect(cloner.created.presets).toHaveLength(1);
    expect(cloner.created.instruments).toHaveLength(0);
    // Undo the zone link the paste made
    pasted.delete();
});

test("a full copy has a shared instrument only once", () => {
    const cloner = new SoundBankCloner(source, {
        reuseByName: false,
        reuseChildren: "none",
        addToBank: false
    });
    const a = cloner.clonePreset(p1);
    const b = cloner.clonePreset(p2);
    expect(a.zones[0].instrument).toBe(b.zones[0].instrument);
    expect(a.zones[0].instrument).not.toBe(inst);
    expect(
        cloner.created.samples.map((s) => s.name),
        "the samples get free names"
    ).toEqual(["Pad L-1", "Pad R-1", "Mono-1"]);
    const l = cloner.created.samples[0];
    // The copied pair links to each other
    expect(l.linkedSample).toBe(cloner.created.samples[1]);
    expect(l.sampleType).toBe(SampleTypes.leftSample);
    // Nothing is added to the bank
    expect(source.samples).toHaveLength(3);
    expect(source.instruments).toHaveLength(1);
    a.delete();
    b.delete();
    cloner.created.instruments[0].delete();
});

test("children can be reused by identity, whatever their names are", () => {
    const twin = new BasicInstrument();
    twin.name = inst.name;
    twin.createZone(mono);
    source.addInstruments([twin]);
    const p3 = new BasicPreset(source);
    p3.name = "Twin user";
    p3.createZone(twin);
    source.addPresets([p3]);

    const cloner = new SoundBankCloner(source, {
        reuseByName: false,
        reuseChildren: "identity",
        addToBank: false
    });
    const copy = cloner.clonePreset(p3);
    // The same instrument stays, even with a repeated name
    expect(copy.zones[0].instrument).toBe(twin);
    expect(cloner.created.instruments).toHaveLength(0);
    expect(cloner.created.samples).toHaveLength(0);
    const foreign = new BasicInstrument();
    foreign.name = "Foreign";
    foreign.createZone(makeSample("Foreign sample"));
    const foreignCopy = cloner.cloneInstrument(foreign);
    // Children that aren't in the bank are copied
    expect(foreignCopy).not.toBe(foreign);
    expect(foreignCopy.zones[0].sample).not.toBe(foreign.zones[0].sample);
    copy.delete();
    source.deletePreset(p3);
    source.deleteInstrument(twin);
});

test("cloning the right half alone brings its partner", () => {
    const cloner = new SoundBankCloner(source, { reuseByName: false });
    const r = cloner.cloneSample(right);
    expect(r.linkedSample?.name).toBe("Pad L-1");
    expect(source.samples).toHaveLength(5);
});

test("samples without data stay without data", () => {
    const empty = makeSample("Empty");
    empty.releaseData();
    const target = new BasicSoundBank();
    const copy = target.cloneSample(empty);
    expect(copy).toMatchObject({ hasData: false, sampleLength: 20 });
});

// What a copy keeps of each element is tested in whole_bank_test.ts
test("copyFrom also copies the presets with the same name", async () => {
    const bank = await makeTestBank();
    const twin = new BasicPreset(bank);
    twin.name = bank.presets[0].name;
    twin.bankMSB = 100;
    twin.createZone(bank.instruments[1]);
    bank.addPresets([twin]);
    const copy = BasicSoundBank.copyFrom(bank);
    expect(copy.presets).toHaveLength(bank.presets.length);
    // The copy has the order of the presets, so only the size is the same
    expect(
        copy.writeSF2().byteLength,
        "nothing is missing or doubled in the written copy"
    ).toBe(bank.writeSF2().byteLength);
});

test("copyFrom also copies the samples and instruments that nothing uses", () => {
    const bank = new BasicSoundBank();
    const unusedInstrument = new BasicInstrument();
    unusedInstrument.name = "Unused";
    const own = makeSample("In the unused one");
    unusedInstrument.createZone(own);
    bank.addSamples([makeSample("Alone"), own]);
    bank.addInstruments([unusedInstrument]);
    const copy = BasicSoundBank.copyFrom(bank);
    expect(copy.samples.map((s) => s.name)).toEqual([
        "Alone",
        "In the unused one"
    ]);
    expect(copy.instruments.map((i) => i.name)).toEqual(["Unused"]);
});
