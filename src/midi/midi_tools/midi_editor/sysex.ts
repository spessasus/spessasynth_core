import { MIDIMessage } from "../../midi_message";
import * as MIDIUtils from "../midi_utils";
import { findPlaceForPart, putForPart } from "../place_for_part";
import type * as AnalyzedMessage from "../analyzed_message";
import type { EditContext } from "./types";
import { followChannelParam, retunedFineTune } from "./controller_change";
import { followProgramChange } from "./first_note_on";
import { handleReset } from "./reset";
import { decideEntry, decideReset, isSystemEntry } from "./edit_rules";
import { partDrumMap } from "./part_status";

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
    // The entries to keep in entry order, a corrected fine tune in place of the file's
    const kept = new Array<AnalyzedMessage.SysEx>();
    // The corrected fine tunes, they carry the part's relative fine tune
    const retuned = new Set<AnalyzedMessage.SysEx>();
    let replaced = false;
    // Each entry is decided after the earlier ones were followed, a drum map they set counts for the later ones
    const drumMapOf = (part: number) => partDrumMap(ctx, part);
    for (const syx of syxs) {
        const decision = decideEntry(ctx.options, ctx.source, syx, drumMapOf);
        if (decision === "drop") continue;
        // An entry outside the file's channels reaches nothing, it is kept as it is
        if ("part" in syx && (syx.part < 0 || syx.part >= ctx.parts.length)) {
            kept.push(syx);
            continue;
        }
        if (
            decision === "retune" &&
            syx.type === "Channel MIDI Param" &&
            syx.parameter === "fineTune"
        ) {
            replaced = true;
            const value = retunedFineTune(ctx, syx.part);
            // Nothing replaces the file's fine tune
            if (value === undefined) continue;
            const entry = { ...syx, value };
            retuned.add(entry);
            kept.push(entry);
            continue;
        }
        switch (syx.type) {
            case "Program Change": {
                followProgramChange(ctx, syx.part, syx.value);
                break;
            }

            case "Channel MIDI Param": {
                followChannelParam(ctx, syx.part, syx.parameter);
                break;
            }
        }
        kept.push(syx);
    }

    if (!replaced && kept.length === syxs.length) return;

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
        preferredSystem: system,
        // Written from this track's port, the part channels stay absolute
        port
    };
    const { cursor, placer } = ctx;
    const drumPitchStep = MIDIUtils.DEFAULT_MIDI_ENCODE_OPTIONS.drumPitchStep;
    for (const keep of kept) {
        // A system entry, or one outside the file's channels, is written back as it was
        if (
            !("part" in keep) ||
            keep.part < 0 ||
            keep.part >= ctx.parts.length
        ) {
            cursor.insertBefore(
                ...MIDIUtils.fromAnalyzedMessage(keep, options)
            );
            continue;
        }
        const { part, ...entry } = keep;
        const onChannel = (midiChannel: number, ticks: number) =>
            MIDIUtils.encodeChannelMessage(
                { ...entry, channel: midiChannel } as Extract<
                    AnalyzedMessage.Any,
                    AnalyzedMessage.ChannelAddress
                >,
                ticks,
                drumPitchStep
            );
        // The file's message reached the part from this track's port, so the part SysEx from there always does
        const partSysEx = () => {
            // GS sets the program only together with the bank MSB (the tone number). It gets the part's bank MSB in
            // The output, so the bank stays as it is
            if (keep.type === "Program Change" && system !== "xg") {
                const data = MIDIUtils.gsToneNumber(
                    part,
                    port,
                    ctx.output.parts[part].patch.bankMSB,
                    keep.value
                );
                data[1] = options.deviceID;
                return [MIDIMessage.systemExclusive(e.ticks, data)];
            }
            return MIDIUtils.fromAnalyzedMessage(keep, options);
        };
        // Like a lock, the entry goes where it reaches only its part (see findPlaceForPart): as a channel message on a
        // Channel only the part receives, otherwise as the part SysEx. A part parameter without a channel message
        // Has only the SysEx
        const placement = findPlaceForPart(
            placer,
            part,
            {
                channel:
                    onChannel(0, e.ticks) === undefined
                        ? undefined
                        : (midiChannel, ticks) =>
                              onChannel(midiChannel, ticks) ?? [],
                sysEx: (devicePort) =>
                    devicePort === port ? partSysEx() : undefined
            },
            cursor.track,
            e.ticks
        ) ?? { events: partSysEx() };
        if (retuned.has(keep))
            cursor.markFor(part, "fineTune", placement.events);
        putForPart(placer, placement, cursor.track, cursor.beforeIndex);
    }
    cursor.deleteCurrent();
}
