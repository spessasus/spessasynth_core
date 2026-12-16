import { MIDIControllers } from "../../enums";
import { defaultDrumMap } from "../state_tracker/part_rules";
import type { MIDIMessage } from "../../midi_message";
import type { ParameterCC } from "../state_tracker/controller_rules";
import type { ChannelModification, ChannelStatus, EditContext } from "./types";
import { outputSystem } from "./edit_rules";
import { fineTuneOf } from "./lock_units";

/**
 * Creates the edit state of a part at the start of the file.
 * @param change The part's options, if it is modified.
 * @returns The new state.
 */
export function createChannelStatus(change: ChannelModification | undefined) {
    return {
        isFirstNoteOn: true,
        openUnits: new Map(),
        fileFineTune: 0,
        fineTuneWritten: false,
        semitonesWarned: false,
        // The options delete program changes, drum map messages or bank selects of this part
        followsDrumMap:
            change !== undefined &&
            (change.patch !== undefined ||
                change.midiParams?.drumMap !== undefined ||
                change.controllers?.get(MIDIControllers.bankSelect) !==
                    undefined),
        outputDrumMap: undefined,
        outputBankMSB: undefined,
        noteShifts: new Int16Array(128)
    };
}

/**
 * The key shift of a part's next note on in semitones: the relative key shift,
 * plus the whole semitones of the fine tune the part gets (see fineTuneOf).
 * The semitones count only once the fine tune unit went in, not while it waits for a place since the first note.
 * @param change The part's options.
 * @param status The part's edit state.
 */
export function noteKeyShift(
    change: ChannelModification,
    status: ChannelStatus
) {
    const tune = fineTuneOf(change, status.fileFineTune);
    return (
        (change.keyShift ?? 0) +
        (tune === undefined || !status.fineTuneWritten
            ? 0
            : Math.trunc(tune / 100))
    );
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
