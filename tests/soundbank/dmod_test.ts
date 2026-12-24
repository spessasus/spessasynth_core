// Assertion tests for the default modulators in files (the DMOD chunk). An SFe file always has the whole list.
// An SF2 file has it only for a list that isn't the standard one, and the reader adds what SF2 can't store.
import { describe, expect, test } from "vitest";
import {
    BasicSoundBank,
    GeneratorTypes,
    MIDIControllers,
    Modulator,
    SoundBankLoader
} from "../../src";
import { fromCC } from "../utils/modulators";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, sineSample } from "../utils/render_bank";
import {
    chunkData,
    findChunk,
    modulatorRecords,
    replaceInInfo
} from "../utils/sf2_file";

const g = GeneratorTypes;
const STANDARD = new BasicSoundBank().defaultModulators.map(String);

// A bank with another list, made from copies of the standard one
function bankWith(change: (list: Modulator[]) => Modulator[]) {
    const bank = makeBank(sineSample());
    bank.defaultModulators = change(
        bank.defaultModulators.map((m) => Modulator.copyFrom(m))
    );
    return bank;
}
const listIn = (file: Uint8Array) =>
    SoundBankLoader.fromArrayBuffer(file.slice().buffer).defaultModulators.map(
        String
    );

describe("in an SFe file", () => {
    const file = new Uint8Array(makeBank(sineSample()).writeSFe());
    const start = findChunk(file, "DMOD");
    const size = chunkData(file, "DMOD").length;
    const end = start + 8 + size;
    const withSize = (changed: Uint8Array, newSize: number) => {
        new DataView(changed.buffer).setUint32(start + 4, newSize, true);
        return changed;
    };

    test("it has the whole list, also the standard one", () => {
        expect(modulatorRecords(file, "DMOD")).toHaveLength(15);
        expect(listIn(file)).toEqual(STANDARD);
    });

    test("it can't be missing", () => {
        const renamed = file.slice();
        renamed.set([0x58], start + 3); // "DMOX"
        expect(() => listIn(renamed)).toThrow("DMOD");
    });

    test("it can be there only once", () => {
        const chunk = file.slice(start, end);
        expect(() => listIn(replaceInInfo(file, end, end, chunk))).toThrow(
            "more than one DMOD"
        );
    });

    test("it can't have a part of a record", () => {
        const grown = replaceInInfo(file, end, end, new Uint8Array(2));
        expect(() => listIn(withSize(grown, size + 2))).toThrow(
            "not a multiple of 10"
        );
    });

    test("it can have only the terminal record, or nothing at all", () => {
        expect(readBackSFe(bankWith(() => [])).defaultModulators).toEqual([]);
        const empty = replaceInInfo(file, start + 8, end);
        expect(listIn(withSize(empty, 0))).toEqual([]);
    });
});

describe("in an SF2 file", () => {
    for (const [name, change] of [
        ["the standard list", (list) => list],
        ["the standard list in another order", ([a, ...rest]) => [...rest, a]]
    ] satisfies [string, (list: Modulator[]) => Modulator[]][])
        test(`${name} isn't written and is there when it is read`, () => {
            const file = new Uint8Array(bankWith(change).writeSF2());
            expect(findChunk(file, "DMOD")).toBe(-1);
            expect(listIn(file)).toEqual(STANDARD);
        });

    // SF2 doesn't have the resonance offset. The others that it can't store are added when it is read
    const sf2List = (list: Modulator[]) =>
        new Set(
            list.filter((m) => m.destination !== g.filterQOffset).map(String)
        );
    for (const [name, change] of [
        [
            "one amount changed",
            ([a, ...rest]) => {
                a.transformAmount++;
                return [a, ...rest];
            }
        ],
        [
            "one modulator twice, in place of another",
            ([a, , ...rest]) => [a, Modulator.copyFrom(a), ...rest]
        ],
        [
            "one modulator less",
            (list) => list.filter((m) => m.destination !== g.pan)
        ],
        [
            "one modulator more",
            (list) => [
                ...list,
                fromCC(MIDIControllers.expression, g.initialFilterFc, -500)
            ]
        ]
    ] satisfies [string, (list: Modulator[]) => Modulator[]][])
        test(`a list with ${name} comes back without the resonance offset`, () => {
            const bank = bankWith(change);
            const file = new Uint8Array(bank.writeSF2());
            expect(findChunk(file, "DMOD")).toBeGreaterThan(0);
            expect(new Set(listIn(file))).toEqual(
                sf2List([...bank.defaultModulators])
            );
        });

    test("an empty list stays empty", () => {
        expect(readBackSF2(bankWith(() => [])).defaultModulators).toEqual([]);
    });

    // Written as SF2, this list gets the standard modulator of CC 94
    test("the loss report counts the modulators that are added", () => {
        const bank = bankWith((list) =>
            list.filter((m) => m.destination !== g.variationEffectsSend)
        );
        expect(bank.getSF2Losses().addedModulators).toBe(1);
    });

    // An empty chunk alone gives an empty list
    test("two of the chunks count as none", () => {
        const file = new Uint8Array(bankWith(() => []).writeSF2());
        const start = findChunk(file, "DMOD");
        const end = start + 8 + chunkData(file, "DMOD").length;
        const chunk = file.slice(start, end);
        expect(listIn(replaceInInfo(file, end, end, chunk))).toEqual(STANDARD);
    });

    // SF2 has no second modulation envelope, and nothing can modulate the key number
    for (const destination of ["modEnv2ToPitch", "keyNum"] as const)
        test(`an ignored modulator of the attack time (CC 73) to ${destination} doesn't replace the standard one`, () => {
            const file = new Uint8Array(
                bankWith(() => [
                    fromCC(MIDIControllers.attackTime, g.attackVolEnv, 100)
                ]).writeSF2()
            );
            new DataView(file.buffer).setUint16(
                findChunk(file, "DMOD") + 8 + 2,
                g[destination],
                true
            );
            const fromAttackTime = SoundBankLoader.fromArrayBuffer(
                file.buffer
            ).defaultModulators.filter((m) =>
                m.primarySource.isController(MIDIControllers.attackTime)
            );
            expect(fromAttackTime.map(String)).toContain(
                STANDARD.find((text) => text.includes("attackVolEnv"))
            );
        });
});
