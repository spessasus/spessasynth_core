import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { MIDIMessage } from "../../midi_message";
import { type MIDIController, MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import { RP_15_RESET_CC_NUMS } from "../state_tracker/controller_rules";
import type { EditContext } from "./types";
import {
    type ChannelParamChange,
    channelPart,
    deletesController,
    type EventDecision,
    outputSystem,
    parameterMeaning
} from "./edit_rules";

/**
 * Follows a channel MIDI parameter change that the edit keeps, from an RPN or a SysEx:
 * the drum map of a part the editor follows it for.
 * @param ctx The edit context.
 * @param channel The channel, with the port offset.
 * @param parameter The parameter.
 */
export function followChannelParam(
    ctx: EditContext,
    channel: number,
    parameter: ChannelParamChange["parameter"]
) {
    const channelStatus = ctx.channels[channel];
    // The message stays, and the source tracker has applied it already.
    // A part mode sets the drum map whatever it was before, or the part refuses it, the same way in the edited file.
    // The bank it leaves may differ from the edited file's, but whether it selects a drum kit is the same
    if (parameter !== "drumMap" || !channelStatus.followsDrumMap) return;
    const part = ctx.source.parts[channel];
    channelStatus.outputDrumMap = part.drumMap;
    channelStatus.outputBankMSB = part.patch.bankMSB;
}

/**
 * Writes a file's fine tune again with the relative fine tune added, from an RPN or a SysEx (the current event).
 * Before the part's first note nothing is written, the first note writes the tune.
 * A data entry's two halves are joined (see the scan): the first half is written with the complete value
 * and the second one is deleted.
 * @param ctx The edit context.
 * @param channel The channel, with the port offset.
 * @param value The file's fine tune in cents.
 * @returns The messages that replace the file's fine tune.
 */
export function retune(ctx: EditContext, channel: number, value: number) {
    const channelStatus = ctx.channels[channel];
    const e = ctx.cursor.event;
    channelStatus.currentFineTune = ctx.scan.completedHalves.get(e) ?? value;
    const tune = channelStatus.relativeFineTune + channelStatus.currentFineTune;
    channelStatus.currentKeyShift = Math.trunc(tune / 100);
    const fineTune = tune % 100;

    SpessaLog.info(
        `%cFine tuning already present on ${channel}%c (${channelStatus.currentFineTune})%c, ` +
            `new relative tune: %c${tune}%c cents. Key shift: %c${channelStatus.currentKeyShift}%c semitones. ` +
            `Actual RPN value to set: %c${fineTune} cents.`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info,
        ConsoleColors.value,
        ConsoleColors.info,
        ConsoleColors.value,
        ConsoleColors.info,
        ConsoleColors.value
    );

    // And update this tuning: the file's change is removed, the corrected one is written instead.
    // Don't update tuning if no notes have played.
    if (channelStatus.isFirstNoteOn) {
        return [];
    }
    if (ctx.scan.secondHalves.has(e)) {
        SpessaLog.info(
            `%cSecond RPN data byte on ${channel}%c, the inserted parameter already has it.`,
            ConsoleColors.info,
            ConsoleColors.recognized
        );
        return [];
    }
    return MIDIUtils.fromAnalyzedMessage(
        {
            type: "Channel MIDI Param",
            channel: channel % 16,
            parameter: "fineTune",
            value: fineTune
        },
        { ticks: e.ticks, preferredSystem: outputSystem(ctx) }
    );
}

/**
 * Handles a controller change of the file that the edit doesn't simply delete, after the source tracker got it.
 * Tracks the RPN/NRPN selection and data entry
 * (a deleted data entry also deletes the selection it read first, see the scan) and handles Reset All Controllers.
 * @param ctx The edit context.
 * @param e The controller change.
 * @param channel The channel, with the port offset.
 * @param decision What the edit does with it, anything but `delete` (see decideEvent).
 */
export function handleControllerChange(
    ctx: EditContext,
    e: MIDIMessage,
    channel: number,
    decision: EventDecision
) {
    const ccNum = e.data[0] as MIDIController;
    const channelStatus = ctx.channels[channel];
    switch (ccNum) {
        case MIDIControllers.registeredParameterLSB:
        case MIDIControllers.registeredParameterMSB:
        case MIDIControllers.nonRegisteredParameterMSB:
        case MIDIControllers.nonRegisteredParameterLSB: {
            // The first data entry that reads it is deleted. The output tracker never gets it,
            // So a later kept data entry sees a different selection there and writes the file's again
            if (ctx.scan.deletedSelections.has(e)) {
                SpessaLog.info(
                    `%cClearing Non/Registered Parameter on %c${channelStatus.channel}%c. (Param ${ccNum})`,
                    ConsoleColors.info,
                    ConsoleColors.recognized,
                    ConsoleColors.info
                );
                ctx.cursor.deleteCurrent();
            }
            return;
        }

        case MIDIControllers.dataEntryMSB:
        case MIDIControllers.dataEntryLSB: {
            handleDataEntry(ctx, e, channel, decision);
            return;
        }

        case MIDIControllers.resetAllControllers: {
            handleResetAllControllers(ctx, channel);
            return;
        }
    }
}

/**
 * Handles a data entry of the file (CC 6 or 38).
 * @param ctx The edit context.
 * @param e The data entry.
 * @param channel The channel, with the port offset.
 * @param decision What the edit does with it.
 */
function handleDataEntry(
    ctx: EditContext,
    e: MIDIMessage,
    channel: number,
    decision: EventDecision
) {
    const channelStatus = ctx.channels[channel];
    const part = channelPart(ctx.source, channel);
    if (decision.kind !== "keep") {
        // The selection this data entry read first is deleted by the walk when it got there (see the scan).
        // A later kept data entry may still rely on it, it finds the output without it
        SpessaLog.info(
            `%cClearing Non/Registered Parameter on %c${channelStatus.channel}%c. (Current data entry)`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info
        );
        const replacement =
            decision.kind === "retune"
                ? retune(ctx, channel, decision.value)
                : [];
        // Removed first, so the selection the replacement selects is tracked after the removal
        ctx.cursor.deleteCurrent();
        ctx.cursor.insertBefore(...replacement);
        return;
    }
    const data = parameterMeaning(part, channel);
    if (data.type === "Channel MIDI Param")
        followChannelParam(ctx, channel, data.parameter);

    // This entry is kept, but the output's selection may differ from the file's.
    // Re-insert the file's selection right before it, if so:
    // - Deleted with an earlier cleared data entry, like:
    //   MSB, LSB 1, Data (cleared, deletes MSB and LSB 1),
    //   LSB 2, Data (kept, needs the MSB back)
    // - Changed by the editor's inserted parameters, like:
    //   NRPN MSB, LSB, Data, (inserted RPN on first note on), Data (needs the NRPN back)
    // After that, the output has the same selection, so following data entries don't need it again.
    // Testcase: midi_editor_nrpn_test.ts (Case: shared NRPN MSB, cleared then kept)
    // The part that reads the data entry in the file (the one above) must have the same selection in the part that
    // Reads it in the output, which follows the Rx the edited file has. When no part receives the channel in one of
    // The two, nothing reads it there and it needs no selection.
    // A few cases stay wrong until the editor works per part, one message on the channel can't fix them.
    // Layered parts that need different selections get the file reader's selection.
    // A part an Rx lock moves onto the channel keeps the selection of its old channel until the lock is written.
    // The lock goes in at the part's first note.
    // A part whose Rx the options lock or clear stays on the channel while the file moves another part onto it.
    // The output reader then gets the file reader's selection.
    if (
        ctx.source.receiversOf(channel).length === 0 ||
        ctx.output.receiversOf(channel).length === 0
    )
        return;
    const inOutput = channelPart(ctx.output, channel);
    const inFile = part;
    const [msbCC, lsbCC] = inFile.isRegistered
        ? ([
              MIDIControllers.registeredParameterMSB,
              MIDIControllers.registeredParameterLSB
          ] as const)
        : ([
              MIDIControllers.nonRegisteredParameterMSB,
              MIDIControllers.nonRegisteredParameterLSB
          ] as const);
    // A mode switch restores both, as a device may not remember the other mode's selection.
    // A controller the options lock or clear is never written back, the file's value is deleted on purpose
    const channelChange = ctx.options.channelChanges.get(channel);
    const modeSwitch = inOutput.isRegistered !== inFile.isRegistered;
    const restore = [msbCC, lsbCC].filter(
        (cc) =>
            !deletesController(channelChange, cc) &&
            (modeSwitch || inOutput.controllers[cc] !== inFile.controllers[cc])
    );
    if (restore.length === 0) return;

    const midiChannel = e.statusByte & 0xf;
    for (const cc of restore) {
        ctx.cursor.insertBefore(
            MIDIMessage.controllerChange(
                e.ticks,
                midiChannel,
                cc,
                inFile.controllers[cc] >> 7
            )
        );
    }
    // A selection resets the data MSB, so the LSB would apply to a zeroed MSB
    const dataMSB = inFile.controllers[MIDIControllers.dataEntryMSB] >> 7;
    if (e.data[0] === MIDIControllers.dataEntryLSB && dataMSB !== 0) {
        ctx.cursor.insertBefore(
            MIDIMessage.controllerChange(
                e.ticks,
                midiChannel,
                MIDIControllers.dataEntryMSB,
                dataMSB
            )
        );
    }
    SpessaLog.info(
        `%cRestoring Non/Registered Parameter selection on %c${channelStatus.channel}%c. (Used by a kept data entry)`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info
    );
}

/**
 * https://amei.or.jp/midistandardcommittee/Recommended_Practice/e/rp15.pdf
 * Reset controllers according to RP-15 Recommended Practice.
 *
 * From the PDF:
 * Upon receipt of Reset All Controllers message (Controller #121) the following actions are taken
 *  for the specified MIDI channel:
 *  Set Expression (#11) to 127.
 *  Set Modulation (#1) to 0.
 *  Set Pedals (#64, #65, #66, #67) to 0.
 *  Set Registered and Non-registered parameter number LSB and MSB
 *  (#98-#101) to null value (127)
 *  Set pitch bender to center (64/0)
 *  Reset channel pressure to 0
 *  Reset polyphonic pressure for all notes to 0.
 *  Do NOT reset Bank Select (#0/#32)
 *  Do NOT reset Volume (#7)
 *  Do NOT reset Pan (#10)
 *  Do NOT reset Program Change.
 *  Do NOT reset Effect Controllers (#91-#95)
 *  Do NOT reset Sound Controllers
 *  (#70-#79)
 *  Do NOT reset other channel mode messages (#120-#127).
 *  Do NOT reset registered or non-registered parameters.
 *  Any other controllers that a device can respond to should be set to 0, or the behavior should
 *  be specified and/or documented. If the manufacturer does not want the Reset All Controllers
 *  message to affect a particular controller, that is also permissible, as long as the behavior is
 *  documented.
 *
 *  Note:
 *  GS/XG only reset the specified CCs above.
 * @param ctx The edit context.
 * @param channel The channel, with the port offset.
 */
export function handleResetAllControllers(ctx: EditContext, channel: number) {
    // Add after this event, on the same tick.
    const ticks = ctx.cursor.event.ticks;
    const channelChange = ctx.options.channelChanges.get(channel);
    if (!channelChange) return;

    // Restore MIDI parameters
    if (
        channelChange.midiParams?.pitchWheel !== undefined &&
        channelChange.midiParams?.pitchWheel !== "clear"
    ) {
        ctx.cursor.insertAfter(
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    channel: channel % 16,
                    parameter: "pitchWheel",
                    value: channelChange.midiParams.pitchWheel
                },
                { ticks, preferredSystem: outputSystem(ctx) }
            )
        );
    }
    if (
        channelChange.midiParams?.pressure !== undefined &&
        channelChange.midiParams?.pressure !== "clear"
    ) {
        ctx.cursor.insertAfter(
            ...MIDIUtils.fromAnalyzedMessage(
                {
                    type: "Channel MIDI Param",
                    channel: channel % 16,
                    parameter: "pressure",
                    value: channelChange.midiParams.pressure
                },
                { ticks, preferredSystem: outputSystem(ctx) }
            )
        );
    }
    for (const cc of RP_15_RESET_CC_NUMS) {
        const value = channelChange.controllers?.get(cc);
        if (value !== undefined && value !== "clear") {
            ctx.cursor.insertAfter(
                MIDIMessage.controllerChange(ticks, channel, cc, value)
            );
        }
    }
}
