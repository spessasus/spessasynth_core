import { MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import type { EditContext } from "./types";
import { applyProgramChange, resetBankMSB } from "../state_tracker/part_rules";
import { partDrumMap } from "./channel_status";
import { outputSystem } from "./edit_rules";
import { unitsOf } from "./lock_units";
import { tryUnit } from "./write_for_part";

/**
 * Writes every lock unit of a part right before its first note on after a reset, in the order of unitsOf:
 * the patch, the controllers, the MIDI parameters, the fine tune, the drum setup, then the receive channel.
 * Only these tries may use a channel the part shares (see tryUnit).
 * The units that can't be placed stay open (see `ChannelStatus.openUnits`).
 * @param ctx The edit context.
 * @param part The part.
 */
export function firstNoteOn(ctx: EditContext, part: number) {
    const status = ctx.channels[part];
    const locks = ctx.locks;
    // The first note writes all of them, the open ones included
    status.openUnits.clear();
    locks.openParts.delete(part);
    status.fineTuneWritten = false;
    for (const unit of unitsOf(ctx.options, part))
        tryUnit(ctx, part, unit, "first note");
    // The file's fine tune before the first note was left to the fine tune unit (see retune).
    // While a relative one waits for a place, the file's tune goes back on the note's channel as it was.
    // It restores the channel messages retune deleted, so it is the channel's last value and not the part's
    const absolute = ctx.options.channelChanges.get(part)?.midiParams?.fineTune;
    if (
        !status.openUnits.has("fineTune") ||
        typeof absolute === "number" ||
        status.fileFineTune === 0
    )
        return;
    const messages = MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            channel: part % 16,
            parameter: "fineTune",
            value: status.fileFineTune
        },
        { ticks: ctx.cursor.ticks, preferredSystem: outputSystem(ctx) }
    );
    ctx.cursor.markFor(part, "fineTune", messages);
    ctx.cursor.insertBefore(...messages);
}

/**
 * Follows a program change of the file that the editor keeps, for a part whose drum map the editor follows
 * (see `followsDrumMap` in the channel state). The source tracker follows the other parts by itself.
 * The program change can switch the XG drum setup (see applyProgramChange), with the bank the edited file has.
 * @param ctx The edit context.
 * @param channel The part of the program change, with the port offset.
 * @param program The program number.
 */
export function followProgramChange(
    ctx: EditContext,
    channel: number,
    program: number
) {
    const channelStatus = ctx.channels[channel];
    if (!channelStatus.followsDrumMap) return;
    const channelChange = ctx.options.channelChanges.get(channel);
    // The bank the edited file has. The options don't set the patch here, that would delete the program change.
    // Without a locked or cleared bank select, the file's bank selects stay and the controller table has the last one.
    // The tracked patch could also have the bank of a drum map message the editor deleted (the options set the drum map)
    const bankMSB =
        channelChange?.controllers?.get(MIDIControllers.bankSelect) ===
        undefined
            ? ctx.source.parts[channel].controllers[
                  MIDIControllers.bankSelect
              ] >> 7
            : (channelStatus.outputBankMSB ?? resetBankMSB(outputSystem(ctx)));
    const current = partDrumMap(ctx, channel);
    const map = applyProgramChange(
        {
            bankMSB,
            bankLSB: 0,
            program,
            // XG chooses drums by the bank alone, a tracked XG part never has the GS drum flag
            isGMGSDrum: false
        },
        outputSystem(ctx),
        channel,
        current,
        program
    );
    // A locked drum map is written again right after it (see openWrittenUnits), which tracks it again
    channelStatus.outputDrumMap = map;
}
