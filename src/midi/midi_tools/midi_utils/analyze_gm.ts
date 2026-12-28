import type { SysExAcceptedArray } from "../../../utils/types";
import type * as AnalyzedMessage from "../analyzed_message";
import { hasDataBytes, GM2_CHORUS_PARAMETERS } from "../sysex_data";
import { unrecognized } from "./analyze_shared";

export function analyzeGM(
    syx: SysExAcceptedArray,
    port: number
): AnalyzedMessage.SysEx[] {
    if (syx.length < 4) return unrecognized(syx);
    const isRealtime = syx[0] === 0x7f;

    // MIDI Tuning Standard
    if (syx[2] === 0x08) {
        return analyzeTuning(syx, port, isRealtime) ?? unrecognized(syx);
    }

    // Device control (realtime)
    if (isRealtime && syx[2] === 0x04) {
        // Every one of them has at least two data bytes, a message that is cut off doesn't
        if (!(syx[4] <= 0x7f && syx[5] <= 0x7f)) return unrecognized(syx);
        switch (syx[3]) {
            default: {
                return unrecognized(syx);
            }

            case 0x01: {
                // Master Volume
                const value = ((syx[5] << 7) | syx[4]) / 16_383;
                // The volume is squared, but this is specific to the parameter, so use linear here.
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "volume",
                        value
                    }
                ];
            }

            case 0x02: {
                // Master Balance
                // Complete MIDI 1.0 Detailed Specification page 57
                // This is not specified in GM2 spec for some reason
                const balance = (syx[5] << 7) | syx[4];
                const value = (balance - 8192) / 8192;
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "pan",
                        value
                    }
                ];
            }

            case 0x03: {
                // Master Fine-Tuning
                const tuningValue = ((syx[5] << 7) | syx[4]) - 8192;
                const value = tuningValue / 81.92; // [-100;+99] cents range
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "fineTune",
                        value
                    }
                ];
            }

            case 0x04: {
                // Master Coarse Tuning
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "keyShift",
                        value: syx[5] - 64
                    }
                ];
            }

            case 0x05: {
                // Global Parameter control
                if (
                    syx[4] !== 0x01 || // Slot Path Length
                    syx[5] !== 0x01 || // Parameter ID Width
                    syx[6] !== 0x01 || // Value Width
                    syx[7] !== 0x01 || // Slot Path MSB
                    !(syx[10] <= 0x7f) // No value in a message that is cut off
                ) {
                    return unrecognized(syx);
                }

                // Slot Path LSB
                switch (syx[8]) {
                    default: {
                        return unrecognized(syx);
                    }

                    case 0x01: {
                        // Reverb
                        const value = syx[10];
                        // Parameter
                        switch (syx[9]) {
                            default: {
                                return unrecognized(syx);
                            }

                            case 0x00: {
                                // Reverb type
                                // Match 8850 manual, page 231
                                // All match except for plate which is 8 in GM and 5 in GS
                                return [
                                    {
                                        type: "GS Reverb Param",
                                        parameter: "macro",
                                        value: value === 0x08 ? 0x05 : value
                                    }
                                ];
                            }
                            case 0x01: {
                                // Reverb time
                                return [
                                    {
                                        type: "GS Reverb Param",
                                        parameter: "time",
                                        value
                                    }
                                ];
                            }
                        }
                    }

                    case 0x02: {
                        // Chorus
                        // The macros match 8850 manual, page 231
                        const parameter = GM2_CHORUS_PARAMETERS[syx[9]];
                        if (parameter === undefined) return unrecognized(syx);
                        return [
                            {
                                type: "GS Chorus Param",
                                parameter,
                                value: syx[10]
                            }
                        ];
                    }
                }
            }
        }
    }

    // General MIDI (non-realtime)
    if (isRealtime || syx[2] !== 0x09) return unrecognized(syx);
    switch (syx[3]) {
        default: {
            return unrecognized(syx);
        }

        case 0x01: {
            return [
                {
                    type: "Global MIDI Param",
                    parameter: "system",
                    value: "gm"
                }
            ];
        }

        case 0x02: {
            // GM System Off
            return [
                {
                    type: "Global MIDI Param",
                    parameter: "system",
                    value: "gs"
                }
            ];
        }

        case 0x03: {
            return [
                {
                    type: "Global MIDI Param",
                    parameter: "system",
                    value: "gm2"
                }
            ];
        }
    }
}

/**
 * Reads the key tuning of a MIDI Tuning Standard frequency entry (xx yy zz).
 * @param syx The message.
 * @param program The tuning program.
 * @param key The key.
 * @param index The index of the first byte.
 * @returns The result, or undefined for "no change" (7F 7F 7F).
 */
function keyTuning(
    syx: SysExAcceptedArray,
    program: number,
    key: number,
    index: number
): AnalyzedMessage.KeyTuning | undefined {
    const semitone = syx[index];
    const fraction = (syx[index + 1] << 7) | syx[index + 2];
    if (semitone === 0x7f && fraction === 0x3f_ff) return undefined;
    // The fraction is in 1/16384 semitone units
    return {
        type: "Key Tuning",
        program,
        key,
        value: semitone + fraction / 16_384
    };
}

/**
 * Analyzes a MIDI Tuning Standard message (sub-ID 08).
 * https://midi.org/midi-tuning-updated-specification
 * @param syx The message.
 * @param port The port, the octave tuning reaches its channels.
 * @param isRealtime If it is a realtime message.
 * @returns The results, or undefined if it is not recognized, short or cut off.
 */
function analyzeTuning(
    syx: SysExAcceptedArray,
    port: number,
    isRealtime: boolean
): AnalyzedMessage.SysEx[] | undefined {
    const analyzed = new Array<AnalyzedMessage.SysEx>();
    switch (syx[3]) {
        default: {
            return undefined;
        }

        // Bulk tuning dump (non-realtime): the program, a 16 letter name and all 128 keys
        case 0x01: {
            if (isRealtime || !hasDataBytes(syx, 4, 17 + 128 * 3, false))
                return undefined;
            const program = syx[4];
            for (let key = 0; key < 128; key++) {
                const result = keyTuning(syx, program, key, 21 + key * 3);
                if (result) analyzed.push(result);
            }
            return analyzed;
        }

        // Single note tuning change (realtime, non-realtime 02 is a bulk dump request)
        // And the same with a bank, which is not kept
        case 0x02:
        case 0x07: {
            if (syx[3] === 0x02 && !isRealtime) return undefined;
            const start = syx[3] === 0x07 ? 5 : 4;
            // The program and the number of changes
            if (!hasDataBytes(syx, start, 2, false)) return undefined;
            const program = syx[start];
            const changes = syx[start + 1];
            if (!hasDataBytes(syx, start + 2, changes * 4, false))
                return undefined;
            for (let i = 0; i < changes; i++) {
                const index = start + 2 + i * 4;
                const result = keyTuning(syx, program, syx[index], index + 1);
                if (result) analyzed.push(result);
            }
            return analyzed;
        }

        // Scale/octave tuning, 1-byte and 2-byte forms
        case 0x08:
        case 0x09: {
            const twoBytes = syx[3] === 0x09;
            if (!hasDataBytes(syx, 4, 3 + (twoBytes ? 24 : 12), false))
                return undefined;
            const cents = new Array<number>(12);
            for (let note = 0; note < 12; note++) {
                cents[note] = twoBytes
                    ? // 0 is -100 cents, 8192 is 0 and 16383 is almost +100
                      (((syx[7 + note * 2] << 7) | syx[8 + note * 2]) - 8192) /
                      81.92
                    : // 0 is -64 cents, 64 is 0 and 127 is +63
                      syx[7 + note] - 64;
            }
            // The channels of the port: 15 and 16 in the first byte, 8 to 14 in the second and 1 to 7 in the third
            // So bit n of the joined bytes is channel n
            const mask = (syx[4] << 14) | (syx[5] << 7) | syx[6];
            for (let channel = 0; channel < 16; channel++) {
                if (((mask >> channel) & 1) === 0) continue;
                // Port -1 has no channels
                analyzed.push({
                    type: "Octave Tuning",
                    part: port < 0 ? -1 : port * 16 + channel,
                    values: [...cents]
                });
            }
            return analyzed;
        }
    }
}
