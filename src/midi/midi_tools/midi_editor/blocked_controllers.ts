import { type MIDIController, MIDIControllers } from "../../enums";
import type { ChannelModification, ClearableParameter } from "./types";

const PARAMETER =
    "set the parameter it writes through midiParams, fineTune, keyShift or the other options of the channel";
const MODE = "it is a channel mode message and not a controller";

/**
 * The controllers the editor can't lock or clear, with their name and what to use instead.
 * They write parameters or are channel mode messages, so the editor's own writes would clash with them.
 */
export const BLOCKED_CONTROLLERS = new Map<
    MIDIController,
    { name: string; advice: string }
>([
    [
        MIDIControllers.dataEntryMSB,
        { name: "data entry MSB", advice: PARAMETER }
    ],
    [
        MIDIControllers.dataEntryLSB,
        { name: "data entry LSB", advice: PARAMETER }
    ],
    [
        MIDIControllers.dataIncrement,
        { name: "data increment", advice: PARAMETER }
    ],
    [
        MIDIControllers.dataDecrement,
        { name: "data decrement", advice: PARAMETER }
    ],
    [
        MIDIControllers.nonRegisteredParameterLSB,
        { name: "NRPN LSB", advice: PARAMETER }
    ],
    [
        MIDIControllers.nonRegisteredParameterMSB,
        { name: "NRPN MSB", advice: PARAMETER }
    ],
    [
        MIDIControllers.registeredParameterLSB,
        { name: "RPN LSB", advice: PARAMETER }
    ],
    [
        MIDIControllers.registeredParameterMSB,
        { name: "RPN MSB", advice: PARAMETER }
    ],
    [MIDIControllers.allSoundOff, { name: "all sound off", advice: MODE }],
    [
        MIDIControllers.resetAllControllers,
        { name: "reset all controllers", advice: MODE }
    ],
    [
        MIDIControllers.localControlOnOff,
        { name: "local control", advice: MODE }
    ],
    [MIDIControllers.allNotesOff, { name: "all notes off", advice: MODE }],
    [MIDIControllers.omniModeOff, { name: "omni mode off", advice: MODE }],
    [MIDIControllers.omniModeOn, { name: "omni mode on", advice: MODE }],
    [
        MIDIControllers.monoModeOn,
        { name: "mono on", advice: "use midiParams.polyMode" }
    ],
    [
        MIDIControllers.polyModeOn,
        { name: "poly on", advice: "use midiParams.polyMode" }
    ]
]);

/**
 * Throws if a channel's controllers option locks or clears a blocked controller.
 * @param channels The channel changes of the edit.
 * @throws Error naming the controller and what to use instead.
 */
export function checkBlockedControllers(
    channels: Map<number, ClearableParameter<ChannelModification>>
) {
    for (const change of channels.values()) {
        if (change === "clear" || !change.controllers) continue;
        for (const cc of change.controllers.keys()) {
            const blocked = BLOCKED_CONTROLLERS.get(cc);
            if (blocked === undefined) continue;
            throw new Error(
                `Controller ${cc} (${blocked.name}) can't be locked or cleared, ${blocked.advice} instead.`
            );
        }
    }
}
