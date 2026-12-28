import { MIDIMessage } from "../../midi_message";
import type { MIDIEncodeOptions } from "../../types";
import type * as AnalyzedMessage from "../analyzed_message";
import { fillWithDefaults } from "../../../utils/fill_with_defaults";
import { encodeChannelMessage } from "./encode_channel_message";
import { encodeSysEx } from "./encode_sysex";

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
