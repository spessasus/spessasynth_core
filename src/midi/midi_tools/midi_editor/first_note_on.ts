import { MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import type { EditContext } from "./types";
import { applyProgramChange, resetBankMSB } from "../state_tracker/part_rules";
import { fileFineTune, partDrumMap } from "./part_status";
import { outputSystem } from "./edit_rules";
import { unitsOf } from "./lock_units";
import { tryUnit } from "./write_for_part";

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
    const locks = ctx.locks;
    // The first note writes all of them, the open ones included.
    // The receive channel lock only when it is still open, it may have gone in since the last reset already
    const rxOpen = status.openUnits.has("rx");
    status.openUnits.clear();
    locks.openParts.delete(part);
    status.fineTuneWritten = false;
    for (const unit of unitsOf(ctx.options, part))
        if (unit !== "rx" || rxOpen) tryUnit(ctx, part, unit, "first note");
    // The file's fine tune before the first note was left to the fine tune unit (see retune).
    // While a relative one waits for a place, the file's tune goes back on the note's channel as it was
    const change = ctx.options.channelChanges.get(part);
    const absolute = change?.midiParams?.fineTune;
    const fileTune = fileFineTune(ctx, part);
    if (
        !status.openUnits.has("fineTune") ||
        (change?.fineTune ?? 0) === 0 ||
        typeof absolute === "number" ||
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

/**
 * Follows a program change of the file that the editor keeps, for a part whose drum map the editor follows
 * (see `followsDrumMap` in the part state). The source tracker follows the other parts by itself.
 * The program change can switch the XG drum setup (see applyProgramChange), with the bank the edited file has.
 * @param ctx The edit context.
 * @param part The part the program change reaches.
 * @param program The program number.
 */
export function followProgramChange(
    ctx: EditContext,
    part: number,
    program: number
) {
    const status = ctx.parts[part];
    if (!status.followsDrumMap) return;
    const channelChange = ctx.options.channelChanges.get(part);
    // The bank the edited file has. The options don't set the patch here, that would delete the program change.
    // Without a locked or cleared bank select, the file's bank selects stay and the controller table has the last one.
    // The tracked patch could also have the bank of a drum map message the editor deleted (the options set the drum map)
    const bankMSB =
        channelChange?.controllers?.get(MIDIControllers.bankSelect) ===
        undefined
            ? ctx.source.parts[part].controllers[MIDIControllers.bankSelect] >>
              7
            : (status.outputBankMSB ?? resetBankMSB(outputSystem(ctx)));
    const current = partDrumMap(ctx, part);
    const map = applyProgramChange(
        {
            bankMSB,
            bankLSB: 0,
            program,
            // XG chooses drums by the bank alone, a tracked XG part never has the GS drum flag
            isGMGSDrum: false
        },
        outputSystem(ctx),
        part,
        current,
        program
    );
    // A locked drum map is written again right after it (see openWrittenUnits), which tracks it again
    status.outputDrumMap = map;
}
