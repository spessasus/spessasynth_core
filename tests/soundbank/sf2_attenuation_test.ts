// Assertion tests for initialAttenuation in SF2 files (SFe 4.0, sections 9.1 and 9.2).
// A bank has centibels. An SF2 file has 2.5 times the value, because its players take only 0.4 of it.
import { describe, expect, test } from "vitest";
import {
    type BasicSoundBank,
    GeneratorTypes,
    SoundBankLoader
} from "../../src";
import { levelDb } from "../utils/measure_audio";
import { readBackSF2, readBackSFe } from "../utils/read_back";
import { makeBank, note, renderLeft, sineSample } from "../utils/render_bank";
import { chunkData, findChunk, generatorRecords } from "../utils/sf2_file";

const { initialAttenuation } = GeneratorTypes;

// An instrument zone for each value
const bankWith = (values: number[]) =>
    makeBank(sineSample(), {}, (zone) => {
        const instrument = zone.parentInstrument;
        for (const [i, value] of values.entries())
            (i === 0 ? zone : instrument.createZone(zone.sample)).setGenerator(
                initialAttenuation,
                value,
                false
            );
    });
const valuesIn = (bank: BasicSoundBank) =>
    bank.instruments[0].zones.map((zone) =>
        zone.getGenerator(initialAttenuation, null)
    );
const valuesInFile = (file: ArrayBuffer, id: "igen" | "pgen" = "igen") =>
    generatorRecords(new Uint8Array(file), id)
        .filter(([type]) => type === initialAttenuation)
        .map(([, value]) => value);

describe("a file has 2.5 times the value of the bank", () => {
    test("rounded, a half goes up", () => {
        const bank = bankWith([40, 0, 1, -1, 2, 3, -3, 576]);
        expect(valuesInFile(bank.writeSF2())).toEqual([
            100, 0, 3, -2, 5, 8, -7, 1440
        ]);
    });

    test("limited to 16 bits", () => {
        const bank = bankWith([13_107, 32_767, -13_107, -32_768]);
        expect(valuesInFile(bank.writeSF2())).toEqual([
            32_767, 32_767, -32_767, -32_768
        ]);
    });

    test("also in a preset zone", () => {
        const bank = makeBank(sineSample());
        bank.presets[0].zones[0].setGenerator(initialAttenuation, 20);
        expect(valuesInFile(bank.writeSF2(), "pgen")).toEqual([50]);
        const [zone] = readBackSF2(bank).presets[0].zones;
        expect(zone.getGenerator(initialAttenuation, null)).toBe(20);
    });
});

describe("every value of a file from -200 to 1440", () => {
    // The writer never makes most of them, so they are put into the file
    const values = Array.from({ length: 1641 }, (_, i) => i - 200);
    const file = new Uint8Array(bankWith(values.map(() => 1)).writeSF2());
    const records = chunkData(file, "igen", findChunk(file, "pdta"));
    const view = new DataView(records.buffer, records.byteOffset);
    let zone = 0;
    for (let i = 0; i < records.length; i += 4)
        if (view.getUint16(i, true) === initialAttenuation)
            view.setInt16(i + 2, values[zone++], true);
    const bank = SoundBankLoader.fromArrayBuffer(file.buffer);
    // Without the difference between 0 and -0
    const roundedIn = (b: BasicSoundBank) =>
        Int16Array.from(valuesIn(b), Number);

    test("is read as 0.4 of it", () => {
        expect(valuesInFile(file.buffer)).toEqual(values);
        expect(roundedIn(bank)).toEqual(
            Int16Array.from(values, (value) => Math.round(value * 0.4))
        );
    });

    test("changes by at most 1 in the next file, and not any more after it", () => {
        const next = bank.writeSF2();
        const changes = valuesInFile(next).map((value, i) =>
            Math.abs(value - values[i])
        );
        expect(Math.max(...changes)).toBe(1);
        const read = SoundBankLoader.fromArrayBuffer(next);
        expect(roundedIn(read)).toEqual(roundedIn(bank));
        expect(valuesInFile(read.writeSF2())).toEqual(valuesInFile(next));
    });
});

test("SFe has the value of the bank", () => {
    const bank = bankWith([40, 1, -3]);
    expect(valuesInFile(bank.writeSFe())).toEqual([40, 1, -3]);
    expect(valuesIn(readBackSFe(bank))).toEqual([40, 1, -3]);
});

test("a value of 100 in a file lowers the level by 4 dB", async () => {
    const bank = bankWith([40]);
    expect(valuesInFile(bank.writeSF2())).toEqual([100]);
    const levelOf = async (b: BasicSoundBank) =>
        levelDb(await renderLeft(b, note(0), 0.6), 0.2, 0.6);
    expect(await levelOf(readBackSF2(bank))).toBeNear(
        (await levelOf(makeBank(sineSample()))) - 4,
        0.1
    );
});

test("a voice has the sum of the instrument and the preset", () => {
    const bank = bankWith([40]);
    bank.presets[0].zones[0].setGenerator(initialAttenuation, 40);
    const [{ generators }] = bank.presets[0].getVoiceParameters(60, 100);
    expect(generators[initialAttenuation]).toBe(80);
});

// DLS has a gain in 1/655360 dB, so the first file isn't always exact
describe("a bank from DLS keeps the values", () => {
    const bank = bankWith(Array.from({ length: 200 }, (_, i) => i * 7));
    const dls = SoundBankLoader.fromArrayBuffer(bank.writeDLS());
    for (const [name, write] of [
        ["SF2", () => dls.writeSF2()],
        ["DLS", () => dls.writeDLS()]
    ] as const)
        test(`in ${name}`, () => {
            const values = valuesIn(dls);
            const copies = valuesIn(SoundBankLoader.fromArrayBuffer(write()));
            expect(new Set(values).size).toBeGreaterThan(100);
            expect(copies).toEqual(values);
        });
});
