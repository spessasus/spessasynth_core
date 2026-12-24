import {
    type BasicSoundBank,
    type GeneratorType,
    SoundBankLoader
} from "../../../src";
import { check } from "../../utils/check";

/**
 * Writes the bank as SFe and reads it back.
 */
export function sfeRoundTrip(bank: BasicSoundBank) {
    return SoundBankLoader.fromArrayBuffer(bank.writeSFe());
}

/**
 * Writes the bank as SF2 and reads it back.
 */
export function sf2RoundTrip(bank: BasicSoundBank) {
    return SoundBankLoader.fromArrayBuffer(bank.writeSF2());
}

/**
 * The value of a generator in the first instrument zone, or undefined.
 */
export function zoneGenerator(bank: BasicSoundBank, type: GeneratorType) {
    return bank.instruments[0].zones[0].generators.find((g) => g.type === type)
        ?.value;
}

/**
 * Checks that the generators survive an SFe round trip and are dropped by an SF2 one.
 */
export function checkStorage(bank: BasicSoundBank, types: GeneratorType[]) {
    const sfe = sfeRoundTrip(bank);
    const sf2 = sf2RoundTrip(bank);
    for (const type of types) {
        const value = zoneGenerator(bank, type);
        check(
            zoneGenerator(sfe, type) === value,
            `generator ${type} kept by SFe (${value})`
        );
        check(
            zoneGenerator(sf2, type) === undefined,
            `generator ${type} dropped by SF2`
        );
    }
}
