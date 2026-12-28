import { MIDIMessage } from "../../midi_message";
import {
    type MIDIController,
    MIDIControllers,
    RegisteredParameterTypes
} from "../../enums";
import type * as AnalyzedMessage from "../analyzed_message";
import { type NRPNDrumParameter, NRPNDrumParamMap } from "../sysex_data";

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
export function check7Bit(name: string, value: number) {
    if (!Number.isSafeInteger(value) || value < 0 || value > 127) {
        throw new Error(
            `Can not encode ${name}: ${value} is outside of 0-127.`
        );
    }
    return value;
}

/**
 * Clamps and rounds a value into the range of a data field.
 * @param value The value.
 * @param max The highest value of the field.
 */
export function fitRound(value: number, max: number) {
    return Math.max(0, Math.min(max, Math.round(value)));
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
