import type { MIDIMessage } from "../../midi_message";
import { MIDIMessageTypes } from "../../enums";
import type { EditContext } from "./types";
import { handleSysEx } from "./sysex";
import { handleControllerChange } from "./controller_change";
import { firstNoteOn, followProgramChange } from "./first_note_on";
import { decideEvent, processSource } from "./edit_rules";

/**
 * Handles one event of the file, called by `BasicMIDI.iterate` for every event.
 * Passes it to the source tracker first, then deletes or rewrites what the options lock or clear (see decideEvent),
 * tracks the system, channel and parameter state, and inserts the locked state at each channel's first note on.
 * It never edits an event behind the current one.
 * @param ctx The edit context.
 * @param e The event.
 * @param trackNum The index of the track the event is on.
 * @param eventIndexes The current event index of every track, owned by `iterate`. Deleting and inserting adjust it.
 */
export function handleEvent(
    ctx: EditContext,
    e: MIDIMessage,
    trackNum: number,
    eventIndexes: number[]
) {
    ctx.cursor.begin(trackNum, eventIndexes);

    // The source tracker gets the event before the editor changes anything
    const result = processSource(
        ctx.options,
        ctx.source,
        ctx.ports,
        e,
        trackNum
    );
    if (result.kind === "sysex") {
        handleSysEx(ctx, e, ctx.ports.devicePort(trackNum), result.analyzed);
        return;
    }
    // Only voice messages from here.
    // Above the file's channels nothing plays, the voice messages are left alone (the sequencer drops them).
    if (result.kind !== "voice" || result.channel < 0) return;
    const channel = result.channel;
    const decision = decideEvent(ctx.options, ctx.source, e, channel);
    // A cleared channel's message, or a locked controller, program change, pitch wheel or pressure.
    // It reads and selects nothing, so there is nothing to track
    if (decision.kind === "delete") {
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
                firstNoteOn(ctx, e.ticks, channel);
                channelStatus.isFirstNoteOn = false;
            }
            // Transpose key and clamp if needed
            // For 0 it will stay as is
            const shift =
                channelStatus.relativeKeyShift + channelStatus.currentKeyShift;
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
            ctx.cursor.insertAfter(
                ...followProgramChange(ctx, channel, e.data[0], e.ticks)
            );
            break;
        }

        case MIDIMessageTypes.controllerChange: {
            handleControllerChange(ctx, e, channel, decision);
            break;
        }
    }
}
