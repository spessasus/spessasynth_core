import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { MIDIMessage } from "../../midi_message";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../../enums";
import * as MIDIUtils from "../midi_utils";
import {
    type ParameterCC,
    RP_15_RESET_CC_NUMS
} from "../state_tracker/controller_rules";
import type { MIDIStateTracker } from "../state_tracker/midi_state_tracker";
import type { ChannelStatus, EditContext } from "./types";
import { nullSelection, unmodifiedSelection } from "./channel_status";
import {
    type ChannelParamChange,
    channelPart,
    type EventDecision,
    parameterMeaning,
    readSelection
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
        { ticks: e.ticks, preferredSystem: ctx.system }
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
            channelStatus.unreadSelection[ccNum] = e;
            // The output has the file's selection again
            channelStatus.selectionModified[ccNum] = false;
            channelStatus.outputRegistered =
                ccNum === MIDIControllers.registeredParameterMSB ||
                ccNum === MIDIControllers.registeredParameterLSB;
            // The first data entry that reads it is deleted. The flags above stay set like it was in the output
            // Until then, so the data entry marks it as modified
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
            // RP-15: the selection is set to null, both in the file and the output.
            channelStatus.unreadSelection = nullSelection();
            channelStatus.selectionModified = unmodifiedSelection();
            channelStatus.outputRegistered = channelPart(
                ctx.source,
                channel
            ).isRegistered;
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
    const read = readSelection(
        channelStatus.unreadSelection,
        part.isRegistered
    );
    if (decision.kind !== "keep") {
        // The output no longer has the selection this data entry read first (the walk deleted it when it got there),
        // But a later kept data entry may still rely on it
        for (const selection of read)
            channelStatus.selectionModified[selection.data[0] as ParameterCC] =
                true;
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
    // After that, the selection is unchanged, so following data entries don't need it again.
    // Testcase: midi_editor_nrpn_test.ts (Case: shared NRPN MSB, cleared then kept)
    const [msbCC, lsbCC] = part.isRegistered
        ? ([
              MIDIControllers.registeredParameterMSB,
              MIDIControllers.registeredParameterLSB
          ] as const)
        : ([
              MIDIControllers.nonRegisteredParameterMSB,
              MIDIControllers.nonRegisteredParameterLSB
          ] as const);
    // A mode switch restores both, as a device may not remember the other mode's selection
    const modeSwitch = channelStatus.outputRegistered !== part.isRegistered;
    const restore = [msbCC, lsbCC].filter(
        (cc) => modeSwitch || channelStatus.selectionModified[cc]
    );
    // No part reads the data entry when no part receives the channel, so it needs no selection.
    // The part above then holds another channel's selection, so writing it here would only add events
    if (restore.length === 0 || ctx.source.receiversOf(channel).length === 0)
        return;

    const midiChannel = e.statusByte & 0xf;
    for (const cc of restore) {
        ctx.cursor.insertBefore(
            MIDIMessage.controllerChange(
                e.ticks,
                midiChannel,
                cc,
                part.controllers[cc] >> 7
            )
        );
    }
    // A selection resets the data MSB, so the LSB would apply to a zeroed MSB
    const dataMSB = part.controllers[MIDIControllers.dataEntryMSB] >> 7;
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
                { ticks, preferredSystem: ctx.system }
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
                { ticks, preferredSystem: ctx.system }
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

/**
 * Tracks the N/RPN selection controllers inserted by the editor.
 * They change the output's selection, which may no longer match what the file selected.
 * Testcase: midi_editor_nrpn_test.ts (Case: inserted RPN before a file's LSB-only NRPN)
 * @param channels The tracked state of every channel.
 * @param source The source tracker, it has the file's selection.
 * @param e The inserted event.
 * @param portOffset The channel offset of the port the event is on, undefined above the file's channels.
 * An offset at or past the channel count is ignored too.
 */
export function trackInsertedSelection(
    channels: ChannelStatus[],
    source: MIDIStateTracker,
    e: MIDIMessage,
    portOffset: number | undefined
) {
    if ((e.statusByte & 0xf0) !== MIDIMessageTypes.controllerChange) return;
    const cc = e.data[0];
    if (
        cc !== MIDIControllers.registeredParameterMSB &&
        cc !== MIDIControllers.registeredParameterLSB &&
        cc !== MIDIControllers.nonRegisteredParameterMSB &&
        cc !== MIDIControllers.nonRegisteredParameterLSB
    )
        return;
    const channel = (e.statusByte & 0xf) + (portOffset ?? channels.length);
    const ch = channels[channel];
    if (!ch) return;
    ch.selectionModified[cc] =
        e.data[1] !== channelPart(source, channel).controllers[cc] >> 7;
    ch.outputRegistered =
        cc === MIDIControllers.registeredParameterMSB ||
        cc === MIDIControllers.registeredParameterLSB;
}
