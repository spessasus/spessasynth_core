import type { BasicMIDI } from "../../basic_midi";
import type { MIDIMessage } from "../../midi_message";
import {
    type MIDIController,
    MIDIControllers,
    MIDIMessageTypes
} from "../../enums";
import type { MIDISystem } from "../../../soundbank/types";
import * as MIDIUtils from "../midi_utils";
import type * as AnalyzedMessage from "../analyzed_message";
import type { PortTracker } from "../port_tracker";
import {
    MIDIStateTracker,
    type TrackerResult
} from "../state_tracker/midi_state_tracker";
import type { TrackedPart } from "../state_tracker/tracked_part";
import {
    type ParameterCC,
    selectedParameter
} from "../state_tracker/controller_rules";
import type {
    ChannelModification,
    EditContext,
    EditOptions,
    ModifyMIDIOptions
} from "./types";
import { canWriteRxLock } from "./lock_units";
import {
    isUserDrumLocked,
    shouldClearChannelDrum,
    shouldClearMapDrum
} from "./locks";

/**
 * What one voice message of the file becomes in the edited file, decided from the file and the options only.
 * The scan and the walk act on it and don't check the options again.
 * - `keep`: it stays (a kept note can still be transposed).
 * - `delete`: it goes away and changes nothing else. A cleared channel's message, or a locked controller,
 *   program change, pitch wheel or pressure. It reads and selects no N/RPN parameter.
 * - `deleteDataEntry`: a data entry of a locked parameter goes away,
 *   with the selection it read first (see the scan).
 * - `retune`: a fine tune data entry, written again with the relative fine tune added.
 *   `value` is the file's fine tune in cents. Like a deleted data entry it takes the selection it read first with it,
 *   and before the part's first note nothing is written (the first note writes the tune).
 * @internal
 */
export type EventDecision =
    | { kind: "keep" }
    | { kind: "delete" }
    | { kind: "deleteDataEntry" }
    | { kind: "retune"; value: number };

/**
 * A channel MIDI parameter change, from an RPN or a SysEx.
 * @internal
 */
export type ChannelParamChange = Extract<
    AnalyzedMessage.Any,
    { type: "Channel MIDI Param" }
>;

const KEEP: EventDecision = { kind: "keep" };
const DELETE: EventDecision = { kind: "delete" };
const DELETE_DATA_ENTRY: EventDecision = { kind: "deleteDataEntry" };

/**
 * The option that replaces each effect, its file messages are deleted when it is set (or cleared).
 */
const EFFECT_OPTIONS = {
    "GS Reverb Param": "gsReverbParams",
    "GS Chorus Param": "gsChorusParams",
    "GS Delay Param": "gsDelayParams",
    "GS Equalizer Param": "gsEqualizerParams",
    "GS Insertion Param": "gsInsertionParams",
    "XG Reverb Param": "xgReverbParams",
    "XG Chorus Param": "xgChorusParams",
    "XG Variation Param": "xgVariationParams"
} as const satisfies Partial<
    Record<AnalyzedMessage.Any["type"], keyof ModifyMIDIOptions>
>;

/**
 * Creates the tracker that follows the file before the edit, for the scan and for the walk.
 * A requested system replaces the file's resets and a GM reset counts as its replacement.
 * @param midi The file, before the edit.
 * @param options The edit options.
 * @param ports The port tracker, the source tracker owns it and updates it.
 */
export function createSourceTracker(
    midi: BasicMIDI,
    options: EditOptions,
    ports: PortTracker
) {
    const requestedSystem = options.midiParams?.system;
    // The edited file starts in the synth's default system like the file, the editor replaces resets in place.
    // The tracker would replace its starting system too, so the replacement only starts once the tracker is made
    let replacing = false;
    const source = new MIDIStateTracker(midi, {
        ports,
        replaceSystem: (system) => {
            if (!replacing) return system;
            // A cleared system has no resets left, the tracker never sees them (see processSource)
            if (requestedSystem !== undefined && requestedSystem !== "clear")
                return requestedSystem;
            // Like the editor's system, a GM reset counts as its replacement
            return system === "gm" ? options.gmReplacement : system;
        }
    });
    replacing = true;
    return source;
}

/**
 * Gives the next event of the file to the source tracker.
 * It also moves the track's port on a port event (tracks without notes too, MuseScore puts the channel setups there).
 * @param options The edit options.
 * @param source The source tracker.
 * @param ports The source tracker's port tracker.
 * @param e The event.
 * @param track The index of its track.
 * @returns What the event did. The object is reused for the next event.
 */
export function processSource(
    options: EditOptions,
    source: MIDIStateTracker,
    ports: PortTracker,
    e: MIDIMessage,
    track: number
) {
    // Analyzed once from the track's device port, for the source tracker and the decision
    const syxs =
        e.statusByte === MIDIMessageTypes.systemExclusive
            ? MIDIUtils.analyzeSysEx(e.data, ports.devicePort(track))
            : undefined;
    // A cleared system deletes every reset, so the synth never resets and the tracker skips them too
    if (
        options.midiParams?.system === "clear" &&
        syxs?.some((syx) => isSystemEntry(syx))
    ) {
        const result: TrackerResult = {
            kind: "sysex",
            channel: -1,
            receivers: [],
            parts: [],
            partModeParts: [],
            sysExAction: undefined,
            analyzed: syxs,
            written: [],
            routingChanged: false
        };
        return result;
    }
    return source.process(e, track, syxs);
}

/**
 * The system the editor writes for: the output tracker's system.
 * Never GM: the editor does not write for GM, so a GM reset that stays in the file counts as its replacement.
 * That reset has no notes after it before the next reset, so nothing between the two can be heard.
 * @param ctx The edit context.
 */
export function outputSystem(ctx: Pick<EditContext, "options" | "output">) {
    const system = ctx.output.system;
    return system === "gm" ? ctx.options.gmReplacement : system;
}

/**
 * Checks if a System Exclusive entry is a system reset.
 * @param syx The entry.
 */
export function isSystemEntry(
    syx: AnalyzedMessage.SysEx
): syx is Extract<
    AnalyzedMessage.SysEx,
    { type: "Global MIDI Param"; parameter: "system" }
> {
    return syx.type === "Global MIDI Param" && syx.parameter === "system";
}

/**
 * Decides what a voice message of the file becomes. The scan and the walk both ask this.
 * System Exclusive entries are decided by {@link decideEntry} and resets by {@link decideReset}.
 * Part N is channel N here, the editor doesn't follow Rx yet. Only the N/RPN registers come from the part
 * that receives the channel (see channelPart).
 * @param options The edit options.
 * @param source The source tracker, after it got the message.
 * @param e The voice message.
 * @param channel Its channel with the port offset, -1 above the file's channels.
 */
export function decideEvent(
    options: EditOptions,
    source: MIDIStateTracker,
    e: MIDIMessage,
    channel: number
) {
    // Above the file's channels nothing plays, the voice messages are left alone (the sequencer drops them)
    if (channel < 0) return KEEP;
    if (options.clearedChannels.has(channel)) return DELETE;
    const change = options.channelChanges.get(channel);
    switch (e.statusByte & 0xf0) {
        case MIDIMessageTypes.programChange: {
            return change?.patch ? DELETE : KEEP;
        }

        case MIDIMessageTypes.pitchWheel: {
            return change?.midiParams?.pitchWheel === undefined ? KEEP : DELETE;
        }

        case MIDIMessageTypes.channelPressure: {
            return change?.midiParams?.pressure === undefined ? KEEP : DELETE;
        }

        case MIDIMessageTypes.controllerChange: {
            const cc = e.data[0] as MIDIController;
            if (deletesController(change, cc)) return DELETE;
            if (
                cc !== MIDIControllers.dataEntryMSB &&
                cc !== MIDIControllers.dataEntryLSB
            )
                return KEEP;
            // A data entry: what the selected parameter means. Unrecognized parameters are kept as-is
            const data = parameterMeaning(
                channelPart(source, channel),
                channel
            );
            switch (data.type) {
                case "Channel Drum Setup": {
                    return shouldClearChannelDrum(
                        options.channelChanges,
                        channel,
                        data.key,
                        data.parameter
                    )
                        ? DELETE_DATA_ENTRY
                        : KEEP;
                }

                case "Controller Change": {
                    // NRPN can change controllers too!
                    return deletesController(change, data.controller)
                        ? DELETE_DATA_ENTRY
                        : KEEP;
                }

                case "Channel MIDI Param": {
                    const decision = decideChannelParam(
                        options,
                        source.system,
                        channel,
                        data
                    );
                    if (decision === "drop") return DELETE_DATA_ENTRY;
                    // Only a fine tune is retuned, the parameter check is for the value's type
                    return decision === "retune" &&
                        data.parameter === "fineTune"
                        ? ({
                              kind: "retune",
                              value: data.value
                          } satisfies EventDecision)
                        : KEEP;
                }
            }
            return KEEP;
        }
    }
    return KEEP;
}

/**
 * Decides what a system reset of the file becomes: deleted when the system is cleared,
 * replaced in place with the requested system's reset when another system is requested.
 * @param options The edit options.
 * @param e The reset event.
 * @param system The system it resets to.
 * @returns "keep", "delete" or "replace".
 */
export function decideReset(
    options: EditOptions,
    e: MIDIMessage,
    system: MIDISystem
) {
    const requested = options.midiParams?.system;
    if (requested === "clear") return "delete";
    if (requested === undefined) return "keep";
    // A GS exit (40 00 7F 7F, also 50) counts as a GS reset, but the SC-55, SC-55mkII, SC-8850 and SC-VA
    // Ignore it (verified on hardware), so it becomes a real GS reset too
    const gsExit =
        e.data[0] === 0x41 &&
        (e.data[4] === 0x40 || e.data[4] === 0x50) &&
        e.data[5] === 0x00 &&
        e.data[6] === 0x7f &&
        e.data[7] >= 0x7f;
    return system === requested && !gsExit ? "keep" : "replace";
}

/**
 * Decides what one entry of a System Exclusive becomes (a reset is decided by {@link decideReset}):
 * kept, dropped, or written again with the relative fine tune added (`retune`).
 * @param options The edit options.
 * @param source The source tracker, after it got the event.
 * @param syx The entry.
 * @param drumMapOf The drum map of a part, for the drum setups that edit a whole map.
 */
export function decideEntry(
    options: EditOptions,
    source: MIDIStateTracker,
    syx: AnalyzedMessage.SysEx,
    drumMapOf: (part: number) => number
) {
    if ("part" in syx) {
        // Clear channel sysExes too
        if (options.clearedChannels.has(syx.part)) return "drop";
        // Testcase: XG_[Th07] (MU2000EX Arrangements)/th07_19.mid
        // Kept as it is, the file has no such channel to track
        if (syx.part < 0 || syx.part >= source.parts.length) return "keep";
    }
    switch (syx.type) {
        case "Map Drum Setup": {
            // Delete map drum setups affecting modified channels
            return shouldClearMapDrum(
                options.channelChanges,
                source.parts.length,
                drumMapOf,
                syx.drumMap,
                syx.key,
                syx.parameter
            )
                ? "drop"
                : "keep";
        }

        case "GS Reverb Param":
        case "GS Chorus Param":
        case "GS Delay Param":
        case "GS Equalizer Param":
        case "GS Insertion Param":
        case "XG Reverb Param":
        case "XG Chorus Param":
        case "XG Variation Param": {
            // Delete all params of this effect since we're setting new ones
            const option = options[EFFECT_OPTIONS[syx.type]];
            return option ? "drop" : "keep";
        }

        case "XG Insertion Param": {
            // Delete all insertion params since we're setting new ones
            return options.xgInsertionParams?.get(syx.insertionNumber)
                ? "drop"
                : "keep";
        }

        case "Program Change": {
            // SysEx can change programs.
            // The editor follows the synth here, it ignores the GS/XG receive switches
            // (they analyze as Other With Data and stay in the file as they are)
            return options.channelChanges.get(syx.part)?.patch
                ? "drop"
                : "keep";
        }

        case "Global MIDI Param": {
            return syx.parameter === "system" ||
                options.midiParams?.[syx.parameter] === undefined
                ? "keep"
                : "drop";
        }

        case "Channel MIDI Param": {
            return decideChannelParam(options, source.system, syx.part, syx);
        }

        case "Controller Change": {
            // SysEx can change controllers too!
            return deletesController(
                options.channelChanges.get(syx.part),
                syx.controller
            )
                ? "drop"
                : "keep";
        }

        case "User Drum Setup": {
            return isUserDrumLocked(
                options.userDrumParams,
                syx.drumSet,
                syx.midiNote,
                syx.parameter
            )
                ? "drop"
                : "keep";
        }
    }
    return "keep";
}

/**
 * Decides what a channel MIDI parameter change becomes, from an RPN or a SysEx.
 * It is dropped if the parameter (or the drum mode, through a locked patch) is locked,
 * and a fine tune is written again with the relative fine tune added (`retune`).
 * @param options The edit options.
 * @param system The current system.
 * @param channel The channel, with the port offset.
 * @param data The parameter and its value.
 */
export function decideChannelParam(
    options: EditOptions,
    system: MIDISystem,
    channel: number,
    data: Pick<ChannelParamChange, "parameter">
) {
    const channelChange = options.channelChanges.get(channel);
    // RX PORT stays as the file has it (the editor doesn't track the port a part listens to),
    // Except for a written Rx channel lock (like in the synth, the lock freezes the port too) and a cleared Rx channel.
    // A lock the part's port can't express isn't written, the file's Rx messages and RX PORT stay together
    if (data.parameter === "rxPort") {
        const lockedRx = channelChange?.midiParams?.rxChannel;
        return lockedRx === undefined ||
            (typeof lockedRx === "number" &&
                !canWriteRxLock(system, channel, lockedRx))
            ? "keep"
            : "drop";
    }

    // Locked, remove
    // The first note on inserts the locked value with the relative tune added, so we delete it here.
    // A receive channel lock the part's port can't express is not written, so the file's message stays
    const locked = channelChange?.midiParams?.[data.parameter];
    const keepsFileRx =
        data.parameter === "rxChannel" &&
        typeof locked === "number" &&
        !canWriteRxLock(system, channel, locked);
    if (locked !== undefined && !keepsFileRx) return "drop";
    // A locked patch owns the drum mode too, like bank select.
    // A cleared patch only removes program changes and bank selects, the drum mode stays
    if (
        data.parameter === "drumMap" &&
        channelChange?.patch &&
        channelChange.patch !== "clear"
    )
        return "drop";
    // The file's fine tune is written again with the relative tune added
    return data.parameter === "fineTune" && channelChange?.fineTune
        ? "retune"
        : "keep";
}

/**
 * Checks if the options delete a controller change: a locked controller,
 * a bank select of a part with a locked patch, a mono on or poly on with a cleared poly mode, or a pan that would turn off a locked random pan.
 * @param channelChange The channel's options.
 * @param cc The controller number.
 */
export function deletesController(
    channelChange: ChannelModification | undefined,
    cc: MIDIController
) {
    if (channelChange?.controllers?.get(cc) !== undefined) return true;
    switch (cc) {
        case MIDIControllers.bankSelect:
        case MIDIControllers.bankSelectLSB: {
            return Boolean(channelChange?.patch);
        }

        case MIDIControllers.monoModeOn:
        case MIDIControllers.polyModeOn: {
            // A cleared poly mode removes the file's mono on and poly on. A lock leaves them, it is written after them
            return channelChange?.midiParams?.polyMode === "clear";
        }

        case MIDIControllers.pan: {
            // Random pan gets disabled by regular pan, prevent that here
            return channelChange?.midiParams?.randomPan === true;
        }
    }
    return false;
}

/**
 * The part of the source tracker whose N/RPN registers a channel's data entries read:
 * the part at the channel's address when it receives the channel, otherwise the first part that receives it.
 * When no part receives the channel, its data entries change nothing, and this is the part at the channel's address.
 * @param source The source tracker.
 * @param channel The channel, with the port offset.
 */
export function channelPart(source: MIDIStateTracker, channel: number) {
    const receivers = source.receiversOf(channel);
    return source.parts[
        receivers.length === 0 || receivers.includes(channel)
            ? channel
            : receivers[0]
    ];
}

/**
 * What a data entry means: the part's selected RPN or NRPN with its data entry value, like the synth reads it.
 * Unlike the synth, an NRPN is read in every system (the editor also edits the NRPN that GM ignores).
 * @param part The part whose registers the data entry reads (see channelPart), after the source tracker got it.
 * @param channel The data entry's channel, with the port offset. The result is addressed to it,
 * since the editor's locks are per channel (part N is channel N until the editor follows Rx).
 * @param value The 14-bit data entry value, the part's current one by default.
 */
export function parameterMeaning(
    part: TrackedPart,
    channel: number,
    value = part.controllers[MIDIControllers.dataEntryMSB]
) {
    const selected = selectedParameter(part.controllers, part.isRegistered);
    return part.isRegistered
        ? MIDIUtils.analyzeRPN(channel, selected, value)
        : MIDIUtils.analyzeNRPN(channel, selected, value);
}

/**
 * Marks the selection a data entry reads as read.
 * @param unread The channel's selection events that no data entry has read yet.
 * @param isRegistered If the data entry is for an RPN.
 * @returns The selection events it read first, the walk deletes them with a deleted data entry.
 */
export function readSelection(
    unread: Record<ParameterCC, MIDIMessage | undefined>,
    isRegistered: boolean
) {
    const read = new Array<MIDIMessage>();
    const selection = isRegistered
        ? ([
              MIDIControllers.registeredParameterMSB,
              MIDIControllers.registeredParameterLSB
          ] as const)
        : ([
              MIDIControllers.nonRegisteredParameterMSB,
              MIDIControllers.nonRegisteredParameterLSB
          ] as const);
    for (const cc of selection) {
        const e = unread[cc];
        if (e === undefined) continue;
        read.push(e);
        unread[cc] = undefined;
    }
    return read;
}
