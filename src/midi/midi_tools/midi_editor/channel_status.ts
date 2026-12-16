import { MIDIControllers } from "../../enums";
import { defaultDrumMap } from "../state_tracker/part_rules";
import type { MIDIMessage } from "../../midi_message";
import type { ParameterCC } from "../state_tracker/controller_rules";
import type { ChannelModification, EditContext } from "./types";
import { outputSystem } from "./edit_rules";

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
        relativeKeyShift: change?.keyShift ?? 0,
        relativeFineTune: change?.fineTune ?? 0,
        currentFineTune: 0,
        currentKeyShift: 0,
        noteShifts: new Int16Array(128)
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
        ? (status.outputDrumMap ?? defaultDrumMap(outputSystem(ctx), part))
        : ctx.source.parts[part].drumMap;
}

/**
 * The N/RPN selection after a reset or Reset All Controllers: null, so there is nothing to delete.
 * The scan tracks the selection events no data entry has read yet with it, per controller.
 * Some MIDIs send param MSB once and then set via LSB only, like:
 * MSB,
 * LSB,
 * Data,
 * LSB,
 * Data,
 * And even though it violates MIDI 1.0, it works...
 * So a selection is only deleted with the first data entry that reads it (see `EditScan.deletedSelections`),
 * later data entries don't read it again.
 * RPN and NRPN selections are separate, the synth remembers all 4 (MSB and LSB for both).
 * @returns No unread selection event for any controller.
 */
export function nullSelection(): Record<ParameterCC, MIDIMessage | undefined> {
    return {
        [MIDIControllers.registeredParameterMSB]: undefined,
        [MIDIControllers.registeredParameterLSB]: undefined,
        [MIDIControllers.nonRegisteredParameterMSB]: undefined,
        [MIDIControllers.nonRegisteredParameterLSB]: undefined
    };
}
