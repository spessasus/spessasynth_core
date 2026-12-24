/**
 * Useful utilities for manipulating and parsing System Exclusive and other MIDI 1.0 messages.
 *
 * @group MIDI.Protocol
 * @module
 */
import {
    gsIgnoredFromPort,
    sysExResetSystem
} from "./state_tracker/system_rules";
import {
    acceptsRxPort,
    rxPortFromSender,
    xgGroupBase
} from "./state_tracker/part_rules";
import { MIDIMessage } from "../midi_message";
import {
    type MatrixDestination,
    type MatrixSource,
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes,
    NonRegisteredParameterTypesMSB,
    RegisteredParameterTypes
} from "../enums";

import type { MIDIEncodeOptions, SysExAcceptedArray } from "../types";
import type { MIDISystem } from "../../soundbank/types";
import type * as AnalyzedMessage from "./analyzed_message";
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
    gsDataByteCount,
    hasDataBytes,
    isWholeParameterMessage,
    NRPNDrumParamByMSB,
    type NRPNDrumParameter,
    NRPNDrumParamMap,
    NRPNPartParamControllerMap,
    PartControllerAddressMap,
    PartParamAddressMap,
    XG_MATRIX_DESTINATIONS,
    XG_MATRIX_SOURCE_ADDRESSES,
    XG_CHORUS_LAYOUT,
    XG_INSERTION_LAYOUT,
    XG_REVERB_LAYOUT,
    XG_VARIATION_LAYOUT,
    XGDrumParamMap,
    type XGEffectLayout,
    GS_DRUM_PARAMETER_BY_ADDRESS,
    GS_EFFECT_PARAMETER_BY_ADDRESS,
    GS_EQUALIZER_PARAMETER_BY_ADDRESS,
    GS_INSERTION_PARAMETER_BY_ADDRESS,
    GS_PART_CONTROLLER_BY_ADDRESS,
    GS_PART_PARAMETER_BY_ADDRESS,
    type IgnoredParameterAddress,
    type PlainPartParameter,
    rolandChecksum,
    XG_DRUM_PARAMETER_BY_ADDRESS,
    XG_PART_CONTROLLER_BY_ADDRESS,
    XG_PART_PARAMETER_BY_ADDRESS,
    XG_IGNORED_PARAMETERS,
    GS_IGNORED_PARAMETERS,
    findXGIgnoredParameter,
    findGSIgnoredParameter
} from "./sysex_data";
import { readBigEndian } from "../../utils/byte_functions/big_endian";
import { fillWithDefaults } from "../../utils/fill_with_defaults";
import { splitXGBulkDump } from "./xg_bulk_dump";
import { gsPacketDataEnd, splitGSBulkDump } from "./roland_bulk_dump";

const OTHER = Object.freeze({ type: "Other" as const }) as {
    type: "Other";
};

// The analysis result of a message the analyzer does not recognize
const unrecognized = (syx: SysExAcceptedArray): AnalyzedMessage.SysEx[] => [
    { type: "Other With Data", data: syx }
];

const UNIVERSAL_NON_REALTIME_ID = 0x7e;
const UNIVERSAL_REALTIME_ID = 0x7f;
const ROLAND_ID = 0x41;
const YAMAHA_ID = 0x43;
// The GS pitch offset fine byte: 0x80 is 0 Hz, 0x08 is -12 Hz and 0xF8 is +12 Hz
const PITCH_OFFSET_FINE_ZERO_BYTE = 0x80;
const PITCH_OFFSET_FINE_MIN_BYTE = 0x08;
const PITCH_OFFSET_FINE_MAX_BYTE = 0xf8;

/**
 * Finds the MIDI system of a MIDI system exclusive message, from its manufacturer ID.
 * Universal messages (GM and GM2) are reported as `"gm2"`, the system that has all of them.
 * @param syx The message.
 * @returns The MIDI system.
 * @throws If it is not a System Exclusive message or the manufacturer can't be recognized.
 */
export function systemOf(syx: MIDIMessage): MIDISystem {
    // The return type is needed, without it the literals widen to string in an options object

    if (
        syx.statusByte !== MIDIMessageTypes.systemExclusive ||
        syx.data.length === 0
    )
        throw new Error("Not a System Exclusive message.");
    const manufacturer = syx.data[0];
    if (
        manufacturer === UNIVERSAL_NON_REALTIME_ID ||
        manufacturer === UNIVERSAL_REALTIME_ID
    )
        return "gm2";
    if (manufacturer === YAMAHA_ID) return "xg";
    if (manufacturer === ROLAND_ID) return "gs";
    throw new Error(`Unrecognized manufacturer: ${manufacturer.toString(16)}`);
}

/**
 * Reads the tempo of a Set Tempo meta message.
 * @param message The message.
 * @returns The tempo in beats per minute (BPM). An invalid message with a beat length of zero counts as 120 BPM.
 * @throws If it is not a Set Tempo message.
 */
export function getTempo(message: MIDIMessage) {
    if (message.statusByte !== MIDIMessageTypes.setTempo)
        throw new Error("Not a Set Tempo message.");
    // The message has the length of a beat in microseconds
    return 60_000_000 / (readBigEndian(message.data, 3) || 500_000);
}

/**
 * Analyzes a MIDI System Exclusive message
 * and returns an identification and data for it.
 *
 * > **Note**
 * >
 * > Bulk dump and other sysExes are supported so this method may return more than one result.
 *
 * @param syx The System Exclusive message, WITHOUT the first `0xF0` System Exclusive byte!
 * @param port The MIDI port the message arrives on (0 is port A). The parts of part messages are resolved
 * from it like the synthesizer and the hardware do, per group of 4 ports: GS block A reaches the port's own parts,
 * block B the other port of the pair A/B (nothing from positions C and D), XG part numbers count from the group.
 * A port of -1 means no channels, its part messages get part -1 and only global messages apply.
 * Part messages have a {@link AnalyzedMessage.PartAddress}: they reach the part whatever its Rx. channel is.
 * @returns The analysis result(s) of the message.
 */
export function analyzeSysEx(
    syx: SysExAcceptedArray,
    port = 0
): AnalyzedMessage.SysEx[] {
    // At least Manufacturer ID, Device ID and XG/GS model ID
    if (syx.length < 3) return unrecognized(syx);
    switch (syx[0]) {
        default: {
            return unrecognized(syx);
        }

        case UNIVERSAL_NON_REALTIME_ID:
        case UNIVERSAL_REALTIME_ID: {
            return analyzeGM(syx, port);
        }

        case ROLAND_ID: {
            return analyzeGS(syx, port);
        }

        case YAMAHA_ID: {
            return analyzeXG(syx, port);
        }
    }
}

/**
 * Analyzes a MIDI Registered Parameter Number
 * and returns an identification and data for it.
 * @param channel The MIDI channel number.
 * @param rpn The 14-bit RPN number.
 * @param value The 14-bit value for that number.
 * @returns The analysis result of the message.
 */
export function analyzeRPN(
    channel: number,
    rpn: number,
    value: number
): AnalyzedMessage.Parameter {
    switch (rpn) {
        default: {
            return OTHER;
        }

        case RegisteredParameterTypes.pitchWheelRange: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "pitchWheelRange",
                // MSB is semitones, LSB is cents
                value: (value >> 7) + (value & 0x7f) / 100
            };
        }

        case RegisteredParameterTypes.fineTuning: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "fineTune",
                value: (value - 8192) / 81.92
            };
        }

        case RegisteredParameterTypes.coarseTuning: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "keyShift",
                value: (value >> 7) - 64
            };
        }

        case RegisteredParameterTypes.modulationDepth: {
            return {
                type: "Channel MIDI Param",
                channel,
                parameter: "modulationDepth",
                // Cents, so data / 128 * 100 is data / 1.28
                value: value / 1.28
            };
        }
    }
}

/**
 * Analyzes a MIDI Non-Registered Parameter Number
 * and returns an identification and data for it.
 * @param channel The MIDI channel number.
 * @param nrpn The 14-bit NRPN number.
 * @param value The 14-bit value for that number.
 * @param drumPitchStep How many semitones a step of the drum pitch coarse counts as.
 * The message doesn't tell the drum map of its channel. XG and the SC-55 map (bank LSB 1) play a semitone per step,
 * the GS maps from the SC-88 on half a semitone.
 * @returns The analysis result of the message.
 */
export function analyzeNRPN(
    channel: number,
    nrpn: number,
    value: number,
    drumPitchStep = 1
): AnalyzedMessage.Parameter {
    const msb = nrpn >> 7;
    const lsb = nrpn & 0x7f;
    if (msb === NonRegisteredParameterTypesMSB.partParameter) {
        // CC alias, look it up
        const controller = NRPNPartParamControllerMap[lsb];
        if (controller === undefined) return OTHER;
        return {
            type: "Controller Change",
            channel,
            controller,
            value: value >> 7
        };
    }

    const parameter = NRPNDrumParamByMSB.get(msb);
    if (parameter === undefined) return OTHER;
    // Drum data entries are analyzed as 7-bit coarse values
    const coarse = value >> 7;
    return {
        type: "Channel Drum Setup",
        channel,
        key: lsb,
        parameter,
        value:
            parameter === "pitchCoarse"
                ? (coarse - 64) * drumPitchStep
                : parameter === "pitchFine"
                  ? coarse - 64
                  : coarse
    };
}

/**
 * The default options for {@link fromAnalyzedMessage}.
 */
export const DEFAULT_MIDI_ENCODE_OPTIONS: MIDIEncodeOptions = {
    preferredSystem: "gs",
    deviceID: undefined,
    ticks: 0,
    drumPitchStep: 1,
    port: 0
};

/**
 * Encodes an analyzed message back into MIDI messages.
 * Analyzing the returned messages gives the same result again
 * (except random pan off and poly/mono mode, which come back as the controller changes they are written as).
 *
 * Standard channel messages are used whenever one exists, on every system:
 * controller changes, program changes, channel pressure, pitch wheel,
 * RPNs (pitch wheel range, fine and coarse tuning, modulation depth) and the drum NRPNs.
 * Everything else is one System Exclusive message, for the preferred system if it has that message.
 *
 * Continuous values (volume, pan, tuning, pitch wheel) are rounded and clamped to what their message can hold,
 * other values that do not fit their message throw.
 *
 * > **Note**
 * >
 * > Messages that analyze to more than one result (like the GS User Drum Set bulk dump or the GS tone number)
 * > can not be written back as one message. Encode each result on its own instead.
 *
 * > **Warning**
 * >
 * > Most analyzed messages do not record the system they came from.
 * > To write a result of an XG message back as XG, pass `preferredSystem: "xg"`
 * > (and `"gm"` for Universal ones), the default is GS.
 * > This matters for the messages both systems have, like the part parameters.
 * > A Rx. channel (`Channel MIDI Param` `rxChannel`) only fits the system its `relative` flag names
 * > (GS counts it on the part's port, XG absolutely) and throws in the other one.
 *
 * > **Important**
 * >
 * > {@link AnalyzedMessage.OtherWithData} and {@link AnalyzedMessage.DisplayData} ignore device ID and preferred system,
 * > they are written back as they came. A {@link AnalyzedMessage.ControllerMatrix} and a
 * > {@link AnalyzedMessage.MapDrumSetup} are written in their own system,
 * > an {@link AnalyzedMessage.OctaveTuning} always as a MIDI Tuning Standard realtime octave tuning for its channel
 * > (the 1-byte form when the values are whole cents from -64 to 63) and a {@link AnalyzedMessage.KeyTuning} always
 * > as a MIDI Tuning Standard realtime single note tuning change. So a bulk tuning dump comes back as single note
 * > changes, which also retune the notes that are already playing (a non-realtime dump does not).
 *
 * A message with a {@link AnalyzedMessage.ChannelAddress} is written as a channel message (a controller,
 * a program change, an RPN or NRPN) that reaches every part receiving the channel.
 * A message with a {@link AnalyzedMessage.PartAddress} is written as a System Exclusive part message
 * that reaches the part whatever its Rx. channel is. GS sets the program only together with the bank,
 * so a part `Program Change` is always written as XG.
 *
 * @param message The analyzed message, for example a result of {@link analyzeSysEx},
 * or of {@link analyzeRPN} without its `Other` (an unknown parameter, which can't be encoded).
 * @param options The encoding options: the preferred system for System Exclusive messages
 * that exist in more than one system (a message the system does not have uses the one it has),
 * the device ID, the tick time and the drum pitch resolution for the drum NRPNs.
 * @returns The MIDI messages: one channel message, the four controller changes of an RPN or NRPN,
 * or one System Exclusive message.
 * @example
 * ```ts
 * // GS reverb time, sent to the synthesizer
 * const [reverb] = MIDIUtils.fromAnalyzedMessage({
 *     type: "GS Reverb Param",
 *     parameter: "time",
 *     value: 80
 * });
 * synth.processMessage(reverb);
 *
 * // A pitch wheel range of 12 semitones on channel 3 at tick 480 (an RPN), written into a track
 * track.pushEvents(
 *     ...MIDIUtils.fromAnalyzedMessage(
 *         {
 *             type: "Channel MIDI Param",
 *             channel: 3,
 *             parameter: "pitchWheelRange",
 *             value: 12
 *         },
 *         { ticks: 480 }
 *     )
 * );
 * ```
 * @throws Error if the message can not be encoded at all
 * (like a drum parameter that has no NRPN),
 * the port is not a whole number of 0 or more,
 * a channel message is for a channel outside the port (pass the port the channel is on),
 * a part message can not reach its part from the port, a channel has no channel message for it
 * (like `drumMap`, address the part), a part has no System Exclusive for it
 * (like the channel pressure or a part pan of 0, address the channel), or a value does not fit in it.
 */
export function fromAnalyzedMessage(
    message: AnalyzedMessage.Encodable,
    options: Partial<MIDIEncodeOptions> = DEFAULT_MIDI_ENCODE_OPTIONS
) {
    const { preferredSystem, deviceID, ticks, drumPitchStep, port } =
        fillWithDefaults(options, DEFAULT_MIDI_ENCODE_OPTIONS);
    if (!Number.isSafeInteger(port) || port < 0) {
        throw new Error(`Invalid MIDI port: ${port}.`);
    }
    // An unrecognized message and display data are written back as they came, device ID and all
    if (message.type === "Other With Data" || message.type === "Display Data") {
        return [MIDIMessage.systemExclusive(ticks, [...message.data])];
    }
    const name = `${message.type}${"parameter" in message ? ` (${message.parameter})` : ""}`;
    if ("channel" in message && "part" in message) {
        throw new Error(
            `${name} has both a channel and a part, give only one.`
        );
    }
    // A channel address is a channel message, written for the channel on the port
    if ("channel" in message) {
        const channelMessages = encodeChannelMessage(
            { ...message, channel: message.channel - port * 16 },
            ticks,
            drumPitchStep
        );
        if (!channelMessages) {
            throw new Error(
                `${name} has no channel message, address a part instead.`
            );
        }
        return channelMessages;
    }
    // Everything else, part messages included, is a System Exclusive
    const data = encodeSysEx(message, preferredSystem, port);
    if (deviceID !== undefined) data[1] = deviceID;
    // Everything except the closing F7 has to be a 7-bit data byte
    for (let i = 0; i < data.length - 1; i++) {
        const byte = data[i];
        if (!Number.isSafeInteger(byte) || byte < 0 || byte > 0x7f) {
            throw new Error(
                `Can not encode ${name}: byte ${i} would be ${byte}, outside of 0-127.`
            );
        }
    }
    return [MIDIMessage.systemExclusive(ticks, data)];
}

/**
 * Checks the channel of a channel message.
 * @param channel The channel.
 */
function checkChannel(channel: number) {
    if (!Number.isSafeInteger(channel) || channel < 0 || channel > 15) {
        throw new Error(
            `Channel ${channel} can not be set with a channel message, ` +
                "pass the port the channel is on (encodeChannelMessage takes channel % 16)."
        );
    }
    return channel;
}

/**
 * Checks a 14-bit value of a channel message.
 * @param name The parameter name, for the error.
 * @param value The value.
 */
function check14Bit(name: string, value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 16_383) {
        throw new Error(
            `Can not encode ${name}: ${value} is outside of 0-16383.`
        );
    }
    return value;
}

/**
 * Checks a 7-bit value of a channel message.
 * They are checked before building the message, as its Uint8Array would wrap them.
 * @param name The value name, for the error.
 * @param value The value.
 */
function check7Bit(name: string, value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 127) {
        throw new Error(
            `Can not encode ${name}: ${value} is outside of 0-127.`
        );
    }
    return value;
}

/**
 * Encodes an analyzed message that has a standard channel message form.
 * @param msg The analyzed message.
 * @param ticks The tick time of the messages.
 * @param drumPitchStep How many semitones a step of the drum pitch coarse counts as, for the drum NRPN.
 * @returns The messages, or undefined if the message has no channel message form.
 * @internal
 */
export function encodeChannelMessage(
    msg: Extract<AnalyzedMessage.Any, AnalyzedMessage.ChannelAddress>,
    ticks: number,
    drumPitchStep: number
) {
    switch (msg.type) {
        case "Controller Change": {
            return [
                MIDIMessage.controllerChange(
                    ticks,
                    checkChannel(msg.channel),
                    check7Bit(
                        "Controller Change number",
                        msg.controller
                    ) as MIDIController,
                    check7Bit(`Controller Change ${msg.controller}`, msg.value)
                )
            ];
        }

        case "Program Change": {
            return [
                MIDIMessage.programChange(
                    ticks,
                    checkChannel(msg.channel),
                    check7Bit("Program Change", msg.value)
                )
            ];
        }

        case "Channel Drum Setup": {
            const { key, parameter, value } = msg;
            if (!Object.hasOwn(NRPNDrumParamMap, parameter)) {
                throw new Error(
                    `Channel Drum Setup ${parameter} has no NRPN, use Map Drum Setup instead.`
                );
            }
            const coarse =
                parameter === "pitchCoarse"
                    ? Math.round(value / drumPitchStep) + 64
                    : parameter === "pitchFine"
                      ? Math.round(value) + 64
                      : value;
            return MIDIMessage.nonRegisteredParameter(
                ticks,
                checkChannel(msg.channel),
                // The key is ORed into the NRPN number, it has to fit
                (NRPNDrumParamMap[parameter as NRPNDrumParameter] << 7) |
                    check7Bit("Channel Drum Setup key", key),
                // The data entry MSB is the value, like analyzeNRPN reads it
                check7Bit(
                    `Channel Drum Setup ${parameter}`,
                    coarse as number
                ) << 7
            );
        }

        case "Channel MIDI Param": {
            const name = `Channel MIDI Param ${msg.parameter}`;
            switch (msg.parameter) {
                case "pressure": {
                    return [
                        MIDIMessage.channelPressure(
                            ticks,
                            checkChannel(msg.channel),
                            check7Bit(name, msg.value)
                        )
                    ];
                }

                case "pitchWheel": {
                    return [
                        MIDIMessage.pitchWheel(
                            ticks,
                            checkChannel(msg.channel),
                            fitRound(msg.value, 16_383)
                        )
                    ];
                }

                case "polyMode": {
                    return [
                        MIDIMessage.controllerChange(
                            ticks,
                            checkChannel(msg.channel),
                            msg.value
                                ? MIDIControllers.polyModeOn
                                : MIDIControllers.monoModeOn,
                            0
                        )
                    ];
                }

                case "randomPan": {
                    // Random pan has no channel message, setting the pan turns it off
                    if (msg.value) return undefined;
                    return [
                        MIDIMessage.controllerChange(
                            ticks,
                            checkChannel(msg.channel),
                            MIDIControllers.pan,
                            64
                        )
                    ];
                }

                case "pitchWheelRange": {
                    // MSB is semitones, LSB is cents
                    const totalCents = Math.round(msg.value * 100);
                    const semitones = Math.floor(totalCents / 100);
                    return MIDIMessage.registeredParameter(
                        ticks,
                        checkChannel(msg.channel),
                        RegisteredParameterTypes.pitchWheelRange,
                        check14Bit(
                            name,
                            (semitones << 7) | (totalCents - semitones * 100)
                        )
                    );
                }

                case "modulationDepth": {
                    return MIDIMessage.registeredParameter(
                        ticks,
                        checkChannel(msg.channel),
                        RegisteredParameterTypes.modulationDepth,
                        // Cents, so data / 128 * 100 is data / 1.28
                        check14Bit(name, Math.round(msg.value * 1.28))
                    );
                }

                case "keyShift": {
                    return MIDIMessage.registeredParameter(
                        ticks,
                        checkChannel(msg.channel),
                        RegisteredParameterTypes.coarseTuning,
                        check14Bit(name, (Math.round(msg.value) + 64) << 7)
                    );
                }

                case "fineTune": {
                    return MIDIMessage.registeredParameter(
                        ticks,
                        checkChannel(msg.channel),
                        RegisteredParameterTypes.fineTuning,
                        // Resolution is 100/8192 cents
                        fitRound(msg.value * 81.92 + 8192, 16_383)
                    );
                }

                default: {
                    return undefined;
                }
            }
        }

        default: {
            return undefined;
        }
    }
}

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
 * Clamps and rounds a value into the range of a data field.
 * @param value The value.
 * @param max The highest value of the field.
 */
function fitRound(value: number, max: number) {
    return Math.max(0, Math.min(max, Math.round(value)));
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
 * The GM2 Global Parameter Control numbers of the GS chorus parameters.
 */
const GM2_CHORUS_PARAMETERS: Partial<
    Record<AnalyzedMessage.GSChorusParam["parameter"], number>
> = {
    macro: 0,
    rate: 1,
    depth: 2,
    feedback: 3,
    sendLevelToReverb: 4
};

/**
 * Encodes an analyzed message into System Exclusive data with the default device IDs.
 * @param msg The analyzed message.
 * @param system The selected system.
 * @param port The port the message is sent on, part messages address their channel from it.
 * @returns The data, excluding the starting `0xF0`.
 */
function encodeSysEx(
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
            const gm2Parameter = GM2_CHORUS_PARAMETERS[msg.parameter];
            // GM2 has the GS chorus macros 0-5, the short delays (6 and 7) stay GS
            if (
                universal &&
                gm2Parameter !== undefined &&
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
            const { drumSet, midiNote, parameter, value } = msg;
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
                midiNote,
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

        case "Ignored Param": {
            const name = `Ignored Param ${msg.parameter}`;
            const table: Record<string, IgnoredParameterAddress> =
                msg.system === "gs"
                    ? GS_IGNORED_PARAMETERS
                    : XG_IGNORED_PARAMETERS;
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

/**
 * Writes an XG effect parameter at its address in the block's layout.
 * @param layout The block's layout.
 * @param a1 The first address byte of the block.
 * @param a2 The second address byte of the block.
 * @param effect The block's name, for errors.
 * @param parameter The parameter: "type", a named one or 0-15.
 * @param value The value.
 */
function writeXGEffect<Named extends string>(
    layout: XGEffectLayout<Named>,
    a1: number,
    a2: number,
    effect: string,
    parameter: Named | "type" | number,
    value: number
) {
    if (parameter === "type")
        return xg(a1, a2, layout.type, [value >> 8, value & 0xff]);
    // A caller without types may pass any name
    if (typeof parameter === "string" && Object.hasOwn(layout.named, parameter))
        return xg(a1, a2, layout.named[parameter], [value]);
    if (
        typeof parameter !== "number" ||
        !Number.isSafeInteger(parameter) ||
        parameter < 0 ||
        parameter > 15
    ) {
        throw new Error(`Invalid XG ${effect} parameter: ${parameter}`);
    }
    if (parameter >= 10)
        return xg(a1, a2, layout.extra + parameter - 10, [value]);
    if (layout.wide === undefined)
        return xg(a1, a2, layout.first + parameter, [value]);
    // Both forms: the LSB alone when the value fits
    if (layout.first !== undefined && value >> 7 === 0)
        return xg(a1, a2, layout.first + parameter, [value]);
    return xg(a1, a2, layout.wide + parameter * 2, [value >> 7, value & 0x7f]);
}

/**
 * Converts GS part number to MIDI channel number.
 * @param part The part number.
 * @returns The MIDI Channel number.
 */
export function gsPartToChannel(part: number) {
    return [9, 0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][part % 16];
}

/**
 * The channel a GS part address reaches, seen from the sender's port, like the hardware.
 * Each group of 4 ports works like an SC-8850: block A (40) reaches the sender's own parts,
 * block B (50, and 51-5F like it) reaches the other port of the pair A/B from position 0 or 1
 * and nothing from positions 2 and 3.
 * The synthesizer and the SysEx analyzer resolve GS parts here.
 * @param block The address byte: 0x40 (block A) or 0x50-0x5F (block B).
 * @param part The part number (the low nibble of the address).
 * @param senderPort The port the message came from, -1 reaches no part.
 * @returns The channel, or -1 if the message reaches no part.
 * @internal
 */
export function gsPartAddress(block: number, part: number, senderPort: number) {
    if (senderPort < 0) return -1;
    let port = senderPort;
    if ((block & 0xf0) === 0x50) {
        const position = senderPort & 3;
        if (position >= 2) return -1;
        port = position === 0 ? senderPort + 1 : senderPort - 1;
    }
    return port * 16 + gsPartToChannel(part);
}

/**
 * The part a GS CHANNEL MSG RX PORT message (00 01 bb) reaches: bb is a part of the sender's group of 4 ports,
 * its high nibble the port in the group and its low nibble the GS part number.
 * @param bb The address byte.
 * @param senderPort The port the message came from, -1 reaches no part.
 * @returns The channel, or -1 if the message reaches no part.
 * @internal
 */
export function gsRxPortAddress(bb: number, senderPort: number) {
    return senderPort < 0 || bb > 0x3f
        ? -1
        : xgGroupBase(senderPort) + (bb >> 4) * 16 + gsPartToChannel(bb & 0x0f);
}

/**
 * The GS block that addresses a channel from a port, the inverse of {@link gsPartAddress}.
 * @param channel The channel.
 * @param senderPort The port the message is sent on.
 * @returns 0x40 for the sender's own parts, 0x50 for the other port of the pair A/B in its group,
 * or -1 if no GS message from that port reaches the channel.
 * @internal
 */
export function gsBlockFor(channel: number, senderPort: number) {
    if (senderPort < 0) return -1;
    const port = channel >> 4;
    if (port === senderPort) return 0x40;
    return port >> 2 === senderPort >> 2 &&
        (port & 3) <= 1 &&
        (senderPort & 3) <= 1
        ? 0x50
        : -1;
}

/**
 * The channel a GS part receives on (Rx. channel): a channel on the port the part listens to, -1 for OFF.
 * @param value The Rx. channel value. 0x10 and anything above it is OFF (verified on hardware).
 * @param rxPort The port the part listens to.
 * @internal
 */
export function gsRxAddress(value: number, rxPort: number) {
    return value >= 0x10 ? -1 : rxPort * 16 + value;
}

/**
 * The channel an XG part number reaches. XG part numbers count from the sender's group of 4 ports.
 * @param part The part number, 00-3F (40-7F reach nothing).
 * @param senderPort The port the message came from, -1 reaches no part.
 * @returns The channel, or -1 if the message reaches no part.
 * @internal
 */
export function xgPartAddress(part: number, senderPort: number) {
    return senderPort < 0 || part > 0x3f ? -1 : xgGroupBase(senderPort) + part;
}

/**
 * The channel an XG part receives on (Rcv CHANNEL), counted from the sender's group of 4 ports.
 * @param value The Rcv CHANNEL value: 00-3F a channel, 7F is OFF, 40-7E are ignored.
 * @param senderPort The port the message came from.
 * @returns The channel, -1 for OFF, or undefined if the value is ignored (the part keeps its channel).
 * @internal
 */
export function xgRxAddress(value: number, senderPort: number) {
    if (value === 0x7f) return -1;
    if (value >= 0x40) return undefined;
    return xgGroupBase(Math.max(senderPort, 0)) + value;
}

/**
 * Converts MIDI channel number to GS "part number".
 * @param channel The MIDI channel number.
 * @returns The GS part number.
 */
export function channelToGSPart(channel: number) {
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 10, 11, 12, 13, 14, 15][channel % 16];
}

/**
 * Gets raw GS Data set 1 (DT1) System Exclusive message bytes.
 *
 * > **Tip**
 * >
 * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf)
 * > for the addresses for specific parameters.
 *
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The binary data of the MIDI message, excluding the starting `0xF0` byte.
 */
export function gs(
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    const body = [a1, a2, a3, ...data];
    return [
        0x41, // Roland
        deviceID, // Device ID (defaults to 16 on Roland)
        0x42, // GS
        0x12, // Command ID (DT1)
        ...body,
        rolandChecksum(body),
        0xf7 // End of exclusive
    ];
}

/**
 * Gets a GS Data set 1 (DT1) System Exclusive MIDI message.
 *
 * > **Tip**
 * >
 * > Refer to [SC-8850 Owner's Manual](https://cdn.roland.com/assets/media/pdf/SC-8850_OM.pdf)
 * > for the addresses for specific parameters.
 *
 * @param ticks The MIDI tick time of the message.
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The System Exclusive MIDI message.
 */
export function gsMessage(
    ticks: number,
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    return MIDIMessage.systemExclusive(ticks, gs(a1, a2, a3, data, deviceID));
}

/**
 * Gets raw XG System Exclusive message bytes.
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The binary data of the MIDI message, excluding the starting `0xF0` byte.
 */
export function xg(
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    return [
        0x43, // Yamaha
        deviceID, // Device ID (defaults to 16 on Yamaha)
        0x4c, // XG
        a1,
        a2,
        a3,
        ...data,
        0xf7 // End of exclusive
    ];
}

/**
 * Gets a XG System Exclusive MIDI message.
 * @param ticks The tick time of the message.
 * @param a1 Address 1
 * @param a2 Address 2
 * @param a3 Address 3
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 16 by default.
 * @returns The System Exclusive MIDI message.
 */
export function xgMessage(
    ticks: number,
    a1: number,
    a2: number,
    a3: number,
    data: number[],
    deviceID = 0x10
) {
    return MIDIMessage.systemExclusive(ticks, xg(a1, a2, a3, data, deviceID));
}

/**
 * Gets a raw Device Control System Exclusive message bytes.
 * @param subID The sub ID.
 * @param data Data, can be multiple bytes.
 * @param deviceID The device ID, 127 (broadcast) by default.
 * @returns The binary MIDI message data, excluding the starting `0xF0` byte.
 */
export function deviceControl(subID: number, data: number[], deviceID = 0x7f) {
    return [
        0x7f, // Universal realtime
        deviceID, // Device ID (defaults to broadcast)
        0x04, // Device Control
        subID,
        ...data,
        0xf7 // End of exclusive
    ];
}

/**
 * Gets a selected reset System Exclusive MIDI message.
 * @param ticks The tick time of the message.
 * @param system The system to reset into.
 * @returns The system exclusive MIDI message.
 */
export function reset(ticks: number, system: MIDISystem) {
    return MIDIMessage.systemExclusive(ticks, resetData(system));
}

/**
 * The data of a reset System Exclusive message.
 * @param system The system to reset into.
 * @returns The data, excluding the starting `0xF0` byte.
 */
function resetData(system: MIDISystem) {
    switch (system) {
        case "gs": {
            return gs(
                0x40, // System parameter - Address
                0x00, // Global mode parameter -  Address
                0x7f, // MODE SET - Address
                [0x00] // 00 = GS Reset - Data
            );
        }

        case "xg": {
            return xg(
                0x00, // System parameter - Address
                0x00, // Global mode parameter -  Address
                0x7e, // XG On
                [0x00] // 00 = XG System On - Data
            );
        }

        case "gm": {
            return [
                0x7e, // Universal Non-Realtime
                0x7f, // Broadcast
                0x09, // General MIDI
                0x01, // General MIDI 1 On
                0xf7 // End of exclusive
            ];
        }

        case "gm2": {
            return [
                0x7e, // Universal Non-Realtime
                0x7f, // Broadcast
                0x09, // General MIDI
                0x03, // General MIDI 2 On
                0xf7 // End of exclusive
            ];
        }
    }
}

function analyzeGM(
    syx: SysExAcceptedArray,
    port: number
): AnalyzedMessage.SysEx[] {
    if (syx.length < 4) return unrecognized(syx);
    const isRealtime = syx[0] === 0x7f;

    // MIDI Tuning Standard
    if (syx[2] === 0x08) {
        return analyzeTuning(syx, port, isRealtime) ?? unrecognized(syx);
    }

    if (
        // Device control (realtime)
        isRealtime &&
        syx[2] === 0x04
    )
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
                    syx[7] !== 0x01 // Slot Path MSB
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

                        const value = syx[10];
                        // Parameter
                        switch (syx[9]) {
                            default: {
                                return unrecognized(syx);
                            }

                            case 0x00: {
                                // Chorus type
                                // Match 8850 manual, page 231
                                // All match
                                return [
                                    {
                                        type: "GS Chorus Param",
                                        parameter: "macro",
                                        value
                                    }
                                ];
                            }
                            case 0x01: {
                                // Mod rate
                                return [
                                    {
                                        type: "GS Chorus Param",
                                        parameter: "rate",
                                        value
                                    }
                                ];
                            }
                            case 0x02: {
                                // Mod depth
                                return [
                                    {
                                        type: "GS Chorus Param",
                                        parameter: "depth",
                                        value
                                    }
                                ];
                            }
                            case 0x03: {
                                // Mod feedback
                                return [
                                    {
                                        type: "GS Chorus Param",
                                        parameter: "feedback",
                                        value
                                    }
                                ];
                            }
                            case 0x04: {
                                // Mod send to reverb
                                return [
                                    {
                                        type: "GS Chorus Param",
                                        parameter: "sendLevelToReverb",
                                        value
                                    }
                                ];
                            }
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

/**
 * Reads a part parameter found in the shared address tables.
 * Returns undefined if neither table has the address.
 * @param part The part.
 * @param controller The controller at the address.
 * @param parameter The channel MIDI parameter at the address.
 * @param value The data byte.
 */
function readPartTables(
    part: number,
    controller: MIDIController | undefined,
    parameter: PlainPartParameter | undefined,
    value: number
): AnalyzedMessage.SysEx[] | undefined {
    if (controller !== undefined)
        return [{ type: "Controller Change", part, controller, value }];
    if (parameter !== undefined)
        return [
            {
                type: "Channel MIDI Param",
                part,
                parameter,
                value
            } as AnalyzedMessage.SysEx
        ];
    return undefined;
}

/**
 * Reads an XG effect parameter by its address in the block's layout.
 * Returns undefined if the address isn't in the layout, or the message is cut off before the second data byte
 * of a parameter that takes two.
 * @param layout The block's layout.
 * @param syx The message, without F0.
 * @param a3 The third address byte.
 * @param value The first data byte.
 */
function readXGEffect<Named extends string>(
    layout: XGEffectLayout<Named>,
    syx: SysExAcceptedArray,
    a3: number,
    value: number
): { parameter: Named | "type" | number; value: number } | undefined {
    if (a3 === layout.type) {
        return hasDataBytes(syx, 6, 2, false)
            ? { parameter: "type", value: (value << 8) | syx[7] }
            : undefined;
    }
    for (const parameter in layout.named)
        if (layout.named[parameter] === a3) return { parameter, value };
    if (layout.first !== undefined) {
        const index = a3 - layout.first;
        if (index >= 0 && index < 10) return { parameter: index, value };
    }
    if (layout.wide !== undefined) {
        const offset = a3 - layout.wide;
        if (offset >= 0 && offset < 20 && offset % 2 === 0) {
            // 14-bit! Not 16-bit!
            return hasDataBytes(syx, 6, 2, false)
                ? { parameter: offset >> 1, value: (value << 7) | syx[7] }
                : undefined;
        }
    }
    const extra = a3 - layout.extra;
    return extra >= 0 && extra < 6
        ? { parameter: extra + 10, value }
        : undefined;
}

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

function analyzeXG(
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

/**
 * Reads a GS parameter that the synthesizer has no sound for (see {@link GS_IGNORED_PARAMETERS}).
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
    const parameter = findGSIgnoredParameter(syx[5], syx[6]);
    if (parameter === undefined) return undefined;
    const { kind, size } = GS_IGNORED_PARAMETERS[parameter];
    if (!hasDataBytes(syx, 7, size, true)) return undefined;
    const base = {
        type: "Ignored Param",
        system: "gs",
        parameter,
        data: Array.from(syx.slice(7, 7 + size))
    } as const;
    if (kind === "gsPart") return [{ ...base, part: channel }];
    // The port of the block, -1 for none
    const reached = gsPartAddress(syx[4], 0, port);
    return [{ ...base, devicePort: reached < 0 ? -1 : reached >> 4 }];
}

function analyzeGS(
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
            const midiNote = a3 + i;
            if (actualDrumParam === -1) {
                const noteOff = handleSingleUserDrum(
                    (a2 & 0xf0) | 7,
                    midiNote,
                    value & 1
                );
                const noteOn = handleSingleUserDrum(
                    (a2 & 0xf0) | 8,
                    midiNote,
                    (value >> 4) & 1
                );
                if (!noteOff || !noteOn) return unrecognized(syx);
                // Bit 0 is Rx NOTE OFF and bit 4 Rx NOTE ON, bit 3 is internal
                analyzed.push(noteOff, noteOn);
                continue;
            }
            const result = handleSingleUserDrum(
                (a2 & 0xf0) | actualDrumParam,
                midiNote,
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
        // 0x36 is the SC-55 reverb send to chorus, decoded and ignored by the synthesizer (see GS_IGNORED_PARAMETERS)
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
                const count = Math.max(
                    1,
                    Math.min(0x4c - a3, gsDataByteCount(syx, 7))
                );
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
    // The SC-88 and up have two User Drum Sets
    if (drumSet > 1) return undefined;
    switch (a2 & 0xf) {
        // Play Note
        case 0x1: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "pitchCoarse",
                value: data - 60
            };
        }

        // Level
        case 0x2: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "level",
                value: data
            };
        }

        // Assign group
        case 0x3: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "assignGroup",
                value: data
            };
        }

        // Pan
        case 0x4: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "pan",
                value: data
            };
        }

        // Reverb Send
        case 0x5: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "reverbSend",
                value: data
            };
        }

        // Chorus Send
        case 0x6: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "chorusSend",
                value: data
            };
        }

        // Rx. Note Off
        case 0x7: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "rxNoteOff",
                value: data === 1
            };
        }

        // Rx. Note On
        case 0x8: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "rxNoteOn",
                value: data === 1
            };
        }

        // Delay Send Level
        case 0x9: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "variationSend",
                value: data
            };
        }

        // Source Drum Set Map
        case 0xa: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "sourceDrumSet",
                value: data
            };
        }

        // Program Number
        case 0xb: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "program",
                value: data
            };
        }

        // Source Note Number
        case 0xc: {
            return {
                type: "User Drum Setup",
                midiNote: a3,
                drumSet,
                parameter: "sourceNoteNumber",
                value: data
            };
        }
    }
    return undefined;
}
