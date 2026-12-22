import { MIDIMessage } from "../../midi_message";
import { MIDIControllers, MIDIMessageTypes } from "../../enums";
import type { EditContext } from "./types";
import { handleSysEx } from "./sysex";
import { handleControllerChange } from "./controller_change";
import { firstNoteOn } from "./first_note_on";
import type { TrackerResult } from "../state_tracker/midi_state_tracker";
import { decideEvent, leadPart, playingParts } from "./edit_rules";
import {
    openMovedKeyShifts,
    writeBankLocks,
    writeOpenUnits
} from "./write_for_part";
import { isDrumPart, noteShiftOf, warnOnce } from "./part_status";

/**
 * Handles one event of the file, called for every event after the cursor moved to it and the source tracker got it.
 * Deletes or rewrites what the options lock or clear (see decideEvent),
 * tracks the system, channel and parameter state, and inserts the locked state at each part's first note on.
 * The locks that are still open go in before the next event that reaches their part in the output.
 * It never edits an event behind the current one.
 * @param ctx The edit context.
 * @param e The event.
 * @param trackNum The index of the track the event is on.
 * @param result The source tracker's result for the event (see processSource).
 */
export function handleEvent(
    ctx: EditContext,
    e: MIDIMessage,
    trackNum: number,
    result: TrackerResult
) {
    if (result.kind === "sysex") {
        // The open locks of the parts it reaches in the output go before it. A reset empties them.
        // The output tracker's reach rule decides, the message isn't in the output yet.
        // A kept entry that the edit writes again reaches only its part, as a channel message only on a channel that
        // No other part receives (see handleSysEx), so the parts it reaches stay the same
        if (ctx.locks.openParts.size > 0 && result.sysExAction === "apply") {
            const reached = new Array<number>();
            for (const entry of result.analyzed)
                ctx.output.addReachedParts(entry, reached);
            writeOpenUnits(ctx, reached);
        }
        if (result.sysExAction === "apply")
            for (const entry of result.analyzed)
                if (entry.type === "Program Change" && "part" in entry)
                    writeBankLocks(ctx, entry.part, "before");
        handleSysEx(ctx, e, ctx.ports.devicePort(trackNum), result.analyzed);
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
    const noteOn =
        (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn && e.data[1] !== 0;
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
            writeBankLocks(ctx, part, "before");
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
            // The lead part's first note goes last, so on a shared channel its values win over what the other parts'
            // First notes put there. The notes get its shift and the other parts the difference as their key shift
            // (see tuningUnitValue). Their key shifts wait for the lead's first note, which opens them again
            // (see openMovedKeyShifts), they go in before the note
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
 * Writes a part's locks at its first note on after a reset (see firstNoteOn), once.
 * @param ctx The edit context.
 * @param part The part.
 * @returns If it was the part's first note.
 */
function startPart(ctx: EditContext, part: number) {
    const status = ctx.parts[part];
    if (!status.isFirstNoteOn) return false;
    firstNoteOn(ctx, part);
    status.isFirstNoteOn = false;
    return true;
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
