import * as MIDIUtils from "../midi_utils";
import type { EditContext } from "./types";
import { fileFineTune } from "./part_status";
import { outputSystem } from "./edit_rules";
import { unitsOf } from "./lock_units";
import { tryUnit, writeProgramAgain } from "./write_for_part";

/**
 * Writes every lock unit of a part right before its first note on after a reset, in the order of unitsOf:
 * the patch, the controllers, the MIDI parameters, the fine tune, the key shift, the drum setup, then the receive channel
 * (unless it went in before, see openRxUnits).
 * Only these tries may use a channel the part shares (see tryUnit).
 * The units that can't be placed stay open (see `PartStatus.openUnits`).
 * @param ctx The edit context.
 * @param part The part.
 */
export function firstNoteOn(ctx: EditContext, part: number) {
    const status = ctx.parts[part];
    // The first note writes all of them, the open ones included.
    // The receive channel lock only when it is still open, it may have gone in since the last reset already
    const rxOpen = status.openUnits.has("rx");
    status.openUnits.clear();
    ctx.locks.openParts.delete(part);
    status.fineTuneWritten = false;
    // Before the other units, a program change resets the drum values
    if (status.needsLockedBank) writeProgramAgain(ctx, part, "before");
    for (const unit of unitsOf(ctx.options, part))
        if (unit !== "rx" || rxOpen) tryUnit(ctx, part, unit, "first note");
    // The file's fine tune before the first note was left to the fine tune unit (see retune).
    // While a relative one waits for a place, the file's tune goes back on the note's channel as it was
    const change = ctx.options.channelChanges.get(part);
    const fileTune = fileFineTune(ctx, part);
    if (
        !status.openUnits.has("fineTune") ||
        (change?.fineTune ?? 0) === 0 ||
        change?.midiParams?.fineTune !== undefined ||
        fileTune === 0
    )
        return;
    const messages = MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            channel: ctx.cursor.event.statusByte & 0xf,
            parameter: "fineTune",
            value: fileTune
        },
        { ticks: ctx.cursor.ticks, preferredSystem: outputSystem(ctx) }
    );
    ctx.cursor.markFor(part, "fineTune", messages);
    ctx.cursor.insertBefore(...messages);
}
