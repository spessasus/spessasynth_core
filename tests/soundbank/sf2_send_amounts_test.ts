// Assertion tests for the reverb and chorus sends in SF2 files (SFe 4.0, sections 9.1 and 9.2).
// A full send is 1000 in a bank and 200 in SF2, so the file has a fifth of the amount.
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    ModulatorSource,
    SoundBankLoader
} from "../../src";
import { fromCC, linearCC } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import { findChunk, modulatorRecords } from "../utils/sf2_file";

const { chorusEffectsSend, reverbEffectsSend } = GeneratorTypes;
const { chorusDepth, reverbDepth } = MIDIControllers;

// A send in the instrument zone, in the preset zone and in the default modulators
function bankWith(amount: number) {
    const bank = makeBank(sineSample(), {}, (zone, b) => {
        zone.addModulators([fromCC(reverbDepth, reverbEffectsSend, amount)]);
        b.defaultModulators = [fromCC(reverbDepth, reverbEffectsSend, amount)];
    });
    bank.presets[0].zones[0].addModulators([
        fromCC(chorusDepth, chorusEffectsSend, amount)
    ]);
    return bank;
}
const amountsIn = (bank: BasicSoundBank) =>
    [
        bank.instruments[0].zones[0].modulators,
        bank.presets[0].zones[0].modulators,
        bank.defaultModulators
    ].map(([send]) => send.transformAmount);
const amountsInFile = (file: ArrayBuffer) =>
    (["imod", "pmod", "DMOD"] as const).map(
        (id) => modulatorRecords(new Uint8Array(file), id)[0][2]
    );

describe("a send of", () => {
    for (const [amount, stored, read] of [
        [0, 0, 0],
        [1, 0, 0],
        [150, 30, 150],
        [201, 40, 200],
        [350, 70, 350],
        [503, 101, 505],
        [1000, 200, 1000],
        [-500, -100, -500],
        [-32_768, -6554, -32_768],
        // More than a full send isn't possible
        [1200, 240, 1000],
        [1500, 300, 1000],
        [6000, 1200, 1000]
    ])
        test(`${amount} is ${stored} in the file and ${read} when it is read, also the second time`, () => {
            const file = bankWith(amount).writeSF2();
            const bank = SoundBankLoader.fromArrayBuffer(file);
            expect(amountsInFile(file)).toEqual([stored, stored, stored]);
            expect(amountsIn(bank)).toEqual([read, read, read]);
            expect(amountsIn(readBackSF2(bank))).toEqual([read, read, read]);
        });
});

// The bank doesn't remember that the file had 300
test("a file with 300 is written with 200, the rest stays the same", () => {
    const normal = new Uint8Array(bankWith(1000).writeSF2());
    const file = normal.slice();
    const imod = findChunk(file, "imod", findChunk(file, "pdta"));
    new DataView(file.buffer).setInt16(imod + 8 + 4, 300, true);
    expect(amountsInFile(file.buffer)).toEqual([300, 200, 200]);

    const bank = SoundBankLoader.fromArrayBuffer(file.buffer);
    expect(amountsIn(bank)).toEqual([1000, 1000, 1000]);
    expect(new Uint8Array(bank.writeSF2())).toEqual(normal);
});

describe("the loss report", () => {
    for (const [amount, count] of [
        [503, 3],
        [505, 0],
        [1000, 0],
        [1500, 3]
    ])
        test(`counts ${count} of three sends of ${amount}`, () => {
            expect(bankWith(amount).getSF2Losses().sendAmounts).toBe(count);
        });
});

describe("the amount is the same in SF2 for", () => {
    for (const [name, modulator] of [
        ["CC 93 to the reverb", fromCC(chorusDepth, reverbEffectsSend, 503)],
        ["CC 91 to the chorus", fromCC(reverbDepth, chorusEffectsSend, 503)],
        [
            "the absolute transform",
            new Modulator(
                linearCC(reverbDepth),
                new ModulatorSource(),
                reverbEffectsSend,
                503,
                2
            )
        ]
    ] as const)
        test(name, () => {
            const bank = makeBank(sineSample(), {}, (zone) => {
                zone.addModulators([modulator]);
            });
            const [read] = readBackSF2(bank).instruments[0].zones[0].modulators;
            expect(String(read)).toBe(String(modulator));
            expect(bank.getSF2Losses().sendAmounts).toBe(0);
        });
});

test("SFe has the amounts of the bank", () => {
    const bank = bankWith(503);
    expect(amountsInFile(bank.writeSFe())).toEqual([503, 503, 503]);
    expect(amountsIn(readBackSFe(bank))).toEqual([503, 503, 503]);
});
