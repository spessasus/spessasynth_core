import type { MIDIMessage } from "../../midi_message";
import { SpessaLog } from "../../../utils/loggin";
import * as MIDIUtils from "../midi_utils";
import type * as AnalyzedMessage from "../analyzed_message";
import type { EditContext } from "./types";
import { followChannelParam, retune } from "./controller_change";
import { followProgramChange } from "./first_note_on";
import { handleReset } from "./reset";
import { decideEntry, decideReset, isSystemEntry } from "./edit_rules";
import { partDrumMap } from "./channel_status";

/**
 * Handles a system exclusive event, called by `handleEvent`.
 * Removes the entries that are locked or cleared (see decideEntry).
 * A message with several entries (like a bulk dump)
 * Keeps the others, written again as single messages with its device ID.
 * Also handles resets and tracks the program, drum map and parameter state the message changes.
 * @param ctx The edit context.
 * @param e The event.
 * @param port The track's device port.
 * @param syxs The message analyzed from the track's device port, empty when the synth ignores it.
 * The analyzer resolves the part channels from the device port, like the synth.
 */
export function handleSysEx(
    ctx: EditContext,
    e: MIDIMessage,
    port: number,
    syxs: readonly AnalyzedMessage.SysEx[]
) {
    // A reset is always the only entry
    const reset = syxs.find((syx) => isSystemEntry(syx));
    if (reset !== undefined) {
        handleReset(
            ctx,
            e,
            reset.value,
            decideReset(ctx.options, e, reset.value)
        );
        return;
    }
    // Drum map locks to write again, inserted after all the results (inserting moves the current index)
    const relock = new Array<MIDIMessage>();
    // The entries to keep, or the channel messages that replace one (like a corrected fine tune) with their channel,
    // In entry order
    const kept = new Array<
        AnalyzedMessage.SysEx | { channel: number; messages: MIDIMessage[] }
    >();
    let replaced = false;
    // Each entry is decided after the earlier ones were followed, a drum map they set counts for the later ones
    const drumMapOf = (part: number) => partDrumMap(ctx, part);
    for (const syx of syxs) {
        const decision = decideEntry(ctx.options, ctx.source, syx, drumMapOf);
        if (decision === "drop") continue;
        // An entry outside the file's channels reaches nothing, it is kept as it is
        if (
            "part" in syx &&
            (syx.part < 0 || syx.part >= ctx.channels.length)
        ) {
            kept.push(syx);
            continue;
        }
        if (
            decision === "retune" &&
            syx.type === "Channel MIDI Param" &&
            syx.parameter === "fineTune"
        ) {
            kept.push({
                channel: syx.part,
                messages: retune(ctx, syx.part, syx.value)
            });
            replaced = true;
            continue;
        }
        switch (syx.type) {
            case "Program Change": {
                // The part message is written from this track's port, like the file's message
                relock.push(
                    ...followProgramChange(ctx, syx.part, syx.value, e.ticks)
                );
                break;
            }

            case "Channel MIDI Param": {
                followChannelParam(ctx, syx.part, syx.parameter);
                break;
            }
        }
        kept.push(syx);
    }

    if (!replaced && kept.length === syxs.length) {
        ctx.cursor.insertAfter(...relock);
        return;
    }

    // Write the kept entries again in place of the message.
    // They come back as single messages, not one dump, and re-encoding is not byte exact
    // (a GS drum setup at address 51 comes back at 41, the flags packet loses its internal bit 3).
    // That's fine because it only happens when something in the message is locked,
    // Untouched messages keep their bytes.
    const system = MIDIUtils.systemOf(e);
    const options = {
        // XG keeps the message type in the high nibble (1n parameter change), only the device number carries over
        deviceID: system === "xg" ? 0x10 | (e.data[1] & 0x0f) : e.data[1],
        ticks: e.ticks,
        preferredSystem: system
    };
    for (const keep of kept) {
        if ("messages" in keep) {
            insertOnChannelPort(ctx, keep.channel, keep.messages);
            continue;
        }
        // A channel message reaches only its channel's port, so one for another port (like GS block B) goes there.
        // A SysEx reaches its part from this track like the file's message.
        // An entry outside the file's channels is written back as SysEx on this track, as it was
        // We write a part entry back as a channel message when it has one, like before parts and channels were apart.
        // A channel message follows Rx while the SysEx reached the part directly. That only matters once a file
        // Changes a part's Rx. channel, and the Rx work in the editor switches this to part messages.
        if (
            "part" in keep &&
            keep.part >= 0 &&
            keep.part < ctx.channels.length
        ) {
            const { part, ...entry } = keep;
            const channelMessages = MIDIUtils.encodeChannelMessage(
                // A part parameter without a channel message gives no messages here
                { ...entry, channel: part % 16 } as Extract<
                    AnalyzedMessage.Any,
                    AnalyzedMessage.ChannelAddress
                >,
                e.ticks,
                MIDIUtils.DEFAULT_MIDI_ENCODE_OPTIONS.drumPitchStep
            );
            if (channelMessages) {
                insertOnChannelPort(ctx, part, channelMessages);
                continue;
            }
        }
        ctx.cursor.insertBefore(
            ...MIDIUtils.fromAnalyzedMessage(
                keep,
                // Written from this track's port, the part channels stay absolute
                { ...options, port }
            )
        );
    }
    ctx.cursor.deleteCurrent();
    ctx.cursor.insertAfter(...relock);
}

/**
 * Inserts channel messages before the current event, on the port of their channel.
 * Drops them when that is not possible, see the comments below.
 * @param ctx The edit context.
 * @param channel The channel, with the port offset.
 * @param messages The messages, written for channel % 16.
 */
function insertOnChannelPort(
    ctx: EditContext,
    channel: number,
    messages: MIDIMessage[]
) {
    // A locked entry comes back as no messages
    if (messages.length === 0) return;
    const track = ctx.cursor.track;
    const offset = channel - (channel % 16);
    // A track above the file's channels has the channel count as its offset
    if ((ctx.ports.offset(track) ?? ctx.channels.length) === offset) {
        ctx.cursor.insertBefore(...messages);
        return;
    }
    const port = ctx.ports.portWithOffset(offset);
    // The two drops below lose an entry the file applied, and the channel state was already updated as if
    // It stayed. We keep dropping instead of writing the entry back as a part SysEx because both cases are rare
    if (port === undefined) {
        // No port the file names reaches that channel (a part SysEx addressed a device port no track uses).
        // A message from above the file's channels played nothing at all, it needs no warning
        if (ctx.ports.offset(track) === undefined) return;
        SpessaLog.warn(
            `Dropping a message for channel ${channel}, no port of the file has that channel.`
        );
        return;
    }
    if (
        !ctx.cursor.insertBeforeOnPort(port, ctx.ports.port(track), ...messages)
    )
        // A port event on this track would change the port channels of the whole file.
        // This needs a note track without any port event sending a part message for another port,
        // Like the name-routed Yamaha MU demos
        SpessaLog.warn(
            `Dropping a message for channel ${channel}: writing it on its port would change the file's port routing.`
        );
}
