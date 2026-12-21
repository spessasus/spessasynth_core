import { MIDIMessage } from "../../midi_message";
import * as MIDIUtils from "../midi_utils";
import { findPlaceForPart, putForPart } from "../place_for_part";
import type * as AnalyzedMessage from "../analyzed_message";
import type { EditContext } from "./types";
import { retunedFineTune } from "./controller_change";
import { handleReset } from "./reset";
import {
    decideEntry,
    decideReset,
    isSystemEntry,
    outputSystem
} from "./edit_rules";
import { warnOnce } from "./part_status";
import { drumSetupReaches, xgGroupBase } from "../state_tracker/part_rules";
import { MIDIControllers } from "../../enums";
import { mapDrumWriteBacks } from "./write_for_part";
import { shouldClearChannelDrum } from "./locks";

/**
 * Handles a system exclusive event, called by `handleEvent`.
 * Removes the entries that are locked or cleared (see decideEntry).
 * A message with several entries (like a bulk dump)
 * Keeps the others, written again as single messages with its device ID.
 * A kept poly mode or bank select goes back as the part SysEx of the output's system, never as a channel message.
 * Also handles resets.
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
    // The drum maps the edited file gives the parts before this message, with the locks written so far.
    // A map's drum setup reaches only the parts on that map there
    const drumMapOf = (part: number) => ctx.output.parts[part].drumMap;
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
        if (syx.type === "Map Drum Setup") {
            // The parts that lock it get their value back as a drum NRPN after it (see shouldClearMapDrum).
            // That needs a channel of their own, not one they share with other parts.
            // When one has none, the edit can't keep both and the lock wins.
            // A part with a channel of its own that the current track can't reach gets it right before its next event.
            // A part with Rx OFF hears nothing now, so it gets its lock when it receives a channel of its own again.
            // If it comes back on a channel it shares, the lock is lost and the end warning names it
            const stuck = mapDrumWriteBacks(ctx, syx).filter(
                (part) =>
                    ctx.output.parts[part].rxChannel >= 0 &&
                    ctx.output.soleChannelOf(part) === undefined
            );
            if (stuck.length > 0) {
                const losing = new Array<number>();
                for (let part = 0; part < ctx.parts.length; part++)
                    if (
                        !ctx.options.clearedChannels.has(part) &&
                        drumSetupReaches(drumMapOf(part), syx.drumMap) &&
                        !shouldClearChannelDrum(
                            ctx.options.channelChanges,
                            part,
                            syx.key,
                            syx.parameter
                        )
                    )
                        losing.push(part);
                warnOnce(
                    ctx,
                    `map drum removed ${syx.drumMap} ${syx.key}`,
                    `The edit removes the file's drum setup of key ${syx.key} on drum map ${syx.drumMap}: parts ` +
                        `${stuck.join(", ")} lock it, and without a MIDI channel of their own they can't get their ` +
                        `value back after it. Parts ${losing.join(", ")} lose the file's edit.`
                );
                continue;
            }
            // A part on the map that clears the parameter has no value to get back after it
            for (let part = 0; part < ctx.parts.length; part++) {
                const drums = ctx.options.channelChanges.get(part)?.drumParams;
                const noteParams =
                    drums === "clear" ? drums : drums?.get(syx.key);
                if (
                    !drumSetupReaches(drumMapOf(part), syx.drumMap) ||
                    (noteParams !== "clear" &&
                        noteParams?.[syx.parameter] !== "clear")
                )
                    continue;
                warnOnce(
                    ctx,
                    `map drum ${part} ${syx.key}`,
                    `Part ${part} hears the file's drum setup of key ${syx.key} on drum map ${syx.drumMap}, which ` +
                        "other parts use too: the edit keeps it, and the part has no locked value to get back after it."
                );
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
        // The poly mode and the bank selects go back as the part SysEx only, never as their channel messages:
        // CC 126/127 end the held notes and GM ignores CC 0/32. Both systems have a part SysEx for them,
        // So they get the one of the system the editor writes for, like the locks
        const sysExOnly =
            (keep.type === "Channel MIDI Param" &&
                keep.parameter === "polyMode") ||
            (keep.type === "Controller Change" &&
                (keep.controller === MIDIControllers.bankSelect ||
                    keep.controller === MIDIControllers.bankSelectLSB));
        const sysExOnlyForm = (devicePort: number) => {
            const written = outputSystem(ctx) === "xg" ? "xg" : "gs";
            // GS addresses the parts of the port and its pair, XG the group of 4 ports
            const reaches =
                written === "gs"
                    ? MIDIUtils.gsBlockFor(part, devicePort) !== -1
                    : part >= xgGroupBase(devicePort) &&
                      part <= xgGroupBase(devicePort) + 0x3f;
            if (reaches)
                return MIDIUtils.fromAnalyzedMessage(keep, {
                    ticks: e.ticks,
                    preferredSystem: written,
                    // The file's device ID fits only its own system
                    deviceID: written === system ? options.deviceID : undefined,
                    port: devicePort
                });
            // The file's own system reaches the part from this track's port
            return devicePort === port ? partSysEx() : undefined;
        };
        // Like a lock, the entry goes where it reaches only its part (see findPlaceForPart): as a channel message on a
        // Channel only the part receives, otherwise as the part SysEx. A part parameter without a channel message
        // Has only the SysEx
        const placement = findPlaceForPart(
            placer,
            part,
            {
                channel:
                    sysExOnly || onChannel(0, e.ticks) === undefined
                        ? undefined
                        : (midiChannel, ticks) =>
                              onChannel(midiChannel, ticks) ?? [],
                sysEx: (devicePort) =>
                    sysExOnly
                        ? sysExOnlyForm(devicePort)
                        : devicePort === port
                          ? partSysEx()
                          : undefined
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
