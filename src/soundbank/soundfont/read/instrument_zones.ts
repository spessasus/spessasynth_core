import type { SoundFontInstrument } from "./instruments";
import type { BasicSample } from "../../basic_soundbank/basic_sample";
import type { Modulator } from "../../basic_soundbank/modulator";
import type { Generator } from "../../basic_soundbank/generator";
import { GeneratorTypes } from "../../basic_soundbank/generator_types";
import { hasUnknownRequired, knownGenerators } from "./generators";

/**
 * Reads the given instrument zone
 */
export function applyInstrumentZones(
    indexes: { mod: number[]; gen: number[] },
    instrumentGenerators: Generator[],
    instrumentModulators: Modulator[],
    samples: BasicSample[],
    instruments: SoundFontInstrument[]
) {
    const genStartIndexes = indexes.gen;
    const modStartIndexes = indexes.mod;

    let modIndex = 0;
    let genIndex = 0;
    for (const instrument of instruments) {
        let ignoreAll = false;
        for (let i = 0; i < instrument.zonesCount; i++) {
            const gensStart = genStartIndexes[genIndex++];
            const gensEnd = genStartIndexes[genIndex];
            const readGens = instrumentGenerators.slice(gensStart, gensEnd);
            // Unknown generators are ignored
            const gens = knownGenerators(readGens);
            const modsStart = modStartIndexes[modIndex++];
            const modsEnd = modStartIndexes[modIndex];
            const mods = instrumentModulators.slice(modsStart, modsEnd);
            const isRegular = gens.some(
                (g) => g.type === GeneratorTypes.sampleID
            );
            // An unknown required generator ignores its zone, and in the global zone every zone (SFe 4.0, section 7.1)
            const ignored = hasUnknownRequired(
                readGens,
                GeneratorTypes.sampleID
            );
            if (ignored && i === 0 && !isRegular) ignoreAll = true;
            if (ignored || ignoreAll) continue;
            // Check for global zone
            if (isRegular) {
                // Regular zone
                instrument.createSoundFontZone(mods, readGens, samples);
            } else if (i === 0) {
                // Global zone, only the first zone may be global
                instrument.globalZone.addGenerators(gens);
                instrument.globalZone.addModulators(mods);
            }
            // Other zones without a sample must be ignored (SF2 2.04 section 7.9)
        }
    }
}
