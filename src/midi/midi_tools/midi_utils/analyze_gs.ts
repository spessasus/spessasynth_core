import {
    gsIgnoredFromPort,
    sysExResetSystem
} from "../state_tracker/system_rules";
import { acceptsRxPort, rxPortFromSender } from "../state_tracker/part_rules";
import {
    type MatrixDestination,
    type MatrixSource,
    MIDIControllers
} from "../../enums";
import type { SysExAcceptedArray } from "../../../utils/types";
import type * as AnalyzedMessage from "../analyzed_message";
import {
    DEFAULT_GS_DRUM_MAP,
    GS_USER_DRUM_PARAMETER_BY_ADDRESS,
    gsDataByteCount,
    hasDataBytes,
    isWholeParameterMessage,
    GS_DRUM_PARAMETER_BY_ADDRESS,
    GS_EFFECT_PARAMETER_BY_ADDRESS,
    GS_EQUALIZER_PARAMETER_BY_ADDRESS,
    GS_INSERTION_PARAMETER_BY_ADDRESS,
    GS_PART_CONTROLLER_BY_ADDRESS,
    GS_PART_PARAMETER_BY_ADDRESS,
    GS_UNSUPPORTED_PARAMETERS,
    findGSUnsupportedParameter,
    PITCH_OFFSET_FINE_ZERO_BYTE,
    PITCH_OFFSET_FINE_MIN_BYTE,
    PITCH_OFFSET_FINE_MAX_BYTE
} from "../sysex_data";
import { gsPacketDataEnd, splitGSBulkDump } from "../roland_bulk_dump";
import { gsPartAddress, gsRxPortAddress, gsRxAddress } from "./addresses";
import { unrecognized, readPartTables } from "./analyze_shared";

/**
 * Reads a GS parameter that the synthesizer has no sound for (see {@link GS_UNSUPPORTED_PARAMETERS}).
 * Returns undefined if the address isn't one, or the message is cut off before the last data byte.
 * @param syx The message, without F0.
 * @param channel The channel the address reaches, -1 for none.
 * @param port The port the message arrived on.
 */
function readGSIgnored(
    syx: SysExAcceptedArray,
    channel: number,
    port: number
): AnalyzedMessage.SysEx[] | undefined {
    const parameter = findGSUnsupportedParameter(syx[5], syx[6]);
    if (parameter === undefined) return undefined;
    const { kind, size } = GS_UNSUPPORTED_PARAMETERS[parameter];
    if (!hasDataBytes(syx, 7, size, true)) return undefined;
    const base = {
        type: "Unsupported Param",
        system: "gs",
        parameter,
        data: Array.from(syx.slice(7, 7 + size))
    } as const;
    if (kind === "gsPart") return [{ ...base, part: channel }];
    // The port of the block, -1 for none
    const reached = gsPartAddress(syx[4], 0, port);
    return [{ ...base, devicePort: reached < 0 ? -1 : reached >> 4 }];
}

export function analyzeGS(
    syx: SysExAcceptedArray,
    port: number
): AnalyzedMessage.SysEx[] {
    if (
        // 0x12: DT1 (Device Transmit)
        syx[3] !== 0x12 ||
        // A cut off message is skipped
        !isWholeParameterMessage(syx, 4)
    )
        return unrecognized(syx);

    if (
        // Model ID (Display Data)
        syx[2] === 0x45
    )
        return [{ type: "Display Data", data: syx }];

    // Model ID 16 (MT-32 and the like): only the master volume (10 00 16, 0-100) is read
    // This message gets emitted by Falcosoft MIDI Player
    if (syx[2] === 0x16) {
        return syx[4] === 0x10 && syx[5] === 0x00 && syx[6] === 0x16
            ? [
                  {
                      type: "Global MIDI Param",
                      parameter: "volume",
                      value: syx[7] / 100
                  }
              ]
            : unrecognized(syx);
    }

    if (
        // Model ID (GS)
        syx[2] !== 0x42 ||
        // Block B from position 2 or 3 of a group reaches nothing
        gsIgnoredFromPort(syx, port)
    )
        return unrecognized(syx);

    // A bulk dump packet (48 and 49, 58 for block B) gives the results of the real time messages it stands for.
    // Group B DRUM SETUP (59) is Other With Data, see splitGSBulkDump
    if (
        syx[4] === 0x48 ||
        syx[4] === 0x49 ||
        syx[4] === 0x58 ||
        syx[4] === 0x59
    ) {
        const messages = splitGSBulkDump(syx);
        // A packet that holds only bytes the synth leaves out sets nothing that can be read
        if (!messages || messages.length === 0) return unrecognized(syx);
        const results = new Array<AnalyzedMessage.SysEx>();
        for (const message of messages) {
            const decoded = analyzeGS(message, port);
            // One parameter that can't be read spoils the whole packet, so nothing of it is applied
            if (decoded.some((r) => r.type === "Other With Data"))
                return unrecognized(syx);
            results.push(...decoded);
        }
        return results;
    }

    // Address
    const a1 = syx[4];
    const a2 = syx[5];
    const a3 = syx[6];

    // System Parameters
    // MODE SET
    // This has been separated from 40 00 because 00 00 05 was erroneously
    // Decoded as "master key shift" even though it means "SC-88 output assign"
    // Testcase: FADED88.mid
    // 00 00 7F, 40 00 7F and 50 00 7F, decided by sysExAction (block B from ports C and D is dropped above)
    if (
        (a1 === 0x00 || a1 === 0x40 || a1 === 0x50) &&
        a2 === 0x00 &&
        a3 === 0x7f
    ) {
        const system = sysExResetSystem(syx);
        return system === undefined
            ? unrecognized(syx)
            : [
                  {
                      type: "Global MIDI Param",
                      parameter: "system",
                      value: system
                  }
              ];
    }

    // Data = syx[7]
    const value = syx[7];

    // CHANNEL MSG RX PORT (measured on hardware): the part (of the sender's group) listens to port vv of the group.
    // Only the group of the arrival port counts, not its position
    if (a1 === 0x00 && a2 === 0x01) {
        if (!acceptsRxPort(value)) return unrecognized(syx);
        return [
            {
                type: "Channel MIDI Param",
                part: gsRxPortAddress(a3, port),
                parameter: "rxPort",
                value: rxPortFromSender(Math.max(port, 0), value)
            }
        ];
    }

    // Patch common parameters (50 is block B, the same system parameters)
    if ((a1 === 0x40 || a1 === 0x50) && a2 === 0x00) {
        switch (a3) {
            // Master Tune, four nibbles
            case 0x00: {
                if (!hasDataBytes(syx, 7, 4, true)) return unrecognized(syx);
                const tune =
                    (value << 12) | (syx[8] << 8) | (syx[9] << 4) | syx[10];
                const cents = (tune - 1024) / 10;
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "fineTune",
                        value: cents
                    }
                ];
            }

            // Master Volume
            case 0x04: {
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "volume",
                        value: value / 127
                    }
                ];
            }

            // Master Key-Shift
            case 0x05: {
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "keyShift",
                        value: value - 64
                    }
                ];
            }

            // Master Pan
            case 0x06: {
                return [
                    {
                        type: "Global MIDI Param",
                        parameter: "pan",
                        // 63, it ranges from 1 to 127, NOT 0 to 127! 0 is left like 1
                        value: Math.max(-1, (value - 64) / 63)
                    }
                ];
            }
        }
    }

    // Drum Setup
    if (a1 === 0x41 || a1 === 0x51) {
        // Drum map name, shown on the display
        if ((a2 & 0xf) === 0) return [{ type: "Display Data", data: syx }];
        const parameter = GS_DRUM_PARAMETER_BY_ADDRESS.get(a2 & 0xf);
        if (parameter === undefined) return unrecognized(syx);
        return [
            {
                type: "Map Drum Setup",
                system: "gs",
                drumMap: (a2 >> 4) + DEFAULT_GS_DRUM_MAP,
                key: a3,
                parameter,
                value:
                    parameter === "pitchCoarse"
                        ? // A step counts as a semitone, the message doesn't tell the drum map of the parts
                          value - 60
                        : parameter === "rxNoteOff" || parameter === "rxNoteOn"
                          ? value === 1
                          : value
            } as AnalyzedMessage.MapDrumSetup
        ];
    }

    // User Drum Set
    if (a1 === 0x21) {
        // The set name, shown on the display
        if ((a2 & 0x0f) === 0 && a2 >> 4 <= 1)
            return [{ type: "Display Data", data: syx }];
        const result = handleSingleUserDrum(a2, a3, value);
        return result ? [result] : unrecognized(syx);
    }

    // User Drum Set Bulk Dump (SC-88 and up)
    // Each packet carries one raw byte per key, starting at key a3 (real units always send 0).
    // Guessed by analyzing 95043-2.KYC.mid, verified on hardware
    if (a1 === 0x29) {
        // The checksum isn't checked, it only marks the end of the data
        const checksum = gsPacketDataEnd(syx);
        if (checksum === undefined) return unrecognized(syx);
        // Packet B is the 12 character name (plus 4 zero bytes), shown on the display
        if ((a2 & 0x0f) === 0xb)
            return a2 >> 4 <= 1
                ? [{ type: "Display Data", data: syx }]
                : unrecognized(syx);
        const dataLength = checksum - 7;
        // Packets 0 to A match the real time parameters, packet 6 holds both Rx flags
        const actualDrumParam = [1, 2, 3, 4, 5, 6, -1, 9, 0xa, 0xb, 0xc][
            a2 & 0x0f
        ];
        if (actualDrumParam === undefined) return unrecognized(syx);
        const analyzed = new Array<AnalyzedMessage.SysEx>();
        for (let i = 0; i < dataLength && a3 + i < 128; i++) {
            const value = syx[i + 7];
            const key = a3 + i;
            if (actualDrumParam === -1) {
                const noteOff = handleSingleUserDrum(
                    (a2 & 0xf0) | 7,
                    key,
                    value & 1
                );
                const noteOn = handleSingleUserDrum(
                    (a2 & 0xf0) | 8,
                    key,
                    (value >> 4) & 1
                );
                if (!noteOff || !noteOn) return unrecognized(syx);
                // Bit 0 is Rx NOTE OFF and bit 4 Rx NOTE ON, bit 3 is internal
                analyzed.push(noteOff, noteOn);
                continue;
            }
            const result = handleSingleUserDrum(
                (a2 & 0xf0) | actualDrumParam,
                key,
                value
            );
            if (!result) return unrecognized(syx);
            analyzed.push(result);
        }
        return analyzed;
    }

    // 0x40 -> Part Parameters, 0x50 -> Part Parameters (BLOCK B) Testcase: 95043-2.KYC.mid
    if (a1 !== 0x40 && a1 !== 0x50) return unrecognized(syx);

    // Effects
    if (a2 === 0x01) {
        // Patch name, shown on the display
        if (a3 === 0x00) return [{ type: "Display Data", data: syx }];
        // 0x36 is the SC-55 reverb send to chorus, decoded and ignored by the synthesizer (see GS_UNSUPPORTED_PARAMETERS)
        const effect = GS_EFFECT_PARAMETER_BY_ADDRESS.get(a3);
        return effect === undefined
            ? (readGSIgnored(syx, -1, port) ?? unrecognized(syx))
            : [{ ...effect, value }];
    }

    // Equalizer
    if (a2 === 0x02) {
        const parameter = GS_EQUALIZER_PARAMETER_BY_ADDRESS.get(a3);
        if (parameter === undefined) return unrecognized(syx);
        return [
            {
                type: "GS Equalizer Param",
                parameter,
                value
            }
        ];
    }

    // EFX Parameter
    if (a2 === 0x03) {
        switch (a3) {
            case 0x00: {
                if (!hasDataBytes(syx, 7, 2, true)) return unrecognized(syx);
                return [
                    {
                        type: "GS Insertion Param",
                        parameter: "type",
                        value: (value << 8) | syx[8]
                    }
                ];
            }
        }

        const named = GS_INSERTION_PARAMETER_BY_ADDRESS.get(a3);
        if (named === "sendEQSwitch") {
            // 0 is off, anything else is on
            return [
                {
                    type: "GS Insertion Param",
                    parameter: named,
                    value: value !== 0
                }
            ];
        }
        if (named !== undefined) {
            return [
                {
                    type: "GS Insertion Param",
                    parameter: named,
                    value
                }
            ];
        }

        if (a3 >= 0x03 && a3 <= 0x16) {
            return [
                {
                    type: "GS Insertion Param",
                    parameter: a3 - 3,
                    value
                }
            ];
        }
        return unrecognized(syx);
    }

    // Seen from the sender's port, -1 reaches no part (port -1)
    const part = gsPartAddress(a1, a2 & 0x0f, port);
    switch (a2 >> 4) {
        // Patch part parameter
        case 1: {
            // Scale tuning C to B, one byte per note. A message with more data bytes sets the next notes too
            if (a3 >= 0x40 && a3 <= 0x4b) {
                const count = Math.min(0x4c - a3, gsDataByteCount(syx, 7));
                // Without a data byte, the checksum would be the tuning
                if (count < 1) return unrecognized(syx);
                const analyzed = new Array<AnalyzedMessage.SysEx>();
                for (let i = 0; i < count; i++) {
                    if (syx[7 + i] > 0x7f) return unrecognized(syx);
                    analyzed.push({
                        type: "Scale Tuning",
                        part,
                        note: a3 - 0x40 + i,
                        value: syx[7 + i] - 64
                    });
                }
                return analyzed;
            }
            switch (a3) {
                default: {
                    // The cases here have their own rules, the rest is read from the tables shared with the encoder
                    return (
                        readPartTables(
                            part,
                            GS_PART_CONTROLLER_BY_ADDRESS.get((1 << 8) | a3),
                            GS_PART_PARAMETER_BY_ADDRESS.get((1 << 8) | a3),
                            value
                        ) ??
                        readGSIgnored(syx, part, port) ??
                        unrecognized(syx)
                    );
                }

                case 0x00: {
                    // Tone number
                    const bank: AnalyzedMessage.ControllerChange = {
                        type: "Controller Change",
                        part,
                        controller: MIDIControllers.bankSelect,
                        value
                    };
                    // With a single data byte, syx[8] is the checksum and only the bank is set
                    if (!hasDataBytes(syx, 7, 2, true)) return [bank];
                    return [
                        bank,
                        {
                            type: "Program Change",
                            part,
                            value: syx[8]
                        }
                    ];
                }

                case 0x2: {
                    // Rx. channel. 0x10 and anything above it is OFF (verified on hardware)
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "rxChannel",
                            relative: true,
                            // The raw value, without the port of the part
                            value: gsRxAddress(value, 0)
                        }
                    ];
                }

                case 0x13: {
                    // Mono/poly
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "polyMode",
                            value: value === 1
                        }
                    ];
                }

                case 0x16: {
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "keyShift",
                            value: value - 64
                        }
                    ];
                }

                case 0x17: {
                    // Pitch offset fine, two nibbles of one byte, 0x80 is 0 Hz and a step is 0.1 Hz.
                    // A byte outside the range of 0x08 to 0xF8 is clamped (verified on 88emu)
                    if (!hasDataBytes(syx, 7, 2, true))
                        return unrecognized(syx);
                    const byte = Math.min(
                        PITCH_OFFSET_FINE_MAX_BYTE,
                        Math.max(
                            PITCH_OFFSET_FINE_MIN_BYTE,
                            (value << 4) | syx[8]
                        )
                    );
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "pitchOffsetFine",
                            value: (byte - PITCH_OFFSET_FINE_ZERO_BYTE) / 10
                        }
                    ];
                }

                case 0x1c: {
                    // Pan position, except for random,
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

                case 0x2a: {
                    // Fine tune
                    // 0-16384
                    if (!hasDataBytes(syx, 7, 2, true))
                        return unrecognized(syx);
                    const tune = (value << 7) | syx[8];
                    const tuneCents = (tune - 8192) / 81.92;
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "fineTune",
                            value: tuneCents
                        }
                    ];
                }
            }
        }

        // Patch Part Parameters (Controllers)
        case 2: {
            switch (a3) {
                case 0x04: {
                    // LFO1 Pitch depth
                    // Special case:
                    // If the source is a mod wheel, it's a strange way of setting the modulation depth
                    // Testcase: J-Cycle.mid (it affects gm.dls which uses LFO1 for modulation)
                    // Sets the modulation depth range (RPN 5) to value * 5 cents
                    const cents = value * 5;
                    return [
                        {
                            type: "Channel MIDI Param",
                            parameter: "modulationDepth",
                            part,
                            value: cents
                        }
                    ];
                }

                case 0x10: {
                    // See https://github.com/spessasus/SpessaSynth/issues/154
                    // Pitch control
                    // Special case:
                    // If the source is a pitch wheel, it's a strange way of setting the pitch wheel range
                    // Testcase: th07_03.mid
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

                // The rest of the controller matrix: the source in the high nibble, the destination in the low
                default: {
                    const source = a3 >> 4;
                    const destination = a3 & 0x0f;
                    if (source > 5 || destination > 0x0a) break;
                    return [
                        {
                            type: "Controller Matrix",
                            part,
                            system: "gs",
                            // Both checked above
                            source: source as MatrixSource,
                            destination: destination as MatrixDestination,
                            value
                        }
                    ];
                }
            }
            break;
        }

        // Patch Parameter Tone Map
        case 4: {
            switch (a3) {
                default: {
                    return (
                        readPartTables(
                            part,
                            GS_PART_CONTROLLER_BY_ADDRESS.get((4 << 8) | a3),
                            GS_PART_PARAMETER_BY_ADDRESS.get((4 << 8) | a3),
                            value
                        ) ??
                        readGSIgnored(syx, part, port) ??
                        unrecognized(syx)
                    );
                }

                case 0x20: {
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "eqEnabled",
                            value: value === 1
                        }
                    ];
                }

                case 0x22: {
                    return [
                        {
                            type: "Channel MIDI Param",
                            part,
                            parameter: "efxAssign",
                            value: value === 1
                        }
                    ];
                }
            }
        }
    }

    return unrecognized(syx);
}

function handleSingleUserDrum(
    a2: number,
    a3: number,
    data: number
): AnalyzedMessage.SysEx | undefined {
    const drumSet = a2 >> 4;
    const parameter = GS_USER_DRUM_PARAMETER_BY_ADDRESS.get(a2 & 0xf);
    // The SC-88 and up have two User Drum Sets
    if (drumSet > 1 || parameter === undefined) return undefined;
    return {
        type: "User Drum Setup",
        key: a3,
        drumSet,
        parameter,
        value:
            parameter === "pitchCoarse"
                ? data - 60
                : parameter === "rxNoteOff" || parameter === "rxNoteOn"
                  ? data === 1
                  : data
    } as AnalyzedMessage.UserDrumSetup;
}
