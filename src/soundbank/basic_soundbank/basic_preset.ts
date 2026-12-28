import { Modulator } from "./modulator";
import * as BankSelectHacks from "../../midi/bank_select_hacks";

import { BasicPresetZone } from "./basic_preset_zone";
import type { BasicSoundBank } from "./basic_soundbank";
import { Generator } from "./generator";
import type { GenericRange } from "../../utils/types";
import type { VoiceParameters } from "../types";
import { BasicInstrument } from "./basic_instrument";
import type { MIDIPatch, MIDIPatchFull } from "../../midi/midi_patch";
import * as MIDIPatchTools from "../../midi/midi_patch_tools";
import {
    ENUMERATED_GENERATORS,
    GeneratorLimits,
    GENERATORS_AMOUNT,
    type GeneratorType,
    GeneratorTypes,
    INSTRUMENT_ONLY_GENERATORS
} from "./generator_types";
import type {
    ExtendedSF2Chunks,
    SoundFontWriteFormat
} from "../soundfont/write/types";
import { getSF2BankNumber } from "../soundfont/sf2_compatibility";
import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors } from "../../utils/other";
import { writeBinaryStringIndexed } from "../../utils/byte_functions/string";
import {
    writeDword,
    writeWord
} from "../../utils/byte_functions/little_endian";
import { BasicZone } from "./basic_zone";

export const PHDR_BYTE_SIZE = 38;

const defaultGeneratorValues = new Int16Array(GENERATORS_AMOUNT);
for (let i = 0; i < defaultGeneratorValues.length; i++) {
    if (Object.hasOwn(GeneratorLimits, i))
        defaultGeneratorValues[i] = GeneratorLimits[i as GeneratorType].def;
}

// Modulators that target an instrument-only generator are ignored in preset zones
function appliesToPreset(m: Modulator) {
    return !INSTRUMENT_ONLY_GENERATORS.has(m.destination);
}

/**
 * Represents a single preset.
 * This is what is used for MIDI playback.
 *
 * @group Sound Banks
 */
export class BasicPreset implements MIDIPatchFull {
    /**
     * The parent soundbank instance
     * Currently used for determining default modulators and XG status
     */
    public readonly parentSoundBank: BasicSoundBank;

    /**
     * The preset's name.
     */
    public name = "";

    public program = 0;

    public bankMSB = 0;

    public bankLSB = 0;

    public isGMGSDrum = false;

    /**
     * The preset's zones.
     * These are limited to specific key/velocity ranges and contain associated instruments.
     */
    public zones: BasicPresetZone[] = [];

    /**
     * Preset's global zone.
     * Its parameters are overridden by the local zone parameters.
     */
    public readonly globalZone: BasicZone;

    /**
     * Unused preset metadata, preserved.
     */
    public library = 0;
    /**
     * Unused preset metadata, preserved.
     */
    public genre = 0;
    /**
     * Unused preset metadata, preserved.
     */
    public morphology = 0;

    /**
     * Creates a new preset.
     * @param parentSoundBank The sound bank this preset belongs to.
     * @param globalZone The optional global zone to associate within the preset.
     */
    public constructor(
        parentSoundBank: BasicSoundBank,
        globalZone = new BasicZone()
    ) {
        this.parentSoundBank = parentSoundBank;
        this.globalZone = globalZone;
        globalZone.setCurveUser(this);
    }

    // Note: a getter and not a constant value for editing purposes.
    /**
     * A boolean indicating if this preset is a drum preset.
     */
    public get isDrum(): boolean {
        const xg = this.parentSoundBank.isXGBank;

        return (
            this.isGMGSDrum || (xg && BankSelectHacks.isXGDrum(this.bankMSB))
        );
    }

    private static isInRange(range: GenericRange, number: number): boolean {
        return number >= range.min && number <= range.max;
    }

    private static addUniqueModulators(
        main: Modulator[],
        adder: readonly Modulator[]
    ) {
        for (const addedMod of adder) {
            if (main.every((mm) => !Modulator.isIdentical(addedMod, mm)))
                main.push(addedMod);
        }
    }

    private static subtractRanges(
        r1: GenericRange,
        r2: GenericRange
    ): GenericRange {
        return {
            min: Math.max(r1.min, r2.min),
            max: Math.min(r1.max, r2.max)
        };
    }

    /**
     * Unlinks everything from this preset.
     * This is what {@link BasicSoundBank.deletePreset} calls, the preset itself stays intact.
     * Use {@link restore} to undo it.
     */
    public delete() {
        for (const z of this.zones) {
            z.unlinkChild();
            z.unlinkCurves();
        }
        this.globalZone.unlinkCurves();
    }

    /**
     * Links the instruments and custom curves back to this preset, the inverse of {@link delete}.
     * Use it to restore a deleted preset, for example when undoing the deletion.
     * Add the preset back to the sound bank as well.
     */
    public restore() {
        for (const z of this.zones) {
            z.linkChild();
            z.linkCurves();
        }
        this.globalZone.linkCurves();
    }

    /**
     * Deletes a preset zone from this preset.
     * @param index The zone's index to delete.
     */
    public deleteZone(index: number) {
        const zone = this.zones[index];
        zone?.unlinkChild();
        zone?.unlinkCurves();
        this.zones.splice(index, 1);
    }

    /**
     * Creates a new preset zone and returns it.
     * @param instrument The instrument to associate with the zone.
     * @param link If the instrument should be linked to this preset.
     * Pass false for helper presets that are not part of a sound bank.
     * Such a zone never changes the instrument's use count or its `linkedTo` list.
     *
     * > **Warning**
     * >
     * > A preset with unlinked zones must not be added to a sound bank.
     */
    public createZone(
        instrument: BasicInstrument,
        link = true
    ): BasicPresetZone {
        const z = new BasicPresetZone(this, instrument, link);
        this.zones.push(z);
        return z;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Preloads (loads and caches synthesis data) for a given key range.
     * @param keyMin The lowest allowed MIDI note number.
     * @param keyMax The highest allowed MIDI note number.
     */
    public preload(keyMin: number, keyMax: number) {
        for (let key = keyMin; key < keyMax + 1; key++) {
            for (let velocity = 0; velocity < 128; velocity++) {
                for (const synthesisData of this.getVoiceParameters(
                    key,
                    velocity
                )) {
                    // A sample that plays as silence has nothing to preload
                    synthesisData.sample.getPlayableAudio();
                }
            }
        }
    }

    /**
     * Checks if the bank and program numbers are the same for the given preset as this one.
     * Shortened version of {@link MIDIPatchTools.matches}
     * @param preset The preset to check.
     */
    public matches(preset: MIDIPatch) {
        return MIDIPatchTools.matches(this, preset);
    }

    /**
     * Returns the voice synthesis data for this preset.
     *
     * > **Note**
     * >
     * > The `initialAttenuation` generator is in true centibels, the same unit as `gain`.
     * > The `E-mu` attenuation factor of `0.4` is applied when a SoundFont2 file is read and undone when one is written.
     *
     * @param midiNote The MIDI note number.
     * @param velocity The MIDI velocity.
     * @returns The returned sound data.
     */
    public getVoiceParameters(
        midiNote: number,
        velocity: number
    ): VoiceParameters[] {
        const voiceParameters = new Array<VoiceParameters>();
        // The latter of two identical modulators in a list is picked
        const defaultModulators =
            this.parentSoundBank.effectiveDefaultModulators;
        for (const presetZone of this.zones) {
            // Filter zones out of range
            if (
                !BasicPreset.isInRange(
                    // Local range overrides over global
                    presetZone.hasKeyRange
                        ? presetZone.keyRange
                        : this.globalZone.keyRange,
                    midiNote
                ) ||
                !BasicPreset.isInRange(
                    // Local range overrides over global
                    presetZone.hasVelRange
                        ? presetZone.velRange
                        : this.globalZone.velRange,
                    velocity
                )
            ) {
                continue;
            }

            const instrument = presetZone.instrument;
            if (!instrument || instrument.zones.length === 0) {
                continue;
            }

            // Preset generator list (offsets)
            const presetGenerators = new Int16Array(GENERATORS_AMOUNT);
            // Firstly set global generators, then local, which will override them!
            // Instrument-only generators are ignored at the preset level
            for (const generator of this.globalZone.generators) {
                if (INSTRUMENT_ONLY_GENERATORS.has(generator.type)) continue;
                presetGenerators[generator.type] = generator.value;
            }
            for (const generator of presetZone.generators) {
                if (INSTRUMENT_ONLY_GENERATORS.has(generator.type)) continue;
                presetGenerators[generator.type] = generator.value;
            }

            // Preset modulators (add global to local)
            // The ones that target an instrument-only generator are ignored, so they supersede nothing
            const presetModulators = Modulator.getLatestOnly(
                presetZone.modulators.filter((m) => appliesToPreset(m))
            );
            BasicPreset.addUniqueModulators(
                presetModulators,
                Modulator.getLatestOnly(
                    this.globalZone.modulators.filter((m) => appliesToPreset(m))
                )
            );

            const globalInstModulators = Modulator.getLatestOnly(
                instrument.globalZone.modulators
            );
            for (const instZone of instrument.zones) {
                if (
                    !BasicPreset.isInRange(
                        instZone.hasKeyRange
                            ? instZone.keyRange
                            : instrument.globalZone.keyRange,
                        midiNote
                    ) ||
                    !BasicPreset.isInRange(
                        instZone.hasVelRange
                            ? instZone.velRange
                            : instrument.globalZone.velRange,
                        velocity
                    )
                ) {
                    continue;
                }

                // Modulators, the latter of two identical ones in a list wins
                const modulators = Modulator.getLatestOnly(instZone.modulators);
                // Add unique from global zone
                BasicPreset.addUniqueModulators(
                    modulators,
                    globalInstModulators
                );

                // Add unique default modulators
                BasicPreset.addUniqueModulators(modulators, defaultModulators);

                // Sum preset and instrument modulators (sum their amounts) sf spec page 54, section 9.5
                for (const presetMod of presetModulators) {
                    // Find a matching modulator to sum
                    const matchIndex = modulators.findIndex((m) =>
                        Modulator.isIdentical(presetMod, m)
                    );
                    if (matchIndex === -1) {
                        // No match, add directly
                        modulators.push(presetMod);
                    } else {
                        // An identical instrument modulator, add the amounts
                        // This makes a new modulator
                        // Because otherwise it would overwrite the one in the sound bank!
                        // Replaces the original instrument modulator
                        modulators[matchIndex] =
                            modulators[matchIndex].sumTransform(presetMod);
                    }
                }

                // Default generator values
                const generators = new Int16Array(defaultGeneratorValues);
                // Overridden by global generators
                for (const generator of instrument.globalZone.generators) {
                    generators[generator.type] = generator.value;
                }
                // Overridden by local generators!
                for (const generator of instZone.generators) {
                    generators[generator.type] = generator.value;
                }

                // Sum the generators
                for (let i = 0; i < generators.length; i++) {
                    // Limits are applied in the compute_modulator function
                    // Clamp to prevent short from overflowing
                    // Testcase: Sega Genesis soundfont (spessasynth/#169) adds 20,999 and the default 13,500 to initialFilterFc
                    // Which is more than 32k
                    generators[i] = Math.max(
                        -32_768,
                        Math.min(32_767, generators[i] + presetGenerators[i])
                    );
                }

                // An unknown choice (from a later SFe version) counts as the default instead of the nearest one
                for (const type of ENUMERATED_GENERATORS) {
                    const limit = GeneratorLimits[type];
                    if (
                        generators[type] < limit.min ||
                        generators[type] > limit.max
                    ) {
                        generators[type] = limit.def;
                    }
                }

                voiceParameters.push({
                    sample: instZone.sample,
                    generators,
                    modulators
                });
            }
        }
        return voiceParameters;
    }

    /**
     * Alias for {@link MIDIPatchTools.toMIDIString}
     */
    public toMIDIString() {
        return MIDIPatchTools.toMIDIString(this);
    }

    /**
     * Alias for {@link MIDIPatchTools.toFullMIDIString}
     */
    public toString() {
        return MIDIPatchTools.toFullMIDIString(this);
    }

    /**
     * Combines preset into an instrument, flattening the preset zones into instrument zones.
     * This is a really complex function that attempts to work around the DLS limitations of only having the instrument layer.
     *
     * > **Tip**
     * >
     * > Consider reading about [the DLS conversion problem](../../../docs/extra/dls-conversion-problem.md).
     *
     * @returns The instrument containing the flattened zones. If flattening was successful, it should sound exactly the same as this preset.
     */
    public toFlattenedInstrument(): BasicInstrument {
        const addUnique = (main: Generator[], adder: Generator[]) => {
            main.push(
                ...adder.filter((g) => main.every((mg) => mg.type !== g.type))
            );
        };

        const addUniqueMods = (main: Modulator[], adder: Modulator[]) => {
            main.push(
                ...adder.filter((m) =>
                    main.every((mm) => !Modulator.isIdentical(m, mm))
                )
            );
        };

        const outputInstrument = new BasicInstrument();
        outputInstrument.name = this.name;
        const defaultModulators =
            this.parentSoundBank.effectiveDefaultModulators;

        const globalPresetGenerators: Generator[] = [];
        const globalPresetModulators: Modulator[] = [];
        // Find the global zone and apply ranges, generators, and modulators
        const globalPresetZone = this.globalZone;
        globalPresetGenerators.push(...globalPresetZone.generators);
        // Modulators to instrument-only generators are ignored in preset zones
        // The later of two identical modulators in a zone wins, like in getVoiceParameters
        globalPresetModulators.push(
            ...Modulator.getLatestOnly(
                globalPresetZone.modulators.filter((m) => appliesToPreset(m))
            )
        );
        const globalPresetKeyRange = globalPresetZone.keyRange;
        const globalPresetVelRange = globalPresetZone.velRange;
        // For each non-global preset zone
        for (const presetZone of this.zones) {
            if (!presetZone.instrument) {
                throw new Error("No instrument in a preset zone.");
            }
            // Use global ranges if not provided
            let presetZoneKeyRange = presetZone.keyRange;
            if (!presetZone.hasKeyRange) {
                presetZoneKeyRange = globalPresetKeyRange;
            }
            let presetZoneVelRange = presetZone.velRange;
            if (!presetZone.hasVelRange) {
                presetZoneVelRange = globalPresetVelRange;
            }
            // Add unique generators and modulators from the global zone.
            // Preset values are offsets, so the limits of the values they are added to don't apply
            const presetGenerators = presetZone.generators.map(
                (g) => new Generator(g.type, g.value, false)
            );
            addUnique(presetGenerators, globalPresetGenerators);
            const presetModulators = Modulator.getLatestOnly(
                presetZone.modulators.filter((m) => appliesToPreset(m))
            );
            addUniqueMods(presetModulators, globalPresetModulators);
            const instrument = presetZone.instrument;
            const iZones = instrument.zones;

            const globalInstGenerators: Generator[] = [];
            const globalInstModulators: Modulator[] = [];
            const globalInstZone = instrument.globalZone;
            globalInstGenerators.push(...globalInstZone.generators);
            globalInstModulators.push(
                ...Modulator.getLatestOnly(globalInstZone.modulators)
            );
            const globalInstKeyRange = globalInstZone.keyRange;
            const globalInstVelRange = globalInstZone.velRange;
            // For each non-global instrument zone
            for (const instZone of iZones) {
                if (!instZone.sample) {
                    throw new Error("No sample in an instrument zone.");
                }
                // Use global ranges if not provided
                let instZoneKeyRange = instZone.keyRange;
                if (!instZone.hasKeyRange) {
                    instZoneKeyRange = globalInstKeyRange;
                }
                let instZoneVelRange = instZone.velRange;
                if (!instZone.hasVelRange) {
                    instZoneVelRange = globalInstVelRange;
                }
                instZoneKeyRange = BasicPreset.subtractRanges(
                    instZoneKeyRange,
                    presetZoneKeyRange
                );
                instZoneVelRange = BasicPreset.subtractRanges(
                    instZoneVelRange,
                    presetZoneVelRange
                );

                // If either of the zones is out of range (i.e.m min larger than the max),
                // Then we discard that zone
                if (
                    instZoneKeyRange.max < instZoneKeyRange.min ||
                    instZoneVelRange.max < instZoneVelRange.min
                ) {
                    continue;
                }

                // Add unique generators and modulators from the global zone.
                // The values stay as they are read, since the limits apply to their sum with the preset offset
                const instGenerators = instZone.generators.map(
                    (g) => new Generator(g.type, g.value, false)
                );
                addUnique(instGenerators, globalInstGenerators);
                const instModulators = Modulator.getLatestOnly(
                    instZone.modulators
                );
                addUniqueMods(instModulators, globalInstModulators);

                /**
                 * Sum preset modulators to instruments (amount) sf spec page 54
                 */
                const finalModList: Modulator[] = [...instModulators];
                for (const mod of presetModulators) {
                    const identicalInstMod = finalModList.findIndex((m) =>
                        Modulator.isIdentical(mod, m)
                    );
                    if (identicalInstMod === -1) {
                        // A preset modulator that matches a default one adds to it, like in getVoiceParameters.
                        // The sum replaces the default in the zone
                        const defaultMod = defaultModulators.find((m) =>
                            Modulator.isIdentical(mod, m)
                        );
                        finalModList.push(
                            defaultMod ? defaultMod.sumTransform(mod) : mod
                        );
                    } else {
                        // Sum the amounts
                        // (this makes a new modulator)
                        // Because otherwise it would overwrite the one in the soundfont!
                        finalModList[identicalInstMod] =
                            finalModList[identicalInstMod].sumTransform(mod);
                    }
                }

                // Clone the generators as the values are modified during DLS conversion (keyNumToSomething)
                let finalGenList = instGenerators.map(
                    (g) => new Generator(g.type, g.value)
                );
                for (const gen of presetGenerators) {
                    if (
                        gen.type === GeneratorTypes.velRange ||
                        gen.type === GeneratorTypes.keyRange ||
                        gen.type === GeneratorTypes.instrument ||
                        gen.type === GeneratorTypes.endOper ||
                        INSTRUMENT_ONLY_GENERATORS.has(gen.type) ||
                        // Reserved and unknown generators have no default to sum to
                        // We ignore them here
                        // Testcase: Airfont_340.sf2
                        !Object.hasOwn(GeneratorLimits, gen.type)
                    ) {
                        continue;
                    }
                    const identicalInstGen = instGenerators.findIndex(
                        (g) => g.type === gen.type
                    );
                    if (identicalInstGen === -1) {
                        // If not, sum to the default generator
                        const newAmount =
                            GeneratorLimits[gen.type].def + gen.value;
                        finalGenList.push(new Generator(gen.type, newAmount));
                    } else {
                        // If exists, sum to that generator
                        const newAmount =
                            instGenerators[identicalInstGen].value + gen.value;
                        finalGenList[identicalInstGen] = new Generator(
                            gen.type,
                            newAmount
                        );
                    }
                }

                // Remove unwanted
                finalGenList = finalGenList.filter(
                    (g) =>
                        g.type !== GeneratorTypes.sampleID &&
                        g.type !== GeneratorTypes.keyRange &&
                        g.type !== GeneratorTypes.velRange &&
                        g.type !== GeneratorTypes.endOper &&
                        g.type !== GeneratorTypes.instrument &&
                        (!Object.hasOwn(GeneratorLimits, g.type) ||
                            g.value !== GeneratorLimits[g.type].def)
                );

                // Create the zone and copy over values
                // Not linked, the helper instrument is thrown away after writing!
                const zone = outputInstrument.createZone(
                    instZone.sample,
                    false
                );
                zone.keyRange = instZoneKeyRange;
                zone.velRange = instZoneVelRange;
                if (zone.keyRange.min === 0 && zone.keyRange.max === 127) {
                    zone.keyRange.min = -1;
                }
                if (zone.velRange.min === 0 && zone.velRange.max === 127) {
                    zone.velRange.min = -1;
                }
                zone.addGenerators(...finalGenList);
                // Copies: the bank's own modulators belong to their zones
                zone.addModulators(
                    ...finalModList.map((m) => Modulator.copyFrom(m))
                );
            }
        }
        return outputInstrument;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Writes the SF2 header
     * @param phdrData
     * @param index
     * @param format
     * @internal
     */
    public write(
        phdrData: ExtendedSF2Chunks,
        index: number,
        format: SoundFontWriteFormat
    ) {
        SpessaLog.info(`%cWriting ${this.name}...`, ConsoleColors.info);
        // Split up the name
        writeBinaryStringIndexed(phdrData.pdta, this.name.slice(0, 20), 20);
        writeBinaryStringIndexed(phdrData.xdta, this.name.slice(20), 20);

        writeWord(phdrData.pdta, this.program);
        let wBank;
        if (format === "sfe") {
            // Limited to 7 bits each
            const msb = Math.max(0, Math.min(127, this.bankMSB));
            const lsb = Math.max(0, Math.min(127, this.bankLSB));
            wBank = msb | (lsb << 8);
            if (this.isGMGSDrum) {
                // Drum flag
                wBank |= 0x80;
            }
        } else {
            wBank = getSF2BankNumber(this);
        }
        writeWord(phdrData.pdta, wBank);
        // Skip wBank and wProgram
        phdrData.xdta.currentIndex += 4;

        writeWord(phdrData.pdta, index & 0xff_ff);
        writeWord(phdrData.xdta, index >> 16);

        // 3 unused dword, spec says to keep em so we do
        writeDword(phdrData.pdta, this.library);
        writeDword(phdrData.pdta, this.genre);
        writeDword(phdrData.pdta, this.morphology);
        phdrData.xdta.currentIndex += 12;
    }
}
