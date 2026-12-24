import { expect, test } from "vitest";
import {
    type BasicSoundBank,
    type GeneratorType,
    SoundBankLoader
} from "../../../src";

/**
 * Writes the bank as SFe and reads it back.
 */
export const readBackSFe = (bank: BasicSoundBank) =>
    SoundBankLoader.fromArrayBuffer(bank.writeSFe());

/**
 * Writes the bank as SF2 and reads it back.
 */
export const readBackSF2 = (bank: BasicSoundBank) =>
    SoundBankLoader.fromArrayBuffer(bank.writeSF2());

/**
 * The value of a generator in the first instrument zone, or undefined.
 */
export const zoneGenerator = (bank: BasicSoundBank, type: GeneratorType) =>
    bank.instruments[0].zones[0].generators.find((g) => g.type === type)?.value;

/**
 * Makes a test for generators that SFe stores and SF2 doesn't.
 * @param bank The bank, its first instrument zone has the generators.
 * @param types The generators.
 */
export function testStorage(bank: BasicSoundBank, types: GeneratorType[]) {
    const valuesIn = (b: BasicSoundBank) =>
        types.map((type) => zoneGenerator(b, type));
    const values = valuesIn(bank);

    test("SFe stores it", () => {
        expect(values).not.toContain(undefined);
        expect(valuesIn(readBackSFe(bank))).toEqual(values);
    });

    test("SF2 drops it", () => {
        expect(valuesIn(readBackSF2(bank))).toEqual(types.map(() => undefined));
    });
}
