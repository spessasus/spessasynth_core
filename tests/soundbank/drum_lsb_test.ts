import { expect, test } from "vitest";
import type { MIDIPatchFull } from "../../src";
import {
    BasicPreset,
    BasicSoundBank,
    MIDIPatchTools,
    SpessaSynthProcessor
} from "../../src";

// GS drum kits of one program, told apart by the bank LSB (the SC map)
const kit = (bankLSB: number, name: string, bankMSB = 0): MIDIPatchFull => ({
    program: 0,
    bankMSB,
    bankLSB,
    isGMGSDrum: true,
    isDrum: true,
    name
});
const patches = [
    kit(0, "SC-55"),
    kit(2, "SC-88"),
    kit(3, "SC-88Pro"),
    kit(0, "GM2", 120)
];

for (const lsb of [0, 2, 3]) {
    test(`LSB ${lsb} selects its own kit`, () => {
        const p = MIDIPatchTools.selectPatch(
            patches,
            { program: 0, bankMSB: 0, bankLSB: lsb, isGMGSDrum: true },
            "gs"
        );
        expect(p.bankLSB).toBe(lsb);
    });
}

test("unknown LSB falls back to a kit of the same program", () => {
    const fallback = MIDIPatchTools.selectPatch(
        patches,
        { program: 0, bankMSB: 0, bankLSB: 9, isGMGSDrum: true },
        "gs"
    );
    expect(fallback.program).toBe(0);
});

test("a junk MSB still finds the kit of its LSB", () => {
    const msb = MIDIPatchTools.selectPatch(
        patches,
        { program: 0, bankMSB: 5, bankLSB: 2, isGMGSDrum: true },
        "gs"
    );
    expect(msb.bankLSB).toBe(2);
});

test("GM2 kits (MSB 120, LSB 0) stay apart from the default kit", () => {
    const gm2 = MIDIPatchTools.selectPatch(
        patches,
        { program: 0, bankMSB: 120, bankLSB: 0, isGMGSDrum: true },
        "gs"
    );
    expect(gm2.name).toBe("GM2");
});

test("MSB 0 LSB 0 selects the default kit", () => {
    const def = MIDIPatchTools.selectPatch(
        patches,
        { program: 0, bankMSB: 0, bankLSB: 0, isGMGSDrum: true },
        "gs"
    );
    expect(def.name).toBe("SC-55");
});

test("the synthesizer's preset list keeps every kit, not only the first one per program", () => {
    const bank = new BasicSoundBank();
    for (const [msb, lsb] of [
        [0, 0],
        [0, 2],
        [0, 3],
        [120, 0]
    ]) {
        const preset = new BasicPreset(bank);
        preset.name = `Kit ${lsb}`;
        preset.program = 0;
        preset.bankMSB = msb;
        preset.bankLSB = lsb;
        preset.isGMGSDrum = true;
        bank.addPresets([preset]);
    }
    const synth = new SpessaSynthProcessor(44_100);
    synth.soundBankManager.addSoundBank(bank, "test");
    const kits = synth.soundBankManager.presetList.filter(
        (p) => p.isGMGSDrum && p.program === 0
    );
    expect(kits.map((k) => `${k.bankMSB}:${k.bankLSB}`)).toEqual([
        "0:0",
        "0:2",
        "0:3",
        "120:0"
    ]);
});

test("MIDI string check, plus the older format without an LSB", () => {
    const str = MIDIPatchTools.toMIDIString(patches[1]);
    const parsed = MIDIPatchTools.fromMIDIString(str);
    expect(str).toBe("DRUM:0:2:0");
    expect(parsed).toMatchObject({ bankLSB: 2, isGMGSDrum: true });
});

test("older DRUM:program string still parses", () => {
    const old = MIDIPatchTools.fromMIDIString("DRUM:5");
    expect(old).toMatchObject({ program: 5, bankLSB: 0 });
});
