import { MIDIControllers } from "../../enums";
import { ParameterTracker } from "../parameter_tracker";
import { defaultDrumMap } from "../state_tracker/part_rules";
import type { ChannelModification, EditContext } from "./types";

/**
 * Creates the tracked state of a channel at the start of the file.
 * @param channel The channel, with the port offset.
 * @param change The channel's options, if it is modified.
 * @returns The new channel state.
 */
export function createChannelStatus(
    channel: number,
    change: ChannelModification | undefined
) {
    return {
        channel,
        isFirstNoteOn: true,
        // The options delete program changes, drum map messages or bank selects of this part
        followsDrumMap:
            change !== undefined &&
            (change.patch !== undefined ||
                change.midiParams?.drumMap !== undefined ||
                change.controllers?.get(MIDIControllers.bankSelect) !==
                    undefined),
        outputDrumMap: undefined,
        outputBankMSB: undefined,
        param: new ParameterTracker(channel),
        clearedParams: {
            selection: clearedSelection(),
            data: true
        },
        selectionModified: unmodifiedSelection(),
        outputRegistered: true,
        relativeKeyShift: change?.keyShift ?? 0,
        relativeFineTune: change?.fineTune ?? 0,
        currentFineTune: 0,
        currentKeyShift: 0,
        noteShifts: new Int16Array(128),
        pendingParam: undefined
    };
}

/**
 * The drum map a part has in the edited file.
 * The source tracker has it, except for a part whose drum map the editor follows itself
 * (see `followsDrumMap` in the channel state).
 * @param ctx The edit context.
 * @param part The part, with the port offset.
 */
export function partDrumMap(ctx: EditContext, part: number) {
    const status = ctx.channels[part];
    return status.followsDrumMap
        ? (status.outputDrumMap ?? defaultDrumMap(ctx.system, part))
        : ctx.source.parts[part].drumMap;
}

/**
 * The N/RPN selection after a reset or Reset All Controllers: null, so there is nothing to delete.
 * @returns Every selection controller flagged as cleared.
 */
export function clearedSelection() {
    return {
        [MIDIControllers.registeredParameterMSB]: true,
        [MIDIControllers.registeredParameterLSB]: true,
        [MIDIControllers.nonRegisteredParameterMSB]: true,
        [MIDIControllers.nonRegisteredParameterLSB]: true
    };
}

/**
 * The output's N/RPN selection matches the file's, like after a reset (both are null).
 * @returns Every selection controller flagged as not modified.
 */
export function unmodifiedSelection() {
    return {
        [MIDIControllers.registeredParameterMSB]: false,
        [MIDIControllers.registeredParameterLSB]: false,
        [MIDIControllers.nonRegisteredParameterMSB]: false,
        [MIDIControllers.nonRegisteredParameterLSB]: false
    };
}
