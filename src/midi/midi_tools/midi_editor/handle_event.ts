import { isNoteOn, MIDIMessage } from "../../midi_message";
import { MIDIControllers, MIDIMessageTypes } from "../../enums";
import { MELODIC_MAP } from "../../messages/sysex_data";
import type { EditContext } from "./types";
import { handleSysEx } from "./sysex";
import { handleControllerChange } from "./controller_change";
import type { TrackerResult } from "../state_tracker/midi_state_tracker";
import * as MIDIUtils from "../../messages/midi_utils";
import {
    decideChannelParam,
    decideEvent,
    leadPart,
    outputSystem,
    parameterMeaning,
    playingParts
} from "./edit_rules";
import { unitsOf } from "./lock_units";
import { writeProgramAgain } from "./write_for_part";
import {
    openMovedKeyShifts,
    tryUnit,
    writeBankLocks,
    writeDrumKits,
    writeOpenUnits
} from "./open_units";
import { fileFineTune, isDrumPart, noteShiftOf, warnOnce } from "./part_status";

/**
 * Handles one event of the file, called for every event after the cursor moved to it and the source tracker got it.
 * Deletes or rewrites what the options lock or clear (see decideEvent),
 * tracks the system, channel and parameter state, and inserts the locked state at each part's first note on.
 * The locks that are still open go in before the next event that reaches their part in the output.
 * It never edits an event behind the current one.
 * @param ctx The edit context.
 * @param e The event.
 * @param track The index of the track the event is on.
 * @param result The source tracker's result for the event (see processSource).
 */
export function handleEvent(
    ctx: EditContext,
    e: MIDIMessage,
    track: number,
    result: TrackerResult
) {
    if (result.kind === "sysex") {
        // The open locks of the parts it reaches in the output go before it. A reset empties them.
        // The output tracker's reach rule decides, the message isn't in the output yet.
        // A kept entry that the edit writes again reaches only its part (see handleSysEx).
        // So the parts it reaches stay the same
        if (ctx.locks.openParts.size > 0 && result.sysExAction === "apply") {
            const reached = new Array<number>();
            for (const entry of result.analyzed)
                ctx.output.addReachedParts(entry, reached);
            writeOpenUnits(ctx, reached);
        }
        if (result.sysExAction === "apply")
            for (const entry of result.analyzed)
                if (entry.type === "Program Change" && "part" in entry)
                    writeBankLocks(ctx, entry.part);
        // The parts on a drum map get their locked kit before the edit, like in the synthesizer.
        // A kit alone doesn't put a part that is melodic in the file on a map
        if (result.analyzed.some((entry) => entry.type === "Map Drum Setup")) {
            const partsOnMap = new Array<number>();
            for (const [part, { drumMap }] of ctx.source.parts.entries()) {
                const lock =
                    ctx.options.channelChanges.get(part)?.midiParams?.drumMap;
                if ((typeof lock === "number" ? lock : drumMap) !== MELODIC_MAP)
                    partsOnMap.push(part);
            }
            writeDrumKits(ctx, partsOnMap);
        }
        handleSysEx(ctx, e, ctx.ports.devicePort(track), result.analyzed);
        return;
    }
    // Only voice messages from here.
    // Above the file's channels nothing plays, the voice messages are left alone (the sequencer drops them).
    if (result.kind !== "voice" || result.channel < 0) return;
    const channel = result.channel;
    const options = ctx.options;
    const decision = decideEvent(options, ctx.source, e, result);
    const playing = playingParts(options, result.receivers);
    const kept =
        decision.kind !== "delete" && decision.kind !== "deleteDataEntry";
    const noteOn = isNoteOn(e);
    if (ctx.locks.openParts.size > 0)
        // The output decides which parts play it, a written Rx lock moves a part away from its channel in the file.
        // The parts an Rx lock moves onto the channel get the lock before it.
        // A first note writes every lock of its part
        writeOpenUnits(ctx, ctx.output.receiversOf(channel), {
            sourceParts: playing,
            firstNote: noteOn && kept,
            kept
        });
    if (kept && (e.statusByte & 0xf0) === MIDIMessageTypes.programChange)
        for (const part of ctx.output.receiversOf(channel))
            writeBankLocks(ctx, part);
    if (kept && setsDrumParameter(ctx, e, playing))
        writeDrumKits(ctx, ctx.output.receiversOf(channel));
    // A cleared channel's message, or a locked controller, program change, pitch wheel or pressure.
    // It reads and selects nothing, so there is nothing to track
    if (decision.kind === "delete") {
        ctx.cursor.deleteCurrent();
        return;
    }
    // A mono on or poly on also ends the channel's notes, so a cleared poly mode leaves an all notes off in its place
    if (decision.kind === "allNotesOff") {
        ctx.cursor.replaceCurrent(
            MIDIMessage.controllerChange(
                e.ticks,
                e.statusByte & 0xf,
                MIDIControllers.allNotesOff,
                0
            )
        );
        return;
    }
    if (decision.kind === "keep" && decision.unrestored)
        for (const { part, parameter } of decision.unrestored)
            warnOnce(
                ctx,
                `unrestored ${part} ${parameter}`,
                `Part ${part} hears the file's ${parameter} messages on channel ${channel}, which other parts ` +
                    "receive too: the edit keeps them, and the part has no locked value to get back after them."
            );
    const noteShifts = ctx.noteShifts[channel];
    switch (e.statusByte & 0xf0) {
        case MIDIMessageTypes.noteOn: {
            // Check velocity 0
            if (!noteOn) {
                // That is a note off
                shiftHeldKey(ctx, channel, e);
                break;
            }
            // The lead part's first note goes last, so its values win on a shared channel.
            // The notes get its shift and the other parts the difference as their key shift (see tuningUnitValue).
            // Their key shifts wait for the lead's first note, which opens them again (see openMovedKeyShifts).
            // They go in before the note
            const lead = leadPart(options, ctx.source, channel);
            for (const part of playing) if (part !== lead) startPart(ctx, part);
            if (lead !== -1 && startPart(ctx, lead) && options.tuningUnits)
                openMovedKeyShifts(ctx);
            // Transpose key and clamp if needed
            // For 0 it will stay as is
            const shift = noteShiftOf(ctx, lead);
            // A drum part has no key shift to make up the difference (see tuningUnitValue)
            for (const part of playing) {
                if (part === lead || !isDrumPart(ctx, part)) continue;
                const own = noteShiftOf(ctx, part);
                if (own !== shift)
                    warnOnce(
                        ctx,
                        `shift ${part}`,
                        `Drum part ${part} plays channel ${channel} with part ${lead}'s key shift ` +
                            `(${shift} semitones instead of ${own}).`
                    );
            }

            // Remember it for this note's note off
            noteShifts.set(e.data[0], shift);
            e.data[0] = Math.max(0, Math.min(127, e.data[0] + shift));
            break;
        }

        case MIDIMessageTypes.noteOff:
        // Poly pressure is also transposed
        case MIDIMessageTypes.polyPressure: {
            shiftHeldKey(ctx, channel, e);
            break;
        }

        case MIDIMessageTypes.controllerChange: {
            handleControllerChange(ctx, e, channel, decision);
            break;
        }
    }
}

/**
 * Writes every lock unit of a part right before its first note on after a reset, in the order of unitsOf:
 * the patch, the controllers, the MIDI parameters, the fine tune, the key shift, the drum setup, then the receive channel
 * (unless it went in before, see openRxUnits).
 * Only these tries may use a channel the part shares (see tryUnit).
 * The units that can't be placed stay open (see `PartStatus.openUnits`).
 * @param ctx The edit context.
 * @param part The part.
 * @returns If it was the part's first note.
 */
function startPart(ctx: EditContext, part: number) {
    const status = ctx.parts[part];
    if (!status.isFirstNoteOn) return false;
    // The first note writes all of them, the open ones included.
    // The receive channel lock only when it is still open, it may have gone in since the last reset already
    const rxOpen = status.openUnits.has("rx");
    status.openUnits.clear();
    ctx.locks.openParts.delete(part);
    status.fineTuneWritten = false;
    // Before the other units, a program change resets the drum values
    if (status.needsLockedBank) writeProgramAgain(ctx, part);
    for (const unit of unitsOf(ctx.options, part))
        if (unit !== "rx" || rxOpen) tryUnit(ctx, part, unit, "first note");
    // The file's fine tune before the first note was left to the fine tune unit (see retunedFineTune).
    // While a relative one waits for a place, the file's tune goes back on the note's channel as it was
    const decision = decideChannelParam(ctx.options, part, {
        parameter: "fineTune"
    });
    const fileTune = fileFineTune(ctx, part);
    if (
        status.openUnits.has("fineTune") &&
        decision === "retune" &&
        fileTune !== 0
    ) {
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
    status.isFirstNoteOn = false;
    return true;
}

/**
 * If an event is the data entry of a drum NRPN.
 * @param ctx The edit context.
 * @param e The event.
 * @param playing The parts that play it in the file.
 */
function setsDrumParameter(
    ctx: EditContext,
    e: MIDIMessage,
    playing: readonly number[]
) {
    return (
        (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
        e.data[0] === MIDIControllers.dataEntryMSB &&
        playing.some(
            (part) =>
                parameterMeaning(ctx.source.parts[part]).type ===
                "Channel Drum Setup"
        )
    );
}

/**
 * Moves the key of a note off or a poly pressure with its note, by the shift the note got and not the current one.
 * A key that didn't play yet gets the current shift, otherwise its note off could end another note that moved onto
 * its pitch.
 * @param ctx The edit context.
 * @param channel The channel with the port offset.
 * @param e The note off or the poly pressure.
 */
function shiftHeldKey(ctx: EditContext, channel: number, e: MIDIMessage) {
    const shift =
        ctx.noteShifts[channel].get(e.data[0]) ??
        noteShiftOf(ctx, leadPart(ctx.options, ctx.source, channel));
    e.data[0] = Math.max(0, Math.min(127, e.data[0] + shift));
}
