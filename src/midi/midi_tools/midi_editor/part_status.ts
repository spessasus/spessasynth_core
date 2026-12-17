import { MIDIControllers } from "../../enums";
import { defaultDrumMap } from "../state_tracker/part_rules";
import type { MIDIMessage } from "../../midi_message";
import type { ParameterCC } from "../state_tracker/controller_rules";
import type { ChannelModification, EditContext, PartStatus } from "./types";
import { outputSystem, parameterMeaning } from "./edit_rules";
import { SpessaLog } from "../../../utils/loggin";
import { fineTuneOf } from "./lock_units";

/**
 * Creates the edit state of a part at the start of the file.
 * @param change The part's options, if it is modified.
 * @returns The new state.
 */
export function createPartStatus(
    change: ChannelModification | undefined
): PartStatus {
    return {
        isFirstNoteOn: true,
        openUnits: new Map(),
        fineTuneWritten: false,
        // The options delete program changes, drum map messages or bank selects of this part
        followsDrumMap:
            change !== undefined &&
            (change.patch !== undefined ||
                change.midiParams?.drumMap !== undefined ||
                change.controllers?.get(MIDIControllers.bankSelect) !==
                    undefined),
        outputDrumMap: undefined,
        outputBankMSB: undefined
    };
}

/**
 * The key shift of a part's next note on in semitones: the relative key shift,
 * plus the whole semitones of the fine tune the part gets (see fineTuneOf).
 * The semitones count only once the fine tune unit went in, not while it waits for a place since the first note.
 * @param ctx The edit context.
 * @param part The part, -1 for none (no shift).
 */
export function noteShiftOf(ctx: EditContext, part: number) {
    const change = ctx.options.channelChanges.get(part);
    if (!change) return 0;
    const tune = fineTuneOf(change, fileFineTune(ctx, part));
    return (
        (change.keyShift ?? 0) +
        (tune === undefined || !ctx.parts[part].fineTuneWritten
            ? 0
            : Math.trunc(tune / 100))
    );
}

/**
 * The file's current fine tune of a part in cents, which its relative fine tune is added to:
 * the source tracker's, or the complete value while the current event is the first half of a fine tune whose
 * second half follows (see `EditScan.completedHalves`), since the tracker has only that half.
 * 0 when the options clear the part's fine tune, the edit deletes the file's fine tunes then.
 * @param ctx The edit context.
 * @param part The part.
 */
export function fileFineTune(ctx: EditContext, part: number) {
    if (ctx.options.channelChanges.get(part)?.midiParams?.fineTune === "clear")
        return 0;
    const tracked = ctx.source.parts[part];
    const e = ctx.cursor.fileEvent;
    const half = e && ctx.scan.completedHalves.get(e);
    if (half === undefined) return tracked.fineTune;
    // Only the parts that read the half as a fine tune
    const data = parameterMeaning(tracked);
    return ctx.source.receiversOf(half.channel).includes(part) &&
        data.type === "Channel MIDI Param" &&
        data.parameter === "fineTune"
        ? half.value
        : tracked.fineTune;
}

/**
 * Logs a warning once per edit.
 * @param ctx The edit context.
 * @param key What the warning is about, the same key warns once.
 * @param message The warning.
 */
export function warnOnce(ctx: EditContext, key: string, message: string) {
    if (ctx.warnings.has(key)) return;
    ctx.warnings.add(key);
    SpessaLog.warn(message);
}

/**
 * The drum map a part has in the edited file.
 * The source tracker has it, except for a part whose drum map the editor follows itself
 * (see `followsDrumMap` in the channel state).
 * @param ctx The edit context.
 * @param part The part, with the port offset.
 */
export function partDrumMap(ctx: EditContext, part: number) {
    const status = ctx.parts[part];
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
