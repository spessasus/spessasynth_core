import type { DrumParameter, UserDrumSetParameter } from "../../types";
import type {
    ChannelModification,
    EditOptions,
    ModifyMIDIOptions
} from "./types";
import { drumSetupReaches } from "../state_tracker/part_rules";

/**
 * Checks if the options lock or clear a User Drum Set parameter of a note.
 * @param userDrumParams The User Drum Set options.
 * @param drumSet The User Drum Set number, 0 based.
 * @param midiNote The MIDI note number.
 * @param parameter The User Drum Set parameter.
 * @returns True if the file's message for it should be removed.
 */
export function isUserDrumLocked(
    userDrumParams: ModifyMIDIOptions["userDrumParams"],
    drumSet: number,
    midiNote: number,
    parameter: keyof UserDrumSetParameter
) {
    const params = userDrumParams?.get(drumSet);
    if (!params) return false;
    if (params === "clear") return true;
    const noteParams = params.get(midiNote);
    return noteParams === "clear" || noteParams?.[parameter] !== undefined;
}

/**
 * Checks if the options lock or clear a drum parameter of a note on this channel.
 * @param channelChanges The channel options, by channel.
 * @param channel The channel, with the port offset.
 * @param key The MIDI note number.
 * @param parameter The drum parameter.
 * @returns True if the file's message for it should be removed.
 */
export function shouldClearChannelDrum(
    channelChanges: Map<number, ChannelModification>,
    channel: number,
    key: number,
    parameter: keyof DrumParameter
) {
    const drumParams = channelChanges.get(channel)?.drumParams;
    if (drumParams === undefined) return false;
    // "clear" removes all drum edits for this channel
    if (drumParams === "clear") return true;
    const noteParams = drumParams.get(key);
    // Either "clear" or a set value removes the file's message
    return (
        noteParams !== undefined &&
        (noteParams === "clear" || noteParams[parameter] !== undefined)
    );
}

/**
 * This checks the sysEx version of drum setup, which specifies a map rather than a channel.
 * Like in the synth, it edits the key on every channel whose drum map it reaches. So it goes only when every channel
 * on the map locks or clears the parameter. Otherwise it stays for the channels that don't, and the ones that lock it
 * get their value back right after it (see `openWrittenUnits`). The walk still removes it when one of those has no
 * channel of its own (see `handleSysEx`).
 * Cleared channels play nothing and don't count. A map no channel uses keeps the message.
 * @param options The channel options and the cleared channels.
 * @param channelCount The number of channels of the file.
 * @param drumMapOf The drum map each channel uses.
 * @param drumMap The drum map the message edits.
 * @param key The MIDI note number.
 * @param parameter The drum parameter.
 * @returns True if the file's message for it should be removed.
 */
export function shouldClearMapDrum(
    options: Pick<EditOptions, "channelChanges" | "clearedChannels">,
    channelCount: number,
    drumMapOf: (channel: number) => number,
    drumMap: number,
    key: number,
    parameter: keyof DrumParameter
) {
    let reached = false;
    // The synth applies map edits to the channels of every port
    for (let channel = 0; channel < channelCount; channel++) {
        if (
            options.clearedChannels.has(channel) ||
            !drumSetupReaches(drumMapOf(channel), drumMap)
        )
            continue;
        if (
            !shouldClearChannelDrum(
                options.channelChanges,
                channel,
                key,
                parameter
            )
        )
            return false;
        reached = true;
    }
    return reached;
}
