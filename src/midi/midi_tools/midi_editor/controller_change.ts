import { SpessaLog } from "../../../utils/loggin";
import { ConsoleColors } from "../../../utils/other";
import { MIDIMessage } from "../../midi_message";
import { type MIDIController, MIDIControllers } from "../../enums";
import * as MIDIUtils from "../midi_utils";
import type { EditContext } from "./types";
import {
    type ChannelParamChange,
    type EventDecision,
    outputSystem,
    parameterMeaning,
    playingParts
} from "./edit_rules";
import { fineTuneOf } from "./lock_units";
import { fileFineTune, warnOnce } from "./part_status";

/**
 * Follows a channel MIDI parameter change that the edit keeps, from an RPN or a SysEx:
 * the drum map of a part the editor follows it for.
 * @param ctx The edit context.
 * @param part The part it reaches.
 * @param parameter The parameter.
 */
export function followChannelParam(
    ctx: EditContext,
    part: number,
    parameter: ChannelParamChange["parameter"]
) {
    const status = ctx.parts[part];
    // The message stays, and the source tracker has applied it already.
    // A part mode sets the drum map whatever it was before, or the part refuses it, the same way in the edited file.
    // The bank it leaves may differ from the edited file's, but whether it selects a drum kit is the same
    if (parameter !== "drumMap" || !status.followsDrumMap) return;
    const tracked = ctx.source.parts[part];
    status.outputDrumMap = tracked.drumMap;
    status.outputBankMSB = tracked.patch.bankMSB;
}

/**
 * The fine tune that replaces a file's fine tune (the current event, an RPN or a SysEx): the file's value with the
 * relative fine tune of a part added. A channel message reaches every part that receives its channel, so for one it
 * is the lead part's (see leadPart).
 * Before the part's first note nothing is written, the first note writes the tune.
 * While the part's fine tune unit waits for a place after the first note, the file's tune is written as it is,
 * the unit adds the relative one once it goes in.
 * A data entry's two halves are joined (see the scan): the first half is written with the complete value
 * and the second one is deleted.
 * @param ctx The edit context.
 * @param part The part whose relative fine tune it gets.
 * @returns The fine tune in cents, or undefined when the file's fine tune is deleted with nothing in its place.
 */
export function retunedFineTune(ctx: EditContext, part: number) {
    const status = ctx.parts[part];
    const e = ctx.cursor.event;
    // The complete value of a split data entry, the source tracker has only its first half here
    const fileTune = fileFineTune(ctx, part);
    // A retune means the fine tune is not locked, only the relative one is set
    const change = ctx.options.channelChanges.get(part);
    const waiting = !status.isFirstNoteOn && !status.fineTuneWritten;
    const tune =
        (change && !waiting ? fineTuneOf(change, fileTune) : undefined) ??
        fileTune;
    // The notes get the whole semitones of the tune, none while the unit waits (see noteShiftOf).
    // So the file's tune goes in whole then, -100 cents included
    const keyShift = waiting ? 0 : Math.trunc(tune / 100);
    const fineTune = tune - keyShift * 100;

    SpessaLog.info(
        `%cFine tuning already present on ${part}%c (${fileTune})%c, ` +
            `new relative tune: %c${tune}%c cents. Key shift: %c${keyShift}%c semitones. ` +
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
    if (status.isFirstNoteOn) return undefined;
    if (ctx.scan.secondHalves.has(e)) {
        SpessaLog.info(
            `%cSecond RPN data byte for ${part}%c, the inserted parameter already has it.`,
            ConsoleColors.info,
            ConsoleColors.recognized
        );
        return undefined;
    }
    return fineTune;
}

/**
 * Handles a controller change of the file that the edit doesn't simply delete, after the source tracker got it.
 * Tracks the RPN/NRPN selection and data entry
 * (a deleted data entry also deletes the selection it read first, see the scan).
 * The locks a Reset All Controllers resets are written again after it like any other write back (see openWrittenUnits).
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
    switch (ccNum) {
        case MIDIControllers.registeredParameterLSB:
        case MIDIControllers.registeredParameterMSB:
        case MIDIControllers.nonRegisteredParameterMSB:
        case MIDIControllers.nonRegisteredParameterLSB: {
            // The first data entry that reads it is deleted. The output tracker never gets it,
            // So a later kept data entry sees a different selection there and writes the file's again
            if (ctx.scan.deletedSelections.has(e)) {
                SpessaLog.info(
                    `%cClearing Non/Registered Parameter on %c${channel}%c. (Param ${ccNum})`,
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
    const midiChannel = e.statusByte & 0xf;
    if (decision.kind !== "keep") {
        // The selection this data entry read first is deleted by the walk when it got there (see the scan).
        // A later kept data entry may still rely on it, it finds the output without it
        SpessaLog.info(
            `%cClearing Non/Registered Parameter on %c${channel}%c. (Current data entry)`,
            ConsoleColors.info,
            ConsoleColors.recognized,
            ConsoleColors.info
        );
        const tune =
            decision.kind === "retune"
                ? retunedFineTune(ctx, decision.part)
                : undefined;
        const replacement =
            tune === undefined
                ? []
                : MIDIUtils.fromAnalyzedMessage(
                      {
                          type: "Channel MIDI Param",
                          channel: midiChannel,
                          parameter: "fineTune",
                          value: tune
                      },
                      { ticks: e.ticks, preferredSystem: outputSystem(ctx) }
                  );
        // Removed first, so the selection the replacement selects is tracked after the removal
        ctx.cursor.deleteCurrent();
        // The replacement carries the lead part's fine tune, it opens the units of the other parts it reaches
        if (decision.kind === "retune")
            ctx.cursor.markFor(decision.part, "fineTune", replacement);
        ctx.cursor.insertBefore(...replacement);
        return;
    }
    const source = ctx.source;
    const playing = playingParts(ctx.options, source.receiversOf(channel));
    for (const part of playing) {
        const data = parameterMeaning(source.parts[part]);
        if (data.type === "Channel MIDI Param")
            followChannelParam(ctx, part, data.parameter);
    }

    // This entry is kept, but the output's selection may differ from the file's.
    // Re-insert the file's selection right before it, if so:
    // - Deleted with an earlier cleared data entry, like:
    //   MSB, LSB 1, Data (cleared, deletes MSB and LSB 1),
    //   LSB 2, Data (kept, needs the MSB back)
    // - Changed by the editor's inserted parameters, like:
    //   NRPN MSB, LSB, Data, (inserted RPN on first note on), Data (needs the NRPN back)
    // After that, the output has the same selection, so following data entries don't need it again.
    // Testcase: midi_editor_nrpn_test.ts (Case: shared NRPN MSB, cleared then kept)
    // Each part that plays it reads it in the output with its own registers, which need the selection the part has
    // In the file. One message on the channel reaches all of them, so it is written only when they all have the same
    // Selection in the file, otherwise the edit warns once for the channel.
    // A part that doesn't receive the channel in the output (its Rx lock can't go in yet) needs nothing
    const output = ctx.output;
    const reading = output.receiversOf(channel);
    if (playing.length === 0 || reading.length === 0) return;
    const reader = source.parts[playing[0]];
    const [msbCC, lsbCC] = reader.isRegistered
        ? ([
              MIDIControllers.registeredParameterMSB,
              MIDIControllers.registeredParameterLSB
          ] as const)
        : ([
              MIDIControllers.nonRegisteredParameterMSB,
              MIDIControllers.nonRegisteredParameterLSB
          ] as const);
    let sameSelection = true;
    let restoreMSB = false;
    let restoreLSB = false;
    for (const part of playing) {
        const inFile = source.parts[part];
        if (
            inFile.isRegistered !== reader.isRegistered ||
            inFile.controllers[msbCC] !== reader.controllers[msbCC] ||
            inFile.controllers[lsbCC] !== reader.controllers[lsbCC]
        )
            sameSelection = false;
        if (!reading.includes(part)) continue;
        const inOutput = output.parts[part];
        // A mode switch restores both, as a device may not remember the other mode's selection
        const modeSwitch = inOutput.isRegistered !== inFile.isRegistered;
        const [ownMSB, ownLSB] = inFile.isRegistered
            ? ([
                  MIDIControllers.registeredParameterMSB,
                  MIDIControllers.registeredParameterLSB
              ] as const)
            : ([
                  MIDIControllers.nonRegisteredParameterMSB,
                  MIDIControllers.nonRegisteredParameterLSB
              ] as const);
        if (
            modeSwitch ||
            inOutput.controllers[ownMSB] !== inFile.controllers[ownMSB]
        )
            restoreMSB = true;
        if (
            modeSwitch ||
            inOutput.controllers[ownLSB] !== inFile.controllers[ownLSB]
        )
            restoreLSB = true;
    }
    if (!restoreMSB && !restoreLSB) return;
    if (!sameSelection) {
        warnOnce(
            ctx,
            `selection ${channel}`,
            `The parts that receive channel ${channel} (${playing.join(", ")}) have different N/RPN selections ` +
                "in the file, so the edit can't give each one its own selection back for the file's data entries."
        );
        return;
    }

    for (const [cc, restore] of [
        [msbCC, restoreMSB],
        [lsbCC, restoreLSB]
    ] as const) {
        if (!restore) continue;
        ctx.cursor.insertBefore(
            MIDIMessage.controllerChange(
                e.ticks,
                midiChannel,
                cc,
                reader.controllers[cc] >> 7
            )
        );
    }
    // A selection resets the data MSB, so the LSB would apply to a zeroed MSB
    const dataMSB = reader.controllers[MIDIControllers.dataEntryMSB] >> 7;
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
        `%cRestoring Non/Registered Parameter selection on %c${channel}%c. (Used by a kept data entry)`,
        ConsoleColors.info,
        ConsoleColors.recognized,
        ConsoleColors.info
    );
}
