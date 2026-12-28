import { type MatrixSource, MIDIControllers } from "../../enums";
import type { SysExAcceptedArray } from "../../../utils/types";
import type * as AnalyzedMessage from "../analyzed_message";
import {
    DEFAULT_XG_DRUM_MAP,
    hasDataBytes,
    isWholeParameterMessage,
    XG_MATRIX_DESTINATIONS,
    XG_MATRIX_SOURCE_ADDRESSES,
    XG_CHORUS_LAYOUT,
    XG_INSERTION_LAYOUT,
    XG_REVERB_LAYOUT,
    XG_VARIATION_LAYOUT,
    XG_DRUM_PARAMETER_BY_ADDRESS,
    XG_PART_CONTROLLER_BY_ADDRESS,
    XG_PART_PARAMETER_BY_ADDRESS,
    XG_IGNORED_PARAMETERS,
    findXGIgnoredParameter
} from "../sysex_data";
import { splitXGBulkDump } from "../xg_bulk_dump";
import { xgPartAddress, xgRxAddress } from "./addresses";
import { unrecognized, readPartTables } from "./analyze_shared";
import { readXGEffect } from "./xg_effect_layout";

/**
 * Reads an XG parameter that the synthesizer has no sound for (see {@link XG_IGNORED_PARAMETERS}).
 * Returns undefined if the address isn't one, or the message is cut off before the last data byte.
 * @param syx The message, without F0.
 * @param port The port the message arrived on, part numbers count from its group.
 */
function readXGIgnored(
    syx: SysExAcceptedArray,
    port: number
): AnalyzedMessage.SysEx[] | undefined {
    const a1 = syx[3];
    const a2 = syx[4];
    const a3 = syx[5];
    const parameter = findXGIgnoredParameter(a1, a2, a3);
    if (parameter === undefined) return undefined;
    const { kind, size } = XG_IGNORED_PARAMETERS[parameter];
    if (!hasDataBytes(syx, 6, size, false)) return undefined;
    const data = new Array<number>();
    for (let i = 6; i < 6 + size; i++) data.push(syx[i]);
    const base = {
        type: "Ignored Param",
        system: "xg",
        parameter,
        data
    } as const;
    switch (kind) {
        case "global": {
            return [base];
        }

        case "part": {
            // Part numbers count from the sender's group, -1 reaches no part (port -1, part 40-7F)
            return [{ ...base, part: xgPartAddress(a2, port) }];
        }

        case "drum": {
            return [
                {
                    ...base,
                    drumMap: (a1 & 0xf) + DEFAULT_XG_DRUM_MAP,
                    key: a2
                }
            ];
        }

        case "insertion": {
            return [{ ...base, insertionNumber: a2 }];
        }

        case "adPart": {
            // The A/D part numbers go up to 63, like the parts
            return a2 > 0x3f ? undefined : [{ ...base, adPart: a2 }];
        }

        case "pluginBoard": {
            return [{ ...base, board: a2, serial: a3 }];
        }
    }
}

export function analyzeXG(
    syx: SysExAcceptedArray,
    port: number
): AnalyzedMessage.SysEx[] {
    if (syx[2] === 0x4c && (syx[1] & 0xf0) === 0x00) {
        // A bulk dump (0n) holds a block or a part of one, it gives the results of the parameter changes it stands for
        const messages = splitXGBulkDump(syx);
        if (!messages) return unrecognized(syx);
        const results = new Array<AnalyzedMessage.SysEx>();
        // The SYSTEM block holds both MASTER VOLUME and MASTER ATTENUATOR, which set the same volume.
        // The device plays the volume lowered by the attenuator, so the two become one result
        let volumeIndex = -1;
        for (const message of messages) {
            const decoded = analyzeXG(message, port);
            // One parameter that can't be read spoils the whole dump, so nothing of it is applied
            if (decoded.some((r) => r.type === "Other With Data"))
                return unrecognized(syx);
            const first = decoded[0];
            const volume = results[volumeIndex];
            if (
                first.type === "Global MIDI Param" &&
                first.parameter === "volume" &&
                volume?.type === "Global MIDI Param" &&
                volume.parameter === "volume"
            ) {
                results[volumeIndex] = {
                    type: "Global MIDI Param",
                    parameter: "volume",
                    value: volume.value * first.value
                };
                continue;
            }
            if (
                first.type === "Global MIDI Param" &&
                first.parameter === "volume"
            )
                volumeIndex = results.length;
            results.push(...decoded);
        }
        return results;
    }
    // Ensure XG, and a parameter change (1n). Requests (2n, 3n) set nothing.
    // Cut off messages are skipped
    if (
        syx[2] !== 0x4c ||
        (syx[1] & 0xf0) !== 0x10 ||
        !isWholeParameterMessage(syx, 3)
    )
        return unrecognized(syx);
    const a1 = syx[3]; // Address 1
    if (
        a1 === 0x06 || // Display letters
        a1 === 0x07 // Display bitmap
    ) {
        return [{ type: "Display Data", data: syx }];
    }

    const a2 = syx[4]; // Address 2
    const a3 = syx[5]; // Address 3
    // Value = syx[6]
    const value = syx[6];

    if (a1 === 0x00 && a2 === 0x00) {
        // XG SYSTEM
        switch (a3) {
            default: {
                return unrecognized(syx);
            }

            case 0x00: {
                // MASTER TUNE, four nibbles
                if (!hasDataBytes(syx, 6, 4, false)) return unrecognized(syx);
                const tune =
                    ((syx[6] & 15) << 12) |
                    ((syx[7] & 15) << 8) |
                    ((syx[8] & 15) << 4) |
                    (syx[9] & 15);
                const cents = (tune - 1024) / 10;
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "fineTune",
                        value: cents
                    }
                ];
            }

            case 0x04: {
                // MASTER VOLUME
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "volume",
                        value: value / 127
                    }
                ];
            }

            case 0x05: {
                // MASTER ATTENUATOR
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "volume",
                        value: (127 - value) / 127
                    }
                ];
            }

            case 0x06: {
                // TRANSPOSE
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "keyShift",
                        value: value - 64
                    }
                ];
            }

            // XG SYSTEM ON
            case 0x7e:
            // ALL PARAMETER RESET
            case 0x7f: {
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "system",
                        value: "xg"
                    }
                ];
            }
        }
    }

    // XG EFFECT 1
    if (a1 === 0x02 && a2 === 0x01) {
        if (a3 === 0x5a) {
            // Variation connection: 0 = insertion, 1 = system. The MU2000 keeps only the lowest bit of other values,
            // 02 is insertion and 7F system (verified on the MU2000 firmware)
            return [
                {
                    type: "XG Variation Param",
                    parameter: "connection",
                    value: (value & 1) === 0 ? "insertion" : "system"
                }
            ];
        }
        const reverb = readXGEffect(XG_REVERB_LAYOUT, syx, a3, value);
        if (reverb)
            return [
                {
                    type: "XG Reverb Param",
                    ...reverb
                }
            ];
        const chorus = readXGEffect(XG_CHORUS_LAYOUT, syx, a3, value);
        if (chorus)
            return [
                {
                    type: "XG Chorus Param",
                    ...chorus
                }
            ];
        const variation = readXGEffect(XG_VARIATION_LAYOUT, syx, a3, value);
        if (variation)
            return [
                {
                    type: "XG Variation Param",
                    ...variation
                }
            ];
        return readXGIgnored(syx, port) ?? unrecognized(syx);
    }

    // XG EFFECT 2 (insertion, a2 = insertion effect number)
    if (a1 === 0x03) {
        const insertion = readXGEffect(XG_INSERTION_LAYOUT, syx, a3, value);
        if (!insertion) return readXGIgnored(syx, port) ?? unrecognized(syx);
        return [
            {
                type: "XG Insertion Param",
                insertionNumber: a2,
                ...insertion
            }
        ];
    }

    // XG MULTI PART
    if (a1 === 0x08 /* A2 is the channel number*/) {
        // Part numbers count from the sender's group, -1 reaches no part (port -1, part 40-7F)
        const part = xgPartAddress(a2, port);
        switch (a3) {
            default: {
                // The cases here have their own rules, the rest is read from the tables shared with the encoder
                const plain = readPartTables(
                    part,
                    XG_PART_CONTROLLER_BY_ADDRESS.get(a3),
                    XG_PART_PARAMETER_BY_ADDRESS.get(a3),
                    value
                );
                if (plain) return plain;
                // The controller matrix, 6 depths per source. The pitch wheel on the pitch (23) and the
                // Modulation wheel on the LFO1 pitch (20) are the pitch wheel range and modulation depth above
                for (let source = 0; source < 6; source++) {
                    const index = a3 - XG_MATRIX_SOURCE_ADDRESSES[source];
                    if (index < 0 || index > 5) continue;
                    return [
                        {
                            type: "Controller Matrix",
                            part,
                            system: "xg",
                            source: source as MatrixSource,
                            destination: XG_MATRIX_DESTINATIONS[index],
                            value
                        }
                    ];
                }
                return readXGIgnored(syx, port) ?? unrecognized(syx);
            }

            case 0x03: {
                // Program change
                return [
                    {
                        type: "Program Change",
                        part,
                        value
                    }
                ];
            }

            case 0x04: {
                // Rcv CHANNEL, absolute like the part (counted from the sender's group), 40-7E is ignored
                const rx = xgRxAddress(value, port);
                if (rx === undefined) return unrecognized(syx);
                return [
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "rxChannel",
                        relative: false,
                        value: rx
                    }
                ];
            }

            case 0x05: {
                // Poly/mono, the mode only, like the GS one. A mode message (CC 126 and 127) also releases the keys
                return [
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "polyMode",
                        value: value === 1
                    }
                ];
            }

            case 0x08: {
                // Note shift
                return [
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "keyShift",
                        value: value - 64
                    }
                ];
            }

            case 0x0e: {
                // Pan, except for random,
                // Which is a different parameter
                if (value === 0) {
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "randomPan",
                            value: true
                        }
                    ];
                }
                return [
                    {
                        type: "Controller Change",
                        part,
                        controller: MIDIControllers.pan,
                        value
                    }
                ];
            }

            case 0x11: {
                // Dry level
                return [
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "dryLevel",
                        value
                    }
                ];
            }

            case 0x20: {
                // MW LFO PMOD Depth (alias to modulation wheel range)
                // Sets the modulation depth range (RPN 5) to value * 5 cents, so the default 10 is 50 cents.
                // XG engines stop at about 200 cents (measured on S-YXG50)
                const cents = Math.min(value, 40) * 5;
                return [
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "modulationDepth",
                        value: cents
                    }
                ];
            }

            case 0x23: {
                // Bend pitch control (alias to pitch wheel range)
                // A value below the center gives no bend, like 0
                const centeredValue = Math.max(0, Math.min(24, value - 64));
                return [
                    {
                        type: "Channel MIDI Param",
                        part,
                        parameter: "pitchWheelRange",
                        value: centeredValue
                    }
                ];
            }

            case 0x41:
            case 0x42:
            case 0x43:
            case 0x44:
            case 0x45:
            case 0x46:
            case 0x47:
            case 0x48:
            case 0x49:
            case 0x4a:
            case 0x4b:
            case 0x4c: {
                // Scale tuning C to B, -64 to +63 cents like the GS one
                return [
                    {
                        type: "Scale Tuning",
                        part,
                        note: a3 - 0x41,
                        value: value - 64
                    }
                ];
            }

            case 0x67: {
                // Portamento switch
                return [
                    {
                        type: "Controller Change",
                        part,
                        controller: MIDIControllers.portamentoOnOff,
                        value: value === 1 ? 127 : 0
                    }
                ];
            }
        }
    }

    // Drum part setup
    if (a1 >> 4 === 3) {
        const parameter = XG_DRUM_PARAMETER_BY_ADDRESS.get(a3);
        if (parameter === undefined)
            return readXGIgnored(syx, port) ?? unrecognized(syx);
        return [
            {
                type: "Map Drum Setup",
                system: "xg",
                drumMap: (a1 & 0xf) + DEFAULT_XG_DRUM_MAP,
                key: a2,
                parameter,
                value:
                    parameter === "pitchCoarse" || parameter === "pitchFine"
                        ? value - 64
                        : parameter === "rxNoteOff" || parameter === "rxNoteOn"
                          ? value === 1
                          : value
            } as AnalyzedMessage.MapDrumSetup
        ];
    }
    return readXGIgnored(syx, port) ?? unrecognized(syx);
}
