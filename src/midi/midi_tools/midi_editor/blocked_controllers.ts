import { type MIDIController, MIDIControllers } from "../../enums";
import type { ChannelModification, ClearableParameter } from "./types";

const PARAMETER =
    "set the parameter it writes through midiParams, fineTune, keyShift or the other options of the channel";
const MODE = "it is a channel mode message and not a controller";

const BLOCKED = {
    dataEntryMSB: { name: "data entry MSB", advice: PARAMETER },
    dataEntryLSB: { name: "data entry LSB", advice: PARAMETER },
    dataIncrement: { name: "data increment", advice: PARAMETER },
    dataDecrement: { name: "data decrement", advice: PARAMETER },
    nonRegisteredParameterLSB: { name: "NRPN LSB", advice: PARAMETER },
    nonRegisteredParameterMSB: { name: "NRPN MSB", advice: PARAMETER },
    registeredParameterLSB: { name: "RPN LSB", advice: PARAMETER },
    registeredParameterMSB: { name: "RPN MSB", advice: PARAMETER },
    allSoundOff: { name: "all sound off", advice: MODE },
    resetAllControllers: { name: "reset all controllers", advice: MODE },
    localControlOnOff: { name: "local control", advice: MODE },
    allNotesOff: { name: "all notes off", advice: MODE },
    omniModeOff: { name: "omni mode off", advice: MODE },
    omniModeOn: { name: "omni mode on", advice: MODE },
    monoModeOn: { name: "mono on", advice: "use midiParams.polyMode" },
    polyModeOn: { name: "poly on", advice: "use midiParams.polyMode" }
} satisfies Partial<
    Record<keyof typeof MIDIControllers, { name: string; advice: string }>
>;

/**
 * A controller that {@link BasicMIDI.modify} can lock or clear: every one except those that write parameters
 * (data entry, data increment and decrement, NRPN and RPN select) and the channel mode messages.
 *
 * @group MIDI.Editing
 */
export type LockableController = Exclude<
    MIDIController,
    (typeof MIDIControllers)[keyof typeof BLOCKED]
>;

/**
 * The controllers the editor can't lock or clear, with their name and what to use instead.
 * They write parameters or are channel mode messages, so the editor's own writes would clash with them.
 */
export const BLOCKED_CONTROLLERS = new Map<
    MIDIController,
    { name: string; advice: string }
>(
    Object.entries(BLOCKED).map(([name, blocked]) => [
        MIDIControllers[name as keyof typeof BLOCKED],
        blocked
    ])
);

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
