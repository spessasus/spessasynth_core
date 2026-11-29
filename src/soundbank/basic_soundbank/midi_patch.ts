import type { MIDISystem } from "../types";
import { BankSelectHacks } from "../../utils/midi_hacks";
import { SpessaLog } from "../../utils/loggin";
import { ConsoleColors } from "../../utils/other";

/**
 * SpessaSynth 4.0 brings the full bank LSB support in the API.
 *
 * The system now operates on _MIDI Patches_ - a way of selecting MIDI presets using 4 properties,
 * compatible with GM, GS, XG and GM2.
 * The existing MIDI files will continue to work as the preset selection system has been fine-tuned for various types of MIDI files.
 *
 * @group Sound Banks.MIDI Patch System
 */
export interface MIDIPatch {
    /**
     * The MIDI program number.
     */
    program: number;

    /**
     * Bank MSB (CC#0) of this patch.
     *
     * It is used for sound variation in GS, and for channel type in XG and GM2.
     * This means that with bank MSB of 127 for example, a channel in XG mode will turn into a drum channel.
     */
    bankMSB: number;

    /**
     * Bank LSB (CC#32) of this patch.
     *
     * This is mostly used in XG and GM2 for selecting variations of instruments, much like MSB in GS.
     *
     * > **Note**
     * >
     * > The SF2 format does not support writing the bank LSB number so the `wBank` is still interpreted as both and flattened when writing.
     */
    bankLSB: number;

    /**
     * If the preset is marked as GM/GS drum preset.
     *
     * This flag is exclusive to GM and GS systems. These don't use bank MSB as a drum flag.
     * GM has channel 9 hardcoded as drums, and GS has a system exclusive for setting them.
     * This allows XG and GS drums to coexist in a single sound bank and can be thought of as bank 128 in SF2.
     *
     * > **Warning**
     * >
     * > The `isGMGSDrum` flag being set does *not* necessarily mean that this patch is a drum patch!
     * > The {@link MIDIPatchFull} sent with the `presetListChange` event provides an additional property `isDrum` which correctly identifies drums across all MIDI systems.
     */
    isGMGSDrum: boolean;
}

/**
 * An extended version of {@link MIDIPatch} containing two new properties.
 * This object is sent with the `presetListChange` event of the synthesizer,
 * and it is what {@link BasicPreset} implements.
 *
 * @group Sound Banks.MIDI Patch System
 */
export interface MIDIPatchFull extends MIDIPatch {
    /**
     * The name of the patch.
     */
    name: string;

    /**
     * Indicates if this patch is a drum patch.
     * This is the recommended way of determining if this is a drum preset.
     *
     * If this value is true:
     * - If `isGMGSDrum` is true, then this is a GM/GS drum preset.
     * - If `isGMGSDrum` is false, then this is a GM2/XG drum preset.
     *
     * > **Tip**
     * >
     * > This is the recommended way of determining if this is a drum preset.
     */
    isDrum: boolean;
}

/**
 * A class containing useful functions for working with MIDI patches.
 *
 * @group Sound Banks.MIDI Patch System
 */
export class MIDIPatchTools {
    /**
     * Converts a given {@link MIDIPatch} to a string.
     * The format is:
     * - `DRUM:bankMSB:bankLSB:program` for `isGMGSDrum` set to `true`.
     * - `bankLSB:bankMSB:program` for `isGMGSDrum` set to `false`.
     * @param patch The patch to convert.
     */
    public static toMIDIString(patch: MIDIPatch) {
        if (patch.isGMGSDrum) {
            return `DRUM:${patch.bankMSB}:${patch.bankLSB}:${patch.program}`;
        }
        return `${patch.bankLSB}:${patch.bankMSB}:${patch.program}`;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets {@link MIDIPatch} from a given string.
     * @param string The string in the {@link MIDIPatchTools.toMIDIString} format.
     */
    public static fromMIDIString(string: string): MIDIPatch {
        const parts = string.split(":");
        if (string.startsWith("DRUM")) {
            // DRUM:MSB:LSB:program,
            // DRUM:program (older format LSB = 0)
            // Or LSB:MSB:program
            if (parts.length !== 4 && parts.length !== 2) {
                throw new Error(`Invalid MIDI string: ${string}`);
            }
            const long = parts.length === 4;
            return {
                bankMSB: long ? Number.parseInt(parts[1]) : 0,
                bankLSB: long ? Number.parseInt(parts[2]) : 0,
                program: Number.parseInt(parts[parts.length - 1]),
                isGMGSDrum: true
            };
        }
        // LSB:MSB:program
        if (parts.length !== 3) {
            throw new Error(`Invalid MIDI string: ${string}`);
        }
        return {
            bankLSB: Number.parseInt(parts[0]),
            bankMSB: Number.parseInt(parts[1]),
            program: Number.parseInt(parts[2]),
            isGMGSDrum: false
        };
    }

    /**
     * Converts a given {@link MIDIPatchFull} to string.
     * The format is:
     * - `<MIDIPatch string> D <name>` for `isDrum` set to `true`.
     * - `<MIDIPatch string> M <name>` for `isDrum` set to `false`.
     * @param patch The patch to convert.
     */
    public static toFullMIDIString(patch: MIDIPatchFull) {
        return `${this.toMIDIString(patch)} ${patch.isDrum ? "D" : "M"} ${patch.name}`;
    }

    // noinspection JSUnusedGlobalSymbols
    /**
     * Gets {@link MIDIPatchFull} from a given string.
     * @param string The string in the {@link MIDIPatchTools.toFullMIDIString} format.
     */
    public static fromFullMIDIString(string: string): MIDIPatchFull {
        const firstSpace = string.indexOf(" ");
        const secondSpace = string.indexOf(" ", firstSpace + 1);

        if (firstSpace === -1 || secondSpace === -1)
            throw new Error(`Invalid named MIDI string: ${string}`);

        const midiPart = string.slice(0, firstSpace);
        const drumMode = string.slice(firstSpace + 1, secondSpace);
        const name = string.slice(Math.max(0, secondSpace + 1));
        const patch = MIDIPatchTools.fromMIDIString(midiPart);

        return {
            ...patch,
            isDrum: drumMode === "D",
            name
        };
    }

    /**
     * Checks if two MIDI patches represent the same one.
     * @param patch1 The first patch.
     * @param patch2 The second patch.
     */
    public static matches(patch1: MIDIPatch, patch2: MIDIPatch) {
        if (patch1.isGMGSDrum || patch2.isGMGSDrum) {
            // Drum kits are told apart by the program,
            // The MSB and the LSB
            return (
                patch1.isGMGSDrum === patch2.isGMGSDrum &&
                patch1.program === patch2.program &&
                patch1.bankMSB === patch2.bankMSB &&
                patch1.bankLSB === patch2.bankLSB
            );
        }
        return (
            patch1.program === patch2.program &&
            patch1.bankLSB === patch2.bankLSB &&
            patch1.bankMSB === patch2.bankMSB
        );
    }

    /**
     * A comparison function for `.sort()` or `.toSorted()`,
     * ordering the patches in ascending order: by program, then bank MSB, then bank LSB, with GM/GS drums last.
     * @param a The first patch.
     * @param b The second patch.
     */
    public static compare(a: MIDIPatch, b: MIDIPatch): number {
        // Force drum presets to be last
        if (a.isGMGSDrum && !b.isGMGSDrum) return 1;
        if (!a.isGMGSDrum && b.isGMGSDrum) return -1;

        // First, sort by program
        if (a.program !== b.program) return a.program - b.program;

        // Next, sort by bankMSB
        if (a.bankMSB !== b.bankMSB) return a.bankMSB - b.bankMSB;

        // Finally, sort by bankLSB
        return a.bankLSB - b.bankLSB;
    }

    /**
     * Checks if the given {@link MIDIPatchFull} is an XG/GM2 drum patch.
     * @param p The patch to check.
     */
    public static isXGDrum(p: MIDIPatchFull) {
        return p.isDrum && !p.isGMGSDrum;
    }

    /**
     * A sophisticated patch selection system based on the MIDI Patch system.
     * This is the algorithm that the synthesizer uses for selecting presets.
     * @param patches The {@link MIDIPatchFull} array to select from.
     * @param patch The {@link MIDIPatch} to select.
     * @param system The MIDI system to select for.
     * @param channel10 If the request comes from channel 10 (of any group of 16 channels).
     * In XG, such a request with the bank MSB 126 that has no exact match falls back to drums instead of melodic presets,
     * as channel 10 cannot become melodic there.
     * @returns The selected patch.
     * @throws Error An error if the array is empty.
     */
    public static selectPatch<T extends MIDIPatchFull>(
        patches: T[],
        patch: MIDIPatch,
        system: MIDISystem,
        channel10 = false
    ): T {
        if (patches.length === 0) {
            throw new Error("No presets!");
        }
        if (patch.isGMGSDrum && BankSelectHacks.isSystemXG(system)) {
            // GM/GS drums with XG. This shouldn't happen. Force XG drums.
            patch = {
                ...patch,
                isGMGSDrum: false,
                bankLSB: 0,
                bankMSB: BankSelectHacks.getDrumBank(system)
            };
        }
        const { isGMGSDrum, bankLSB, bankMSB, program } = patch;
        const isXG = BankSelectHacks.isSystemXG(system);
        const xgDrums = BankSelectHacks.isXGDrum(bankMSB) && isXG;
        // The XG SFX kits stay melodic on an exact match, but on channel 10 the fallback must keep the drums
        const xgDrumFallback =
            xgDrums || (channel10 && system === "xg" && bankMSB === 126);

        // Check for exact match
        let p = patches.find((p) => this.matches(p, patch));
        if (
            p && // Special case:
            // Non XG banks sometimes specify melodic "MT" presets at bank 127,
            // Which matches XG banks.
            // Testcase: 4gmgsmt-sf2_04-compat.sf2
            // Only match if the preset declares itself as drums
            (!xgDrums || (xgDrums && this.isXGDrum(p)))
        ) {
            return p;
        }

        // Helper to log failed exact matches
        const returnReplacement = (pres: T) => {
            SpessaLog.info(
                `%cPreset %c${MIDIPatchTools.toMIDIString(patch)}%c not found. (${system}) Replaced with %c${this.toFullMIDIString(pres)}`,
                ConsoleColors.warn,
                ConsoleColors.unrecognized,
                ConsoleColors.warn,
                ConsoleColors.value
            );
        };

        // No exact match...
        if (isGMGSDrum) {
            // GM/GS drums: same program and LSB (the kit map), then the program alone
            let p =
                patches.find(
                    (p) =>
                        p.isGMGSDrum &&
                        p.program === program &&
                        p.bankLSB === bankLSB
                ) ?? patches.find((p) => p.isGMGSDrum && p.program === program);
            if (p) {
                returnReplacement(p);
                return p;
            }

            // No match, pick any matching drum (rule 3.1.3).
            // Below program 49 GS and XG kits still mean the same.
            // A kit at bank MSB 120 (GM2) numbers its kits like GS, so it counts at any program
            p = patches.find(
                (p) =>
                    p.isDrum &&
                    p.program === program &&
                    (program < 49 || p.bankMSB === 120)
            );
            if (p) {
                returnReplacement(p);
                return p;
            }

            // No match, pick the first drum preset, preferring GM/GS
            p = this.getAnyDrums(patches, false);
            returnReplacement(p);
            return p;
        }
        if (xgDrumFallback) {
            // XG drums: Look for an XG drum kit with the same program
            let p = patches.find(
                (p) => p.program === program && p.isDrum && !p.isGMGSDrum
            );
            if (p) {
                returnReplacement(p);
                return p;
            }

            // No match, pick any matching drum
            p = patches.find((p) => p.isDrum && p.program === program);

            // Program 49 and above start to diverge between GS and XG.
            // For example,
            // XG MU2000 and similar have regular drums on program 56, while GS has the SFX kit.
            // So avoid selecting it and pick any XG drums.
            // GM2 numbers its kits like GS, so there any program is fine (SFe 4.0, section 11.2.3 rule 3.2.2)
            if (p && (p.program < 49 || system === "gm2")) {
                returnReplacement(p);
                return p;
            }

            // Pick any drums, preferring XG
            p = this.getAnyDrums(patches, true);
            returnReplacement(p);
            return p;
        }
        // Melodic preset
        const matchingPrograms = patches.filter(
            (p) => p.program === program && !p.isDrum
        );
        if (matchingPrograms.length === 0) {
            // The first preset
            returnReplacement(patches[0]);
            return patches[0];
        }
        if (isXG) {
            // SF2 stores one bank number, read as the MSB, so an XG variation may sit there.
            // A program with variations on MSB 0 stores them by the LSB, so its other MSBs are real banks.
            // MSB 48, 64 and 126 are voice banks of their own (extra voices, SFX and SFX kits in MU2000EX).
            // In a stack, such a program also hides the SF2 variations of other banks.
            // We keep this because the presets don't say which bank they come from.
            // For the same reason, trimming away its unused variations on MSB 0 turns the check back on.
            // This only matters if a file also selects that SF2 preset by its MSB, so it stays.
            const sf2Variation =
                bankMSB === 0 &&
                bankLSB !== 48 &&
                bankLSB !== 64 &&
                bankLSB !== 126 &&
                !matchingPrograms.some(
                    (p) => p.bankMSB === 0 && p.bankLSB !== 0
                );
            // A sound effect request stays in its bank if the program has LSB 0 there.
            // Otherwise, XG devices play MSB 0 LSB 0 for a variation they do not have.
            // The same LSB on another MSB is often an unrelated voice.
            // GM2 has its base voices on its default MSB, so that one goes first.
            // Testcase: th06_08.mid (the Kr.Palto47 MU2000EX one)
            p =
                (sf2Variation
                    ? matchingPrograms.find(
                          (p) => p.bankMSB === bankLSB && p.bankLSB === 0
                      )
                    : undefined) ??
                (bankMSB === 64 || bankMSB === 126
                    ? matchingPrograms.find(
                          (p) => p.bankMSB === bankMSB && p.bankLSB === 0
                      )
                    : undefined) ??
                matchingPrograms.find(
                    (p) =>
                        p.bankMSB === BankSelectHacks.getDefaultBank(system) &&
                        p.bankLSB === 0
                ) ??
                matchingPrograms.find(
                    (p) => p.bankMSB === 0 && p.bankLSB === 0
                );
            if (p) {
                returnReplacement(p);
                return p;
            }
        } else {
            // In GS (and GM, which follows it) the LSB selects the map and a missing variation stays in its map.
            // So we prefer capital rather than lsb with same msb + program
            p = matchingPrograms.find(
                (p) => p.bankMSB === 0 && p.bankLSB === bankLSB
            );
            if (p) {
                returnReplacement(p);
                return p;
            }
        }
        p = isXG
            ? // XG uses LSB so search for that.
              matchingPrograms.find((p) => p.bankLSB === bankLSB)
            : // GS uses MSB so search for that.
              matchingPrograms.find((p) => p.bankMSB === bankMSB);
        if (p) {
            returnReplacement(p);
            return p;
        }
        // Special XG case: 64 on LSB can't default to 64 MSB.
        // Testcase: Cybergate.mid
        // Selects 64 LSB on warm pad, on DLSbyXG.dls it gets replaced with Bird 2 SFX
        if (bankLSB !== 64 || !isXG) {
            const bank = Math.max(bankMSB, bankLSB);
            // Any matching bank.
            p = matchingPrograms.find(
                (p) => p.bankLSB === bank || p.bankMSB === bank
            );
            if (p) {
                returnReplacement(p);
                return p;
            }
        }
        // The first matching program
        returnReplacement(matchingPrograms[0]);
        return matchingPrograms[0];
    }

    private static getAnyDrums<T extends MIDIPatchFull>(
        presets: T[],
        preferXG: boolean
    ): T {
        const p: T | undefined = preferXG // Get any XG drums
            ? presets.find((p) => this.isXGDrum(p)) // Get any GM/GS drums
            : presets.find((p) => p.isGMGSDrum);
        if (p) {
            // Return the found preset
            return p;
        }
        // Return any drum preset
        return (
            presets.find((p) => p.isDrum) ?? // ...no?
            // Then just return any preset
            presets[0]
        );
    }
}
