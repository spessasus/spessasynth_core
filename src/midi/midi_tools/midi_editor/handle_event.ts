import { MIDIMessage } from "../../midi_message";
import { MIDIControllers, MIDIMessageTypes } from "../../enums";
import type * as AnalyzedMessage from "../analyzed_message";
import type { EditContext } from "./types";
import { drumSetupReaches } from "../state_tracker/part_rules";
import { handleSysEx } from "./sysex";
import { handleControllerChange } from "./controller_change";
import { firstNoteOn, followProgramChange } from "./first_note_on";
import { decideEvent, processSource } from "./edit_rules";
import { writeOpenUnits } from "./write_for_part";
import { noteKeyShift } from "./channel_status";

/**
 * Handles one event of the file, called by `BasicMIDI.iterate` for every event after the cursor moved to it.
 * Passes it to the source tracker first, then deletes or rewrites what the options lock or clear (see decideEvent),
 * tracks the system, channel and parameter state, and inserts the locked state at each channel's first note on.
 * The locks that are still open go in before the next event that reaches their part in the output.
 * It never edits an event behind the current one.
 * @param ctx The edit context.
 * @param e The event.
 * @param trackNum The index of the track the event is on.
 */
export function handleEvent(
    ctx: EditContext,
    e: MIDIMessage,
    trackNum: number
) {
    // The source tracker gets the event before the editor changes anything
    const result = processSource(
        ctx.options,
        ctx.source,
        ctx.ports,
        e,
        trackNum
    );
    if (result.kind === "sysex") {
        // The open locks of the parts it reaches go before it. A reset empties them
        if (ctx.locks.openParts.size > 0 && result.sysExAction === "apply")
            writeOpenUnits(ctx, outputReach(ctx, result.analyzed));
        handleSysEx(ctx, e, ctx.ports.devicePort(trackNum), result.analyzed);
        return;
    }
    // Only voice messages from here.
    // Above the file's channels nothing plays, the voice messages are left alone (the sequencer drops them).
    if (result.kind !== "voice" || result.channel < 0) return;
    const channel = result.channel;
    if (ctx.locks.openParts.size > 0) {
        // A first note writes every lock of its part
        const firstNote =
            (e.statusByte & 0xf0) === MIDIMessageTypes.noteOn &&
            e.data[1] !== 0 &&
            ctx.channels[channel].isFirstNoteOn;
        // The output decides which parts play it, a written Rx lock moves a part away from its channel in the file
        writeOpenUnits(
            ctx,
            ctx.output.receiversOf(channel),
            firstNote ? channel : -1
        );
    }
    const decision = decideEvent(ctx.options, ctx.source, e, channel);
    // A cleared channel's message, or a locked controller, program change, pitch wheel or pressure.
    // It reads and selects nothing, so there is nothing to track
    if (decision.kind === "delete") {
        // A mono on or poly on also ends the channel's notes, so a cleared poly mode leaves an all notes off in its place
        if (
            (e.statusByte & 0xf0) === MIDIMessageTypes.controllerChange &&
            (e.data[0] === MIDIControllers.monoModeOn ||
                e.data[0] === MIDIControllers.polyModeOn) &&
            ctx.options.channelChanges.get(channel)?.midiParams?.polyMode ===
                "clear"
        ) {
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
        ctx.cursor.deleteCurrent();
        return;
    }
    const channelStatus = ctx.channels[channel];
    const channelChange = ctx.options.channelChanges.get(channel);
    switch (e.statusByte & 0xf0) {
        case MIDIMessageTypes.noteOn: {
            // Check velocity 0
            if (e.data[1] === 0) {
                // That is a note off
                if (!channelChange) break;
                e.data[0] = Math.max(
                    0,
                    Math.min(
                        127,
                        e.data[0] + channelStatus.noteShifts[e.data[0]]
                    )
                );
                break;
            }
            // Is it first?
            if (channelStatus.isFirstNoteOn) {
                if (channelChange) firstNoteOn(ctx, channel);
                channelStatus.isFirstNoteOn = false;
            }
            if (!channelChange) break;
            // Transpose key and clamp if needed
            // For 0 it will stay as is
            const shift = noteKeyShift(channelChange, channelStatus);
            // Remember it for this note's note off
            channelStatus.noteShifts[e.data[0]] = shift;
            e.data[0] = Math.max(0, Math.min(127, e.data[0] + shift));
            break;
        }

        case MIDIMessageTypes.noteOff:
        // Poly pressure is also transposed
        case MIDIMessageTypes.polyPressure: {
            if (!channelChange) break;
            // Use the shift of the held note, not the current one
            e.data[0] = Math.max(
                0,
                Math.min(127, e.data[0] + channelStatus.noteShifts[e.data[0]])
            );
            break;
        }

        case MIDIMessageTypes.programChange: {
            followProgramChange(ctx, channel, e.data[0]);
            break;
        }

        case MIDIMessageTypes.controllerChange: {
            handleControllerChange(ctx, e, channel, decision);
            break;
        }
    }
}

/**
 * The parts a System Exclusive of the file reaches in the output, before the output tracker gets it.
 * A part entry reaches the same part as in the file. A drum setup reaches the parts that use its map in the output,
 * a locked patch or drum map can give a part another map than the file does.
 * This follows the output tracker's reach rule on its own, the message isn't in the output yet.
 * A kept entry that the edit writes again as a channel message reaches every part that receives the channel,
 * not only its part. The other parts' open units are not tried before it then. The ones for what it writes open
 * again and go in right after it, as write backs.
 * @param ctx The edit context.
 * @param analyzed The message analyzed from its track's device port.
 */
function outputReach(
    ctx: EditContext,
    analyzed: readonly AnalyzedMessage.SysEx[]
) {
    const parts = ctx.output.parts;
    const reached = new Array<number>();
    const reach = (part: number) => {
        if (part >= 0 && part < parts.length && !reached.includes(part))
            reached.push(part);
    };
    for (const entry of analyzed)
        switch (entry.type) {
            case "Map Drum Setup": {
                for (const part of parts)
                    if (drumSetupReaches(part.drumMap, entry.drumMap))
                        reach(part.channel);
                break;
            }

            case "Controller Change":
            case "Program Change":
            case "Channel MIDI Param": {
                reach(entry.part);
                break;
            }
        }
    return reached;
}
