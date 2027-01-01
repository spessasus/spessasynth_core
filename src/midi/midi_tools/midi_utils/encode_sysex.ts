import { xgGroupBase } from "../state_tracker/part_rules";
import { MIDIControllers } from "../../enums";
import type { MIDISystem } from "../../types";
import type * as AnalyzedMessage from "../analyzed_message";
import {
    DEFAULT_GS_DRUM_MAP,
    DEFAULT_XG_DRUM_MAP,
    GSChorusAddressMap,
    GSDelayAddressMap,
    GSDrumParamMap,
    GSEqualizerAddressMap,
    GSInsertionAddressMap,
    GSReverbAddressMap,
    GSUserDrumParamMap,
    PartControllerAddressMap,
    PartParamAddressMap,
    XG_MATRIX_DESTINATIONS,
    XG_MATRIX_SOURCE_ADDRESSES,
    XG_CHORUS_LAYOUT,
    XG_INSERTION_LAYOUT,
    XG_REVERB_LAYOUT,
    XG_VARIATION_LAYOUT,
    XGDrumParamMap,
    type UnsupportedParameterAddress,
    XG_UNSUPPORTED_PARAMETERS,
    GS_UNSUPPORTED_PARAMETERS,
    PITCH_OFFSET_FINE_ZERO_BYTE,
    PITCH_OFFSET_FINE_MIN_BYTE,
    PITCH_OFFSET_FINE_MAX_BYTE,
    GM2_CHORUS_PARAMETERS
} from "../sysex_data";
import { gs, xg, deviceControl, resetData } from "./messages";
import { channelToGSPart, gsBlockFor } from "./addresses";
import { check7Bit, fitRound } from "./encode_channel_message";
import { writeXGEffect } from "./xg_effect_layout";

/**
 * Picks the System Exclusive form of a message for the system.
 * A message without a form for the system uses the one it has (GS first for `gm` and `gm2`).
 * @param system The selected system.
 * @param name The message name, for the error.
 * @param forms The message for each system that has one. `universal` is used for `gm` and `gm2`.
 * @returns The message data.
 */
function pickForm(
    system: MIDISystem,
    name: string,
    forms: {
        gs?: () => number[];
        xg?: () => number[];
        universal?: () => number[];
    }
) {
    const form =
        (system === "gs"
            ? forms.gs
            : system === "xg"
              ? forms.xg
              : forms.universal) ??
        forms.gs ??
        forms.xg ??
        forms.universal;
    if (!form) {
        throw new Error(`${name} has no System Exclusive message.`);
    }
    return form();
}

/**
 * Splits a value into four nibbles, the format of the GS and XG master tune.
 * @param value The value.
 */
function nibbles(value: number) {
    return [
        (value >> 12) & 0x0f,
        (value >> 8) & 0x0f,
        (value >> 4) & 0x0f,
        value & 0x0f
    ];
}

/**
 * A GS part parameter message.
 * @param channel The channel, 0-15 is block A, 16-31 is block B.
 * @param port The port the message is sent on.
 * @param block The upper nibble of the second address byte: 1 for patch part, 2 for the controllers and 4 for the tone map.
 * @param a3 Address 3.
 * @param data The data bytes.
 */
function gsPart(
    channel: number,
    port: number,
    block: number,
    a3: number,
    data: number[]
) {
    const address = Number.isSafeInteger(channel)
        ? gsBlockFor(channel, port)
        : -1;
    if (address === -1) {
        throw new Error(
            `Invalid GS part channel: ${channel} can not be addressed from port ${port}.`
        );
    }
    return gs(address, (block << 4) | channelToGSPart(channel), a3, data);
}

/**
 * Gets the raw GS TONE NUMBER (40 1x 00) of a part: the bank select MSB and the program in one message.
 * It is the only GS part message with the program, so the encoder doesn't write it for a program change alone.
 * The part keeps its bank select LSB.
 * @param channel The part's channel.
 * @param port The port the message is sent on.
 * @param bankMSB The bank select MSB.
 * @param program The program.
 * @returns The binary data of the message, excluding the starting `0xF0` byte.
 * @throws Error if the port can't address the part.
 * @internal
 */
export function gsToneNumber(
    channel: number,
    port: number,
    bankMSB: number,
    program: number
) {
    return gsPart(channel, port, 1, 0x00, [bankMSB, program]);
}

/**
 * The XG part number of a channel, counted from the port's group of 4.
 * @param channel The channel.
 * @param port The port the message is sent on.
 * @param what What the number is for, for the error.
 */
function xgPartNumber(channel: number, port: number, what = "XG part channel") {
    const part = channel - xgGroupBase(port);
    if (!Number.isSafeInteger(part) || part < 0 || part > 0x3f) {
        throw new Error(
            `Invalid ${what}: ${channel} can not be addressed from port ${port}.`
        );
    }
    return part;
}

/**
 * A GM2 Global Parameter Control message (reverb and chorus).
 * @param slot The slot path LSB: 1 for reverb, 2 for chorus.
 * @param parameter The parameter number.
 * @param value The value.
 */
function gm2GlobalParameter(slot: number, parameter: number, value: number) {
    return deviceControl(0x05, [
        0x01,
        0x01,
        0x01,
        0x01,
        slot,
        parameter,
        value
    ]);
}

/**
 * Encodes an analyzed message into System Exclusive data with the default device IDs.
 * @param msg The analyzed message.
 * @param system The selected system.
 * @param port The port the message is sent on, part messages address their channel from it.
 * @returns The data, excluding the starting `0xF0`.
 */
export function encodeSysEx(
    msg: AnalyzedMessage.SysEx,
    system: MIDISystem,
    port: number
) {
    const universal = system === "gm" || system === "gm2";
    switch (msg.type) {
        case "Global MIDI Param": {
            const name = `Global MIDI Param ${msg.parameter}`;
            switch (msg.parameter) {
                case "system": {
                    // A reset is a reset, whatever the selected system is
                    return resetData(msg.value);
                }

                case "keyShift": {
                    const v = Math.round(msg.value) + 64;
                    return pickForm(system, name, {
                        gs: () => gs(0x40, 0x00, 0x05, [v]),
                        xg: () => xg(0x00, 0x00, 0x06, [v]),
                        // Master Coarse Tuning, the LSB is not used
                        universal: () => deviceControl(0x04, [0x00, v])
                    });
                }

                case "fineTune": {
                    // GS and XG: 0.1 cent steps, 1024 is the center
                    const tune = fitRound(msg.value * 10 + 1024, 0xff_ff);
                    // Universal: 14-bit, 100 / 8192 cent steps
                    const gmTune = fitRound(msg.value * 81.92 + 8192, 16_383);
                    return pickForm(system, name, {
                        gs: () => gs(0x40, 0x00, 0x00, nibbles(tune)),
                        xg: () => xg(0x00, 0x00, 0x00, nibbles(tune)),
                        universal: () =>
                            deviceControl(0x03, [gmTune & 0x7f, gmTune >> 7])
                    });
                }

                case "volume": {
                    const v = fitRound(msg.value * 127, 127);
                    const gain = fitRound(msg.value * 16_383, 16_383);
                    return pickForm(system, name, {
                        gs: () => gs(0x40, 0x00, 0x04, [v]),
                        xg: () => xg(0x00, 0x00, 0x04, [v]),
                        universal: () =>
                            deviceControl(0x01, [gain & 0x7f, gain >> 7])
                    });
                }

                case "pan": {
                    // GS: 1 to 127, 64 is the center
                    const v = fitRound(msg.value * 63 + 64, 127);
                    // Universal Master Balance: 14-bit, 8192 is the center
                    const balance = fitRound(msg.value * 8192 + 8192, 16_383);
                    const masterBalance = () =>
                        deviceControl(0x02, [balance & 0x7f, balance >> 7]);
                    return pickForm(system, name, {
                        gs: () => gs(0x40, 0x00, 0x06, [v]),
                        // XG has no master pan, XG devices take the Universal Master Balance
                        xg: masterBalance,
                        universal: masterBalance
                    });
                }
            }
            break;
        }

        case "Channel MIDI Param": {
            const { part } = msg;
            const name = `Channel MIDI Param ${msg.parameter}`;
            switch (msg.parameter) {
                case "polyMode": {
                    const v = msg.value ? 1 : 0;
                    return pickForm(system, name, {
                        gs: () => gsPart(part, port, 1, 0x13, [v]),
                        xg: () => xg(0x08, xgPartNumber(part, port), 0x05, [v])
                    });
                }

                case "keyShift": {
                    const v = Math.round(msg.value) + 64;
                    return pickForm(system, name, {
                        gs: () => gsPart(part, port, 1, 0x16, [v]),
                        xg: () => xg(0x08, xgPartNumber(part, port), 0x08, [v])
                    });
                }

                case "fineTune": {
                    // 14-bit, 100/8192 cent steps, only GS has it per part
                    const tune = fitRound(msg.value * 81.92 + 8192, 16_383);
                    return pickForm(system, name, {
                        gs: () =>
                            gsPart(part, port, 1, 0x2a, [
                                tune >> 7,
                                tune & 0x7f
                            ])
                    });
                }

                case "pitchOffsetFine": {
                    // GS only, the nibbles of one byte in steps of 0.1 Hz
                    const byte = Math.min(
                        PITCH_OFFSET_FINE_MAX_BYTE,
                        Math.max(
                            PITCH_OFFSET_FINE_MIN_BYTE,
                            Math.round(msg.value * 10) +
                                PITCH_OFFSET_FINE_ZERO_BYTE
                        )
                    );
                    return pickForm(system, name, {
                        gs: () =>
                            gsPart(part, port, 1, 0x17, [byte >> 4, byte & 0xf])
                    });
                }

                case "modulationDepth": {
                    // GS LFO1 pitch depth and XG MW LFO PMOD depth, 5 cent steps
                    const v = Math.round(msg.value / 5);
                    return pickForm(system, name, {
                        gs: () => gsPart(part, port, 2, 0x04, [v]),
                        xg: () => {
                            // Larger steps play as 40 too
                            if (v > 40) {
                                throw new Error(
                                    `Can not encode ${name} for XG: ${msg.value} cents is above its limit of 200.`
                                );
                            }
                            const xgPart = xgPartNumber(part, port);
                            return xg(0x08, xgPart, 0x20, [v]);
                        }
                    });
                }

                case "pitchWheelRange": {
                    // GS pitch control and XG bend pitch control, whole semitones from 0 to 24
                    const range = msg.value;
                    if (
                        !Number.isSafeInteger(range) ||
                        range < 0 ||
                        range > 24
                    ) {
                        throw new Error(
                            `Can not encode ${name}: ${range} is not a whole number of semitones from 0 to 24.`
                        );
                    }
                    const v = range + 64;
                    return pickForm(system, name, {
                        gs: () => gsPart(part, port, 2, 0x10, [v]),
                        xg: () => xg(0x08, xgPartNumber(part, port), 0x23, [v])
                    });
                }

                case "pressure":
                case "pitchWheel": {
                    throw new Error(
                        `${name} has no System Exclusive message, address a channel instead.`
                    );
                }

                case "rxChannel": {
                    const v = msg.value;
                    return pickForm(system, name, {
                        gs: () => {
                            if (!msg.relative) {
                                throw new Error(
                                    `Can not encode ${name} as GS: the channel is absolute, GS counts it on the part's port.`
                                );
                            }
                            // GS reads 16 and above as off, so receiving on another port
                            // (like an XG part on port B) can not be written
                            if (v >= 16) {
                                throw new Error(
                                    `Can not encode ${name}: ${v} means off in GS.`
                                );
                            }
                            return gsPart(
                                part,
                                port,
                                ...PartParamAddressMap.rxChannel.gs,
                                [v === -1 ? 0x10 : v]
                            );
                        },
                        xg: () => {
                            if (msg.relative) {
                                throw new Error(
                                    `Can not encode ${name} as XG: the channel counts on the part's port, XG needs an absolute one.`
                                );
                            }
                            return xg(
                                0x08,
                                xgPartNumber(part, port),
                                PartParamAddressMap.rxChannel.xg,
                                [
                                    v === -1
                                        ? 0x7f
                                        : xgPartNumber(
                                              v,
                                              port,
                                              "XG receive channel"
                                          )
                                ]
                            );
                        }
                    });
                }

                case "rxPort": {
                    // 00 01 bb vv: bb is the part in the port's group, vv the port in the group
                    const number = xgPartNumber(part, port, "GS RX PORT part");
                    const vv = msg.value - xgGroupBase(port) / 16;
                    if (!Number.isSafeInteger(vv) || vv < 0 || vv > 3) {
                        throw new Error(
                            `Can not encode ${name}: port ${msg.value} is outside the group of port ${port}.`
                        );
                    }
                    return pickForm(system, name, {
                        gs: () =>
                            gs(
                                0x00,
                                0x01,
                                (number & 0x30) | channelToGSPart(number),
                                [vv]
                            )
                    });
                }

                case "randomPan": {
                    // A part pan of 0 is random, setting the pan (centered, like the channel form) turns it off
                    const v = msg.value ? 0 : 64;
                    return pickForm(system, name, {
                        gs: () =>
                            gsPart(
                                part,
                                port,
                                ...PartParamAddressMap.randomPan.gs,
                                [v]
                            ),
                        xg: () =>
                            xg(
                                0x08,
                                xgPartNumber(part, port),
                                PartParamAddressMap.randomPan.xg,
                                [v]
                            )
                    });
                }

                case "eqEnabled":
                case "efxAssign": {
                    const v = msg.value ? 1 : 0;
                    const a3 = msg.parameter === "eqEnabled" ? 0x20 : 0x22;
                    return pickForm(system, name, {
                        gs: () => gsPart(part, port, 4, a3, [v])
                    });
                }

                case "dryLevel": {
                    const v = msg.value;
                    return pickForm(system, name, {
                        xg: () => xg(0x08, xgPartNumber(part, port), 0x11, [v])
                    });
                }

                case "assignMode":
                case "drumMap":
                case "velocitySenseDepth":
                case "velocitySenseOffset":
                case "cc1":
                case "cc2":
                case "toneMap0": {
                    const address: {
                        gs: readonly [number, number];
                        xg?: number;
                    } = PartParamAddressMap[msg.parameter];
                    const v = msg.value;
                    const xgAddress = address.xg;
                    return pickForm(system, name, {
                        gs: () => gsPart(part, port, ...address.gs, [v]),
                        xg:
                            xgAddress === undefined
                                ? undefined
                                : () =>
                                      xg(
                                          0x08,
                                          xgPartNumber(part, port),
                                          xgAddress,
                                          [v]
                                      )
                    });
                }
            }
            break;
        }

        case "Controller Change": {
            const { part, controller } = msg;
            const name = `Controller Change ${controller}`;
            const address = PartControllerAddressMap[controller];
            if (!address) {
                throw new Error(
                    `${name} has no System Exclusive part message, address a channel instead.`
                );
            }
            if (controller === MIDIControllers.pan && msg.value === 0) {
                throw new Error(
                    `Can not encode ${name}: a part pan of 0 means random pan in GS and XG.`
                );
            }
            const v =
                controller === MIDIControllers.portamentoOnOff
                    ? msg.value >= 64
                        ? 1
                        : 0
                    : msg.value;
            const { gs: gsAddress, xg: xgAddress } = address;
            return pickForm(system, name, {
                gs: gsAddress
                    ? () => gsPart(part, port, gsAddress[0], gsAddress[1], [v])
                    : undefined,
                xg:
                    xgAddress === undefined
                        ? undefined
                        : () =>
                              xg(0x08, xgPartNumber(part, port), xgAddress, [v])
            });
        }

        case "Program Change": {
            // GS sets the program only together with the bank (tone number), so only XG has it alone
            const v = msg.value;
            return pickForm(system, "Program Change", {
                xg: () => xg(0x08, xgPartNumber(msg.part, port), 0x03, [v])
            });
        }

        case "GS Reverb Param": {
            // GM2 has the GS reverb macros 0-5 (plate is 8 in GM2, 5 in GS),
            // The delay macros (6 and 7) stay GS
            if (universal && msg.parameter === "macro" && msg.value <= 0x05) {
                return gm2GlobalParameter(
                    0x01,
                    0x00,
                    msg.value === 0x05 ? 0x08 : msg.value
                );
            }
            if (universal && msg.parameter === "time") {
                return gm2GlobalParameter(0x01, 0x01, msg.value);
            }
            return gs(0x40, 0x01, GSReverbAddressMap[msg.parameter], [
                msg.value
            ]);
        }

        case "GS Chorus Param": {
            const gm2Parameter = GM2_CHORUS_PARAMETERS.indexOf(msg.parameter);
            // GM2 has the GS chorus macros 0-5, the short delays (6 and 7) stay GS
            if (
                universal &&
                gm2Parameter !== -1 &&
                (msg.parameter !== "macro" || msg.value <= 0x05)
            ) {
                return gm2GlobalParameter(0x02, gm2Parameter, msg.value);
            }
            return gs(0x40, 0x01, GSChorusAddressMap[msg.parameter], [
                msg.value
            ]);
        }

        case "GS Delay Param": {
            return gs(0x40, 0x01, GSDelayAddressMap[msg.parameter], [
                msg.value
            ]);
        }

        case "GS Equalizer Param": {
            return gs(0x40, 0x02, GSEqualizerAddressMap[msg.parameter], [
                msg.value
            ]);
        }

        case "GS Insertion Param": {
            const { parameter, value } = msg;
            if (parameter === "type") {
                return gs(0x40, 0x03, 0x00, [value >> 8, value & 0xff]);
            }
            if (typeof parameter === "string") {
                return gs(0x40, 0x03, GSInsertionAddressMap[parameter], [
                    typeof value === "boolean" ? (value ? 1 : 0) : value
                ]);
            }
            if (
                !Number.isSafeInteger(parameter) ||
                parameter < 0 ||
                parameter > 19
            ) {
                throw new Error(`Invalid GS insertion parameter: ${parameter}`);
            }
            return gs(0x40, 0x03, parameter + 3, [value]);
        }

        case "XG Reverb Param": {
            return writeXGEffect(
                XG_REVERB_LAYOUT,
                0x02,
                0x01,
                "reverb",
                msg.parameter,
                msg.value
            );
        }

        case "XG Chorus Param": {
            return writeXGEffect(
                XG_CHORUS_LAYOUT,
                0x02,
                0x01,
                "chorus",
                msg.parameter,
                msg.value
            );
        }

        case "XG Variation Param": {
            if (msg.parameter === "connection") {
                if (msg.value !== "system" && msg.value !== "insertion") {
                    throw new Error(
                        `Invalid XG variation connection: ${String(msg.value)}`
                    );
                }
                // 0 = insertion, 1 = system
                return xg(0x02, 0x01, 0x5a, [msg.value === "system" ? 1 : 0]);
            }
            return writeXGEffect(
                XG_VARIATION_LAYOUT,
                0x02,
                0x01,
                "variation",
                msg.parameter,
                msg.value
            );
        }

        case "XG Insertion Param": {
            return writeXGEffect(
                XG_INSERTION_LAYOUT,
                0x03,
                msg.insertionNumber,
                "insertion",
                msg.parameter,
                msg.value
            );
        }

        case "Map Drum Setup": {
            const { drumMap, key, parameter, value } = msg;
            const name = `Map Drum Setup ${parameter}`;
            // Written in its own system: the GS map numbers and the XG setup numbers overlap
            return pickForm(msg.system, name, {
                gs: () => {
                    if (parameter === "pitchFine") {
                        throw new Error(
                            `${name} has no GS System Exclusive message.`
                        );
                    }
                    // PLAY NOTE is relative to 60, a step counts as a semitone like in the analysis
                    const v =
                        parameter === "pitchCoarse"
                            ? 60 + Math.round(value)
                            : typeof value === "boolean"
                              ? value
                                  ? 1
                                  : 0
                              : value;
                    const mapIndex = drumMap - DEFAULT_GS_DRUM_MAP;
                    if (
                        !Number.isSafeInteger(mapIndex) ||
                        mapIndex < 0 ||
                        mapIndex > 7
                    ) {
                        throw new Error(`Invalid GS drum map: ${drumMap}`);
                    }
                    // The parameter is ORed into the address, so an unknown one would not reach the byte check
                    if (!Object.hasOwn(GSDrumParamMap, parameter)) {
                        throw new Error(
                            `Invalid GS drum parameter: ${parameter}`
                        );
                    }
                    return gs(
                        0x41,
                        (mapIndex << 4) | GSDrumParamMap[parameter],
                        key,
                        [v]
                    );
                },
                xg: () => {
                    const v =
                        parameter === "pitchCoarse" || parameter === "pitchFine"
                            ? Math.round(value) + 64
                            : typeof value === "boolean"
                              ? value
                                  ? 1
                                  : 0
                              : value;
                    const setup = drumMap - DEFAULT_XG_DRUM_MAP;
                    if (
                        !Number.isSafeInteger(setup) ||
                        setup < 0 ||
                        setup > 15
                    ) {
                        throw new Error(`Invalid XG drum setup: ${drumMap}`);
                    }
                    return xg(0x30 + setup, key, XGDrumParamMap[parameter], [
                        v
                    ]);
                }
            });
        }

        case "User Drum Setup": {
            const { drumSet, key, parameter, value } = msg;
            if (parameter === "pitchFine") {
                throw new Error(
                    "User Drum Setup pitchFine has no System Exclusive message."
                );
            }
            if (drumSet !== 0 && drumSet !== 1) {
                throw new Error(`Invalid User Drum Set: ${drumSet}`);
            }
            // The parameter is ORed into the address, so an unknown one would not reach the byte check
            if (!Object.hasOwn(GSUserDrumParamMap, parameter)) {
                throw new Error(
                    `Invalid User Drum Set parameter: ${parameter}`
                );
            }
            // PLAY NOTE is relative to 60
            const v =
                parameter === "pitchCoarse"
                    ? 60 + Math.round(value)
                    : typeof value === "boolean"
                      ? value
                          ? 1
                          : 0
                      : value;
            return gs(
                0x21,
                (drumSet << 4) | GSUserDrumParamMap[parameter],
                key,
                [v]
            );
        }

        case "Controller Matrix": {
            const { source, destination, value } = msg;
            const name = `Controller Matrix ${source} ${destination}`;
            if (!Number.isSafeInteger(source) || source < 0 || source > 5) {
                throw new Error(`Invalid ${name}: no source ${source}.`);
            }
            // These two cells are other parameters for GS and XG, and are analyzed as those
            if (source === 0 && destination === 4) {
                throw new Error(
                    `${name} is the modulation depth, encode a Channel MIDI Param modulationDepth instead.`
                );
            }
            if (source === 1 && destination === 0) {
                throw new Error(
                    `${name} is the pitch wheel range, encode a Channel MIDI Param pitchWheelRange instead.`
                );
            }
            // The raw depth means something else in the other system, so it is written in its own
            if (msg.system === "gs") {
                if (
                    !Number.isSafeInteger(destination) ||
                    destination < 0 ||
                    destination > 0x0a
                ) {
                    throw new Error(
                        `Invalid ${name}: no destination ${destination}.`
                    );
                }
                return gsPart(msg.part, port, 2, (source << 4) | destination, [
                    value
                ]);
            }
            const index = XG_MATRIX_DESTINATIONS.indexOf(destination);
            if (index === -1) {
                throw new Error(
                    `Invalid ${name}: XG has no destination ${destination}.`
                );
            }
            return xg(
                0x08,
                xgPartNumber(msg.part, port),
                XG_MATRIX_SOURCE_ADDRESSES[source] + index,
                [value]
            );
        }

        case "Unsupported Param": {
            const name = `Unsupported Param ${msg.parameter}`;
            const table: Record<string, UnsupportedParameterAddress> =
                msg.system === "gs"
                    ? GS_UNSUPPORTED_PARAMETERS
                    : XG_UNSUPPORTED_PARAMETERS;
            const entry = Object.hasOwn(table, msg.parameter)
                ? table[msg.parameter]
                : undefined;
            if (!entry) {
                throw new Error(
                    `Invalid ${msg.system.toUpperCase()} ignored parameter: ${msg.parameter}`
                );
            }
            if (msg.data.length !== entry.size) {
                throw new Error(
                    `${name} takes ${entry.size} data bytes, got ${msg.data.length}.`
                );
            }
            const [a1, a2, a3] = entry.address;
            const data = msg.data.map((byte, i) =>
                check7Bit(`${name} data byte ${i}`, byte)
            );
            switch (entry.kind) {
                case "global": {
                    return msg.system === "gs"
                        ? gs(a1, a2, a3, data)
                        : xg(a1, a2, a3, data);
                }

                case "gsPort": {
                    if (!("devicePort" in msg))
                        throw new Error(`${name} has no device port.`);
                    const block = Number.isSafeInteger(msg.devicePort)
                        ? gsBlockFor(msg.devicePort * 16, port)
                        : -1;
                    if (block === -1) {
                        throw new Error(
                            `Invalid ${name}: device port ${msg.devicePort} can not be addressed from port ${port}.`
                        );
                    }
                    return gs(block, a2, a3, data);
                }

                case "gsPart": {
                    if (!("part" in msg))
                        throw new Error(`${name} has no part.`);
                    return gsPart(msg.part, port, a2 >> 4, a3, data);
                }

                case "part": {
                    if (!("part" in msg))
                        throw new Error(`${name} has no part.`);
                    return xg(a1, xgPartNumber(msg.part, port), a3, data);
                }

                case "drum": {
                    if (!("drumMap" in msg))
                        throw new Error(`${name} has no drum map.`);
                    const setup = msg.drumMap - DEFAULT_XG_DRUM_MAP;
                    if (
                        !Number.isSafeInteger(setup) ||
                        setup < 0 ||
                        setup > 15
                    ) {
                        throw new Error(
                            `Invalid XG drum setup: ${msg.drumMap}`
                        );
                    }
                    return xg(
                        a1 | setup,
                        check7Bit(`${name} key`, msg.key),
                        a3,
                        data
                    );
                }

                case "insertion": {
                    if (!("insertionNumber" in msg))
                        throw new Error(`${name} has no insertion number.`);
                    return xg(
                        a1,
                        check7Bit(
                            `${name} insertion number`,
                            msg.insertionNumber
                        ),
                        a3,
                        data
                    );
                }

                case "adPart": {
                    if (!("adPart" in msg))
                        throw new Error(`${name} has no A/D part.`);
                    // The decoder reads A/D parts 0-63 only
                    if (
                        !Number.isSafeInteger(msg.adPart) ||
                        msg.adPart < 0 ||
                        msg.adPart > 0x3f
                    ) {
                        throw new Error(
                            `Can not encode ${name}: A/D part ${msg.adPart} is outside of 0-63.`
                        );
                    }
                    return xg(a1, msg.adPart, a3, data);
                }

                case "pluginBoard": {
                    if (!("board" in msg))
                        throw new Error(`${name} has no plugin board.`);
                    return xg(
                        a1,
                        check7Bit(`${name} board`, msg.board),
                        check7Bit(`${name} serial`, msg.serial),
                        data
                    );
                }
            }
            // The switch covers every kind
            throw new Error(`${name} has an unknown address.`);
        }

        case "Scale Tuning": {
            const { note } = msg;
            if (!Number.isSafeInteger(note) || note < 0 || note > 11) {
                throw new Error(`Invalid Scale Tuning note: ${note}.`);
            }
            const data = [msg.value + 64];
            return pickForm(system, "Scale Tuning", {
                gs: () => gsPart(msg.part, port, 1, 0x40 + note, data),
                xg: () =>
                    xg(0x08, xgPartNumber(msg.part, port), 0x41 + note, data)
            });
        }

        case "Octave Tuning": {
            const { values } = msg;
            if (values.length !== 12) {
                throw new Error(
                    `Invalid Octave Tuning: ${values.length} values, expected 12.`
                );
            }
            // The message reaches the channels of the port it is sent on
            const channel = msg.part - port * 16;
            if (!Number.isSafeInteger(channel) || channel < 0 || channel > 15) {
                throw new Error(
                    `Invalid Octave Tuning part: ${msg.part} is not on port ${port}.`
                );
            }
            // Bit n of the joined mask bytes is channel n
            const mask = 1 << channel;
            const head = [mask >> 14, (mask >> 7) & 0x7f, mask & 0x7f];
            // The 1-byte form when it holds the values exactly, the 2-byte one otherwise
            if (
                values.every(
                    (v) => Number.isSafeInteger(v) && v >= -64 && v <= 63
                )
            ) {
                return [
                    0x7f,
                    0x7f,
                    0x08,
                    0x08,
                    ...head,
                    ...values.map((v) => v + 64),
                    0xf7
                ];
            }
            const data = new Array<number>();
            for (const v of values) {
                // 0 is -100 cents, 8192 is 0 and 16383 is almost +100
                const raw = fitRound(v * 81.92 + 8192, 16_383);
                data.push(raw >> 7, raw & 0x7f);
            }
            return [0x7f, 0x7f, 0x08, 0x09, ...head, ...data, 0xf7];
        }

        case "Key Tuning": {
            // MIDI Tuning Standard single note tuning change (realtime) for one key
            const semitone = Math.floor(msg.value);
            const fraction = Math.round((msg.value - semitone) * 16_384);
            // A fraction that rounds up is the next semitone
            const xx = fraction === 16_384 ? semitone + 1 : semitone;
            const yyzz = fraction === 16_384 ? 0 : fraction;
            if (xx === 0x7f && yyzz === 0x3f_ff) {
                throw new Error(
                    "Key Tuning 127.99994 can not be encoded, 7F 7F 7F means no change."
                );
            }
            return [
                0x7f,
                0x7f,
                0x08,
                0x02,
                msg.program,
                0x01,
                msg.key,
                xx,
                yyzz >> 7,
                yyzz & 0x7f,
                0xf7
            ];
        }
    }
    throw new Error(`Unknown analyzed message: ${JSON.stringify(msg)}`);
}
